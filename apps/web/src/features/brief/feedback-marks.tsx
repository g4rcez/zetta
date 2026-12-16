import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import type { AttentionMark } from "@zetta/core/attention-kinds";
import { Button } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { toast } from "@/lib/notify";
import { errorMessage } from "../chat/chat-client";
import { briefApi } from "./brief-api";

const MARKS = [
  { mark: "useful", key: "brief:marks.useful" },
  { mark: "not_useful", key: "brief:marks.notUseful" },
] as const satisfies { mark: AttentionMark; key: string }[];

/**
 * "Was this worth raising?" on a card a bot raised. The mark goes to the bot's list of what is worth raising for this person (shown on the
 * bot's page); a bot whose items keep going unanswered or marked Not useful stops raising everyday items, and a card says so.
 */
export function FeedbackMarks({
  cardId,
  initial,
}: {
  cardId: string;
  initial: AttentionMark | null;
}) {
  const { t } = useTranslation(["brief"]);
  const qc = useQueryClient();
  const [mark, setMark] = useState<AttentionMark | null>(initial);
  const [busy, setBusy] = useState(false);
  async function choose(next: AttentionMark) {
    setBusy(true);
    try {
      const r = await briefApi.mark(cardId, next);
      setMark(next);
      if (r.paused) {
        toast.info(t("marks.paused"));
        await qc.invalidateQueries({ queryKey: ["catch-up"] });
      }
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div
      role="group"
      aria-label={t("marks.question")}
      className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground"
    >
      <span>{t("marks.question")}</span>
      {MARKS.map((m) => (
        <Button
          key={m.mark}
          size="sm"
          variant={mark === m.mark ? "default" : "outline"}
          aria-pressed={mark === m.mark}
          disabled={busy}
          onClick={() => void choose(m.mark)}
        >
          {t(m.key)}
        </Button>
      ))}
    </div>
  );
}
