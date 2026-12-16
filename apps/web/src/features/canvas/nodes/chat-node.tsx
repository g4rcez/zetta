import { useQuery } from "@tanstack/react-query";
import { ChatCircleTextIcon } from "@phosphor-icons/react";
import { useNavigate } from "@tanstack/react-router";
import { NodeResizer, useStore, type NodeProps } from "@xyflow/react";
import { useCallback, useMemo, useState } from "react";

import { Button } from "@/components/ui";
import { BotIdentity, useBotIdentity } from "@/components/bot-identity";
import { useTranslation } from "@/i18n";
import { chatClient, errorMessage } from "../../chat/chat-client";
import { EmbeddedChat, type SendExtras } from "../../chat/embedded-chat";
import { botQueries } from "../../chat/use-bots";
import { canvasApi } from "../canvas-api";
import { chatNodeProblem } from "../chat-node-state";
import { useBoard, useCanvasCommands } from "../canvas-context";
import { referencesInto, type BoardNode } from "../canvas-graph";
import { NodeShell, NodeTitle } from "./node-shell";
import { KIND_KEY, SendsWith } from "./sends-with";

/** Below this zoom the chat shows a summary: a whole chat per node would be too much to draw and too small to read. */
const LIVE_ZOOM = 0.45;
const NO_EXAMPLES: readonly string[] = [];
const NONE: ReadonlySet<string> = new Set();

/** The chat of a person with a bot, on the board. Wire a picture, note, memory item or artifact into it and the next message carries it. */
export function ChatNode({ id, data, selected }: NodeProps<BoardNode>) {
  const { t } = useTranslation(["canvas", "common"]);
  const commands = useCanvasCommands();
  const board = useBoard();
  const navigate = useNavigate();
  const conversationId = data.row.refId ?? "";
  const hintBot = typeof data.row.data.botId === "string" ? data.row.data.botId : "";
  const conversation = useQuery({
    queryKey: ["canvas", "chat", conversationId],
    queryFn: () => chatClient.conversation(conversationId),
    enabled: !!conversationId,
    retry: false,
    staleTime: 30_000,
  });
  const botId = conversation.data?.botId ?? hintBot;
  const bot = useQuery({ ...botQueries.one(botId), enabled: !!botId });
  const identity = useBotIdentity(botId, bot.data?.name ?? "");
  const zoom = useStore((s) => s.transform[2]);
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(NONE);
  const [error, setError] = useState<string>();
  const sources = useMemo(
    () => referencesInto(board, id, (kind) => t(KIND_KEY[kind])),
    [board, id, t],
  );
  const live = !!selected && zoom >= LIVE_ZOOM && conversation.isSuccess;
  const toggle = useCallback(
    (nodeId: string) =>
      setSkipped((was) => {
        const next = new Set(was);
        if (!next.delete(nodeId)) next.add(nodeId);
        return next;
      }),
    [],
  );
  const sendExtras = useCallback(async (): Promise<SendExtras | undefined> => {
    if (!sources.length) return undefined;
    const context = await canvasApi.sendContext(commands.canvasId, id, [...skipped]);
    // The skip is for one message: the next one carries everything again.
    setSkipped(NONE);
    return { attachmentIds: context.attachmentIds, memoryIds: context.memoryIds };
  }, [commands.canvasId, id, skipped, sources.length]);
  const ownChat = () => {
    if (!botId) return;
    setError(undefined);
    chatClient.startConversation(botId).then(
      (c) => void navigate({ to: "/chat/{-$chatId}", params: { chatId: c.id } }),
      (e: unknown) => setError(errorMessage(e)),
    );
  };
  return (
    <>
      <NodeResizer
        isVisible={selected && commands.editable}
        minWidth={300}
        minHeight={240}
        onResizeEnd={(_, p) => commands.resize(id, { x: p.x, y: p.y, w: p.width, h: p.height })}
      />
      <NodeShell nodeId={id} selected={selected} editable={commands.editable}>
        <NodeTitle icon={<ChatCircleTextIcon size={14} />}>
          {conversation.data?.title || t("node.chat")}
        </NodeTitle>
        {conversation.isError && chatNodeProblem(conversation.error) === "failed" ? (
          <div className="space-y-2 p-3 text-xs text-muted-foreground">
            <p role="alert">{t("node.chatFailed")}</p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="nodrag"
              onClick={() => void conversation.refetch()}
            >
              {t("common:retry")}
            </Button>
          </div>
        ) : conversation.isError ? (
          <div className="space-y-2 p-3 text-xs text-muted-foreground">
            <p>{t("node.chatPrivate")}</p>
            {botId ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="nodrag"
                onClick={ownChat}
              >
                {t("node.ownChat")}
              </Button>
            ) : null}
            {error ? (
              <p role="alert" className="text-destructive">
                {error}
              </p>
            ) : null}
          </div>
        ) : live ? (
          // The chat takes the mouse and the wheel for itself: dragging or zooming inside it must not move the board.
          <div className="nodrag nowheel nopan flex min-h-0 flex-1 flex-col">
            <EmbeddedChat
              conversationId={conversationId}
              bot={bot.data ?? undefined}
              label={conversation.data?.title || t("node.chat")}
              emptyText={t("node.chatEmpty")}
              examples={NO_EXAMPLES}
              contextNote={<SendsWith sources={sources} skipped={skipped} onToggle={toggle} />}
              sendExtras={sendExtras}
            />
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col gap-2 p-2.5">
            {botId ? <BotIdentity bot={identity} size={28} /> : null}
            <p className="line-clamp-4 text-xs text-muted-foreground">
              {conversation.data?.preview?.text || t("node.chatSelect")}
            </p>
            <div className="mt-auto">
              <SendsWith sources={sources} skipped={skipped} onToggle={toggle} disabled />
            </div>
          </div>
        )}
      </NodeShell>
    </>
  );
}
