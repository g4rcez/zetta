import { queryOptions } from "@tanstack/react-query";

import { t } from "@/i18n";
import { callPage, pageInfiniteOptions, withQuery } from "@/lib/page";
import { call } from "../chat/chat-client";
import { looksLikeSource } from "./source";

export type SkillSource = "manual" | "github";
/** A file next to a skill's SKILL.md. `path` is relative to the skill folder. */
export type SkillFile = { path: string; size: number; mode: "file" | "executable" };
export type Skill = {
  id: string;
  ownerUserId: string;
  ownerName: string;
  name: string;
  description: string;
  source: SkillSource;
  sourceRepo: string | null;
  sourcePath: string | null;
  sourceRef: string | null;
  version: number;
  status: "active" | "archived";
  /** Size of the text in bytes. */
  bodyBytes: number;
  /** When a bot last used it (picked with `/` or loaded by a run), and how many times in the last 30 days. */
  lastUsedAt: string | null;
  uses30d: number;
  /** `pending`: installed before folders were kept; the server is still to download the other files from GitHub. */
  filesStatus: "complete" | "pending";
  createdAt: string;
  updatedAt: string;
  /** Bots that bring this skill to their harness. */
  botIds: string[];
  /** How many files sit next to the SKILL.md. Only the list has it; `get` returns the files themselves. */
  fileCount?: number;
};
export type SkillWithText = Skill & { body: string; files: SkillFile[] };
export type SkillDraft = { name: string; description: string; body: string };

export type SkillWarning =
  | "empty"
  | "too_large"
  | "files_too_large"
  | "file_looks_secret"
  | "shell_injection"
  | "looks_secret"
  | "invalid_name";
const WARNING_KEY = {
  empty: "skills:warning.empty",
  too_large: "skills:warning.tooLarge",
  files_too_large: "skills:warning.filesTooLarge",
  file_looks_secret: "skills:warning.fileLooksSecret",
  shell_injection: "skills:warning.shellInjection",
  looks_secret: "skills:warning.looksSecret",
  invalid_name: "skills:warning.invalidName",
} as const satisfies Record<SkillWarning, string>;
/** Why a skill cannot be chosen, in the language shown; nothing for a code this page does not know. */
export const warningText = (code: string) =>
  Object.hasOwn(WARNING_KEY, code) ? t(WARNING_KEY[code as SkillWarning]) : undefined;
export type Trust = "official" | "trusted";
export const TRUST_KEY = {
  official: "skills:trust.official",
  trusted: "skills:trust.trusted",
} as const satisfies Record<Trust, string>;
export type Suggestion = { repo: string; blurb: string; trust: Trust };
/** A skill found in a repository or by search; `repo` and `trust` are set for search results. */
export type MarketSkill = {
  name: string;
  path: string;
  description: string;
  warnings: SkillWarning[];
  /** The files next to the SKILL.md. */
  files: { count: number; bytes: number };
  installedId: string | null;
};
export type MarketRepo = {
  repo: string;
  ref: string;
  truncated: boolean;
  /** Null when the repository is not on the trusted list. */
  trust: Trust | null;
  skills: MarketSkill[];
};
export type SearchHit = MarketSkill & { repo: string; ref: string; trust: Trust };
export type SearchResult = { skills: SearchHit[]; unavailable: string[]; indexing: boolean };
export type InstallResult = {
  installed: (Skill & { botIds: string[] })[];
  /** Skills that were already installed and were given to more bots. */
  attached: { id: string; name: string; botIds: string[] }[];
  failed: { path: string; code: string }[];
  attachError: string | null;
};
const FAILURE_KEY = {
  INSTALLED: "skills:failure.installed",
  UNINSTALLABLE: "skills:failure.uninstallable",
  DUPLICATE: "skills:failure.duplicate",
  FULL: "skills:failure.full",
  SECRET_REJECTED: "skills:failure.secretRejected",
  NOT_FOUND: "skills:failure.notFound",
  RATE_LIMITED: "skills:failure.rateLimited",
} as const;
/** What a skill that could not be installed says to the person; an unknown code is shown as it is. */
export const failureText = (code: string) =>
  Object.hasOwn(FAILURE_KEY, code) ? t(FAILURE_KEY[code as keyof typeof FAILURE_KEY]) : code;

