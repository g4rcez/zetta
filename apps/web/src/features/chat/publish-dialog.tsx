import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui";
import { useTranslation } from "@/i18n";

import { ApiError, chatClient, errorMessage, type SnapshotPreview } from "./chat-client";
import { Markdown } from "./markdown";
import { Modal } from "../shared/ui";

/** Two-step publish: shows the exact text the team will see, then confirms using the preview hash. */
export function PublishDialog({
  conversationId,
  onClose,
  onPublished,
}: {
  conversationId: string;
  onClose: () => void;
  onPublished: () => void;
}) {
  const { t } = useTranslation(["chat", "common"]);
  const previewQuery = useQuery({
    queryKey: ["conversations", conversationId, "snapshot-preview"],
    queryFn: () => chatClient.previewSnapshot(conversationId),
    // The preview hash must match what the server has now: never reuse an older one.
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const preview: SnapshotPreview | undefined = previewQuery.isFetching
    ? undefined
    : previewQuery.data;
  const [writeError, setError] = useState<string>();
  const error = writeError ?? (previewQuery.error ? errorMessage(previewQuery.error) : undefined);
  const [note, setNote] = useState<string>();
  const [busy, setBusy] = useState(false);
  async function confirm() {
    if (!preview || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await chatClient.publishSnapshot(conversationId, preview.previewHash);
      onPublished();
    } catch (e) {
      if (e instanceof ApiError && e.code === "PREVIEW_MISMATCH") {
        setNote(t("publish.changed"));
        void previewQuery.refetch();
      } else setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title={t("publish.title")} onClose={onClose}>
      <p className="rounded-lg border border-warn/50 p-2">{t("publish.warning")}</p>
      {note && (
        <p role="status" className="text-sm">
          {note}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {!preview && !error && <p role="status">{t("publish.preparing")}</p>}
      {preview && (
        <div className="space-y-2">
          <p className="font-medium">
            {preview.title}{" "}
            <span className="font-normal text-muted-foreground">
              {t("publish.withBot", { name: preview.botName })}
            </span>
          </p>
          <ol
            className="max-h-[40dvh] space-y-2 overflow-y-auto rounded-md border bg-card p-3"
            aria-label={t("publish.textLabel")}
          >
            {preview.parts.map((p) => (
              <li key={p.seq} className="min-w-0 text-sm">
                <p className="text-xs font-semibold">
                  #{p.seq} {p.role === "user" ? t("author.you") : (p.author ?? t("author.bot"))}
                  {p.thread ? t("publish.replyTo", { number: p.thread }) : ""}
                </p>
                <div className="min-w-0 break-words">
                  <Markdown source={p.content} />
                </div>
                {p.attachments?.length ? (
                  <p className="text-xs text-muted-foreground">
                    {t("publish.attached", { names: p.attachments.join(", ") })}
                  </p>
                ) : null}
                {p.reactions && Object.keys(p.reactions).length ? (
                  <p className="text-xs">
                    {Object.entries(p.reactions)
                      .map(([e, n]) => `${e} ${n}`)
                      .join("  ")}
                  </p>
                ) : null}
              </li>
            ))}
          </ol>
        </div>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" size="sm" onClick={onClose}>
          {t("common:cancel")}
        </Button>
        <Button type="button" size="sm" disabled={!preview || busy} onClick={() => void confirm()}>
          {busy ? t("publish.publishing") : t("publish.confirm")}
        </Button>
      </div>
    </Modal>
  );
}
