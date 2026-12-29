import {
  ArrowRight,
  ArrowsLeftRight,
  CheckCircle,
  Copy,
  FolderOpen,
  HardDrives,
  Key,
  LockSimple,
  Plus,
  Robot,
  ShieldCheck,
  Terminal,
  UsersThree,
  type Icon,
} from "@phosphor-icons/react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState, type FormEvent, type ReactNode } from "react";

import { BotIdentity } from "@/components/bot-identity";
import { EditorField } from "@/components/editor/editor";
import { LoadMore } from "@/components/load-more";
import { Button, Input, Select } from "@/components/ui";
import { Trans, useTranslation } from "@/i18n";
import { flatItems } from "@/lib/page";

import { call, errorMessage, sendSealed } from "../chat/chat-client";
import { useBotsById } from "../chat/use-bots";
import { ConfirmButton } from "../shared/ui";
import { SearchBotPicker } from "@/components/bot-picker-pages";
import { formText } from "../shared/form-data";
import {
  computerQueries,
  useLoadError,
  type HostKeyCandidate,
  type Machine,
  type MachineKind,
} from "./studio-queries";

// Not translated: the labels are protocol names.
const KINDS = {
  ssh: {
    label: "SSH",
    Icon: Terminal,
    summaryKey: "studio:machines.kind.ssh.summary",
    detailKey: "studio:machines.kind.ssh.detail",
    secret: "key",
  },
  sftp: {
    label: "SFTP",
    Icon: FolderOpen,
    summaryKey: "studio:machines.kind.sftp.summary",
    detailKey: "studio:machines.kind.sftp.detail",
    secret: "key",
  },
  ftp: {
    label: "FTP",
    Icon: ArrowsLeftRight,
    summaryKey: "studio:machines.kind.ftp.summary",
    detailKey: "studio:machines.kind.ftp.detail",
    secret: "password",
  },
} as const satisfies Record<
  MachineKind,
  { label: string; Icon: Icon; summaryKey: string; detailKey: string; secret: "key" | "password" }
>;
const KIND_ORDER: MachineKind[] = ["ssh", "sftp", "ftp"];
const usesKey = (kind: MachineKind) => KINDS[kind].secret === "key";

/** The icon of a kind of access, on a quiet tile. */
function KindTile({ kind, size = 40 }: { kind: MachineKind; size?: 32 | 40 }) {
  const { Icon: Glyph } = KINDS[kind];
  return (
    <span
      aria-hidden
      className={`grid shrink-0 place-items-center rounded-lg bg-primary/10 text-primary ${size === 40 ? "size-10" : "size-8"}`}
    >
      <Glyph size={size === 40 ? 24 : 20} weight="duotone" />
    </span>
  );
}

/** Who does what, so nobody has to guess where the key goes. */
function HowItWorks() {
  const { t } = useTranslation(["studio"]);
  const steps: { Icon: Icon; title: string; text: string }[] = [
    { Icon: Robot, title: t("machines.steps.botTitle"), text: t("machines.steps.botText") },
    // Not translated: the product's name.
    { Icon: ShieldCheck, title: "Zetta", text: t("machines.steps.zettaText") },
    {
      Icon: HardDrives,
      title: t("machines.steps.serverTitle"),
      text: t("machines.steps.serverText"),
    },
  ];
  return (
    <div className="space-y-3">
      <ol className="grid items-start gap-3 sm:grid-cols-[1fr_auto_1fr_auto_1fr]">
        {steps.flatMap(({ Icon: Glyph, title, text }, i) => [
          <li key={title} className="flex items-start gap-3">
            <span
              aria-hidden
              className="grid size-8 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary"
            >
              <Glyph size={20} weight="duotone" />
            </span>
            <span className="text-sm">
              <strong className="block font-medium">{title}</strong>
              <span className="text-muted-foreground">{text}</span>
            </span>
          </li>,
          i < steps.length - 1 ? (
            <li
              key={`${title}-next`}
              aria-hidden
              className="hidden self-center text-muted-foreground sm:block"
            >
              <ArrowRight size={16} />
            </li>
          ) : null,
        ])}
      </ol>
      <p className="flex items-center gap-2 text-xs text-muted-foreground">
        <LockSimple size={16} aria-hidden />
        {t("machines.neverSees")}
      </p>
    </div>
  );
}

