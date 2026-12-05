/**
 * The bot reads of the server, for the web tests' fake `fetch`: the list (a page, `?ids=`, `?kind=`, `?q=` and the other filters), one
 * bot, the counts and the statuses. Anything else, writes included, answers `undefined` and stays with the test.
 */
type FakeBot = {
  id: string;
  name: string;
  kind?: string | undefined;
  role?: string | undefined;
  description?: string | undefined;
  canEdit?: boolean | undefined;
  onboarded?: boolean | undefined;
  harness?: string | undefined;
  version?: number | undefined;
};

const handle = (name: string) => name.replace(/\s+/g, "").toLowerCase();

function matches(bot: FakeBot, params: URLSearchParams) {
  const q = params.get("q")?.trim().toLowerCase();
  const search = params.get("search") ?? "name";
  if (q && search === "handle" && !handle(bot.name).startsWith(handle(q))) return false;
  if (q && search === "card") {
    const card = `${bot.name} ${bot.role ?? ""} ${bot.description ?? ""}`.toLowerCase();
    if (!card.includes(q)) return false;
  }
  if (q && search === "name" && !q.split(/\s+/).every((w) => handle(bot.name).includes(w)))
    return false;
  const ids = params.get("ids");
  if (ids !== null && !ids.split(",").includes(bot.id)) return false;
  if (params.get("kind") && (bot.kind ?? "specialist") !== params.get("kind")) return false;
  if (params.get("owner") === "me" && bot.canEdit === false) return false;
  if (params.get("setup") === "ready" && bot.onboarded === false) return false;
  return !params.get("harness") || bot.harness === params.get("harness");
}

/** One page, the cursor being where the next one starts. */
function page<T>(items: readonly T[], params: URLSearchParams) {
  const from = Number(params.get("cursor") ?? 0);
  const limit = Math.min(Number(params.get("limit") ?? 50), 100);
  const next = from + limit;
  return {
    items: items.slice(from, next),
    nextCursor: next < items.length ? String(next) : null,
  };
}

export function answerBots(
  input: URL | string | Request,
  bots: readonly FakeBot[],
  {
    method = "GET",
    statuses = [],
  }: { method?: string | undefined; statuses?: readonly { botId: string }[] } = {},
): Response | undefined {
  const url = new URL(input instanceof Request ? input.url : String(input), "http://fake.invalid");
  const params = url.searchParams;
  if (method !== "GET") return;
  if (url.pathname === "/api/bots")
    return Response.json(
      page(
        bots.filter((b) => matches(b, params)),
        params,
      ),
    );
  if (url.pathname === "/api/bots/summary")
    return Response.json({
      total: bots.length,
      matching: bots.filter((b) => matches(b, params)).length,
    });
  if (url.pathname === "/api/bots/status") {
    const ids = params.get("ids")?.split(",");
    return Response.json(
      page(
        statuses.filter((s) => !ids || ids.includes(s.botId)),
        params,
      ),
    );
  }
  const one = /^\/api\/bots\/([^/]+)$/.exec(url.pathname)?.[1];
  const found = one && bots.find((b) => b.id === one);
  return found ? Response.json({ bot: found }) : undefined;
}
