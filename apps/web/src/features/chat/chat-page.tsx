import { ActionHint } from "@/components/action-hint";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { Link, useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { ComputerActivity } from "../computer/computer-activity";
import { DesktopButton } from "../computer/desktop-button";
import {
  BrainIcon,
  CaretRightIcon,
  CoffeeIcon,
  LockIcon,
  ShareNetworkIcon,
  SidebarSimpleIcon,
  UsersIcon,
} from "@phosphor-icons/react";
import { BotsContext } from "@/components/bot-identity";
import { LatestChatsContext } from "@/components/bot-tag";
import { motion, useReducedMotion } from "motion/react";
import { ChatDetails } from "./chat-details";
import { ArtifactPanel } from "./artifact-panel";
import { ThreadTabs } from "./thread-tabs";
import { Skeleton } from "@g4rcez/components";

import { Button, DRAWER_FLUSH } from "@/components/ui";
import { Modal } from "@g4rcez/components/modal";
import { cn } from "@zetta/ui/lib/utils";
import { BotAvatar } from "@/components/bot-avatar";
import { BotCurrentTask, BotStatusDot, BotStatusLabel } from "@/components/bot-status";
import { ResizeHandle, toWidth } from "@/components/resize-handle";
import {
  setChatKeepAwake,
  useChatKeepAwake,
  useWakeLock,
  wakeLockSupported,
} from "@/lib/keep-awake";
import { useMedia } from "@/lib/use-media";

import { refreshAttention } from "../attention/summary";
import {
  chatClient,
  errorMessage,
  stepOutputUrl,
  type Conversation,
  type Message,
  type Proposal,
} from "./chat-client";
import { asRow, shouldAutoOpen, transcriptRows, type Row } from "./chat-rows";
import { DraftComposer, type DraftHandle } from "./draft-composer";
import { FeedbackProvider } from "../bot-quality/feedback";
import { MessageList, pinAuthorOf, type RowActions } from "./message-list";
import { PinsBar } from "./pins-bar";
import { usePins } from "./use-pins";
import { usePollActions } from "./use-poll-actions";
import { CHAT_EDIT_MAX, useEditMessage } from "./use-edit-message";
import { useQuotedPage } from "./use-quoted-page";
import { lastEditable } from "./message-edit";
import { quoteChip, quoteFields } from "./quote-selection";
import { SetupActionsContext, type SetupActions } from "./setup-actions";
import { PhoneLiveCalls } from "../phone/live-calls";
import { ProposalsPanel } from "./proposals-panel";
import { LoopBanner, useGoalLoop } from "./loop-banner";
import { SlowTurnCard, useTurnState } from "./slow-turn-card";
import { useBotStatus } from "../bots/status";
import { chatToOpen, HeaderNeed } from "./bot-need";
import { runChatCommand } from "./commands";
import { runSlowTurnCommand, slowTurnCommand } from "./slow-turn";
import { PublishDialog } from "./publish-dialog";
import { pollEvery } from "@/lib/query-policy";
import { chatQueries } from "./chat-queries";
import { useSidebarData } from "./sidebar-data";
import { ThreadPanel } from "./thread-panel";
import { draftKey } from "./use-draft";
import { useZettaChat } from "./use-zetta-chat";
import { useAuthorOf } from "./use-author-of";
import { useFollowQueued } from "./use-follow-queued";
import { useReactions } from "./use-reactions";
import { useVoiceCall } from "../voice/use-voice-call";
import { VoicePanel, type VoiceControl } from "../voice/voice-panel";
import { Alert } from "@g4rcez/components/alert";
import { saveLocal } from "@/lib/local-storage";
import { discussionsQueries } from "../discussions/discussions-api";

const SUGGESTIONS = [
  "What can you help me with?",
  "Summarize what you remember about me.",
  "Plan my week.",
];

const NEW_CHAT = "new";
const LAST_CHAT_KEY = "zetta:last-chat";
const readLastChat = () => {
  try {
    return localStorage.getItem(LAST_CHAT_KEY) ?? undefined;
  } catch {
    return undefined;
  }
};
// The artifact panel width is a per-browser layout choice. 448 is the old 28rem minimum.
const ARTIFACT_WIDTH_KEY = "zetta.artifact-width";
const ARTIFACT_LIMITS = { min: 448, max: 1024, fallback: 640 } as const;
const readArtifactWidth = () => {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(ARTIFACT_WIDTH_KEY) ?? "null");
    return typeof raw === "number" && Number.isFinite(raw)
      ? toWidth(raw, ARTIFACT_LIMITS.min, ARTIFACT_LIMITS.max)
      : ARTIFACT_LIMITS.fallback;
  } catch {
    return ARTIFACT_LIMITS.fallback;
  }
};
type ChatSearchState = {
  thread?: string | undefined;
  bot?: string | undefined;
  artifact?: string | undefined;
};