/** The kind of access, as three cards a person can compare. */
function KindPicker({
  kind,
  onChange,
}: {
  kind: MachineKind;
  onChange: (kind: MachineKind) => void;
}) {
  const { t } = useTranslation(["studio"]);
  return (
    <fieldset className="grid gap-2 sm:grid-cols-3">
      <legend className="sr-only">{t("machines.kindOfAccess")}</legend>
      {KIND_ORDER.map((k) => {
        const { label, summaryKey, detailKey } = KINDS[k];
        const picked = k === kind;
        return (
          <label
            key={k}
            className={`relative flex cursor-pointer flex-col gap-2 rounded-lg border p-4 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring ${picked ? "border-primary bg-primary/5" : "hover:bg-accent"}`}
          >
            <input
              type="radio"
              name="machine-kind"
              value={k}
              checked={picked}
              onChange={() => onChange(k)}
              className="sr-only"
            />
            <span className="flex items-center gap-3">
              <KindTile kind={k} size={32} />
              <span className="text-sm font-medium">{label}</span>
              {picked && (
                <CheckCircle
                  size={20}
                  weight="fill"
                  aria-label={t("machines.selected")}
                  className="ml-auto text-primary"
                />
              )}
            </span>
            <span className="text-sm font-medium">{t(summaryKey)}</span>
            <span className="text-xs text-muted-foreground">{t(detailKey)}</span>
          </label>
        );
      })}
    </fieldset>
  );
}

/** A numbered part of the form: what to do, and why, before the fields. */
function Part({
  n,
  Glyph,
  title,
  hint,
  children,
}: {
  n: number;
  Glyph: Icon;
  title: string;
  hint: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="space-y-3">
      <header className="flex items-start gap-3">
        <span
          aria-hidden
          className="grid size-6 shrink-0 place-items-center rounded-full bg-primary text-xs font-medium text-primary-foreground"
        >
          {n}
        </span>
        <div className="space-y-1">
          <h3 className="flex items-center gap-2 text-sm font-medium">
            <Glyph size={16} aria-hidden className="text-muted-foreground" />
            {title}
          </h3>
          <p className="text-xs text-muted-foreground">{hint}</p>
        </div>
      </header>
      <div className="space-y-3 pl-9">{children}</div>
    </section>
  );
}

/** The secret box: a private key is pasted text, a password is a password field. Both are sealed before they leave the page. */
function SecretField({ kind, name, title }: { kind: MachineKind; name: string; title: string }) {
  const { t } = useTranslation(["studio"]);
  return usesKey(kind) ? (
    // Plain on purpose: a pasted private key. It is not natural-language text and must never be sent to the chat.
    <EditorField
      title={title}
      name={name}
      required
      rows={6}
      // Not translated: the first line of a private key file.
      placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
      info={t("machines.keyInfo")}
    />
  ) : (
    <Input
      title={title}
      name={name}
      type="password"
      required
      maxLength={512}
      autoComplete="new-password"
      spellCheck={false}
      info={t("machines.passwordInfo")}
    />
  );
}

/** The bots a machine is shared with, drawn as bots (avatar and name), or a plain sentence when there are none. */
export function SharedWith({ ids }: { ids: string[] }) {
  const { t } = useTranslation(["studio"]);
  const { bots: shared, loaded } = useBotsById(ids);
  // Until the answer is in, "not shared" would be wrong.
  if (!loaded && !shared.length) return null;
  if (!shared.length)
    return (
      <p className="flex items-center gap-2 text-xs text-muted-foreground">
        <LockSimple size={16} aria-hidden />
        {t("machines.notShared")}
      </p>
    );
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span className="flex items-center gap-1 text-xs text-muted-foreground">
        <UsersThree size={16} aria-hidden />
        {t("machines.sharedWith")}
      </span>
      {shared.map((b) => (
        <BotIdentity key={b.id} bot={b} size={16} />
      ))}
    </div>
  );
}

