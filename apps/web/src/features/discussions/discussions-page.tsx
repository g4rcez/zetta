import { ActionHint } from "@/components/action-hint";
import { useQuery, useQueryClient } from "@tanstack/react-query";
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
import { chatClient, errorMessage, type Bot, type Message } from "../chat/chat-client";
import { transcriptRows, type Row } from "../chat/chat-rows";
import type { Outgoing } from "../chat/composer";
import { DraftComposer, type DraftHandle } from "../chat/draft-composer";
import { draftKey } from "../chat/use-draft";
import { LoopBanner, useGoalLoop } from "../chat/loop-banner";
import { RoomProgress } from "./room-progress";
import { pollEvery } from "@/lib/query-policy";
import { chatQueries } from "../chat/chat-queries";
import { useRooms, useSidebarData, useTeams } from "../chat/sidebar-data";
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
import {
  discussionsApi,
  discussionsQueries,
  STATUS_LABEL,
  type DiscussionDetail,
  type DiscussionListItem,
  type DiscussionStatus,
  type RoomKind,
  type RoomTask,
  type RoomTurn,
} from "./discussions-api";
import { teamsApi } from "../teams/teams-api";
import {
  canEditRoom,
  CONTEXT_LABEL,
  GOAL_LABEL,
  goalLine,
  NEW_ROOM_MORE_LABEL,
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

/** Turns of a room that are running or waiting to run. */
const turnsOpen = (d: DiscussionDetail | undefined) =>
  d?.turns.filter((t) => t.status === "running" || t.status === "queued").length ?? 0;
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
const NO_MESSAGES: Message[] = [];
const NO_STEPS: { turns: RoomTurn[]; tasks: RoomTask[] } = { turns: [], tasks: [] };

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

/** The first line of the room's goal under its title. It opens the details, where the whole goal and the details are read. */
function GoalLine({ goal, onOpen }: { goal: string; onOpen: () => void }) {
  const line = goalLine(goal);
  if (!line) return null;
  return (
    // No hint: it shows the goal's own words.
    <button
      type="button"
      onClick={onOpen}
      aria-label={`What this room is for: ${line}. Open the room details`}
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
  return (
    <header className="flex h-12 shrink-0 items-center gap-1 border-b px-3">
      <div className={cn("flex min-w-0 flex-col justify-center", team && "max-w-[60%]")}>
        {team ? (
          // No hint: it shows the room title.
          <Link
            to="/teams/$teamId/settings"
            params={{ teamId: team.teamId }}
            search={{ room: team.roomId }}
            aria-label={`${title} team settings`}
            className="flex min-w-0 items-center gap-2 rounded-md px-1.5 py-0.5 text-left hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
          >
            {icon}
            <h2 className="truncate font-heading text-base font-medium leading-tight">{title}</h2>
            <StatusHint label="Team">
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
}: {
  selectedId?: string | undefined;
  view?: "chat" | "canvas";
  creating?: boolean;
}) {
  const navigate = useNavigate();
  const { bots } = useSidebarData();
  const { reload } = useRooms();

  return (
    <div className="flex h-full min-h-0 flex-col">
      <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        {creating ? (
          <NewRoom
            bots={bots}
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
            bots={bots}
            onChanged={() => void reload()}
          />
        ) : (
          <RoomBrowser bots={bots} />
        )}
      </section>
    </div>
  );
}

type BrowserTab = "active" | "closed" | "issues";
const TAB_LABEL: Record<BrowserTab, string> = {
  active: "Active",
  closed: "Closed",
  issues: "Bot issues",
};
const EMPTY: Record<BrowserTab, string> = {
  active:
    "No active rooms. Your chief opens one when a task needs several bots, or start one yourself.",
  closed: "No closed rooms yet.",
  issues:
    "No bot issues. When a bot is blocked, your chief opens a room here to get it moving again.",
};

/** The room list for /rooms with no room open: find any room, including closed ones and the Chief's bot issues. */
function RoomBrowser({ bots }: { bots: Bot[] }) {
  const navigate = useNavigate();
  const { rooms } = useRooms();
  const [tab, setTab] = useState<BrowserTab>("active");
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const shown = useMemo(() => {
    const all = rooms ?? [];
    // The server answers newest first, which is what browsing wants.
    const inTab = all.filter((d) =>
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
        title="Rooms"
        icon={<HashIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />}
      >
        <Button size="sm" onClick={newRoom}>
          <PlusIcon className="size-4" aria-hidden="true" />
          New room
        </Button>
      </PageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl space-y-3 p-4">
          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-48 flex-1">
              <Input
                title="Find a room"
                hiddenLabel
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Find a room…"
                left={
                  <MagnifyingGlassIcon
                    aria-hidden="true"
                    className="size-4 text-muted-foreground"
                  />
                }
              />
            </div>
            <div role="group" aria-label="Show" className="flex gap-0.5">
              {(Object.keys(TAB_LABEL) as BrowserTab[]).map((t) => (
                <button
                  key={t}
                  type="button"
                  aria-pressed={tab === t}
                  onClick={() => setTab(t)}
                  className={cn(
                    "h-8 rounded-md px-3 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring",
                    tab === t
                      ? "bg-secondary text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {TAB_LABEL[t]}
                </button>
              ))}
            </div>
          </div>
          {!rooms ? (
            <p role="status" className="py-6 text-sm text-muted-foreground">
              Loading…
            </p>
          ) : shown.length === 0 ? (
            <div className="space-y-3 py-10 text-center text-sm text-muted-foreground">
              <p className="mx-auto max-w-prose text-pretty">
                {q ? `No rooms match “${query.trim()}”.` : EMPTY[tab]}
              </p>
              {!q && tab === "active" && (
                <Button size="sm" variant="outline" onClick={newRoom}>
                  <PlusIcon className="size-4" aria-hidden="true" />
                  New room
                </Button>
              )}
            </div>
          ) : (
            <ul className="divide-y rounded-lg border">
              {shown.map((d) => (
                <BrowserRow key={d.id} d={d} bots={bots} />
              ))}
            </ul>
          )}
        </div>
      </div>
    </>
  );
}

function BrowserRow({ d, bots }: { d: DiscussionListItem; bots: Bot[] }) {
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
  bots,
  onChanged,
}: {
  id: string;
  view: "chat" | "canvas";
  onView: (v: "chat" | "canvas") => void;
  bots: Bot[];
  onChanged: () => void;
}) {
  const { data: session } = authClient.useSession();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const draft = useRef<DraftHandle | null>(null);
  const teams = useTeams();
  const [busy, setBusy] = useState(false);
  const [openBot, setOpenBot] = useState<string>();
  const [loopForm, setLoopForm] = useState<{ goal: string; doneWhen: string }>();
  const [teamGoal, setTeamGoal] = useState<string>();
  const [details, setDetails] = useDetailsPanel();
  const fail = useCallback((e: unknown) => toast.error(errorMessage(e)), []);
  // Detail, messages and proposals are three cache entries that load side by side. They poll together: fast while a turn runs,
  // slow when live streams already show every open turn (`covered`); each stream reloads the room when its turn settles.
  const covered = useRef(false);
  const detailQuery = useQuery({
    ...discussionsQueries.detail(id),
    refetchInterval: (q) =>
      pollEvery(2000, 10_000, turnsOpen(q.state.data) > 0 && !covered.current),
  });
  const detail = detailQuery.data;
  const every = pollEvery(2000, 10_000, turnsOpen(detail) > 0 && !covered.current);
  const conversationId = detail?.discussion.conversationId;
  const messagesQuery = useQuery({
    ...chatQueries.messages(conversationId ?? ""),
    enabled: !!conversationId,
    refetchInterval: every,
  });
  const messages = (conversationId && messagesQuery.data) || NO_MESSAGES;
  // Only the approvals raised in this room: a member bot's request from its own chat or another room is approved there.
  const proposalsQuery = useQuery({
    ...chatQueries.proposals(undefined, { roomId: id }),
    refetchInterval: every,
  });
  // Same panel as a chat: the briefs that gate this discussion and whatever its bots proposed (config changes, and so on).
  // Rows of the transcript (a handed-over task shows its member) look bots up by id.
  const botsById = useMemo(() => new Map(bots.map((b) => [b.id, b])), [bots]);
  const briefs = useMemo(
    () => (proposalsQuery.data ?? []).filter((p) => p.kind !== "open_discussion"),
    [proposalsQuery.data],
  );
  const stepsQuery = useQuery({
    ...discussionsQueries.steps(id),
    enabled: !!detail?.discussion.teamId && view === "canvas",
    refetchInterval: every,
  });
  const room = stepsQuery.data ?? NO_STEPS;
  const loadError = detailQuery.error ?? messagesQuery.error ?? proposalsQuery.error;
  useEffect(() => {
    if (loadError) toast.error(errorMessage(loadError), { id: "room-load" });
  }, [loadError]);
  /** Fetches the room again now (after a write, a settled turn or a new proposal) and resolves when it is fresh. */
  const load = useCallback(async () => {
    await Promise.all([
      // Exact: the steps of the canvas have their own poll, and refetching them here would repeat their large payload.
      qc.invalidateQueries({ queryKey: discussionsQueries.detail(id).queryKey, exact: true }),
      qc.invalidateQueries({ queryKey: ["conversations", conversationId, "messages"] }),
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
  // A quote to an older post loads the page around it; the owner edits their own posts.
  const roomMessages = useRoomMessages({
    roomId: id,
    conversationId,
    loaded: messages,
    readOnly,
    onError: fail,
  });
  // Every running turn streams here live, exactly like a chat reply, each in its own stream: a turn that starts or ends never
  // touches the live row of another one. The page reloads when a turn settles.
  const [followed, setFollowed] = useState<string[]>([]);
  const [streams, setStreams] = useState<ReadonlyMap<string, StreamState>>(() => new Map());
  useEffect(() => {
    if (readOnly) return;
    setFollowed((prev) => nextFollowed(prev, detail?.turns ?? [], streams));
  }, [readOnly, detail?.turns, streams]);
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
  covered.current = !readOnly && coveredRoom(detail?.turns ?? [], streams);
  const runningTurns = detail?.turns.filter((t) => t.status === "running") ?? [];
  const meAvatar = useProfile(Boolean(session)).data?.avatar;
  const me: Author = {
    name: session?.user.name ?? "You",
    image: session?.user.image,
    avatar: meAvatar,
  };
  const authorOf = useCallback(
    (row: Row): Author => {
      if (row.role === "user") return readOnly && detail ? { name: detail.owner.name } : me;
      if (row.role === "system") return { name: "Zetta" };
      const bot = bots.find((b) => b.id === row.botId);
      return { name: bot?.name ?? row.botName ?? "Bot", bot };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    },
    [bots, session?.user.name, session?.user.image, meAvatar, readOnly, detail?.owner.name],
  );
  const rows = useMemo(
    () => transcriptRows(roomMessages.messages, liveRows),
    [roomMessages.messages, liveRows],
  );
  const { pins, pinnedIds, setPinned } = usePins(detail?.discussion.conversationId, fail);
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
        Loading…
      </p>
    );
  const d = detail.discussion,
    // Gates every control that writes: a closed room, or a team member who only reads it.
    isClosed = closed(d.status) || readOnly,
    roomTeam = d.teamId ? teams.find((t) => t.id === d.teamId) : undefined;
  const names = new Map(detail.members.map((m) => [m.botId, m.name]));
  // Running turns whose stream is not open (past the cap, or not attached yet) reach the page only through the poll.
  const unstreamed = runningTurns.filter((t) => !streams.get(t.id)?.busy);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col lg:flex-row">
      {!readOnly &&
        conversationId &&
        followed.map((turnId) => (
          <TurnStream
            key={turnId}
            conversationId={conversationId}
            turnId={turnId}
            tick={detailQuery.dataUpdatedAt}
            onState={onStreamState}
            onSettled={onTurnSettled}
            onProposal={load}
          />
        ))}
      <section aria-label="Transcript" className="flex min-h-0 min-w-0 flex-1 flex-col">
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
              {STATUS_LABEL[d.status]}
            </span>
          )}
          <ActionHint label={`Members: ${detail.members.map((m) => m.name).join(", ")}`}>
            <button
              type="button"
              onClick={() => setDetails(true)}
              aria-label={`Members: ${detail.members.map((m) => m.name).join(", ")}`}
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
            <div role="group" aria-label="Room view" className="flex gap-0.5">
              {(
                [
                  ["chat", "Chat"],
                  ["canvas", "Canvas"],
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
          <ActionHint label="Room details">
            <Button
              size="icon-sm"
              variant="ghost"

              aria-label="Room details"
              aria-pressed={details}
              onClick={() => setDetails(!details)}
            >
              <InfoIcon />
            </Button>
          </ActionHint>
          {!isClosed && (
            <ActionHint label="Silence bots">
              <Button
                size="icon-sm"
                variant="ghost"

                aria-label="Silence bots"
                disabled={busy || d.status === "paused"}
                onClick={() =>
                  void act(
                    () => discussionsApi.silence(id).then(goalLoop.refresh),
                    "Bots silenced. They wait until you post.",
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
              title="Room actions"
              floatingClassName="w-52"
              label={
                <ActionHint label="Room actions">
                  <Button size="icon-sm" variant="ghost" aria-label="Room actions" disabled={busy}>
                    <DotsThreeIcon />
                  </Button>
                </ActionHint>
              }
            >
              {!isClosed && (
                <>
                  {d.createdByBotId && detail.members.length > 1 && goalLoop.loops.length === 0 && (
                    <MenuItem
                      title="Pursue goal"
                      onClick={() => setLoopForm({ goal: d.goal, doneWhen: "" })}
                    >
                      <RepeatIcon />
                      Pursue goal
                    </MenuItem>
                  )}
                  {d.teamId && (
                    <MenuItem title="Set team goal" onClick={() => setTeamGoal(d.goal)}>
                      <TargetIcon />
                      Set team goal
                    </MenuItem>
                  )}
                  {d.status === "open" ? (
                    <MenuItem
                      title="Pause"
                      onClick={() => void act(() => discussionsApi.act(id, "pause"))}
                    >
                      <PauseIcon />
                      Pause
                    </MenuItem>
                  ) : (
                    <MenuItem
                      title="Resume"
                      onClick={() => void act(() => discussionsApi.act(id, "resume"))}
                    >
                      <PlayIcon />
                      Resume
                    </MenuItem>
                  )}
                  <MenuItem
                    title="Stop goals"
                    onClick={async () => {
                      const ok = await Modal.confirm<boolean>({
                        title: "Stop all goals?",
                        description: "The room and its history stay.",
                        confirm: { text: "Stop goals", theme: "danger" },
                      });
                      if (ok)
                        void act(
                          () => discussionsApi.stopGoals(id).then(goalLoop.refresh),
                          "Goals stopped.",
                        );
                    }}
                  >
                    <StopCircleIcon />
                    Stop goals
                  </MenuItem>
                  <MenuItem
                    title="Resolve"
                    onClick={() => {
                      const summary = window.prompt("What was the outcome?");
                      if (summary?.trim())
                        void act(() => discussionsApi.resolve(id, summary.trim()), "Resolved.");
                    }}
                  >
                    <CheckCircleIcon />
                    Resolve
                  </MenuItem>
                  <MenuSeparator />
                  <MenuItem
                    title="Cancel room"
                    className={MENU_DANGER}
                    onClick={async () => {
                      const ok = await Modal.confirm<boolean>({
                        title: "Cancel this room?",
                        description: "Queued bot turns are dropped.",
                        confirm: { text: "Cancel room", theme: "danger" },
                      });
                      if (ok) void act(() => discussionsApi.act(id, "cancel"));
                    }}
                  >
                    <XCircleIcon />
                    Cancel room
                  </MenuItem>
                </>
              )}
              <MenuItem
                title="Delete room"
                className={MENU_DANGER}
                onClick={async () => {
                  const ok = await Modal.confirm<boolean>({
                    title: "Delete this room?",
                    description: "It stops and leaves your lists. Its history is kept.",
                    confirm: { text: "Delete room", theme: "danger" },
                  });
                  if (ok)
                    void act(
                      () =>
                        discussionsApi
                          .remove(id)
                          .then(() => navigate({ to: "/rooms", search: {} })),
                      "Room deleted.",
                    );
                }}
              >
                <TrashIcon />
                Delete room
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
        {teamGoal !== undefined && (
          <Drawer
            open
            onClose={() => setTeamGoal(undefined)}
            title="Set the team goal"
            description="The chief reads it and proposes a goal for each member. Nothing starts until you approve."
          >
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                const goal = teamGoal.trim();
                void act(async () => {
                  await discussionsApi.update(id, d.version, { goal });
                  await discussionsApi.post(id, `Team goal: ${goal}`);
                }, "The chief is on it.").then(() => setTeamGoal(undefined));
              }}
            >
              <MentionTextarea
                title="Goal"
                rows={4}
                maxLength={1000}
                bots={bots}
                value={teamGoal}
                onChange={setTeamGoal}
              />
              <Button type="submit" disabled={busy || !teamGoal.trim()}>
                Send to the chief
              </Button>
            </form>
          </Drawer>
        )}
        {loopForm && (
          <Drawer
            open
            onClose={() => setLoopForm(undefined)}
            title="Pursue a goal"
            description="The team keeps discussing and working, step after step, until the goal is met. You can stop it at any time."
          >
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                void act(() => discussionsApi.startLoop(id, loopForm), "The team is on it.").then(
                  () => setLoopForm(undefined),
                );
              }}
            >
              <MentionTextarea
                title="Goal"
                rows={3}
                maxLength={500}
                bots={bots}
                value={loopForm.goal}
                onChange={(goal) => setLoopForm({ ...loopForm, goal })}
              />
              <Input
                title="Done when"
                maxLength={300}
                placeholder="How the team will know it is finished"
                value={loopForm.doneWhen}
                onChange={(e) => setLoopForm({ ...loopForm, doneWhen: e.target.value })}
              />
              <Button
                type="submit"
                disabled={busy || !loopForm.goal.trim() || !loopForm.doneWhen.trim()}
              >
                Start the loop
              </Button>
            </form>
          </Drawer>
        )}
        {d.teamId && view === "canvas" ? (
          <>
            <Suspense
              fallback={
                <p role="status" className="p-6 text-sm text-muted-foreground">
                  Loading…
                </p>
              }
            >
              <RoomCanvas
                bots={bots}
                members={detail.members}
                chiefId={d.createdByBotId}
                turns={room.turns}
                tasks={room.tasks}
                onOpen={setOpenBot}
              />
            </Suspense>
            {openBot && (
              <StepsDrawer
                bot={
                  bots.find((b) => b.id === openBot) ?? {
                    id: openBot,
                    name: names.get(openBot) ?? "Bot",
                  }
                }
                role={detail.members.find((m) => m.botId === openBot)?.role ?? ""}
                turns={room.turns.filter((t) => t.botId === openBot)}
                tasks={room.tasks.filter((t) => t.botId === openBot)}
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
              />
              <MessageList
                key={d.conversationId}
                followToken={sent}
                rows={rows}
                bots={bots}
                authorOf={authorOf}
                busy={turnsOpen(detail) > 0 || streamBusy}
                label="Room transcript"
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
                            Saved to your{" "}
                            <Link
                              to="/memory/$slug"
                              params={{ slug: r.slug }}
                              className="underline"
                            >
                              memory
                            </Link>
                            .
                          </span>,
                        ),
                      fail,
                    ),
                }}
                intro={
                  rows.length === 0 ? (
                    <p role="status" className="chat-gutter py-6 text-sm text-muted-foreground">
                      No messages yet.
                    </p>
                  ) : null
                }
                footer={
                  unstreamed.length ? (
                    <p role="status" className="chat-gutter py-2 text-xs text-muted-foreground">
                      {unstreamed.map((t) => names.get(t.botId) ?? "A bot").join(", ")}{" "}
                      {unstreamed.length === 1 ? "is" : "are"} working…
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
              {runningTurns.map((t) => (
                <ComputerActivity key={t.id} botId={t.botId} botName={names.get(t.botId)} />
              ))}
              {readOnly && (
                <p role="note" className="text-sm text-muted-foreground">
                  You are reading this room as a member of its team. Only {detail.owner.name} can
                  post here for now.
                </p>
              )}
              {!isClosed && (
                <DraftComposer
                  storageKey={draftKey(undefined, d.conversationId)}
                  handle={draft}
                  placeholder={`Message the room, e.g. @${detail.members[0]?.name.replace(/\s+/g, "") ?? "Bot"}`}
                  bots={bots.filter((b) => names.has(b.id))}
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
          aria-label="Room details"
          className="max-h-[45%] min-w-0 shrink-0 space-y-5 overflow-x-hidden overflow-y-auto border-t p-4 text-sm break-words lg:max-h-none lg:w-80 lg:border-t-0 lg:border-l"
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-heading text-base font-medium">Details</h3>
            <div className="flex items-center gap-1">
              {canEditRoom(d, !readOnly) && (
                <Link
                  to="/rooms/$roomId/settings"
                  params={{ roomId: id }}
                  className="inline-flex h-8 items-center rounded-md border border-field bg-card px-3 text-sm font-medium hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
                >
                  Edit room
                </Link>
              )}
              <ActionHint label="Close details">
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Close details"
                  onClick={() => setDetails(false)}
                >
                  <XIcon />
                </Button>
              </ActionHint>
            </div>
          </div>
          {d.tainted && (
            <Alert theme="warn">
              This room includes outside content
              {d.originInbound ? ` (from ${d.originInbound.chatName})` : ""}. Bots that can change
              code wait for you to approve the brief.
            </Alert>
          )}
          <BotsContext.Provider value={botsById}>
            <div className="space-y-1">
              <h4 className="label-mono">{GOAL_LABEL}</h4>
              {d.goal ? (
                <Response text={d.goal} />
              ) : (
                <p className="text-muted-foreground">(not set)</p>
              )}
            </div>
            {d.summary && (
              <div className="space-y-1">
                <h4 className="label-mono">Outcome</h4>
                <p className="whitespace-pre-wrap">{d.summary}</p>
              </div>
            )}
            {roomTeam && (
              <div className="space-y-1">
                <h4 className="label-mono">Team context</h4>
                <p className="line-clamp-6 whitespace-pre-wrap break-words">
                  {roomTeam.context || "(empty)"}
                </p>
                <Link
                  className="text-xs text-primary hover:underline"
                  to="/teams/$teamId/settings"
                  params={{ teamId: roomTeam.id }}
                  search={{ room: id }}
                >
                  Edit in team settings
                </Link>
              </div>
            )}
            {detail.routines.length > 0 && (
              <div className="space-y-1">
                <h4 className="label-mono">Routines</h4>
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
                      <span className="text-xs text-muted-foreground">{r.status}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className="space-y-1">
              <h4 className="label-mono">
                {CONTEXT_LABEL} <span className="font-normal normal-case">v{d.contextVersion}</span>
              </h4>
              {d.context ? (
                <Response text={d.context} />
              ) : (
                <p className="text-muted-foreground">(empty)</p>
              )}
            </div>
          </BotsContext.Provider>
          <div className="space-y-2">
            <h4 className="label-mono">Bots</h4>
            <ul className="space-y-2.5">
              {detail.members.map((m) => (
                <li key={m.botId} className="space-y-1">
                  <div className="flex items-center gap-2">
                    <BotAvatar bot={botOf(bots, m.botId)} size={20} />
                    <span className="min-w-0 truncate font-medium">{m.name}</span>
                    {m.botId === d.createdByBotId && (
                      <Tag theme="secondary" size="tiny">
                        Facilitator
                      </Tag>
                    )}
                    {m.code && (
                      <Tag theme="neutral" size="tiny">
                        Code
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
                        Ask me before it acts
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
              Open the chat that started it
            </Link>
          )}
        </aside>
      )}
    </div>
  );
}

function NewRoom({
  bots,
  onCancel,
  onCreated,
}: {
  bots: Bot[];
  onCancel: () => void;
  onCreated: (id: string) => void;
}) {
  const ready = bots.filter((b) => b.onboarded);
  const [task, setTask] = useState("");
  const [more, setMore] = useState("");
  const [busy, setBusy] = useState(false);
  const [teamId, setTeamId] = useState("");
  // Ticked bots stay apart from the goal text, so a room can start with members and no goal.
  const [ticked, setTicked] = useState<string[]>([]);
  const mentioned = mentionedBots(task, ready);
  const picked = ready.filter((b) => ticked.includes(b.id) || mentioned.some((m) => m.id === b.id));
  // A team can start a room only with a chief and one more bot.
  const allTeams = useTeams();
  const teams = useMemo(
    () =>
      allTeams.filter((t) => t.members.length >= 2 && t.members.some((m) => m.kind === "chief")),
    [allTeams],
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
        title="New room"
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
          <p className="text-sm text-muted-foreground">
            Bring bots together on one task. They see the goal and the shared context, hand work to
            each other with @mentions, and resolve it when done.
          </p>
        </div>
        <Input
          title="Title"
          name="title"
          required
          maxLength={120}
          placeholder="e.g. Login crash reported by a customer"
          autoFocus
        />
        <Select
          title="Team"
          required={false}
          value={teamId}
          onChange={(e) => setTeamId(e.target.value)}
          options={[
            { value: "", label: "No team: I pick the bots" },
            ...teams.map((t) => ({ value: t.id, label: t.name })),
          ]}
        />
        <MentionTextarea
          title="What should the bots do? (optional)"
          value={task}
          onChange={setTask}
          bots={ready}
          required={false}
          rows={4}
          maxLength={1000}
          placeholder="Type @ to bring a bot in, e.g. @Dev fix the login crash, then @DaVinci check the screen"
        />
        <MentionTextarea
          title={NEW_ROOM_MORE_LABEL}
          value={more}
          onChange={setMore}
          bots={ready}
          required={false}
          rows={4}
          maxLength={8000}
          placeholder="Background, links and references the bots should read. Markdown works."
        />
        {!teamId && (
          <fieldset className="flex flex-col gap-3">
            <legend className="mb-3 text-sm font-medium">Bots</legend>
            {ready.length === 0 ? (
              <p className="text-xs text-muted-foreground">No ready bots yet.</p>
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
                        setTicked((t) =>
                          e.target.checked ? [...t, b.id] : t.filter((id) => id !== b.id),
                        );
                        if (!e.target.checked) setTask((t) => withoutMention(t, b));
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
          </fieldset>
        )}
        <div className="flex gap-3 pt-2">
          <Button type="submit" disabled={busy || (!teamId && picked.length === 0)}>
            Start room
          </Button>
          <Button type="button" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </>
  );
}