const q = (params: Record<string, string>) => new URLSearchParams(params).toString();

/** The filters of My skills, as the address holds them (see skills-search.ts). */
export type SkillListFilters = {
  find?: string | undefined;
  source?: "github" | "manual" | undefined;
  sort?: "name" | "used" | "size" | undefined;
  bot?: string | undefined;
  view?: "archived" | undefined;
  use?: "unused" | undefined;
  /** Leaves out the skills this bot already brings. Not a filter of the page. */
  without?: string | undefined;
};
const listParams = (scope: "mine" | "all", f: SkillListFilters) => ({
  scope,
  q: f.find,
  source: f.source,
  sort: f.sort,
  bot: f.bot,
  status: f.view,
  unused: f.use && "yes",
  without: f.without,
});
/** How many skills the filters match, how many are the person's own, and how many of those came from GitHub. */
export type SkillCounts = { total: number; owned: number; github: number };
/** What saving a draft would say, without saving (see modules/skills/service.ts `check`). */
export type SkillCheck = {
  problems: string[];
  warnings: string[];
  bodyBytes: number;
  hermesBytes: number;
  similar: { id: string; name: string; description: string; why: "name" | "topic" }[];
};
/** What the update check says about one skill installed from GitHub (see modules/skills/install.ts). */
export type SkillUpdate = {
  id: string;
  name: string;
  repo: string;
  installedRef: string;
  latestRef: string;
  state: "update" | "current" | "gone" | "unknown";
  /** The owner changed it after installing: updating replaces their changes. */
  edited: boolean;
};
/** One save of a skill (create, edit, restore). */
export type SkillRevisionRow = {
  id: string;
  version: number;
  name: string;
  description: string;
  bodyBytes: number;
  filesHash: string;
  savedBy: string;
  createdAt: string;
};
export type SkillHistory = { currentVersion: number; revisions: SkillRevisionRow[] };
export type SkillRevision = {
  id: string;
  version: number;
  name: string;
  description: string;
  body: string;
  filesHash: string;
  createdAt: string;
};
/** One skill of a bot, from any place (see modules/skills/overview.ts). */
export type SkillOverviewRow = {
  name: string;
  description: string;
  source: "library" | "bot" | "builtin" | "host";
  skillId: string | null;
  bytes: number | null;
  hiddenBy: "bot" | null;
  unusable: boolean;
  fits: boolean | null;
};
export type SkillOverview = {
  harness: string;
  budget: { used: number; limit: number; dropped: number } | null;
  skills: SkillOverviewRow[];
};

