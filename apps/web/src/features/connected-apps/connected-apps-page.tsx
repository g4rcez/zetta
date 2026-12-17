import { AppWindowIcon, PlugsConnectedIcon } from "@phosphor-icons/react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { LoadMore } from "@/components/load-more";
import { PageFrame, PageHeader } from "@/components/page-header";
import { Button, Input } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { flatItems } from "@/lib/page";
import { errorCode, errorMessage } from "../chat/chat-client";
import { Badge, Empty, Loading } from "../shared/ui";
import {
  connectApp,
  connectedAppsKey,
  connectedAppsQueries,
  disconnectApp,
  type CatalogApp,
  type CatalogCategory,
} from "./connected-apps-api";
import { withConnectedAppsSearch, type ConnectedAppsSearch } from "./connected-apps-search";

type SetSearch = (next: ConnectedAppsSearch, how: "push" | "replace") => void;

function CategoryFilter({
  search,
  setSearch,
  categories,
}: {
  search: ConnectedAppsSearch;
  setSearch: SetSearch;
  categories: CatalogCategory[];
}) {
  const { t } = useTranslation(["connectedApps"]);
  const pick = (category: string | undefined) =>
    setSearch(withConnectedAppsSearch(search, { category }), "push");
  return (
    <div role="group" aria-label={t("filter.category")} className="flex flex-wrap gap-2">
      <Button
        size="sm"
        variant={search.category ? "outline" : "default"}
        aria-pressed={!search.category}
        onClick={() => pick(undefined)}
      >
        {t("filter.all")}
      </Button>
      {categories.map((c) => (
        <Button
          key={c.slug}
          size="sm"
          variant={search.category === c.slug ? "default" : "outline"}
          aria-pressed={search.category === c.slug}
          onClick={() => pick(c.slug)}
        >
          {c.name}
        </Button>
      ))}
    </div>
  );
}

type CardProps = {
  app: CatalogApp;
  busy: boolean;
  onConnect: () => void;
  onDisconnect: () => void;
};
function AppCard({ app, busy, onConnect, onDisconnect }: CardProps) {
  const { t } = useTranslation(["connectedApps"]);
  return (
    <li className="flex min-w-0 flex-col gap-2 rounded-xl border bg-card p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <AppWindowIcon aria-hidden="true" className="size-6 shrink-0 text-muted-foreground" />
          <h3 className="truncate text-sm font-medium">{app.name}</h3>
        </div>
        {app.connected ? (
          <Badge tone="success">{t("state.connected")}</Badge>
        ) : app.allowed ? (
          <Badge tone="warning">{t("state.notConnected")}</Badge>
        ) : null}
      </div>
      {app.description && (
        <p className="line-clamp-2 text-xs text-pretty text-muted-foreground">{app.description}</p>
      )}
      <p className="text-xs text-muted-foreground">
        {app.categories.map((c) => c.name).join(" · ")}
        {app.categories.length > 0 && app.toolsCount > 0 ? " · " : ""}
        {app.toolsCount > 0 ? t("card.tools", { count: app.toolsCount }) : ""}
      </p>
      <div className="mt-auto pt-1">
        {app.connected ? (
          <Button size="sm" variant="outline" disabled={busy} onClick={onDisconnect}>
            {t("card.disconnect")}
            <span className="sr-only"> {app.name}</span>
          </Button>
        ) : (
          <Button size="sm" disabled={busy} onClick={onConnect}>
            {t("card.connect")}
            <span className="sr-only"> {app.name}</span>
          </Button>
        )}
      </div>
    </li>
  );
}

/** Not signed in to Composio yet: the plugin comes first, and the page says so with the way there. */
function NeedsPlugin() {
  const { t } = useTranslation(["connectedApps"]);
  return (
    <Empty>
      <p>{t("needsPlugin.text")}</p>
      <p className="mt-2">
        <Link to="/plugins/$pluginId" params={{ pluginId: "composio" }} className="underline">
          {t("needsPlugin.link")}
        </Link>
      </p>
    </Empty>
  );
}

/**
 * Connected apps: every app Composio offers, with the person's own state on each. Connecting one adds it to their list and sends them to
 * Composio's page to sign in; what bots may do with it (read, change, send) is the plugin's rule, not this page's. Text and category are in
 * the address.
 */
export function ConnectedAppsPage({
  search,
  setSearch,
}: {
  search: ConnectedAppsSearch;
  setSearch: SetSearch;
}) {
  const { t } = useTranslation(["connectedApps"]);
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const { data, error, fetchNextPage, hasNextPage, isFetchingNextPage } = useInfiniteQuery(
    connectedAppsQueries.list(search),
  );
  const apps = flatItems(data);
  const categories = data?.pages[0]?.categories ?? [];

  const act = async (slug: string, work: () => Promise<void>) => {
    setBusy(slug);
    setProblem(undefined);
    try {
      await work();
      await qc.invalidateQueries({ queryKey: connectedAppsKey });
    } catch (failure) {
      setProblem(errorMessage(failure));
    } finally {
      setBusy(undefined);
    }
  };
  const connect = (app: CatalogApp) =>
    act(app.slug, async () => {
      const url = await connectApp(app.slug, app.allowed);
      if (url) window.location.assign(url);
    });

  return (
    <PageFrame width="column">
      <PageHeader icon={PlugsConnectedIcon} title={t("page.title")} lede={t("page.lede")} />
      <section aria-label={t("filter.region")} className="space-y-3">
        <Input
          title={t("filter.search")}
          name="q"
          type="search"
          value={search.q ?? ""}
          onChange={(e) =>
            setSearch(withConnectedAppsSearch(search, { q: e.target.value }), "replace")
          }
        />
        {categories.length > 0 && (
          <CategoryFilter search={search} setSearch={setSearch} categories={categories} />
        )}
      </section>
      {problem && (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
      {error ? (
        errorCode(error) === "NOT_FOUND" ? (
          <NeedsPlugin />
        ) : (
          <p role="alert" className="text-sm text-destructive">
            {t("page.loadError")}
          </p>
        )
      ) : !data ? (
        <Loading />
      ) : apps.length === 0 ? (
        <Empty>{search.q || search.category ? t("page.emptyFiltered") : t("page.empty")}</Empty>
      ) : (
        <>
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {apps.map((app) => (
              <AppCard
                key={app.slug}
                app={app}
                busy={busy === app.slug}
                onConnect={() => void connect(app)}
                onDisconnect={() =>
                  void act(app.slug, async () => void (await disconnectApp(app.slug)))
                }
              />
            ))}
          </ul>
          <LoadMore
            hasMore={Boolean(hasNextPage)}
            loading={isFetchingNextPage}
            onMore={() => void fetchNextPage()}
            label={t("page.loadMore")}
          />
          <p className="text-xs text-pretty text-muted-foreground">
            {t("page.bots")}{" "}
            <Link to="/plugins/$pluginId" params={{ pluginId: "composio" }} className="underline">
              {t("page.botsLink")}
            </Link>
          </p>
        </>
      )}
    </PageFrame>
  );
}
