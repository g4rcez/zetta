import { useState } from "react";

import { Button } from "@/components/ui";
import { useTranslation } from "@/i18n";

import type { Bot } from "../chat/chat-client";
import { MentionTextarea } from "../chat/mention";

/** The longest outcome the server keeps (`modules/discussions/routes.ts`). */
const MAX_OUTCOME = 2000;

/**
 * How a room ended, asked on the room's own page: the "Resolve" item of its menu opens this and nothing else, so no dialog sits
 * over the page and none is opened from inside the menu. The outcome is free text, so it is the chat's text box (`@bot` works).
 */
export function ResolveForm({
  bots,
  work,
  onSubmit,
  onCancel,
}: {
  bots: Bot[];
  /** `working` while the server answers: the button waits. */
  work: "idle" | "working";
  onSubmit: (outcome: string) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation(["discussions", "common"]);
  const [outcome, setOutcome] = useState("");
  const text = outcome.trim();
  return (
    <form
      aria-label={t("actions.resolve")}
      className="space-y-3 border-b bg-card px-4 py-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (text) onSubmit(text);
      }}
    >
      <MentionTextarea
        autoFocus
        title={t("actions.outcomeQuestion")}
        rows={3}
        maxLength={MAX_OUTCOME}
        bots={bots}
        value={outcome}
        onChange={setOutcome}
      />
      <div className="flex gap-2">
        <Button type="submit" disabled={work === "working" || !text}>
          {t("actions.resolve")}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          {t("common:cancel")}
        </Button>
      </div>
    </form>
  );
}
