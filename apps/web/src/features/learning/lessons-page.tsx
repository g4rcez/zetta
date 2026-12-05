import { LightbulbIcon } from "@phosphor-icons/react";
import { Alert } from "@g4rcez/components/alert";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { SearchBotSelect } from "@/components/bot-picker-pages";
import { LoadMore } from "@/components/load-more";
import { Button, Checkbox, Input, Select } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { flatItems } from "@/lib/page";
import { errorMessage } from "../chat/chat-client";
import type { BotFilters } from "../chat/use-bots";
import { relativeTime } from "../shared/relative-time";
import { Badge, ConfirmButton, Empty, list, listItem, Panel } from "../shared/ui";
import {
  learningApi,
  learningQueries,
  type ItemRef,
  type UsefulnessLabel,
  type UsefulnessRow,
} from "./learning-api";
import { FindingsPanel, WeeklyCheck } from "./findings-panel";
import type { LessonsSearch } from "./lessons-search";

type SetSearch = (
  patch: Partial<Record<keyof LessonsSearch, string | undefined>>,
  options?: { replace?: boolean },
) => void;

/** Learning is read from the person's own bots. */
const MINE: BotFilters = { owner: "me" };
const LABELS: UsefulnessLabel[] = ["hurts", "unused", "unclear", "helps"];
const LABEL_KEY = {
  hurts: "learning:verdict.hurts",
  unused: "learning:verdict.unused",
  unclear: "learning:verdict.unclear",
  helps: "learning:verdict.helps",
} as const satisfies Record<UsefulnessLabel, string>;
const LABEL_TONE = {
  hurts: "danger",
  unused: "neutral",
  unclear: "info",
  helps: "success",
} as const;
const refOf = (r: Pick<UsefulnessRow, "kind" | "id">): ItemRef => ({ kind: r.kind, id: r.id });
const keyOf = (r: Pick<UsefulnessRow, "kind" | "id">) => `${r.kind}:${r.id}`;
const percent = (n: number) => `${Math.round(n * 100)}%`;

function ItemLink({ row }: { row: UsefulnessRow }) {
  return row.kind === "memory" ? (
    <Link to="/memory/$slug" params={{ slug: row.slug }} className="font-medium hover:underline">
      {row.title}
    </Link>
  ) : (
    <Link to="/skills" search={{ find: row.slug }} className="font-medium hover:underline">
      {row.title}
    </Link>
  );
}

function UsefulnessItem({
  row,
  selected,
  onSelect,
}: {
  row: UsefulnessRow;
  selected: boolean;
  onSelect: (on: boolean) => void;
}) {
  const { t } = useTranslation(["learning"]);
  return (
    <li className={listItem}>
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <Checkbox
              aria-label={t("usefulness.select", { title: row.title })}
              checked={selected}
              onChange={(e) => onSelect(e.target.checked)}
            />
            <ItemLink row={row} />
          </div>
          <div className="flex items-center gap-1.5">
            <Badge>{row.kind === "memory" ? t("usefulness.memory") : t("skill")}</Badge>
            <Badge tone={LABEL_TONE[row.label]}>{t(LABEL_KEY[row.label])}</Badge>
          </div>
        </div>
        {row.howto && <p className="text-muted-foreground">{row.howto}</p>}
        <p className="text-xs text-pretty">{row.reason}</p>
        <p className="text-xs text-muted-foreground">
          {row.uses === 0
            ? t("usefulness.noUse")
            : t("usefulness.uses", { count: row.uses, good: row.good, bad: row.bad })}
          {row.lastUsedAt ? t("usefulness.lastUsed", { when: relativeTime(row.lastUsedAt) }) : ""}
        </p>
      </div>
    </li>
  );
}

