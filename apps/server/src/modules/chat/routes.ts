import { OUTPUT_STYLE_KEYS } from "@zetta/db/schema/output-styles";
import { AGENTS_STATES } from "@zetta/db/schema/preferences";
import { Elysia } from "elysia";
import { z } from "zod";
import { skillName } from "../bot-claude/profile";
import { AccessError, type createIdentityAccess } from "../identity/access";
import { OutputStyleError } from "../output-styles/service";
import { AgentsPausedError } from "../preferences/agents-state";
import {
  AttachmentError,
  DiscussionConversationError,
  BotNameError,
  FallbackError,
  ModelError,
  NotReadyError,
  OnboardingError,
  ProposalExpiredError,
  ProposalSelectionError,
  TurnBusyError,
  type ChatEvent,
  type ChatService,
} from "./service";
import { IMAGE_TYPES } from "./images";
import { AgentNotOwnedError } from "../agui/owned";
import { DocumentError } from "./extract";
import { MAX_PINS, PinLimitError } from "./pins";
import { MessageEditError } from "./message-edit";
import { MailContextError, mailContextBody } from "../mail/context";
import { QUOTE_EXCERPT, QuoteExcerptError } from "./messages";
import { MAX_LABEL, MAX_OPTIONS, MIN_OPTIONS, POLL_MODES, PollError } from "./polls";
import { interviewInput, interviewTurn } from "./bot-interview";
import { decisionConfigSchema } from "./routing";
import { commandBody, CommandError } from "./commands";
import { FileAccessError, type FileStore } from "./files";
import { pageArray, pageQuery } from "../pagination";
import { BOT_ORDERS, BOT_SEARCHES } from "./bot-list";
import {
  CHAT_SEARCH_LIMIT_MAX,
  CONTEXT_BYTES_MAX,
  CONTEXT_BYTES_MIN,
  SUMMARY_CHARS_MAX,
  SUMMARY_CHARS_MIN,
  SUMMARY_GAP_MAX,
  SUMMARY_GAP_MIN,
  SUMMARY_MODES,
} from "./context";
import { createUIMessageStreamResponse } from "ai";
import { toUIMessageStream } from "./ui-stream";
import { accessFail, createGuardedRoute, fail, out, rejectUntrustedOrigin } from "../http-response";
import { envNumber } from "../env-number";
import { AVATAR_REF } from "@zetta/core/avatar";
import { PAGE_LIMIT_MAX } from "@zetta/core/page";
import { SPEECH_NAME_PATTERN } from "@zetta/core/speech";
import { avatarOut } from "../avatars/out";
import { AvatarRefError, resolveAvatar, type AvatarStore } from "../avatars/store";

export type ChatServices = {
  access: ReturnType<typeof createIdentityAccess>;
  chat: ChatService;
  files?: FileStore;
  /** Reads the pictures an avatar link points at, so a bot saved with the link it was given keeps its picture. */
  avatars?: AvatarStore;
};

const uuid = z.string().uuid();
// The /workspaces routes in the chain below are deprecated aliases of the /folders routes, from when folders were called
// workspaces: same work, old body and response keys. Remove them one release after the rename. (The note lives here because a
// comment inside the chain makes the formatter re-indent all of it.)
const newFolderBody = z.strictObject({
  name: z.string().trim().min(1).max(80),
  parentId: uuid.optional(),
});
const renameFolderBody = z.strictObject({ name: z.string().trim().min(1).max(80) });
/** Every bot the API returns says whether the caller may change it, so a client that keeps the returned bot (onboarding, settings) stays editable. */
const editable = <
  B extends
    | { ownerUserId: string; id: string; avatar?: unknown; kind?: string; visibility?: string }
    | undefined,
>(
  actor: { userId: string; isAdmin?: boolean },
  b: B,
) =>
  b && {
    ...b,
    // An uploaded picture is sent as a link, not as up to 300 KB of base64 in every list.
    avatar: avatarOut("bot", b.id, b.avatar),
    canEdit: b.ownerUserId === actor.userId,
    // Who may change what the bot is shared with: its owner, and an administrator for a bot that is not private. Never a Chief.
    canShare:
      b.kind !== "chief" &&
      (b.ownerUserId === actor.userId || (actor.isAdmin === true && b.visibility !== "private")),
  };
