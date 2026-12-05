import { AppWindowIcon, MagnifyingGlassIcon } from "@phosphor-icons/react";
import { useInfiniteQuery, useQueries } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { LoadMore } from "@/components/load-more";
import { Button, Input } from "@/components/ui";
import { flatItems } from "@/lib/page";
import { Trans, useTranslation } from "@/i18n";
import { errorMessage } from "../chat/chat-client";
import { relativeTime } from "../shared/relative-time";
import { Badge, card, Empty, Loading } from "../shared/ui";
import { appsQueries, type AppSummary, type ToolHit } from "./apps-api";
import type { AppsSearch } from "./apps-search";

type Tab = "apps" | "tools";
const TABS = [
  { id: "apps", labelKey: "apps:title" },
  { id: "tools", labelKey: "apps:tools" },
] as const satisfies readonly { id: Tab; labelKey: string }[];

/** The address of an app: its slug for the person's own, its id for a team app (two people may use the same slug). */
export const appRef = (a: Pick<AppSummary, "slug" | "id" | "ownerUserId">, userId: string) =>
  a.ownerUserId === userId ? a.slug : a.id;

/**
 * Apps: code that was published so bots, routines and workflows can call its tools. The apps you can use, and a search over every tool.
 * Writing one happens in the Playground; this page is where it is published, guarded and handed to bots.
 */
export function AppsPage({
  userId,
  search,
  setSearch,
}: {
  userId: string;
  /** The view, as it is in the address. */
  search: AppsSearch;
  setSearch: (
    patch: Partial<Record<keyof AppsSearch, string | undefined>>,
    options?: { replace?: boolean },
  ) => void;
}) {
  const { t } = useTranslation(["apps"]);
  const tab: Tab = search.tab ?? "apps";
  const list = useInfiniteQuery({ ...appsQueries.list(), enabled: tab === "apps" });
  const apps = flatItems(list.data);
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-6xl min-w-0 space-y-6 p-4 md:p-8">
        <header className="flex items-start gap-3 border-b pb-5">
          <span
            aria-hidden="true"
            className="grid size-10 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary"
          >
            <AppWindowIcon className="size-5" />
          </span>
          <div className="min-w-0">
            <h1 className="flex items-center gap-2 text-2xl text-balance">{t("title")}</h1>
            <p className="text-sm text-pretty text-muted-foreground">{t("list.intro")}</p>
          </div>
        </header>
        <div role="group" aria-label={t("title")} className="flex gap-1">
          {TABS.map((item) => (
            <Button
              key={item.id}
              size="sm"
              variant={tab === item.id ? "default" : "outline"}
              aria-pressed={tab === item.id}
              onClick={() => setSearch({ tab: item.id === "tools" ? "tools" : undefined })}
            >
              {t(item.labelKey)}
            </Button>
          ))}
        </div>
        {tab === "apps" ? (
          list.isPending ? (
            <Loading />
          ) : list.error && !list.data ? (
            <p role="alert" className="text-sm text-destructive">
              {errorMessage(list.error)}
            </p>
          ) : (
            <>
              <AppCards apps={apps} userId={userId} />
              {list.hasNextPage && (
                <LoadMore
                  hasMore
                  loading={list.isFetchingNextPage}
                  onMore={() => void list.fetchNextPage()}
                />
              )}
            </>
          )
        ) : (
          <ToolsTab userId={userId} search={search} setSearch={setSearch} />
        )}
      </div>
    </div>
  );
}

