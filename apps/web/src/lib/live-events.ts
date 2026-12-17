import type { Query } from "@tanstack/react-query";
import { topics } from "@zetta/core/live-topics";
import { useEffect } from "react";

import { botKeys } from "@/features/chat/use-bots";
import { reread } from "@/lib/page";
import { serverOrigin } from "@/lib/server-origin";
import { queryClient } from "./query-client";
import { setLive } from "./query-policy";

type Key = readonly unknown[];

/** The queries to refetch for one topic. Only queries that are on screen refetch; the others wait until they are used. */
export function keysFor(topic: string): { queryKey: Key; exact?: boolean }[] {
  const [kind, id] = topic.split(":") as [string, string | undefined];
  if (kind === "conversation" && id) return [{ queryKey: ["conversations", id], exact: false }]; // messages, loops and turn of that chat
  if (kind === "pins" && id) return [{ queryKey: ["conversations", id, "pins"], exact: true }];
  if (kind === "feedback" && id)
    return [{ queryKey: ["conversations", id, "feedback"], exact: true }];
  // The saved steps of a running turn changed: only the turn state refetches, so a client that follows the stream is not disturbed.
  if (kind === "turn" && id) return [{ queryKey: ["conversations", id, "turn"], exact: true }];
  // A plugin's server reported a new connection state (pairing finished, session lost): the plugin list, setup card and pairing dialog read it.
  if (kind === "plugin-status" && id)
    return [{ queryKey: ["plugins"] }, { queryKey: ["whatsapp-pairing"] }];
  // Every loaded list of chats, and what the server reads from all of them for each bot.
  if (topic === topics.conversations)
    return [
      { queryKey: ["conversations", "list"] },
      { queryKey: ["conversations", "bots"], exact: true },
    ];
  // Every loaded list of rooms (each filter and search has its own entry) and the counts over all of them.
  if (topic === topics.rooms)
    return [
      { queryKey: ["discussions", "list"] },
      { queryKey: ["discussions", "summary"], exact: true },
      { queryKey: ["discussions", "running"], exact: true },
    ];
  if (kind === "discussion" && id) {
    // Detail and steps, the room's transcript (its conversation is known once the room was opened) and what its bots proposed.
    const cached = queryClient.getQueryData<{ discussion: { conversationId: string } }>([
      "discussions",
      id,
    ]);
    return [
      { queryKey: ["discussions", id] },
      ...(cached
        ? [
            {
              queryKey: ["conversations", cached.discussion.conversationId, "messages"],
              exact: true,
            },
          ]
        : []),
      { queryKey: ["proposals"] },
    ];
  }
  if (topic === topics.botStatus) return [{ queryKey: ["bots", "status"], exact: true }];
  // The loaded lists, the bots read by id or name, the counts and the teams canvas's whole set. Not the statuses or a bot's own settings.
  if (topic === topics.bots) return Object.values(botKeys).map((queryKey) => ({ queryKey }));
  // Saved tests, ratings and the numbers of one bot (the History, Saved tests and Performance sections of its settings).
  if (kind === "bot-quality" && id) return [{ queryKey: ["bot-quality"] }];
  if (kind === "bot-learning" && id) return [{ queryKey: ["learning"] }];
  // The badge reads ["attention"] and the page ["catch-up"]: a decision card or an approval changes both.
  if (topic === topics.attention)
    return [
      { queryKey: ["attention"], exact: true },
      { queryKey: ["catch-up"] },
      { queryKey: ["attention-updates"] },
    ];
  // Paused or resumed here or on another device: the preferences carry the state.
  if (topic === topics.agents) return [{ queryKey: ["preferences"], exact: true }];
  if (topic === topics.routines) return [{ queryKey: ["routines"] }];
  if (topic === topics.workflows) return [{ queryKey: ["workflows"] }];
  // The board's columns and counts, a task and its steps all live under ["tasks"]; the bots' "working on" line comes with the bot-status topic.
  // A project page shows its tasks, so a task change refreshes the projects too.
  if (topic === topics.tasks) return [{ queryKey: ["tasks"] }, { queryKey: ["projects"] }];
  if (topic === topics.projects) return [{ queryKey: ["projects"] }];
  // A review, a version or a note changed: the list, an open review and the count of reviews waiting.
  if (topic === topics.reviews) return [{ queryKey: ["reviews"] }];
  // A portal, a link or an item changed, or a client acted in one.
  // A bot's spend or budget changed.
  if (topic === topics.budgets) return [{ queryKey: ["bot-budget"] }];
  // A file or folder of the drive changed, maybe by a bot or someone it is shared with.
  if (topic === topics.drive) return [{ queryKey: ["drive"] }];
  if (topic === topics.portals) return [{ queryKey: ["portals"] }, { queryKey: ["reviews"] }];
  if (topic === topics.org) return [{ queryKey: ["org"] }];
  if (topic === topics.canvases) return [{ queryKey: ["canvases"] }];
  // A device signed in, went online or was signed out; a computer was paired, shared, removed, or connected or dropped.
  if (topic === topics.sessions) return [{ queryKey: ["profile", "sessions"] }];
  if (topic === topics.devices) return [{ queryKey: ["computer", "devices"] }];
  // An engine started or finished installing, or was asked for.
  if (topic === topics.engines) return [{ queryKey: ["harnesses"] }];
  // A service the server runs started or finished installing: its panel and the plugin's status.
  if (topic === topics.services) return [{ queryKey: ["services"] }, { queryKey: ["plugins"] }];
  // The update status changed (a check ended, the program on the host came or went, an update started or ended): the Update page and the mark.
  if (topic === topics.updates) return [{ queryKey: ["installation", "version"], exact: true }];
  if (topic === topics.proposals)
    return [
      { queryKey: ["proposals"] },
      { queryKey: ["attention"], exact: true },
      { queryKey: ["catch-up"] },
    ];
  // An app was published, changed or rolled back, or one of its calls started, waited for approval or finished.
  if (topic === topics.apps) return [{ queryKey: ["apps"] }];
  // A run started or ended, or the playground changed: refetch the ones on screen (detail, runs, the run).
  if (kind === "playground" && id) return [{ queryKey: ["playground"] }];
  if (topic === topics.resync) return [{ queryKey: [] }]; // every query on screen
  return [];
}

