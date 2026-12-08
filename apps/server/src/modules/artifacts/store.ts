import { rm } from "node:fs/promises";
import { notifyArtifactPublished } from "./published";
import { basename } from "node:path";
import type { Database } from "@zetta/db";
import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  isNull,
  ne,
  sql,
  type SQLWrapper,
} from "@zetta/db/query";
import { artifact, type ArtifactKind } from "@zetta/db/schema/artifacts";
import { routineRun } from "@zetta/db/schema/features";
import { AccessError, type ActiveActor } from "../identity/access";
import { keyset, type PageInput, type SortKey } from "../pagination";
import { readSetting, type SettingsReader } from "../settings/service";
import { ArtifactFileError, artifactPath, classify, saveContent, savePath } from "./storage";

export type Artifact = typeof artifact.$inferSelect;
export type ArtifactSource = { path: string; codeDir: string } | { content: string };
export type PublishInput = {
  title: string;
  description?: string | undefined;
  fileName?: string | undefined;
  mimeType?: string | undefined;
  source: ArtifactSource;
};
/** Trusted server values for where an artifact came from (never request input). */
export const ARTIFACT_SORTS = ["recent", "oldest", "largest"] as const;
export type ArtifactSort = (typeof ARTIFACT_SORTS)[number];
export type ArtifactOrigin = { botId?: string | null; conversationId?: string | null };
export type ArtifactFilters = {
  botId?: string | undefined;
  kind?: ArtifactKind | undefined;
  q?: string | undefined;
  sort?: ArtifactSort | undefined;
};
/** `latest` lists one row per file (same bot and title), the first of it in list order, with how many older versions it has. */
export const ARTIFACT_VIEWS = ["files", "latest"] as const;
/** `first` lists pinned artifacts before the rest; `mixed` orders them with the rest. */
export const ARTIFACT_PINS = ["first", "mixed"] as const;
export type ArtifactPageFilters = ArtifactFilters & {
  view?: (typeof ARTIFACT_VIEWS)[number] | undefined;
  pins?: (typeof ARTIFACT_PINS)[number] | undefined;
  /** The other versions of this artifact's file. */
  versionsOf?: string | undefined;
};

type SortColumns = {
  id: SQLWrapper;
  pinnedAt: SQLWrapper;
  createdAt: SQLWrapper;
  size: SQLWrapper;
};
/** The keys of one list order. Every key of an order sorts one way, so `oldest` turns the pin time around to keep newest pins first. */
function listOrder(c: SortColumns, sort: ArtifactSort, pins: "first" | "mixed") {
  const direction: "asc" | "desc" = sort === "oldest" ? "asc" : "desc";
  const pinned: SortKey =
    direction === "desc"
      ? { expr: sql`coalesce(${c.pinnedAt}, 'epoch'::timestamptz)`, type: "timestamptz" }
      : {
          expr: sql`lpad((1000000000000000 - coalesce(extract(epoch from ${c.pinnedAt}) * 1000, 0)::bigint)::text, 16, '0')`,
          type: "text",
        };
  const keys: SortKey[] = [
    ...(pins === "first" ? [pinned] : []),
    ...(sort === "largest"
      ? [{ expr: sql`lpad(${c.size}::text, 20, '0')`, type: "text" as const }]
      : []),
    { expr: c.createdAt, type: "timestamptz" },
    { expr: c.id, type: "uuid" },
  ];
  return { keys, direction };
}