function AppCards({ apps, userId }: { apps: AppSummary[]; userId: string }) {
  const { t } = useTranslation(["apps"]);
  if (!apps.length)
    return (
      <Empty>
        <Trans
          t={t}
          i18nKey="list.empty"
          components={{
            playground: <Link to="/playground" className="underline" />,
            code: <code />,
          }}
        />
      </Empty>
    );
  return (
    <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {apps.map((a) => (
        <li key={a.id} className={`${card} min-w-0 space-y-2`}>
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <h2 className="truncate text-base">
                <Link
                  to="/apps/$ref"
                  params={{ ref: appRef(a, userId) }}
                  className="hover:underline"
                >
                  {a.name}
                </Link>
              </h2>
              <p className="truncate text-xs text-muted-foreground">
                {/* Not translated: "v2" is the mark of a version in every language. */}
                {a.slug} · {a.version ? `v${a.version}` : t("notPublished")} ·{" "}
                {t("count.tools", { count: a.tools })}
              </p>
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1">
              {a.ui && <Badge tone="success">{t("list.hasPage")}</Badge>}
              <Badge tone={a.visibility === "team" ? "info" : "neutral"}>
                {a.ownerUserId !== userId
                  ? t("teamApp")
                  : a.visibility === "team"
                    ? t("list.shared")
                    : t("private")}
              </Badge>
            </div>
          </div>
          {a.description && (
            <p className="line-clamp-2 text-sm text-pretty text-muted-foreground">
              {a.description}
            </p>
          )}
          {a.accounts.length > 0 && (
            <p className="text-xs text-muted-foreground">
              {t("list.needs", { accounts: a.accounts.join(", ") })}
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            {t("list.updated", { when: relativeTime(a.updatedAt) })}
          </p>
        </li>
      ))}
    </ul>
  );
}

const appsBySlug = (found: readonly { data?: AppSummary | undefined }[]) =>
  new Map(found.flatMap((q) => (q.data ? [[q.data.slug, q.data] as const] : [])));

function ToolsTab({
  userId,
  search,
  setSearch,
}: {
  userId: string;
  search: AppsSearch;
  setSearch: (patch: Partial<Record<keyof AppsSearch, string | undefined>>) => void;
}) {
  const { t } = useTranslation(["apps"]);
  // The box holds a draft; it reaches the address when the person submits, so Back and a pasted link show the same results.
  const [draft, setDraft] = useState(search.q ?? "");
  useEffect(() => setDraft(search.q ?? ""), [search.q]);
  const results = useInfiniteQuery(appsQueries.tools(search.q ?? "", ""));
  const hits = flatItems<ToolHit>(results.data);
  // A hit names its app by slug: each app on screen is read by it, for the address its row opens.
  const bySlug = useQueries({
    queries: [...new Set(hits.map((h) => h.app))].map((slug) => ({
      ...appsQueries.detail(slug),
      retry: false,
    })),
    combine: appsBySlug,
  });
  return (
    <div className="space-y-4">
      <form
        role="search"
        className="flex items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setSearch({ q: draft.trim() || undefined });
        }}
      >
        <div className="min-w-0 flex-1">
          <Input
            title={t("list.searchTools")}
            value={draft}
            maxLength={200}
            placeholder={t("list.searchExample")}
            onChange={(e) => setDraft(e.target.value)}
          />
        </div>
        <Button type="submit" size="sm">
          <MagnifyingGlassIcon aria-hidden="true" /> {t("list.search")}
        </Button>
      </form>
      {results.isPending ? (
        <Loading />
      ) : results.error ? (
        <p role="alert" className="text-sm text-destructive">
          {errorMessage(results.error)}
        </p>
      ) : !hits.length && !results.hasNextPage ? (
        <Empty>{t("list.noTools")}</Empty>
      ) : (
        <ul className="divide-y overflow-hidden rounded-lg border bg-card">
          {hits.map((hit) => (
            <ToolRow key={hit.path} tool={hit} app={bySlug.get(hit.app)} userId={userId} />
          ))}
          {results.hasNextPage && (
            <LoadMore
              as="li"
              hasMore
              loading={results.isFetchingNextPage}
              onMore={() => void results.fetchNextPage()}
            />
          )}
        </ul>
      )}
    </div>
  );
}

function ToolRow({
  tool,
  app,
  userId,
}: {
  tool: ToolHit;
  app: AppSummary | undefined;
  userId: string;
}) {
  const { t } = useTranslation(["apps"]);
  const body = (
    <>
      <code className="block truncate text-xs">{tool.path}</code>
      <span className="block text-muted-foreground">{tool.description}</span>
    </>
  );
  return (
    <li className="flex min-w-0 items-start justify-between gap-3 px-4 py-3 text-sm">
      <div className="min-w-0">
        {app ? (
          <Link to="/apps/$ref" params={{ ref: appRef(app, userId) }} className="block min-w-0">
            {body}
          </Link>
        ) : (
          body
        )}
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1">
        <Badge tone={tool.kind === "mutation" ? "warning" : "neutral"}>
          {tool.kind === "mutation" ? t("kind.mutation") : t("kind.query")}
        </Badge>
        <span className="text-xs text-muted-foreground">{tool.policy}</span>
      </div>
    </li>
  );
}
