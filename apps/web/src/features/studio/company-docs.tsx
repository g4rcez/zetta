import { Alert } from "@g4rcez/components/alert";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui";
import { useTranslation } from "@/i18n";

import { call, errorMessage } from "../chat/chat-client";
import { Badge, ConfirmButton, Panel, when } from "../shared/ui";
import { useLoadError } from "./studio-queries";
import { useTimeFormat } from "@/features/preferences/preferences";

type DocsStatus = {
  enabled: boolean;
  status: "idle" | "syncing" | "error" | "needs_auth";
  docs: number;
  pending: number;
  chunks: number;
  lastSyncedAt: string | null;
  lastError: string | null;
};

const STATE = {
  idle: { labelKey: "studio:companyDocs.status.idle", tone: "success" },
  syncing: { labelKey: "studio:companyDocs.status.syncing", tone: "info" },
  error: { labelKey: "studio:companyDocs.status.error", tone: "danger" },
  needs_auth: { labelKey: "studio:companyDocs.status.needsAuth", tone: "warning" },
} as const satisfies Record<
  DocsStatus["status"],
  { labelKey: string; tone: "success" | "info" | "danger" | "warning" }
>;

/** Turns on the index of the user's Google Drive documents. Bots then answer from them and cite them; only this user's chats can read them. */
export function CompanyDocs({ onError }: { onError: (m: string) => void }) {
  const { t } = useTranslation(["studio", "common"]);
  const tf = useTimeFormat();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const { data: s, error } = useQuery({
    queryKey: ["knowledge"],
    queryFn: () => call<DocsStatus>("/api/knowledge"),
    // While files are being read, keep the counts moving.
    refetchInterval: (q) => {
      const d = q.state.data;
      return d?.enabled && (d.status === "syncing" || d.pending) ? 5000 : false;
    },
  });
  useLoadError(error, onError);
  const act = async (path: string, method: "PUT" | "DELETE" | "POST") => {
    setBusy(true);
    try {
      qc.setQueryData(
        ["knowledge"],
        await call<DocsStatus>(path, method, method === "DELETE" ? undefined : {}),
      );
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Panel title={t("companyDocs.title")} description={t("companyDocs.description")}>
      {s && !s.enabled && (
        <Button disabled={busy} onClick={() => void act("/api/knowledge", "PUT")}>
          {t("companyDocs.index")}
        </Button>
      )}
      {s?.enabled && (
        <div className="space-y-3">
          <p className="flex flex-wrap items-center gap-2 text-sm">
            <Badge tone={STATE[s.status].tone}>{t(STATE[s.status].labelKey)}</Badge>
            <span>
              {s.pending
                ? t("companyDocs.indexedWaiting", { count: s.docs, waiting: s.pending })
                : t("companyDocs.indexed", { count: s.docs })}
            </span>
            {s.lastSyncedAt && (
              <span className="text-muted-foreground">
                {t("companyDocs.lastRead", { when: when(s.lastSyncedAt, tf) })}
              </span>
            )}
          </p>
          {s.lastError && (
            <Alert theme="danger">
              {s.status === "needs_auth" ? t("companyDocs.needsAuth") : t("companyDocs.failed")}
            </Alert>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={busy || s.status === "syncing"}
              onClick={() => void act("/api/knowledge/sync", "POST")}
            >
              {t("companyDocs.sync")}
            </Button>
            <ConfirmButton
              label={t("companyDocs.removeIndex")}
              question={t("companyDocs.removeQuestion")}
              confirmLabel={t("common:delete")}
              variant="destructive"
              onConfirm={() => act("/api/knowledge", "DELETE")}
            />
          </div>
        </div>
      )}
    </Panel>
  );
}
