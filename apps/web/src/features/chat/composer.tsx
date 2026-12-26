import { Alert } from "@g4rcez/components/alert";
import { looksSecret } from "@zetta/core/secrets";
import type { EditorView } from "@codemirror/view";
import { uuidv7 } from "@zetta/core/uuid";
import { Link } from "@tanstack/react-router";
import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
} from "react";
import {
  ArrowBendUpLeftIcon,
  ArrowUpIcon,
  AtIcon,
  TextBIcon,
  BrainIcon,
  ChartBarHorizontalIcon,
  CodeIcon,
  EyeIcon,
  FolderOpenIcon,
  LightningIcon,
  TextItalicIcon,
  LinkIcon,
  CircleNotchIcon,
  PaperclipIcon,
  TerminalIcon,
  SquareIcon,
  XIcon,
} from "@phosphor-icons/react";

import {
  Attachment,
  AttachmentAction,
  AttachmentActions,
  AttachmentContent,
  AttachmentGroup,
  AttachmentMedia,
  AttachmentTitle,
} from "@zetta/ui/components/attachment";
import { InputGroup, InputGroupAddon, InputGroupButton } from "@zetta/ui/components/input-group";
import { withTranscript } from "./audio";
import { MicButton } from "./microphone";
import { VoiceButton, type VoiceControl } from "../voice/voice-panel";
import { ActionHint } from "@/components/action-hint";
import {
  NEW_POLL,
  PollDraftEditor,
  pollDraftReady,
  pollOptionsOf,
  type PollDraft,
  type PollMode,
} from "./poll-draft";
import { Button, Dropdown, Separator } from "@/components/ui";
import { keepPreviousData, useQueries, useQuery } from "@tanstack/react-query";
import { LoadMore } from "@/components/load-more";
import { cn } from "@zetta/ui/lib/utils";

import { ImageViewer } from "./attachment-image";
import {
  DOCUMENT_MAX_BYTES,
  IMAGE_MAX_BYTES,
  isDocumentFile,
  listFiles,
  uploadAttachment,
  uploadDocument,
  uploadImage,
  type Attachment as Attached,
  type Bot,
  type FileEntry,
} from "./chat-client";
import { compactImage } from "../shared/compact-image";
import { matchTrigger } from "./triggers";
import { MentionPopup, useMention, type MentionScope } from "./mention";
import {
  CHAT_COMMANDS,
  readCommand,
  type CommandDef,
  type CommandName,
  type CommandPlace,
} from "@zetta/core/chat-commands";
import { CaretPopup } from "@/components/editor/caret-popup";
import { chatQueries } from "./chat-queries";
import { memoryQueries } from "../memory/memory-api";
import { BotAvatar } from "@/components/bot-avatar";
import { Editor } from "@/components/editor/editor";
import { BotIdentity, BotsContext } from "@/components/bot-identity";
import { Response } from "./response";
import { Trans, useTranslation } from "@/i18n";

export type Outgoing = {
  text: string;
  attachmentIds: string[];
  fileRefs: string[];
  memoryIds?: string[];
  /** Skills picked with `/`; `botId` is the bot that owns the skill (in a room, the one that uses it). */
  skills?: { botId: string; name: string }[];
  /** The message is a poll: `text` is its question. */
  poll?: { options: string[]; mode: PollMode };
  /** The message is a `/command`: the screen runs it (no model) instead of sending it to the bot. */
  command?: CommandName;
};
/** A skill of a bot that the person can pick with `/`: the bot uses it for this message. */
type SkillItem = { botId: string; name: string; description: string };
/** What `/` picked: a memory item or a skill. Both count toward MAX_PICKED. */
type Picked = { kind: "memory"; item: MemoryItem } | ({ kind: "skill" } & SkillItem);
/** A row of the `/` list, in the order the arrow keys walk it. */
type Candidate = Picked | { kind: "command"; def: CommandDef };
/** Rows sit in groups under a heading: the commands, then one group per bot's skills, then the memory. */
const groupOf = (c: Candidate) =>
  c.kind === "skill" ? c.botId : c.kind === "memory" ? "memory" : "command";
const keyOf = (c: Candidate) =>
  c.kind === "memory" ? c.item.id : c.kind === "skill" ? `${c.botId}/${c.name}` : `/${c.def.name}`;
const titleOf = (c: Candidate) =>
  c.kind === "memory" ? c.item.title : c.kind === "skill" ? c.name : `/${c.def.name}`;
/** The arrows may walk past the bottom of the list: the highlighted row stays in sight. */
const keepInView = (el: HTMLLIElement | null) => el?.scrollIntoView?.({ block: "nearest" });
/**
 * The skills of `bots` for the `/` list: the first page of each, and the server's search for a bot that has more than one page.
 * Undefined until every bot has answered; a bot that fails (or has no skills) just adds none.
 */
function useSkillOptions(bots: readonly string[], query: string, open: boolean) {
  const q = query.slice(0, 100);
  const first = useQueries({
    queries: bots.map((id) => ({ ...chatQueries.skills(id), enabled: open, retry: false })),
  });
  const found = useQueries({
    queries: bots.map((id, i) => ({
      ...chatQueries.skills(id, q),
      enabled: open && q !== "" && Boolean(first[i]?.data?.nextCursor),
      placeholderData: keepPreviousData,
      retry: false,
    })),
  });
  if (!bots.length || first.some((r) => !r.data && !r.isError)) return undefined;
  return bots.flatMap((botId, i) => {
    const all = first[i]?.data;
    const page = all?.nextCursor ? (found[i]?.data ?? all) : all;
    return (page?.items ?? []).map((k): SkillItem => ({ botId, ...k }));
  });
}
/**
 * The memory for the `/` list: the first of it as the server orders it (procedures, then the most important), and the server's search by
 * title and tag when there is more than that. `items` is undefined until the first answer; `empty` when the person has no memory.
 */