const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const botAvatar = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("preset"),
    preset: z.string().regex(/^[a-z0-9-]{1,32}$/),
    colors: z.array(hexColor).min(1).max(4),
  }),
  z.strictObject({
    kind: z.literal("image"),
    src: z.union([
      z
        .string()
        .max(300_000)
        .regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/),
      // The link the server gave for a picture it already holds (a duplicated bot, an untouched avatar saved again).
      z.string().regex(AVATAR_REF),
    ]),
  }),
]);
/** Per-user timestamps of recent setup-interview calls (each one runs the engine). */
const interviewCalls = new Map<string, number[]>();
const botInput = z.strictObject({
  avatar: botAvatar.nullable().optional(),
  name: z.string().trim().min(1).max(80),
  description: z.string().max(2048).optional(),
  /** One short line saying what the bot is for; shown beside the name wherever a bot is chosen. */
  role: z.string().trim().max(60).optional(),
  visibility: z.enum(["private", "team"]).optional(),
  harness: z
    .enum([
      "pi",
      "codex",
      "omp",
      "claude-code",
      "opencode",
      "cursor",
      "hermes",
      "deepseek",
      "fixture",
      "decision",
      // A remote AG-UI agent: `model` is the id of one of the owner's registered agents (modules/agui).
      "ag-ui",
    ])
    .optional(),
  model: z.string().max(128).nullable().optional(),
  fallbackHarness: z
    .enum(["pi", "codex", "omp", "claude-code", "opencode", "cursor", "hermes", "deepseek"])
    .nullable()
    .optional(),
  fallbackModel: z.string().max(128).nullable().optional(),
  personality: z.string().max(4096).optional(),
  instructions: z.string().max(16384).optional(),
  outputStyle: z.enum(OUTPUT_STYLE_KEYS).optional(),
  outputStyleId: z.string().uuid().nullable().optional(),
  computerMode: z.enum(["off", "browser", "desktop"]).optional(),
  autoLearn: z.enum(["off", "suggest", "auto"]).optional(),
  /** How many bytes of the chat a turn reads back; null is the default (see chat/context.ts). */
  contextBytes: z
    .number()
    .int()
    .min(CONTEXT_BYTES_MIN)
    .max(CONTEXT_BYTES_MAX)
    .nullable()
    .optional(),
  summaryMode: z.enum(SUMMARY_MODES).optional(),
  summaryMaxChars: z
    .number()
    .int()
    .min(SUMMARY_CHARS_MIN)
    .max(SUMMARY_CHARS_MAX)
    .nullable()
    .optional(),
  summaryGapBytes: z.number().int().min(SUMMARY_GAP_MIN).max(SUMMARY_GAP_MAX).nullable().optional(),
  chatSearchLimit: z.number().int().min(1).max(CHAT_SEARCH_LIMIT_MAX).nullable().optional(),
  /** The provider's own voice name or id (empty clears it: the installation's voice applies), and the language it speaks. */
  voice: z
    .string()
    .trim()
    .max(100)
    .regex(SPEECH_NAME_PATTERN)
    .transform((v) => v || null)
    .nullable()
    .optional(),
  voiceLanguage: z
    .string()
    .trim()
    .max(35)
    .transform((v) => v || null)
    .nullable()
    .optional(),
  codeAccess: z.boolean().optional(),
  commitIdentity: z.enum(["git-config", "bot", "account", "custom"]).optional(),
  commitEmail: z.email().max(254).nullable().optional(),
  requiredConnections: z
    .array(
      z.strictObject({
        key: z.string().regex(/^[a-z0-9_-]{1,32}$/),
        provider: z.enum(["anthropic", "openai", "google", "openrouter", "deepseek", "github"]),
      }),
    )
    .max(8)
    .optional(),
});
const botPatch = z.strictObject({
  expectedVersion: z.number().int().positive(),
  patch: botInput.partial(),
});
/** `?ids=a,b,c`: the bots wanted by id, as many as one page holds. */
const botIds = z
  .string()
  .transform((s) => s.split(","))
  .pipe(z.array(uuid).min(1).max(PAGE_LIMIT_MAX));
const botSearchFields = {
  q: z.string().trim().max(100).optional(),
  search: z.enum(BOT_SEARCHES).optional(),
};
const botsQuery = pageQuery.extend({
  ...botSearchFields,
  ids: botIds.optional(),
  kind: z.enum(["chief", "specialist"]).optional(),
  owner: z.enum(["me"]).optional(),
  setup: z.enum(["ready"]).optional(),
  harness: botInput.shape.harness,
  order: z.enum(BOT_ORDERS).optional(),
});
const botSummaryQuery = z.object(botSearchFields);
const botStatusQuery = pageQuery.extend({ ids: botIds.optional() });
const onboarding = z.strictObject({
  conversationId: uuid,
  questionId: uuid,
  expectedVersion: z.number().int().positive(),
  satisfied: z.boolean(),
});
const decision = z.strictObject({
  approve: z.boolean(),
  /** "bot": also allow this kind of change by this bot from now on, without a card (see approval-rules.ts). */
  // "all": only on a card that asks to use the person's own account, for every bot someone else owns (see account-consent.ts).
  remember: z.enum(["none", "bot", "chat", "all"]).optional(),
  /** The chat the card is answered in (remember "chat"). */
  conversationId: z.string().uuid().optional(),
  /** Only for a proposal to install skills: which of the offered skills, and whose bots get them. */
  selection: z
    .strictObject({
      paths: z.array(z.string().min(1).max(300)).min(1).max(25),
      target: z.enum(["bot", "all", "picked"]),
    })
    .optional(),
  /** Only for a paused plugin call that asks for input: the filled form. The service checks it against the question it asked. */
  answer: z
    .record(
      z.string().min(1).max(64),
      z.union([
        z.string().max(4000),
        z.number().finite(),
        z.boolean(),
        z.array(z.string().max(500)).max(50),
      ]),
    )
    .refine((o) => Object.keys(o).length <= 12)
    .optional(),
});
const sendBody = z.strictObject({
  clientRequestId: z.string().min(8).max(100).optional(),
  content: z.string().trim().max(32768),
  parentMessageId: uuid.optional(),
  quotedMessageId: uuid.optional(),
  /** The part of the quoted message the person selected. It must be found in that message. */
  quoteExcerpt: z.string().trim().min(1).max(QUOTE_EXCERPT).optional(),
  /** A poll this message makes: `content` is the question, these are the options. */
  poll: z
    .strictObject({
      options: z.array(z.string().trim().min(1).max(MAX_LABEL)).min(MIN_OPTIONS).max(MAX_OPTIONS),
      mode: z.enum(POLL_MODES).optional(),
    })
    .optional(),
  attachmentIds: z.array(uuid).max(5).optional(),
  fileRefs: z.array(z.string().min(1).max(300)).max(5).optional(),
  memoryIds: z.array(uuid).max(5).optional(),
  /** The old name of `memoryIds`: older clients still send it. */
  wikiIds: z.array(uuid).max(5).optional(),
  skills: z.array(skillName).max(5).optional(),
  /** The mail conversation open next to this chat (the inbox panel): ids only, checked by the server. */
  context: mailContextBody.optional(),
});
/** A message may be only pictures or files, but never empty. */
const hasBody = (v: {
  content: string;
  attachmentIds?: string[] | undefined;
  fileRefs?: string[] | undefined;
}) => !!v.content || !!v.attachmentIds?.length || !!v.fileRefs?.length;
const send = sendBody
  .refine(hasBody)
  .refine((v) => !v.quoteExcerpt || !!v.quotedMessageId)
  .transform(({ wikiIds, context, ...v }) => ({
    ...v,
    ...(context && {
      mailContext: { mailboxId: context.mailboxId, conversationId: context.conversationId },
    }),
    ...((v.memoryIds ?? wikiIds) && { memoryIds: v.memoryIds ?? wikiIds }),
  }));
