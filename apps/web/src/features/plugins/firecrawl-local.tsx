import { useQuery } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";

import { Button, Input } from "@/components/ui";
import { queryClient } from "@/lib/query-client";
import { errorMessage } from "../chat/chat-client";
import { ConfirmButton } from "../shared/ui";
import { settingsApi } from "../studio/settings-api";
import { firecrawlApi, firecrawlQueries, type FirecrawlStatus } from "./firecrawl-api";

type Work = (job: () => Promise<unknown>) => Promise<void>;
type PartProps = { status: FirecrawlStatus; busy: boolean; work: Work };

/** What there is now, in one sentence. */
function Summary({ status }: { status: FirecrawlStatus }) {
  if (status.phase === "installing")
    return (
      <p role="status" className="text-pretty">
        Installing Firecrawl
        {status.progress ? ` (${status.progress.text}, ${status.progress.percent}%)` : ""}… This can
        take several minutes. You may leave this page.
      </p>
    );
  if (status.phase === "removing") return <p role="status">Removing Firecrawl…</p>;
  if (status.containers === "running")
    return (
      <p role="status">Firecrawl is running{status.address ? ` at ${status.address}` : ""}.</p>
    );
  if (status.containers === "stopped")
    return (
      <p role="status" className="text-pretty">
        Firecrawl is installed but stopped. It starts again when the server restarts, or install it
        again.
      </p>
    );
  if (status.setUp === "yes")
    return (
      <p role="status">
        Local uses the Firecrawl{status.address ? ` at ${status.address}` : " this server has"}.
      </p>
    );
  return (
    <p className="text-pretty text-muted-foreground">
      Firecrawl is not installed on this server yet.
    </p>
  );
}

/** The person who runs the server installs, removes, or points at a Firecrawl of their own. */
function Admin({ status, busy, work }: PartProps) {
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
          <p className="text-pretty text-muted-foreground">
            Zetta downloads Firecrawl and runs it in five containers on this server, reachable only
            from the server itself. It needs about 4 GB of memory and 6 GB of disk.
          </p>
          <Button
            type="button"
            size="sm"
            disabled={busy}
            onClick={() => void work(() => firecrawlApi.send("install"))}
          >
            {status.error ? "Try again" : "Install Firecrawl"}
          </Button>
        </div>
      )}
      {status.problem && <p className="text-pretty text-muted-foreground">{status.problem}</p>}
      {installed && (
        <ConfirmButton
          label="Remove Firecrawl"
          question="Everyone's Local mode stops working. The downloaded images are kept."
          confirmLabel="Remove"
          onConfirm={() => work(() => firecrawlApi.send("remove"))}
        />
      )}
      {!installed && (
        <form onSubmit={save} className="space-y-2 border-t pt-4" aria-label="Firecrawl address">
          <Input
            title="Or use a Firecrawl you run yourself"
            name="firecrawlUrl"
            type="url"
            autoComplete="off"
            placeholder="http://firecrawl.internal:3002"
            value={draft}
            onChange={(e) => setAddress(e.target.value)}
          />
          <div className="flex justify-end">
            <Button type="submit" size="sm" disabled={busy || draft.trim() === status.address}>
              Save
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

/** Anybody else asks the person who runs the server. */
function Member({ status, busy, work }: PartProps) {
  if (status.setUp === "yes" || status.phase !== "idle") return null;
  if (status.requested)
    return (
      <p role="status" className="text-pretty text-muted-foreground">
        You asked the administrator. Catch up tells you when it is running.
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
      Ask the administrator to install it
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
