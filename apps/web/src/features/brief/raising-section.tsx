import { Alert } from "@g4rcez/components/alert";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { toast } from "@/lib/notify";
import { errorMessage, type Bot } from "../chat/chat-client";
import { MentionTextarea } from "../chat/mention";
import { Badge, Loading } from "../shared/ui";
import { briefApi, briefQueries } from "./brief-api";

/**
 * What is worth raising with you, for this bot: one line per mark you gave a card it raised (Useful / Not useful), newest first. The bot
 * reads it before it raises anything. You can edit it here; it keeps the newest lines only.
 */
export function RaisingSection({ bot, bots }: { bot: Bot; bots: Bot[] }) {
  const { t } = useTranslation(["brief"]);
  const qc = useQueryClient();
  const query = briefQueries.raising(bot.id);
  const { data, error, isPending } = useQuery(query);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (data) setText(data.lines.join("\n"));
  }, [data]);

  async function run(work: () => Promise<unknown>, done: string) {
    setBusy(true);
    try {
      await work();
      await qc.invalidateQueries({ queryKey: query.queryKey });
      toast.success(done);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  if (isPending) return <Loading />;
  if (error) return <Alert theme="danger">{errorMessage(error)}</Alert>;
  const lines = text.split("\n").filter((l) => l.trim());
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">{t("raising.intro")}</p>
      {data.state === "paused" ? (
        <Alert theme="warn">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>{t("raising.paused", { name: bot.name })}</span>
            <Button
              size="sm"
              disabled={busy}
              onClick={() => void run(() => briefApi.resumeRaising(bot.id), t("raising.resumed"))}
            >
              {t("raising.turnOn")}
            </Button>
          </div>
        </Alert>
      ) : (
        <Badge tone="success">{t("raising.on")}</Badge>
      )}
      <MentionTextarea
        title={t("raising.list")}
        bots={bots}
        rows={6}
        value={text}
        onChange={setText}
        placeholder={t("raising.placeholder")}
      />
      <p className="text-xs text-muted-foreground">
        {t("raising.count", { count: lines.length, max: data.limits.lines })}
      </p>
      <Button
        disabled={busy}
        onClick={() => void run(() => briefApi.saveRaising(bot.id, lines), t("raising.saved"))}
      >
        {t("raising.save")}
      </Button>
    </div>
  );
}
