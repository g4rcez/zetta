import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { AdvancedSection } from "@/components/advanced-section";
import { Button, Input, Select } from "@/components/ui";

import {
  call,
  errorMessage,
  PROVIDERS,
  sendSealed,
  type Connection,
  type Provider,
} from "../chat/chat-client";
import { Badge, ConfirmButton, Empty, list, listItem } from "../shared/ui";
import { Alert } from "@g4rcez/components/alert";
import { connectionsQueries, harnessQueries, useLoadError, type Harness } from "./studio-queries";
import { formText } from "../shared/form-data";
import { EngineAccountArea } from "../engine-accounts/agent-accounts";
import { BotsOnEngine, EngineInstallStep } from "../engine-accounts/engine-setup";

const PROVIDER_NAME: Record<Provider, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google",
  openrouter: "OpenRouter",
  deepseek: "DeepSeek",
  github: "GitHub",
  compatible: "A model on my own server",
};
const HARNESS_STATUS: Record<
  Harness["status"],
  { label: string; tone: "success" | "neutral" | "warning" | "danger" }
> = {
  ready: { label: "Ready", tone: "success" },
  not_installed: { label: "Not installed", tone: "danger" },
  needs_login: { label: "Needs sign-in", tone: "warning" },
  installed: { label: "Installed", tone: "neutral" },
};

/** A titled block without card chrome: its rows carry the border. */
const Section = ({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: React.ReactNode;
}) => (
  <section aria-label={title} className="min-w-0 space-y-3">
    <header>
      <h3 className="text-base font-medium">{title}</h3>
      <p className="text-sm text-pretty text-muted-foreground">{description}</p>
    </header>
    {children}
  </section>
);
/** Distinct, plain guidance per status (used when the server sends none). */
export function harnessGuidance(h: Harness): string {
  if (h.guidance) return h.guidance;
  switch (h.status) {
    case "ready":
      return "Worked on your last run. Nothing to do.";
    case "not_installed":
      return "This tool is not installed on the server. Ask the administrator to install it.";
    case "needs_login":
      return h.perUserLogin
        ? "Your last run asked for a sign-in. Sign in to this tool with your own account, then chat again."
        : "Your last run asked for a sign-in. Ask the administrator to sign this tool in on the server.";
    case "installed":
      return "Installed on the server. Choose it for a bot to start using it.";
  }
}
const CONNECTION_STATE = (s: string) =>
  s === "active" ? "In use" : s === "revoked" ? "Revoked" : s;

/** One engine: whether the server has it, then your account for it, then the bots that run on it. */
function EngineRow({ harness: h, focus }: { harness: Harness; focus: "on" | "off" }) {
  const s = HARNESS_STATUS[h.status];
  const row = useRef<HTMLLIElement>(null);
  // A failed reply or a Catch up card leads here for one engine: bring it into view.
  useEffect(() => {
    if (focus === "on") row.current?.scrollIntoView?.({ block: "start" });
  }, [focus]);
  return (
    <li
      ref={row}
      aria-current={focus === "on" ? "true" : undefined}
      className={`${listItem} space-y-3 ${focus === "on" ? "border-primary" : ""}`}
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="font-medium">
            {h.label}
            {h.version && <span className="font-normal text-muted-foreground"> · {h.version}</span>}
            {h.source === "zetta" && (
              <span className="font-normal text-muted-foreground"> · installed by Zetta</span>
            )}
          </p>
          <p className="break-words text-muted-foreground">{harnessGuidance(h)}</p>
        </div>
        <Badge tone={s.tone}>{s.label}</Badge>
      </div>
      <EngineInstallStep harness={h} />
      <EngineAccountArea engine={h.harness} label={h.label} />
      {focus === "on" && h.status !== "not_installed" && (
        <BotsOnEngine engine={h.harness} label={h.label} />
      )}
    </li>
  );
}

function Harnesses({ onError, engine }: { onError: (m: string) => void; engine?: string }) {
  const { data: rows, error } = useQuery(harnessQueries.list());
  useLoadError(error, onError);
  return (
    <Section
      title="Bot engines"
      description="The tools that run your bots, and your own account for each. Each bot picks an engine in its settings."
    >
      {!rows && (
        <p role="status" className="text-sm">
          Checking…
        </p>
      )}
      <ul className={list}>
        {rows?.map((h) => (
          <EngineRow key={h.harness} harness={h} focus={h.harness === engine ? "on" : "off"} />
        ))}
      </ul>
    </Section>
  );
}