/** Memory items and skills, ranked by what happened after the replies that used them, with bulk archive and restore. */
function UsefulnessPanel({ search, setSearch }: { search: LessonsSearch; setSearch: SetSearch }) {
  const { t } = useTranslation(["learning"]);
  const qc = useQueryClient();
  const filters = {
    find: search.find,
    label: search.label,
    kind: search.kind,
    sort: search.sort,
    bot: search.bot,
    view: search.view,
  };
  const query = useInfiniteQuery(learningQueries.usefulness(filters));
  const loadError = query.error;
  // The totals are counted over every row, so any page says them; the first is the one that is there first.
  const data = query.data?.pages[0];
  // The search box shows the address; typing replaces the history entry, so Back leaves the page instead of undoing each letter.
  const [find, setFind] = useState(search.find ?? "");
  useEffect(() => setFind(search.find ?? ""), [search.find]);
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [status, setStatus] = useState<string>();
  const [error, setError] = useState<string>();
  const archivedView = search.view === "archived";
  const rows = flatItems(query.data);
  // A selection only holds rows that are still in the list (a filter or a change may have removed some). "Select all" ticks the
  // loaded rows, and the line next to it says how many that is.
  const selected = rows.filter((r) => selectedKeys.includes(keyOf(r)));
  const filtered = Boolean(search.find || search.label || search.kind || search.bot);

  const change = async (action: "archive" | "restore") => {
    setError(undefined);
    setStatus(undefined);
    try {
      const r = await learningApi[action](selected.map(refOf));
      setSelectedKeys([]);
      setStatus(
        `${t(action === "archive" ? "usefulness.archivedDone" : "usefulness.restoredDone", { number: r.done })}${r.failed.length ? ` ${r.failed.map((f) => f.reason).join(" ")}` : ""}`,
      );
    } catch (e) {
      setError(errorMessage(e));
    }
    await qc.invalidateQueries({ queryKey: ["learning"] });
  };

  return (
    <Panel
      title={archivedView ? t("usefulness.archived") : t("usefulness.title")}
      count={data?.total}
      description={
        <>
          {t("usefulness.intro", { days: data?.windowDays ?? 90 })}
          {data?.baselineBadRate != null &&
            ` ${t("usefulness.baseline", { percent: percent(data.baselineBadRate) })}`}{" "}
          {t("usefulness.noDelete")}
        </>
      }
    >
      {(error || loadError) && <Alert theme="danger">{error ?? errorMessage(loadError)}</Alert>}
      <p role="status" className="text-xs empty:hidden">
        {status}
      </p>
      <div role="group" aria-label={t("usefulness.verdict")} className="flex flex-wrap gap-2">
        {LABELS.map((l) => (
          <Button
            key={l}
            size="sm"
            type="button"
            variant={search.label === l ? "default" : "outline"}
            aria-pressed={search.label === l}
            onClick={() => setSearch({ label: search.label === l ? undefined : l })}
          >
            {t(LABEL_KEY[l])}
            {data && !archivedView ? ` (${data.counts[l]})` : ""}
          </Button>
        ))}
      </div>
      <div role="search" aria-label={t("usefulness.filter")} className="grid gap-2 sm:grid-cols-4">
        <Input
          title={t("usefulness.search")}
          container="sm:col-span-2"
          value={find}
          maxLength={100}
          placeholder={t("usefulness.searchExample")}
          onChange={(e) => {
            setFind(e.target.value);
            setSearch({ find: e.target.value.trim() || undefined }, { replace: true });
          }}
        />
        <Select
          title={t("usefulness.kind")}
          required={false}
          value={search.kind ?? "all"}
          onChange={(e) =>
            setSearch(
              { kind: e.target.value === "all" ? undefined : e.target.value },
              { replace: true },
            )
          }
          options={[
            // Not "": the select shows nothing for an empty value. The default is left out of the address.
            { value: "all", label: t("usefulness.allKinds") },
            { value: "memory", label: t("usefulness.memoryItems") },
            { value: "skill", label: t("usefulness.skills") },
          ]}
        />
        <Select
          title={t("order")}
          required={false}
          value={search.sort ?? "worst"}
          onChange={(e) =>
            setSearch(
              { sort: e.target.value === "worst" ? undefined : e.target.value },
              { replace: true },
            )
          }
          options={[
            { value: "worst", label: t("usefulness.worst") },
            { value: "best", label: t("usefulness.best") },
            { value: "uses", label: t("usefulness.mostUsed") },
            { value: "recent", label: t("usefulness.recent") },
            { value: "name", label: t("usefulness.name") },
          ]}
        />
        <div className="sm:col-span-3">
          <SearchBotSelect
            label={t("usefulness.bot")}
            placeholder={t("usefulness.anyBot")}
            filters={MINE}
            value={search.bot ?? ""}
            onChange={(botId) => setSearch({ bot: botId || undefined }, { replace: true })}
          />
        </div>
        <div className="flex items-end">
          <Button
            size="sm"
            type="button"
            variant={archivedView ? "default" : "outline"}
            aria-pressed={archivedView}
            onClick={() => setSearch({ view: archivedView ? undefined : "archived" })}
          >
            {t("usefulness.archived")}
          </Button>
        </div>
      </div>
      {rows.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <Checkbox
            aria-label={t("selectAll")}
            checked={selected.length > 0 && selected.length === rows.length}
            onChange={(e) => setSelectedKeys(e.target.checked ? rows.map(keyOf) : [])}
          >
            {selected.length ? t("selected", { count: selected.length }) : t("selectAll")}
          </Checkbox>
          {selected.length > 0 &&
            (archivedView ? (
              <Button
                size="sm"
                variant="outline"
                type="button"
                onClick={() => void change("restore")}
              >
                {t("bringBack")}
              </Button>
            ) : (
              <ConfirmButton
                label={t("usefulness.archive")}
                question={t("usefulness.archiveQuestion", { count: selected.length })}
                confirmLabel={t("usefulness.archiveConfirm")}
                variant="destructive"
                onConfirm={() => change("archive")}
              />
            ))}
        </div>
      )}
      {data && rows.length === 0 && (
        <Empty>
          {archivedView
            ? t("usefulness.nothingArchived")
            : filtered
              ? t("usefulness.noMatch")
              : t("usefulness.empty")}
        </Empty>
      )}
      <ul className={list}>
        {rows.map((r) => (
          <UsefulnessItem
            key={keyOf(r)}
            row={r}
            selected={selectedKeys.includes(keyOf(r))}
            onSelect={(on) =>
              setSelectedKeys(
                on ? [...selectedKeys, keyOf(r)] : selectedKeys.filter((k) => k !== keyOf(r)),
              )
            }
          />
        ))}
      </ul>
      {data && data.total > rows.length && (
        <p className="text-xs text-muted-foreground">
          {t("usefulness.first", { shown: rows.length, total: data.total })}
        </p>
      )}
      {query.hasNextPage && (
        <LoadMore
          hasMore
          loading={query.isFetchingNextPage}
          onMore={() => void query.fetchNextPage()}
        />
      )}
    </Panel>
  );
}