const conversationPatch = z.strictObject({
  title: z.string().trim().min(1).max(120).optional(),
  pinned: z.boolean().optional(),
  favorite: z.boolean().optional(),
  archived: z.boolean().optional(),
  botId: uuid.optional(),
});
const botSkillsQuery = pageQuery.extend({ q: z.string().max(200).optional() });
const conversationsQuery = pageQuery.extend({
  botId: uuid.optional(),
  kind: z.enum(["chat", "discussion", "inbound"]).optional(),
  archived: z.string().optional(),
  // Part of the title. A NUL byte is not valid in Postgres text.
  q: z
    .string()
    .trim()
    .max(200)
    .refine((v) => !v.includes("\0"))
    .optional(),
  sort: z.enum(["listed", "recent"]).optional(),
});
const upload = z.strictObject({
  name: z.string().trim().min(1).max(200),
  mimeType: z.string().max(100).default("text/plain"),
  text: z.string().max(262144),
  conversationId: uuid.optional(),
});
/** A picture travels as base64 inside JSON (10 MB of bytes is ~14 MB of text). */
const uploadImage = z.strictObject({
  name: z.string().trim().min(1).max(200),
  mimeType: z.enum(IMAGE_TYPES),
  dataBase64: z.string().min(1).max(14_000_000),
  conversationId: uuid.optional(),
});
/** A document (PDF, Word, PowerPoint, Excel, CSV, TSV) travels as base64 too; the server reads its text. 20 MB of bytes is ~28 MB of text. */
const uploadDocument = z.strictObject({
  name: z.string().trim().min(1).max(200),
  mimeType: z.string().max(150).default("application/octet-stream"),
  dataBase64: z.string().min(1).max(28_000_000),
  conversationId: uuid.optional(),
});
const noFiles: FileStore = {
  list: async () => {
    throw new FileAccessError("NOT_FOUND");
  },
  listPage: async () => {
    throw new FileAccessError("NOT_FOUND");
  },
  read: async () => {
    throw new FileAccessError("NOT_FOUND");
  },
  readWithHash: async () => {
    throw new FileAccessError("NOT_FOUND");
  },
};
const filePath = z.string().min(1).max(300);
const startChat = z.strictObject({ botId: uuid });

