import { CopyIcon, DownloadSimpleIcon, SealCheckIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useRef, useState, type ChangeEvent } from "react";

import { ActionHint } from "@/components/action-hint";
import { Button, Input } from "@/components/ui";
import { intlLocale, useTranslation } from "@/i18n";
import { errorCode } from "../chat/chat-client";
import { Card, Tile, TileGrid } from "../server-monitor/tiles";
import { Loading } from "../shared/ui";
import {
  FINDING_CODES,
  exportUrl,
  governanceQueries,
  verifyPackFile,
  type VerifyResult,
} from "./governance-api";
import { exportBounds, governanceRange, type GovernanceSearch } from "./governance-search";
import { useLoadError } from "./studio-queries";

const FINDING_KEY = {
  event_missing: "studio:governance.finding.event_missing",
  event_added: "studio:governance.finding.event_added",
  event_changed: "studio:governance.finding.event_changed",
  seal_chain_broken: "studio:governance.finding.seal_chain_broken",
  gap: "studio:governance.finding.gap",
  signature_bad: "studio:governance.finding.signature_bad",
  key_unknown: "studio:governance.finding.key_unknown",
  event_unsealed: "studio:governance.finding.event_unsealed",
} as const satisfies Record<(typeof FINDING_CODES)[number], string>;

const downloadLink =
  "inline-flex items-center gap-2 rounded-md border bg-card px-3 py-1.5 text-sm font-medium hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring";

const today = () => new Date().toISOString().slice(0, 10);

function Seals({ onError }: { onError: (m: string) => void }) {
  const { t } = useTranslation(["studio"]);
  const { data, error } = useQuery(governanceQueries.status());
  useLoadError(error, onError);
  if (!data) return <Loading />;
  const when = (iso: string) =>
    new Intl.DateTimeFormat(intlLocale(), { dateStyle: "medium", timeZone: "UTC" }).format(
      new Date(iso),
    );
  return (
    <Card title={t("governance.status.title")}>
      <TileGrid>
        <Tile
          label={t("governance.status.sealedThrough")}
          value={data.sealedThrough ? when(data.sealedThrough) : t("governance.status.never")}
        />
        <Tile label={t("governance.status.seals")} value={String(data.lastSealSeq)} />
        <Tile
          label={t("governance.status.pending")}
          value={String(data.eventsNotSealedYet)}
          note={t("governance.status.pendingNote")}
        />
      </TileGrid>
    </Card>
  );
}

function Export({
  search,
  setSearch,
}: {
  search: GovernanceSearch;
  setSearch: (next: GovernanceSearch, how: "push" | "replace") => void;
}) {
  const { t } = useTranslation(["studio"]);
  const range = governanceRange(search, today());
  const bounds = exportBounds(range);
  const set = (key: "from" | "to") => (e: ChangeEvent<HTMLInputElement>) =>
    setSearch({ ...search, [key]: e.target.value || undefined }, "replace");
  return (
    <Card title={t("governance.export.title")}>
      <p className="text-sm text-muted-foreground">{t("governance.export.help")}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Input
          title={t("governance.export.from")}
          name="from"
          type="date"
          value={range.from}
          onChange={set("from")}
        />
        <Input
          title={t("governance.export.to")}
          name="to"
          type="date"
          value={range.to}
          onChange={set("to")}
        />
      </div>
      {bounds.problem ? (
        <p role="alert" className="text-sm text-destructive">
          {t("governance.export.limit")}
        </p>
      ) : (
        <div className="flex flex-wrap gap-2">
          <a href={exportUrl(bounds, "json")} download className={downloadLink}>
            <DownloadSimpleIcon aria-hidden="true" className="size-4" />
            {t("governance.export.pack")}
          </a>
          <a href={exportUrl(bounds, "csv")} download className={downloadLink}>
            <DownloadSimpleIcon aria-hidden="true" className="size-4" />
            {t("governance.export.csv")}
          </a>
        </div>
      )}
    </Card>
  );
}

type Checked = { kind: "result"; result: VerifyResult } | { kind: "invalid" } | { kind: "failed" };

