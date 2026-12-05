import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { AdvancedSection } from "@/components/advanced-section";
import { useTranslation } from "@/i18n";
import { errorMessage } from "../chat/chat-client";
import { pluginsApi, pluginsQueries, type ToolAccess } from "./plugins-api";
import { Alert } from "@g4rcez/components/alert";

/** Which tools of one enabled plugin / MCP server this bot may call: all of them, or only the ones ticked. Loads when opened. */
export function ToolPicker({
  botId,
  serverId,
  name,
  disabled = false,
}: {
  botId: string;
  serverId: string;
  name: string;
  disabled?: boolean;
}) {
  const { t } = useTranslation(["plugins"]);
  const qc = useQueryClient();
  const [opened, setOpened] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState<string>();
  const options = pluginsQueries.toolAccess(botId, serverId);
  const { data: access, error: loadError } = useQuery({ ...options, enabled: opened });
  const error = saveError ?? (loadError ? errorMessage(loadError) : undefined);
  async function save(toolsMode: ToolAccess["toolsMode"], allowedTools: string[]) {
    setBusy(true);
    setSaveError(undefined);
    try {
      const saved = await pluginsApi.setToolAccess(botId, serverId, { toolsMode, allowedTools });
      qc.setQueryData<ToolAccess>(options.queryKey, (a) => (a ? { ...a, ...saved } : a));
    } catch (e) {
      setSaveError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  const off = disabled || busy;
  return (
    <AdvancedSection
      title={
        !access
          ? t("tools.title", { name })
          : access.toolsMode === "all"
            ? t("tools.titleAll", { name })
            : t("tools.titleSelected", { name, count: access.allowedTools.length })
      }
      // Folded for everyone: it is a per-plugin detail, and it only loads once it is opened.
      defaultOpen={false}
      onOpenChange={(open) => {
        if (open) setOpened(true);
      }}
      className="bg-card text-sm"
    >
      <div className="space-y-2">
        {error && <Alert theme="danger">{error}</Alert>}
        {!access && !error && (
          <p className="text-xs text-muted-foreground">{t("general.loading")}</p>
        )}
        {access && (
          <>
            <fieldset className="flex gap-4" disabled={off}>
              <legend className="sr-only">{t("tools.access", { name })}</legend>
              {(["all", "selected"] as const).map((m) => (
                <label key={m} className="flex items-center gap-2">
                  <input
                    type="radio"
                    name={`tools-${serverId}`}
                    className="accent-[var(--primary)]"
                    checked={access.toolsMode === m}
                    onChange={() => void save(m, m === "all" ? [] : access.allowedTools)}
                  />
                  {m === "all" ? t("tools.all") : t("tools.selected")}
                </label>
              ))}
            </fieldset>
            {access.toolsMode === "selected" && (
              <ul className="space-y-1">
                {access.tools.map((tool) => (
                  <li key={tool.name}>
                    <label className="flex items-start gap-2">
                      <input
                        type="checkbox"
                        className="mt-1 accent-[var(--primary)]"
                        disabled={off}
                        checked={access.allowedTools.includes(tool.name)}
                        onChange={(e) =>
                          void save(
                            "selected",
                            e.target.checked
                              ? [...access.allowedTools, tool.name]
                              : access.allowedTools.filter((x) => x !== tool.name),
                          )
                        }
                      />
                      <span className="min-w-0">
                        <span className="font-mono text-xs">{tool.name}</span>
                        {tool.description && (
                          <span className="line-clamp-2 block text-xs text-muted-foreground">
                            {tool.description}
                          </span>
                        )}
                      </span>
                    </label>
                  </li>
                ))}
                {access.tools.length === 0 && (
                  <li className="text-xs text-muted-foreground">{t("tools.none")}</li>
                )}
              </ul>
            )}
          </>
        )}
      </div>
    </AdvancedSection>
  );
}
