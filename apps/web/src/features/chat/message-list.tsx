import type { QueueAction } from "./message-row";
import {
  Component,
  Fragment,
  memo,
  useEffect,
  useMemo,
  useRef,
  type ComponentProps,
  type ReactNode,
  type RefObject,
} from "react";

import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
  useMessageScroller,
} from "@zetta/ui/components/message-scroller";

import { cn } from "@zetta/ui/lib/utils";

import { BotsContext } from "@/components/bot-identity";
import { LoadMore } from "@/components/load-more";
import type { OlderMessages } from "./use-messages";
import { ArrowDownIcon } from "@phosphor-icons/react";
import { useTranslation } from "@/i18n";

import type { Bot } from "./chat-client";
import type { LoadRevisions } from "./message-edit";
import { groupMessages, type Row } from "./chat-rows";
import { repoByRow } from "./github-refs";
import { PhoneCallNote } from "../phone/call-note";
import { MessageRow, type Author } from "./message-row";
import { QuoteSelection } from "./quote-selection";
import type { Pin } from "./chat-client";

export type RowActions = {
  onReact: (row: Row, emoji: string) => void;
  onReply: (row: Row) => void;
  /** Reply in the channel: the next message quotes this one. Without it the toolbar has no Reply button (threads, rooms). */
  onQuote?: (row: Row) => void;
  onSaveToMemory: (row: Row) => void;
  /** Pin or unpin the message. Without it the toolbar has no Pin button. */
  onPin?: (row: Row, pin: boolean) => void;
  /** Sets the viewer's whole choice on the message's poll (empty takes the vote back). Without it a poll shows its results only. */
  onVote?: (row: Row, options: string[]) => void;
  /** Closes the message's poll. Only for someone who may; without it the poll has no Close. */
  onClosePoll?: (row: Row) => void;
  onQueue?: (row: Row, action: QueueAction) => void;
  /** Open a published file beside the chat. Without it, an artifact receipt is a plain link to the artifact page. */
  onOpenArtifact?: (id: string) => void;
  /** Where the live output of a command of the running turn streams from. Without it a step is not clickable (rooms, threads). */
  stepOutputUrl?: (stepId: string) => string | undefined;
  /** Go to the message a quote points at, fetching the page around it when it is not loaded. Without it only a loaded one is found. */
  onShowMessage?: (id: string) => void;
  /** Start editing the person's own message. Without it no message has Edit. */
  onEdit?: (row: Row) => void;
  /** Saves the new text of the message being edited; throws when the server refuses. */
  onSaveEdit?: (row: Row, text: string) => Promise<unknown>;
  onCancelEdit?: () => void;
  /** The earlier texts of an edited message (only its author has them). */
  loadRevisions?: LoadRevisions;
  /** The longest text an edit may have (a room post holds less than a chat message). */
  editMax?: number;
};

/** Who wrote the message `row` quotes, found the same way as the author of a row. */
export function quoteAuthorOf(row: Row, authorOf: (row: Row) => Author): Author | undefined {
  const q = row.meta?.quote;
  return q ? authorOf({ ...row, role: q.role, botId: q.botId } as Row) : undefined;
}

/** Who wrote the message a pin points at, found the same way as the author of a row. */
export function pinAuthorOf(
  pin: Pick<Pin, "role" | "botId">,
  authorOf: (row: Row) => Author,
): Author {
  return authorOf({ role: pin.role, botId: pin.botId } as Row);
}

/** For each row that asks a question (```zetta:ask), the person's next message: the card shows as answered with it. */
export function askAnswers(rows: Row[]): Map<string, string> {
  const answers = new Map<string, string>();
  let next: string | undefined;
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]!;
    if (row.role === "user") next = row.content;
    else if (next !== undefined && row.content.includes("```zetta:ask")) answers.set(row.id, next);
  }
  return answers;
}