/**
 * Which of a chat's queries a `conversation` topic refetches. Not the person's ratings, which have a topic of their own. The pins only
 * when the chat has some, because an edit or a streaming reply changes what a pin shows; a pin added or removed has its own topic.
 */
function changesWithChat(query: Query) {
  const [, , part] = query.queryKey;
  if (part === "feedback") return false;
  if (part === "pins") return (query.state.data as unknown[] | undefined)?.length !== 0;
  return true;
}

/** Refetches what these topics say has changed. */
export function refresh(heard: Iterable<string>) {
  for (const topic of heard)
    for (const { queryKey, exact } of keysFor(topic))
      void reread(queryClient, {
        queryKey,
        ...(exact ? { exact } : {}),
        ...(topic.startsWith("conversation:") ? { predicate: changesWithChat } : {}),
      });
}

const COALESCE_MS = 250;
const RETRY_MIN_MS = 2_000;
const RETRY_MAX_MS = 60_000;
/** A hidden tab keeps the stream this long, so switching tabs back and forth never reconnects. */
export const HIDDEN_GRACE_MS = 30_000;
const NAME = "zetta:live-events";

// `bun --hot` / Vite reload modules: the holder outlives them, so an old connection can still be closed.
const holder = globalThis as { zettaLiveEvents?: () => void };

/** What tabs say to each other: the leader forwards topics and its state, a new tab asks for the state. */
type TabMessage =
  | { kind: "topics"; topics: string[] }
  | { kind: "live"; live: boolean }
  | { kind: "hello" };

/**
 * One `EventSource` to `GET /api/events` per browser, not per tab. The tabs elect a leader through a Web Lock; the leader holds the
 * stream and hands each topic to the other tabs over a `BroadcastChannel`. Every tab refetches the matching queries once per 250 ms
 * burst. Topics only, never data. If the leader goes away, the next visible tab takes over and refetches everything once (it may have
 * missed events). A hidden tab gives the stream up only after `HIDDEN_GRACE_MS`. Without Web Locks (an insecure context), each tab
 * keeps its own stream. If the stream cannot connect, the polls keep their normal fast intervals (see `pollEvery`).
 */
