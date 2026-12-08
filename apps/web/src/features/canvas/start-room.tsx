import { HashIcon } from "@phosphor-icons/react";
import type { CanvasNodeRow } from "@zetta/core/canvas";
import { useState } from "react";

import { Button, Input } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { errorMessage } from "../chat/chat-client";
import { MentionTextarea } from "../chat/mention";
import { Modal } from "../shared/ui";

/** What to call the room and what it is for. */
function StartRoomDialog({
  count,
  onStart,
  onClose,
}: {
  count: number;
  onStart: (input: { title: string; goal: string }) => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useTranslation(["canvas", "common"]);
  const [title, setTitle] = useState("");
  const [goal, setGoal] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  async function start() {
    setBusy(true);
    setError(undefined);
    try {
      await onStart({ title: title.trim(), goal: goal.trim() });
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title={t("room.title")} onClose={onClose}>
      <form
        className="w-[min(88vw,480px)] space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void start();
        }}
      >
        <p className="text-xs text-muted-foreground">{t("room.intro", { count })}</p>
        <Input
          title={t("room.name")}
          value={title}
          maxLength={120}
          autoFocus
          onChange={(e) => setTitle(e.target.value)}
        />
        <MentionTextarea
          title={t("room.goal")}
          value={goal}
          rows={3}
          onChange={(text) => setGoal(text)}
        />
        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
            {t("common:cancel")}
          </Button>
          <Button type="submit" disabled={busy || !title.trim()}>
            {t("room.start")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * Shown over the board while two or more bots are selected: the action that turns them into a room. The room opens with those bots as its
 * members; its node goes beside them, wired from each.
 */
export function StartRoom({
  bots,
  onStart,
}: {
  bots: readonly CanvasNodeRow[];
  onStart: (
    bots: readonly CanvasNodeRow[],
    input: { title: string; goal: string },
  ) => Promise<void>;
}) {
  const { t } = useTranslation(["canvas"]);
  const [open, setOpen] = useState(false);
  if (bots.length < 2) return null;
  return (
    <>
      <div className="absolute top-3 left-1/2 z-10 -translate-x-1/2">
        <Button type="button" size="sm" onClick={() => setOpen(true)}>
          <HashIcon size={16} aria-hidden={true} />
          {t("room.bar", { count: bots.length })}
        </Button>
      </div>
      {open ? (
        <StartRoomDialog
          count={bots.length}
          onStart={(input) => onStart(bots, input)}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}