/** Sending always brings you back to the newest message, even after reading history. */
function FollowOnSend({ token }: { token: number }) {
  const { scrollToEnd } = useMessageScroller();
  useEffect(() => {
    if (token) requestAnimationFrame(() => scrollToEnd({ behavior: "smooth" }));
  }, [token, scrollToEnd]);
  return null;
}

const DOWN_KEYS = new Set(["ArrowDown", "PageDown", "End", " "]);
/** Same distance the scroller uses to call a log "at the bottom". */
const BOTTOM_EDGE = 8;

/**
 * The scroller stops following the bottom on any wheel, touch or key event, even when the log already sits at the bottom. No scroll
 * event follows there, so nothing starts the following again and new messages arrive out of sight. A gesture that cannot leave the
 * bottom (wheel down, a down key, a touch that ends there) puts the log back in follow mode.
 */
function PinnedViewport({
  onWheel,
  onKeyDown,
  onTouchEnd,
  ...props
}: ComponentProps<typeof MessageScrollerViewport>) {
  const { scrollToEnd } = useMessageScroller();
  const repin = (el: HTMLElement) =>
    requestAnimationFrame(() => {
      if (el.scrollHeight - el.scrollTop - el.clientHeight <= BOTTOM_EDGE)
        scrollToEnd({ behavior: "auto" });
    });
  return (
    <MessageScrollerViewport
      {...props}
      onWheel={(e) => {
        if (e.deltaY >= 0) repin(e.currentTarget);
        onWheel?.(e);
      }}
      onKeyDown={(e) => {
        if (DOWN_KEYS.has(e.key)) repin(e.currentTarget);
        onKeyDown?.(e);
      }}
      onTouchEnd={(e) => {
        repin(e.currentTarget);
        onTouchEnd?.(e);
      }}
    />
  );
}

/** How near the top a scroll upwards has to come for the older page to be read before the person gets there. */
const NEAR_TOP = 600;

/** The top of the log of a longer conversation: scrolling up to it reads the page before, and a button does it too. */
function OlderRows({
  older,
  viewport,
}: {
  older: OlderMessages;
  viewport: RefObject<HTMLDivElement | null>;
}) {
  const { t } = useTranslation(["chat"]);
  const latest = useRef(older);
  latest.current = older;
  useEffect(() => {
    const box = viewport.current;
    if (!box) return;
    let last = box.scrollTop;
    // Only a move upwards: opening a chat scrolls down to its end, which must not read the older page.
    const onScroll = () => {
      const { hasMore, loading, load } = latest.current;
      if (box.scrollTop < last && box.scrollTop < NEAR_TOP && hasMore && !loading) load();
      last = box.scrollTop;
    };
    box.addEventListener("scroll", onScroll, { passive: true });
    return () => box.removeEventListener("scroll", onScroll);
  }, [viewport]);
  return (
    <LoadMore
      trigger="press"
      hasMore={older.hasMore}
      loading={older.loading}
      onMore={older.load}
      label={t("page.loadOlder")}
    />
  );
}

type Place = { row: Element; offset: number };

/**
 * Rows that come or go above what is on screen (an older page, or the oldest rows leaving as new messages arrive) must not move it.
 * Only a class can look at the page between a render and the change it makes, so this remembers where the rows on screen are when the
 * first row of the list is about to change, and puts one that survived back where it was.
 */
class KeepPlace extends Component<{
  firstId: string | undefined;
  viewport: RefObject<HTMLDivElement | null>;
}> {
  override getSnapshotBeforeUpdate(previous: { firstId: string | undefined }): Place[] | null {
    const box = this.props.viewport.current;
    if (!box || previous.firstId === this.props.firstId) return null;
    const { top, bottom } = box.getBoundingClientRect();
    const onScreen: Place[] = [];
    for (const row of box.querySelectorAll("[data-message-id]")) {
      const at = row.getBoundingClientRect();
      if (at.bottom <= top) continue;
      onScreen.push({ row, offset: at.top - top });
      if (at.bottom >= bottom) break;
    }
    return onScreen;
  }

  override componentDidUpdate(_props: unknown, _state: unknown, places?: Place[] | null) {
    const box = this.props.viewport.current;
    const kept = places?.find((p) => p.row.isConnected);
    if (!box || !kept) return;
    const moved = kept.row.getBoundingClientRect().top - box.getBoundingClientRect().top;
    if (Math.abs(moved - kept.offset) >= 1) box.scrollTop += moved - kept.offset;
  }

  override render() {
    return null;
  }
}