/** Machines your bots can reach through Zetta: the server holds the key or password, the bot only names the machine. */
export function MachinesPanel({ onError }: { onError: (m: string) => void }) {
  const { t } = useTranslation(["studio", "common"]);
  const qc = useQueryClient();
  const list = useInfiniteQuery(computerQueries.machines());
  const { error } = list;
  const machines = list.data && flatItems(list.data);
  useLoadError(error, onError);
  const reload = () => qc.invalidateQueries({ queryKey: computerQueries.machines().queryKey });
  const form = useRef<HTMLFormElement>(null);
  const [adding, setAdding] = useState(false);
  const [kind, setKind] = useState<MachineKind>("ssh");
  const [keys, setKeys] = useState<HostKeyCandidate[]>();
  const [hostKey, setHostKey] = useState("");
  const [shareWith, setShareWith] = useState<string[]>([]);
  const [busy, setBusy] = useState<string>();
  const [notice, setNotice] = useState<{ text: string; publicKey?: string }>();
  const [publicKeys, setPublicKeys] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<{ id: string; what: "secret" | "share" }>();
  const [draftBots, setDraftBots] = useState<string[]>([]);

  const formOpen = adding || machines?.length === 0;
  const values = () => {
    const f = new FormData(form.current!);
    return {
      host: formText(f, "host").trim(),
      port: formText(f, "port").trim(),
    };
  };
  async function scan() {
    const { host, port } = values();
    if (!host) return;
    setBusy("scan");
    setKeys(undefined);
    try {
      const r = await call<{ keys: HostKeyCandidate[] }>("/api/computer/machines/scan", "POST", {
        host,
        port: Number(port) || 22,
      });
      setKeys(r.keys);
      setHostKey(r.keys[0]?.key ?? "");
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setBusy(undefined);
    }
  }
  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    // React clears `currentTarget` after the first await, so the form is kept here.
    const element = e.currentTarget;
    const f = new FormData(element);
    setBusy("create");
    setNotice(undefined);
    try {
      const secret = formText(f, "secret");
      const port = formText(f, "port").trim();
      const r = await sendSealed(`machine.create:${kind}`, { secret }, (sealed) =>
        call<{ machine: Machine & { publicKey: string | null } }>(
          "/api/computer/machines",
          "POST",
          {
            name: formText(f, "name").trim(),
            kind,
            host: formText(f, "host").trim(),
            ...(port ? { port: Number(port) } : {}),
            username: formText(f, "username").trim(),
            ...(usesKey(kind) ? { hostKey } : {}),
            botIds: shareWith,
            sealed,
          },
        ),
      );
      setNotice({
        text: t("machines.added", { name: r.machine.name }),
        ...(r.machine.publicKey ? { publicKey: r.machine.publicKey } : {}),
      });
      setKeys(undefined);
      setShareWith([]);
      setAdding(false);
      await reload();
    } catch (x) {
      onError(errorMessage(x));
    } finally {
      // The secret field is always cleared, success or not.
      element.reset();
      setBusy(undefined);
    }
  }
  async function replace(m: Machine, e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const secret = formText(new FormData(e.currentTarget), "secret");
    setBusy(m.id);
    try {
      const r = await sendSealed(`machine.secret:${m.id}`, { secret }, (sealed) =>
        call<{ machine: { publicKey: string | null } }>(
          `/api/computer/machines/${m.id}/secret`,
          "PUT",
          { sealed },
        ),
      );
      if (r.machine.publicKey) setPublicKeys((p) => ({ ...p, [m.id]: r.machine.publicKey! }));
      setEditing(undefined);
      setNotice({
        text: t(usesKey(m.kind) ? "machines.replacedKey" : "machines.replacedPassword", {
          name: m.name,
        }),
      });
    } catch (x) {
      onError(errorMessage(x));
    } finally {
      setBusy(undefined);
    }
  }
  async function saveShare(m: Machine) {
    setBusy(m.id);
    try {
      await call(`/api/computer/machines/${m.id}/bots`, "PUT", { botIds: draftBots });
      setEditing(undefined);
      setNotice({
        text: draftBots.length
          ? t("machines.sharedCount", { name: m.name, count: draftBots.length })
          : t("machines.notSharedNow", { name: m.name }),
      });
      await reload();
    } catch (x) {
      onError(errorMessage(x));
    } finally {
      setBusy(undefined);
    }
  }
  async function showPublicKey(m: Machine) {
    try {
      const r = await call<{ publicKey: string }>(`/api/computer/machines/${m.id}/public-key`);
      setPublicKeys((p) => ({ ...p, [m.id]: r.publicKey }));
    } catch (x) {
      onError(errorMessage(x));
    }
  }
  async function remove(m: Machine) {
    try {
      await call(`/api/computer/machines/${m.id}`, "DELETE");
      setNotice({ text: t("machines.deleted", { name: m.name }) });
    } catch (x) {
      onError(errorMessage(x));
    }
    await reload();
  }
  const copy = (text: string) => void navigator.clipboard?.writeText(text).catch(() => undefined);

  return (
    <section aria-label={t("machines.title")} className="space-y-4 rounded-lg border bg-card p-4">
      <header className="flex items-start gap-3">
        <span
          aria-hidden
          className="grid size-10 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary"
        >
          <HardDrives size={24} weight="duotone" />
        </span>
        <div className="space-y-1">
          <h2 className="text-base font-medium">{t("machines.title")}</h2>
          <p className="text-sm text-muted-foreground">{t("machines.description")}</p>
        </div>
        {!formOpen && (
          <Button size="sm" className="ml-auto" onClick={() => setAdding(true)}>
            <Plus size={16} aria-hidden /> {t("machines.addMachine")}
          </Button>
        )}
      </header>

      <HowItWorks />

      {notice && (
        <div role="status" className="space-y-2 border-l-2 border-primary pl-4 text-sm">
          <p className="flex items-start gap-2">
            <CheckCircle size={20} weight="fill" aria-hidden className="shrink-0 text-primary" />
            {notice.text}
          </p>
          {notice.publicKey && (
            <div className="space-y-1 pl-7">
              <p className="text-xs text-muted-foreground">
                <Trans t={t} i18nKey="machines.lastStep" components={{ code: <code /> }} />
              </p>
              <div className="flex items-start gap-2">
                <code className="block min-w-0 flex-1 select-all break-all rounded bg-muted/50 px-2 py-1 text-xs">
                  {notice.publicKey}
                </code>
                {/* No hint: it shows the text Copy. */}
                <Button
                  size="sm"
                  variant="outline"
                  aria-label={t("machines.copyPublicKey")}
                  onClick={() => copy(notice.publicKey!)}
                >
                  <Copy size={16} aria-hidden /> {t("common:copy")}
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      {machines && machines.length > 0 && (
        <ul aria-label={t("machines.yourMachines")} className="divide-y border-y">
          {machines.map((m) => (
            <li key={m.id} className="space-y-3 py-4 text-sm">
              <div className="flex flex-wrap items-start gap-3">
                <KindTile kind={m.kind} />
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <strong className="font-medium">{m.name}</strong>
                    <span className="rounded-sm bg-muted px-2 text-xs font-medium">
                      {KINDS[m.kind].label}
                    </span>
                  </div>
                  <p className="break-all text-xs text-muted-foreground">
                    {m.username}@{m.host}:{m.port}
                  </p>
                  {m.fingerprint && (
                    <p className="flex items-center gap-1 break-all text-xs text-muted-foreground">
                      <ShieldCheck size={16} aria-hidden className="shrink-0" />
                      {t("machines.hostKey", { fingerprint: m.fingerprint })}
                    </p>
                  )}
                </div>
                <span className="ml-auto flex flex-wrap items-center gap-1">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setDraftBots(m.botIds);
                      setEditing(
                        editing?.id === m.id && editing.what === "share"
                          ? undefined
                          : { id: m.id, what: "share" },
                      );
                    }}
                  >
                    <UsersThree size={16} aria-hidden /> {t("machines.share")}
                  </Button>
                  {usesKey(m.kind) && (
                    <Button size="sm" variant="outline" onClick={() => void showPublicKey(m)}>
                      <Key size={16} aria-hidden /> {t("machines.publicKey")}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      setEditing(
                        editing?.id === m.id && editing.what === "secret"
                          ? undefined
                          : { id: m.id, what: "secret" },
                      )
                    }
                  >
                    {usesKey(m.kind) ? t("machines.replaceKey") : t("machines.replacePassword")}
                  </Button>
                  <ConfirmButton
                    label={t("common:delete")}
                    question={t("machines.deleteQuestion", { name: m.name })}
                    confirmLabel={t("common:delete")}
                    onConfirm={() => remove(m)}
                  />
                </span>
              </div>
              <SharedWith ids={m.botIds} />
              {publicKeys[m.id] && (
                <code className="block select-all break-all rounded bg-muted/50 px-2 py-1 text-xs">
                  {publicKeys[m.id]}
                </code>
              )}
              {editing?.id === m.id && editing.what === "share" && (
                <div className="space-y-3 border-l-2 pl-4">
                  <p className="text-xs text-muted-foreground">
                    {t("machines.onlyPicked", { name: m.name })}
                  </p>
                  <SearchBotPicker selected={draftBots} onChange={setDraftBots} />
                  <Button size="sm" disabled={busy === m.id} onClick={() => void saveShare(m)}>
                    {busy === m.id ? t("common:saving") : t("common:save")}
                  </Button>
                </div>
              )}
              {editing?.id === m.id && editing.what === "secret" && (
                <form
                  autoComplete="off"
                  className="space-y-3 border-l-2 pl-4"
                  onSubmit={(e) => void replace(m, e)}
                >
                  <SecretField
                    kind={m.kind}
                    name="secret"
                    title={usesKey(m.kind) ? t("machines.newKey") : t("machines.newPassword")}
                  />
                  <Button type="submit" size="sm" disabled={busy === m.id}>
                    {busy === m.id ? t("common:saving") : t("common:save")}
                  </Button>
                </form>
              )}
            </li>
          ))}
          <LoadMore
            as="li"
            hasMore={list.hasNextPage}
            loading={list.isFetchingNextPage}
            onMore={() => void list.fetchNextPage()}
          />
        </ul>
      )}

      {formOpen && (
        <form
          ref={form}
          autoComplete="off"
          aria-label={t("machines.addMachine")}
          className="space-y-6 border-t pt-6"
          onSubmit={(e) => void create(e)}
        >
          <Part
            n={1}
            Glyph={Terminal}
            title={t("machines.whatTitle")}
            hint={t("machines.whatHint")}
          >
            <KindPicker
              kind={kind}
              onChange={(k) => {
                setKind(k);
                setKeys(undefined);
              }}
            />
          </Part>

          <Part
            n={2}
            Glyph={HardDrives}
            title={t("machines.whereTitle")}
            hint={t("machines.whereHint")}
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <Input
                title={t("machines.name")}
                name="name"
                required
                maxLength={60}
                placeholder={t("machines.namePlaceholder")}
              />
              <Input
                title={t("machines.user")}
                name="username"
                required
                maxLength={64}
                autoComplete="off"
              />
              <Input
                title={t("machines.host")}
                name="host"
                required
                maxLength={253}
                // Not translated: a sample host name.
                placeholder="server.example.com"
                onChange={() => setKeys(undefined)}
              />
              <Input
                title={t("machines.port")}
                name="port"
                required={false}
                inputMode="numeric"
                pattern="[0-9]*"
                placeholder={kind === "ftp" ? "21" : "22"}
                onChange={() => setKeys(undefined)}
              />
            </div>
          </Part>

          <Part
            n={3}
            Glyph={Key}
            title={usesKey(kind) ? t("machines.signInTitle") : t("machines.passwordTitle")}
            hint={
              usesKey(kind) ? (
                <Trans t={t} i18nKey="machines.signInHint" components={{ code: <code /> }} />
              ) : (
                t("machines.passwordHint")
              )
            }
          >
            <SecretField
              kind={kind}
              name="secret"
              title={usesKey(kind) ? t("machines.privateKey") : t("machines.password")}
            />
          </Part>

          {usesKey(kind) && (
            <Part
              n={4}
              Glyph={ShieldCheck}
              title={t("machines.verifyTitle")}
              hint={t("machines.verifyHint")}
            >
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy === "scan"}
                onClick={() => void scan()}
              >
                {busy === "scan" ? t("machines.checking") : t("machines.checkHostKey")}
              </Button>
              {keys && (
                <div className="space-y-2 border-l-2 pl-4">
                  <p className="flex items-center gap-2 text-sm">
                    <CheckCircle size={20} weight="fill" aria-hidden className="text-primary" />
                    {t("machines.answered")}
                  </p>
                  {keys.length > 1 ? (
                    <Select
                      title={t("machines.trust")}
                      required={false}
                      value={hostKey}
                      onChange={(e) => setHostKey(e.target.value)}
                      options={keys.map((k) => ({
                        value: k.key,
                        label: `${k.type} ${k.fingerprint}`,
                      }))}
                    />
                  ) : (
                    <code className="block break-all text-xs">
                      {keys[0]!.type} {keys[0]!.fingerprint}
                    </code>
                  )}
                </div>
              )}
            </Part>
          )}

          <Part
            n={usesKey(kind) ? 5 : 4}
            Glyph={UsersThree}
            title={t("machines.whichBotsTitle")}
            hint={t("machines.whichBotsHint")}
          >
            <SearchBotPicker selected={shareWith} onChange={setShareWith} />
          </Part>

          <div className="flex items-center gap-2 pl-9">
            <Button type="submit" disabled={busy === "create" || (usesKey(kind) && !keys)}>
              {busy === "create" ? t("machines.adding") : t("machines.add")}
            </Button>
            {machines && machines.length > 0 && (
              <Button type="button" variant="outline" onClick={() => setAdding(false)}>
                {t("common:cancel")}
              </Button>
            )}
            {usesKey(kind) && !keys && (
              <span className="text-xs text-muted-foreground">{t("machines.checkFirst")}</span>
            )}
          </div>
        </form>
      )}
    </section>
  );
}
