import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { memo, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowBendUpLeftIcon,
  BooksIcon,
  CalendarPlusIcon,
  AppWindowIcon,
  CodeIcon,
  FileArchiveIcon,
  BrainIcon,
  LightningIcon,
  ListChecksIcon,
  UsersIcon,
  ChatTextIcon,
  PaperclipIcon,
  PlusIcon,
  PushPinIcon,
  SmileyIcon,
} from "@phosphor-icons/react";

import { ActionHint } from "@/components/action-hint";
import { IconHint } from "@/components/icon-hint";
import { Button, Dropdown, DROPDOWN_PICKER } from "@/components/ui";
import {
  Message,
  MessageAvatar,
  MessageContent,
  MessageHeader,
} from "@zetta/ui/components/message";
import { cn } from "@zetta/ui/lib/utils";
import { BotAvatar } from "@/components/bot-avatar";
import { BotIdentity, useBotIdentity } from "@/components/bot-identity";
import { UserAvatar } from "@/components/user-avatar";

import { errorMessage, isImage, type Bot, type Receipt } from "./chat-client";
import { chatQueries } from "./chat-queries";
import { PictureStrip } from "./attachment-image";
import { EmojiPicker } from "./emoji-picker";
import { computersOf, type Row } from "./chat-rows";
import { elapsed, friendly, isGeneric, useNow, WorkTimeline } from "./work-timeline";
import { VmCard } from "./vm-card";
import { SeenMark } from "./seen-mark";
import { MoreActions, type MoreActionsProps } from "./message-actions";
import { canEditRow, EditedMark, MessageEditor, type LoadRevisions } from "./message-edit";
import { useTouchScreen } from "./use-touch";
import { PollCard } from "./poll-card";
import { pollBody } from "./poll-votes";
import { Response } from "./response";
import { splitActionNotes } from "./action-notes";
import { stripToolFences } from "./tool-fences";
import { Disclosure } from "./disclosure";
import { ReceiptGroupChip } from "./receipt-group";
import { groupReceipts, uniqueReceipts } from "./receipts";
import { ReceiptUndo, SkillReceipt } from "./receipt-undo";
import { useTimeFormat } from "@/features/preferences/preferences";
import { t, useTranslation } from "@/i18n";
import { formatDateTime, formatTime, type TimeFormat } from "@/features/preferences/time-format";

export type Author = {
  name: string;
  bot?: Bot | undefined;
  image?: string | null | undefined;
  /** The person's chosen avatar (preset or photo), as stored in their preferences. */
  avatar?: unknown;
};

const time = (iso: string, f: TimeFormat) =>
  formatTime(iso, f, { hour: "numeric", minute: "2-digit" });
const fullDate = (iso: string, f: TimeFormat) =>
  formatDateTime(iso, f, { dateStyle: "full", timeStyle: "short" });

