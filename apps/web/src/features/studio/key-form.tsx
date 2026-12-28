import { useState, type ReactNode } from "react";

import { Button } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { errorMessage } from "../chat/chat-client";

type Message = { kind: "ok" | "error"; text: string };
type Work = "save" | "key" | "test";

export function Note({
  children,
  role,
}: {
  children: ReactNode;
  role?: "status" | "alert" | "note";
}) {
  return (
    <p role={role} className="text-xs text-pretty text-muted-foreground">
      {children}
    </p>
  );
}

/** What the forms of an installation setting with a write-only key share: the key being typed, what runs now, and what came of it. */
export function useKeyForm(onSaveKey: (secret: string) => Promise<void>) {
  const { t } = useTranslation(["studio"]);
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState<Work | undefined>();
  const [message, setMessage] = useState<Message>();

  /** `done` says what to show after the work: a text means it went well. */
  async function run<T>(what: Work, work: () => Promise<T>, done: (r: T) => string | Message) {
    setBusy(what);
    setMessage(undefined);
    try {
      const said = done(await work());
      setMessage(typeof said === "string" ? { kind: "ok", text: said } : said);
    } catch (e) {
      setMessage({ kind: "error", text: errorMessage(e) });
    } finally {
      setBusy(undefined);
    }
  }
  function saveKey() {
    const value = secret;
    // The field is cleared at once: the page never keeps a key it sent.
    setSecret("");
    void run(
      "key",
      () => onSaveKey(value),
      () => t("key.saved"),
    );
  }
  return {
    secret,
    setSecret,
    busy,
    message,
    clearMessage: () => setMessage(undefined),
    run,
    saveKey,
  };
}
type KeyForm = ReturnType<typeof useKeyForm>;

/** Save and remove the key, and whether there is one. */
export function KeyActions({
  form: { secret, busy, run, saveKey },
  isSet,
  minLength,
  note,
  onRemoveKey,
}: {
  form: KeyForm;
  isSet: boolean;
  minLength: number;
  note: string;
  onRemoveKey: () => Promise<void>;
}) {
  const { t } = useTranslation(["studio"]);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        type="button"
        size="sm"
        variant="secondary"
        disabled={busy !== undefined || secret.length < minLength}
        onClick={saveKey}
      >
        {t("key.save")}
      </Button>
      {isSet && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy !== undefined}
          onClick={() => void run("key", onRemoveKey, () => t("key.removed"))}
        >
          {t("key.remove")}
        </Button>
      )}
      <Note>{note}</Note>
    </div>
  );
}

export function FormMessage({ message }: { message: Message | undefined }) {
  if (!message) return null;
  return (
    <p
      role={message.kind === "error" ? "alert" : "status"}
      className={
        message.kind === "error"
          ? "mr-auto text-sm text-destructive"
          : "mr-auto text-sm text-muted-foreground"
      }
    >
      {message.text}
    </p>
  );
}
