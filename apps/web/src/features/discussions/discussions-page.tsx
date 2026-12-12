import { ActionHint } from "@/components/action-hint";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  CaretDownIcon,
  CheckCircleIcon,
  DotsThreeIcon,
  HashIcon,
  InfoIcon,
  LifebuoyIcon,
  LockKeyIcon,
  RobotIcon,
  MagnifyingGlassIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  RepeatIcon,
  SpeakerSlashIcon,
  StopCircleIcon,
  TargetIcon,
  TrashIcon,
  UsersIcon,
  UsersThreeIcon,
  XCircleIcon,
  XIcon,
} from "@phosphor-icons/react";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { BotPickerPages } from "@/components/bot-picker-pages";
import { LoadMore } from "@/components/load-more";
import { flatItems } from "@/lib/page";
import { PickerPages } from "@/components/picker-pages";
import { legacyMentions, mentionIds } from "@zetta/core/mentions";
import { useTranslation } from "@/i18n";
import { toast } from "@/lib/notify";

import { Tag } from "@g4rcez/components/tag";
import { cn } from "@zetta/ui/lib/utils";
import {
  Button,
  Checkbox,
  Input,
  MENU_DANGER,
  Menu,
  MenuItem,
  MenuSeparator,
  Modal,
  Select,
} from "@/components/ui";
import { useProfile } from "@/features/preferences/profile-api";
import { authClient } from "@/lib/auth-client";

import { runRoomCommand } from "../chat/commands";
import { chatClient, errorMessage, type Bot } from "../chat/chat-client";
import { ResolveForm } from "./resolve-form";
import { transcriptRows, type Row } from "../chat/chat-rows";
import type { Outgoing } from "../chat/composer";
import { DraftComposer, type DraftHandle } from "../chat/draft-composer";
import { draftKey } from "../chat/use-draft";
import { LoopBanner, useGoalLoop } from "../chat/loop-banner";
import { RoomProgress } from "./room-progress";
import { pollEvery } from "@/lib/query-policy";
import { chatQueries } from "../chat/chat-queries";
import { reloadMessages } from "../chat/message-cache";
import { useMessages } from "../chat/use-messages";
import { useReloadRooms, useRoomList } from "../chat/sidebar-data";
import { useTranscriptBots } from "../chat/transcript-bots";
import { useBotPicker, useBotsById, useBotsByName, type BotFilters } from "../chat/use-bots";
import { useDebounced } from "../search/use-debounced";
import { BotAvatar } from "@/components/bot-avatar";
import { StatusHint } from "@/components/status-hint";
import { BotsContext } from "@/components/bot-identity";
import { Drawer } from "@/components/drawer";
import { ComputerActivity } from "../computer/computer-activity";
import { refreshAttention } from "../attention/summary";
import { MentionTextarea, mentionedBots, withoutMention } from "../chat/mention";
import { Response } from "../chat/response";
import { MessageList, pinAuthorOf } from "../chat/message-list";
import { PinsBar } from "../chat/pins-bar";
import { usePins } from "../chat/use-pins";
import { usePollActions } from "../chat/use-poll-actions";
import { quoteChip, quoteFields } from "../chat/quote-selection";
import { useRoomMessages } from "./use-room-messages";
import { useZettaChat } from "../chat/use-zetta-chat";
import type { Author } from "../chat/message-row";
import { ProposalsPanel } from "../chat/proposals-panel";
import { SavedToMemory } from "../chat/saved-to-memory";
import {
  discussionsApi,
  discussionsQueries,
  STATUS_KEY,
  type DiscussionListItem,
  type DiscussionStatus,
  type DiscussionTurn,
  type RoomFilters,
  type RoomKind,
} from "./discussions-api";
import type { RoomBrowse } from "./rooms-search";
import { teamsApi, teamsQueries } from "../teams/teams-api";
import { useTeamPages } from "../teams/use-teams";
import {
  canEditRoom,
  CONTEXT_KEY,
  GOAL_KEY,
  goalLine,
  NEW_ROOM_MORE_KEY,
} from "./room-description";
import { roomLabel, roomStatus } from "./rooms";
import { busyIds, coveredRoom, nextFollowed, type StreamState } from "./room-streams";
// The flow canvas (@xyflow/react) is about 40 kB gzip plus its CSS and only a team room's canvas view draws it.
const RoomCanvas = lazy(() => import("./room-canvas").then((m) => ({ default: m.RoomCanvas })));
import { StepsDrawer } from "./steps-drawer";
import { relativeTime } from "../shared/relative-time";
import { Alert } from "@g4rcez/components/alert";

const STATUS_CLASS: Record<DiscussionStatus, string> = {
  open: "bg-info/15 text-info",
  paused: "bg-muted text-muted-foreground",
  stalled: "bg-warn/15 text-warn",
  resolved: "bg-success/15 text-success",
  cancelled: "bg-muted text-muted-foreground",
};
const closed = (s: DiscussionStatus) => s === "resolved" || s === "cancelled";
const botOf = (bots: Bot[], id: string) => bots.find((b) => b.id === id) ?? { id };

const NO_TURNS: DiscussionTurn[] = [];
/** Turns of a room that are running or waiting to run. */
const turnsOpen = (turns: DiscussionTurn[] | undefined) =>
  turns?.filter((t) => t.status === "running" || t.status === "queued").length ?? 0;
/**
 * Follows one turn of the room live. It renders nothing: it hands its rows to the page. The turn never changes for the life of
 * this component, so the stream of another turn that starts or ends cannot wipe these rows.
 */
