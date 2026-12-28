import { PluginError, registerPlugin, type PluginContext, type PluginDef } from "./registry";
import { rest, str } from "./rest";
import { clean, clip, num, obj, untrustedList } from "./untrusted";

/**
 * How a person's open source work is doing: npm downloads, GitHub stars, release downloads and repository traffic, and what they shipped
 * lately (the material for a post about it). Public data needs no key. A GitHub token is only for traffic and a higher request limit.
 * npm: https://github.com/npm/registry/blob/main/docs/download-counts.md. GitHub: https://docs.github.com/en/rest.
 */
const NPM_SEARCH = "https://registry.npmjs.org/-/v1/search";
const NPM_DOWNLOADS = "https://api.npmjs.org/downloads/range/last-month";
const GITHUB = "https://api.github.com";
const MAX_PACKAGES = 30,
  MAX_REPOS = 30,
  /** Without a token GitHub allows 60 requests an hour, and each repository here costs one. */
  MAX_SHIPPED_REPOS = 10;
const NPM_USER = /^[a-z0-9][a-z0-9._-]{0,213}$/i,
  PACKAGE = /^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/,
  GITHUB_USER = /^[a-z0-9](?:[a-z0-9-]{0,38})$/i,
  REPO = /^[A-Za-z0-9._-]{1,100}$/;

const setting = (c: PluginContext, key: "npmUser" | "githubUser", pattern: RegExp) => {
  const v = (c.config[key] ?? "").trim().replace(/^[@~]/, "");
  if (v && !pattern.test(v))
    throw new PluginError(
      "INVALID_FIELD",
      `That does not look like ${key === "npmUser" ? "an npm" : "a GitHub"} username.`,
      "Correct it in the plugin's settings.",
    );
  return v || undefined;
};
const npmUser = (c: PluginContext) => setting(c, "npmUser", NPM_USER);
const githubUser = (c: PluginContext) => setting(c, "githubUser", GITHUB_USER);
const missing = (what: string) =>
  new PluginError(
    "NOT_CONFIGURED",
    `The plugin has no ${what} username.`,
    "Add it in the plugin's settings.",
  );

const npm = (url: string) =>
  rest({ service: "npm", url, keyHint: "npm needs no key: try again in a moment." });