function UsedNotes({ row }: { row: Row }) {
  const { t } = useTranslation(["chat", "common"]);
  const [opened, setOpened] = useState(false);
  const { data, error } = useQuery({ ...chatQueries.usedKnowledge(row.id), enabled: opened });
  const used = row.meta?.used,
    n =
      (used?.notes?.length ?? 0) +
      Math.max(used?.instructions?.length ?? 0, used?.items?.length ?? 0);
  if (n === 0) return null;
  return (
    <Disclosure
      icon={<BrainIcon />}
      label={t("message.usedNotes", { count: n })}
      onToggle={(e) => {
        if ((e.currentTarget as HTMLDetailsElement).open) setOpened(true);
      }}
    >
      <div aria-live="polite" className="mt-1 space-y-1 border-l-2 pl-3">
        {!data && !error && <p>{t("common:loading")}</p>}
        {error && (
          <p role="alert" className="text-destructive">
            {errorMessage(error)}
          </p>
        )}
        {data?.notes.length ? (
          <div>
            <p className="font-medium">{t("message.notes")}</p>
            <ul className="list-disc pl-4">
              {data.notes.map((m) => (
                <li key={m.id} className="break-words">
                  {m.content}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {data?.items.length ? (
          <div>
            <p className="font-medium">{t("picker.memory")}</p>
            <ul className="list-disc pl-4">
              {data.items.map((m) => (
                <li key={m.id} className="break-words">
                  <Link
                    to="/memory/$slug"
                    params={{ slug: m.slug }}
                    className="hover:text-foreground hover:underline"
                  >
                    {m.title}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {data && !data.notes.length && !data.items.length && <p>{t("message.notesGone")}</p>}
      </div>
    </Disclosure>
  );
}

/** The company documents an answer used. Each is re-checked against Drive when opened, so a file you lost access to is not listed. */
function Sources({ row }: { row: Row }) {
  const { t } = useTranslation(["chat"]);
  const [opened, setOpened] = useState(false);
  const { data: list, error } = useQuery({ ...chatQueries.sources(row.id), enabled: opened });
  const n = row.meta?.used?.docs?.length ?? 0;
  if (n === 0) return null;
  return (
    <Disclosure
      icon={<BooksIcon />}
      label={t("message.sources", { count: n })}
      onToggle={(e) => {
        if ((e.currentTarget as HTMLDetailsElement).open) setOpened(true);
      }}
    >
      <div aria-live="polite" className="mt-1 space-y-1 border-l-2 pl-3">
        {!list && !error && <p>{t("message.checkingAccess")}</p>}
        {error && (
          <p role="alert" className="text-destructive">
            {errorMessage(error)}
          </p>
        )}
        {list?.length === 0 && <p>{t("message.filesGone")}</p>}
        <ol className="space-y-1">
          {list?.map((s) => (
            <li key={s.n} className="break-words">
              <span className="font-medium">[{s.n}]</span>{" "}
              {s.link ? (
                <a
                  href={s.link}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline hover:text-foreground"
                >
                  {s.name}
                </a>
              ) : (
                s.name
              )}
              {s.snippet && <span className="line-clamp-2 block text-xs">{s.snippet}</span>}
            </li>
          ))}
        </ol>
      </div>
    </Disclosure>
  );
}

/**
 * Opens the full emoji set in a panel and reacts with the pick. The picker focuses its own search field. `toolbar`: the first button of
 * the hover toolbar. `chips`: the small chip after a message's reactions.
 */
function ReactionPicker({
  onReact,
  placement,
}: {
  onReact: (emoji: string) => void;
  placement: "toolbar" | "chips";
}) {
  const { t } = useTranslation(["chat"]);
  const [open, setOpen] = useState(false);
  return (
    <Dropdown
      asChild
      open={open}
      onChange={setOpen}
      aria-label={t("message.addReaction")}
      className={DROPDOWN_PICKER}
      trigger={
        placement === "toolbar" ? (
          <ActionHint label={t("message.addReaction")}>
            <Button size="icon-xs" variant="ghost" aria-label={t("message.addReaction")}>
              <SmileyIcon />
            </Button>
          </ActionHint>
        ) : (
          <ActionHint label={t("message.addReaction")}>
            <button
              type="button"
              aria-label={t("message.addReaction")}
              className="inline-flex h-6 items-center gap-0.5 rounded-full border bg-muted/50 px-2 text-muted-foreground hover:border-foreground/30 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            >
              <SmileyIcon aria-hidden="true" className="size-3.5" />
              <PlusIcon aria-hidden="true" className="size-2.5" />
            </button>
          </ActionHint>
        )
      }
    >
      <EmojiPicker
        onPick={(emoji) => {
          setOpen(false);
          onReact(emoji);
        }}
      />
    </Dropdown>
  );
}

/** Floating Slack toolbar: add a reaction, open the thread, quote, and "⋯" for everything else. */
function HoverBar({
  entry,
  ...actions
}: Omit<MoreActionsProps, "placement"> & {
  /** "keyboard": the bar replaced the focused tab stop, so focus moves to its first button. */
  entry: "pointer" | "keyboard";
}) {
  const { t } = useTranslation(["chat"]);
  const bar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (entry === "keyboard") bar.current?.querySelector("button")?.focus();
  }, [entry]);
  const { inThread, onReact, onReply, onQuote } = actions;
  return (
    <div
      ref={bar}
      role="toolbar"
      aria-label={t("message.actionsMenu")}
      className="absolute -top-4 right-(--chat-gutter) z-10 flex items-center rounded-lg border bg-popover p-0.5 opacity-0 shadow-sm transition-opacity group-hover/message:opacity-100 group-focus-within/message:opacity-100 has-aria-expanded:opacity-100 [@media(hover:none)]:hidden"
    >
      <ReactionPicker placement="toolbar" onReact={onReact} />
      {!inThread && (
        <ActionHint label={t("message.openThread")}>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={t("message.openThread")}
            onClick={onReply}
          >
            <ChatTextIcon />
          </Button>
        </ActionHint>
      )}
      {onQuote && (
        <ActionHint label={t("message.quote")}>
          <Button size="icon-xs" variant="ghost" aria-label={t("message.quote")} onClick={onQuote}>
            <ArrowBendUpLeftIcon />
          </Button>
        </ActionHint>
      )}
      <MoreActions placement="toolbar" {...actions} />
    </div>
  );
}

/** How many frames a far jump is checked for. */
const SETTLE_FRAMES = 30;

/**
 * Rows the browser has not drawn have guessed heights (`content-visibility`), and rows that just arrived keep the list moving, so one
 * `scrollIntoView` to a far message can end away from it. It is put back in the middle on the next frames, until the person scrolls.
 */
function holdInView(el: HTMLElement, box: HTMLElement) {
  let left = SETTLE_FRAMES;
  const stop = () => (left = 0);
  box.addEventListener("wheel", stop, { once: true, passive: true });
  box.addEventListener("touchstart", stop, { once: true, passive: true });
  const check = () => {
    if (left-- <= 0 || !el.isConnected) return;
    const view = box.getBoundingClientRect();
    const row = el.getBoundingClientRect();
    const off = (row.top + row.bottom - view.top - view.bottom) / 2;
    // The first and last messages cannot reach the middle.
    const room = off > 0 ? box.scrollHeight - box.clientHeight - box.scrollTop : box.scrollTop;
    if (Math.abs(off) > 2 && room > 1) el.scrollIntoView({ block: "center", behavior: "auto" });
    requestAnimationFrame(check);
  };
  requestAnimationFrame(check);
}

/** Brings the quoted message into view and flashes it. Nothing happens when it is not loaded in this list (the page loads it first). */
export function showMessage(id: string) {
  const el = document.getElementById(`message-${id}`);
  if (!el) return;
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const box = el.closest<HTMLElement>('[data-slot="message-scroller-viewport"]');
  const view = box?.getBoundingClientRect();
  const row = el.getBoundingClientRect();
  // More than a screen away: a smooth scroll would aim at guessed heights.
  const far =
    !!view && (row.bottom < view.top - view.height || row.top > view.bottom + view.height);
  // A list that follows its newest message would pull the person back down, and the scroller only stops for what the person does: it
  // is told with the event of a wheel going up (one that does not go up puts a list at its end back in follow mode, see
  // `PinnedViewport`). Without it, a jump made right after older rows arrived left the list following.
  box?.dispatchEvent(new window.WheelEvent("wheel", { bubbles: true, deltaY: -1 }));
  el.scrollIntoView({ block: "center", behavior: calm || far ? "auto" : "smooth" });
  if (box && far) holdInView(el, box);
  if (!calm)
    el.animate([{ backgroundColor: "var(--accent)" }, { backgroundColor: "transparent" }], {
      duration: 1200,
      easing: "ease-out",
    });
}

/** One task the chief handed to a member of a team room: the member's identity, the task and what done looks like. */
function HandoffReceipt({ r }: { r: Receipt }) {
  const { t } = useTranslation(["chat"]);
  const member = useBotIdentity(r.assignee!.botId, r.assignee!.name);
  return (
    <li>
      <Link
        to="/tasks/$taskId"
        params={{ taskId: r.id }}
        className="block max-w-xl rounded-md px-1 py-0.5 hover:bg-accent"
        title={r.doneWhen ? t("message.doneWhen", { text: r.doneWhen }) : r.text}
      >
        <BotIdentity
          bot={member}
          size={24}
          sub={`${r.text}${r.doneWhen ? ` · ${t("message.doneWhen", { text: r.doneWhen })}` : ""}`}
        />
      </Link>
    </li>
  );
}

/**
 * The message a channel reply answers, as one line above the author line (Discord's reference): a curved connector that leaves the
 * avatar column, the quoted author's small avatar and name, and the first words of the message on one line. Click goes to the original.
 */
function QuoteReference({
  quote,
  author,
  onShow,
}: {
  quote: NonNullable<NonNullable<Row["meta"]>["quote"]>;
  author: Author | undefined;
  /** Goes to the original, loading the page around it when it is not in the list. */
  onShow: (id: string) => void;
}) {
  const { t } = useTranslation(["chat"]);
  const name = author?.name ?? t("message.quoted");
  return (
    <div className="relative -mb-0.5 flex h-5 min-w-0 basis-full items-center pl-11">
      <span
        aria-hidden="true"
        className="absolute top-1/2 left-4 h-[calc(50%+0.25rem)] w-6 rounded-tl-md border-t-2 border-l-2 border-muted-foreground/40"
      />
      {/* No hint: it shows the quoted text. */}
      <button
        type="button"
        aria-label={t("message.goToQuoted", { name })}
        onClick={() => onShow(quote.id)}
        className="flex min-w-0 max-w-full items-center gap-1.5 rounded-md pr-2 text-left text-xs text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
      >
        {author?.bot ? (
          <BotAvatar bot={author.bot} size={16} square />
        ) : author ? (
          <UserAvatar name={author.name} avatar={author.avatar} image={author.image} size={16} />
        ) : null}
        <span className="shrink-0 font-semibold text-foreground">{name}</span>
        <span className="truncate">{quote.excerpt.replace(/\s+/g, " ")}</span>
      </button>
    </div>
  );
}

/** Live feedback line for a reply that is not ready yet: the label, plus the time since `since` (when known) and bouncing dots. */
/** What a "stop" typed in the chat did, said under the message. `held` is what older messages saved for `unread`. */
function stopLine(stop: { unread?: number; held?: number; rooms: number }) {
  const parts: string[] = [t("chat:message.stopLine.stopped")];
  const unread = stop.unread ?? stop.held ?? 0;
  if (unread) parts.push(t("chat:message.stopLine.unread", { count: unread }));
  if (stop.rooms) parts.push(t("chat:message.stopLine.rooms", { count: stop.rooms }));
  return parts.join(" ");
}

/** A receipt of an older message, saved before notes became memory items. */
function savedLine(r: Receipt) {
  if (!r.text)
    return r.created === false ? t("chat:receipt.alreadySaved") : t("chat:receipt.savedToMemory");
  return r.created === false
    ? t("chat:receipt.alreadySavedTitled", { title: r.text })
    : t("chat:receipt.savedToMemoryTitled", { title: r.text });
}

/** What a person can do with a message that was not answered, or one an older Stop held: send it again, or remove it. */
export type QueueAction = "remove" | "retry";

type QueueStateProps = {
  state: NonNullable<Row["queue"]>;
  /** The bot reads it when its reply ends, not while it works (a picture, a file, picked skills, another bot named in it). */
  waits?: Row["waits"];
  /** Absent in a read-only log: the state is shown, with no way to change it. */
  onAct?: (action: QueueAction) => void;
};
/**
 * A message sent while the bot worked. It reaches the bot while it works, so a waiting one shows nothing: it looks like any other
 * message until the read mark appears. Only what the person may want to know or act on is said: it keeps a turn of its own, it is
 * being answered, or it was not answered.
 */
function QueueState({ state, waits, onAct }: QueueStateProps) {
  const { t } = useTranslation(["chat", "common"]);
  if (state === "pending")
    return waits === "after_reply" ? (
      <p className="text-xs text-muted-foreground">{t("message.queue.afterReply")}</p>
    ) : null;
  if (state === "running" || state === "merged")
    return (
      <WorkingStatus
        label={state === "merged" ? t("message.queue.merged") : t("message.queue.answering")}
      />
    );
  // Only messages held by a Stop before Stop changed: it no longer holds anything.
  if (state === "held")
    return (
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span>{t("message.queue.held")}</span>
        {onAct && (
          <>
            <Button size="xs" variant="ghost" onClick={() => onAct("retry")}>
              {t("message.queue.sendNow")}
            </Button>
            <Button size="xs" variant="ghost" onClick={() => onAct("remove")}>
              {t("common:remove")}
            </Button>
          </>
        )}
      </div>
    );
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span role="alert" className="font-medium text-destructive">
        {t("message.queue.notAnswered")}
      </span>
      {onAct && (
        <>
          <Button size="xs" variant="ghost" onClick={() => onAct("retry")}>
            {t("common:retry")}
          </Button>
          <Button size="xs" variant="ghost" onClick={() => onAct("remove")}>
            {t("common:remove")}
          </Button>
        </>
      )}
    </div>
  );
}

function WorkingStatus({ label, since }: { label: string; since?: string }) {
  const now = useNow(!!since);
  const secs = since ? now - new Date(since).getTime() : undefined;
  return (
    <p
      role="status"
      aria-live="polite"
      className="flex items-center gap-1 text-sm text-muted-foreground"
    >
      {label}
      {secs !== undefined && (
        // Hidden from screen readers: a per-second change would be announced every second.
        <span aria-hidden="true" className="tabular-nums">
          · {elapsed(secs)}
        </span>
      )}
      <span className="inline-flex gap-0.5" aria-hidden="true">
        {[0, 1, 2].map((i) => (
          <i
            key={i}
            className="size-1 animate-pulse rounded-full bg-muted-foreground motion-reduce:animate-none"
            style={{ animationDelay: `${i * 120}ms` }}
          />
        ))}
      </span>
    </p>
  );
}

/** One Slack-style line: avatar + name + time on the first message of a group, then just the body for follow-ups. */
export const MessageRow = memo(function MessageRow({
  row,
  author,
  quoteAuthor,
  continued,
  repo,
  inThread = false,
  readOnly = false,
  onReact,
  onReply,
  onQuote,
  onSaveToMemory,
  onPin,
  pinned = false,
  onVote,
  onClosePoll,
  onQueue,
  onOpenArtifact,
  stepOutputUrl,
  onShowMessage = showMessage,
  onEdit,
  editing = false,
  onSaveEdit,
  onCancelEdit,
  loadRevisions,
  editMax,
  bots,
  askAnswer,
}: {
  row: Row;
  author: Author;
  /** Who wrote the message `row.meta.quote` points at. */
  quoteAuthor?: Author | undefined;
  continued: boolean;
  /** `owner/repo` the `#12` and commit ids of this message belong to (see github-refs). */
  repo?: string | undefined;
  /** The person's next message, for a row that asks a question (see ask-card). */
  askAnswer?: string | undefined;
  inThread?: boolean;
  /** No reactions, replies or saving: for a log that only shows the conversation (the setup interview). */ readOnly?: boolean;
  onReact: (row: Row, emoji: string) => void;
  onReply: (row: Row) => void;
  /** Reply in the channel. Without it the toolbar has no Reply button. */
  onQuote?: (row: Row) => void;
  onSaveToMemory: (row: Row) => void;
  /** Pin or unpin the message. Without it the toolbar has no Pin button. */
  onPin?: (row: Row, pin: boolean) => void;
  /** This message is pinned in its conversation. */
  pinned?: boolean;
  /** Sets the viewer's whole choice on this message's poll. Without it the poll shows its results only. */
  onVote?: (row: Row, options: string[]) => void;
  /** Closes this message's poll. Only for someone who may. */
  onClosePoll?: (row: Row) => void;
  /** A queued message: drop it before it is answered, or put a failed one back in line. */
  onQueue?: (row: Row, action: QueueAction) => void;
  /** Open a published file beside the chat instead of leaving it. */
  onOpenArtifact?: (id: string) => void;
  /** Where the live output of a command of this running turn streams from. */
  stepOutputUrl?: (stepId: string) => string | undefined;
  /** Go to the message a quote points at. The page fetches the page around it when it is not loaded; without it only a loaded one is found. */
  onShowMessage?: (id: string) => void;
  /** Start editing the person's own message. Without it the message has no Edit. */
  onEdit?: (row: Row) => void;
  /** This message is being edited: its text is a box with Save and Cancel. */
  editing?: boolean;
  /** Saves the new text; resolves when the server took it and throws to keep the editor open. */
  onSaveEdit?: (row: Row, text: string) => Promise<unknown>;
  onCancelEdit?: () => void;
  /** The earlier texts of an edited message. Only the author has them: without it the "edited" mark is plain text. */
  loadRevisions?: LoadRevisions;
  /** The longest text an edit may have. */
  editMax?: number | undefined;
  /** The bots a mention in the editor can pick. Only given to the message being edited. */
  bots?: Bot[] | undefined;
}) {
  const { t } = useTranslation(["chat"]);
  const tf = useTimeFormat();
  const touch = useTouchScreen();
  const editable = Boolean(onEdit) && !readOnly && canEditRow(row);
  const editor = editing && editable && onSaveEdit && onCancelEdit && bots;
  const saved = !row.streaming && !readOnly;
  // The toolbar (tooltips, popover, menu) mounts on first hover or keyboard focus, not for every row of a long history.
  const [bar, setBar] = useState<"idle" | "pointer" | "keyboard">("idle");
  // A reply is in progress while it streams here or while the saved row is still "running" (page reloaded mid-turn).
  const working = Boolean(row.streaming) || row.status === "running";
  const visible = working ? stripToolFences(row.content).trim() : row.content;
  // A command's reply is what it did: it is shown whole, never folded into "actions".
  const { body, notes } =
    row.role === "assistant" && !working && !row.meta?.command
      ? splitActionNotes(row.content)
      : { body: row.content, notes: [] };
  const all = uniqueReceipts(row.meta?.receipts ?? []);
  // A task the chief handed to a member is a handoff card of its own, stacked under the answer; the other receipts stay small chips.
  const handoffs = all.filter((r) => r.kind === "task" && r.assignee);
  const receipts = all.filter(
    (r) =>
      r.kind !== "proposal" &&
      r.kind !== "computer" &&
      r.kind !== "bot" &&
      r.kind !== "team" &&
      !(r.kind === "task" && r.assignee),
  );
  const made = all.filter((r) => r.kind === "bot" || r.kind === "team");
  // Several receipts of one kind and verb (a bulk "updated …") fold into one chip; the rest stay a chip each.
  const groups = groupReceipts(receipts);
  const folded = groups.filter((g) => g.items.length > 1);
  const single = groups.filter((g) => g.items.length === 1).flatMap((g) => g.items);
  const computers = computersOf(row);
  const replies = row.replyCount ?? 0;
  const poll = row.meta?.poll;
  const seen = row.role === "user" && row.seenBy?.length ? <SeenMark botIds={row.seenBy} /> : null;
  const text =
    poll && body === pollBody(poll) ? null : (
      <Response text={body} streaming={working} repo={repo} askAnswer={askAnswer} />
    );
  return (
    <Message
      id={`message-${row.id}`}
      aria-label={t("message.label", { name: author.name, time: time(row.createdAt, tf) })}
      className={cn(
        "chat-gutter flex-wrap gap-x-3 gap-y-0 py-1.5 text-sm hover:bg-accent/60 has-aria-expanded:bg-accent/60",
        !continued && "mt-2 pt-3",
      )}
      onPointerEnter={
        saved && bar === "idle"
          ? (e) => {
              if (e.pointerType !== "touch") setBar("pointer");
            }
          : undefined
      }
    >
      {saved && !editing && touch && (
        <MoreActions
          row={row}
          inThread={inThread}
          pinned={pinned}
          onReact={(e) => onReact(row, e)}
          onReply={() => onReply(row)}
          onQuote={onQuote && (() => onQuote(row))}
          onPin={onPin && (() => onPin(row, !pinned))}
          onEdit={editable && onEdit ? () => onEdit(row) : undefined}
          onSaveToMemory={() => onSaveToMemory(row)}
        />
      )}
      {saved &&
        !editing &&
        !touch &&
        (bar === "idle" ? (
          // The one tab stop each row had to reach the toolbar; focusing it swaps in the real toolbar.
          // No hint: screen-reader-only control, never seen.
          <button
            type="button"
            aria-label={t("message.actionsMenu")}
            className="sr-only [@media(hover:none)]:hidden"
            onFocus={() => setBar("keyboard")}
          />
        ) : (
          <HoverBar
            row={row}
            inThread={inThread}
            entry={bar}
            onReact={(e) => onReact(row, e)}
            onReply={() => onReply(row)}
            onQuote={onQuote && (() => onQuote(row))}
            pinned={pinned}
            onPin={onPin && (() => onPin(row, !pinned))}
            onEdit={editable && onEdit ? () => onEdit(row) : undefined}
            onSaveToMemory={() => onSaveToMemory(row)}
          />
        ))}
      {row.meta?.quote && (
        <QuoteReference quote={row.meta.quote} author={quoteAuthor} onShow={onShowMessage} />
      )}
      {continued ? (
        <time
          dateTime={row.createdAt}
          title={fullDate(row.createdAt, tf)}
          className="w-8 shrink-0 pt-0.5 text-right text-xs leading-5 text-muted-foreground tabular-nums opacity-0 group-hover/message:opacity-100"
        >
          {time(row.createdAt, tf)}
        </time>
      ) : (
        <MessageAvatar className="mt-0.5 size-8 min-w-8 self-start rounded-lg bg-transparent group-has-data-[slot=message-footer]/message:translate-y-0">
          {author.bot ? (
            <BotAvatar bot={author.bot} size={32} square />
          ) : (
            <UserAvatar name={author.name} avatar={author.avatar} image={author.image} size={32} />
          )}
        </MessageAvatar>
      )}
      {/* Beside the avatar, not under it: `flex-1 basis-0` lets the content fit in the rest of the row, where `w-full` pushed it to a new line
          of the wrapping row. Only the quote reference above (`basis-full`) takes a line of its own. */}
      <MessageContent className="w-auto flex-1 basis-0 gap-1">
        {!continued && (
          <MessageHeader className="gap-2 px-0 text-sm leading-5">
            <span className="truncate font-semibold text-foreground">{author.name}</span>
            {author.bot && (
              <span className="text-xs font-medium text-muted-foreground">{t("message.app")}</span>
            )}
            <time
              dateTime={row.createdAt}
              title={fullDate(row.createdAt, tf)}
              className="text-xs font-normal text-muted-foreground tabular-nums hover:underline"
            >
              {time(row.createdAt, tf)}
            </time>
            {row.editedAt && <EditedMark row={row} load={editable ? loadRevisions : undefined} />}
            {row.meta?.command && (
              <span className="rounded-sm border px-1 text-xs font-medium text-muted-foreground">
                {t("message.command")}
              </span>
            )}
            {pinned && (
              <IconHint label={t("message.pinned")}>
                <PushPinIcon weight="fill" className="size-3 text-primary" />
              </IconHint>
            )}
            {seen}
          </MessageHeader>
        )}
        <PictureStrip pics={(row.attachments ?? []).filter(isImage)} />
        {row.attachments?.some((a) => !isImage(a)) ? (
          <ul className="flex flex-wrap gap-1.5" aria-label={t("message.attachments")}>
            {row.attachments
              .filter((a) => !isImage(a))
              .map((a) => (
                <li
                  key={a.id}
                  className="inline-flex items-center gap-1.5 rounded-md border bg-card px-2 py-1 text-xs"
                >
                  <PaperclipIcon aria-hidden="true" className="size-3 text-muted-foreground" />
                  {a.name}
                </li>
              ))}
          </ul>
        ) : null}
        <WorkTimeline row={row} working={working} stepOutputUrl={stepOutputUrl} />
        {working && !visible ? (
          <WorkingStatus
            label={friendly(row.activity ?? row.meta?.activity) ?? t("message.thinking")}
            since={isGeneric(row.activity ?? row.meta?.activity) ? row.createdAt : undefined}
          />
        ) : editor ? (
          <MessageEditor
            row={row}
            bots={bots}
            max={editMax}
            onSave={onSaveEdit}
            onCancel={onCancelEdit}
          />
        ) : (
          <>
            {continued && seen ? (
              // A follow-up message has no name line: the mark sits right after its text, centered on the last line.
              <div className="flex items-end gap-2">
                {text}
                <span className="flex h-(--chat-leading) shrink-0 items-center">{seen}</span>
              </div>
            ) : (
              text
            )}
            {poll && (
              <PollCard
                poll={poll}
                votes={row.pollVotes ?? {}}
                onVote={onVote && ((options) => onVote(row, options))}
                onClose={onClosePoll && (() => onClosePoll(row))}
              />
            )}
            {notes.length > 0 && (
              // DESIGN.md "Bot work": the run's actions fold into one summary line under the reply.
              <Disclosure
                icon={<LightningIcon />}
                label={t("message.actionCount", { count: notes.length })}
              >
                <ul
                  aria-label={t("message.actions")}
                  className="mt-1 list-disc space-y-0.5 pl-5 marker:text-muted-foreground"
                >
                  {notes.map((n, i) => (
                    <li key={i}>{n}</li>
                  ))}
                </ul>
              </Disclosure>
            )}
            {row.meta?.command?.output && (
              // What a plugin answered to a `/tool`: outside content, apart from the bot's own words.
              <Disclosure icon={<LightningIcon />} label={row.meta.command.output.title}>
                <pre className="mt-1 max-h-72 overflow-auto rounded-md bg-muted px-3 py-2 text-xs whitespace-pre-wrap">
                  {row.meta.command.output.text}
                </pre>
              </Disclosure>
            )}
            {working && (
              <WorkingStatus
                label={friendly(row.activity) ?? t("message.working")}
                since={isGeneric(row.activity) ? row.createdAt : undefined}
              />
            )}
          </>
        )}
        {row.status === "failed" && (
          <p role="alert" className="text-xs font-medium text-destructive">
            {t("message.failed")}
          </p>
        )}
        {row.status === "failed" && row.meta?.error === "not_installed" && row.meta.engine && (
          <Link
            to="/studio/$tab"
            params={{ tab: "accounts" }}
            search={{ engine: row.meta.engine }}
            className="w-fit text-xs text-primary hover:underline"
          >
            {t("message.setUpEngine")}
          </Link>
        )}
        {row.status === "interrupted" && (
          <p role="alert" className="text-xs font-medium text-destructive">
            {t("message.interrupted")}
          </p>
        )}
        {row.status === "cancelled" && (
          <p className="text-xs italic text-muted-foreground">{t("message.stopped")}</p>
        )}
        {row.meta?.stop && (
          <p className="text-xs text-muted-foreground">{stopLine(row.meta.stop)}</p>
        )}
        {row.queue && (
          <QueueState
            state={row.queue}
            {...(row.waits ? { waits: row.waits } : {})}
            {...(onQueue && !readOnly
              ? { onAct: (action: QueueAction) => onQueue(row, action) }
              : {})}
          />
        )}
        {computers.map((vm) => (
          <VmCard
            key={vm.id}
            vm={vm}
            botName={author.bot?.name}
            working={working}
            steps={row.computerSteps?.filter((x) => x.vmId === vm.id)}
          />
        ))}
        {row.meta?.discussion && (
          <Link
            to="/rooms"
            search={{ id: row.meta.discussion.id }}
            className="w-fit text-xs text-primary hover:underline"
          >
            {t("message.openRoom", { title: row.meta.discussion.title })}
          </Link>
        )}
        {made.length > 0 && (
          <ul className="flex flex-wrap gap-2" aria-label={t("message.createdByBot")}>
            {made.map((r) => (
              <li key={`${r.kind}-${r.id}`}>
                {r.kind === "bot" ? (
                  <Link
                    to="/chat/{-$chatId}"
                    params={{ chatId: "new" }}
                    search={{ bot: r.id }}
                    className="flex items-center gap-2.5 rounded-lg border bg-card py-2 pr-3 pl-2 text-xs hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    <BotAvatar bot={{ id: r.id, avatar: r.avatar ?? null }} size={32} square />
                    <span className="min-w-0">
                      <span className="block truncate font-medium text-foreground">{r.text}</span>
                      <span className="block text-muted-foreground">{t("message.newBot")}</span>
                    </span>
                  </Link>
                ) : (
                  <Link
                    to="/teams"
                    className="flex items-center gap-2.5 rounded-lg border bg-card py-2 pr-3 pl-2 text-xs hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-primary/15 text-primary">
                      <UsersIcon aria-hidden="true" className="size-4" />
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate font-medium text-foreground">{r.text}</span>
                      <span className="block text-muted-foreground">
                        {r.created === false ? t("message.teamUpdated") : t("message.newTeam")}
                      </span>
                    </span>
                  </Link>
                )}
              </li>
            ))}
          </ul>
        )}
        {handoffs.length > 0 && (
          <ul className="flex flex-col gap-0.5" aria-label={t("message.handedWork")}>
            {handoffs.map((r) => (
              <HandoffReceipt key={`${r.kind}-${r.id}`} r={r} />
            ))}
          </ul>
        )}
        {receipts.length > 0 && (
          <ul
            className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground"
            aria-label={t("message.saved")}
          >
            {folded.map((g) => (
              <li key={g.key}>
                <ReceiptGroupChip group={g} />
              </li>
            ))}
            {single.map((r) => (
              <li key={`${r.kind}-${r.id}`} className="flex items-center gap-1" title={r.text}>
                {r.kind === "agenda" ? (
                  <Link
                    to="/agenda"
                    search={{ item: r.id }}
                    className="flex items-center gap-1 hover:text-foreground hover:underline"
                  >
                    <CalendarPlusIcon aria-hidden="true" className="size-3.5" />
                    {r.created === false
                      ? t("receipt.updated", { title: r.text })
                      : t("receipt.added", { title: r.text })}
                  </Link>
                ) : r.kind === "task" ? (
                  <Link
                    to="/tasks/$taskId"
                    params={{ taskId: r.id }}
                    className="flex items-center gap-1 hover:text-foreground hover:underline"
                  >
                    <ListChecksIcon aria-hidden="true" className="size-3.5" />
                    {r.created === false
                      ? t("receipt.updated", { title: r.text })
                      : t("receipt.added", { title: r.text })}
                  </Link>
                ) : r.kind === "artifact" ? (
                  <Link
                    to="/artifacts/$artifactId"
                    params={{ artifactId: r.id }}
                    onClick={(e) => {
                      // A plain click opens the side pane; modified clicks (new tab, new window) keep the link.
                      if (
                        !onOpenArtifact ||
                        e.metaKey ||
                        e.ctrlKey ||
                        e.shiftKey ||
                        e.altKey ||
                        e.button !== 0
                      )
                        return;
                      e.preventDefault();
                      onOpenArtifact(r.id);
                    }}
                    className="flex items-center gap-1 hover:text-foreground hover:underline"
                  >
                    <FileArchiveIcon aria-hidden="true" className="size-3.5" />
                    {t("receipt.published", { title: r.text })}
                  </Link>
                ) : r.kind === "playground" ? (
                  <Link
                    to="/playground/$id"
                    params={{ id: r.id }}
                    className="flex items-center gap-1 hover:text-foreground hover:underline"
                  >
                    <CodeIcon aria-hidden="true" className="size-3.5" />
                    {r.created === false
                      ? t("receipt.ranOrChanged", { title: r.text })
                      : t("receipt.created", { title: r.text })}
                  </Link>
                ) : r.kind === "app" ? (
                  <Link
                    to="/apps/$ref"
                    params={{ ref: r.id }}
                    className="flex items-center gap-1 hover:text-foreground hover:underline"
                  >
                    <AppWindowIcon aria-hidden="true" className="size-3.5" />
                    {t("receipt.publishedApp", { title: r.text })}
                  </Link>
                ) : r.kind === "memory" ? (
                  <>
                    <Link
                      to="/memory/$slug"
                      params={{ slug: r.id }}
                      className="flex items-center gap-1 hover:text-foreground hover:underline"
                    >
                      <BrainIcon aria-hidden="true" className="size-3.5" />
                      {r.created === false
                        ? t("receipt.updatedMemory", { title: r.text })
                        : t("receipt.addedToMemory", { title: r.text })}
                    </Link>
                    {!readOnly && <ReceiptUndo receipt={r} />}
                  </>
                ) : r.kind === "skill" ? (
                  <SkillReceipt receipt={r} readOnly={Boolean(readOnly)} />
                ) : r.kind === "discussion" ? (
                  <Link
                    to="/rooms"
                    search={{ id: r.id }}
                    className="flex items-center gap-1 hover:text-foreground hover:underline"
                  >
                    <UsersIcon aria-hidden="true" className="size-3.5" />“{r.text}”
                  </Link>
                ) : (
                  // Receipts of older messages: notes and procedures are memory items now, so they read the same way.
                  <>
                    <BrainIcon aria-hidden="true" className="size-3.5" />
                    {savedLine(r)}
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
        {row.role === "assistant" && saved && <UsedNotes row={row} />}
        {row.role === "assistant" && saved && <Sources row={row} />}
        {row.reactions?.some((r) => r.count > 0) && (
          <div
            role="group"
            aria-label={t("message.reactions")}
            className="flex flex-wrap items-center gap-1"
          >
            {row.reactions
              .filter((r) => r.count > 0)
              .map((r) => (
                // No hint: it shows the emoji and its count.
                <button
                  key={r.emoji}
                  type="button"
                  aria-pressed={r.mine}
                  aria-label={t(r.mine ? "message.reactionMine" : "message.reaction", {
                    emoji: r.emoji,
                    total: r.count,
                  })}
                  onClick={() => onReact(row, r.emoji)}
                  className={cn(
                    "inline-flex h-6 items-center gap-1 rounded-full border px-2 text-xs transition-colors focus-visible:outline-2 focus-visible:outline-ring",
                    r.mine
                      ? "border-primary bg-accent text-foreground"
                      : "bg-muted/50 hover:border-foreground/30",
                  )}
                >
                  <span>{r.emoji}</span>
                  <span className="font-medium tabular-nums">{r.count}</span>
                </button>
              ))}
            {saved && <ReactionPicker placement="chips" onReact={(e) => onReact(row, e)} />}
          </div>
        )}
        {!inThread && replies > 0 && (
          <button
            type="button"
            onClick={() => onReply(row)}
            className="group/thread -ml-1 flex w-fit items-center gap-2 rounded-md border border-transparent px-1 py-0.5 text-xs hover:border-border hover:bg-card"
          >
            <span className="font-semibold text-primary group-hover/thread:underline">
              {t("message.replies", { count: replies })}
            </span>
            <span className="text-muted-foreground">{t("message.viewThread")}</span>
          </button>
        )}
        {continued && row.editedAt && (
          <EditedMark row={row} load={editable ? loadRevisions : undefined} />
        )}
      </MessageContent>
    </Message>
  );
});