function Connections({ onError }: { onError: (m: string) => void }) {
  const qc = useQueryClient();
  const { data, error: loadError } = useQuery(connectionsQueries.list());
  useLoadError(loadError, onError);
  const [error, setError] = useState<string>();
  const [status, setStatus] = useState<string>();
  const [busy, setBusy] = useState(false);
  const load = () => qc.invalidateQueries({ queryKey: connectionsQueries.list().queryKey });
  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget,
      f = new FormData(form);
    setBusy(true);
    setError(undefined);
    setStatus(undefined);
    try {
      const provider = formText(f, "provider");
      await sendSealed(
        `connection.create:${provider}`,
        { secret: formText(f, "secret") },
        (sealed) =>
          call("/api/connections", "POST", {
            provider,
            label: formText(f, "label").trim() || (PROVIDER_NAME[provider as Provider] ?? provider),
            sealed,
          }),
      );
      setStatus("Account saved. The key is stored encrypted and will not be shown again.");
      await load();
    } catch (x) {
      setError(errorMessage(x));
    } finally {
      form.reset();
      setBusy(false);
    } // the secret field is always cleared
  }
  async function revoke(c: Connection) {
    setError(undefined);
    setStatus(undefined);
    try {
      await call(`/api/connections/${c.id}/revoke`, "POST", { expectedRevision: c.revision });
      setStatus(`Revoked ${c.label}.`);
    } catch (x) {
      setError(errorMessage(x));
    }
    await load();
  }
  return (
    <Section
      title="Connected accounts"
      description="Keys for AI providers that your bots may use. Only you can use yours, and a saved key is never shown again."
    >
      {data && !data.configured && (
        <Alert theme="warn">
          Accounts are turned off on this server. The administrator must set ZETTA_CONNECTION_KEY
          before keys can be saved.
        </Alert>
      )}
      {data?.configured && (
        <AdvancedSection title="Add an account" defaultOpen={data.connections.length === 0}>
          <form
            onSubmit={(e) => void create(e)}
            autoComplete="off"
            className="grid gap-3 sm:grid-cols-3"
          >
            <Select
              title="Provider"
              required={false}
              name="provider"
              options={(data.providers?.length ? data.providers : [...PROVIDERS]).map((p) => ({
                value: p,
                label: PROVIDER_NAME[p] ?? p,
              }))}
            />
            <Input
              title="Secret key"
              name="secret"
              type="password"
              required
              minLength={8}
              maxLength={8000}
              autoComplete="new-password"
              spellCheck={false}
            />
            <Input
              title="Name (optional)"
              name="label"
              maxLength={100}
              placeholder="Defaults to the provider"
            />
            <div className="sm:col-span-3">
              <Button type="submit" size="sm" disabled={busy}>
                {busy ? "Saving…" : "Save account"}
              </Button>
            </div>
          </form>
        </AdvancedSection>
      )}
      {status && <Alert theme="info">{status}</Alert>}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {data?.configured && data.connections.length === 0 && <Empty>No accounts yet.</Empty>}
      <ul className={list}>
        {data?.connections.map((c) => (
          <li
            key={c.id}
            className={`${listItem} flex flex-wrap items-center justify-between gap-2`}
          >
            <span className="min-w-0 break-words">
              <strong>{c.label}</strong> · {PROVIDER_NAME[c.provider] ?? c.provider} ·{" "}
              {CONNECTION_STATE(c.state)}
            </span>
            {c.state === "active" && (
              <ConfirmButton
                size="xs"
                label="Revoke"
                question="Revoke this account? Bots using it will stop working."
                confirmLabel="Revoke"
                onConfirm={() => revoke(c)}
              />
            )}
          </li>
        ))}
      </ul>
    </Section>
  );
}

export function Accounts({
  onError,
  engine,
}: {
  onError: (m: string) => void;
  /** The engine the address points at (`?engine=`). */
  engine?: string;
}) {
  return (
    <div className="space-y-6">
      <Harnesses onError={onError} engine={engine} />
      <Connections onError={onError} />
    </div>
  );
}