/** The newest rows stay fully rendered so following the bottom measures real heights; older ones keep the scroller's `content-visibility: auto`. */
const RENDERED_TAIL = 30;

type LineProps = {
  row: Row;
  author: Author;
  /** Who wrote the message this row quotes. */
  quoteAuthor: Author | undefined;
  continued: boolean;
  repo: string | undefined;
  askAnswer: string | undefined;
  day: string | undefined;
  inThread: boolean;
  threads: boolean;
  readOnly: boolean;
  recent: boolean;
  pinned: boolean;
  /** This row is the one being edited. */
  editing: boolean;
  /** The bots a mention in the editor can pick: only the row being edited carries them, so the other rows stay memoized. */
  editBots: Bot[] | undefined;
  actions: RowActions;
};

/** One row of the log. Memoized: while a reply streams, only the rows whose props changed render. */
const Line = memo(function Line({
  row,
  author,
  quoteAuthor,
  continued,
  repo,
  askAnswer,
  day,
  inThread,
  threads,
  readOnly,
  recent,
  pinned,
  editing,
  editBots,
  actions,
}: LineProps) {
  return (
    <Fragment>
      {day && !inThread && (
        // Sticky: the day being read stays at the top of the log. Each divider is opaque and later in the DOM than the one before, so the
        // next day covers the one above it when it reaches the top, with no wrapper around a day's rows. The padding is what the
        // margin was (a margin would let the rows scroll through it); the fade under it lets rows slide beneath instead of being cut.
        <div
          role="separator"
          aria-label={day}
          className="chat-gutter sticky top-0 z-10 flex items-center bg-background py-3 after:pointer-events-none after:absolute after:inset-x-0 after:top-full after:h-3 after:bg-gradient-to-b after:from-background after:to-transparent"
        >
          <span className="h-px flex-1 bg-border" />
          <span className="label-mono bg-background px-3">{day}</span>
          <span className="h-px flex-1 bg-border" />
        </div>
      )}
      <MessageScrollerItem
        messageId={row.id}
        className={recent ? "[content-visibility:visible]" : undefined}
      >
        {row.role === "system" && row.meta?.phone?.outgoing ? (
          // The outcome of a call a bot placed for this chat: the summary and a link to the call's own chat.
          <PhoneCallNote content={row.content} phone={row.meta.phone} />
        ) : row.role === "system" ? (
          // A loop step the server started (modules/chat/loops.ts): a quiet marker, not a message someone wrote.
          <div role="note" className="chat-gutter my-2 flex justify-center">
            <span className="max-w-full truncate rounded-full border bg-muted/50 px-3 py-0.5 text-xs text-muted-foreground">
              {row.content}
            </span>
          </div>
        ) : (
          <MessageRow
            row={row}
            author={author}
            quoteAuthor={quoteAuthor}
            continued={continued}
            repo={repo}
            askAnswer={askAnswer}
            inThread={inThread || !threads}
            readOnly={readOnly}
            pinned={pinned}
            editing={editing}
            bots={editBots}
            {...actions}
          />
        )}
      </MessageScrollerItem>
    </Fragment>
  );
});

/**
 * The scrolling log (AI Elements Chat pattern): day dividers, grouped rows, and a jump-to-latest button while you read history.
 * Slack behavior: while you are at the bottom, new and streaming messages keep it in view; scrolling up stops following until you return.
 * (No item is a scroll anchor: anchors pin a message near the top and stop following the bottom, which is the ChatGPT pattern.)
 */
