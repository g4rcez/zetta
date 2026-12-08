import { useQuery } from "@tanstack/react-query";
import type { NodeProps } from "@xyflow/react";
import { useState } from "react";

import { Button } from "@/components/ui";
import { BotIdentity, useBotIdentity } from "@/components/bot-identity";
import { useTranslation } from "@/i18n";
import { botQueries } from "../../chat/use-bots";
import { errorMessage } from "../../chat/chat-client";
import { useCanvasCommands } from "../canvas-context";
import type { BoardNode } from "../canvas-graph";
import { NodeShell } from "./node-shell";

/** A bot on the board. "Chat" opens a new chat with it beside the node and wires the two together. */
export function BotNode({ id, data, selected }: NodeProps<BoardNode>) {
  const { t } = useTranslation(["canvas", "common"]);
  const commands = useCanvasCommands();
  const botId = data.row.refId ?? "";
  const hint = typeof data.row.data.name === "string" ? data.row.data.name : "";
  const bot = useQuery({ ...botQueries.one(botId), enabled: !!botId });
  const identity = useBotIdentity(botId, bot.data?.name ?? hint);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const missing = bot.isSuccess && bot.data === null;
  return (
    <NodeShell
      nodeId={id}
      selected={selected}
      editable={commands.editable}
      className="justify-center p-2.5"
    >
      {missing ? (
        <p className="text-xs text-muted-foreground">{t("node.botPrivate")}</p>
      ) : (
        <div className="flex items-center gap-2">
          <BotIdentity bot={identity} size={36} className="flex-1" />
          {commands.editable ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="nodrag shrink-0"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                setError(undefined);
                commands
                  .startChat(id)
                  .catch((e: unknown) => setError(errorMessage(e)))
                  .finally(() => setBusy(false));
              }}
            >
              {t("node.startChat")}
            </Button>
          ) : null}
        </div>
      )}
      {error ? (
        <p role="alert" className="mt-1 text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </NodeShell>
  );
}
