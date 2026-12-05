import { useQuery } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";

import { Button, Input } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { queryClient } from "@/lib/query-client";
import { errorMessage } from "../chat/chat-client";
import { ConfirmButton } from "../shared/ui";
import { settingsApi } from "../studio/settings-api";
import { firecrawlApi, firecrawlQueries, type FirecrawlStatus } from "./firecrawl-api";

type Work = (job: () => Promise<unknown>) => Promise<void>;
type PartProps = { status: FirecrawlStatus; busy: boolean; work: Work };

/** What there is now, in one sentence. */
function Summary({ status }: { status: FirecrawlStatus }) {
  const { t } = useTranslation(["plugins"]);
  const { address, progress } = status;
  if (status.phase === "installing")
    return (
      <p role="status" className="text-pretty">
        {progress
          ? t("firecrawl.installingProgress", { step: progress.text, percent: progress.percent })
          : t("firecrawl.installing")}
      </p>
    );
  if (status.phase === "removing") return <p role="status">{t("firecrawl.removing")}</p>;
  if (status.containers === "running")
    return (
      <p role="status">
        {address ? t("firecrawl.runningAt", { address }) : t("firecrawl.running")}
      </p>
    );
  if (status.containers === "stopped")
    return (
      <p role="status" className="text-pretty">
        {t("firecrawl.stopped")}
      </p>
    );
  if (status.setUp === "yes")
    return (
      <p role="status">
        {address ? t("firecrawl.usesAt", { address }) : t("firecrawl.usesThisServer")}
      </p>
    );
  return <p className="text-pretty text-muted-foreground">{t("firecrawl.notInstalled")}</p>;
}

/** The person who runs the server installs, removes, or points at a Firecrawl of their own. */
function Admin({ status, busy, work }: PartProps) {
  const { t } = useTranslation(["plugins", "common"]);
  const [address, setAddress] = useState<string>();
  const draft = address ?? status.address;
  const installed = status.containers !== "none";
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const value = draft.trim();
    void work(async () => {
      await (value ? settingsApi.save("firecrawlUrl", value) : settingsApi.reset("firecrawlUrl"));
      setAddress(undefined);
      await queryClient.invalidateQueries({ queryKey: ["services"] });
    });
  }
  if (status.phase !== "idle") return null;
  return (
    <div className="space-y-4">
      {status.containers !== "running" && !status.problem && (
        <div className="space-y-2">
          <p className="text-pretty text-muted-foreground">{t("firecrawl.installNote")}</p>
          <Button
            type="button"
            size="sm"
            disabled={busy}
            onClick={() => void work(() => firecrawlApi.send("install"))}
          >
            {status.error ? t("common:tryAgain") : t("firecrawl.install")}
          </Button>
        </div>
      )}
      {status.problem && <p className="text-pretty text-muted-foreground">{status.problem}</p>}
      {installed && (
        <ConfirmButton
          label={t("firecrawl.remove")}
          question={t("firecrawl.removeQuestion")}
          confirmLabel={t("common:remove")}
          onConfirm={() => work(() => firecrawlApi.send("remove"))}
        />
      )}
      {!installed && (
        <form
          onSubmit={save}
          className="space-y-2 border-t pt-4"
          aria-label={t("firecrawl.addressForm")}
        >
          <Input
            title={t("firecrawl.ownAddress")}
            name="firecrawlUrl"
            type="url"
            autoComplete="off"
            // Not translated: an example address.
            placeholder="http://firecrawl.internal:3002"
            value={draft}
            onChange={(e) => setAddress(e.target.value)}
          />
          <div className="flex justify-end">
            <Button type="submit" size="sm" disabled={busy || draft.trim() === status.address}>
              {t("common:save")}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

/** Anybody else asks the person who runs the server. */
function Member({ status, busy, work }: PartProps) {
  const { t } = useTranslation(["plugins"]);
  if (status.setUp === "yes" || status.phase !== "idle") return null;
  if (status.requested)
    return (
      <p role="status" className="text-pretty text-muted-foreground">
        {t("firecrawl.requested")}
      </p>
    );
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      disabled={busy}
      onClick={() => void work(() => firecrawlApi.send("request"))}
    >
      {t("firecrawl.request")}
    </Button>
  );
}

/** The Firecrawl of the Local mode: one for everybody on the server, shown on the plugin's page. */
export function FirecrawlLocal() {
  const { data, error: loadError } = useQuery(firecrawlQueries.status());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const work: Work = async (job) => {
    setBusy(true);
    setError(undefined);
    try {
      await job();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  if (loadError) return <p role="alert">{errorMessage(loadError)}</p>;
  if (!data) return null;
  const Part = data.may === "install" ? Admin : Member;
  const failure = error ?? (data.may === "install" ? data.error : null);
  return (
    <div className="space-y-3 text-sm">
      <Summary status={data} />
      {failure && (
        <p role="alert" className="text-pretty text-destructive">
          {failure}
        </p>
      )}
      <Part status={data} busy={busy} work={work} />
    </div>
  );
}