export function connectLiveEvents() {
  const doc = document; // the same one at cleanup, whatever the globals are by then
  const shared = typeof BroadcastChannel !== "undefined" && !!globalThis.navigator?.locks;
  const channel = shared ? new BroadcastChannel(NAME) : undefined;
  let source: EventSource | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let flush: ReturnType<typeof setTimeout> | undefined;
  let hiddenTimer: ReturnType<typeof setTimeout> | undefined;
  let attempt = 0;
  let gap = false; // events may have been missed since the stream last worked
  let leader = !shared; // holds the stream: always true without sharing
  let release: (() => void) | undefined; // lets go of the Web Lock
  let waiting: AbortController | undefined; // a pending request for the Web Lock
  let streamLive = false;
  let heardLeader = false; // another tab held the stream before us: we may have missed events across the hand-over
  let disposed = false;
  let shuttingDown = false; // the page is being hidden for good (closed, reloaded, navigated away); `pageshow` can undo it
  let starter: ReturnType<typeof setTimeout> | undefined;
  const pending = new Set<string>();

  const post = (message: TabMessage) => {
    if (leader) channel?.postMessage(message);
  };
  const live = (value: boolean) => {
    streamLive = value;
    setLive(value);
    post({ kind: "live", live: value });
  };
  const queue = (topics: Iterable<string>) => {
    for (const topic of topics) pending.add(topic);
    flush ??= setTimeout(run, COALESCE_MS);
  };
  const run = () => {
    flush = undefined;
    refresh(pending);
    pending.clear();
  };
  const closeStream = () => {
    clearTimeout(retry);
    retry = undefined;
    source?.close();
    source = undefined;
    live(false);
  };
  const open = () => {
    if (source || disposed || shuttingDown || !leader) return;
    const next = new EventSource(new URL("/api/events", serverOrigin()), {
      withCredentials: true,
    });
    source = next;
    next.onopen = () => {
      attempt = 0;
      live(true);
      // A reconnect, or a new leader, may have missed what happened in between.
      if (gap) {
        gap = false;
        queue([topics.resync]);
        post({ kind: "topics", topics: [topics.resync] });
      }
    };
    next.onmessage = (e: MessageEvent<string>) => {
      try {
        const { topic } = JSON.parse(e.data) as { topic?: unknown };
        if (typeof topic !== "string") return;
        queue([topic]);
        post({ kind: "topics", topics: [topic] });
      } catch {
        /* not one of ours */
      }
    };
    // The server closed this stream because the person has too many open elsewhere: do not fight for it. Wait, or until the tab is shown again.
    next.addEventListener("evicted", () => {
      if (source !== next) return;
      closeStream();
      gap = true;
      retry = setTimeout(open, RETRY_MAX_MS);
    });
    next.onerror = () => {
      // The browser retries on its own after a network error. A refusal (signed out, route missing) closes it for good: retry later.
      live(false);
      gap = true;
      if (next.readyState !== EventSource.CLOSED) return;
      source = undefined;
      retry = setTimeout(open, Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** attempt++));
    };
  };

  /** Asks for the Web Lock. The tab that gets it owns the stream until it lets go. */
  const acquire = () => {
    if (!shared || leader || waiting || disposed || shuttingDown) return;
    const controller = (waiting = new AbortController());
    navigator.locks
      .request(
        NAME,
        { signal: controller.signal },
        () =>
          new Promise<void>((resolve) => {
            waiting = undefined;
            if (disposed || shuttingDown) return resolve(); // the tab went away while the request was in flight: do not take the stream
            leader = true;
            release = resolve;
            if (heardLeader) gap = true;
            heardLeader = false;
            setLive(false);
            open();
          }),
      )
      .catch(() => {}) // aborted while waiting
      .finally(() => {
        if (waiting === controller) waiting = undefined;
      });
  };
  const resign = () => {
    waiting?.abort();
    waiting = undefined;
    if (!leader || !shared) return;
    closeStream(); // tells the other tabs the stream is gone
    leader = false;
    release?.();
    release = undefined;
  };

  const onVisibility = () => {
    clearTimeout(hiddenTimer);
    hiddenTimer = undefined;
    if (doc.hidden) {
      hiddenTimer = setTimeout(() => (shared ? resign() : closeStream()), HIDDEN_GRACE_MS);
      return;
    }
    if (shared) acquire();
    open();
  };

  if (channel) {
    channel.onmessage = (e: MessageEvent<TabMessage>) => {
      const m = e.data;
      if (m?.kind === "topics" && Array.isArray(m.topics)) queue(m.topics);
      else if (m?.kind === "live" && !leader) {
        heardLeader = true;
        setLive(m.live);
      } else if (m?.kind === "hello" && leader) post({ kind: "live", live: streamLive });
    };
  }
  /** The page is going away: close the stream and let go of the lock now, so another tab takes over without waiting for the browser. */
  const onPageHide = () => {
    shuttingDown = true;
    clearTimeout(hiddenTimer);
    clearTimeout(starter);
    if (shared) resign();
    else closeStream();
  };
  /** A page restored from the back/forward cache comes back alive without running the app again: connect once more. */
  const onPageShow = (e: PageTransitionEvent) => {
    if (!e.persisted || disposed || !shuttingDown) return;
    shuttingDown = false;
    if (doc.hidden) return;
    if (shared) acquire();
    open();
  };
  const win = typeof window === "undefined" ? undefined : window;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    if (holder.zettaLiveEvents === dispose) holder.zettaLiveEvents = undefined;
    doc.removeEventListener("visibilitychange", onVisibility);
    win?.removeEventListener("pagehide", onPageHide);
    win?.removeEventListener("pageshow", onPageShow);
    clearTimeout(starter);
    clearTimeout(flush);
    clearTimeout(hiddenTimer);
    clearTimeout(retry);
    if (shared) resign();
    else closeStream();
    setLive(false);
    channel?.close();
  };

  // Only one connection lives at a time (a hot reload, a second mount): the older one lets go first.
  holder.zettaLiveEvents?.();
  holder.zettaLiveEvents = dispose;
  doc.addEventListener("visibilitychange", onVisibility);
  win?.addEventListener("pagehide", onPageHide);
  win?.addEventListener("pageshow", onPageShow as EventListener);
  // Start on the next tick. React in development mounts, unmounts and mounts again at once; the unmount cancels this, so the
  // throwaway first mount never opens a request (which the server would see as a stream that opens and aborts).
  starter = setTimeout(() => {
    starter = undefined;
    if (disposed || shuttingDown) return;
    channel?.postMessage({ kind: "hello" } satisfies TabMessage);
    if (doc.hidden) return;
    acquire();
    open();
  }, 0);
  return dispose;
}

/** Mount once in the signed-in layout. */
export function useLiveEvents() {
  useEffect(connectLiveEvents, []);
}