const fileNameOf = (v: string) =>
  basename(v)
    // oxlint-disable-next-line no-control-regex -- strips control characters on purpose
    .replace(/[\u0000-\u001f"\\/]/g, "_")
    .slice(0, 200);

/**
 * `settings` supplies `artifactsQuota`, the total bytes one person may keep (default 5 GB), read on every use. Nothing is deleted to make
 * room: a publish over it is refused. Without it the registry default counts.
 */
export function createArtifactStore(db: Database, root?: string, settings?: SettingsReader) {
  const mine = (a: ActiveActor, id: string) =>
    and(eq(artifact.id, id), eq(artifact.ownerUserId, a.userId));
  const matching = (a: ActiveActor, f: ArtifactFilters) =>
    and(
      eq(artifact.ownerUserId, a.userId),
      f.botId ? eq(artifact.botId, f.botId) : undefined,
      f.kind ? eq(artifact.kind, f.kind) : undefined,
      f.q ? sql`${artifact.title} ilike ${`%${f.q.replace(/[\\%_]/g, "\\$&")}%`}` : undefined,
    );
  return {
    /** One page of metadata rows. In the `latest` view each row also has `olderCount`. */
    async listPage(a: ActiveActor, f: ArtifactPageFilters = {}, input: PageInput = {}) {
      const sort = f.sort ?? "recent";
      const pins = f.pins ?? "first";
      const name = `${sort}:${pins}`;
      if (f.view === "latest" && !f.versionsOf) {
        const inner = listOrder(artifact, sort, pins);
        const order = sql.join(
          inner.keys.map((key) => sql`${key.expr} ${sql.raw(inner.direction)}`),
          sql`, `,
        );
        const file = sql`${artifact.botId}, lower(btrim(${artifact.title}))`;
        const ranked = db
          .select({
            id: artifact.id,
            pinnedAt: artifact.pinnedAt,
            createdAt: artifact.createdAt,
            size: artifact.size,
            nth: sql<number>`row_number() over (partition by ${file} order by ${order})`.as("nth"),
            olderCount: sql<number>`(count(*) over (partition by ${file}) - 1)::int`.as(
              "older_count",
            ),
          })
          .from(artifact)
          .where(matching(a, f))
          .as("ranked");
        const outer = listOrder(ranked, sort, pins);
        const k = keyset(outer.keys, outer.direction, input, name);
        const heads = await db
          .select({
            ...getTableColumns(artifact),
            olderCount: ranked.olderCount,
            cursorKey: k.key,
          })
          .from(ranked)
          .innerJoin(artifact, eq(artifact.id, ranked.id))
          .where(and(eq(ranked.nth, 1), k.after))
          .orderBy(...k.orderBy)
          .limit(k.limit);
        return k.page(heads);
      }
      const head = f.versionsOf ? await this.get(a, f.versionsOf) : undefined;
      const order = listOrder(artifact, sort, pins);
      const k = keyset(order.keys, order.direction, input, name);
      const rows = await db
        .select({ ...getTableColumns(artifact), cursorKey: k.key })
        .from(artifact)
        .where(
          and(
            matching(a, f),
            head
              ? and(
                  ne(artifact.id, head.id),
                  head.botId ? eq(artifact.botId, head.botId) : isNull(artifact.botId),
                  sql`lower(btrim(${artifact.title})) = lower(btrim(${head.title}))`,
                )
              : undefined,
            k.after,
          ),
        )
        .orderBy(...k.orderBy)
        .limit(k.limit);
      return k.page(rows);
    },
    /** Metadata only: the list never reads file content. */
    list: (a: ActiveActor, f: ArtifactFilters = {}) =>
      db
        .select()
        .from(artifact)
        .where(matching(a, f))
        .orderBy(
          // Pinned first, then the chosen order.
          sql`${artifact.pinnedAt} desc nulls last`,
          ...(f.sort === "oldest"
            ? [asc(artifact.createdAt)]
            : f.sort === "largest"
              ? [desc(artifact.size), desc(artifact.createdAt)]
              : [desc(artifact.createdAt)]),
        )
        .limit(200),
    /** Bytes this user keeps. The same bytes published twice count once, like on disk. */
    async usage(a: ActiveActor) {
      const [r] = await db
        .select({ used: sql<number>`coalesce(sum(size), 0)::float8` })
        .from(
          db
            .selectDistinctOn([artifact.sha256], { size: artifact.size })
            .from(artifact)
            .where(eq(artifact.ownerUserId, a.userId))
            .as("kept"),
        );
      // The organization id is passed here when workspaces exist.
      return { used: r?.used ?? 0, quota: await readSetting(settings, "artifactsQuota") };
    },
    async setPinned(a: ActiveActor, id: string, pinned: boolean) {
      const [row] = await db
        .update(artifact)
        .set({ pinnedAt: pinned ? new Date() : null })
        .where(mine(a, id))
        .returning();
      if (!row) throw new AccessError("NOT_FOUND");
      return row;
    },
    async get(a: ActiveActor, id: string) {
      const [row] = await db.select().from(artifact).where(mine(a, id));
      if (!row) throw new AccessError("NOT_FOUND");
      return row;
    },
    /** The row plus where its bytes are on disk. */
    async file(a: ActiveActor, id: string) {
      const row = await this.get(a, id);
      return { row, path: artifactPath(a.userId, row.sha256, root) };
    },
    /** Stores the bytes, then the row. Throws `ArtifactFileError` when the source is missing, empty or too large. */
    async publish(a: ActiveActor, v: PublishInput, origin: ArtifactOrigin = {}) {
      const saved =
        "path" in v.source
          ? await savePath(a.userId, v.source.path, v.source.codeDir, root)
          : { ...(await saveContent(a.userId, v.source.content, root)), fileName: "" };
      const unlink = async () => {
        const [other] = await db
          .select({ id: artifact.id })
          .from(artifact)
          .where(and(eq(artifact.ownerUserId, a.userId), eq(artifact.sha256, saved.sha256)))
          .limit(1);
        if (!other) await rm(artifactPath(a.userId, saved.sha256, root), { force: true });
      };
      const { used, quota } = await this.usage(a);
      const [same] = await db
        .select({ id: artifact.id })
        .from(artifact)
        .where(and(eq(artifact.ownerUserId, a.userId), eq(artifact.sha256, saved.sha256)))
        .limit(1);
      if (!same && used + saved.size > quota) {
        await unlink();
        throw new ArtifactFileError("QUOTA");
      }
      const fileName = fileNameOf(
        v.fileName ||
          saved.fileName ||
          `${v.title}.${/^\s*<(!doctype|html)/i.test((v.source as { content?: string }).content ?? "") ? "html" : "md"}`,
      );
      const { mimeType, kind } = classify(fileName, v.mimeType);
      // A routine's chat is reused between runs, so the run still marked running is the one that made this file.
      const [run] = origin.conversationId
        ? await db
            .select({ id: routineRun.id })
            .from(routineRun)
            .where(
              and(
                eq(routineRun.conversationId, origin.conversationId),
                eq(routineRun.status, "running"),
              ),
            )
            .orderBy(desc(routineRun.startedAt))
            .limit(1)
        : [];
      const [row] = await db
        .insert(artifact)
        .values({
          ownerUserId: a.userId,
          botId: origin.botId ?? null,
          conversationId: origin.conversationId ?? null,
          routineRunId: run?.id ?? null,
          title: v.title,
          description: v.description ?? "",
          fileName,
          mimeType,
          kind,
          size: saved.size,
          sha256: saved.sha256,
        })
        .returning();
      notifyArtifactPublished(row!);
      return row!;
    },
    async remove(a: ActiveActor, id: string) {
      const [row] = await db.delete(artifact).where(mine(a, id)).returning();
      if (!row) throw new AccessError("NOT_FOUND");
      // Content-addressed: keep the bytes while another row of this user still points at them.
      const [other] = await db
        .select({ id: artifact.id })
        .from(artifact)
        .where(
          and(
            eq(artifact.ownerUserId, a.userId),
            eq(artifact.sha256, row.sha256),
            ne(artifact.id, row.id),
          ),
        )
        .limit(1);
      if (!other) await rm(artifactPath(a.userId, row.sha256, root), { force: true });
      return row;
    },
  };
}
export type ArtifactStore = ReturnType<typeof createArtifactStore>;
export { ArtifactFileError };
