import { pluginTurnOf } from "../integrations/plugins/turn";
import type { Converse, ToolScope } from "./service";

/**
 * Where the tools of a chat turn act, and whether outside content is in play: the rule that decides what a bot may do without a card.
 * Pure, so each kind of turn has a direct test. A room's turn makes its own scope, in service.ts.
 */
export function turnScope(turn: {
  conversation: { id: string; kind: string };
  input: Converse;
  /** The saved row of the message this turn answers. */
  userMessageId: string;
  /** Queued messages answered together, oldest first. Empty for a message that did not wait. */
  batch: readonly { content: string }[];
  /** The turn reads files: what they say is outside content. */
  hasFiles: boolean;
  /** Checked by the server already. */
  mailContext?: ToolScope["mailContext"];
}): ToolScope {
  const { conversation, input, batch, hasFiles, mailContext } = turn;
  const inbound = conversation.kind === "inbound";
  const external = inbound ? input.external : undefined;
  const step = input.loop ?? input.resume ?? input.retry ?? input.notice;
  if (external)
    return {
      policy: "inbound",
      tainted: true,
      inbound: { plugin: external.plugin, chat: external.chat, chatName: external.chatName },
      origin: { conversationId: conversation.id, messageId: turn.userMessageId },
      pluginTurn: "inbound",
      ...(input.withoutItems ? { without: input.withoutItems } : {}),
    };
  // A phone call is Zetta's turn, not the person's typing: speech recognition errors and a faked caller ID must not apply writes at once.
  const startedBy =
    step || input.memoryJob || input.history === "previous_turn" || input.voice?.channel === "phone"
      ? "server"
      : "user_message";
  return {
    policy: inbound ? "inbound" : "default",
    tainted: inbound || hasFiles || input.untrusted === true,
    origin: {
      conversationId: conversation.id,
      messageId: input.retry?.requestId ?? turn.userMessageId,
    },
    ...(input.loop ? { loopId: input.loop.id } : {}),
    ...(input.memoryJob ? { memoryApply: { sources: input.memoryJob.sources } } : {}),
    ...(input.withoutItems ? { without: input.withoutItems } : {}),
    ...(input.retry?.shared ? { shared: input.retry.shared } : {}),
    ...(mailContext ? { mailContext } : {}),
    personText: step ? "" : batch.length ? batch.map((m) => m.content).join("\n\n") : input.content,
    // A routine run reads only the run before it (`previous_turn`): its prompt was written once, long ago, not typed now.
    startedBy,
    ...(input.startedFrom ? { startedFrom: input.startedFrom } : {}),
    pluginTurn: pluginTurnOf({
      inbound,
      room: false,
      loop: Boolean(input.loop),
      startedBy,
      outsideInput: input.untrusted === true || (startedBy === "server" && hasFiles),
    }),
  };
}
