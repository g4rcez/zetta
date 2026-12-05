import { ActionHint } from "@/components/action-hint";
import { StatusHint } from "@/components/status-hint";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import {
  CaretRightIcon,
  CircleNotchIcon,
  DotsThreeIcon,
  HashIcon,
  HourglassIcon,
  LifebuoyIcon,
  LockKeyIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  TrashIcon,
  XCircleIcon,
} from "@phosphor-icons/react";
import { Reorder } from "motion/react";
import { useCallback, useId, useMemo, useState, type ReactNode } from "react";

import { cn } from "@zetta/ui/lib/utils";

import { PAGE_LIMIT_MAX } from "@zetta/core/page";

import { BotAvatar } from "@/components/bot-avatar";
import { LoadMore } from "@/components/load-more";
import {
  conversationRow,
  conversationRowCurrent,
  conversationRowIdle,
} from "@/components/sidebar-styles";
import { MENU_DANGER, Menu, MenuItem, MenuSeparator, Modal } from "@/components/ui";
import { t as translate, useTranslation } from "@/i18n";
import { saveLocal } from "@/lib/local-storage";
import { toast } from "@/lib/notify";
import { refreshAttention } from "../attention/summary";
import { moveInGroup, placeGroup } from "../chat/bot-order";
import { errorMessage } from "../chat/chat-client";
import { previewLine } from "../chat/preview";
import { useReloadRooms, useRoomList, useRoomsSummary } from "../chat/sidebar-data";
import { useDebounced } from "../search/use-debounced";
import { useBotsById } from "../chat/use-bots";
import { MoveMenuItems, SortableRow, type RowPlace } from "../chat/sortable-row";
import { usePreferences } from "../preferences/preferences";
import { relativeTime } from "../shared/relative-time";
import { TeamRoomRows, teamRoomCandidates } from "../teams/team-chats";
import { useTeamPages } from "../teams/use-teams";
import { discussionsApi, type DiscussionListItem } from "./discussions-api";
import {
  groupRooms,
  orderRooms,
  roomLabel,
  roomSignal,
  roomStatus,
  type RoomSignal,
} from "./rooms";
import { shownProgress } from "./room-progress";

const OPEN_KEY = "zetta.sidebar-sections";

/** Bot issues start closed; the user's choice is a per-browser preference. */
function readIssuesOpen() {
  try {
    return JSON.parse(localStorage.getItem(OPEN_KEY) ?? "{}")?.issues === true;
  } catch {
    return false;
  }
}

/** How many rooms, bot issues included, wait for the person: the dot on the Rooms tab and on the rail. The server counts all of them. */
export function useRoomsWaiting() {
  return useRoomsSummary()?.waiting ?? 0;
}

/** The mark on the right of a row. Each one has a text name for screen readers; colour never carries it alone. */
function Signal({ signal }: { signal: RoomSignal }) {
  const { t } = useTranslation(["discussions"]);
  if (signal === "needs-you")
    return (
      <StatusHint label={t("signal.needsYou")}>
        <span className="size-2 shrink-0 rounded-full bg-attention" />
      </StatusHint>
    );
  if (signal === "working")
    return (
      <StatusHint label={t("signal.botWorking")}>
        <CircleNotchIcon className="size-3.5 shrink-0 text-muted-foreground motion-safe:animate-spin" />
      </StatusHint>
    );
  if (signal === "queued")
    return (
      <StatusHint label={t("signal.waitingForTurn")}>
        <HourglassIcon className="size-3.5 shrink-0 text-muted-foreground" />
      </StatusHint>
    );
  if (signal === "paused")
    return (
      <StatusHint label={t("signal.paused")}>
        <PauseIcon className="size-3.5 shrink-0 text-muted-foreground" />
      </StatusHint>
    );
  return null;
}

/** The heading of "Bot issues": a button that opens and closes the list. */
function IssuesHead({
  id,
  count,
  open,
  onToggle,
}: {
  id: string;
  count: number;
  open: boolean;
  onToggle: () => void;
}) {
  const { t } = useTranslation(["discussions"]);
  return (
    <div className="px-1.5 pt-3 pb-1">
      <button
        type="button"
        id={id}
        aria-expanded={open}
        onClick={onToggle}
        className="label-mono flex w-full items-center gap-1 rounded-md px-1 py-0.5 text-left hover:text-sidebar-foreground focus-visible:outline-2 focus-visible:outline-ring"
      >
        <CaretRightIcon
          aria-hidden="true"
          className={cn(
            "size-3 shrink-0 transition-transform motion-reduce:transition-none",
            open && "rotate-90",
          )}
        />
        <span className="truncate">{t("sidebar.botIssues")}</span>
        <span className="tabular-nums">{count}</span>
      </button>
    </div>
  );
}

