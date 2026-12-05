import { PAGE_LIMIT_MAX } from "@zetta/core/page";
import { Elysia } from "elysia";
import { z } from "zod";
import { skillName } from "../bot-claude/profile";
import { AccessError, type createIdentityAccess } from "../identity/access";
import { DiscussionError, MAX_ROOM_POST, publicRoom, type DiscussionStore } from "./store";
import type { DiscussionWorker } from "./worker";
import { commandBody, CommandError } from "../chat/commands";
import { accessFail, createGuardedRoute, fail } from "../http-response";
import { pageQuery } from "../pagination";
import { AgentsPausedError } from "../preferences/agents-state";
import { MAX_LABEL, MAX_OPTIONS, MIN_OPTIONS, POLL_MODES, PollError } from "../chat/polls";
import { MessageEditError } from "../chat/message-edit";
import { QUOTE_EXCERPT, QuoteExcerptError } from "../chat/messages";
import type { ChatService } from "../chat/service";

export type DiscussionServices = {
  access: ReturnType<typeof createIdentityAccess>;
  store: DiscussionStore;
  worker: DiscussionWorker;
  /** Silence, cancel and delete also abort the turns that are running now. */
  chat: Pick<ChatService, "cancelTurn" | "listMessages" | "runCommand">;
};
const uuid = z.string().uuid();
const schemas = {
  create: z.strictObject({
    title: z.string().trim().min(1).max(120),
    goal: z.string().trim().max(1000).default(""),
    context: z.string().max(8000).default(""),
    members: z
      .array(z.strictObject({ bot: uuid, role: z.string().trim().max(200).optional() }))
      .min(1),
    /** Optional: without it the room opens with its goal, so the bots have something to start on. With no goal either, the room opens quiet. */
    firstMessage: z.string().trim().min(1).max(4000).optional(),
    /** Rooms have no turn limit; older clients still send this, so it is accepted and ignored. */
    turnBudget: z.number().int().min(1).max(50).optional(),
  }),
  update: z.strictObject({
    expectedVersion: z.number().int().positive().optional(),
    title: z.string().trim().min(1).max(120).optional(),
    goal: z.string().max(1000).optional(),
    context: z.string().max(8000).optional(),
  }),
  post: z
    .strictObject({
      content: z.string().trim().max(MAX_ROOM_POST),
      attachmentIds: z.array(uuid).max(5).optional(),
      fileRefs: z.array(z.string().min(1).max(300)).max(5).optional(),
      memoryIds: z.array(uuid).max(5).optional(),
      /** The old name of `memoryIds`: older clients still send it. */
      wikiIds: z.array(uuid).max(5).optional(),
      skills: z
        .array(z.strictObject({ botId: uuid, name: skillName }))
        .max(5)
        .optional(),
      quotedMessageId: uuid.optional(),
      /** The part of the quoted message the person selected. It must be found in that message. */
      quoteExcerpt: z.string().trim().min(1).max(QUOTE_EXCERPT).optional(),
      /** A poll this post makes: `content` is the question, these are the options. */
      poll: z
        .strictObject({
          options: z
            .array(z.string().trim().min(1).max(MAX_LABEL))
            .min(MIN_OPTIONS)
            .max(MAX_OPTIONS),
          mode: z.enum(POLL_MODES).optional(),
        })
        .optional(),
    })
    .refine((v) => v.content || v.attachmentIds?.length || v.fileRefs?.length)
    .refine((v) => !v.quoteExcerpt || !!v.quotedMessageId)
    .transform(({ wikiIds, ...v }) => ({
      ...v,
      ...((v.memoryIds ?? wikiIds) && { memoryIds: v.memoryIds ?? wikiIds }),
    })),
  edit: z.strictObject({ content: z.string().trim().min(1).max(MAX_ROOM_POST) }),
  loop: z.strictObject({
    goal: z.string().trim().max(500).default(""),
    doneWhen: z.string().trim().min(1).max(300),
  }),
  resolve: z.strictObject({ summary: z.string().trim().min(1).max(2000) }),
  member: z.strictObject({ requireApproval: z.boolean() }),
  peers: z.strictObject({ peerBotIds: z.array(uuid).max(20) }),
  list: pageQuery.extend({
    // An empty value is no filter.
    status: z.preprocess(
      (v) => v || undefined,
      z.enum(["open", "paused", "stalled", "resolved", "cancelled"]).optional(),
    ),
    state: z.enum(["active", "closed"]).optional(),
    kind: z.enum(["room", "help", "issues"]).optional(),
    q: z.string().trim().max(120).optional(),
    /** Comma separated: the rooms a screen must show whatever page they are on. */
    ids: z
      .string()
      .transform((v) => v.split(",").filter(Boolean))
      .pipe(z.array(uuid).max(PAGE_LIMIT_MAX))
      .optional(),
    conversationId: uuid.optional(),
    sort: z.enum(["name"]).optional(),
  }),
  turns: pageQuery.extend({ state: z.enum(["open"]).optional() }),
};
const STATUS: Record<DiscussionError["code"], number> = {
  INVALID: 400,
  LIMIT: 409,
  NOT_ALLOWED: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  CLOSED: 409,
};

