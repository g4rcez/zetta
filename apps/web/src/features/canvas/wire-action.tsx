import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { Button, Select } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { call, errorMessage } from "../chat/chat-client";
import { BOT_ACCESS_KEY, type BotAccess } from "../memory/memory-api";
import { pluginsApi } from "../plugins/plugins-api";
import { Modal } from "../shared/ui";
import type { WireAction } from "./canvas-actions";

/**
 * Asked when a wire that can do something is drawn. "Connect" does it and draws the line; "Just draw a line" only draws it. The wire is
 * drawn once the choice is made, so a refused action leaves the person on this dialog with the reason, and the line is still theirs to draw.
 */
export function WireActionDialog({
  action,
  onDraw,
  onClose,
}: {
  action: WireAction;
  onDraw: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation(["canvas", "common", "memory"]);
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [level, setLevel] = useState<BotAccess>("suggest");
  async function apply() {
    setBusy(true);
    setError(undefined);
    try {
      if (action.kind === "plugin-to-bot") {
        await pluginsApi.setBound(action.botId, action.pluginId, true);
        await queryClient.invalidateQueries({ queryKey: ["plugins"] });
      } else if (action.kind === "artifact-to-memory") {
        await call(`/api/memory/${encodeURIComponent(action.slug)}/evidence`, "POST", {
          sources: [`artifact:${action.artifactId}`],
        });
        await queryClient.invalidateQueries({ queryKey: ["memory"] });
      } else {
        await call(`/api/memory/${encodeURIComponent(action.slug)}`, "PATCH", { botAccess: level });
        await queryClient.invalidateQueries({ queryKey: ["memory"] });
      }
      onDraw();
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title={t("wire.title")} onClose={onClose}>
      <div className="w-[min(88vw,440px)] space-y-3 text-sm">
        {action.kind === "plugin-to-bot" ? (
          <p>{t("wire.pluginToBot", { bot: action.botName || t("node.bot") })}</p>
        ) : action.kind === "artifact-to-memory" ? (
          <p>{t("wire.artifactToMemory", { item: action.title })}</p>
        ) : (
          <>
            <p>{t("wire.memoryToBot", { item: action.title })}</p>
            <Select
              title={t("wire.access")}
              required={false}
              value={level}
              onChange={(e) => setLevel(e.target.value as BotAccess)}
              options={(Object.keys(BOT_ACCESS_KEY) as BotAccess[]).map((value) => ({
                value,
                label: t(BOT_ACCESS_KEY[value]),
              }))}
            />
          </>
        )}
        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
            {t("common:cancel")}
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              onDraw();
              onClose();
            }}
            disabled={busy}
          >
            {t("wire.justLine")}
          </Button>
          <Button type="button" onClick={() => void apply()} disabled={busy}>
            {t(`wire.apply.${action.kind}`)}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
