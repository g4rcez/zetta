import { Alert } from "@g4rcez/components/alert";
import { useQuery } from "@tanstack/react-query";
import { Link, useBlocker } from "@tanstack/react-router";
import { ChatCircleTextIcon, CheckIcon, CopyIcon, LinkIcon } from "@phosphor-icons/react";
import { useEffect, useRef, useState, type FormEvent } from "react";

import { LoadMore } from "@/components/load-more";
import { Button, Modal } from "@/components/ui";
import { useTimeFormat } from "@/features/preferences/preferences";
import { formatDateTime } from "@/features/preferences/time-format";
import { intlLocale, Trans, useTranslation } from "@/i18n";
import { ApiError, call, errorMessage } from "../chat/chat-client";
import { useBots } from "../chat/use-bots";
import { Response } from "../chat/response";
import { Badge, ConfirmButton, Empty, Loading } from "../shared/ui";
import { useCopy } from "../shared/use-copy";
import { AddLinkPanel } from "./add-link-panel";
import { AssistPanel } from "./assist-panel";
import { AskBox } from "./ask-box";
import { Fields, contentFields, metaFields } from "./item-fields";
import { LinkLists, SourceList, VersionList } from "./item-side";
import { MiniGraph } from "./mini-graph";
import { SharedItem } from "./shared-item";
import { useAction } from "./use-action";
import { appendLink } from "./memory-links";
import { useMemoryLinks } from "./use-memory-index";
import { useProjectPages } from "../projects/use-projects";
import { useTeamPages } from "../teams/use-teams";
import {
  BOT_ACCESS_KEY,
  STATUS_KEY,
  TYPE_KEY,
  path,
  memoryError,
  memoryQueries,
  type Author,
} from "./memory-api";

/** Where a web source came from, as a link that leaves the app. */
function OriginLink({ href }: { href: string }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="break-all hover:underline">
      {href}
    </a>
  );
}