export const skillsApi = {
  summary: (scope: "mine" | "all", filters: SkillListFilters = {}) =>
    call<SkillCounts>(withQuery("/api/skills/summary", listParams(scope, filters))),
  history: (id: string) =>
    call<{ history: SkillHistory }>(`/api/skills/${id}/history`).then((r) => r.history),
  revision: (id: string, revisionId: string) =>
    call<{ revision: SkillRevision }>(`/api/skills/${id}/revisions/${revisionId}`).then(
      (r) => r.revision,
    ),
  revert: (id: string, revisionId: string, expectedVersion: number) =>
    call<{ skill: SkillWithText }>(`/api/skills/${id}/revert`, "POST", {
      revisionId,
      expectedVersion,
    }).then((r) => r.skill),
  /** One page of what the check against GitHub found. */
  updates: (cursor?: string) => callPage<SkillUpdate>("/api/skills/updates", { cursor }),
  updateFromSource: (id: string, ref: string, overwriteEdited: boolean) =>
    call<{ skill: SkillWithText }>(`/api/skills/${id}/update`, "POST", {
      ref,
      ...(overwriteEdited && { overwriteEdited: "yes" }),
    }).then((r) => r.skill),
  check: (draft: Partial<SkillDraft> & { skillId?: string }) =>
    call<{ check: SkillCheck }>("/api/skills/check", "POST", draft).then((r) => r.check),
  /** One file of the folder: text as text, anything else as base64. */
  file: (id: string, path: string) =>
    call<{
      file: {
        path: string;
        mode: "file" | "executable";
        size: number;
        encoding: "utf8" | "base64";
        content: string;
      };
    }>(`/api/skills/${id}/file?${q({ path })}`).then((r) => r.file),
  putFiles: (
    id: string,
    files: {
      path: string;
      content: string;
      encoding?: "utf8" | "base64";
      mode?: "file" | "executable";
    }[],
  ) =>
    call<{ files: SkillFile[] }>(`/api/skills/${id}/files`, "PUT", { files }).then((r) => r.files),
  removeFiles: (id: string, paths: string[]) =>
    call<{ files: SkillFile[] }>(`/api/skills/${id}/files/remove`, "POST", { paths }).then(
      (r) => r.files,
    ),
  restore: (id: string) =>
    call<{ skill: SkillWithText }>(`/api/skills/${id}/restore`, "POST").then((r) => r.skill),
  bulk: (input: {
    action: "attach" | "detach" | "archive";
    skillIds: string[];
    botIds?: string[];
  }) => call<{ changed: number; skippedBots: string[] }>("/api/skills/bulk", "POST", input),
  overview: (botId: string) =>
    call<{ overview: SkillOverview }>(`/api/bots/${botId}/skills/overview`).then((r) => r.overview),
  get: (id: string) => call<{ skill: SkillWithText }>(`/api/skills/${id}`).then((r) => r.skill),
  create: (draft: SkillDraft) =>
    call<{ skill: SkillWithText }>("/api/skills", "POST", draft).then((r) => r.skill),
  update: (id: string, expectedVersion: number, draft: Partial<SkillDraft>) =>
    call<{ skill: SkillWithText }>(`/api/skills/${id}`, "PATCH", {
      expectedVersion,
      ...draft,
    }).then((r) => r.skill),
  archive: (id: string) => call(`/api/skills/${id}`, "DELETE"),
  setBots: (id: string, botIds: string[]) =>
    call<{ botIds: string[] }>(`/api/skills/${id}/bots`, "PUT", { botIds }),
  search: (query: string) => call<SearchResult>(`/api/skills/market/search?${q({ q: query })}`),
  repo: (source: string) => call<MarketRepo>(`/api/skills/market/repo?${q({ source })}`),
  install: (input: { source: string; sha: string; paths: string[]; botIds: string[] }) =>
    call<InstallResult>("/api/skills/market/install", "POST", input),
};

/** A skill name from free text: lowercase letters, numbers and dashes, starting with a letter. */
export const toSkillName = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^[^a-z]+|-+$/g, "")
    .slice(0, 63);

/** What the marketplace shows for the text in the address: a repository to browse, or the result of a search. */
export type MarketAnswer =
  | { kind: "repo"; repo: MarketRepo }
  | { kind: "search"; text: string; result: SearchResult };

/** Keys nest under `["skills"]`: `list` is the library, `market` is GitHub. */
export const skillsQueries = {
  list: (scope: "mine" | "all", filters: SkillListFilters = {}) =>
    pageInfiniteOptions<Skill>(
      ["skills", "list", scope, filters],
      "/api/skills",
      listParams(scope, filters),
    ),
  /** Under `list`, so whatever refreshes the library refreshes its counts. */
  summary: (scope: "mine" | "all", filters: SkillListFilters = {}) =>
    queryOptions({
      queryKey: ["skills", "list", "summary", scope, filters],
      queryFn: () => skillsApi.summary(scope, filters),
    }),
  history: (id: string) =>
    queryOptions({ queryKey: ["skills", "history", id], queryFn: () => skillsApi.history(id) }),
  overview: (botId: string) =>
    queryOptions({
      queryKey: ["skills", "overview", botId],
      queryFn: () => skillsApi.overview(botId),
    }),
  suggestions: () =>
    pageInfiniteOptions<Suggestion>(
      ["skills", "market", "suggestions"],
      "/api/skills/market/suggestions",
    ),
  /** `text` is the submitted text (`q` in the address). */
  market: (text: string) =>
    queryOptions({
      queryKey: ["skills", "market", "source", text],
      queryFn: async (): Promise<MarketAnswer> =>
        looksLikeSource(text)
          ? { kind: "repo", repo: await skillsApi.repo(text) }
          : { kind: "search", text, result: await skillsApi.search(text) },
    }),
};