export function MessageList({
  rows,
  bots,
  authorOf,
  fallbackBotId,
  inThread = false,
  threads = true,
  readOnly = false,
  busy,
  label,
  intro,
  footer,
  actions,
  pinnedIds,
  editingId,
  followToken = 0,
  older,
}: {
  rows: Row[];
  /** The bots of this conversation: their names in a message are drawn as tags. */
  bots: Bot[];
  authorOf: (row: Row) => Author;
  fallbackBotId?: string | undefined;
  inThread?: boolean;
  /** false hides "Open thread" where replies are not supported (group discussions). */ threads?: boolean;
  /** Rows without reaction, reply or save actions (the setup interview). */ readOnly?: boolean;
  busy: boolean;
  label: string;
  intro?: ReactNode;
  footer?: ReactNode;
  actions: RowActions;
  /** The ids of the pinned messages of this conversation: their rows show it and offer Unpin. */
  pinnedIds?: ReadonlySet<string> | undefined;
  /** The message being edited: its row shows the editor. */
  editingId?: string | undefined;
  followToken?: number;
  /** For a list that holds only part of a saved conversation: how to read what is before it. */
  older?: OlderMessages | undefined;
}) {
  const { t, i18n } = useTranslation(["chat"]);
  const viewport = useRef<HTMLDivElement>(null);
  // The day dividers are words in the language shown.
  const grouped = useMemo(
    () => groupMessages(rows, fallbackBotId),
    [rows, fallbackBotId, i18n.language],
  );
  const botsById = useMemo(() => new Map(bots.map((b) => [b.id, b])), [bots]);
  const repos = useMemo(() => repoByRow(rows), [rows]);
  const answers = useMemo(() => askAnswers(rows), [rows]);
  return (
    <BotsContext.Provider value={botsById}>
      {actions.onQuote && <QuoteSelection rows={rows} onQuote={actions.onQuote} />}
      <MessageScrollerProvider autoScroll>
        <FollowOnSend token={followToken} />
        {/* The margin is a band scrolled text never enters, under the header and above the composer. */}
        <MessageScroller className="my-2 flex-1">
          <PinnedViewport
            ref={viewport}
            role="log"
            aria-label={label}
            aria-live="polite"
            tabIndex={0}
          >
            {older && <KeepPlace firstId={rows[0]?.id} viewport={viewport} />}
            <MessageScrollerContent
              aria-busy={busy}
              // DESIGN.md "Sizes": the chat and a thread fill the panel's width.
              className={cn("gap-0 pb-6", inThread ? "justify-start" : "w-full justify-end")}
            >
              {older && <OlderRows older={older} viewport={viewport} />}
              {intro}
              {grouped.map(({ row, continued, day }, i) => (
                <Line
                  key={row.id}
                  row={row}
                  author={authorOf(row)}
                  quoteAuthor={quoteAuthorOf(row, authorOf)}
                  continued={continued}
                  repo={repos.get(row.id)}
                  askAnswer={answers.get(row.id)}
                  day={day}
                  inThread={inThread}
                  threads={threads}
                  readOnly={readOnly}
                  recent={i >= grouped.length - RENDERED_TAIL}
                  pinned={pinnedIds?.has(row.id) ?? false}
                  editing={editingId === row.id}
                  editBots={editingId === row.id ? bots : undefined}
                  actions={actions}
                />
              ))}
              {footer}
            </MessageScrollerContent>
          </PinnedViewport>
          <MessageScrollerButton
            aria-label={t("message.jumpToLatest")}
            className="rounded-full shadow-md"
          >
            {/* The label above names the button: the package's own hidden English text is left out. */}
            <ArrowDownIcon />
          </MessageScrollerButton>
        </MessageScroller>
      </MessageScrollerProvider>
    </BotsContext.Provider>
  );
}
