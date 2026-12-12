import { Alert } from "@g4rcez/components/alert";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { Trans, useTranslation } from "@/i18n";
import { Response } from "../chat/response";
import { Badge, Empty, Loading } from "../shared/ui";
import { decodeDraft, type MemoryDraft } from "./draft";
import { useMemoryLinks } from "./use-memory-index";
import { memoryError, memoryQueries, type Relation } from "./memory-api";

function Shell({ title, children }: { title: string; children: ReactNode }) {
  const { t } = useTranslation(["memory"]);
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-4xl space-y-5 p-4 md:p-8">
        <nav aria-label={t("general.breadcrumb")} className="text-sm text-muted-foreground">
          <Link to="/memory" className="hover:underline">
            {t("general.title")}
          </Link>{" "}
          / {title}
        </nav>
        {children}
      </div>
    </div>
  );
}

function Draft({ note, children }: { note: ReactNode; children?: ReactNode }) {
  const { t } = useTranslation(["memory"]);
  return (
    <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
      <Badge tone="warning">{t("draft.badge")}</Badge>
      {note} {t("draft.notSaved")}
      {children}
    </p>
  );
}

/** What the change would do to an item that exists, shown on the item as it is now (patch: as it would be after). */
const NOTE_KEY = {
  link: "memory:draft.link",
  confirm: "memory:draft.confirm",
  sources: "memory:draft.sources",
  archive: "memory:draft.archive",
  mark_stale: "memory:draft.markStale",
} as const satisfies Record<"link" | "confirm" | "sources" | "archive" | "mark_stale", string>;
/** The kinds of link a draft can name, by the id it carries; any other text is shown as it is. */
const RELATION_ID_KEY = {
  related: "memory:relationId.related",
  "depends-on": "memory:relationId.dependsOn",
  "part-of": "memory:relationId.partOf",
  supersedes: "memory:relationId.supersedes",
} as const satisfies Record<Relation, string>;

function Change({ draft }: { draft: Exclude<MemoryDraft, { action: "write" }> }) {
  const { t } = useTranslation(["memory"]);
  const { data: detail, error: failure } = useQuery(memoryQueries.item(draft.slug));
  const error = failure ? memoryError(failure) : undefined;
  // The change's own text and the item's: either can hold the links the preview shows.
  const memoryLinks = useMemoryLinks(
    `${detail?.page.content ?? ""}\n${"content" in draft ? draft.content : ""}`,
  );
  if (error && !detail)
    return (
      <Shell title={draft.slug}>
        <Alert theme="danger">{error}</Alert>
      </Shell>
    );
  if (!detail)
    return (
      <Shell title={draft.slug}>
        <Loading />
      </Shell>
    );
  const p = detail.page;
  const hits = draft.action === "patch" ? p.content.split(draft.match).length - 1 : 0;
  const content =
    draft.action === "patch" && draft.match && hits === 1
      ? p.content.replace(draft.match, () => draft.content)
      : p.content;
  return (
    <Shell title={p.title}>
      <header className="space-y-2">
        <h1 className="text-balance">{p.title}</h1>
        {draft.action === "patch" ? (
          <Draft note={hits === 1 ? t("draft.patched") : t("draft.patchFails")} />
        ) : (
          <Draft note={t(NOTE_KEY[draft.action])}>
            {draft.action === "link" && (
              <span>
                {Object.hasOwn(RELATION_ID_KEY, draft.relation)
                  ? t(RELATION_ID_KEY[draft.relation as Relation])
                  : draft.relation}{" "}
                → <code>[[{draft.to}]]</code>
              </span>
            )}
          </Draft>
        )}
      </header>
      <article className="rounded-xl border bg-card p-5">
        <Response text={content} memoryLinks={memoryLinks} />
      </article>
    </Shell>
  );
}

/** Read-only preview of what a bot wants to do to the memory. The state is in the URL; nothing is written. */
export function MemoryDraftPage({ d }: { d: string | undefined }) {
  const { t } = useTranslation(["memory"]);
  const draft = decodeDraft(d);
  const memoryLinks = useMemoryLinks(draft?.action === "write" ? draft.content : undefined);
  if (!draft)
    return (
      <Shell title={t("draft.notFound")}>
        <h1>{t("draft.notFound")}</h1>
        <Empty>{t("draft.empty")}</Empty>
      </Shell>
    );
  if (draft.action !== "write") return <Change draft={draft} />;
  return (
    <Shell title={draft.title}>
      <header className="space-y-2">
        <h1 className="text-balance">{draft.title}</h1>
        <Draft
          note={
            <Trans
              t={t}
              i18nKey="draft.wouldSave"
              values={{ slug: draft.slug }}
              components={{ code: <code /> }}
            />
          }
        />
        {draft.tags.length > 0 && (
          <p className="flex flex-wrap gap-1.5">
            {draft.tags.map((tag) => (
              <Badge key={tag}>#{tag}</Badge>
            ))}
          </p>
        )}
      </header>
      {draft.howto && (
        <section
          aria-label={t("general.whenToUse")}
          className="rounded-lg border bg-muted/40 p-4 text-sm"
        >
          <h2 className="text-xs font-medium text-muted-foreground">{t("general.whenToUse")}</h2>
          <p className="mt-1">{draft.howto}</p>
        </section>
      )}
      <article className="rounded-xl border bg-card p-5">
        <Response text={draft.content} memoryLinks={memoryLinks} />
      </article>
    </Shell>
  );
}
