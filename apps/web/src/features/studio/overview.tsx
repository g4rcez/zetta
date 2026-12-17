import { CaretRightIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";

import { t, useTranslation } from "@/i18n";
import { outputStylesQueries } from "../output-styles/output-styles-api";
import { callPage } from "@/lib/page";
import { Badge, list } from "../shared/ui";
import { VersionLine } from "../updates/version-line";
import {
  connectionsQueries,
  decisionsQueries,
  harnessQueries,
  totalQueries,
  useLoadError,
  type Harness,
} from "./studio-queries";
import { studioTabs, type StudioTab } from "./studio-tabs";

/** One status: plain text, or a badge when a person has to look. A badge always carries a word. */
type Status = { text: string; tone?: "warning" | "danger" };
const checking = (): Status => ({ text: t("studio:overview.checking") });
const unavailable = (): Status => ({ text: t("studio:overview.unavailable"), tone: "danger" });

const RECENT = 50;

function engines(rows: Harness[], accounts: number): Status {
  const ready = rows.filter((h) => h.status === "ready").length;
  const login = rows.filter((h) => h.status === "needs_login").length;
  const text = [
    t("studio:overview.enginesReady", { ready, count: rows.length }),
    t("studio:overview.accounts", { count: accounts }),
  ].join(" · ");
  // No engine at all is the one thing that stops every bot, so it speaks before a sign-in.
  if (rows.length && rows.every((h) => h.status === "not_installed"))
    return { text: t("studio:overview.noEngine"), tone: "warning" };
  return login > 0
    ? {
        text: [t("studio:overview.needSignIn", { count: login }), text].join(" · "),
        tone: "warning",
      }
    : { text };
}

function useStatus(onError: (m: string) => void): Partial<Record<StudioTab, Status>> {
  const styles = useQuery(outputStylesQueries.list());
  const flows = useQuery(totalQueries.workflows());
  const laya = useQuery(decisionsQueries.status());
  const harnesses = useQuery(harnessQueries.list());
  const connections = useQuery(connectionsQueries.summary());
  const snaps = useQuery(totalQueries.snapshots());
  useLoadError(flows.error ?? snaps.error, onError);
  const activity = useQuery({
    queryKey: ["activity", "overview"],
    // The latest page is what the line speaks of ("2 of the last 50 failed").
    queryFn: () => callPage<{ outcome: string }>("/api/activity", { limit: RECENT }),
  });

  const layaState = laya.data?.state;
  const failed = activity.data?.items.filter((e) => e.outcome !== "ok").length ?? 0;
  const seen = activity.data?.items.length ?? 0;
  return {
    "output-styles": styles.isError
      ? unavailable()
      : styles.data
        ? {
            text: t("studio:overview.styles", {
              count: styles.data.builtins.length + styles.data.styles.length,
            }),
          }
        : checking(),
    workflows:
      flows.data !== undefined
        ? {
            text: flows.data
              ? t("studio:overview.workflows", { count: flows.data })
              : t("studio:overview.noneYet"),
          }
        : checking(),
    decisions: laya.isError
      ? unavailable()
      : layaState
        ? layaState === "ready"
          ? { text: t("studio:overview.ready") }
          : layaState === "off"
            ? { text: t("studio:overview.off") }
            : { text: t("studio:overview.loadingModel"), tone: "warning" }
        : checking(),
    accounts:
      harnesses.isError || connections.isError
        ? unavailable()
        : harnesses.data && connections.data
          ? engines(harnesses.data, connections.data.active)
          : checking(),
    snapshots:
      snaps.data !== undefined
        ? {
            text: snaps.data
              ? t("studio:overview.shared", { count: snaps.data })
              : t("studio:overview.noneYet"),
          }
        : checking(),
    activity: activity.isError
      ? unavailable()
      : activity.data
        ? seen === 0
          ? { text: t("studio:overview.nothingYet") }
          : failed > 0
            ? { text: t("studio:overview.failed", { count: failed, seen }), tone: "danger" }
            : { text: t("studio:overview.allWorked", { count: seen }) }
        : checking(),
  };
}

const Summary = ({ status }: { status: Status }) =>
  status.tone ? (
    <Badge tone={status.tone}>{status.text}</Badge>
  ) : (
    <span className="text-muted-foreground tabular-nums">{status.text}</span>
  );

const SECTIONS = studioTabs.filter(
  (s) =>
    s.slug !== "overview" &&
    s.slug !== "invites" &&
    s.slug !== "plugins" &&
    s.slug !== "computer" &&
    s.slug !== "phone" &&
    s.slug !== "voice" &&
    s.slug !== "rules" &&
    s.slug !== "governance" &&
    s.slug !== "settings",
);

/** Each section in one line: what it is for, and its state now. The state is derived; there is nothing to fill in. */
export function Overview({ onError }: { onError: (m: string) => void }) {
  const { t } = useTranslation(["studio"]);
  const status = useStatus(onError);
  return (
    <div className="space-y-3">
      <VersionLine />
      <ul aria-label={t("page.sections")} className={list}>
        {SECTIONS.map((s) => (
          <li key={s.slug}>
            <Link
              to="/studio/$tab"
              params={{ tab: s.slug }}
              className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 px-4 py-3 text-sm transition-colors hover:bg-muted/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
            >
              <span className="min-w-0 flex-1 basis-64">
                <span className="block font-medium">{s.label}</span>
                <span className="block text-pretty text-muted-foreground">{s.blurb}</span>
              </span>
              <span className="flex shrink-0 items-center gap-2">
                <Summary status={status[s.slug as StudioTab] ?? checking()} />
                <CaretRightIcon aria-hidden="true" className="size-4 text-muted-foreground" />
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