function useMemoryOptions(query: string, open: boolean) {
  const q = query.slice(0, 100);
  const params = (label: string) => ({
    access: "all",
    status: "current,stale",
    sort: "picker",
    label,
    // Room for the ones already picked, which the list leaves out.
    limit: MEMORY_SHOWN + MAX_PICKED,
  });
  const first = useQuery({ ...memoryQueries.candidates(params("")), enabled: open, retry: false });
  const found = useQuery({
    ...memoryQueries.candidates(params(q)),
    enabled: open && q !== "" && Boolean(first.data?.nextCursor),
    placeholderData: keepPreviousData,
    retry: false,
  });
  const page = first.data?.nextCursor && q !== "" ? (found.data ?? first.data) : first.data;
  return {
    items: page?.items as MemoryItem[] | undefined,
    empty: first.data?.items.length === 0,
    error: first.error ?? found.error,
  };
}
/** The command a text is, for a screen that runs commands there. */
const commandIn = (text: string, place: CommandPlace | undefined) => {
  const read = place ? readCommand(text) : undefined;
  return read && read.def.places.includes(place!) ? read : undefined;
};

/**
 * What each command takes and does, in the language shown. The command words and the typed examples are protocol: they stay as
 * `@zetta/core/chat-commands` writes them.
 */
const COMMAND_KEYS = {
  task: { usage: "commands.task.usage", help: "commands.task.help" },
  delegate: { usage: "commands.delegate.usage", help: "commands.delegate.help" },
  tasks: { usage: undefined, help: "commands.tasks.help" },
  done: { usage: "commands.done.usage", help: "commands.done.help" },
  remind: { usage: "commands.remind.usage", help: "commands.remind.help" },
  agenda: { usage: undefined, help: "commands.agenda.help" },
  routine: { usage: "commands.routine.usage", help: "commands.routine.help" },
  routines: { usage: undefined, help: "commands.routines.help" },
  memory: { usage: "commands.memory.usage", help: "commands.memory.help" },
  poll: { usage: "commands.poll.usage", help: "commands.poll.help" },
  goal: { usage: "commands.goal.usage", help: "commands.goal.help" },
  tool: { usage: "commands.tool.usage", help: "commands.tool.help" },
  newbot: { usage: "commands.newbot.usage", help: "commands.newbot.help" },
  newroom: { usage: "commands.newroom.usage", help: "commands.newroom.help" },
  stop: { usage: undefined, help: "commands.stop.help" },
  "wrap-up": { usage: undefined, help: "commands.wrapUp.help" },
  wait: { usage: undefined, help: "commands.wait.help" },
} as const satisfies Record<CommandName, { usage: string | undefined; help: string }>;

/** The brackets the `usage` messages ask for. */
const ANGLES = { lt: "<", gt: ">" };

function CommandCode({ text }: { text: string }) {
  return <code>{text}</code>;
}

/** While a command is being typed: what it takes. */
function CommandHint({ text, place }: { text: string; place: CommandPlace }) {
  const { t } = useTranslation(["chat"]);
  const read = commandIn(text, place);
  if (!read?.def.usage) return null;
  const { usage, help } = COMMAND_KEYS[read.def.name];
  const room = place === "room";
  const takes = usage ? t(usage, ANGLES) : read.def.usage;
  const typed = `/${read.def.name} ${room ? "@Bot " : ""}${takes}`;
  const example = room ? read.def.example.replace(/^\/\S+/, "$& @Bot") : read.def.example;
  return (
    <p aria-live="polite" className="mb-1 px-1 text-xs text-pretty text-muted-foreground">
      <Trans
        t={t}
        i18nKey={room && !read.bot ? "commands.hintNameBot" : "commands.hint"}
        values={{ help: t(help) }}
        components={{
          usage: <CommandCode text={typed} />,
          example: <CommandCode text={example} />,
        }}
      />
    </p>
  );
}
const sameSkill = (a: SkillItem, b: SkillItem) => a.botId === b.botId && a.name === b.name;
/** A memory item the person can pick with `/`: the bot follows it for this message. */
type MemoryItem = {
  id: string;
  title: string;
  howto: string;
  tags: string[];
  status: string;
  score: number;
};
const PICTURES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const MAX_ATTACHMENTS = 5;
const MAX_PICKED = 5;
/** How many memory items the `/` list shows. */
const MEMORY_SHOWN = 6;
/** A picture the person picked: shown at once from the local file, kept until the message is sent. */
type Staged = { key: string; name: string; preview: string; id?: string; uploading: boolean };

function Tool({
  label,
  pressed,
  onClick,
  children,
}: {
  label: string;
  pressed?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <ActionHint label={label}>
      <InputGroupButton
        size="icon-xs"
        aria-label={label}
        aria-pressed={pressed}
        className={cn(pressed && "bg-muted text-foreground")}
        onClick={onClick}
      >
        {children}
      </InputGroupButton>
    </ActionHint>
  );
}