function TurnStream({
  conversationId,
  turnId,
  tick,
  onState,
  onSettled,
  onProposal,
}: {
  conversationId: string;
  turnId: string;
  /** Changes on every poll of the room. */
  tick: number;
  onState: (turnId: string, state: StreamState) => void;
  onSettled: () => Promise<void>;
  onProposal: () => Promise<void>;
}) {
  const chat = useZettaChat({
    conversationId,
    attachKey: turnId,
    onSettled,
    onProposal: () => void onProposal(),
  });
  const { busy, rows, error, clearError } = chat;
  useEffect(
    () => onState(turnId, { busy, rows, error, clearError }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [turnId, busy, rows, error],
  );
  // The turn is marked running a moment before its stream exists, so the first attach can find nothing: try again on each poll.
  const attach = chat.reattach;
  useEffect(() => attach(), [tick]);
  return null;
}
/** `#` is a room; the Chief's help and permission rooms get their own mark. */
function KindIcon({ kind, className }: { kind: RoomKind; className?: string }) {
  const Icon =
    kind === "help"
      ? LifebuoyIcon
      : kind === "permissions"
        ? LockKeyIcon
        : kind === "bots"
          ? RobotIcon
          : HashIcon;
  return (
    <Icon aria-hidden="true" className={cn("size-4 shrink-0 text-muted-foreground", className)} />
  );
}

/** A routine made in a room says where it is in its life. */
const ROUTINE_STATUS_KEY = {
  paused: "discussions:details.routineStatus.paused",
  scheduled: "discussions:details.routineStatus.scheduled",
  running: "discussions:details.routineStatus.running",
  failed: "discussions:details.routineStatus.failed",
  interrupted: "discussions:details.routineStatus.interrupted",
  blocked: "discussions:details.routineStatus.blocked",
  completed: "discussions:details.routineStatus.completed",
} as const;
const isRoutineStatus = (status: string): status is keyof typeof ROUTINE_STATUS_KEY =>
  Object.hasOwn(ROUTINE_STATUS_KEY, status);

/** The first line of the room's goal under its title. It opens the details, where the whole goal and the details are read. */
function GoalLine({ goal, onOpen }: { goal: string; onOpen: () => void }) {
  const { t } = useTranslation(["discussions"]);
  const line = goalLine(goal);
  if (!line) return null;
  return (
    // No hint: it shows the goal's own words.
    <button
      type="button"
      onClick={onOpen}
      aria-label={t("goal.open", { line })}
      className="block max-w-full truncate rounded px-1.5 text-left text-xs leading-tight text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
    >
      {line}
    </button>
  );
}

/** The 48px bar every room page shares. */
function PageHeader({
  title,
  icon,
  team,
  subtitle,
  children,
}: {
  title: string;
  icon: ReactNode;
  /** A team room: the title becomes the link to the team settings page, like a bot's header. */
  team?: { teamId: string; roomId: string };
  /** A line under the title, such as the room's goal. */
  subtitle?: ReactNode;
  children?: ReactNode;
}) {
  const { t } = useTranslation(["discussions"]);
  return (
    <header className="flex h-12 shrink-0 items-center gap-1 border-b px-3">
      <div className={cn("flex min-w-0 flex-col justify-center", team && "max-w-[60%]")}>
        {team ? (
          // No hint: it shows the room title.
          <Link
            to="/teams/$teamId/settings"
            params={{ teamId: team.teamId }}
            search={{ room: team.roomId }}
            aria-label={t("header.teamSettings", { title })}
            className="flex min-w-0 items-center gap-2 rounded-md px-1.5 py-0.5 text-left hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
          >
            {icon}
            <h2 className="truncate font-heading text-base font-medium leading-tight">{title}</h2>
            <StatusHint label={t("header.team")}>
              <UsersIcon className="size-3.5 shrink-0 text-muted-foreground" />
            </StatusHint>
            <CaretDownIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
          </Link>
        ) : (
          <div className="flex min-w-0 items-center gap-2 px-1.5">
            {icon}
            <h2 className="truncate font-heading text-base font-medium leading-tight">{title}</h2>
          </div>
        )}
        {subtitle}
      </div>
      <div className="ml-auto flex min-w-0 items-center gap-1">{children}</div>
    </header>
  );
}

const DETAILS_KEY = "zetta.room-details";
/** Whether the details panel is open: the user's last choice, else open on wide screens. */
function useDetailsPanel() {
  const [open, setOpen] = useState(() => {
    try {
      const saved = localStorage.getItem(DETAILS_KEY);
      if (saved) return saved === "open";
    } catch {
      // Storage unavailable (private mode): fall through to the screen size.
    }
    return window.matchMedia("(min-width: 1024px)").matches;
  });
  const set = (next: boolean) => {
    setOpen(next);
    try {
      localStorage.setItem(DETAILS_KEY, next ? "open" : "closed");
    } catch {
      // Storage unavailable (private mode): the choice lasts for this session.
    }
  };
  return [open, set] as const;
}

/**
 * Rooms, where bots work a task together. The sidebar is the same one the chat page uses, so a room is one click from any bot;
 * the main area is the room's transcript with its details beside it, a list of rooms, or the form for a new one.
 */
export function RoomsPage({
  selectedId,
  view = "chat",
  creating = false,
  browse = NO_BROWSE,
  onBrowse,
}: {
  selectedId?: string | undefined;
  view?: "chat" | "canvas";
  creating?: boolean;
  /** The room list's filters, from the address. */
  browse?: RoomBrowse;
  onBrowse?: (next: RoomBrowse, history: "push" | "replace") => void;
}) {
  const navigate = useNavigate();
  const reload = useReloadRooms();

  return (
    <div className="flex h-full min-h-0 flex-col">
      <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        {creating ? (
          <NewRoom
            onCancel={() => void navigate({ to: "/rooms", search: {} })}
            onCreated={(id) => {
              void reload();
              void navigate({ to: "/rooms", search: { id } });
            }}
          />
        ) : selectedId ? (
          <RoomView
            key={selectedId}
            id={selectedId}
            view={view}
            onView={(v) =>
              void navigate({
                to: "/rooms",
                search: v === "canvas" ? { id: selectedId, view: v } : { id: selectedId },
              })
            }
            onChanged={() => void reload()}
          />
        ) : (
          <RoomBrowser browse={browse} onBrowse={onBrowse} />
        )}
      </section>
    </div>
  );
}

type BrowserTab = "active" | "closed" | "issues";
const TAB_KEY = {
  active: "discussions:browser.tab.active",
  closed: "discussions:browser.tab.closed",
  issues: "discussions:browser.tab.issues",
} as const satisfies Record<BrowserTab, string>;
const EMPTY_KEY = {
  active: "discussions:browser.empty.active",
  closed: "discussions:browser.empty.closed",
  issues: "discussions:browser.empty.issues",
} as const satisfies Record<BrowserTab, string>;

const NO_BROWSE: RoomBrowse = {};
const TAB_FILTERS = {
  active: { state: "active", kind: "room" },
  closed: { state: "closed", kind: "room" },
  issues: { kind: "issues" },
} as const satisfies Record<BrowserTab, RoomFilters>;

/** The room list for /rooms with no room open: find any room, including closed ones and the Chief's bot issues. */
function RoomBrowser({
  browse,
  onBrowse,
}: {
  browse: RoomBrowse;
  onBrowse: ((next: RoomBrowse, history: "push" | "replace") => void) | undefined;
}) {
  const { t } = useTranslation(["discussions", "common"]);
  const navigate = useNavigate();
  const tab: BrowserTab = browse.tab ?? "active";
  const query = browse.q ?? "";
  const q = query.trim().toLowerCase();
  // The server narrows and orders (newest first), so a search reaches rooms past the first page.
  const asked = useDebounced(q, 200);
  const list = useRoomList({ ...TAB_FILTERS[tab], q: asked || undefined });
  const { rooms } = list;
  const shown = useMemo(() => {
    // While the last tab's rows are still held, they are not shown under this one.
    const inTab = (rooms ?? []).filter((d) =>
      tab === "issues"
        ? d.kind !== "room"
        : d.kind === "room" && closed(d.status) === (tab === "closed"),
    );
    return q ? inTab.filter((d) => roomLabel(d).toLowerCase().includes(q)) : inTab;
  }, [rooms, tab, q]);
  const newRoom = () => void navigate({ to: "/rooms", search: { new: true } });
  return (
    <>
      <PageHeader
        title={t("browser.title")}
        icon={<HashIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />}
      >
        <Button size="sm" onClick={newRoom}>
          <PlusIcon className="size-4" aria-hidden="true" />
          {t("browser.newRoom")}
        </Button>
      </PageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl space-y-3 p-4">
          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-48 flex-1">
              <Input
                title={t("browser.find")}
                hiddenLabel
                type="search"
                value={query}
                onChange={(e) =>
                  onBrowse?.({ ...browse, q: e.target.value.slice(0, 100) || undefined }, "replace")
                }
                placeholder={t("browser.findPlaceholder")}
                left={
                  <MagnifyingGlassIcon
                    aria-hidden="true"
                    className="size-4 text-muted-foreground"
                  />
                }
              />
            </div>
            <div role="group" aria-label={t("browser.show")} className="flex gap-0.5">
              {(Object.keys(TAB_KEY) as BrowserTab[]).map((value) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={tab === value}
                  onClick={() =>
                    onBrowse?.({ ...browse, tab: value === "active" ? undefined : value }, "push")
                  }
                  className={cn(
                    "h-8 rounded-md px-3 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring",
                    tab === value
                      ? "bg-secondary text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {t(TAB_KEY[value])}
                </button>
              ))}
            </div>
          </div>
          {!rooms || (list.stale && shown.length === 0) ? (
            <p role="status" className="py-6 text-sm text-muted-foreground">
              {t("common:loading")}
            </p>
          ) : shown.length === 0 && !list.hasMore ? (
            <div className="space-y-3 py-10 text-center text-sm text-muted-foreground">
              <p className="mx-auto max-w-prose text-pretty">
                {q ? t("browser.noMatch", { query: query.trim() }) : t(EMPTY_KEY[tab])}
              </p>
              {!q && tab === "active" && (
                <Button size="sm" variant="outline" onClick={newRoom}>
                  <PlusIcon className="size-4" aria-hidden="true" />
                  {t("browser.newRoom")}
                </Button>
              )}
            </div>
          ) : (
            <ul className="divide-y rounded-lg border">
              {shown.map((d) => (
                <BrowserRow key={d.id} d={d} />
              ))}
              {list.hasMore && (
                <LoadMore as="li" hasMore loading={list.loadingMore} onMore={list.more} />
              )}
            </ul>
          )}
        </div>
      </div>
    </>
  );
}

function BrowserRow({ d }: { d: DiscussionListItem }) {
  const { bots } = useBotsById(d.members.map((m) => m.botId));
  // Subscribes to the language: the status and the time are worded outside React.
  useTranslation(["discussions"]);
  const status = roomStatus(d);
  return (
    <li>
      <Link
        to="/rooms"
        search={{ id: d.id }}
        className="flex items-center gap-3 px-3 py-2.5 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
      >
        <KindIcon kind={d.kind} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{roomLabel(d)}</span>
          <span className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
            {d.members.map((m) => (
              <span key={m.botId} className="shrink-0">
                <BotAvatar bot={botOf(bots, m.botId)} size={16} />
              </span>
            ))}
            <span className="min-w-0 truncate">{d.members.map((m) => m.name).join(", ")}</span>
          </span>
        </span>
        {status && (
          <span
            className={cn(
              "shrink-0 rounded px-1.5 py-0.5 text-xs font-medium",
              STATUS_CLASS[d.awaitingApproval ? "stalled" : d.status],
            )}
          >
            {status}
          </span>
        )}
        <time
          dateTime={d.updatedAt}
          className="min-w-9 shrink-0 text-right text-xs text-muted-foreground tabular-nums"
        >
          {relativeTime(d.updatedAt)}
        </time>
      </Link>
    </li>
  );
}

function RoomView({
  id,
  view,
  onView,
  onChanged,
}: {
  id: string;
  view: "chat" | "canvas";
  onView: (v: "chat" | "canvas") => void;
  onChanged: () => void;
}) {
  const { t } = useTranslation(["discussions", "common"]);
  const { data: session } = authClient.useSession();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const draft = useRef<DraftHandle | null>(null);
  const [busy, setBusy] = useState(false);
  const [openBot, setOpenBot] = useState<string>();
  const [loopForm, setLoopForm] = useState<{ goal: string; doneWhen: string }>();
  const [teamGoal, setTeamGoal] = useState<string>();
  const [resolving, setResolving] = useState<"closed" | "asking">("closed");
  const [details, setDetails] = useDetailsPanel();
  const fail = useCallback((e: unknown) => toast.error(errorMessage(e)), []);
  // Detail, messages and proposals are three cache entries that load side by side. They poll together: fast while a turn runs,
  // slow when live streams already show every open turn (`covered`); each stream reloads the room when its turn settles.
  const covered = useRef(false);
  // The turns that run or wait, apart from the detail: a room keeps every turn it ever had, and only these decide what happens now.
  const turnsQuery = useQuery({
    ...discussionsQueries.turns(id),
    refetchInterval: (q) =>
      pollEvery(2000, 10_000, turnsOpen(q.state.data) > 0 && !covered.current),
  });
  const turns = turnsQuery.data ?? NO_TURNS;
  const every = pollEvery(2000, 10_000, turnsOpen(turns) > 0 && !covered.current);
  const detailQuery = useQuery({ ...discussionsQueries.detail(id), refetchInterval: every });
  const detail = detailQuery.data;
  const conversationId = detail?.discussion.conversationId;
  // The transcript, the newest page and the older ones read so far. Each refetch (poll or live) reads every page held.
  const history = useMessages(conversationId, { pollWhile: () => every, onError: fail });
  // Only the approvals raised in this room: a member bot's request from its own chat or another room is approved there.
  const proposalsQuery = useQuery({
    ...chatQueries.proposals(undefined, { roomId: id }),
    refetchInterval: every,
  });
  // Same panel as a chat: the briefs that gate this discussion and whatever its bots proposed (config changes, and so on).
  const briefs = useMemo(
    () => (proposalsQuery.data ?? []).filter((p) => p.kind !== "open_discussion"),
    [proposalsQuery.data],
  );
  const canvas = !!detail?.discussion.teamId && view === "canvas";
  const stepsQuery = useInfiniteQuery({
    ...discussionsQueries.steps(id),
    enabled: canvas,
    refetchInterval: every,
  });
  const tasksQuery = useInfiniteQuery({
    ...discussionsQueries.tasks(id),
    enabled: canvas,
    refetchInterval: every,
  });
  const taskCounts = useQuery({
    ...discussionsQueries.taskCounts(id),
    enabled: canvas,
    refetchInterval: every,
  }).data;
  const roomSteps = useMemo(() => flatItems(stepsQuery.data), [stepsQuery.data]);
  const roomTasks = useMemo(() => flatItems(tasksQuery.data), [tasksQuery.data]);
  // The room's team, read by id. Only its owner gets it: a member of the team reads the room without it.
  const roomTeamQuery = useQuery({
    ...teamsQueries.detail(detail?.discussion.teamId ?? ""),
    enabled: !!detail?.discussion.teamId,
    retry: false,
  });
  const loadError = detailQuery.error ?? turnsQuery.error ?? history.error ?? proposalsQuery.error;
  useEffect(() => {
    if (loadError) toast.error(errorMessage(loadError), { id: "room-load" });
  }, [loadError]);
  /** Fetches the room again now (after a write, a settled turn or a new proposal) and resolves when it is fresh. */
  const load = useCallback(async () => {
    await Promise.all([
      // Exact: the steps of the canvas have their own poll, and refetching them here would repeat their large payload.
      qc.invalidateQueries({ queryKey: discussionsQueries.detail(id).queryKey, exact: true }),
      qc.invalidateQueries({ queryKey: discussionsQueries.turns(id).queryKey, exact: true }),
      conversationId && reloadMessages(qc, conversationId),
      qc.invalidateQueries({ queryKey: ["proposals"] }),
    ]);
  }, [qc, id, conversationId]);
  // Opening the room closes its "is waiting" card. Once per open, not on each poll; a failure leaves the card as it was.
  useEffect(() => {
    void discussionsApi
      .seen(id)
      .then(() => refreshAttention())
      .catch(() => {});
  }, [id]);
  // The room's goal loop: each step wakes the facilitator and the members discuss it; the room polling above shows the result.
  const goalLoop = useGoalLoop(
    detail?.discussion.conversationId,
    () => {},
    () => void load(),
  );

  // A team member who does not own the room reads it. The live stream is the owner's, so a member sees new messages by polling.
  const readOnly = !!detail && !!session && detail.owner.userId !== session.user.id;
  // A quote to an older post reads back to it; the owner edits their own posts.
  const roomMessages = useRoomMessages({
    roomId: id,
    conversationId,
    messages: history.messages,
    show: history.show,
    readOnly,
  });
  // Every running turn streams here live, exactly like a chat reply, each in its own stream: a turn that starts or ends never
  // touches the live row of another one. The page reloads when a turn settles.
  const [followed, setFollowed] = useState<string[]>([]);
  const [streams, setStreams] = useState<ReadonlyMap<string, StreamState>>(() => new Map());
  useEffect(() => {
    if (readOnly) return;
    setFollowed((prev) => nextFollowed(prev, turns, streams));
  }, [readOnly, turns, streams]);
  const onStreamState = useCallback((turnId: string, next: StreamState) => {
    setStreams((prev) => {
      const old = prev.get(turnId);
      if (old && old.busy === next.busy && old.rows === next.rows && old.error === next.error)
        return prev;
      return new Map(prev).set(turnId, next);
    });
  }, []);
  // A stream that is no longer followed has nothing more to show.
  useEffect(() => {
    setStreams((prev) => {
      const gone = [...prev.keys()].filter((k) => !followed.includes(k));
      if (!gone.length) return prev;
      const next = new Map(prev);
      for (const k of gone) next.delete(k);
      return next;
    });
  }, [followed]);
  const onTurnSettled = useCallback(async () => {
    await load();
    onChanged();
  }, [load, onChanged]);
  const liveRows = useMemo(
    () => followed.flatMap((turnId) => streams.get(turnId)?.rows ?? []),
    [followed, streams],
  );
  const streamBusy = busyIds(streams).length > 0;
  const streamError = [...streams.values()].find((s) => s.error);
  // When every open turn has its own live stream, the poll only has to catch the end; otherwise it carries what the streams miss.
  covered.current = !readOnly && coveredRoom(turns, streams);
  const runningTurns = turns.filter((t) => t.status === "running");
  const meAvatar = useProfile(Boolean(session)).data?.avatar;
  const me: Author = {
    name: session?.user.name ?? t("room.you"),
    image: session?.user.image,
    avatar: meAvatar,
  };
  const { pins, pinnedIds, setPinned } = usePins(detail?.discussion.conversationId, fail);
  // The bots this room draws: its members and tasks, and whatever the transcript and the pins name. Rows (a handed-over task shows its
  // member) look bots up by id.
  const spoken = useMemo(
    () => [...history.messages, ...liveRows, ...pins],
    [history.messages, liveRows, pins],
  );
  const { bots, byId: botsById } = useTranscriptBots(spoken, [
    ...(detail?.members.map((m) => m.botId) ?? []),
    ...turns.map((turn) => turn.botId),
    ...roomTasks.map((task) => task.botId),
    openBot,
  ]);
  const authorOf = useCallback(
    (row: Row): Author => {
      if (row.role === "user") return readOnly && detail ? { name: detail.owner.name } : me;
      if (row.role === "system") return { name: "Zetta" };
      const bot = bots.find((b) => b.id === row.botId);
      return { name: bot?.name ?? row.botName ?? t("room.bot"), bot };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    },
    [bots, session?.user.name, session?.user.image, meAvatar, readOnly, detail?.owner.name, t],
  );
  const rows = useMemo(
    () => transcriptRows(history.messages, liveRows),
    [history.messages, liveRows],
  );
  const polls = usePollActions(detail?.discussion.conversationId, fail);

  // The message the next post replies to. It belongs to one room, so it goes when the room changes.
  const [quoting, setQuoting] = useState<Row>();
  const [sent, setSent] = useState(0); // bumps on every send so the list jumps to the newest message
  useEffect(() => setQuoting(undefined), [id]);

  async function act(work: () => Promise<unknown>, done?: string) {
    setBusy(true);
    try {
      await work();
      if (done) toast.success(done);
      await load();
      onChanged();
      void refreshAttention();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }
  async function send(out: Outgoing) {
    setBusy(true);
    // A command empties the box at once, so what is typed while it runs is not lost; a refused one comes back.
    if (out.command) draft.current?.clear();
    try {
      // A `/command` runs on the server with no model, and wakes nobody in the room.
      if (out.command) await runRoomCommand(id, out.text);
      else {
        await discussionsApi.post(id, out.text, { ...out, ...quoteFields(quoting) });
        draft.current?.clear();
      }
      setQuoting(undefined);
      setSent((n) => n + 1);
      await load();
      onChanged();
      return true;
    } catch (e) {
      if (out.command) draft.current?.restore(out.text);
      fail(e);
      return false;
    } finally {
      setBusy(false);
    }
  }
  if (!detail)
    return (
      <p role="status" className="p-6 text-sm text-muted-foreground">
        {t("common:loading")}
      </p>
    );
  const d = detail.discussion,
    // Gates every control that writes: a closed room, or a team member who only reads it.
    isClosed = closed(d.status) || readOnly,
    roomTeam = d.teamId ? roomTeamQuery.data : undefined;
  const names = new Map(detail.members.map((m) => [m.botId, m.name]));
  // Running turns whose stream is not open (past the cap, or not attached yet) reach the page only through the poll.
  const unstreamed = runningTurns.filter((turn) => !streams.get(turn.id)?.busy);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col lg:flex-row">
      {!readOnly &&
        conversationId &&
        followed.map((turnId) => (
          <TurnStream
            key={turnId}
            conversationId={conversationId}
            turnId={turnId}
            tick={turnsQuery.dataUpdatedAt}
            onState={onStreamState}
            onSettled={onTurnSettled}
            onProposal={load}
          />
        ))}
      <section aria-label={t("room.transcript")} className="flex min-h-0 min-w-0 flex-1 flex-col">
        <PageHeader
          title={roomLabel(d)}
          icon={
            d.teamId ? (
              <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-primary/15 text-primary">
                <UsersThreeIcon aria-hidden="true" className="size-4" />
              </span>
            ) : (
              <KindIcon kind={d.kind} />
            )
          }
          {...(d.teamId ? { team: { teamId: d.teamId, roomId: id } } : {})}
          subtitle={<GoalLine goal={d.goal} onOpen={() => setDetails(true)} />}
        >
          {d.status !== "open" && (
            <span
              className={cn(
                "shrink-0 rounded px-1.5 py-0.5 text-xs font-medium",
                STATUS_CLASS[d.status],
              )}
            >
              {t(STATUS_KEY[d.status])}
            </span>
          )}
          <ActionHint
            label={t("room.members", { names: detail.members.map((m) => m.name).join(", ") })}
          >
            <button
              type="button"
              onClick={() => setDetails(true)}
              aria-label={t("room.members", {
                names: detail.members.map((m) => m.name).join(", "),
              })}
              className="hidden items-center gap-1 rounded-md px-1.5 py-1 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring sm:flex"
            >
              {detail.members.slice(0, 4).map((m) => (
                <BotAvatar key={m.botId} bot={botOf(bots, m.botId)} size={20} />
              ))}
              {detail.members.length > 4 && (
                <span className="text-xs text-muted-foreground tabular-nums">
                  +{detail.members.length - 4}
                </span>
              )}
            </button>
          </ActionHint>
          {d.teamId && (
            <div role="group" aria-label={t("room.view")} className="flex gap-0.5">
              {(
                [
                  ["chat", t("room.chat")],
                  ["canvas", t("room.canvas")],
                ] as const
              ).map(([v, label]) => (
                <button
                  key={v}
                  type="button"
                  aria-pressed={view === v}
                  onClick={() => onView(v)}
                  className={cn(
                    "h-6 rounded-md px-2 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring",
                    view === v
                      ? "bg-muted text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          <ActionHint label={t("room.details")}>
            <Button
              size="icon-sm"
              variant="ghost"

              aria-label={t("room.details")}
              aria-pressed={details}
              onClick={() => setDetails(!details)}
            >
              <InfoIcon />
            </Button>
          </ActionHint>
          {!isClosed && (
            <ActionHint label={t("room.silence")}>
              <Button
                size="icon-sm"
                variant="ghost"

                aria-label={t("room.silence")}
                disabled={busy || d.status === "paused"}
                onClick={() =>
                  void act(
                    () => discussionsApi.silence(id).then(goalLoop.refresh),
                    t("room.silenced"),
                  )
                }
              >
                <SpeakerSlashIcon />
              </Button>
            </ActionHint>
          )}
          {!readOnly && (
            <Menu
              asChild
              hover={false}
              title={t("room.actions")}
              floatingClassName="w-52"
              label={
                <ActionHint label={t("room.actions")}>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={t("room.actions")}
                    disabled={busy}
                  >
                    <DotsThreeIcon />
                  </Button>
                </ActionHint>
              }
            >
              {!isClosed && (
                <>
                  {d.createdByBotId && detail.members.length > 1 && goalLoop.loops.length === 0 && (
                    <MenuItem
                      title={t("actions.pursueGoal")}
                      onClick={() => setLoopForm({ goal: d.goal, doneWhen: "" })}
                    >
                      <RepeatIcon />
                      {t("actions.pursueGoal")}
                    </MenuItem>
                  )}
                  {d.teamId && (
                    <MenuItem title={t("actions.setTeamGoal")} onClick={() => setTeamGoal(d.goal)}>
                      <TargetIcon />
                      {t("actions.setTeamGoal")}
                    </MenuItem>
                  )}
                  {d.status === "open" ? (
                    <MenuItem
                      title={t("actions.pause")}
                      onClick={() => void act(() => discussionsApi.act(id, "pause"))}
                    >
                      <PauseIcon />
                      {t("actions.pause")}
                    </MenuItem>
                  ) : (
                    <MenuItem
                      title={t("actions.resume")}
                      onClick={() => void act(() => discussionsApi.act(id, "resume"))}
                    >
                      <PlayIcon />
                      {t("actions.resume")}
                    </MenuItem>
                  )}
                  <MenuItem
                    title={t("actions.stopGoals")}
                    onClick={async () => {
                      const ok = await Modal.confirm<boolean>({
                        title: t("actions.stopGoalsTitle"),
                        description: t("actions.stopGoalsText"),
                        confirm: { text: t("actions.stopGoals"), theme: "danger" },
                      });
                      if (ok)
                        void act(
                          () => discussionsApi.stopGoals(id).then(goalLoop.refresh),
                          t("actions.goalsStopped"),
                        );
                    }}
                  >
                    <StopCircleIcon />
                    {t("actions.stopGoals")}
                  </MenuItem>
                  <MenuItem title={t("actions.resolve")} onClick={() => setResolving("asking")}>
                    <CheckCircleIcon />
                    {t("actions.resolve")}
                  </MenuItem>
                  <MenuSeparator />
                  <MenuItem
                    title={t("actions.cancelRoom")}
                    className={MENU_DANGER}
                    onClick={async () => {
                      const ok = await Modal.confirm<boolean>({
                        title: t("actions.cancelTitle"),
                        description: t("actions.cancelText"),
                        confirm: { text: t("actions.cancelRoom"), theme: "danger" },
                      });
                      if (ok) void act(() => discussionsApi.act(id, "cancel"));
                    }}
                  >
                    <XCircleIcon />
                    {t("actions.cancelRoom")}
                  </MenuItem>
                </>
              )}
              <MenuItem
                title={t("actions.deleteRoom")}
                className={MENU_DANGER}
                onClick={async () => {
                  const ok = await Modal.confirm<boolean>({
                    title: t("actions.deleteTitle"),
                    description: t("actions.deleteText"),
                    confirm: { text: t("actions.deleteRoom"), theme: "danger" },
                  });
                  if (ok)
                    void act(
                      () =>
                        discussionsApi
                          .remove(id)
                          .then(() => navigate({ to: "/rooms", search: {} })),
                      t("actions.deleted"),
                    );
                }}
              >
                <TrashIcon />
                {t("actions.deleteRoom")}
              </MenuItem>
            </Menu>
          )}
        </PageHeader>
        {(goalLoop.loops.length ? goalLoop.loops : goalLoop.loop ? [goalLoop.loop] : []).map(
          (l) => (
            <LoopBanner
              key={l.id}
              loop={l}
              owner={l.botId === d.createdByBotId ? undefined : names.get(l.botId)}
              onChange={goalLoop.update}
              onError={(m) => toast.error(m)}
            />
          ),
        )}
        <RoomProgress room={d} botName={d.progressBotId ? names.get(d.progressBotId) : undefined} />
        {resolving === "asking" && (
          <ResolveForm
            bots={bots}
            work={busy ? "working" : "idle"}
            onCancel={() => setResolving("closed")}
            onSubmit={(outcome) =>
              void act(async () => {
                await discussionsApi.resolve(id, outcome);
                setResolving("closed");
              }, t("actions.resolved"))
            }
          />
        )}
        {teamGoal !== undefined && (
          <Drawer
            open
            onClose={() => setTeamGoal(undefined)}
            title={t("teamGoal.title")}
            description={t("teamGoal.description")}
          >
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                const goal = teamGoal.trim();
                void act(async () => {
                  await discussionsApi.update(id, d.version, { goal });
                  // Not translated: a message posted into the room, which the bots read.
                  await discussionsApi.post(id, `Team goal: ${goal}`);
                }, t("teamGoal.sent")).then(() => setTeamGoal(undefined));
              }}
            >
              <MentionTextarea
                title={t("teamGoal.goal")}
                rows={4}
                maxLength={1000}
                bots={bots}
                value={teamGoal}
                onChange={setTeamGoal}
              />
              <Button type="submit" disabled={busy || !teamGoal.trim()}>
                {t("teamGoal.submit")}
              </Button>
            </form>
          </Drawer>
        )}
        {loopForm && (
          <Drawer
            open
            onClose={() => setLoopForm(undefined)}
            title={t("loop.title")}
            description={t("loop.description")}
          >
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                void act(() => discussionsApi.startLoop(id, loopForm), t("loop.started")).then(() =>
                  setLoopForm(undefined),
                );
              }}
            >
              <MentionTextarea
                title={t("loop.goal")}
                rows={3}
                maxLength={500}
                bots={bots}
                value={loopForm.goal}
                onChange={(goal) => setLoopForm({ ...loopForm, goal })}
              />
              <Input
                title={t("loop.doneWhen")}
                maxLength={300}
                placeholder={t("loop.doneWhenPlaceholder")}
                value={loopForm.doneWhen}
                onChange={(e) => setLoopForm({ ...loopForm, doneWhen: e.target.value })}
              />
              <Button
                type="submit"
                disabled={busy || !loopForm.goal.trim() || !loopForm.doneWhen.trim()}
              >
                {t("loop.submit")}
              </Button>
            </form>
          </Drawer>
        )}
        {d.teamId && view === "canvas" ? (
          <>
            <Suspense
              fallback={
                <p role="status" className="p-6 text-sm text-muted-foreground">
                  {t("common:loading")}
                </p>
              }
            >
              <RoomCanvas
                bots={bots}
                members={detail.members}
                chiefId={d.createdByBotId}
                turns={roomSteps}
                tasks={roomTasks}
                taskCounts={taskCounts}
                onOpen={setOpenBot}
              />
            </Suspense>
            {openBot && (
              <StepsDrawer
                bot={
                  bots.find((b) => b.id === openBot) ?? {
                    id: openBot,
                    name: names.get(openBot) ?? t("room.bot"),
                  }
                }
                role={detail.members.find((m) => m.botId === openBot)?.role ?? ""}
                turns={roomSteps.filter((t) => t.botId === openBot)}
                tasks={roomTasks.filter((t) => t.botId === openBot)}
                olderTurns={{
                  hasMore: stepsQuery.hasNextPage,
                  loading: stepsQuery.isFetchingNextPage,
                  load: () => void stepsQuery.fetchNextPage(),
                }}
                moreTasks={{
                  hasMore: tasksQuery.hasNextPage,
                  loading: tasksQuery.isFetchingNextPage,
                  load: () => void tasksQuery.fetchNextPage(),
                }}
                onClose={() => setOpenBot(undefined)}
              />
            )}
          </>
        ) : (
          <>
            <BotsContext.Provider value={botsById}>
              <PinsBar
                pins={pins}
                authorOfPin={(pin) => pinAuthorOf(pin, authorOf)}
                onUnpin={(id) => setPinned(id, false)}
                onShow={history.show}
              />
              <MessageList
                key={d.conversationId}
                older={history.older}
                followToken={sent}
                rows={rows}
                bots={bots}
                authorOf={authorOf}
                busy={turnsOpen(turns) > 0 || streamBusy}
                label={t("room.messagesLabel")}
                threads={false}
                pinnedIds={pinnedIds}
                editingId={roomMessages.editingId}
                actions={{
                  ...roomMessages.actions,
                  onPin: (row, pin) => setPinned(row.id, pin),
                  onVote: polls.vote,
                  // A person who only reads the room (a team member) votes, but the poll is not theirs to close.
                  ...(readOnly ? {} : { onClosePoll: polls.close }),
                  onReact: (row, emoji) => void chatClient.react(row.id, emoji).then(load, fail),
                  onReply: () => {},
                  onQuote: setQuoting,
                  onSaveToMemory: (row) =>
                    void chatClient.saveToMemory(d.title, row.content).then(
                      (r) =>
                        toast.success(
                          <span>
                            <SavedToMemory slug={r.slug} />
                          </span>,
                        ),
                      fail,
                    ),
                }}
                intro={
                  rows.length === 0 && !history.older.hasMore ? (
                    <p role="status" className="chat-gutter py-6 text-sm text-muted-foreground">
                      {t("room.noMessages")}
                    </p>
                  ) : null
                }
                footer={
                  unstreamed.length ? (
                    <p role="status" className="chat-gutter py-2 text-xs text-muted-foreground">
                      {t("room.working", {
                        count: unstreamed.length,
                        names: unstreamed
                          .map((turn) => names.get(turn.botId) ?? t("room.aBot"))
                          .join(", "),
                      })}
                    </p>
                  ) : null
                }
              />
            </BotsContext.Provider>
            <div className="chat-gutter shrink-0 space-y-2 pb-5">
              {briefs.length > 0 && (
                <ProposalsPanel
                  proposals={briefs}
                  bots={bots}
                  notify={(m) => toast(m)}
                  onResolved={() => void load()}
                  onBotsChanged={() => void load()}
                />
              )}
              {streamError?.error && (
                <Alert theme="danger" onClose={() => streamError.clearError?.()}>
                  <p className="break-words">{errorMessage(streamError.error)}</p>
                </Alert>
              )}
              {runningTurns.map((turn) => (
                <ComputerActivity
                  key={turn.id}
                  botId={turn.botId}
                  botName={names.get(turn.botId)}
                />
              ))}
              {readOnly && (
                <p role="note" className="text-sm text-muted-foreground">
                  {t("room.readOnly", { owner: detail.owner.name })}
                </p>
              )}
              {!isClosed && (
                <DraftComposer
                  storageKey={draftKey(undefined, d.conversationId)}
                  handle={draft}
                  placeholder={t("room.placeholder", {
                    bot: detail.members[0]?.name.replace(/\s+/g, "") ?? t("room.bot"),
                  })}
                  bots={bots.filter((b) => names.has(b.id))}
                  // Only the members of the room can be tagged here.
                  mentionScope="given"
                  busy={busy}
                  conversationId={d.conversationId}
                  memory
                  commands="room"
                  polls
                  skillBots={detail.members.map((m) => m.botId)}
                  replyTo={
                    quoting &&
                    quoteChip(quoting, authorOf(quoting).name, () => setQuoting(undefined))
                  }
                  onEditLast={roomMessages.editLast}
                  onSubmit={send}
                  onError={fail}
                />
              )}
            </div>
          </>
        )}
      </section>
      {details && (
        <aside
          aria-label={t("room.details")}
          className="max-h-[45%] min-w-0 shrink-0 space-y-5 overflow-x-hidden overflow-y-auto border-t p-4 text-sm break-words lg:max-h-none lg:w-80 lg:border-t-0 lg:border-l"
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-heading text-base font-medium">{t("details.title")}</h3>
            <div className="flex items-center gap-1">
              {canEditRoom(d, !readOnly) && (
                <Link
                  to="/rooms/$roomId/settings"
                  params={{ roomId: id }}
                  className="inline-flex h-8 items-center rounded-md border border-field bg-card px-3 text-sm font-medium hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
                >
                  {t("details.edit")}
                </Link>
              )}
              <ActionHint label={t("details.close")}>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={t("details.close")}
                  onClick={() => setDetails(false)}
                >
                  <XIcon />
                </Button>
              </ActionHint>
            </div>
          </div>
          {d.tainted && (
            <Alert theme="warn">
              {d.originInbound
                ? t("details.taintedFrom", { chat: d.originInbound.chatName })
                : t("details.tainted")}
            </Alert>
          )}
          <BotsContext.Provider value={botsById}>
            <div className="space-y-1">
              <h4 className="label-mono">{t(GOAL_KEY)}</h4>
              {d.goal ? (
                <Response text={d.goal} />
              ) : (
                <p className="text-muted-foreground">{t("details.notSet")}</p>
              )}
            </div>
            {d.summary && (
              <div className="space-y-1">
                <h4 className="label-mono">{t("details.outcome")}</h4>
                <p className="whitespace-pre-wrap">{d.summary}</p>
              </div>
            )}
            {roomTeam && (
              <div className="space-y-1">
                <h4 className="label-mono">{t("details.teamContext")}</h4>
                <p className="line-clamp-6 whitespace-pre-wrap break-words">
                  {roomTeam.context || t("details.empty")}
                </p>
                <Link
                  className="text-xs text-primary hover:underline"
                  to="/teams/$teamId/settings"
                  params={{ teamId: roomTeam.id }}
                  search={{ room: id }}
                >
                  {t("details.editInTeam")}
                </Link>
              </div>
            )}
            {detail.routines.length > 0 && (
              <div className="space-y-1">
                <h4 className="label-mono">{t("details.routines")}</h4>
                <ul className="space-y-1">
                  {detail.routines.map((r) => (
                    <li key={r.id}>
                      <Link
                        className="text-primary hover:underline"
                        to="/routines"
                        search={{ routine: r.id }}
                      >
                        {r.title}
                      </Link>{" "}
                      <span className="text-xs text-muted-foreground">
                        {isRoutineStatus(r.status) ? t(ROUTINE_STATUS_KEY[r.status]) : r.status}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className="space-y-1">
              {/* Not translated: "v3" is the mark of a version, the same in every language. */}
              <h4 className="label-mono">
                {t(CONTEXT_KEY)}{" "}
                <span className="font-normal normal-case">v{d.contextVersion}</span>
              </h4>
              {d.context ? (
                <Response text={d.context} />
              ) : (
                <p className="text-muted-foreground">{t("details.empty")}</p>
              )}
            </div>
          </BotsContext.Provider>
          <div className="space-y-2">
            <h4 className="label-mono">{t("details.bots")}</h4>
            <ul className="space-y-2.5">
              {detail.members.map((m) => (
                <li key={m.botId} className="space-y-1">
                  <div className="flex items-center gap-2">
                    <BotAvatar bot={botOf(bots, m.botId)} size={20} />
                    <span className="min-w-0 truncate font-medium">{m.name}</span>
                    {m.botId === d.createdByBotId && (
                      <Tag theme="secondary" size="tiny">
                        {t("details.facilitator")}
                      </Tag>
                    )}
                    {m.code && (
                      <Tag theme="neutral" size="tiny">
                        {t("details.code")}
                      </Tag>
                    )}
                  </div>
                  {m.role && <p className="pl-7 text-xs text-muted-foreground">{m.role}</p>}
                  {m.code && d.tainted && (
                    <div className="pl-7">
                      <Checkbox
                        checked={m.requireApproval}
                        disabled={busy || isClosed}
                        onChange={(e) =>
                          void act(() => discussionsApi.setApproval(id, m.botId, e.target.checked))
                        }
                      >
                        {t("details.askBeforeActs")}
                      </Checkbox>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </div>
          {d.originConversationId && (
            <Link
              className="block text-xs text-primary hover:underline"
              to="/chat/{-$chatId}"
              params={{ chatId: d.originConversationId }}
            >
              {t("details.openOrigin")}
            </Link>
          )}
        </aside>
      )}
    </div>
  );
}

/** Only a bot that finished its setup can join a room. */
const READY: BotFilters = { setup: "ready" };

function NewRoom({
  onCancel,
  onCreated,
}: {
  onCancel: () => void;
  onCreated: (id: string) => void;
}) {
  const { t } = useTranslation(["discussions", "common", "teams"]);
  const [task, setTask] = useState("");
  const [more, setMore] = useState("");
  const [busy, setBusy] = useState(false);
  const [teamId, setTeamId] = useState("");
  // Ticked bots stay apart from the goal text, so a room can start with members and no goal.
  const [ticked, setTicked] = useState<string[]>([]);
  // The ready bots a page at a time, the server searching them; the ones ticked or tagged in the goal stay on screen.
  const picker = useBotPicker(READY, [...ticked, ...mentionIds(task, "bot")]);
  // A name typed by hand after `@` may be a bot of no loaded page: it is asked for once the typing stops.
  const typed = useDebounced(task, 300);
  const named = useBotsByName(
    legacyMentions(typed).flatMap((m) => (m.sigil === "@" ? [m.key] : [])),
  );
  const ready = [...new Map([...picker.bots, ...named].map((b) => [b.id, b])).values()].filter(
    (b) => b.onboarded,
  );
  const mentioned = mentionedBots(task, ready);
  const picked = ready.filter((b) => ticked.includes(b.id) || mentioned.some((m) => m.id === b.id));
  const [teamQuery, setTeamQuery] = useState("");
  const teamList = useTeamPages({ q: teamQuery }, [teamId]);
  // A team can start a room only with a chief and one more bot.
  const teams = useMemo(
    () =>
      (teamList.teams ?? []).filter(
        (team) => team.members.length >= 2 && team.members.some((m) => m.kind === "chief"),
      ),
    [teamList.teams],
  );
  async function submit(form: HTMLFormElement) {
    const f = new FormData(form);
    const title = String(f.get("title") ?? "");
    setBusy(true);
    try {
      if (teamId) {
        // The team's chief and bots join; the team context is shared with the room.
        const goal = task.trim();
        const roomId = await teamsApi.startRoom(teamId, {
          title,
          ...(goal ? { goal, firstMessage: goal } : {}),
        });
        // The team route has no field for the details, so they are saved on the room it just opened.
        const details = more.trim();
        if (details) {
          const room = await discussionsApi.get(roomId);
          await discussionsApi.update(roomId, room.discussion.version, { context: details });
        }
        onCreated(roomId);
      } else {
        const d = await discussionsApi.create({
          title,
          goal: task.trim(),
          context: more.trim(),
          members: picked.map((b) => ({ bot: b.id })),
        });
        onCreated(d.id);
      }
      void refreshAttention();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <PageHeader
        title={t("create.title")}
        icon={<HashIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />}
      />
      <form
        className="mx-auto flex min-h-0 w-full max-w-5xl flex-1 flex-col gap-6 overflow-y-auto p-4 md:p-8"
        onSubmit={(e) => {
          e.preventDefault();
          void submit(e.currentTarget);
        }}
      >
        <div className="space-y-1">
          <p className="text-sm text-muted-foreground">{t("create.intro")}</p>
        </div>
        <Input
          title={t("create.name")}
          name="title"
          required
          maxLength={120}
          placeholder={t("create.namePlaceholder")}
          autoFocus
        />
        <Select
          title={t("create.team")}
          required={false}
          value={teamId}
          onChange={(e) => setTeamId(e.target.value)}
          options={[
            { value: "", label: t("create.noTeam") },
            ...teams.map((team) => ({ value: team.id, label: team.name })),
          ]}
        />
        <PickerPages
          label={t("teams:picker.search")}
          q={teamQuery}
          onSearch={setTeamQuery}
          long={teamList.long}
          hasMore={teamList.hasMore}
          loadingMore={teamList.loadingMore}
          more={teamList.more}
        />
        <MentionTextarea
          title={t("create.task")}
          value={task}
          onChange={setTask}
          bots={ready}
          required={false}
          rows={4}
          maxLength={1000}
          placeholder={t("create.taskPlaceholder")}
        />
        <MentionTextarea
          title={t(NEW_ROOM_MORE_KEY)}
          value={more}
          onChange={setMore}
          bots={ready}
          required={false}
          rows={4}
          maxLength={8000}
          placeholder={t("create.morePlaceholder")}
        />
        {!teamId && (
          <fieldset className="flex flex-col gap-3">
            <legend className="mb-3 text-sm font-medium">{t("create.bots")}</legend>
            {ready.length === 0 ? (
              <p className="text-xs text-muted-foreground">{t("create.noBots")}</p>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {ready.map((b) => (
                  <label
                    key={b.id}
                    className="relative flex cursor-pointer items-start gap-3 rounded-lg border bg-card p-3 transition-colors hover:bg-accent/40 has-[:checked]:border-primary has-[:checked]:bg-primary/10 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring"
                  >
                    <input
                      type="checkbox"
                      className="peer sr-only"
                      checked={picked.some((p) => p.id === b.id)}
                      onChange={(e) => {
                        setTicked((ids) =>
                          e.target.checked ? [...ids, b.id] : ids.filter((id) => id !== b.id),
                        );
                        if (!e.target.checked) setTask((text) => withoutMention(text, b));
                      }}
                    />
                    <BotAvatar bot={b} size={32} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{b.name}</span>
                      {b.description && (
                        <span className="line-clamp-2 text-xs text-muted-foreground">
                          {b.description}
                        </span>
                      )}
                    </span>
                    <CheckCircleIcon
                      weight="fill"
                      aria-hidden="true"
                      className="absolute top-2 right-2 size-4 text-primary opacity-0 peer-checked:opacity-100"
                    />
                  </label>
                ))}
              </div>
            )}
            <BotPickerPages picker={picker} />
          </fieldset>
        )}
        <div className="flex gap-3 pt-2">
          <Button type="submit" disabled={busy || (!teamId && picked.length === 0)}>
            {t("create.submit")}
          </Button>
          <Button type="button" variant="ghost" onClick={onCancel}>
            {t("common:cancel")}
          </Button>
        </div>
      </form>
    </>
  );
}