const NO_MESSAGES: Message[] = [];
const NO_PROPOSALS: Proposal[] = [];

export function ChatPage() {
  // The URL owns which chat is open: /chat/<conversationId>, /chat/new?bot=<botId> (empty draft) or a bare /chat (resolved below). Nothing else decides it.
  const search = useSearch({ from: "/_auth/chat/{-$chatId}" });
  const params = useParams({ from: "/_auth/chat/{-$chatId}" });
  const navigate = useNavigate();
  const { bots, refreshBots, chats, setChats, chatsLoaded, loadChats } = useSidebarData();
  const qc = useQueryClient();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<ReactNode>();
  const [publishing, setPublishing] = useState(false);
  const [details, setDetails] = useState(false); // the context panel's bot and files view
  const [artifactWidth, setArtifactWidth] = useState(readArtifactWidth);
  const reduceMotion = useReducedMotion();
  const [sent, setSent] = useState(0); // bumps on every send so the list jumps to the newest message
  const desktop = useMedia("(min-width: 1024px)");
  const fail = (e: unknown) => setError(errorMessage(e));
  const threadId = search.thread;
  const urlChat = params.chatId;
  const chatId = urlChat && urlChat !== NEW_CHAT ? urlChat : undefined;
  const keepAwake = useChatKeepAwake(chatId);
  useWakeLock(keepAwake === "on");
  const awakeLabel =
    keepAwake === "on" ? "Screen kept awake in this chat" : "Keep the screen awake in this chat";
  // A routine's chat is not in the sidebar list (`chats`): it is opened from Routines, so it is looked up by id.
  const listedRow = chatId ? chats.find((c) => c.id === chatId) : undefined;
  const lookup = useQuery({
    ...chatQueries.conversation(chatId ?? ""),
    enabled: !!chatId && chatsLoaded && !listedRow,
    retry: false,
  });
  const lookedUp = lookup.isSuccess || lookup.isError;
  const openChatRow = listedRow ?? lookup.data;
  // A room's conversation is where bots talk: the server refuses posts into it, so the page shows it read-only.
  const roomChat = openChatRow?.kind === "discussion";
  const rooms = useQuery({ ...discussionsQueries.list(), enabled: !!chatId && roomChat });
  const roomId = chatId ? rooms.data?.find((r) => r.conversationId === chatId)?.id : undefined;
  const defaultBot =
    bots.find((b) => b.id === search.bot) ?? bots.find((b) => b.kind === "chief") ?? bots[0];
  // A conversation decides its bot; a draft (or a bare /chat) takes the bot from ?bot=, falling back to the chief.
  const botId = chatId ? openChatRow?.botId : defaultBot?.id;
  const draft = useRef<DraftHandle | null>(null);

  const toChat = (id: string, replace = false) =>
    void navigate({ to: "/chat/{-$chatId}", params: { chatId: id }, search: {}, replace });
  const toDraft = (bot: string, replace = false) =>
    void navigate({
      to: "/chat/{-$chatId}",
      params: { chatId: NEW_CHAT },
      search: { bot },
      replace,
    });
  // Picking a bot opens its latest conversation, or an empty draft when it has none.
  const toBot = (bot: string, replace = false) => {
    const latest = chatToOpen(chats, bot);
    if (latest) toChat(latest.id, replace);
    else toDraft(bot, replace);
  };
  // The side pane holds one thing at a time: opening a thread closes the artifact and the other way round.
  const setThread = (id?: string) =>
    void navigate({
      to: ".",
      search: (s: ChatSearchState) => ({
        ...s,
        thread: id,
        ...(id ? { artifact: undefined } : {}),
      }),
      replace: true,
    });
  const setArtifact = (id?: string) =>
    void navigate({
      to: ".",
      search: (s: ChatSearchState) => ({
        ...s,
        artifact: id,
        ...(id ? { thread: undefined } : {}),
      }),
      replace: true,
    });

  // A chat shows only the approvals raised in it: another bot's request, or the same bot's request in another chat or room, is
  // approved where it was asked. A chat not started yet holds the cards its bot raised before it had a conversation.
  // Proposals also come from loops, routines and other chats, which send no stream part: the live channel tells the page, and a slow poll backs it up.
  const proposalsPlace = useMemo(
    () => (chatId ? { chatId, ...(roomId ? { roomId } : {}) } : { newChat: true }),
    [chatId, roomId],
  );
  // In a room any member bot may have asked, so the room's own cards are not narrowed to the bot that owns the chat.
  const proposalsBot = roomId ? undefined : botId;
  const proposalsQuery = useQuery({
    ...chatQueries.proposals(proposalsBot, proposalsPlace),
    enabled: !!botId,
    // A stream part (`data-proposal`), every settled turn and the live channel (`proposals`, published by every insert) refresh this; the poll is a safety net.
    refetchInterval: pollEvery(15_000, 15_000, false),
  });
  const proposals = botId ? (proposalsQuery.data ?? NO_PROPOSALS) : NO_PROPOSALS;
  const loadProposals = useCallback(() => qc.invalidateQueries({ queryKey: ["proposals"] }), [qc]);
  // Remember the open conversation so the rail's Chat item returns to it.
  useEffect(() => {
    if (!openChatRow) return;
    try {
      localStorage.setItem(LAST_CHAT_KEY, openChatRow.id);
    } catch {
      // storage unavailable: the last chat just won't persist
    }
  }, [openChatRow?.id]);
  // A bare /chat has no state of its own: it becomes the last used conversation, else the default bot's latest. A chat that no longer exists falls back to the default bot.
  useEffect(() => {
    if (!chatsLoaded || !bots.length) return;
    if (!urlChat || (chatId && !openChatRow && lookedUp)) {
      const last = !urlChat ? readLastChat() : undefined;
      if (last && chats.some((c) => c.id === last)) toChat(last, true);
      else if (defaultBot) toBot(defaultBot.id, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatsLoaded, bots, urlChat, chatId, openChatRow, lookedUp, defaultBot?.id]);
  const messagesQuery = useQuery({ ...chatQueries.messages(chatId ?? ""), enabled: !!chatId });
  // A quote that points above the loaded page adds the messages around it, so the page of the list is longer than the query's.
  const quotedPage = useQuotedPage({
    conversationId: chatId,
    loaded: (chatId && messagesQuery.data) || NO_MESSAGES,
    onError: fail,
  });
  const saved = quotedPage.messages;
  const loadingMessages = !!chatId && messagesQuery.isLoading;
  const messagesError = messagesQuery.error;
  useEffect(() => {
    if (messagesError) setError(errorMessage(messagesError));
  }, [messagesError]);
  const reload = useCallback(
    (id: string) => qc.invalidateQueries({ queryKey: chatQueries.messages(id).queryKey }),
    [qc],
  );

  const edit = useEditMessage({
    conversationId: chatId,
    submit: (messageId, text) => chatClient.editMessage(chatId!, messageId, text),
    onSaved: quotedPage.replace,
  });

  const settle = useCallback(
    async (id: string) => {
      await reload(id);
      void loadChats().catch(() => {});
      void loadProposals();
      void refreshAttention();
      void qc.invalidateQueries({ queryKey: chatQueries.loops(id).queryKey });
      // Only the chief creates bots: show them in the list and make their cards open.
      if (bots.find((b) => b.id === botId)?.kind === "chief") void refreshBots();
    },
    [qc, reload, loadChats, loadProposals, refreshBots, bots, botId],
  );
  // Artifacts this page already tried to open: a stream replayed on resume must not reopen the pane.
  const autoOpened = useRef(new Set<string>());
  const main = useZettaChat({
    conversationId: chatId,
    onSettled: settle,
    onProposal: () => void loadProposals(),
    // The history poll pauses while the chat is busy, so the notes the bot just took are reloaded here.
    onSteer: () => void (chatId && reload(chatId)),
    onArtifact: ({ id, at }) => {
      const open = shouldAutoOpen({
        desktop,
        paneOpen: !!(search.thread || search.artifact || details),
        seen: autoOpened.current,
        id,
        at,
      });
      autoOpened.current.add(id);
      if (open) setArtifact(id);
    },
  });
  // A running goal loop starts each step on the server: follow it live, and reload when it moves on.
  // A message the running reply did not read is answered by a turn the server starts when that reply ends: follow that answer live
  // and refresh until none waits.
  const waiting = saved.some((m) => m.queue === "pending" || m.queue === "running");
  useFollowQueued(chatId, waiting, main, reload, messagesQuery.dataUpdatedAt);
  const goal = useGoalLoop(
    chatId,
    () => main.reattach(),
    () => {
      if (chatId) void reload(chatId);
      void loadProposals();
    },
  );

  const botStatus = useBotStatus(botId)?.status;
  const turn = useTurnState(
    chatId,
    main.busy || botStatus === "working" || botStatus === "planning",
  );
  // A turn that saves its steps while this page does not follow its stream (opened mid-turn, another tab): read the saved row again.
  const turnSeen = useRef(turn.updatedAt);
  useEffect(() => {
    if (turnSeen.current === turn.updatedAt) return;
    turnSeen.current = turn.updatedAt;
    if (chatId && !main.busy && turn.state?.running) void reload(chatId);
  }, [turn.updatedAt, turn.state?.running, main.busy, chatId, reload]);
  const current = bots.find((b) => b.id === botId);
  // A spoken call is held in a plain chat only; the server saves what is said as messages, so the page just refreshes the chat.
  const voice = useVoiceCall({
    conversationId: chatId,
    kind: openChatRow?.kind,
    botId,
    onActivity: () => void (chatId && reload(chatId)),
  });
  const voicePlace = voice.availability === "on";
  const voiceIdle = voice.view.phase === "idle" || voice.view.phase === "ended";
  const voiceControl: VoiceControl | undefined =
    voice.call && voicePlace
      ? {
          call: voiceIdle ? "idle" : "active",
          botName: current?.name,
          onToggle: () => (voiceIdle ? void voice.call?.start() : voice.call?.end()),
        }
      : undefined;
  const authorOf = useAuthorOf(bots, botId);

  const rows = useMemo(() => transcriptRows(saved, main.rows), [saved, main.rows]);
  const thread = threadId
    ? (rows.find((r) => r.id === threadId) ?? saved.map(asRow).find((r) => r.id === threadId))
    : undefined;
  const replies = useMemo(
    () => (threadId ? saved.filter((m) => m.parentMessageId === threadId).map(asRow) : []),
    [saved, threadId],
  );

  // The message the next send replies to in the channel. It belongs to one chat, so it goes when the chat changes.
  const [quoting, setQuoting] = useState<Row>();
  useEffect(() => setQuoting(undefined), [chatId]);

  async function send({
    text,
    attachmentIds,
    fileRefs,
    memoryIds,
    skills,
    poll,
    command: typed,
  }: {
    command?: string | undefined;
    text: string;
    attachmentIds: string[];
    fileRefs: string[];
    memoryIds?: string[] | undefined;
    skills?: { botId: string; name: string }[] | undefined;
    poll?: { options: string[]; mode: "single" | "multiple" } | undefined;
  }) {
    if (!botId) return false;
    setError(undefined);
    // `/stop`, `/wrap-up` and `/wait` act on the running turn of this chat instead of being sent as a message.
    const command = slowTurnCommand(text);
    if (command && chatId) {
      draft.current?.clear();
      try {
        await runSlowTurnCommand(chatId, command);
        await turn.refresh();
        await reload(chatId);
      } catch (e) {
        fail(e);
      }
      return true;
    }
    // The box empties at once, so what is typed while a command runs is not lost; a refused command comes back.
    if (typed) draft.current?.clear();
    try {
      let id = chatId;
      if (!id) {
        draft.current?.adopt();
        const created = await chatClient.startConversation(botId);
        id = created.id;
        setChats((c) => [created, ...c]);
        toChat(id, true);
      }
      // A `/command` runs on the server with no model.
      if (typed) {
        await runChatCommand(id, text);
        setSent((n) => n + 1);
        await reload(id);
        return true;
      }
      draft.current?.clear();
      setSent((n) => n + 1);
      const quoted = quoteFields(quoting);
      setQuoting(undefined);
      void main
        .send(text, {
          conversationId: id,
          ...quoted,
          ...(poll ? { poll } : {}),
          attachmentIds,
          fileRefs,
          memoryIds,
          skills: skills?.map((k) => k.name),
        })
        .catch(fail);
      return true;
    } catch (e) {
      if (typed) draft.current?.restore(text);
      fail(e);
      return false;
    }
  }
  // A setup card in a reply says "set up" in this chat once the person finishes it. It always calls the latest send.
  const sendRef = useRef(send);
  sendRef.current = send;
  // Bots by id: `Response` draws the bot names of a message as tags.
  const botsById = useMemo(() => new Map(bots.map((b) => [b.id, b])), [bots]);
  // `chats` is newest first, so the first chat of a bot is its latest.
  const latestChats = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of chats) if (c.botId && !map.has(c.botId)) map.set(c.botId, c.id);
    return map;
  }, [chats]);
  const setupActions = useMemo<SetupActions>(
    () => ({ say: (text) => void sendRef.current({ text, attachmentIds: [], fileRefs: [] }) }),
    [],
  );
  const toggleReact = useReactions(chatId, fail);
  const { pins, pinnedIds, setPinned } = usePins(chatId, fail);
  const polls = usePollActions(chatId, fail);
  // Stable identity: memoized rows must not re-render because the page did. Handlers read the latest closure through a ref.
  const latestActions = useRef<RowActions>(null as never);
  latestActions.current = {
    onReact: (row, emoji) => void toggleReact(row, emoji),
    onReply: (row) => setThread(row.id),
    onQuote: (row) => setQuoting(row),
    onShowMessage: (id) => quotedPage.show(id),
    onEdit: (row) => edit.start(row),
    onSaveEdit: (row, text) => edit.save(row, text),
    onCancelEdit: () => edit.cancel(),
    loadRevisions: (row) => edit.revisions(row),
    editMax: CHAT_EDIT_MAX,
    onPin: (row, pin) => setPinned(row.id, pin),
    onVote: (row, options) => polls.vote(row, options),
    onClosePoll: (row) => polls.close(row),
    onOpenArtifact: (id) => setArtifact(id),
    stepOutputUrl: (stepId) => (chatId ? stepOutputUrl(chatId, stepId) : undefined),
    onSaveToMemory: (row) =>
      void chatClient.saveToMemory(`From chat: ${row.content.slice(0, 40)}`, row.content).then(
        (r) =>
          setNotice(
            <>
              Saved to your{" "}
              <Link to="/memory/$slug" params={{ slug: r.slug }} className="underline">
                memory
              </Link>
              .
            </>,
          ),
        fail,
      ),
    onQueue: (row, action) => {
      if (!chatId) return;
      void (
        action === "remove"
          ? chatClient.removeQueued(chatId, row.id)
          : chatClient.retryQueued(chatId, row.id)
      ).then(() => reload(chatId), fail);
    },
  };
  const actions = useMemo<RowActions>(
    () => ({
      onReact: (row, emoji) => latestActions.current.onReact(row, emoji),
      onReply: (row) => latestActions.current.onReply(row),
      onQuote: (row) => latestActions.current.onQuote?.(row),
      onShowMessage: (id) => latestActions.current.onShowMessage?.(id),
      // A room's transcript opened here is read-only: it is edited from Rooms.
      ...(roomChat
        ? {}
        : {
            onEdit: (row: Row) => latestActions.current.onEdit?.(row),
            onSaveEdit: (row: Row, text: string) =>
              latestActions.current.onSaveEdit?.(row, text) ?? Promise.resolve(),
            onCancelEdit: () => latestActions.current.onCancelEdit?.(),
            loadRevisions: (row: Row) =>
              latestActions.current.loadRevisions?.(row) ?? Promise.resolve([]),
            editMax: CHAT_EDIT_MAX,
          }),
      onPin: (row, pin) => latestActions.current.onPin?.(row, pin),
      onVote: (row, options) => latestActions.current.onVote?.(row, options),
      onClosePoll: (row) => latestActions.current.onClosePoll?.(row),
      onSaveToMemory: (row) => latestActions.current.onSaveToMemory(row),
      onQueue: (row, action) => latestActions.current.onQueue?.(row, action),
      onOpenArtifact: (id) => latestActions.current.onOpenArtifact?.(id),
      stepOutputUrl: (stepId) => latestActions.current.stepOutputUrl?.(stepId),
    }),
    [roomChat],
  );
  function openChat(id: string) {
    toChat(id);
  }
  // Threads: a delete waits a few seconds so Undo can bring the thread back untouched.
  const [undoDelete, setUndoDelete] = useState<Conversation>();
  const deleteTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const commitDelete = (c: Conversation) =>
    void chatClient.deleteConversation(c.id).catch((e) => {
      setChats((all) => (all.some((x) => x.id === c.id) ? all : [c, ...all]));
      fail(e);
    });
  function deleteThread(id: string) {
    const gone = chats.find((c) => c.id === id);
    if (!gone) return;
    if (undoDelete) {
      clearTimeout(deleteTimer.current);
      commitDelete(undoDelete);
    }
    const rest = chats.filter((c) => c.id !== id);
    setChats(rest);
    setUndoDelete(gone);
    deleteTimer.current = setTimeout(() => {
      commitDelete(gone);
      setUndoDelete(undefined);
    }, 6000);
    if (id === chatId) {
      const next = rest.find((c) => c.botId === gone.botId);
      if (next) toChat(next.id, true);
      else toDraft(gone.botId, true);
    }
  }
  function undoDeleteThread() {
    if (!undoDelete) return;
    clearTimeout(deleteTimer.current);
    const back = undoDelete;
    setChats((all) => [back, ...all]);
    setUndoDelete(undefined);
    toChat(back.id);
  }
  function updateThread(
    id: string,
    patch: { title?: string; archived?: boolean; favorite?: boolean },
  ) {
    const before = chats;
    const row = chats.find((c) => c.id === id);
    setChats((all) =>
      patch.archived
        ? all.filter((c) => c.id !== id)
        : all.map((c) => (c.id === id ? { ...c, ...patch } : c)),
    );
    if (patch.archived && id === chatId && row) {
      const next = chats.find((c) => c.botId === row.botId && c.id !== id);
      if (next) toChat(next.id, true);
      else toDraft(row.botId, true);
    }
    chatClient.updateConversation(id, patch).then(
      (saved) => {
        if (!saved.archived)
          setChats((all) =>
            all.some((c) => c.id === id)
              ? all.map((c) => (c.id === id ? { ...c, ...saved } : c))
              : [saved, ...all],
          );
      },
      (e) => {
        setChats(before);
        fail(e);
      },
    );
  }
  // `#` is for rooms; a bot is a direct message, so a team bot gets a people mark instead.
  const ChannelIcon = current?.visibility === "private" ? LockIcon : UsersIcon;

  const threadPane =
    thread && chatId ? (
      <ThreadPanel
        key={thread.id}
        conversationId={chatId}
        parent={thread}
        replies={replies}
        streamed={main.rows.filter((r) => r.parentMessageId === thread.id)}
        bots={bots}
        bot={current}
        authorOf={authorOf}
        actions={actions}
        editingId={edit.editingId}
        onClose={() => setThread(undefined)}
        onSettled={settle}
        onProposal={() => void loadProposals()}
        onError={fail}
      />
    ) : null;
  const artifactPane = search.artifact ? (
    <ArtifactPanel
      key={search.artifact}
      id={search.artifact}
      onClose={() => setArtifact(undefined)}
    />
  ) : null;
  // DESIGN.md "Shell": one context panel on demand: an open artifact or thread takes it, otherwise the details view.
  const sidePane =
    artifactPane ??
    threadPane ??
    (details ? (
      <ChatDetails
        bot={current}
        files={rows.flatMap((r) => r.attachments ?? [])}
        onClose={() => setDetails(false)}
      />
    ) : null);

  return (
    <BotsContext.Provider value={botsById}>
      <LatestChatsContext.Provider value={latestChats}>
        <div
          className={cn(
            "grid h-full grid-cols-1 grid-rows-[minmax(0,1fr)]",
            sidePane &&
              desktop &&
              (artifactPane
                ? // A file needs room: the width the person dragged it to, capped so the chat stays usable.
                  "lg:grid-cols-[minmax(0,1fr)_var(--artifact-width)]"
                : "lg:grid-cols-[minmax(0,1fr)_22.5rem]"),
          )}
          style={
            artifactPane
              ? ({ "--artifact-width": `min(${artifactWidth}px, 65%)` } as CSSProperties)
              : undefined
          }
        >
          <section
            className="flex min-h-0 min-w-0 flex-col bg-background"
            aria-label={current ? `Channel ${current.name}` : "Chat"}
          >
            <header className="chat-gutter-header flex h-12 shrink-0 items-center gap-1 border-b">
              {(() => {
                const content = (
                  <>
                    {current ? (
                      <BotAvatar
                        bot={current}
                        size={24}
                        square
                        badge={<BotStatusDot botId={current.id} className="border-background" />}
                      />
                    ) : (
                      <ChannelIcon
                        aria-hidden="true"
                        className="size-4 shrink-0 text-muted-foreground"
                      />
                    )}
                    <h2 className="truncate text-sm font-medium text-muted-foreground">
                      {current?.name ?? "Chat"}
                    </h2>
                    {current && (
                      <ChannelIcon
                        aria-label={current.visibility === "private" ? "Private" : "Team"}
                        className="size-3.5 shrink-0 text-muted-foreground"
                      />
                    )}
                    {/* "Pending" and "Error" are said by the mark beside this link, so the person reads them once. */}
                    {current && botStatus !== "pending" && botStatus !== "error" && (
                      <BotStatusLabel botId={current.id} />
                    )}
                    {/* The link's name keeps its visible text first (WCAG 2.5.3), then says where it goes. */}
                    {current && <span className="sr-only">, settings</span>}
                  </>
                );
                const className =
                  "flex min-w-0 max-w-[45%] shrink-0 items-center gap-2 rounded-md px-1.5 py-1 text-left hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring";
                return current ? (
                  <Link
                    to="/bots/$botId/settings"
                    params={{ botId: current.id }}
                    // Plain words only: harness and model stay in the bot's settings (DESIGN.md "Don't").
                    title={[
                      current.kind === "chief" ? "Your chief" : "Specialist",
                      current.description,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                    className={className}
                  >
                    {content}
                  </Link>
                ) : (
                  <div className={className}>{content}</div>
                );
              })()}
              {current && <HeaderNeed botId={current.id} chatId={chatId} chats={chats} />}
              {/* Beside the settings link, not inside it: it is a link of its own, to the task. */}
              {current && (
                <BotCurrentTask botId={current.id} className="max-w-52 shrink-0 max-md:hidden" />
              )}
              {botId && (
                <>
                  <CaretRightIcon
                    aria-hidden="true"
                    className="size-3 shrink-0 text-muted-foreground"
                  />
                  <ThreadTabs
                    threads={chats.filter(
                      (c) => c.botId === botId && (c.kind ?? "chat") === "chat",
                    )}
                    botId={botId}
                    chatId={chatId}
                    onOpen={openChat}
                    onNew={() => toDraft(botId)}
                    onUpdate={updateThread}
                    onDelete={deleteThread}
                  />
                </>
              )}
              <div className="ml-auto flex shrink-0 items-center gap-1">
                {current?.computerMode === "desktop" && (
                  <DesktopButton botName={current.name} onError={fail} />
                )}
                {current && (
                  <ActionHint label="Memories this bot created" side="bottom">
                    <Link
                      to="/memory"
                      search={{ createdBy: current.id }}

                      aria-label="Memories this bot created"
                      className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                    >
                      <BrainIcon aria-hidden="true" className="size-4" />
                    </Link>
                  </ActionHint>
                )}
                {chatId && wakeLockSupported() && (
                  <ActionHint label={awakeLabel} side="bottom">
                    <Button
                      size="icon-sm"
                      variant="ghost"

                      aria-label={awakeLabel}
                      aria-pressed={keepAwake === "on"}
                      onClick={() => setChatKeepAwake(chatId, keepAwake === "on" ? "off" : "on")}
                    >
                      <CoffeeIcon weight={keepAwake === "on" ? "fill" : "regular"} />
                    </Button>
                  </ActionHint>
                )}
                {chatId && saved.length > 0 && (
                  <ActionHint label="Publish snapshot to team" side="bottom">
                    <Button
                      size="icon-sm"
                      variant="ghost"

                      onClick={() => setPublishing(true)}
                      aria-label="Publish snapshot to team"
                    >
                      <ShareNetworkIcon />
                    </Button>
                  </ActionHint>
                )}
                <ActionHint label="Details" side="bottom">
                  <Button
                    size="icon-sm"
                    variant="ghost"

                    aria-label="Details"
                    aria-pressed={details && !thread && !search.artifact}
                    onClick={() => {
                      const other = thread || search.artifact;
                      if (search.artifact) setArtifact(undefined);
                      else if (thread) setThread(undefined);
                      setDetails((d) => !(d && !other));
                    }}
                  >
                    <SidebarSimpleIcon className="-scale-x-100" />
                  </Button>
                </ActionHint>
              </div>
            </header>
            {undoDelete && (
              <div
                role="status"
                className="flex items-center gap-2 border-b bg-muted px-3 py-1.5 text-xs"
              >
                <span className="truncate">Deleted “{undoDelete.title}”</span>
                <Button size="sm" variant="ghost" className="ml-auto" onClick={undoDeleteThread}>
                  Undo
                </Button>
              </div>
            )}
            <PinsBar
              pins={pins}
              authorOfPin={(pin) => pinAuthorOf(pin, authorOf)}
              onUnpin={(id) => setPinned(id, false)}
            />
            <SetupActionsContext.Provider value={setupActions}>
              <FeedbackProvider conversationId={chatId}>
                <MessageList
                  key={chatId ?? `new:${botId}`}
                  followToken={sent}
                  rows={rows}
                  bots={bots}
                  authorOf={authorOf}
                  fallbackBotId={botId}
                  busy={main.busy || loadingMessages}
                  label="Conversation"
                  actions={actions}
                  pinnedIds={pinnedIds}
                  editingId={edit.editingId}
                  intro={
                    <>
                      {loadingMessages && saved.length === 0 && (
                        <div
                          className="chat-gutter space-y-5 py-4"
                          role="status"
                          aria-label="Loading messages"
                        >
                          {["66%", "45%", "75%"].map((w, i) => (
                            <div key={i} className="flex gap-2">
                              <Skeleton className="size-9 rounded-lg" />
                              <div className="flex-1 space-y-2">
                                <Skeleton className="h-3 w-24 rounded" />
                                <Skeleton
                                  className="h-4 rounded"
                                  style={{ display: "block", inlineSize: w }}
                                />
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                      {!loadingMessages && rows.length === 0 && current && (
                        <div className="chat-gutter mt-auto space-y-3 pt-10 pb-4">
                          <BotAvatar bot={current} size={64} square />
                          <h3 className="font-heading text-3xl font-medium tracking-tight text-balance">
                            <ChannelIcon
                              aria-hidden="true"
                              className="mr-1 inline size-5 align-baseline text-muted-foreground"
                            />
                            {current.name}
                          </h3>
                          <p className="max-w-prose text-muted-foreground">
                            This is the very beginning of your conversation with{" "}
                            <strong className="text-foreground">{current.name}</strong>.{" "}
                            {current.description}
                          </p>
                          <div
                            className="flex flex-wrap gap-2"
                            role="group"
                            aria-label="Suggested prompts"
                          >
                            {SUGGESTIONS.map((q) => (
                              <Button
                                key={q}
                                size="sm"
                                variant="outline"
                                className="rounded-full"
                                onClick={() =>
                                  void send({ text: q, attachmentIds: [], fileRefs: [] })
                                }
                              >
                                {q}
                              </Button>
                            ))}
                          </div>
                        </div>
                      )}
                    </>
                  }
                  footer={
                    main.summary && !main.busy ? (
                      <p
                        className="chat-gutter-body pt-1 text-xs text-muted-foreground"
                        aria-label="Delegation summary"
                      >
                        {main.summary}
                      </p>
                    ) : null
                  }
                />
              </FeedbackProvider>
            </SetupActionsContext.Provider>
            <div className="chat-gutter w-full shrink-0 space-y-2 pb-5">
              <PhoneLiveCalls conversationId={chatId} />
              <ProposalsPanel
                conversationId={chatId}
                proposals={proposals}
                bots={bots}
                notify={setNotice}
                onResolved={(id) =>
                  qc.setQueryData<Proposal[]>(
                    chatQueries.proposals(proposalsBot, proposalsPlace).queryKey,
                    (l) => l?.filter((x) => x.id !== id),
                  )
                }
                onBotsChanged={() => void refreshBots()}
              />
              {notice && (
                <Alert theme="info" onClose={() => setNotice(undefined)}>
                  {notice}
                </Alert>
              )}
              {(error || main.error) && (
                <Alert
                  theme="danger"
                  onClose={() => {
                    setError(undefined);
                    main.clearError();
                  }}
                >
                  <p className="break-words">{error ?? errorMessage(main.error)}</p>
                </Alert>
              )}
              <LoopBanner loop={goal.loop} onChange={goal.update} onError={setError} />
              {chatId && (
                <SlowTurnCard
                  conversationId={chatId}
                  botName={current?.name}
                  state={turn.state}
                  onDone={() => void turn.refresh().then(() => reload(chatId))}
                  onError={setError}
                />
              )}
              {botId && <ComputerActivity botId={botId} botName={current?.name} />}
              {voice.call && voicePlace && <VoicePanel call={voice.call} view={voice.view} />}
              {roomChat ? (
                <div
                  role="status"
                  className="flex items-center justify-between gap-3 rounded-xl border bg-muted/30 px-4 py-3 text-sm text-muted-foreground"
                >
                  <p>
                    This is a room where bots talk. You can read it here; post in it from Rooms.
                  </p>
                  <Link
                    to="/rooms"
                    search={roomId ? { id: roomId } : {}}
                    className="shrink-0 font-medium text-foreground underline underline-offset-4"
                  >
                    Open in Rooms
                  </Link>
                </div>
              ) : (
                <DraftComposer
                  memory
                  commands="chat"
                  polls
                  voice={voiceControl}
                  skillBots={botId ? [botId] : []}
                  replyTo={
                    quoting &&
                    quoteChip(quoting, authorOf(quoting).name, () => setQuoting(undefined))
                  }
                  onEditLast={() => {
                    const last = lastEditable(rows.filter((r) => !r.parentMessageId));
                    if (last) edit.start(last);
                  }}
                  storageKey={draftKey(botId, chatId)}
                  handle={draft}
                  placeholder={
                    main.busy
                      ? "Add to your request…"
                      : current
                        ? `Message ${current.visibility === "private" ? "" : "#"}${current.name}`
                        : "Message your bot"
                  }
                  bots={bots}
                  busy={main.busy}
                  disabled={!botId}
                  conversationId={chatId}
                  onSubmit={send}
                  onStop={() => void main.stop()}
                  onError={fail}
                />
              )}
            </div>
          </section>
          {sidePane && desktop && (
            <aside className="relative hidden min-h-0 border-l lg:flex lg:flex-col">
              {artifactPane && (
                <ResizeHandle
                  edge="left"
                  label="Resize artifact panel"
                  value={artifactWidth}
                  {...ARTIFACT_LIMITS}
                  onChange={(width) => {
                    setArtifactWidth(width);
                    saveLocal(ARTIFACT_WIDTH_KEY, width);
                  }}
                />
              )}
              {/* DESIGN.md "Motion": panels arrive in 200ms; with reduced motion they just appear. */}
              <motion.div
                key={artifactPane ? "artifact" : threadPane ? "thread" : "details"}
                initial={reduceMotion ? false : { opacity: 0, x: 8 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ duration: 0.2, ease: "easeOut" }}
                className="flex min-h-0 flex-1 flex-col"
              >
                {sidePane}
              </motion.div>
            </aside>
          )}
          {!desktop && (
            <Modal
              type="drawer"
              forceType
              open={!!sidePane}
              onChange={(open) => {
                if (open) return;
                if (search.artifact) setArtifact(undefined);
                else setThread(undefined);
                setDetails(false);
              }}
              ariaTitle={artifactPane ? "Artifact" : threadPane ? "Thread" : "Details"}
              closable={false}
              resizer={false}
              overlayClickClose
              className={`${DRAWER_FLUSH} [--var-modal-drawer-max-inline-size:100vw]`}
              bodyClassName="flex w-[75vw] flex-col sm:w-sm"
            >
              {sidePane}
            </Modal>
          )}
          {publishing && chatId && (
            <PublishDialog
              conversationId={chatId}
              onClose={() => setPublishing(false)}
              onPublished={() => {
                setPublishing(false);
                setNotice(
                  "Published a read-only copy for your team. Later messages are not included.",
                );
              }}
            />
          )}
        </div>
      </LatestChatsContext.Provider>
    </BotsContext.Provider>
  );
}