export function createDiscussionRoutes(
  { access, store, chat }: DiscussionServices,
  trustedOrigins: readonly string[],
) {
  type Ctx = {
    actor: Awaited<ReturnType<typeof access.requireActive>>;
    body: unknown;
    params: Record<string, string>;
    query: Record<string, string | undefined>;
  };
  function mapError(e: unknown) {
    if (e instanceof AccessError) return accessFail(e);
    if (e instanceof DiscussionError) return fail(STATUS[e.code], e.code, e.safe);
    if (e instanceof CommandError)
      return fail(e.code === "COMMAND_INVALID" ? 400 : 403, e.code, e.text);
    if (e instanceof AgentsPausedError)
      return fail(409, "AGENTS_PAUSED", "Your agents are paused. Resume them to start new work.");
    if (e instanceof PollError) return fail(400, `POLL_${e.code}`, e.safe);
    if (e instanceof QuoteExcerptError)
      return fail(
        422,
        e.code,
        "The quoted text is not part of that message. Select it again and quote it.",
      );
    if (e instanceof MessageEditError)
      return fail(
        e.code === "NOT_FOUND" ? 404 : e.code === "NOT_ALLOWED" ? 403 : 400,
        `MESSAGE_${e.code}`,
        e.safe,
      );
    if (e instanceof z.ZodError)
      return fail(400, "INVALID_REQUEST", "Check the details and try again.");
    return fail(500, "UNAVAILABLE", "Something went wrong. Please retry.");
  }
  const g = createGuardedRoute({ access, trustedOrigins, mapError });
  const id = (c: Ctx) => uuid.parse(c.params.id);
  return new Elysia({ prefix: "/api", normalize: false })
    .get(
      "/discussions",
      g(async (c) => store.listPage(c.actor, schemas.list.parse(c.query))),
    )
    .get(
      "/discussions/running",
      g(async (c) => ({ running: await store.countRunning(c.actor) })),
    )
    .get(
      "/discussions/summary",
      g(async (c) => ({ summary: await store.summary(c.actor) })),
    )
    .post(
      "/discussions",
      g(async (c) => {
        const { turnBudget: _ignored, ...v } = schemas.create.parse(c.body);
        // No goal and no first message: the room opens quiet and the bots wait for the first post.
        const quiet = !v.goal && !v.firstMessage;
        const r = await store.open(c.actor, {
          ...v,
          firstMessage: v.firstMessage ?? (v.goal || "Room open. Waiting for the first message."),
          createdBy: null,
          tainted: false,
          ...(quiet ? { wake: false } : {}),
        });
        return { discussion: publicRoom(r.discussion), created: r.created };
      }, 201),
    )
    .get(
      "/discussions/:id",
      g(async (c) => store.get(c.actor, id(c))),
    )
    .get(
      "/discussions/:id/turns",
      g(async (c) => store.turnsPage(c.actor, id(c), schemas.turns.parse(c.query))),
    )
    .get(
      "/discussions/:id/steps",
      g(async (c) => store.stepsPage(c.actor, id(c), pageQuery.parse(c.query))),
    )
    .get(
      "/discussions/:id/tasks",
      g(async (c) => store.tasksPage(c.actor, id(c), pageQuery.parse(c.query))),
    )
    .get(
      "/discussions/:id/tasks/summary",
      g(async (c) => ({ summary: await store.taskCounts(c.actor, id(c)) })),
    )
    .post(
      "/discussions/:id/loop",
      g(
        async (c) => ({ loop: await store.startLoop(c.actor, id(c), schemas.loop.parse(c.body)) }),
        201,
      ),
    )
    .patch(
      "/discussions/:id",
      g(async (c) => {
        const { expectedVersion, ...v } = schemas.update.parse(c.body);
        return {
          discussion: publicRoom(await store.updateContext(c.actor, id(c), v, expectedVersion)),
        };
      }),
    )
    .post(
      "/discussions/:id/commands",
      g(
        async (c) => chat.runCommand(c.actor, { discussionId: id(c) }, commandBody.parse(c.body)),
        201,
      ),
    )
    .post(
      "/discussions/:id/messages",
      g(async (c) => {
        const v = schemas.post.parse(c.body);
        return { message: await store.postAsOwner(c.actor, id(c), v.content, v) };
      }, 201),
    )
    .patch(
      "/discussions/:id/messages/:messageId",
      g(async (c) => {
        const messageId = uuid.parse(c.params.messageId);
        const room = id(c);
        const row = await store.editMessage(
          c.actor,
          room,
          messageId,
          schemas.edit.parse(c.body).content,
        );
        const [message] = await chat.listMessages(c.actor, row.conversationId, { messageId });
        return { message };
      }),
    )
    .get(
      "/discussions/:id/messages/:messageId/revisions",
      g(async (c) =>
        store.messageRevisionsPage(
          c.actor,
          id(c),
          uuid.parse(c.params.messageId),
          pageQuery.parse(c.query),
        ),
      ),
    )
    .post(
      "/discussions/:id/pause",
      g(async (c) => ({
        discussion: publicRoom(await store.setStatus(c.actor, id(c), "pause")),
      })),
    )
    .post(
      "/discussions/:id/resume",
      g(async (c) => ({
        discussion: publicRoom(await store.setStatus(c.actor, id(c), "resume")),
      })),
    )
    .post(
      "/discussions/:id/silence",
      g(async (c) => {
        const room = await store.silence(c.actor, id(c));
        await chat.cancelTurn(c.actor, room.conversationId);
        return { discussion: publicRoom(room) };
      }),
    )
    .post(
      "/discussions/:id/stop-goals",
      g(async (c) => ({ discussion: publicRoom(await store.stopGoals(c.actor, id(c))) })),
    )
    .post(
      "/discussions/:id/cancel",
      g(async (c) => {
        const room = await store.setStatus(c.actor, id(c), "cancel");
        await chat.cancelTurn(c.actor, room.conversationId);
        return { discussion: publicRoom(room) };
      }),
    )
    .post(
      "/discussions/:id/delete",
      g(async (c) => {
        const { discussion: room } = await store.remove(c.actor, id(c), null);
        await chat.cancelTurn(c.actor, room.conversationId);
        return { discussion: publicRoom(room) };
      }),
    )
    .post(
      "/discussions/:id/seen",
      g(async (c) => {
        await store.markSeen(c.actor, id(c));
        return { ok: true };
      }),
    )
    .post(
      "/discussions/:id/resolve",
      g(async (c) => ({
        discussion: publicRoom(
          await store.resolve(c.actor, id(c), null, schemas.resolve.parse(c.body).summary),
        ),
      })),
    )
    .put(
      "/discussions/:id/members/:botId",
      g(async (c) => ({
        member: await store.setRequireApproval(
          c.actor,
          id(c),
          uuid.parse(c.params.botId),
          schemas.member.parse(c.body).requireApproval,
        ),
      })),
    )
    .get(
      "/bots/:id/peers",
      g(async (c) => store.peersPage(c.actor, id(c), pageQuery.parse(c.query))),
    )
    .put(
      "/bots/:id/peers",
      g(async (c) => {
        await store.setPeers(c.actor, id(c), schemas.peers.parse(c.body).peerBotIds);
        return { peers: await store.peers(c.actor, id(c)) };
      }),
    );
}
