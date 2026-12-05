import { Alert } from "@g4rcez/components/alert";
import { ArrowLeftIcon } from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";

import { AdvancedSection } from "@/components/advanced-section";
import { Button, Input } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { errorMessage } from "../chat/chat-client";
import { mailApi, mailQueries, type Detection, type Mailbox } from "./mail-api";
import {
  draftFromDetection,
  EMPTY_SERVERS,
  saveFailure,
  ServerFieldset,
  serverFields,
  type SaveFailure,
  type ServerDraft,
  type ServerProblem,
} from "./mail-servers";

/** Tells what the detected provider needs, with the link where an app password is made. */
export function Guidance({ detection }: { detection: Detection }) {
  const { t } = useTranslation(["mail"]);
  if (detection.status === "invalid") return null;
  return (
    <div role="status" className="space-y-1 rounded-md bg-muted px-3 py-2 text-sm">
      <p className="text-pretty">{detection.message}</p>
      {detection.next?.type === "mailbox" && (
        <p>
          <Link
            to="/mail/$mailboxId"
            params={{ mailboxId: detection.next.mailboxId }}
            className="text-primary underline underline-offset-2"
          >
            {t("openInbox")}
          </Link>
        </p>
      )}
      {detection.next?.type === "plugin" && (
        <p>
          <Link
            to="/plugins/$pluginId"
            params={{ pluginId: detection.next.pluginId }}
            className="text-primary underline underline-offset-2"
          >
            {t("setUp", { provider: "Microsoft" })}
          </Link>
        </p>
      )}
      {detection.appPasswordUrl && (
        <p>
          <a
            href={detection.appPasswordUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary underline underline-offset-2"
          >
            {t("connect.appPassword")}
          </a>
        </p>
      )}
      {detection.confidence === "unchecked" && (
        <p className="text-xs text-muted-foreground">{t("connect.unchecked")}</p>
      )}
    </div>
  );
}

/** What differs between the account kinds; the rest of the hint is the same. */
const ACCOUNT_HINT = {
  google: {
    name: "Google",
    // Not translated: the permission's name as the plugin screen shows it, which comes from the server.
    permission: "Gmail: read messages",
    show: (address: string) => mailApi.showGoogle(address),
    fallback: "app-password",
  },
  microsoft: {
    name: "Microsoft",
    // Not translated: the permission's name as the plugin screen shows it, which comes from the server.
    permission: "Mail: read messages",
    show: (address: string) => mailApi.showMicrosoft(address),
    // Microsoft no longer takes a password over IMAP, so there is no other way to offer.
    fallback: "none",
  },
} as const;

/**
 * What to do with a Gmail or an Outlook or Microsoft 365 address: an account that is already connected in its plugin is a mailbox here by
 * itself (no password), and one that is not is connected once in the plugin. For Gmail the app-password form below stays as the other way.
 */
function AccountHint({
  kind,
  address,
  existing,
  onShown,
}: {
  kind: keyof typeof ACCOUNT_HINT;
  address: string;
  existing: Pick<Mailbox, "id"> | undefined;
  onShown: (id: string) => void;
}) {
  const { t } = useTranslation(["mail"]);
  const w = ACCOUNT_HINT[kind];
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  async function show() {
    setBusy(true);
    setProblem(undefined);
    try {
      onShown((await w.show(address)).id);
    } catch (e) {
      setProblem(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  if (existing)
    return (
      <div role="status" className="space-y-2 rounded-md bg-muted px-3 py-2 text-sm">
        <p className="text-pretty">{t("connect.alreadyHere", { provider: w.name })}</p>
        <Link
          to="/mail/$mailboxId"
          params={{ mailboxId: existing.id }}
          className="text-primary underline underline-offset-2"
        >
          {t("openInbox")}
        </Link>
      </div>
    );
  return (
    <div role="status" className="space-y-2 rounded-md bg-muted px-3 py-2 text-sm">
      <p className="text-pretty">
        {t("connect.viaPlugin", { provider: w.name, permission: w.permission })}
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <Link
          to="/plugins/$pluginId"
          params={{ pluginId: kind }}
          className="text-primary underline underline-offset-2"
        >
          {t("setUp", { provider: w.name })}
        </Link>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => void show()}
        >
          {busy ? t("connect.looking") : t("connect.showIt")}
        </Button>
      </div>
      {problem && (
        <p role="alert" className="text-destructive">
          {problem}
        </p>
      )}
      {w.fallback === "app-password" && (
        <p className="text-xs text-muted-foreground">{t("connect.appPasswordFallback")}</p>
      )}
    </div>
  );
}

/** Connect a mailbox: the address first, then the servers are filled in for it, then the password (sealed before it is sent). */
export function MailConnectPage() {
  const { t } = useTranslation(["mail"]);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [address, setAddress] = useState("");
  const [label, setLabel] = useState("");
  const [password, setPassword] = useState("");
  const [servers, setServers] = useState<ServerDraft>(EMPTY_SERVERS);
  const [touched, setTouched] = useState(false);
  const [detection, setDetection] = useState<Detection>();
  const [detected, setDetected] = useState("");
  const [addressError, setAddressError] = useState<string>();
  const [problem, setProblem] = useState<ServerProblem>();
  const [failure, setFailure] = useState<SaveFailure>();
  const [busy, setBusy] = useState<"detect" | "connect">();
  const boxes = useQuery(mailQueries.mailboxes());

  async function detect() {
    const a = address.trim();
    if (!a || a === detected) return;
    setDetected(a);
    setBusy("detect");
    setAddressError(undefined);
    try {
      const found = await mailApi.detect(a);
      setDetection(found);
      if (found.status !== "microsoft" && !touched)
        setServers((s) => draftFromDetection(found, a, s));
    } catch (e) {
      setDetection(undefined);
      setAddressError(errorMessage(e));
    } finally {
      setBusy(undefined);
    }
  }
  function edit(patch: Partial<ServerDraft>) {
    setTouched(true);
    setServers((s) => ({ ...s, ...patch }));
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    setFailure(undefined);
    setProblem(undefined);
    if (!address.trim()) return setAddressError(t("connect.needAddress"));
    if (!password) return setFailure({ field: "password", message: t("connect.needPassword") });
    const checked = serverFields(servers);
    if (!checked.ok) return setProblem(checked.problem);
    setBusy("connect");
    try {
      const made = await mailApi.connect({
        address: address.trim(),
        ...(label.trim() ? { label: label.trim() } : {}),
        password,
        ...checked.fields,
      });
      setPassword("");
      await qc.invalidateQueries({ queryKey: ["mail", "mailboxes"] });
      await navigate({ to: "/mail/$mailboxId", params: { mailboxId: made.id } });
    } catch (x) {
      const f = saveFailure(x);
      // A refused password is cleared: it is typed again. A server that could not be reached keeps it.
      if (f.field === "password") setPassword("");
      setFailure(f);
    } finally {
      setBusy(undefined);
    }
  }

  // A Microsoft address has no password form: Microsoft turned that off, so it is read through the Microsoft plugin.
  const blocked = detection?.status === "microsoft";
  const accountKind =
    detected === address.trim() &&
    (detection?.status === "google" || detection?.status === "microsoft")
      ? detection.status
      : undefined;
  const viaAccount = accountKind
    ? (boxes.data?.find(
        (m) => m.kind === accountKind && m.address.toLowerCase() === address.trim().toLowerCase(),
      ) ?? (detection?.next?.type === "mailbox" ? { id: detection.next.mailboxId } : undefined))
    : undefined;
  const advancedNeeded =
    failure?.field === "servers" ||
    Boolean(problem) ||
    (detection !== undefined &&
      detection.status !== "microsoft" &&
      (detection.status === "unknown" || !detection.imap || !detection.smtp));
  return (
    <div className="h-full overflow-y-auto">
      <form
        aria-label={t("connectMailbox")}
        onSubmit={(e) => void submit(e)}
        className="mx-auto flex w-full max-w-2xl flex-col gap-5 p-4 md:p-8"
      >
        <Link
          to="/mail"
          className="inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeftIcon aria-hidden="true" className="size-4" />
          {t("title")}
        </Link>
        <header>
          <h1 className="text-2xl text-balance">{t("connectMailbox")}</h1>
          <p className="text-sm text-pretty text-muted-foreground">{t("connect.lede")}</p>
        </header>
        <Input
          title={t("connect.address")}
          name="address"
          type="email"
          autoComplete="off"
          placeholder={t("connect.addressPlaceholder")}
          value={address}
          error={addressError}
          onChange={(e) => setAddress(e.target.value)}
          onBlur={() => void detect()}
        />
        {busy === "detect" && (
          <p role="status" className="text-sm text-muted-foreground">
            {t("connect.lookingUp")}
          </p>
        )}
        {accountKind && (
          <AccountHint
            kind={accountKind}
            address={address.trim()}
            existing={viaAccount}
            onShown={(id) => {
              void qc.invalidateQueries({ queryKey: ["mail", "mailboxes"] });
              void navigate({ to: "/mail/$mailboxId", params: { mailboxId: id } });
            }}
          />
        )}
        {detection && !viaAccount && !blocked && <Guidance detection={detection} />}
        {!blocked && !viaAccount && (
          <>
            <Input
              title={t("connect.name")}
              name="label"
              maxLength={120}
              placeholder={address.trim() || t("connect.namePlaceholder")}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
            />
            <Input
              title={t("connect.password")}
              name="password"
              type="password"
              autoComplete="off"
              value={password}
              error={failure?.field === "password" ? failure.message : undefined}
              onChange={(e) => setPassword(e.target.value)}
            />
            <AdvancedSection title={t("connect.advanced")} defaultOpen={advancedNeeded}>
              <div className="p-3 pt-0">
                <ServerFieldset
                  draft={servers}
                  onChange={edit}
                  {...(problem ? { problem } : {})}
                  {...(failure?.field === "servers" ? { serversError: failure.message } : {})}
                />
              </div>
            </AdvancedSection>
            {failure?.field === "form" && <Alert theme="danger">{failure.message}</Alert>}
            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" disabled={busy !== undefined}>
                {busy === "connect" ? t("connect.checking") : t("connect.submit")}
              </Button>
              <p className="text-xs text-muted-foreground">{t("connect.checkedFirst")}</p>
            </div>
          </>
        )}
      </form>
    </div>
  );
}