/** A room's picture: its first two bots, or `#` when none of them is known. */
function RoomFaces({ members }: { members: DiscussionListItem["members"] }) {
  const { byId } = useBotsById(members.map((m) => m.botId));
  const faces = members.flatMap((m) => byId.get(m.botId) ?? []).slice(0, 2);
  const [first, second] = faces;
  if (!first) return <RoomTile Icon={HashIcon} />;
  if (!second) return <BotAvatar bot={first} size={38} className="shrink-0" />;
  return (
    <span aria-hidden="true" className="relative size-9.5 shrink-0">
      <span className="absolute top-0 left-0 flex">
        <BotAvatar bot={first} size={26} />
      </span>
      <span className="absolute right-0 bottom-0 flex">
        <BotAvatar bot={second} size={26} />
      </span>
    </span>
  );
}

function RoomTile({ Icon }: { Icon: typeof HashIcon }) {
  return (
    <span
      aria-hidden="true"
      className="grid size-9.5 shrink-0 place-items-center rounded-xl bg-sidebar-accent"
    >
      <Icon className="size-4 text-muted-foreground" />
    </span>
  );
}

/** What the row menu does to a room. */
type RoomAction = "pause" | "resume" | "cancel" | "delete";

/** A room row: opens the room, and its menu pauses, cancels or deletes it. With `place` (a list that can be reordered) the menu also moves it. */
function RoomRow({
  d,
  current,
  picture,
  label,
  place,
  onAction,
}: {
  d: DiscussionListItem;
  current: boolean;
  picture: ReactNode;
  label: string;
  place?: RowPlace | undefined;
  onAction: (d: DiscussionListItem, action: RoomAction) => void;
}) {
  const { t } = useTranslation(["discussions"]);
  const signal = roomSignal(d);
  // A room the lead reported on shows a thin line at the foot of its row; the page has the full bar and the note.
  const progress = d.status === "open" || d.status === "paused" ? shownProgress(d) : null;
  const author = d.members.find((m) => m.botId === d.preview?.botId)?.name;
  const line =
    previewLine(d.preview, author) || roomStatus(d) || d.members.map((m) => m.name).join(", ");
  return (
    <div className="group/room relative">
      <Link
        to="/rooms"
        search={{ id: d.id }}
        data-chat-row
        // The browser's own drag of a link would take the pointer away from the row's.
        draggable={false}
        aria-current={current ? "page" : undefined}
        title={progress === null ? label : `${label} · ${progress}%`}
        className={cn(conversationRow, current ? conversationRowCurrent : conversationRowIdle)}
      >
        {picture}
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-sm leading-5",
                signal === "needs-you" ? "font-semibold" : "font-medium",
              )}
            >
              {label}
            </span>
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums group-focus-within/room:opacity-0 group-hover/room:opacity-0">
              {relativeTime(d.updatedAt)}
            </span>
          </span>
          <span className="flex items-center gap-1.5">
            <span className="min-w-0 flex-1 truncate text-[0.8125rem] leading-5 text-muted-foreground">
              {line}
            </span>
            <Signal signal={signal} />
          </span>
        </span>
      </Link>
      {progress !== null && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-3 bottom-0 h-0.5 overflow-hidden rounded-full bg-border/60"
        >
          <span
            className="block size-full origin-left bg-primary/70 transition-transform duration-250 ease-out motion-reduce:transition-none"
            style={{ transform: `scaleX(${progress / 100})` }}
          />
        </span>
      )}
      <Menu
        asChild
        hover={false}
        title=""
        floatingClassName="w-48"
        label={
          <ActionHint label={t("sidebar.actionsFor", { room: label })}>
            <button
              type="button"
              data-no-drag
              aria-label={t("sidebar.actionsFor", { room: label })}
              className="absolute top-1.5 right-1.5 flex size-6 items-center justify-center rounded text-muted-foreground opacity-0 hover:bg-sidebar hover:text-foreground focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-ring group-hover/room:opacity-100 data-open:opacity-100"
            >
              <DotsThreeIcon aria-hidden="true" className="size-4" />
            </button>
          </ActionHint>
        }
      >
        {place && <MoveMenuItems place={place} />}
        {d.status === "open" ? (
          <MenuItem title={t("actions.pauseRoom")} onClick={() => onAction(d, "pause")}>
            <PauseIcon />
            {t("actions.pauseRoom")}
          </MenuItem>
        ) : (
          <MenuItem title={t("actions.resumeRoom")} onClick={() => onAction(d, "resume")}>
            <PlayIcon />
            {t("actions.resumeRoom")}
          </MenuItem>
        )}
        <MenuSeparator />
        <MenuItem
          title={t("actions.cancelRoom")}
          className={MENU_DANGER}
          onClick={() => onAction(d, "cancel")}
        >
          <XCircleIcon />
          {t("actions.cancelRoom")}
        </MenuItem>
        <MenuItem
          title={t("actions.deleteRoom")}
          className={MENU_DANGER}
          onClick={() => onAction(d, "delete")}
        >
          <TrashIcon />
          {t("actions.deleteRoom")}
        </MenuItem>
      </Menu>
    </div>
  );
}

