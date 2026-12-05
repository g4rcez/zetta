import { queryOptions } from "@tanstack/react-query";
import type { UsefulnessLabel } from "@zetta/core/learning";

import { pageInfiniteOptions } from "@/lib/page";

import { call } from "../chat/chat-client";

export type { UsefulnessLabel };
export type ItemKind = "memory" | "skill";
export type UsefulnessSort = "worst" | "best" | "uses" | "recent" | "name";

/** One memory item or skill with what happened after the replies that used it (modules/learning/usefulness.ts). */
export type UsefulnessRow = {
  kind: ItemKind;
  id: string;
  /** The slug of a memory item, the name of a skill. */
  slug: string;
  title: string;
  howto: string;
  tags: string[];
  /** A memory item's type (who reads it) or a skill's source. */
  source: string;
  status: string;
  uses: number;
  good: number;
  bad: number;
  ambient: number;
  lastUsedAt: string | null;
  label: UsefulnessLabel;
  /** A sentence that says why it has this label. */
  reason: string;
};

/** What every page of GET /api/learning/usefulness says beside its rows: counted over all of them. */
export type UsefulnessTotals = {
  windowDays: number;
  /** How often the person stepped in after this bot's replies in general, or null when there is not enough to say. */
  baselineBadRate: number | null;
  counts: Record<UsefulnessLabel, number>;
  total: number;
};
/** The most items one archive or restore takes. */
const BULK_MAX = 100;

export type UsefulnessFilters = {
  bot?: string | undefined;
  kind?: ItemKind | undefined;
  label?: UsefulnessLabel | undefined;
  sort?: UsefulnessSort | undefined;
  find?: string | undefined;
  view?: "archived" | undefined;
};

export type ItemRef = { kind: ItemKind; id: string };
export type BulkResult = { done: number; failed: { id: string; reason: string }[] };

const params = (f: object) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) if (v) p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
};

export type LessonStatus = "candidate" | "trial" | "kept" | "dropped" | "rejected" | "expired";
export type LessonView = {
  id: string;
  botId: string;
  text: string;
  topic: string;
  kind: "rule" | "procedure";
  scope: "topic" | "always";
  status: LessonStatus;
  /** Why it passed the checks; null for a candidate that waits for a second sighting. */
  basis: "said" | "repeated" | "person" | "old" | null;
  origin: string;
  dropReason: "bad_results" | "unused" | "person" | "superseded" | "duplicate" | null;
  memorySlug: string | null;
  skillName: string | null;
  createdAt: string;
  updatedAt: string;
  /** The person's own words that taught it, newest first. */
  evidence: { quote: string; day: string; conversationId: string | null }[];
  seen: { chats: number; days: number };
  events: { kind: string; by: "system" | "person"; detail: string; at: string }[];
  /** How the lessons did, for one that is (or was) in use. */
  results: {
    uses: number;
    good: number;
    bad: number;
    label: UsefulnessLabel;
    reason: string;
    lastUsedAt: string | null;
  } | null;
};
export type LessonsFilter = {
  bot?: string | undefined;
  /** `asking` waits for the person, `seeing` for a second sighting; `dropped` is everything that ended. */
  status?: "waiting" | "asking" | "seeing" | "trial" | "kept" | "dropped" | "all" | undefined;
};
/** How many lessons stand in each place (GET /api/lessons/summary). */
export type LessonCounts = {
  asking: number;
  seeing: number;
  trial: number;
  kept: number;
  dropped: number;
};
export type LearningRun = {
  id: string;
  trigger: "daily" | "manual";
  status: "running" | "done" | "skipped" | "failed";
  detail: string;
  candidates: number;
  promoted: number;
  startedAt: string;
  finishedAt: string | null;
};
export type BotLearning = {
  bot: { id: string; name: string; autoLearn: "auto" | "suggest" | "off" };
  /** The readings, the newest first, a page at a time. */
  items: LearningRun[];
  nextCursor: string | null;
  /** "Run now" is open again at this time; null when it is open. */
  runNowAfter: string | null;
};
export type LearningPolicy = {
  batch: "daily" | "off";
  forget: "on" | "off";
  tidy: "weekly" | "off";
  strictness: "strict" | "normal" | "loose";
};
export type LessonAction = "accept" | "reject" | "keep" | "drop" | "restore";
/** One week of a bot's trend: how often the person had to step in, and the lessons that changed in it. */
export type ProgressWeek = {
  start: string;
  replies: number;
  stepIns: number;
  per100: number | null;
  started: number;
  kept: number;
  dropped: number;
};
export type ProgressSide = { replies: number; stepIns: number; per100: number };
export type BotProgress = {
  weeks: ProgressWeek[];
  recent: ProgressSide | null;
  earlier: ProgressSide | null;
  lessons: { trial: number; kept: number; dropped: number; waiting: number };
};
export type FindingKind =
  | "duplicate"
  | "check_pair"
  | "superseded_current"
  | "unused"
  | "drop_kept";
