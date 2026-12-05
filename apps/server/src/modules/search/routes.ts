import { Elysia } from "elysia";
import { z } from "zod";
import { AccessError, type createIdentityAccess } from "../identity/access";
import { SEARCH_KINDS, SEARCH_MAX, type SearchService } from "./service";
import { accessFail, fail, out } from "../http-response";
import { pageArray, pageQuery } from "../pagination";

export type SearchServices = {
  access: ReturnType<typeof createIdentityAccess>;
  search: SearchService;
};
const query = z.object({
  q: z.string().max(200),
  kinds: z
    .string()
    .optional()
    .transform((v) => (v ? v.split(",").map((k) => (k === "wiki" ? "memory" : k)) : undefined)) // `wiki` is the old name of `memory`
    .pipe(z.array(z.enum(SEARCH_KINDS)).max(SEARCH_KINDS.length).optional()),
  ...pageQuery.shape,
});

/** Typed as a bare Elysia on purpose: app.ts chains every module and TypeScript gives up on the combined route type past this size. */
export function createSearchRoutes({ access, search }: SearchServices): Elysia<"/api"> {
  const routes = new Elysia({ prefix: "/api", normalize: false }).get(
    "/search",
    async ({ request }) => {
      try {
        const actor = await access.requireActive(request.headers);
        const p = query.parse(Object.fromEntries(new URL(request.url).searchParams));
        // Ranked hits have no key to resume from, so a page is a slice of the best SEARCH_MAX.
        const hits = await search.search(actor, p.q, { kinds: p.kinds, limit: SEARCH_MAX });
        return out(pageArray(hits, p));
      } catch (e) {
        if (e instanceof AccessError) return accessFail(e);
        if (e instanceof z.ZodError)
          return fail(400, "INVALID_REQUEST", "Check the details and try again.");
        return fail(500, "UNAVAILABLE", "Something went wrong. Please retry.");
      }
    },
  );
  return routes as never;
}