/** Slack-style message box: formatting row, attachments, @mentions, Enter to send, Shift+Enter for a new line. */
export function Composer({
  value,
  onChange,
  placeholder,
  bots,
  busy,
  disabled,
  conversationId,
  onSubmit,
  onStop,
  onError,
  autoFocus,
  focusToken,
  minimal,
  memory,
  commands,
  skillBots = [],
  replyTo,
  onEditLast,
  polls = false,
  voice,
  mentionScope,
  incomingFiles,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  /** The bots the screen holds (names in the preview and on the `/` list); `@` finds the others, unless `mentionScope` is `given`. */
  bots: Bot[];
  mentionScope?: MentionScope | undefined;
  busy: boolean;
  disabled?: boolean;
  conversationId?: string | undefined;
  onSubmit: (out: Outgoing) => Promise<boolean> | boolean;
  onStop?: () => void;
  onError: (e: unknown) => void;
  autoFocus?: boolean;
  /** Moves the caret into the box (at the end of its text) each time this number changes. */
  focusToken?: number | undefined;
  /** Turn on the `/` picker: only for screens whose submit forwards `memoryIds`. */
  memory?: boolean;
  /** Where `/commands` run from this box (a chat with one bot, or a room). Only for screens whose submit handles `command`. */
  commands?: CommandPlace | undefined;
  /** Bots whose skills the `/` picker lists (the chat's bot; in a room, its members). Needs `memory`, since both share the picker. */
  skillBots?: readonly string[];
  /** Text only: no attachments, server files or @mentions (the setup interview). */ minimal?: boolean;
  /** The message the next send replies to in this channel (not a thread): shown as a chip, and the cursor moves into the box when it changes. */
  replyTo?:
    | { id: string; name: string; excerpt: string; selection?: boolean; onCancel: () => void }
    | undefined;
  /** The Up arrow in an empty box edits the person's last message. Without it the arrow does nothing special. */
  onEditLast?: (() => void) | undefined;
  /** Offer the poll tool: the box's text becomes the question and the person writes the options. Only for screens whose submit forwards `poll`. */
  polls?: boolean;
  /** Files handed to the box from outside (Share to Zetta): attached once, as if the person had picked them. */
  incomingFiles?: File[] | undefined;
  /** The Voice button next to the microphone. Only a plain chat with a bot, and only when voice is set up. */
  voice?: VoiceControl | undefined;
}) {
  const { t } = useTranslation(["chat"]);
  const usageOf = (def: CommandDef) => {
    const key = COMMAND_KEYS[def.name].usage;
    return key ? t(key, ANGLES) : def.usage;
  };
  const detailOf = (c: Candidate) =>
    c.kind === "memory"
      ? c.item.howto
      : c.kind === "skill"
        ? c.description
        : t(COMMAND_KEYS[c.def.name].help);
  const input = useRef<EditorView>(null);
  const file = useRef<HTMLInputElement>(null);
  const latestValue = useRef(value);
  latestValue.current = value;
  const [attached, setAttached] = useState<Attached[]>([]);
  const [staged, setStaged] = useState<Staged[]>([]);
  /** Batches with a file that is not an image, still being read or uploaded. An image shows its own state in `staged`. */
  const [uploads, setUploads] = useState(0);
  const [viewing, setViewing] = useState<number>();
  const [dragging, setDragging] = useState(false);
  // The text the person was warned about. Sending the same text again goes through, so the warning never blocks, it only asks once.
  const [flagged, setFlagged] = useState<string>();
  const secretWarning = flagged !== undefined && flagged === value.trim();
  const previews = useRef(new Set<string>());
  useEffect(() => () => previews.current.forEach((u) => URL.revokeObjectURL(u)), []);
  const replyId = replyTo?.id;
  useEffect(() => {
    if (replyId) input.current?.focus();
  }, [replyId]);
  useEffect(() => {
    if (focusToken) input.current?.focus();
  }, [focusToken]);
  const [fileRefs, setFileRefs] = useState<string[]>([]);
  const [poll, setPoll] = useState<PollDraft>();
  const [picker, setPicker] = useState<{
    path: string;
    entries: FileEntry[];
    nextCursor: string | null;
  }>();
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  // A minimal box (the setup interview) offers no bot: only the ones given, and it is given none.
  const mention = useMention({
    bots,
    scope: minimal ? "given" : mentionScope,
    viewRef: input,
    onError,
  });
  const botsById = useMemo(() => new Map(bots.map((b) => [b.id, b])), [bots]);
  const [slash, setSlash] = useState<{ query: string; at: number; index: number }>();
  const [chosen, setChosen] = useState<Picked[]>([]);
  const query = slash?.query.toLowerCase() ?? "";
  const memoryLib = useMemoryOptions(query, Boolean(memory && slash) && chosen.length < MAX_PICKED);
  const library = slash ? memoryLib.items : undefined;
  const memoryError = memoryLib.error;
  useEffect(() => {
    if (memoryError) onError(memoryError);
    // `onError` is the screen's own function and changes on every render: only a new failure is reported.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memoryError]);
  const skillLib = useSkillOptions(
    skillBots,
    query,
    Boolean(memory && slash) && chosen.length < MAX_PICKED,
  );
  const skillCandidates: Candidate[] =
    slash && skillLib
      ? skillLib
          .filter(
            (k) =>
              !chosen.some((c) => c.kind === "skill" && sameSkill(c, k)) &&
              `${k.name} ${k.description}`.toLowerCase().includes(query),
          )
          .slice(0, 6)
          .map((k) => ({ kind: "skill", ...k }))
      : [];
  const memoryCandidates: Candidate[] =
    slash && library
      ? library
          .filter(
            (i) =>
              !chosen.some((c) => c.kind === "memory" && c.item.id === i.id) &&
              `${i.title} ${i.tags.join(" ")}`.toLowerCase().includes(query),
          )
          .slice(0, MEMORY_SHOWN)
          .map((item) => ({ kind: "memory", item }))
      : [];
  // A command is the whole message, so they are offered only when the `/` starts it.
  const commandCandidates: Candidate[] =
    slash && commands && !value.slice(0, slash.at).trim()
      ? CHAT_COMMANDS.filter(
          (c) =>
            c.places.includes(commands) &&
            (c.runner === "server" || busy) &&
            c.name.startsWith(query),
        ).map((def) => ({ kind: "command", def }))
      : [];
  const candidates = [...commandCandidates, ...skillCandidates, ...memoryCandidates];
  const pictures = staged.filter((x) => x.id);
  const total = attached.length + staged.length;
  const canSend =
    // A poll needs its question (the text) and 2 or more different options.
    (poll
      ? !!value.trim() && pollDraftReady(poll)
      : !!value.trim() || attached.length > 0 || pictures.length > 0) &&
    !staged.some((x) => x.uploading) &&
    uploads === 0 &&
    !disabled;

  function dropStaged(key: string) {
    setStaged((l) =>
      l.filter((x) => {
        if (x.key === key) {
          URL.revokeObjectURL(x.preview);
          previews.current.delete(x.preview);
        }
        return x.key !== key;
      }),
    );
  }
  async function addFiles(picked: File[]) {
    if (picked.every((f) => f.type.startsWith("image/"))) return attachFiles(picked);
    setUploads((n) => n + 1);
    try {
      await attachFiles(picked);
    } finally {
      setUploads((n) => n - 1);
    }
  }
  async function attachFiles(picked: File[]) {
    // A pasted or dropped File can be a lazy reference that the browser invalidates after the
    // event (NotReadableError). Start every read now, in the event tick, and work on the copies.
    let files: File[];
    try {
      files = await Promise.all(
        picked.map(async (f) => new File([await f.arrayBuffer()], f.name, { type: f.type })),
      );
    } catch {
      onError(new Error(t("composer.unreadableFile")));
      return;
    }
    let room = MAX_ATTACHMENTS - total - fileRefs.length;
    for (const f of files) {
      if (room <= 0) {
        onError(new Error(t("composer.tooManyFiles", { max: MAX_ATTACHMENTS })));
        return;
      }
      if (f.type.startsWith("image/")) {
        if (!PICTURES.includes(f.type)) {
          onError(new Error(t("composer.imageType")));
          continue;
        }
        room--;
        const key = uuidv7(),
          preview = URL.createObjectURL(f);
        previews.current.add(preview);
        setStaged((l) => [
          ...l,
          { key, name: f.name || t("composer.image"), preview, uploading: true },
        ]);
        try {
          const small = await compactImage(f);
          // Checked after compacting, so a large photo that shrinks below the limit is accepted.
          if (small.size > IMAGE_MAX_BYTES) throw new Error(t("composer.imageTooBig"));
          const att = await uploadImage(small, conversationId);
          setStaged((l) =>
            l.map((x) => (x.key === key ? { ...x, id: att.id, uploading: false } : x)),
          );
        } catch (x) {
          dropStaged(key);
          onError(x);
        }
      } else if (isDocumentFile(f)) {
        // A PDF, an Office file or a table: the server reads its text, so the bot sees words instead of bytes.
        if (f.size > DOCUMENT_MAX_BYTES) {
          onError(new Error(t("composer.fileTooBig", { name: f.name })));
          continue;
        }
        room--;
        try {
          const att = await uploadDocument(f, conversationId);
          setAttached((a) => [...a, att]);
          if (att.note) onError(new Error(t("composer.headsUp", { name: f.name, note: att.note })));
        } catch (x) {
          onError(x);
        }
      } else {
        room--;
        try {
          const att = await uploadAttachment(f.name, await f.text(), conversationId);
          setAttached((a) => [...a, att]);
        } catch (x) {
          onError(x);
        }
      }
    }
  }
  // Each list handed in is attached once, also when React runs the effect twice in development.
  const takenFiles = useRef<File[]>(undefined);
  useEffect(() => {
    if (!incomingFiles?.length || takenFiles.current === incomingFiles) return;
    takenFiles.current = incomingFiles;
    void addFiles(incomingFiles);
    // `addFiles` is new on every render; only a new list is news.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incomingFiles]);
  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer.types).includes("Files");
  function onPaste(e: ClipboardEvent) {
    const pics = Array.from(e.clipboardData?.files ?? []).filter((f) =>
      f.type.startsWith("image/"),
    );
    if (!pics.length) return;
    if (!e.clipboardData?.getData("text/plain")) e.preventDefault();
    void addFiles(pics);
  }

  function wrap(before: string, after = before) {
    const view = input.current;
    if (!view) return;
    const { from, to } = view.state.selection.main,
      picked = view.state.sliceDoc(from, to) || t("composer.formatPlaceholder");
    view.dispatch({
      changes: { from, to, insert: before + picked + after },
      selection: { anchor: from + before.length, head: from + before.length + picked.length },
    });
    view.focus();
  }
  function trackMention(text: string, caret: number) {
    mention.track(text, caret);
    const s = memory || commands ? matchTrigger(text, caret, "/") : undefined;
    setSlash(s ? { ...s, index: 0 } : undefined);
  }
  function openPicker() {
    const view = input.current;
    if (!view) return;
    const { from, to } = view.state.selection.main,
      pad = from > 0 && !/\s/.test(view.state.sliceDoc(from - 1, from)) ? " " : "";
    // The editor reports the new caret, and `trackMention` opens the list from it.
    view.dispatch({
      changes: { from, to, insert: `${pad}/` },
      selection: { anchor: from + pad.length + 1 },
    });
    view.focus();
  }
  function pickItem(i: Candidate) {
    if (!slash) return;
    const view = input.current;
    if (!view) return;
    const end = slash.at + 1 + slash.query.length;
    if (i.kind === "command") {
      // A command stays in the text, ready for what it takes.
      const insert = `/${i.def.name} `;
      view.dispatch({
        changes: { from: slash.at, to: end, insert },
        selection: { anchor: slash.at + insert.length },
      });
      setSlash(undefined);
      view.focus();
      return;
    }
    view.dispatch({
      changes: { from: slash.at, to: end + (view.state.sliceDoc(end, end + 1) === " " ? 1 : 0) },
      selection: { anchor: slash.at },
    });
    setChosen((l) => (l.length < MAX_PICKED ? [...l, i] : l));
    setSlash(undefined);
    view.focus();
  }
  const memoryPicks = chosen.filter((c) => c.kind === "memory");
  const skillPicks = chosen.filter((c) => c.kind === "skill");
  async function submit(e?: FormEvent) {
    e?.preventDefault();
    if (!canSend) return;
    if (looksSecret(value) && flagged !== value.trim()) {
      setFlagged(value.trim());
      return;
    }
    const read = commandIn(value, commands);
    // The web's own commands (/stop...) go as plain text: the screen acts on them itself.
    const command = read?.def.runner === "server" ? read.def.name : undefined;
    if (command && (attached.length || staged.length || fileRefs.length || chosen.length || poll)) {
      onError(new Error(t("composer.commandIsText")));
      return;
    }
    const ok = await onSubmit({
      ...(command ? { command } : {}),
      text: value.trim(),
      attachmentIds: [...attached.map((a) => a.id), ...pictures.map((x) => x.id!)],
      fileRefs,
      ...(memoryPicks.length ? { memoryIds: memoryPicks.map((c) => c.item.id) } : {}),
      ...(skillPicks.length
        ? { skills: skillPicks.map((c) => ({ botId: c.botId, name: c.name })) }
        : {}),
      ...(poll ? { poll: { options: pollOptionsOf(poll), mode: poll.mode } } : {}),
    });
    if (ok) {
      setPoll(undefined);
      setChosen([]);
      setAttached([]);
      setFileRefs([]);
      setPreviewing(false);
      staged.forEach((x) => {
        URL.revokeObjectURL(x.preview);
        previews.current.delete(x.preview);
      });
      setStaged([]);
    }
  }
  function onKeyDown(e: KeyboardEvent) {
    // Enter on a finished command runs it: a skill or memory item that happens to match must not take the key.
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && slash && commands) {
      const typed = commandIn(input.current?.state.doc.toString() ?? value, commands);
      if (typed && (typed.rest || !typed.def.usage)) {
        e.preventDefault();
        setSlash(undefined);
        void submit();
        return;
      }
    }
    if (slash && candidates.length) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const d = e.key === "ArrowDown" ? 1 : -1;
        setSlash({
          ...slash,
          index: (slash.index + d + candidates.length) % candidates.length,
        });
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        pickItem(candidates[slash.index]!);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setSlash(undefined);
        return;
      }
    }
    if (mention.onKeyDown(e)) return;
    if (
      e.key === "ArrowUp" &&
      onEditLast &&
      !e.shiftKey &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.isComposing &&
      !latestValue.current.trim() &&
      !attached.length &&
      !staged.length &&
      !fileRefs.length &&
      !poll
    ) {
      e.preventDefault();
      onEditLast();
    } else if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      void submit();
    } else if (e.key === "Escape") {
      if (picker) setPicker(undefined);
      else if (previewing) setPreviewing(false);
      else if (replyTo) replyTo.onCancel();
      else input.current?.contentDOM.blur();
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "b") {
      e.preventDefault();
      wrap("**");
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "i") {
      e.preventDefault();
      wrap("_");
    }
  }
  const openFiles = (path: string) =>
    void listFiles(path).then(
      (page) => setPicker({ path, entries: page.items, nextCursor: page.nextCursor }),
      onError,
    );
  function moreFiles() {
    if (!picker?.nextCursor || loadingFiles) return;
    const { path, nextCursor } = picker;
    setLoadingFiles(true);
    void listFiles(path, nextCursor)
      .then(
        (page) =>
          // Only for the folder it was asked for: the person may have opened another or closed the list.
          setPicker((now) =>
            now?.path === path && now.nextCursor === nextCursor
              ? { path, entries: [...now.entries, ...page.items], nextCursor: page.nextCursor }
              : now,
          ),
        onError,
      )
      .finally(() => setLoadingFiles(false));
  }

  return (
    <form
      onSubmit={(e) => void submit(e)}
      aria-label={t("composer.form")}
      className="relative"
      onDragOver={(e) => {
        if (hasFiles(e)) {
          e.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        setDragging(false);
        void addFiles(Array.from(e.dataTransfer.files));
      }}
    >
      {secretWarning && (
        <Alert theme="warn" className="mb-2 text-xs">
          <Trans
            t={t}
            i18nKey="composer.secretWarning"
            components={{ send: <button type="submit" className="underline" /> }}
          />
        </Alert>
      )}
      {dragging && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center rounded-xl border-2 border-dashed border-primary bg-background/80 text-sm font-medium text-primary"
        >
          {t("composer.dropToAttach")}
        </div>
      )}
      {viewing !== undefined && pictures[viewing] && (
        <ImageViewer
          pics={pictures.map((x) => ({ id: x.id!, name: x.name }))}
          start={viewing}
          onClose={() => setViewing(undefined)}
        />
      )}
      {commands && !slash && <CommandHint text={value} place={commands} />}
      {slash && (commandCandidates.length > 0 || library || skillLib) && (
        <CaretPopup viewRef={input} at={slash.at} side="above">
          <ul role="listbox" aria-label={t("picker.label")} className="p-1">
            {candidates.length === 0 && (
              <li className="px-2 py-1.5 text-sm text-muted-foreground" role="presentation">
                {!skillLib?.length && memoryLib.empty
                  ? `${t("picker.nothingYet")} `
                  : t("picker.noMatch")}
                {!skillLib?.length && memoryLib.empty && (
                  <Link
                    to="/memory"
                    onMouseDown={(e) => e.preventDefault()}
                    className="underline hover:text-foreground"
                  >
                    {t("picker.createMemory")}
                  </Link>
                )}
              </li>
            )}
            {candidates.map((c, k) => (
              <Fragment key={keyOf(c)}>
                {(k === 0 || groupOf(c) !== groupOf(candidates[k - 1]!)) && (
                  <li
                    className="flex items-center justify-between px-2 py-1 text-xs font-medium text-muted-foreground"
                    role="presentation"
                  >
                    {c.kind === "memory" ? (
                      <>
                        {t("picker.memory")}
                        <Link
                          to="/memory"
                          onMouseDown={(e) => e.preventDefault()}
                          className="underline hover:text-foreground"
                        >
                          {t("picker.manage")}
                        </Link>
                      </>
                    ) : c.kind === "command" ? (
                      t("picker.commands")
                    ) : skillBots.length > 1 && botsById.get(c.botId) ? (
                      <BotIdentity bot={botsById.get(c.botId)!} size={16} />
                    ) : (
                      t("picker.skills")
                    )}
                  </li>
                )}
                <li
                  ref={k === slash.index ? keepInView : undefined}
                  role="option"
                  aria-selected={k === slash.index}
                  title={detailOf(c)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    pickItem(c);
                  }}
                  className={cn(
                    "flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm",
                    k === slash.index ? "bg-accent text-accent-foreground" : "hover:bg-muted",
                  )}
                >
                  {c.kind === "memory" ? (
                    <BrainIcon className="size-4 shrink-0" />
                  ) : c.kind === "skill" ? (
                    <LightningIcon className="size-4 shrink-0" />
                  ) : (
                    <TerminalIcon className="size-4 shrink-0" />
                  )}
                  <span className="min-w-0">
                    <span className="block truncate font-medium">
                      {titleOf(c)}
                      {c.kind === "command" && c.def.usage && (
                        <span className="ml-2 font-normal text-muted-foreground">
                          {usageOf(c.def)}
                        </span>
                      )}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {detailOf(c)}
                    </span>
                  </span>
                </li>
              </Fragment>
            ))}
          </ul>
        </CaretPopup>
      )}
      <MentionPopup mention={mention} placement="above" />
      <InputGroup className="h-auto rounded-xl border-border bg-card focus-within:border-ring focus-within:ring-1 focus-within:ring-ring">
        {poll && (
          <InputGroupAddon align="block-start" className="border-b px-3 py-2">
            <PollDraftEditor draft={poll} onChange={setPoll} onClose={() => setPoll(undefined)} />
          </InputGroupAddon>
        )}
        {replyTo && (
          <InputGroupAddon align="block-start" className="border-b px-2 py-1.5">
            <div className="flex w-full min-w-0 items-center gap-2 text-xs">
              <ArrowBendUpLeftIcon aria-hidden="true" className="size-3.5 shrink-0" />
              <span className="min-w-0 flex-1 truncate">
                <Trans
                  t={t}
                  i18nKey="composer.quoting"
                  values={{ name: replyTo.name }}
                  components={{ name: <b className="font-semibold" /> }}
                />
                <span className="text-muted-foreground">
                  {replyTo.selection ? ": " : " · "}
                  {replyTo.excerpt}
                </span>
              </span>
              <ActionHint label={t("composer.cancelQuote")}>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-label={t("composer.cancelQuote")}
                  onClick={replyTo.onCancel}
                >
                  <XIcon />
                </Button>
              </ActionHint>
            </div>
          </InputGroupAddon>
        )}
        <InputGroupAddon align="block-start" className="gap-0.5 border-b px-1.5 py-1">
          <Tool label={t("composer.bold")} onClick={() => wrap("**")}>
            <TextBIcon />
          </Tool>
          <Tool label={t("composer.italic")} onClick={() => wrap("_")}>
            <TextItalicIcon />
          </Tool>
          <Tool label={t("composer.code")} onClick={() => wrap("`")}>
            <CodeIcon />
          </Tool>
          <Tool label={t("composer.link")} onClick={() => wrap("[", "](https://)")}>
            <LinkIcon />
          </Tool>
          <Separator orientation="vertical" className="mx-1 h-4" />
          <Tool
            label={previewing ? t("composer.hidePreview") : t("composer.preview")}
            pressed={previewing}
            onClick={() => setPreviewing((p) => !p)}
          >
            <EyeIcon />
          </Tool>
        </InputGroupAddon>
        {staged.length > 0 && (
          <InputGroupAddon align="block-start" className="pb-0">
            <ul aria-label={t("composer.imagesToSend")} className="flex flex-wrap gap-2">
              {staged.map((x) => (
                <li key={x.key} className="group/thumb relative">
                  <ActionHint label={t("composer.previewFile", { name: x.name })}>
                    <button
                      type="button"
                      disabled={x.uploading}
                      aria-label={t("composer.previewFile", { name: x.name })}
                      onClick={() => setViewing(pictures.findIndex((p) => p.key === x.key))}
                      className="block size-16 cursor-zoom-in overflow-hidden rounded-lg border bg-muted outline-offset-2 focus-visible:outline-2 disabled:cursor-progress"
                    >
                      {/* No zoom: the thumbnail is a button that opens `ImageViewer`, which zooms. */}
                      <img
                        src={x.preview}
                        alt={x.name}
                        className={cn("size-full object-cover", x.uploading && "opacity-50")}
                      />
                    </button>
                  </ActionHint>
                  {x.uploading && (
                    <CircleNotchIcon
                      aria-label={t("composer.uploading")}
                      className="pointer-events-none absolute inset-0 m-auto size-5 animate-spin text-foreground"
                    />
                  )}
                  <ActionHint label={t("composer.removeFile", { name: x.name })}>
                    <button
                      type="button"
                      aria-label={t("composer.removeFile", { name: x.name })}
                      onClick={() => dropStaged(x.key)}
                      className="absolute -right-1.5 -top-1.5 flex size-5 items-center justify-center rounded-full border bg-background text-muted-foreground shadow-xs hover:text-foreground"
                    >
                      <XIcon className="size-3" />
                    </button>
                  </ActionHint>
                </li>
              ))}
            </ul>
          </InputGroupAddon>
        )}
        {uploads > 0 && (
          <InputGroupAddon align="block-start" className="pb-0">
            <p role="status" className="flex items-center gap-1.5 text-xs">
              <CircleNotchIcon aria-hidden="true" className="size-3.5 animate-spin" />
              {t("composer.uploading")}
            </p>
          </InputGroupAddon>
        )}
        {(attached.length > 0 || fileRefs.length > 0 || chosen.length > 0) && (
          <InputGroupAddon align="block-start" className="pb-0">
            <AttachmentGroup aria-label={t("composer.attachments")} className="flex-wrap">
              {attached.map((a) => (
                <Attachment key={a.id} size="sm">
                  <AttachmentMedia>
                    <PaperclipIcon />
                  </AttachmentMedia>
                  <AttachmentContent>
                    <AttachmentTitle className="max-w-40 truncate">{a.name}</AttachmentTitle>
                  </AttachmentContent>
                  <AttachmentActions>
                    <AttachmentAction
                      aria-label={t("composer.removeFile", { name: a.name })}
                      onClick={() => setAttached((l) => l.filter((x) => x.id !== a.id))}
                    >
                      <XIcon />
                    </AttachmentAction>
                  </AttachmentActions>
                </Attachment>
              ))}
              {chosen.map((c) => {
                const key = c.kind === "memory" ? c.item.id : `${c.botId}/${c.name}`;
                const title = c.kind === "memory" ? c.item.title : c.name;
                const owner =
                  c.kind === "skill" && skillBots.length > 1 ? botsById.get(c.botId) : undefined;
                return (
                  <Attachment
                    key={key}
                    size="sm"
                    title={c.kind === "memory" ? c.item.howto : c.description}
                  >
                    <AttachmentMedia>
                      {c.kind === "memory" ? <BrainIcon /> : <LightningIcon />}
                    </AttachmentMedia>
                    <AttachmentContent>
                      <AttachmentTitle className="flex max-w-40 items-center gap-1 truncate">
                        {owner && <BotAvatar bot={owner} size={14} />}
                        {title}
                      </AttachmentTitle>
                    </AttachmentContent>
                    <AttachmentActions>
                      <AttachmentAction
                        aria-label={t("composer.removeFile", { name: title })}
                        onClick={() =>
                          setChosen((l) =>
                            l.filter((x) =>
                              x.kind === "memory"
                                ? c.kind !== "memory" || x.item.id !== c.item.id
                                : c.kind !== "skill" || !sameSkill(x, c),
                            ),
                          )
                        }
                      >
                        <XIcon />
                      </AttachmentAction>
                    </AttachmentActions>
                  </Attachment>
                );
              })}
              {fileRefs.map((f) => (
                <Attachment key={f} size="sm">
                  <AttachmentMedia>
                    <FolderOpenIcon />
                  </AttachmentMedia>
                  <AttachmentContent>
                    <AttachmentTitle className="max-w-40 truncate">{f}</AttachmentTitle>
                  </AttachmentContent>
                  <AttachmentActions>
                    <AttachmentAction
                      aria-label={t("composer.removeFile", { name: f })}
                      onClick={() => setFileRefs((l) => l.filter((x) => x !== f))}
                    >
                      <XIcon />
                    </AttachmentAction>
                  </AttachmentActions>
                </Attachment>
              ))}
            </AttachmentGroup>
          </InputGroupAddon>
        )}
        {previewing ? (
          <div
            aria-label={t("composer.messagePreview")}
            className="max-h-60 w-full overflow-y-auto px-3 py-2"
          >
            {value.trim() ? (
              <BotsContext.Provider value={botsById}>
                <Response text={value} />
              </BotsContext.Provider>
            ) : (
              <p className="text-sm text-muted-foreground">{t("composer.nothingToPreview")}</p>
            )}
          </div>
        ) : (
          <Editor
            viewRef={input}
            extensions={mention.extensions}
            aria-label={t("composer.message")}
            enterKeyHint="send"
            autoFocus={autoFocus}
            value={value}
            placeholder={placeholder}
            disabled={disabled}
            className="min-h-10 w-full px-3 py-2 text-sm [--editor-max-height:40dvh]"
            onChange={onChange}
            onSelect={trackMention}
            onBlur={() => {
              mention.close();
              setSlash(undefined);
            }}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
          />
        )}
        <InputGroupAddon align="block-end" className="gap-0.5 px-1.5 pb-1.5">
          {!minimal && (
            <>
              <Tool label={t("composer.attach")} onClick={() => file.current?.click()}>
                <PaperclipIcon />
              </Tool>
              <MicButton
                // The text as it is when the words arrive, not as it was when the recording began.
                onText={(words) => onChange(withTranscript(latestValue.current, words))}
                onError={onError}
              />
              {voice && <VoiceButton {...voice} />}
              <input
                ref={file}
                type="file"
                hidden
                multiple
                accept=".txt,.md,.json,.csv,.tsv,.log,.ts,.js,.py,.pdf,.docx,.pptx,.xlsx,text/*,image/png,image/jpeg,image/webp,image/gif"
                onChange={(e) => {
                  const picked = Array.from(e.target.files ?? []);
                  e.target.value = "";
                  void addFiles(picked);
                }}
              />
              {memory && (
                <Tool label={t("composer.useMemory")} onClick={openPicker}>
                  <BrainIcon />
                </Tool>
              )}
              <Dropdown
                asChild
                open={!!picker}
                onChange={(open) => {
                  if (!open) setPicker(undefined);
                }}
                aria-label={t("composer.serverFiles")}
                trigger={
                  <ActionHint label={t("composer.serverFiles")}>
                    <InputGroupButton
                      size="icon-xs"
                      aria-label={t("composer.serverFiles")}
                      onClick={() => (picker ? setPicker(undefined) : openFiles("shared"))}
                    >
                      <FolderOpenIcon />
                    </InputGroupButton>
                  </ActionHint>
                }
              >
                <div className="w-64 max-w-[calc(100vw-4rem)] text-sm">
                  <p className="truncate px-1 pb-1 text-xs font-medium text-muted-foreground">
                    {picker?.path}
                  </p>
                  <ul className="max-h-60 overflow-y-auto">
                    {picker?.entries.map((en) => (
                      <li key={en.name}>
                        <button
                          type="button"
                          className="w-full truncate rounded px-1.5 py-1 text-left hover:bg-muted"
                          onClick={() => {
                            const p = `${picker.path}/${en.name}`;
                            if (en.kind === "dir") openFiles(p);
                            else {
                              setFileRefs((r) => [...r, p]);
                              setPicker(undefined);
                            }
                          }}
                        >
                          {en.kind === "dir" ? "📂" : "📄"} {en.name}
                        </button>
                      </li>
                    ))}
                    {picker?.entries.length === 0 && (
                      <li className="px-1.5 py-1 text-muted-foreground">
                        {t("composer.noServerFiles")}
                      </li>
                    )}
                    {picker?.nextCursor && (
                      <LoadMore as="li" hasMore loading={loadingFiles} onMore={moreFiles} />
                    )}
                  </ul>
                </div>
              </Dropdown>
              <Tool
                label={t("composer.mentionBot")}
                onClick={() => {
                  const view = input.current;
                  if (!view) return;
                  const end = view.state.doc.length,
                    pad = end && view.state.sliceDoc(end - 1, end) !== " " ? " " : "";
                  // The editor reports the new caret, and `trackMention` opens the list from it.
                  view.dispatch({
                    changes: { from: end, insert: `${pad}@` },
                    selection: { anchor: end + pad.length + 1 },
                  });
                  view.focus();
                }}
              >
                <AtIcon />
              </Tool>
              {polls && (
                <Tool
                  label={poll ? t("composer.removePoll") : t("composer.addPoll")}
                  pressed={Boolean(poll)}
                  onClick={() => setPoll((p) => (p ? undefined : NEW_POLL))}
                >
                  <ChartBarHorizontalIcon />
                </Tool>
              )}
            </>
          )}
          <span className="flex-1" />
          <span className="hidden pr-2 text-xs text-muted-foreground sm:inline">
            <Trans
              t={t}
              i18nKey="composer.newLine"
              components={{ kbd: <kbd className="font-sans font-medium" /> }}
            />
          </span>
          {busy && onStop && (
            <ActionHint label={t("composer.stop")}>
              <InputGroupButton
                size="icon-sm"
                variant="outline"
                aria-label={t("composer.stop")}
                onClick={onStop}
              >
                <SquareIcon weight="fill" />
              </InputGroupButton>
            </ActionHint>
          )}
          {/* While the bot works, a message waits and is answered with the others that wait when the reply ends. */}
          {(!busy || !onStop || canSend) && (
            <ActionHint label={busy ? t("composer.sendQueued") : t("composer.send")}>
              <InputGroupButton
                type="submit"
                size="icon-sm"
                variant="default"
                aria-label={busy ? t("composer.sendQueued") : t("composer.send")}
                disabled={!canSend}
                className="size-7 rounded-full data-disabled:bg-muted data-disabled:text-muted-foreground"
              >
                <ArrowUpIcon />
              </InputGroupButton>
            </ActionHint>
          )}
        </InputGroupAddon>
      </InputGroup>
    </form>
  );
}
