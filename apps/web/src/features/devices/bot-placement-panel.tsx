import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { Select } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { flatItems } from "@/lib/page";
import { errorMessage, type Bot } from "../chat/chat-client";
import { Loading } from "../shared/ui";
import { computerQueries } from "../studio/studio-queries";
import { placementApi } from "./placement-api";

const SERVER = "server";
const KEY = ["bot-placement"] as const;

/**
 * Where a bot runs, in its settings: on the server (always available), or on one of the owner's computers that the bot is shared with.
 * On a computer the bot's engine (Claude Code) runs there, in a folder of its own, with the person's own sign-in. The choice is saved as
 * soon as it is made, and applies to the next message.
 */
export function BotPlacementPanel({ bot, notify }: { bot: Bot; notify: (m: string) => void }) {
  const { t } = useTranslation(["devices"]);
  const queryClient = useQueryClient();
  const placement = useQuery({
    queryKey: [...KEY, bot.id],
    queryFn: () => placementApi.read(bot.id),
  });
  const list = useInfiniteQuery(computerQueries.devices());
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  if (placement.isPending || list.isPending) return <Loading />;
  if (placement.isError)
    return (
      <p role="alert" className="text-sm text-destructive">
        {errorMessage(placement.error)}
      </p>
    );
  const computers = flatItems(list.data!).filter((d) => d.botIds.includes(bot.id));
  const current = placement.data;
  const value = current.placement === "server" ? SERVER : (current.deviceId ?? "gone");
  const chosen = computers.find((d) => d.id === current.deviceId);
  const options = [
    { value: SERVER, label: t("placement.server") },
    ...computers.map((d) => ({
      value: d.id,
      label: !d.online
        ? `${d.name} (${t("run.offline")})`
        : d.botRuns
          ? d.name
          : `${d.name} (${t("placement.needsSwitch")})`,
    })),
    // A bot placed on a computer that was removed or unshared: shown, so the person sees why it cannot answer.
    ...(current.placement === "computer" && !chosen
      ? [{ value: "gone", label: t("placement.gone"), disabled: true }]
      : []),
  ];

  async function choose(next: string) {
    setError(undefined);
    setSaving(true);
    try {
      const saved = await placementApi.set(bot.id, next === SERVER ? null : next);
      queryClient.setQueryData([...KEY, bot.id], saved);
      notify(
        saved.placement === "server"
          ? t("placement.savedServer")
          : t("placement.savedComputer", { name: saved.deviceName ?? "" }),
      );
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  const note =
    current.placement === "server"
      ? t("placement.serverNote")
      : !chosen
        ? t("placement.goneNote")
        : !chosen.online
          ? t("placement.offlineNote", { name: chosen.name })
          : !chosen.botRuns
            ? t("placement.offNote", { name: chosen.name })
            : t("placement.computerNote", { name: chosen.name });
  return (
    <div className="space-y-3">
      <Select
        title={t("placement.runsOn")}
        required={false}
        className="[@media(pointer:coarse)]:text-base!"
        value={value}
        disabled={saving}
        onChange={(e) => void choose(e.target.value)}
        options={options}
      />
      <p className="text-xs text-muted-foreground">{note}</p>
      {computers.length === 0 && (
        <p className="text-xs text-muted-foreground">
          {t("placement.shareFirst")}{" "}
          <Link to="/studio/$tab" params={{ tab: "computer" }} className="underline">
            {t("placement.openComputers")}
          </Link>
        </p>
      )}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