/** A suggestion of the tidy-up. Nothing changes until the person accepts it. */
export type Finding = {
  id: string;
  kind: FindingKind;
  botId: string | null;
  summary: string;
  status: "open" | "accepted" | "dismissed" | "outdated";
  createdAt: string;
  refs: { kind: "lesson" | "memory"; id: string; label: string; slug: string | null }[];
};

export const learningApi = {
  lessonCounts: (bot: string) =>
    call<{ counts: LessonCounts }>(`/api/lessons/summary${params({ bot })}`).then((r) => r.counts),
  act: (id: string, action: LessonAction) =>
    call<{ lesson: LessonView }>(`/api/lessons/${id}/${action}`, "POST").then((r) => r.lesson),
  edit: (id: string, text: string) =>
    call<{ lesson: LessonView }>(`/api/lessons/${id}`, "PATCH", { text }).then((r) => r.lesson),
  // The page shows the latest reading only.
  overview: (botId: string) => call<BotLearning>(`/api/bots/${botId}/learning?limit=1`),
  runNow: (botId: string) =>
    call<{ run: LearningRun }>(`/api/bots/${botId}/learning/run`, "POST").then((r) => r.run),
  addWeeklyCheck: () =>
    call<{ id: string; created: boolean }>("/api/learning/workflow-template", "POST"),
  progress: (botId: string) => call<BotProgress>(`/api/bots/${botId}/learning/progress`),
  openFindings: () => call<{ open: number }>("/api/learning/findings/summary").then((r) => r.open),
  acceptFinding: (id: string, drop?: string) =>
    call<{ id: string; status: string }>(
      `/api/learning/findings/${id}/accept`,
      "POST",
      drop ? { drop } : {},
    ),
  dismissFinding: (id: string) =>
    call<{ id: string; status: string }>(`/api/learning/findings/${id}/dismiss`, "POST"),
  policy: () => call<{ policy: LearningPolicy }>("/api/learning/policy").then((r) => r.policy),
  setPolicy: (patch: Partial<LearningPolicy>) =>
    call<{ policy: LearningPolicy }>("/api/learning/policy", "PUT", patch).then((r) => r.policy),
  archive: (items: ItemRef[]) => inBulks("/api/learning/archive", items),
  restore: (items: ItemRef[]) => inBulks("/api/learning/restore", items),
};

/** As many calls as the ticked rows need, one after another. */
async function inBulks(path: string, items: ItemRef[]): Promise<BulkResult> {
  const all: BulkResult = { done: 0, failed: [] };
  for (let at = 0; at < items.length; at += BULK_MAX) {
    const r = await call<BulkResult>(path, "POST", { items: items.slice(at, at + BULK_MAX) });
    all.done += r.done;
    all.failed.push(...r.failed);
  }
  return all;
}

export const learningQueries = {
  lessons: (f: LessonsFilter) =>
    pageInfiniteOptions<LessonView>(["learning", "lessons", f], "/api/lessons", f),
  lessonCounts: (bot: string) =>
    queryOptions({
      queryKey: ["learning", "lesson-counts", bot],
      queryFn: () => learningApi.lessonCounts(bot),
    }),
  overview: (botId: string) =>
    queryOptions({
      queryKey: ["learning", "bot", botId],
      queryFn: () => learningApi.overview(botId),
      // While a reading is going on the page asks again, in case the live update does not arrive.
      refetchInterval: (q) => (q.state.data?.items[0]?.status === "running" ? 3000 : false),
    }),
  progress: (botId: string) =>
    queryOptions({
      queryKey: ["learning", "progress", botId],
      queryFn: () => learningApi.progress(botId),
    }),
  findings: (status: "open" | "accepted" | "dismissed" | "all" = "open") =>
    pageInfiniteOptions<Finding>(["learning", "findings", status], "/api/learning/findings", {
      status,
    }),
  /** How many suggestions wait, which the loaded pages do not say. */
  openFindings: () =>
    queryOptions({
      queryKey: ["learning", "findings", "count"],
      queryFn: () => learningApi.openFindings(),
    }),
  policy: () =>
    queryOptions({ queryKey: ["learning", "policy"], queryFn: () => learningApi.policy() }),
  usefulness: (filters: UsefulnessFilters) =>
    pageInfiniteOptions<UsefulnessRow, UsefulnessTotals>(
      ["learning", "usefulness", filters],
      "/api/learning/usefulness",
      filters,
    ),
};
