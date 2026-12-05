import { Alert } from "@g4rcez/components/alert";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { LoadMore } from "@/components/load-more";
import { Button, Checkbox } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { flatItems } from "@/lib/page";
import { errorMessage } from "../chat/chat-client";
import { Badge, ConfirmButton, Empty, list, listItem, Panel } from "../shared/ui";
import { learningApi, learningQueries, type Finding, type FindingKind } from "./learning-api";

const KIND_KEY = {
  duplicate: "learning:findings.duplicate",
  check_pair: "learning:findings.checkPair",
  superseded_current: "learning:findings.superseded",
  unused: "learning:findings.unused",
  drop_kept: "learning:findings.dropKept",
} as const satisfies Record<FindingKind, string>;

function RefLink({ r, botId }: { r: Finding["refs"][number]; botId: string | null }) {
  if (r.kind === "memory" && r.slug)
    return (
      <Link to="/memory/$slug" params={{ slug: r.slug }} className="hover:underline">
        {r.label}
      </Link>
    );
  return botId ? (
    <Link
      to="/bots/$botId/settings"
      params={{ botId }}
      search={{ tab: "skills" }}
      className="hover:underline"
    >
      {r.label}
    </Link>
  ) : (
    <span>{r.label}</span>
  );
}

function FindingItem({
  finding,
  selected,
  busy,
  onSelect,
  onAccept,
  onDismiss,
}: {
  finding: Finding;
  selected: boolean;
  busy: boolean;
  onSelect: (on: boolean) => void;
  onAccept: (drop?: string) => void;
  onDismiss: () => void;
}) {
  const { t } = useTranslation(["learning"]);
  const pair = finding.kind === "check_pair";
  return (
    <li className={listItem}>
      <div className="space-y-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex min-w-0 items-start gap-2">
            {!pair && (
              <Checkbox
                aria-label={t("findings.select", { summary: finding.summary })}
                checked={selected}
                onChange={(e) => onSelect(e.target.checked)}
              />
            )}
            <p className="min-w-0 text-pretty">{finding.summary}</p>
          </div>
          <Badge tone={pair || finding.kind === "drop_kept" ? "warning" : "neutral"}>
            {t(KIND_KEY[finding.kind])}
          </Badge>
        </div>
        <ul className="space-y-0.5 text-xs text-muted-foreground">
          {finding.refs.map((r) => (
            <li key={r.id}>
              {r.kind === "lesson" ? t("findings.lessonRef") : t("findings.memoryRef")}{" "}
              <RefLink r={r} botId={finding.botId} />
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap gap-2">
          {pair ? (
            finding.refs.map((r, i) => (
              <ConfirmButton
                key={r.id}
                label={i === 0 ? t("findings.dropFirst") : t("findings.dropSecond")}
                question={t("findings.dropQuestion", { label: r.label })}
                confirmLabel={t("findings.dropConfirm")}
                variant="outline"
                onConfirm={() => onAccept(r.id)}
              />
            ))
          ) : (
            <ConfirmButton
              label={t("findings.accept")}
              question={t("findings.acceptQuestion")}
              confirmLabel={t("findings.acceptConfirm")}
              variant="outline"
              onConfirm={() => onAccept()}
            />
          )}
          <Button size="sm" type="button" variant="outline" disabled={busy} onClick={onDismiss}>
            {t("findings.dismiss")}
          </Button>
        </div>
      </div>
    </li>
  );
}

/** What the weekly tidy-up noticed. Nothing changes until the person accepts it, and a dismissed suggestion does not come back. */
export function FindingsPanel() {
  const { t } = useTranslation(["learning"]);
  const qc = useQueryClient();
  const query = useInfiniteQuery(learningQueries.findings("open"));
  const { data, error: loadError } = query;
  const open = useQuery(learningQueries.openFindings());
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [status, setStatus] = useState<string>();
  // "Select all" ticks what is loaded, and the line next to it says how many that is.
  const items = flatItems(data);
  const pickable = items.filter((f) => f.kind !== "check_pair");
  // A selection only holds suggestions that are still open.
  const selected = pickable.filter((f) => selectedIds.includes(f.id));
  const run = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setError(undefined);
    setStatus(undefined);
    try {
      await work();
      setStatus(done);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
      await qc.invalidateQueries({ queryKey: ["learning"] });
      await qc.invalidateQueries({ queryKey: ["memory"] });
    }
  };
  return (
    <Panel
      title={t("suggestions")}
      count={open.data ?? items.length}
      description={t("findings.intro")}
    >
      {(error || loadError) && <Alert theme="danger">{error ?? errorMessage(loadError)}</Alert>}
      <p role="status" className="text-xs empty:hidden">
        {status}
      </p>
      {pickable.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <Checkbox
            aria-label={t("selectAll")}
            checked={selected.length > 0 && selected.length === pickable.length}
            onChange={(e) => setSelectedIds(e.target.checked ? pickable.map((f) => f.id) : [])}
          >
            {selected.length ? t("selected", { count: selected.length }) : t("selectAll")}
          </Checkbox>
          {selected.length > 0 && (
            <ConfirmButton
              label={t("findings.acceptSelected")}
              question={t("findings.acceptSelectedQuestion", { count: selected.length })}
              confirmLabel={t("findings.acceptSelectedConfirm")}
              variant="outline"
              onConfirm={() =>
                run(
                  async () => {
                    for (const f of selected) await learningApi.acceptFinding(f.id);
                    setSelectedIds([]);
                  },
                  t("findings.doneCount", { number: selected.length }),
                )
              }
            />
          )}
        </div>
      )}
      {data && items.length === 0 && <Empty>{t("findings.empty")}</Empty>}
      <ul className={list}>
        {items.map((f) => (
          <FindingItem
            key={f.id}
            finding={f}
            selected={selectedIds.includes(f.id)}
            busy={busy}
            onSelect={(on) =>
              setSelectedIds(on ? [...selectedIds, f.id] : selectedIds.filter((id) => id !== f.id))
            }
            onAccept={(drop) =>
              void run(() => learningApi.acceptFinding(f.id, drop), t("findings.done"))
            }
            onDismiss={() =>
              void run(() => learningApi.dismissFinding(f.id), t("findings.dismissed"))
            }
          />
        ))}
        {query.hasNextPage && (
          <LoadMore
            as="li"
            hasMore
            loading={query.isFetchingNextPage}
            onMore={() => void query.fetchNextPage()}
          />
        )}
      </ul>
    </Panel>
  );
}

/**
 * A weekly check of the lessons as one of the person's own workflows: it lists what the bots learned, asks the Chief which to drop and
 * waits for a yes. The workflow is made once; it can be opened and changed like any other.
 */
export function WeeklyCheck() {
  const { t } = useTranslation(["learning"]);
  const [state, setState] = useState<{ busy: boolean; created?: boolean; error?: string }>({
    busy: false,
  });
  const add = async () => {
    setState({ busy: true });
    try {
      const r = await learningApi.addWeeklyCheck();
      setState({ busy: false, created: r.created });
    } catch (e) {
      setState({ busy: false, error: errorMessage(e) });
    }
  };
  return (
    <Panel title={t("weekly.title")} description={t("weekly.intro")}>
      {state.error && <Alert theme="danger">{state.error}</Alert>}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={state.busy}
          onClick={() => void add()}
        >
          {t("weekly.add")}
        </Button>
        {state.created !== undefined && (
          <p role="status" className="text-sm">
            {state.created ? t("weekly.added") : t("weekly.exists")}{" "}
            <Link to="/studio/$tab" params={{ tab: "workflows" }} className="underline">
              {t("weekly.open")}
            </Link>
          </p>
        )}
      </div>
    </Panel>
  );
}