const github = (c: PluginContext, path: string) => {
  const token = (c.config.githubToken ?? "").trim();
  return rest({
    service: "GitHub",
    url: `${GITHUB}${path}`,
    headers: {
      Accept: "application/vnd.github+json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    keyHint: "Create a new token and update the plugin.",
    errors: {
      403: [
        "FORBIDDEN",
        "GitHub refused that request.",
        token
          ? "The token may lack a permission (traffic needs Administration: read), or its hourly limit was reached."
          : "Without a token GitHub allows 60 requests an hour. Wait, or add a token in the plugin's settings.",
      ],
    },
  });
};

type Found = {
  downloads?: { monthly?: number };
  package: { name: string; version?: string; description?: string; date?: string };
};
/** The packages a person maintains, the most downloaded first. */
async function packagesOf(user: string): Promise<Found[]> {
  const q = new URLSearchParams({ text: `maintainer:${user}`, size: "250" });
  const r = (await npm(`${NPM_SEARCH}?${q}`)) as { objects?: Found[] };
  return (r.objects ?? []).toSorted(
    (a, b) => (b.downloads?.monthly ?? 0) - (a.downloads?.monthly ?? 0),
  );
}

type Day = { day: string; downloads: number };
const sum = (days: Day[]) => days.reduce((n, d) => n + d.downloads, 0);
const NOT_COUNTED = "npm has no download count for it";
const counts = (name: string, days: Day[] | undefined) =>
  days
    ? {
        package: name,
        last7Days: sum(days.slice(-7)),
        previous7Days: sum(days.slice(-14, -7)),
        last30Days: sum(days),
        until: days.at(-1)?.day,
      }
    : { package: name, note: NOT_COUNTED };

/** npm refuses a burst of requests. It takes many names in one, but not scoped ones (`@scope/name`): those go one at a time. */
async function downloadsOf(names: readonly string[]) {
  const days = new Map<string, Day[]>();
  const read = async (path: string) => {
    try {
      return await npm(`${NPM_DOWNLOADS}/${path}`);
    } catch (e) {
      // A package that is brand new, or that does not exist.
      if (e instanceof PluginError && e.code === "NOT_FOUND") return undefined;
      throw e;
    }
  };
  const plain = names.filter((n) => !n.startsWith("@"));
  const single = plain.length === 1 ? plain : [];
  if (plain.length > 1) {
    const r = (await read(plain.join(","))) as
      | Record<string, { downloads: Day[] } | null>
      | undefined;
    for (const n of plain) if (r?.[n]) days.set(n, r[n].downloads);
  }
  for (const n of [...single, ...names.filter((x) => x.startsWith("@"))]) {
    const r = (await read(n)) as { downloads?: Day[] } | undefined;
    if (r?.downloads) days.set(n, r.downloads);
  }
  return names.map((n) => counts(n, days.get(n)));
}

type Repo = {
  name: string;
  full_name: string;
  description?: string | null;
  html_url: string;
  stargazers_count?: number;
  forks_count?: number;
  open_issues_count?: number;
  pushed_at?: string | null;
  fork?: boolean;
  archived?: boolean;
};
/** The person's own public repositories, the last pushed first. Forks and archived ones are left out. */
const reposOf = async (c: PluginContext, user: string) =>
  ((await github(c, `/users/${user}/repos?type=owner&sort=pushed&per_page=100`)) as Repo[]).filter(
    (r) => !r.fork && !r.archived,
  );

type Release = {
  tag_name: string;
  name?: string | null;
  html_url: string;
  body?: string | null;
  draft?: boolean;
  published_at?: string | null;
  assets?: { name: string; download_count: number }[];
};
const releasesOf = async (c: PluginContext, repo: string, limit: number) =>
  ((await github(c, `/repos/${repo}/releases?per_page=${limit}`)) as Release[]).filter(
    (r) => !r.draft,
  );

/** Checksums and signatures are fetched by installers next to the real file: counting them would double the number. */
const SIDE_FILE = /\.(?:sha\d+|sha\d+sums?|md5|asc|sig|minisig|sigstore|blockmap)$/i;
const filesOf = (r: Release) => (r.assets ?? []).filter((f) => !SIDE_FILE.test(f.name));

/** `name` (the person's own) or `owner/name`, safe to put in a path. */
function repoPath(c: PluginContext, args: Record<string, unknown>): string {
  const parts = str(args, "repo", 140).split("/");
  const [owner, name] = parts.length === 1 ? [githubUser(c), parts[0]] : parts;
  if (!owner) throw missing("GitHub");
  if (
    parts.length > 2 ||
    !GITHUB_USER.test(owner) ||
    !name ||
    !REPO.test(name) ||
    /^\.+$/.test(name)
  )
    throw new PluginError("INVALID_ARGS", '"repo" must be a repository name or owner/name.');
  return `${owner}/${name}`;
}
const REPO_ARG = { type: "string", description: "Repository name, or owner/name" };

export const projectStatsPlugin: PluginDef = registerPlugin({
  id: "project-stats",
  name: "npm and GitHub statistics",
  description:
    "See how your open source projects are doing: npm downloads, GitHub stars, release downloads and traffic, and what you shipped lately.",
  icon: "chart-line",
  category: "analytics",
  auth: "api-key",
  docsUrl: "https://docs.github.com/en/rest/metrics/traffic",
  fields: [
    { key: "npmUser", label: "npm username", kind: "text", optional: true },
    { key: "githubUser", label: "GitHub username", kind: "text", optional: true },
    {
      key: "githubToken",
      label: "GitHub token (optional)",
      kind: "password",
      secret: true,
      optional: true,
      placeholder: "github_pat_...",
      help: "Only for repository traffic and a higher request limit. A fine-grained token for your public repositories, with Administration: read.",
    },
  ],
  guide: () => [
    "Enter your npm username, your GitHub username, or both. Public numbers need nothing else.",
    "For views, clones and referrers, create a fine-grained token at github.com/settings/personal-access-tokens/new: pick the repositories, and give it Administration: read-only.",
  ],
  kind: "native",
  async install(c) {
    if (!npmUser(c) && !githubUser(c))
      throw new PluginError("INVALID_FIELD", "Enter an npm username, a GitHub username, or both.");
  },
  async status(c) {
    const gh = githubUser(c);
    const npmName = npmUser(c);
    if (!gh && !npmName) return { state: "error", detail: "Add a username in the settings." };
    if (gh) await github(c, `/users/${gh}`); // a wrong name or a refused token shows here
    return {
      state: "connected",
      info: {
        account: [npmName && `npm: ${npmName}`, gh && `GitHub: ${gh}`].filter(Boolean).join(", "),
      },
    };
  },
  tools: [
    {
      name: "npm_downloads",
      description: `npm downloads of the user's packages (the ${MAX_PACKAGES} most downloaded), or of the packages you name: the last 7 days, the 7 before, and the last 30. Counts include CI and mirrors, so they are not people.`,
      effect: "read",
      inputSchema: obj({
        packages: {
          type: "array",
          items: { type: "string" },
          description: `Up to ${MAX_PACKAGES} package names. Empty: the user's own`,
        },
      }),
      async handler(c, a) {
        const named = Array.isArray(a.packages) ? a.packages : [];
        if (
          named.length > MAX_PACKAGES ||
          !named.every(
            (n): n is string => typeof n === "string" && n.length <= 214 && PACKAGE.test(n),
          )
        )
          throw new PluginError(
            "INVALID_ARGS",
            `"packages" must be up to ${MAX_PACKAGES} npm package names.`,
          );
        if (named.length)
          return untrustedList("npm", "packages", await downloadsOf([...new Set(named)]));
        const user = npmUser(c);
        if (!user) throw missing("npm");
        const own = await packagesOf(user);
        const names = own.slice(0, MAX_PACKAGES).map((p) => p.package.name);
        return untrustedList("npm", "packages", await downloadsOf(names), {
          maintained: own.length,
        });
      },
    },
    {
      name: "github_repos",
      description: `The user's public GitHub repositories with the most stars (up to ${MAX_REPOS}): stars, forks, open issues and pull requests, last push. GitHub gives totals of today only: to show growth, compare with the numbers of an earlier report.`,
      effect: "read",
      inputSchema: obj({}),
      async handler(c) {
        const user = githubUser(c);
        if (!user) throw missing("GitHub");
        const repos = (await reposOf(c, user))
          .toSorted((x, y) => (y.stargazers_count ?? 0) - (x.stargazers_count ?? 0))
          .slice(0, MAX_REPOS);
        return untrustedList(
          "GitHub",
          "repos",
          repos.map((r) => ({
            repo: clean(r.full_name, 140),
            stars: r.stargazers_count,
            forks: r.forks_count,
            openIssuesAndPulls: r.open_issues_count,
            pushed: r.pushed_at,
            description: clean(r.description, 120) || undefined,
          })),
        );
      },
    },
    {
      name: "release_downloads",
      description:
        "The last 10 releases of a GitHub repository, with the downloads of each file. Checksums and signatures are not counted.",
      effect: "read",
      inputSchema: obj({ repo: REPO_ARG }, ["repo"]),
      async handler(c, a) {
        const releases = await releasesOf(c, repoPath(c, a), 10);
        return untrustedList(
          "GitHub",
          "releases",
          releases.map((r) => ({
            tag: clean(r.tag_name, 80),
            published: r.published_at,
            downloads: filesOf(r).reduce((n, f) => n + f.download_count, 0),
            files: filesOf(r)
              .slice(0, 10)
              .map((f) => ({ name: clean(f.name, 80), downloads: f.download_count })),
          })),
        );
      },
    },
    {
      name: "github_traffic",
      description:
        "Views, clones and top referring sites of one of the user's repositories in the last 14 days. Needs the GitHub token.",
      effect: "read",
      inputSchema: obj({ repo: REPO_ARG }, ["repo"]),
      async handler(c, a) {
        const repo = repoPath(c, a);
        if (!(c.config.githubToken ?? "").trim())
          throw new PluginError(
            "NOT_CONFIGURED",
            "GitHub shows traffic only to the owner of a repository.",
            "Add a GitHub token with Administration: read in the plugin's settings.",
          );
        type Count = { count: number; uniques: number };
        const [views, clones, referrers] = (await Promise.all([
          github(c, `/repos/${repo}/traffic/views`),
          github(c, `/repos/${repo}/traffic/clones`),
          github(c, `/repos/${repo}/traffic/popular/referrers`),
        ])) as [Count, Count, (Count & { referrer: string })[]];
        return untrustedList(
          "GitHub",
          "referrers",
          referrers.map((r) => ({
            site: clean(r.referrer, 100),
            views: r.count,
            visitors: r.uniques,
          })),
          {
            repo,
            views: { total: views.count, visitors: views.uniques },
            clones: { total: clones.count, cloners: clones.uniques },
          },
        );
      },
    },
    {
      name: "recently_shipped",
      description: `What the user published in the last days: npm versions, and GitHub releases with their notes (from the ${MAX_SHIPPED_REPOS} repositories pushed last). Use it to draft a post or a changelog. Say only what the notes say.`,
      effect: "read",
      inputSchema: obj({ days: { type: "number", description: "1-30, default 7" } }),
      async handler(c, a) {
        const user = githubUser(c);
        const npmName = npmUser(c);
        if (!user && !npmName) throw missing("npm or GitHub");
        const since = Date.now() - num(a.days, 7, 1, 30) * 86_400_000;
        const recent = (at: string | null | undefined) => Boolean(at) && Date.parse(at!) >= since;
        const packages = npmName ? await packagesOf(npmName) : [];
        const repos = user ? (await reposOf(c, user)).filter((r) => recent(r.pushed_at)) : [];
        const releases = await Promise.all(
          repos.slice(0, MAX_SHIPPED_REPOS).map(async (r) =>
            (await releasesOf(c, r.full_name, 5))
              .filter((x) => recent(x.published_at))
              .map((x) => ({
                kind: "GitHub release",
                name: clean(r.full_name, 140),
                version: clean(x.tag_name, 80),
                published: x.published_at,
                url: clean(x.html_url, 300),
                notes: clip(clean(x.body, 20_000), 600),
              })),
          ),
        );
        const versions = packages
          .filter((p) => recent(p.package.date))
          .map(({ package: p }) => ({
            kind: "npm version",
            name: p.name,
            version: clean(p.version, 80),
            published: p.date,
            url: `https://www.npmjs.com/package/${p.name}`,
            notes: clean(p.description, 200),
          }));
        return untrustedList(
          "npm and GitHub",
          "shipped",
          [...releases.flat(), ...versions].toSorted((x, y) =>
            String(y.published).localeCompare(String(x.published)),
          ),
        );
      },
    },
  ],
});