const CONFIRM_KEY = {
  cancel: {
    title: "discussions:actions.cancelTitle",
    description: "discussions:actions.cancelText",
    text: "discussions:actions.cancelRoom",
  },
  delete: {
    title: "discussions:actions.deleteTitle",
    description: "discussions:actions.deleteText",
    text: "discussions:actions.deleteRoom",
  },
} as const;

/** The sidebar menu's actions on a room. Cancel and delete ask first, as in the room's own menu; the open room is left when it goes. */
function useRoomActions(selected: string | undefined, reload: () => Promise<void>) {
  const navigate = useNavigate();
  return useCallback(
    async (d: DiscussionListItem, action: RoomAction) => {
      try {
        if (action === "cancel" || action === "delete") {
          const ok = await Modal.confirm<boolean>({
            title: translate(CONFIRM_KEY[action].title),
            description: translate(CONFIRM_KEY[action].description),
            confirm: { text: translate(CONFIRM_KEY[action].text), theme: "danger" },
          });
          if (!ok) return;
        }
        if (action === "delete") {
          await discussionsApi.remove(d.id);
          toast.success(translate("discussions:actions.deleted"));
        } else await discussionsApi.act(d.id, action);
        await reload();
        void refreshAttention();
        if (d.id === selected && (action === "cancel" || action === "delete"))
          void navigate({ to: "/rooms", search: {} });
      } catch (e) {
        toast.error(errorMessage(e));
      }
    },
    [navigate, reload, selected],
  );
}

const FOOT_LINK =
  "flex h-7 items-center rounded-md px-1 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring";

/**
 * The sidebar's Rooms tab: the person's rooms as conversations, and the Chief's help and permission rooms (made to solve a bot's issue)
 * kept apart under "Bot issues", closed by default.
 */