/** The page of one item: what it says, when to use it, what it links to, where it came from, and its versions. */
export function MemoryItemPage({
  slug,
  edit,
  assist,
}: {
  slug: string;
  edit: boolean;
  assist?: "links" | "tags" | "tidy" | undefined;
}) {
  const { t } = useTranslation(["memory", "common"]);
  const tf = useTimeFormat();
  const [editing, setEditing] = useState(edit);
  const [dirty, setDirty] = useState(false);
  const h1 = useRef<HTMLHeadingElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const [adding, setAdding] = useState(false);
  const [asking, setAsking] = useState(false);

  const query = useQuery(memoryQueries.item(slug));
  const detail = query.data;
  const memoryLinks = useMemoryLinks(detail?.page.content);
  // "" means the item does not exist; any other text is a load error.
  const missing = !query.error
    ? undefined
    : query.error instanceof ApiError && query.error.status === 404
      ? ""
      : memoryError(query.error);
  const { run, feedback, setError } = useAction();
  const { copied, copy } = useCopy(() => setError(t("item.copyFailed")));
  // The first page of bots, and the ones the item and its versions name, read by id when no page holds them.
  const botList = useBots([
    detail?.page.authorBotId,
    detail?.page.updatedByBotId,
    ...(detail?.access === "own" ? detail.history.map((h) => h.botId) : []),
  ]);
  // The teams the item is shared with are read by id when they are not on a loaded page: for their names and their boxes.
  const teamList = useTeamPages({}, detail?.page?.teams);
  const bots = botList.listed ? botList.bots : undefined;
  const teams = teamList.teams;
  // The item's projects are read the same way as its teams.
  const projectList = useProjectPages(detail?.page?.projects);
  const projects = projectList.projects;
  const listError = botList.error ?? teamList.error ?? projectList.error;
  useEffect(() => {
    if (listError) setError(errorMessage(listError));
  }, [listError, setError]);
  useEffect(() => {
    setEditing(edit);
  }, [slug, edit]);
  // Leaving the page with unsaved edits asks first.
  useBlocker({
    shouldBlockFn: async () =>
      dirty &&
      !(await Modal.confirm<boolean>({
        title: t("item.discardTitle"),
        confirm: { text: t("item.discard"), theme: "danger" },
      })),
    enableBeforeUnload: () => dirty,
    disabled: !dirty,
  });

  if (missing !== undefined && !detail)
    return (
      <div className="mx-auto w-full max-w-6xl space-y-4 p-4 md:p-8">
        <h1>{missing === "" ? t("item.notFound") : t("item.loadFailed")}</h1>
        {missing === "" ? (
          <Empty>
            <Trans
              t={t}
              i18nKey="item.missing"
              values={{ slug }}
              components={{
                create: (
                  <Link to="/memory" search={{ create: slug } as never} className="underline" />
                ),
                back: <Link to="/memory" className="underline" />,
              }}
            />
          </Empty>
        ) : (
          <Alert theme="danger">
            {missing}{" "}
            <Button size="xs" variant="outline" onClick={() => void query.refetch()}>
              {t("common:tryAgain")}
            </Button>
          </Alert>
        )}
      </div>
    );
  if (!detail)
    return (
      <div className="mx-auto w-full max-w-6xl p-4 md:p-8">
        <Loading />
      </div>
    );
  if (detail.access === "shared")
    return (
      <div className="h-full overflow-y-auto">
        <SharedItem detail={detail} memoryLinks={memoryLinks} />
      </div>
    );

  const p = detail.page;
  const raw = detail.raw;
  const botName = (id: string | null) => bots?.find((b) => b.id === id)?.name ?? t("item.aBot");
  const who = (by: Author, botId: string | null) =>
    by === "bot" ? botName(botId) : by === "system" ? t("item.sourceCheck") : t("item.you");
  const when = (iso: string) => formatDateTime(iso, tf);
  const save = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    void run(async () => {
      await call(path(p.slug), "PUT", {
        ...contentFields(f),
        // The text of a source is kept unchanged: the form has no content field, and the text goes back as it is.
        ...(raw && { content: p.content }),
        ...metaFields(f),
        expectedVersion: p.version,
      });
      setDirty(false);
      setEditing(false);
      requestAnimationFrame(() => h1.current?.focus());
    }, t("general.saved"));
  };
  const change = (body: object, done: string) => run(() => call(path(p.slug), "PATCH", body), done);
  const teamNames = () =>
    p.teams.map((id) => teams?.find((x) => x.id === id)?.name ?? t("item.aTeam")).join(", ");
  const projectNames = () =>
    (p.projects ?? [])
      .map((id) => projects?.find((x) => x.id === id)?.name ?? t("item.aProject"))
      .join(", ");
  const reach =
    p.type === "all"
      ? t("item.reachShared")
      : p.type === "solo"
        ? t("item.reachSolo", { name: botName(p.authorBotId) })
        : p.type === "teams"
          ? t("item.reachTeams", { teams: teamNames() })
          : p.type === "project"
            ? t("item.reachProjects", { projects: projectNames() })
            : t("item.reachOwner");
  const source = raw && { count: raw.chars, chars: raw.chars.toLocaleString(intlLocale()) };

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-6xl space-y-5 p-4 md:p-8">
        <nav aria-label={t("general.breadcrumb")} className="text-sm text-muted-foreground">
          <Link to="/memory" className="hover:underline">
            {t("general.title")}
          </Link>{" "}
          / {p.title}
        </nav>
        <header className="space-y-3">
          <h1 ref={h1} tabIndex={-1} className="text-balance outline-none">
            {p.title}
          </h1>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-sm">
            <Badge tone={p.type === "all" ? "info" : "neutral"}>{t(TYPE_KEY[p.type])}</Badge>
            {p.botAccess !== "edit" && (
              <Badge tone={p.botAccess === "read" ? "warning" : "neutral"}>
                {t("item.botsBadge", { access: t(BOT_ACCESS_KEY[p.botAccess]).toLowerCase() })}
              </Badge>
            )}
            {p.status !== "current" && (
              <Badge tone={p.status === "stale" ? "warning" : "neutral"}>
                {t(STATUS_KEY[p.status])}
              </Badge>
            )}
            <span className="tabular-nums text-muted-foreground">
              {t("general.score", { score: p.score })}
            </span>
            {p.tags.map((tag) => (
              <Link key={tag} to="/memory" search={{ tag } as never} className="rounded-full">
                <Badge>{tag}</Badge>
              </Link>
            ))}
          </div>
          <p className="text-sm text-muted-foreground">
            {reach}{" "}
            {t("item.version", {
              version: p.version,
              who: who(p.updatedBy, p.updatedByBotId),
              date: when(p.updatedAt),
            })}
          </p>
          {raw && source && (
            <p className="text-sm text-muted-foreground">
              {raw.kind === "url" ? (
                <Trans
                  t={t}
                  i18nKey="item.sourceUrl"
                  count={source.count}
                  values={{ chars: source.chars }}
                  components={{ origin: <OriginLink href={raw.origin} /> }}
                />
              ) : raw.origin ? (
                t("item.sourceFile", { ...source, file: raw.origin })
              ) : (
                t("item.sourcePasted", source)
              )}
            </p>
          )}
          {p.status !== "current" && (
            <p className="text-sm">
              {p.status === "stale" ? t("item.mayBeStale") : t("item.hidden")}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {!editing && (
              <Button size="sm" onClick={() => setEditing(true)}>
                {t("common:edit")}
              </Button>
            )}
            {!editing && (
              <Button size="sm" variant="outline" onClick={() => setAsking((a) => !a)}>
                <ChatCircleTextIcon aria-hidden="true" />
                {t("item.askAbout")}
              </Button>
            )}
            {!editing && (
              <Button size="sm" variant="outline" onClick={() => setAdding((a) => !a)}>
                <LinkIcon aria-hidden="true" />
                {t("general.addLink")}
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setError(undefined);
                void copy(`[[${p.slug}]]`);
              }}
            >
              {copied ? <CheckIcon aria-hidden="true" /> : <CopyIcon aria-hidden="true" />}
              {t("item.copyLink", { slug: p.slug })}
            </Button>
            {p.type !== "all" ? (
              <ConfirmButton
                label={t("item.shareAll")}
                question={t("item.shareQuestion")}
                confirmLabel={t("item.share")}
                onConfirm={() => change({ type: "all" }, t("item.sharedDone"))}
              />
            ) : (
              <Button
                size="sm"
                variant="outline"
                onClick={() => void change({ type: "owner" }, t("item.madePrivate"))}
              >
                {t("item.makePrivate")}
              </Button>
            )}
            {p.status === "current" && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => void change({ status: "stale" }, t("general.markedStale"))}
              >
                {t("general.markStale")}
              </Button>
            )}
            {p.status === "archived" ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => void change({ status: "current" }, t("item.restoredArchive"))}
              >
                {t("item.restoreArchive")}
              </Button>
            ) : (
              <ConfirmButton
                label={t("item.archive")}
                question={t("item.archiveQuestion")}
                confirmLabel={t("item.archive")}
                onConfirm={() => change({ status: "archived" }, t("item.archived"))}
              />
            )}
          </div>
          <span aria-live="polite" className="sr-only">
            {copied ? t("item.copied") : ""}
          </span>
          {feedback}
        </header>
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
          <div className="min-w-0 space-y-5">
            {asking && !editing && (
              <AskBox
                autoFocus
                scope={{ ids: [p.id], label: t("item.onlyUse", { title: p.title }) }}
              />
            )}
            {adding && !editing && (
              <AddLinkPanel
                self={p.slug}
                linked={new Set(detail.links.map((l) => l.slug))}
                onClose={() => setAdding(false)}
                onAdd={(relation, slug) =>
                  run(async () => {
                    await call(path(p.slug), "PUT", {
                      title: p.title,
                      howto: p.howto,
                      tags: p.tags,
                      content: appendLink(p.content, relation, slug),
                      expectedVersion: p.version,
                    });
                    setAdding(false);
                  }, t("item.linkAdded"))
                }
              />
            )}
            {editing ? (
              <form
                key={p.version}
                ref={form}
                onSubmit={save}
                onChange={() => setDirty(true)}
                className="space-y-2 rounded-xl border bg-card p-5"
              >
                <h2 className="text-sm font-medium">{t("common:edit")}</h2>
                <AssistPanel form={form} slug={p.slug} autoAsk={assist} />
                <Fields
                  page={p}
                  contentLocked={raw !== null}
                  meta={p.type !== "all"}
                  bots={bots}
                  teams={teams}
                  unreadTeams={teamList.unread}
                  moreTeams={
                    teamList.hasMore && (
                      <LoadMore hasMore loading={teamList.loadingMore} onMore={teamList.more} />
                    )
                  }
                  projects={projects}
                  unreadProjects={projectList.unread}
                  moreProjects={
                    projectList.hasMore && (
                      <LoadMore
                        hasMore
                        loading={projectList.loadingMore}
                        onMore={projectList.more}
                      />
                    )
                  }
                  links="memory"
                  self={p.slug}
                />
                <div className="flex gap-2">
                  <Button size="sm" type="submit">
                    {t("common:save")}
                  </Button>
                  <Button
                    size="sm"
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setDirty(false);
                      setEditing(false);
                    }}
                  >
                    {t("common:cancel")}
                  </Button>
                </div>
              </form>
            ) : (
              <>
                {p.howto && (
                  <section
                    aria-label={t("general.whenToUse")}
                    className="rounded-lg border bg-muted/40 p-4 text-sm"
                  >
                    <h2 className="text-xs font-medium text-muted-foreground">
                      {t("general.whenToUse")}
                    </h2>
                    <p className="mt-1">{p.howto}</p>
                  </section>
                )}
                <article className="rounded-xl border bg-card p-5">
                  <Response text={p.content} memoryLinks={memoryLinks} />
                </article>
              </>
            )}
          </div>
          <aside className="min-w-0 space-y-5">
            <LinkLists links={detail.links} linkedFrom={detail.linkedFrom} />
            {detail.links.length + detail.linkedFrom.length > 0 && (
              <MiniGraph slug={p.slug} title={p.title} />
            )}
            <SourceList sources={detail.sources} />
            <VersionList
              history={detail.history}
              current={p.version}
              who={who}
              when={when}
              onRestore={(version) =>
                void run(
                  () => call(`${path(p.slug)}/restore`, "POST", { version }),
                  t("item.versionRestored", { version }),
                )
              }
            />
          </aside>
        </div>
      </div>
    </div>
  );
}