function Verify() {
  const { t } = useTranslation(["studio"]);
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState<Checked>();
  const choose = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusy(true);
    setChecked(undefined);
    try {
      let pack: unknown;
      try {
        pack = JSON.parse(await file.text());
      } catch {
        setChecked({ kind: "invalid" });
        return;
      }
      setChecked({ kind: "result", result: await verifyPackFile(pack) });
    } catch (error) {
      // The server answers 400 with these codes for a file that is not a pack; anything else is a failure to check.
      const code = errorCode(error);
      setChecked({
        kind: code === "INVALID_PACK" || code === "INVALID_REQUEST" ? "invalid" : "failed",
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title={t("governance.verify.title")}>
      <p className="text-sm text-muted-foreground">{t("governance.verify.help")}</p>
      <input
        ref={input}
        type="file"
        accept="application/json,.json"
        className="sr-only"
        aria-label={t("governance.verify.choose")}
        onChange={(e) => void choose(e)}
      />
      <Button variant="outline" disabled={busy} onClick={() => input.current?.click()}>
        <SealCheckIcon aria-hidden="true" className="size-4" />
        {busy ? t("governance.verify.checking") : t("governance.verify.choose")}
      </Button>
      <div aria-live="polite" className="space-y-2 text-sm">
        {checked?.kind === "invalid" && <p role="alert">{t("governance.verify.invalid")}</p>}
        {checked?.kind === "failed" && <p role="alert">{t("governance.verify.failed")}</p>}
        {checked?.kind === "result" && (
          <>
            <p className={checked.result.ok ? "font-medium" : "font-medium text-destructive"}>
              {checked.result.ok
                ? t("governance.verify.intact", {
                    seals: checked.result.sealsChecked,
                    events: checked.result.eventsChecked,
                  })
                : t("governance.verify.broken")}
            </p>
            <ul className="space-y-1 text-muted-foreground">
              {checked.result.findings.map((f, i) => (
                <li key={`${f.code}-${f.seq ?? i}-${i}`}>
                  {t(FINDING_KEY[f.code], { seq: f.seq ?? 0 })}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </Card>
  );
}

function PublicKey({ onError }: { onError: (m: string) => void }) {
  const { t } = useTranslation(["studio"]);
  const { data, error } = useQuery(governanceQueries.key());
  const [copied, setCopied] = useState<string>();
  useLoadError(error, onError);
  if (!data) return null;
  const copy = (id: string, text: string) => {
    void navigator.clipboard?.writeText(text).then(
      () => setCopied(id),
      () => setCopied(undefined),
    );
  };
  return (
    <Card title={t("governance.key.title")}>
      <p className="text-sm text-muted-foreground">{t("governance.key.help")}</p>
      <ul className="space-y-3">
        {data.keys.map((k) => (
          <li key={k.id} className="space-y-1">
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>{t("governance.key.id", { id: k.id.slice(-8) })}</span>
              <ActionHint label={t("governance.key.copy")}>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t("governance.key.copy")}
                  onClick={() => copy(k.id, k.publicKey)}
                >
                  <CopyIcon aria-hidden="true" className="size-4" />
                </Button>
              </ActionHint>
            </div>
            <code className="block break-all rounded-md bg-muted px-3 py-2 font-mono text-xs">
              {k.publicKey}
            </code>
            {copied === k.id && (
              <p role="status" className="text-xs text-muted-foreground">
                {t("governance.key.copied")}
              </p>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** Governance: the sealed activity trail. Where the chain stands, the export as evidence, and a check of a copy. Administrators only. */
export function Governance({
  onError,
  search,
  setSearch,
}: {
  onError: (m: string) => void;
  search: GovernanceSearch;
  setSearch: (next: GovernanceSearch, how: "push" | "replace") => void;
}) {
  const { t } = useTranslation(["studio"]);
  return (
    <section aria-label={t("governance.region")} className="space-y-4">
      <p className="text-sm text-muted-foreground">{t("governance.intro")}</p>
      <Seals onError={onError} />
      <Export search={search} setSearch={setSearch} />
      <Verify />
      <PublicKey onError={onError} />
    </section>
  );
}