export function RoomsSection({ query }: { query: string }) {
  const { t } = useTranslation(["discussions"]);
  const reload = useReloadRooms();
  const summary = useRoomsSummary();
  const { preferences, set: setPreferences } = usePreferences();
  const [announcement, setAnnouncement] = useState("");
  const [issuesChoice, setIssuesChoice] = useState(readIssuesOpen);
  const issuesId = useId();
  const selected = useRouterState({
    select: (s) =>
      s.location.pathname === "/rooms" ? (s.location.search as { id?: string }).id : undefined,
  });
  const onList = useRouterState({
    select: (s) => s.location.pathname === "/rooms" && !(s.location.search as { id?: string }).id,
  });
  // A search opens everything, so a match is never hidden inside a closed section.
  const issuesOpen = query ? true : issuesChoice;
  // The server narrows by the same text, so a search reaches rooms past the first page.
  const q = useDebounced(query, 200) || undefined;
  const list = useRoomList({ state: "active", kind: "room", sort: "name", q });
  // A room the person placed by hand keeps its place, whatever page its name puts it on.
  const unloaded = list.hasMore
    ? preferences.roomOrder
        .filter((id) => !list.rooms?.some((d) => d.id === id))
        .slice(-PAGE_LIMIT_MAX)
    : [];
  const placed = useRoomList(
    { state: "active", kind: "room", sort: "name", q, ids: unloaded.join(",") },
    unloaded.length > 0,
  );
  const issueList = useRoomList(
    { state: "active", kind: "help", q },
    issuesOpen && !!summary?.issues,
  );
  const { rooms: live } = useMemo(() => {
    const extra = unloaded.length ? (placed.rooms ?? []) : [];
    return groupRooms([
      ...new Map([...(list.rooms ?? []), ...extra].map((d) => [d.id, d])).values(),
    ]);
    // `unloaded` is a new array on each render; what it asks for is in `placed.rooms`.
  }, [list.rooms, placed.rooms, unloaded.length]);
  const issues = useMemo(() => groupRooms(issueList.rooms ?? []).issues, [issueList.rooms]);
  const matches = (d: DiscussionListItem) => roomLabel(d).toLowerCase().includes(query);
  const ordered = useMemo(
    () => orderRooms(live, preferences.roomOrder),
    [live, preferences.roomOrder],
  );
  const shownRooms = ordered.filter(matches);
  const shownIssues = issues.filter(matches);
  const teamsWithRoom = useMemo(() => new Set(summary?.teamIds), [summary?.teamIds]);
  const teamList = useTeamPages({ q: query });
  const toggleIssues = () =>
    setIssuesChoice((open) => {
      saveLocal(OPEN_KEY, { issues: !open });
      return !open;
    });
  const onAction = useRoomActions(selected, reload);
  const ids = ordered.map((d) => d.id);
  const saveGroup = (next: string[]) =>
    setPreferences({ roomOrder: placeGroup(preferences.roomOrder, next) });
  const move = (id: string, delta: -1 | 1) => {
    const moved = moveInGroup(ids, id, delta);
    if (!moved) return;
    saveGroup(moved.group);
    const title = ordered.find((d) => d.id === id)?.title ?? t("sidebar.room");
    setAnnouncement(t("sidebar.moved", { title, position: moved.position, total: ids.length }));
  };
  // A search lists a part of the rooms, so dragging would place the wrong neighbours: it waits for the full list.
  const canReorder = !query && ids.length > 1;
  const noRooms =
    !!list.rooms &&
    !!summary &&
    !query &&
    live.length === 0 &&
    !list.hasMore &&
    !teamList.hasMore &&
    teamRoomCandidates(teamList.teams ?? [], (id) => teamsWithRoom.has(id), query).length === 0;
  return (
    <>
      <section aria-label={t("sidebar.rooms")}>
        {canReorder ? (
          <Reorder.Group
            axis="y"
            as="ul"
            aria-label={t("sidebar.rooms")}
            values={ids}
            onReorder={saveGroup}
            className="space-y-px"
          >
            {shownRooms.map((d, at) => (
              <SortableRow key={d.id} value={d.id} onMove={(delta) => move(d.id, delta)}>
                <RoomRow
                  d={d}
                  current={d.id === selected}
                  picture={<RoomFaces members={d.members} />}
                  label={d.title}
                  place={{ at, count: ids.length, onMove: (delta) => move(d.id, delta) }}
                  onAction={onAction}
                />
              </SortableRow>
            ))}
          </Reorder.Group>
        ) : (
          <ul aria-label={t("sidebar.rooms")} className="space-y-px">
            {shownRooms.map((d) => (
              <li key={d.id}>
                <RoomRow
                  d={d}
                  current={d.id === selected}
                  picture={<RoomFaces members={d.members} />}
                  label={d.title}
                  onAction={onAction}
                />
              </li>
            ))}
          </ul>
        )}
        {list.hasMore && (
          <LoadMore hasMore loading={list.loadingMore} onMore={list.more} className="p-1" />
        )}
        <ul aria-label={t("sidebar.teamRooms")} className="space-y-px">
          <TeamRoomRows hasRoom={(id) => teamsWithRoom.has(id)} query={query} />
        </ul>
        {noRooms && (
          <p className="px-2.5 py-2 text-xs text-muted-foreground">{t("sidebar.none")}</p>
        )}
        {!query && (
          <div className="flex items-center gap-1 px-2.5 pt-1">
            <Link
              to="/rooms"
              search={{}}
              data-chat-row
              data-extra
              aria-current={onList ? "page" : undefined}
              className={cn(FOOT_LINK, onList && "font-semibold text-primary!")}
            >
              {t("sidebar.all")}
            </Link>
            <ActionHint label={t("sidebar.newRoom")}>
              <Link
                to="/rooms"
                search={{ new: true }}
                aria-label={t("sidebar.newRoom")}
                className="ml-auto flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-sidebar-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              >
                <PlusIcon aria-hidden="true" className="size-4" />
              </Link>
            </ActionHint>
          </div>
        )}
        <p role="status" aria-live="polite" className="sr-only">
          {announcement}
        </p>
      </section>
      {!!summary?.issues && (!query || shownIssues.length > 0) && (
        <section aria-label={t("sidebar.botIssues")}>
          <IssuesHead
            id={issuesId}
            count={summary.issues}
            open={issuesOpen}
            onToggle={toggleIssues}
          />
          {issuesOpen && (
            <ul aria-labelledby={issuesId} className="space-y-px">
              {shownIssues.map((d) => (
                <li key={d.id}>
                  <RoomRow
                    d={d}
                    current={d.id === selected}
                    picture={<RoomTile Icon={d.kind === "help" ? LifebuoyIcon : LockKeyIcon} />}
                    label={roomLabel(d)}
                    onAction={onAction}
                  />
                </li>
              ))}
              {issueList.hasMore && (
                <LoadMore
                  as="li"
                  hasMore
                  loading={issueList.loadingMore}
                  onMore={issueList.more}
                  className="p-1"
                />
              )}
            </ul>
          )}
        </section>
      )}
    </>
  );
}
