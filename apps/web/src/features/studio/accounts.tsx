import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { AdvancedSection } from "@/components/advanced-section";
import { LoadMore } from "@/components/load-more";
import { Button, Input, Select } from "@/components/ui";
import { t, useTranslation } from "@/i18n";
import { flatItems } from "@/lib/page";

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
import { AguiAgents } from "../engine-accounts/agui-agents";

/** The providers that are brands. `compatible` is the one with words. */
const BRAND_NAME: Record<Exclude<Provider, "compatible">, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google",
  openrouter: "OpenRouter",
  deepseek: "DeepSeek",
  github: "GitHub",
};
/** A provider this page does not know reads as the server sent it. */
const providerName = (p: Provider): string =>
  p === "compatible" ? t("studio:accounts.compatibleProvider") : (BRAND_NAME[p] ?? p);
const HARNESS_STATUS = {
  ready: { labelKey: "studio:accounts.status.ready", tone: "success" },
  not_installed: { labelKey: "studio:accounts.status.notInstalled", tone: "danger" },
  needs_login: { labelKey: "studio:accounts.status.needsLogin", tone: "warning" },
  installed: { labelKey: "studio:accounts.status.installed", tone: "neutral" },
} as const satisfies Record<
  Harness["status"],
  { labelKey: string; tone: "success" | "neutral" | "warning" | "danger" }
>;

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
      return t("studio:accounts.guidance.ready");
    case "not_installed":
      return t("studio:accounts.guidance.notInstalled");
    case "needs_login":
      return h.perUserLogin
        ? t("studio:accounts.guidance.needsOwnLogin")
        : t("studio:accounts.guidance.needsServerLogin");
    case "installed":
      return t("studio:accounts.guidance.installed");
  }
}
const connectionState = (s: string) =>
  s === "active" ? t("studio:accounts.inUse") : s === "revoked" ? t("studio:accounts.revoked") : s;

/** One engine: whether the server has it, then your account for it, then the bots that run on it. */
function EngineRow({ harness: h, focus }: { harness: Harness; focus: "on" | "off" }) {
  const { t } = useTranslation(["studio"]);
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
              <span className="font-normal text-muted-foreground">
                {" "}
                · {t("accounts.installedByZetta")}
              </span>
            )}
          </p>
          <p className="break-words text-muted-foreground">{harnessGuidance(h)}</p>
        </div>
        <Badge tone={s.tone}>{t(s.labelKey)}</Badge>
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
  const { t } = useTranslation(["studio"]);
  const { data: rows, error } = useQuery(harnessQueries.list());
  useLoadError(error, onError);
  return (
    <Section title={t("accounts.enginesTitle")} description={t("accounts.enginesDescription")}>
      {!rows && (
        <p role="status" className="text-sm">
          {t("accounts.checking")}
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
  const { t } = useTranslation(["studio", "common"]);
  const qc = useQueryClient();
  const accounts = useInfiniteQuery(connectionsQueries.list());
  const { error: loadError } = accounts;
  useLoadError(loadError, onError);
  /** The first page says whether accounts are set up here. */
  const data = accounts.data?.pages[0];
  const connections = flatItems(accounts.data);
  const [error, setError] = useState<string>();
  const [status, setStatus] = useState<string>();
  const [busy, setBusy] = useState(false);
  const load = () => qc.invalidateQueries({ queryKey: ["connections"] });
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
            label: formText(f, "label").trim() || providerName(provider as Provider),
            sealed,
          }),
      );
      setStatus(t("accounts.saved"));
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
      setStatus(t("accounts.revokedNotice", { label: c.label }));
    } catch (x) {
      setError(errorMessage(x));
    }
    await load();
  }
  return (
    <Section title={t("accounts.title")} description={t("accounts.description")}>
      {data && !data.configured && <Alert theme="warn">{t("accounts.off")}</Alert>}
      {data?.configured && (
        <AdvancedSection title={t("accounts.add")} defaultOpen={connections.length === 0}>
          <form
            onSubmit={(e) => void create(e)}
            autoComplete="off"
            className="grid gap-3 sm:grid-cols-3"
          >
            <Select
              title={t("accounts.provider")}
              required={false}
              name="provider"
              options={(data.providers?.length ? data.providers : [...PROVIDERS]).map((p) => ({
                value: p,
                label: providerName(p),
              }))}
            />
            <Input
              title={t("accounts.secret")}
              name="secret"
              type="password"
              required
              minLength={8}
              maxLength={8000}
              autoComplete="new-password"
              spellCheck={false}
            />
            <Input
              title={t("accounts.name")}
              name="label"
              maxLength={100}
              placeholder={t("accounts.namePlaceholder")}
            />
            <div className="sm:col-span-3">
              <Button type="submit" size="sm" disabled={busy}>
                {busy ? t("common:saving") : t("accounts.save")}
              </Button>
            </div>
          </form>
        </AdvancedSection>
      )}
      {status && <Alert theme="info">{status}</Alert>}
      {error && <Alert theme="danger">{error}</Alert>}
      {data?.configured && connections.length === 0 && <Empty>{t("accounts.empty")}</Empty>}
      <ul className={list}>
        {connections.map((c) => (
          <li
            key={c.id}
            className={`${listItem} flex flex-wrap items-center justify-between gap-2`}
          >
            <span className="min-w-0 break-words">
              <strong>{c.label}</strong> · {providerName(c.provider)} · {connectionState(c.state)}
            </span>
            {c.state === "active" && (
              <ConfirmButton
                size="xs"
                label={t("accounts.revoke")}
                question={t("accounts.revokeQuestion")}
                confirmLabel={t("accounts.revoke")}
                onConfirm={() => revoke(c)}
              />
            )}
          </li>
        ))}
        <LoadMore
          as="li"
          hasMore={accounts.hasNextPage}
          loading={accounts.isFetchingNextPage}
          onMore={() => void accounts.fetchNextPage()}
        />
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
      <AguiAgents />
      <Connections onError={onError} />
    </div>
  );
}