/** What the bots learned and which of it is worth keeping, and what the weekly tidy-up suggests. */
export function LessonsPage({
  search,
  setSearch,
}: {
  search: LessonsSearch;
  setSearch: SetSearch;
}) {
  const { t } = useTranslation(["learning"]);
  const suggestions = search.tab === "suggestions";
  const open = useQuery(learningQueries.openFindings());
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-6xl min-w-0 space-y-6 p-4 md:p-8">
        <header className="flex items-start gap-3 border-b pb-5">
          <span
            aria-hidden="true"
            className="grid size-10 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary"
          >
            <LightbulbIcon className="size-5" />
          </span>
          <div className="min-w-0">
            <h1 className="flex items-center gap-2 text-2xl text-balance">{t("page.title")}</h1>
            <p className="text-sm text-pretty text-muted-foreground">{t("page.intro")}</p>
          </div>
        </header>
        <div role="group" aria-label={t("page.title")} className="flex gap-1">
          <Button
            size="sm"
            type="button"
            variant={suggestions ? "outline" : "default"}
            aria-pressed={!suggestions}
            onClick={() => setSearch({ tab: undefined })}
          >
            {t("page.worthKeeping")}
          </Button>
          <Button
            size="sm"
            type="button"
            variant={suggestions ? "default" : "outline"}
            aria-pressed={suggestions}
            onClick={() => setSearch({ tab: "suggestions" })}
          >
            {t("suggestions")}
            {open.data ? ` (${open.data})` : ""}
          </Button>
        </div>
        {suggestions ? (
          <FindingsPanel />
        ) : (
          <UsefulnessPanel search={search} setSearch={setSearch} />
        )}
        <WeeklyCheck />
      </div>
    </div>
  );
}