export function createChatRoutes(
  { access, chat, files, avatars }: ChatServices,
  trustedOrigins: readonly string[],
) {
  const guarded = createGuardedRoute({ access, trustedOrigins, mapError });
  const parse = <T extends z.ZodType>(schema: T, value: unknown): z.infer<T> => schema.parse(value);

  /** Server-sent events with cursor ids: `id: n` per frame. The turn keeps running if the connection drops; reconnect with
   * GET /conversations/:id/stream?after=n. Authorization/validation errors are plain JSON before any event. */
  function sse(follow: AsyncGenerator<{ n: number; event: unknown }>, onClose: () => void) {
    const encoder = new TextEncoder();
    let beat: ReturnType<typeof setInterval> | undefined;
    return new Response(
      new ReadableStream({
        async start(controller) {
          // A bot can work for hours without a word; a comment frame keeps proxies and the server's idle timeout from closing the stream.
          beat = setInterval(
            () => {
              try {
                controller.enqueue(encoder.encode(": ping\n\n"));
              } catch {
                /* closed */
              }
            },
            envNumber(process.env.ZETTA_SSE_HEARTBEAT_MS, 30_000),
          );
          try {
            for await (const { n, event } of follow)
              controller.enqueue(encoder.encode(`id: ${n}\ndata: ${JSON.stringify(event)}\n\n`));
          } catch {
            try {
              controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "error" })}\n\n`));
            } catch {
              /* closed */
            }
          }
          clearInterval(beat);
          try {
            controller.close();
          } catch {
            /* closed */
          }
        },
        cancel() {
          // The client left: stop the heartbeat and the follower (it ends at its next wake-up, at most 15 s).
          clearInterval(beat);
          void follow.return(undefined).catch(() => {});
          onClose();
        }, // dropping the connection never cancels the turn
      }),
      {
        headers: {
          "content-type": "text/event-stream",
          "cache-control": "no-store",
          "x-accel-buffering": "no",
        },
      },
    );
  }
  async function streamReply({
    request,
    body,
    params,
  }: {
    request: Request;
    body: unknown;
    params: Record<string, string>;
  }) {
    try {
      const denied = rejectUntrustedOrigin(request, trustedOrigins);
      if (denied) return denied;
      const actor = await access.requireActive(request.headers);
      const turn = await chat.startTurn(actor, parse(uuid, params.id), parse(send, body));
      return sse(turn.follow(0), () => {});
    } catch (error) {
      return mapError(error);
    }
  }
  async function resumeReply({
    request,
    params,
    query,
  }: {
    request: Request;
    params: Record<string, string>;
    query: Record<string, string | undefined>;
  }) {
    try {
      const actor = await access.requireActive(request.headers);
      const after = z.coerce
        .number()
        .int()
        .min(0)
        .default(0)
        .parse(query.after ?? 0);
      const turn = await chat.resumeTurn(
        actor,
        parse(uuid, params.id),
        after,
        query.turn ? parse(uuid, query.turn) : undefined,
      );
      if (!turn) return out({ resumable: false });
      return sse(turn.follow(), () => {});
    } catch (error) {
      return mapError(error);
    }
  }
  /**
   * The live output of one command of a running turn, as server-sent events: `{type:"chunk",text}` as it prints, then `{type:"end"}`.
   * Not stored and not resumable: a client that reconnects starts from the last 64 KB. The client closes the stream on `end`.
   */
  async function stepOutput({
    request,
    params,
    query,
  }: {
    request: Request;
    params: Record<string, string>;
    query: Record<string, string | undefined>;
  }) {
    try {
      const actor = await access.requireActive(request.headers);
      const output = await chat.stepOutput(
        actor,
        parse(uuid, params.id),
        parse(z.string().min(1).max(200), params.stepId),
        query.turn ? parse(uuid, query.turn) : undefined,
      );
      if (!output) return fail(404, "NOT_FOUND", "That output is not available.");
      const frames = async function* () {
        let n = 0;
        for await (const text of output) yield { n: ++n, event: { type: "chunk", text } };
        yield { n: ++n, event: { type: "end" } };
      };
      return sse(frames(), () => {});
    } catch (error) {
      return mapError(error);
    }
  }
  /** AI SDK UI message stream of a turn, always from its first event; a failed turn ends with an `error` chunk. */
  function uiStream(turn: {
    rec: { error?: unknown };
    follow: () => AsyncGenerator<{ event: ChatEvent }>;
  }) {
    const events = async function* () {
      for await (const { event } of turn.follow()) yield event;
      if (turn.rec.error) throw turn.rec.error;
    };
    return createUIMessageStreamResponse({
      stream: toUIMessageStream(events()),
      headers: { "cache-control": "no-store", "x-accel-buffering": "no" },
    });
  }
  async function chatReply({
    request,
    body,
    params,
  }: {
    request: Request;
    body: unknown;
    params: Record<string, string>;
  }) {
    try {
      const denied = rejectUntrustedOrigin(request, trustedOrigins);
      if (denied) return denied;
      const actor = await access.requireActive(request.headers);
      const id = parse(uuid, params.id);
      const input = parse(send, body);
      // A busy chat queues the message: it is saved now and answered, with whatever else waits, when the turn before it ends.
      const busy = await chat.isBusy(actor, id);
      // "stop" typed in an idle chat still stops the work that goes on behind it (a goal loop, a followed task); a busy chat reads the
      // word in `enqueue`.
      const stop = busy ? undefined : await chat.stopIfAsked(actor, id, input);
      const turn =
        busy || stop
          ? undefined
          : await chat.startTurn(actor, id, input).catch((e) => {
              if (e instanceof TurnBusyError) return undefined;
              throw e;
            });
      if (turn) return uiStream({ rec: turn.rec, follow: () => turn.follow(0) });
      const saved = stop ?? (await chat.enqueue(actor, id, input));
      return uiStream({
        rec: {},
        follow: async function* () {
          yield { event: { type: "user", message: saved } as const };
          yield { event: { type: "done" } as const };
        },
      });
    } catch (error) {
      return mapError(error);
    }
  }
  async function resumeChat({
    request,
    params,
    query,
  }: {
    request: Request;
    params: Record<string, string>;
    query: Record<string, string | undefined>;
  }) {
    try {
      const actor = await access.requireActive(request.headers);
      // `turn`: a room runs several bots at once, each turn has its own stream.
      const turn = await chat.resumeTurn(
        actor,
        parse(uuid, params.id),
        0,
        query.turn ? parse(uuid, query.turn) : undefined,
      );
      if (!turn || turn.rec.done)
        return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
      return uiStream(turn);
    } catch (error) {
      return mapError(error);
    }
  }
  function mapError(error: unknown) {
    if (error instanceof AccessError) return accessFail(error);
    if (error instanceof CommandError)
      return fail(error.code === "COMMAND_INVALID" ? 400 : 403, error.code, error.text);
    if (error instanceof AvatarRefError)
      return fail(400, "INVALID_AVATAR", "That picture is not available. Choose it again.");
    if (error instanceof ProposalExpiredError)
      return fail(410, "PROPOSAL_EXPIRED", "This request expired. Ask the bot to send it again.");
    if (error instanceof ProposalSelectionError)
      return fail(400, "CHOOSE_SKILLS", "Choose at least one of the skills the bot offered.");
    if (error instanceof NotReadyError)
      return fail(
        409,
        "BOT_NOT_READY",
        "This bot is not ready yet. Its owner has to finish setting it up first.",
      );
    if (error instanceof PollError)
      return fail(
        error.code === "CLOSED" ? 409 : error.code === "NOT_ALLOWED" ? 403 : 400,
        `POLL_${error.code}`,
        error.safe,
      );
    if (error instanceof QuoteExcerptError)
      return fail(
        422,
        error.code,
        "The quoted text is not part of that message. Select it again and quote it.",
      );
    if (error instanceof MessageEditError)
      return fail(
        error.code === "NOT_FOUND" ? 404 : error.code === "NOT_ALLOWED" ? 403 : 400,
        `MESSAGE_${error.code}`,
        error.safe,
      );
    if (error instanceof MailContextError)
      return fail(
        422,
        "MAIL_CONTEXT",
        "The mail conversation next to this chat is not available to this bot any more. Open it again.",
      );
    if (error instanceof PinLimitError)
      return fail(
        409,
        "PIN_LIMIT",
        `A conversation holds at most ${MAX_PINS} pins. Unpin one first.`,
      );
    if (error instanceof AgentsPausedError)
      return fail(409, "AGENTS_PAUSED", "Your agents are paused. Resume them to start new work.");
    if (error instanceof TurnBusyError)
      return fail(
        409,
        "TURN_BUSY",
        "This chat is still answering. Wait for it to finish or cancel it.",
      );
    if (error instanceof DiscussionConversationError)
      return fail(
        409,
        "DISCUSSION_CONVERSATION",
        "This is a room where bots talk. Post in it from the Rooms page.",
      );
    if (error instanceof OnboardingError)
      return fail(
        409,
        error.code,
        error.code === "FIXTURE_NOT_EVIDENCE"
          ? "Choose a real harness for this bot first; the offline fixture cannot confirm readiness."
          : "Chat with the bot first, then say whether you are satisfied.",
      );
    if (error instanceof BotNameError)
      return fail(
        400,
        "BOT_NAME_RESERVED",
        "user, channel, here and all are reserved for mentions. Choose another name.",
      );
    if (error instanceof OutputStyleError)
      return fail(
        400,
        "OUTPUT_STYLE_INVALID",
        "Choose an output style from the list. A shared style must still be shared with you.",
      );
    if (error instanceof AgentNotOwnedError)
      return fail(
        400,
        "AGENT_NOT_AVAILABLE",
        "Choose one of your own AG-UI agents (Studio > Accounts).",
      );
    if (error instanceof ModelError)
      return fail(
        400,
        "MODEL_NOT_ALLOWED",
        "That model isn't available for this harness. Pick one from the list or use the harness default.",
      );
    if (error instanceof FallbackError)
      return fail(
        400,
        "FALLBACK_INVALID",
        "The fallback must be a different harness from the main one, with a model that harness offers.",
      );
    if (error instanceof DocumentError)
      return fail(error.code === "TOO_BIG" ? 413 : 400, `DOCUMENT_${error.code}`, error.safe);
    if (error instanceof AttachmentError)
      return fail(
        400,
        "ATTACHMENT_INVALID",
        "Attach a text file up to 256 KB, a PDF, Word, PowerPoint, Excel or CSV file up to 20 MB, or a PNG, JPEG, WebP or GIF image up to 10 MB.",
      );
    if (error instanceof FileAccessError)
      return fail(
        error.code === "NOT_FOUND" ? 404 : 400,
        error.code,
        "That file is not available.",
      );
    if (error instanceof z.ZodError)
      return fail(400, "INVALID_REQUEST", "Check the details and try again.");
    return fail(500, "CHAT_UNAVAILABLE", "Something went wrong. Please retry.");
  }

  /** `/folders` and its old name `/workspaces`. */
  const foldersPage = guarded(async ({ actor, query }) =>
    chat.listFoldersPage(actor, parse(pageQuery, query)),
  );

  return (
    new Elysia({ prefix: "/api", normalize: false })
      .post("/conversations/:id/stream", streamReply)
      .get("/conversations/:id/stream", resumeReply)
      .get("/conversations/:id/steps/:stepId/output", stepOutput)
      .post("/conversations/:id/chat", chatReply)
      .get("/conversations/:id/chat/stream", resumeChat)
      .post(
        "/conversations/:id/queue",
        guarded(
          async ({ actor, body, params }) => ({
            message: await chat.enqueue(actor, parse(uuid, params.id), parse(send, body)),
          }),
          201,
        ),
      )
      .delete(
        "/conversations/:id/queue/:messageId",
        guarded(async ({ actor, params }) =>
          chat.removeQueued(actor, parse(uuid, params.id), parse(uuid, params.messageId)),
        ),
      )
      .post(
        "/conversations/:id/queue/:messageId/retry",
        guarded(async ({ actor, params }) =>
          chat.retryQueued(actor, parse(uuid, params.id), parse(uuid, params.messageId)),
        ),
      )
      .put(
        "/agents/state",
        guarded(async ({ actor, body }) =>
          chat.setAgentsState(
            actor,
            parse(z.strictObject({ state: z.enum(AGENTS_STATES) }), body).state,
          ),
        ),
      )
      .post(
        "/conversations/:id/cancel",
        guarded(async ({ actor, params }) => ({
          cancelled: await chat.cancelTurn(actor, parse(uuid, params.id)),
        })),
      )
      .get(
        "/conversations/:id/turn",
        guarded(async ({ actor, params }) => chat.turnState(actor, parse(uuid, params.id))),
      )
      .post(
        "/conversations/:id/turn/wait",
        guarded(async ({ actor, params }) => chat.keepWaiting(actor, parse(uuid, params.id))),
      )
      .get(
        "/conversations/:id/loops",
        guarded(async ({ actor, params, query }) =>
          chat.listLoopsPage(actor, parse(uuid, params.id), parse(pageQuery, query)),
        ),
      )
      .post(
        "/loops/:id/stop",
        guarded(async ({ actor, params }) => ({
          loop: await chat.setLoop(actor, parse(uuid, params.id), "cancelled"),
        })),
      )
      .post(
        "/loops/:id/resume",
        guarded(async ({ actor, params }) => ({
          loop: await chat.setLoop(actor, parse(uuid, params.id), "running"),
        })),
      )
      .post(
        "/attachments",
        guarded(
          async ({ actor, body }) => ({
            attachment:
              body && typeof body === "object" && "dataBase64" in body
                ? (IMAGE_TYPES as readonly string[]).includes(
                    String((body as { mimeType?: unknown }).mimeType),
                  )
                  ? await chat.addImageAttachment(actor, parse(uploadImage, body))
                  : await chat.addDocumentAttachment(actor, parse(uploadDocument, body))
                : await chat.addAttachment(actor, parse(upload, body)),
          }),
          201,
        ),
      )
      .get(
        "/files",
        guarded(async ({ actor, query }) =>
          (files ?? noFiles).listPage(
            actor.userId,
            parse(filePath, query.path ?? "shared"),
            parse(pageQuery, query),
          ),
        ),
      )
      .get(
        "/files/content",
        guarded(async ({ actor, query }) => ({
          text: await (files ?? noFiles).read(actor.userId, parse(filePath, query.path)),
        })),
      )
      .get(
        "/bots",
        guarded(async ({ actor, query }) => {
          const filters = parse(botsQuery, query);
          // A first page of the list makes sure the person has a chief (their first visit). `ensureChief` only looks when there is one.
          if (!filters.cursor && !filters.ids) await chat.ensureChief(actor);
          const page = await chat.listBotsPage(actor, filters);
          return { items: page.items.map((b) => editable(actor, b)), nextCursor: page.nextCursor };
        }),
      )
      .get(
        "/bots/summary",
        guarded(async ({ actor, query }) => {
          const filters = parse(botSummaryQuery, query);
          await chat.ensureChief(actor);
          return chat.botCounts(actor, filters);
        }),
      )
      .get(
        "/bots/status",
        guarded(async ({ actor, query }) =>
          chat.botStatusPage(actor, parse(botStatusQuery, query)),
        ),
      )
      .get(
        "/bots/:id",
        guarded(async ({ actor, params }) => ({
          bot: editable(actor, await chat.botById(actor, parse(uuid, params.id))),
        })),
      )
      .post(
        "/bots",
        guarded(async ({ actor, body }) => {
          const input = parse(botInput, body);
          const avatar = await resolveAvatar(avatars, actor, input.avatar);
          return {
            bot: editable(
              actor,
              await chat.createBot(actor, avatar === undefined ? input : { ...input, avatar }),
            ),
          };
        }, 201),
      )
      .post(
        "/bots/interview",
        guarded(async ({ actor, body }) => {
          const now = Date.now();
          const recent = (interviewCalls.get(actor.userId) ?? []).filter((t) => now - t < 60_000);
          if (recent.length >= 20)
            return {
              kind: "unavailable",
              reason: "Too many requests. Wait a minute and try again.",
            };
          interviewCalls.set(actor.userId, [...recent, now]);
          const input = parse(interviewInput, body);
          // A decision model cannot write: the owner's Chief interviews in its place.
          const chief = input.harness === "decision" ? await chat.ensureChief(actor) : null;
          return interviewTurn(input, { userId: actor.userId, chief });
        }),
      )
      .patch(
        "/bots/:id",
        guarded(async ({ actor, body, params }) => {
          const v = parse(botPatch, body);
          const avatar = await resolveAvatar(avatars, actor, v.patch.avatar);
          return {
            bot: editable(
              actor,
              await chat.updateBot(
                actor,
                parse(uuid, params.id),
                v.expectedVersion,
                avatar === undefined ? v.patch : { ...v.patch, avatar },
              ),
            ),
          };
        }),
      )
      .post(
        "/bots/:id/onboarding/question",
        guarded(
          async ({ actor, body, params }) =>
            chat.askOnboarding(
              actor,
              parse(uuid, params.id),
              parse(z.strictObject({ conversationId: uuid }), body).conversationId,
            ),
          201,
        ),
      )
      .post(
        "/bots/:id/onboarding",
        guarded(async ({ actor, body, params }) => ({
          bot: editable(
            actor,
            await chat.answerOnboarding(actor, parse(uuid, params.id), parse(onboarding, body)),
          ),
        })),
      )
      .get(
        "/proposals",
        guarded(async ({ actor, query }) =>
          chat.listProposalsPage(
            actor,
            query.botId ? parse(uuid, query.botId) : undefined,
            {
              ...(query.chatId ? { chatId: parse(uuid, query.chatId) } : {}),
              ...(query.roomId ? { roomId: parse(uuid, query.roomId) } : {}),
              ...(query.newChat === "1" ? { newChat: true } : {}),
            },
            parse(pageQuery, query),
          ),
        ),
      )
      .post(
        "/proposals/:id/decision",
        guarded(async ({ actor, body, params }) =>
          chat.decideProposal(
            actor,
            parse(uuid, params.id),
            ...((d) =>
              [
                d.approve,
                d.selection,
                d.answer,
                {
                  by: "user" as const,
                  remember: d.remember ?? ("none" as const),
                  ...(d.conversationId ? { conversationId: d.conversationId } : {}),
                },
              ] as const)(parse(decision, body)),
          ),
        ),
      )
      .get(
        "/bots/:id/approval-rules",
        guarded(async ({ actor, params, query }) =>
          chat.approvalRulesPage(actor, parse(uuid, params.id), parse(pageQuery, query)),
        ),
      )
      .delete(
        "/approval-rules/:id",
        guarded(async ({ actor, params }) =>
          chat.revokeApprovalRule(actor, parse(uuid, params.id)),
        ),
      )
      // The bots the person said may use their own accounts at apps, and forgetting one answer (see account-consent.ts).
      .get(
        "/account-consents",
        guarded(async ({ actor, query }) =>
          pageArray(await chat.accountConsents(actor), parse(pageQuery, query)),
        ),
      )
      .delete(
        "/account-consents/:id",
        guarded(async ({ actor, params }) =>
          chat.forgetAccountConsent(actor, parse(uuid, params.id)),
        ),
      )
      .get(
        "/bots/:id/skills",
        guarded(async ({ actor, params, query }) => {
          const { q, ...page } = parse(botSkillsQuery, query);
          const words = (q ?? "").toLowerCase();
          const skills = await chat.botSkills(actor, parse(uuid, params.id));
          return pageArray(
            skills.filter((k) => `${k.name} ${k.description}`.toLowerCase().includes(words)),
            page,
          );
        }),
      )
      .get(
        "/bots/:id/decision",
        guarded(async ({ actor, params }) => ({
          decision: await chat.routing.get(actor, parse(uuid, params.id)),
        })),
      )
      .put(
        "/bots/:id/decision",
        guarded(async ({ actor, body, params }) => ({
          decision: await chat.routing.set(
            actor,
            parse(uuid, params.id),
            parse(decisionConfigSchema, body),
          ),
        })),
      )
      .post(
        "/bots/:id/decision/preview",
        guarded(async ({ actor, body, params }) => ({
          route: await chat.routing.preview(
            actor,
            parse(uuid, params.id),
            parse(z.strictObject({ text: z.string().min(1).max(8000) }), body).text,
          ),
        })),
      )
      .get(
        "/harnesses",
        guarded(async ({ actor, query }) => {
          const page = parse(pageQuery, query);
          return pageArray(await chat.harnessReadiness(actor.userId), page);
        }),
      )
      .get("/folders", foldersPage)
      .post(
        "/folders",
        guarded(async ({ actor, body }) => {
          const v = parse(newFolderBody, body);
          return { folder: await chat.createFolder(actor, v.name, v.parentId) };
        }, 201),
      )
      .post(
        "/bots/:id/folder",
        guarded(async ({ actor, body, params }) => ({
          bot: editable(
            actor,
            await chat.moveBot(
              actor,
              parse(uuid, params.id),
              parse(z.strictObject({ folderId: uuid.nullable() }), body).folderId,
            ),
          ),
        })),
      )
      .get("/workspaces", foldersPage)
      .post(
        "/workspaces",
        guarded(async ({ actor, body }) => {
          const v = parse(newFolderBody, body);
          return { workspace: await chat.createFolder(actor, v.name, v.parentId) };
        }, 201),
      )
      .post(
        "/bots/:id/workspace",
        guarded(async ({ actor, body, params }) => ({
          bot: editable(
            actor,
            await chat.moveBot(
              actor,
              parse(uuid, params.id),
              parse(z.strictObject({ workspaceId: uuid.nullable() }), body).workspaceId,
            ),
          ),
        })),
      )
      .get("/attachments/:id/content", async ({ request, params }) => {
        try {
          const actor = await access.requireActive(request.headers);
          const f = await chat.imageFile(actor, parse(uuid, params.id));
          const file = Bun.file(f.path);
          if (!(await file.exists())) return fail(404, "NOT_FOUND", "That image is not available.");
          return new Response(file, {
            headers: {
              "content-type": f.mimeType,
              "content-disposition": "inline",
              "x-content-type-options": "nosniff",
              "content-security-policy": "default-src 'none'; sandbox",
              "cache-control": "private, max-age=31536000, immutable",
            },
          });
        } catch (error) {
          return mapError(error);
        }
      })
      .delete(
        "/attachments/:id",
        guarded(async ({ actor, params }) => ({
          attachment: await chat.deleteAttachment(actor, parse(uuid, params.id)),
        })),
      )
      .patch(
        "/folders/:id",
        guarded(async ({ actor, body, params }) => ({
          folder: await chat.renameFolder(
            actor,
            parse(uuid, params.id),
            parse(renameFolderBody, body).name,
          ),
        })),
      )
      .delete(
        "/folders/:id",
        guarded(async ({ actor, params }) => chat.deleteFolder(actor, parse(uuid, params.id))),
      )
      .patch(
        "/workspaces/:id",
        guarded(async ({ actor, body, params }) => ({
          workspace: await chat.renameFolder(
            actor,
            parse(uuid, params.id),
            parse(renameFolderBody, body).name,
          ),
        })),
      )
      .delete(
        "/workspaces/:id",
        guarded(async ({ actor, params }) => chat.deleteFolder(actor, parse(uuid, params.id))),
      )
      .delete(
        "/bots/:id",
        guarded(async ({ actor, params }) => ({
          bot: editable(actor, await chat.archiveBot(actor, parse(uuid, params.id))),
        })),
      )
      .get(
        "/conversations",
        guarded(async ({ actor, query }) => {
          const filters = parse(conversationsQuery, query);
          const page = await chat.listConversationsPage(actor, {
            ...filters,
            archived: filters.archived === "true",
          });
          return { ...page, items: await chat.withPreviews(page.items) };
        }),
      )
      // Before `/conversations/:id`, which would take "bots" for an id.
      .get(
        "/conversations/bots",
        guarded(async ({ actor }) => ({ bots: await chat.chatsByBot(actor) })),
      )
      .post(
        "/conversations",
        guarded(
          async ({ actor, body }) => ({
            conversation: await chat.createConversation(actor, parse(startChat, body).botId),
          }),
          201,
        ),
      )
      .get(
        "/conversations/:id",
        guarded(async ({ actor, params }) => ({
          conversation: await chat.describeConversation(
            actor,
            await chat.getConversation(actor, parse(uuid, params.id)),
          ),
        })),
      )
      .patch(
        "/conversations/:id",
        guarded(async ({ actor, body, params }) => ({
          conversation: await chat.updateConversation(
            actor,
            parse(uuid, params.id),
            parse(conversationPatch, body),
          ),
        })),
      )
      .delete(
        "/conversations/:id",
        guarded(async ({ actor, params }) => ({
          deleted: await chat.deleteConversation(actor, parse(uuid, params.id)),
        })),
      )
      .get(
        "/conversations/:id/messages",
        // Items oldest first; `nextCursor` is the page before them. `around` starts the page a few messages before one.
        guarded(async ({ actor, params, query }) =>
          chat.listMessagesPage(actor, parse(uuid, params.id), {
            ...parse(pageQuery, query),
            aroundMessageId: query.around ? parse(uuid, query.around) : undefined,
          }),
        ),
      )
      .patch(
        "/conversations/:id/messages/:messageId",
        guarded(async ({ actor, body, params }) => ({
          message: await chat.editMessage(
            actor,
            parse(uuid, params.id),
            parse(uuid, params.messageId),
            parse(z.strictObject({ content: z.string().trim().min(1).max(32768) }), body).content,
          ),
        })),
      )
      .get(
        "/conversations/:id/messages/:messageId/revisions",
        guarded(async ({ actor, params, query }) =>
          chat.messageRevisionsPage(
            actor,
            parse(uuid, params.id),
            parse(uuid, params.messageId),
            parse(pageQuery, query),
          ),
        ),
      )
      .put(
        "/conversations/:id/messages/:messageId/poll/vote",
        guarded(async ({ actor, body, params }) =>
          chat.votePoll(
            actor,
            parse(uuid, params.id),
            parse(uuid, params.messageId),
            parse(
              z.strictObject({
                options: z.array(z.string().trim().min(1).max(MAX_LABEL)).max(MAX_OPTIONS),
              }),
              body,
            ).options,
          ),
        ),
      )
      .post(
        "/conversations/:id/messages/:messageId/poll/close",
        guarded(async ({ actor, params }) =>
          chat.endPoll(actor, parse(uuid, params.id), parse(uuid, params.messageId)),
        ),
      )
      .get(
        "/conversations/:id/pins",
        guarded(async ({ actor, params, query }) =>
          chat.listPinsPage(actor, parse(uuid, params.id), parse(pageQuery, query)),
        ),
      )
      .post(
        "/conversations/:id/pins",
        // The writes answer the whole list as one page: a conversation holds at most `MAX_PINS`.
        guarded(
          async ({ actor, body, params }) =>
            pageArray(
              await chat.pinMessage(
                actor,
                parse(uuid, params.id),
                parse(z.strictObject({ messageId: uuid }), body).messageId,
              ),
              { limit: PAGE_LIMIT_MAX },
            ),
          201,
        ),
      )
      .delete(
        "/conversations/:id/pins/:messageId",
        guarded(async ({ actor, params }) =>
          pageArray(
            await chat.unpinMessage(actor, parse(uuid, params.id), parse(uuid, params.messageId)),
            { limit: PAGE_LIMIT_MAX },
          ),
        ),
      )
      .post(
        "/conversations/:id/commands",
        guarded(
          async ({ actor, body, params }) =>
            chat.runCommand(
              actor,
              { conversationId: parse(uuid, params.id) },
              parse(commandBody, body),
            ),
          201,
        ),
      )
      .post(
        "/conversations/:id/messages",
        guarded(async ({ actor, body, params }) => {
          const v = parse(send, body);
          return chat.sendMessage(actor, parse(uuid, params.id), v.content, v.parentMessageId, {
            quotedMessageId: v.quotedMessageId,
            quoteExcerpt: v.quoteExcerpt,
            poll: v.poll,
            attachmentIds: v.attachmentIds,
            fileRefs: v.fileRefs,
            memoryIds: v.memoryIds,
            skills: v.skills,
            mailContext: v.mailContext,
            clientRequestId: v.clientRequestId,
          });
        }, 201),
      )
  );
}
