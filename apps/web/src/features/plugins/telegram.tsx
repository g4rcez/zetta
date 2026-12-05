import {
  CheckCircleIcon,
  ArrowSquareOutIcon,
  MegaphoneIcon,
  ArrowsClockwiseIcon,
  UserIcon,
  UsersIcon,
} from "@phosphor-icons/react";
import { useEffect, useState, type FormEvent } from "react";

import { Button, Input } from "@/components/ui";
import { Trans, useTranslation } from "@/i18n";
import { errorCode, errorMessage } from "../chat/chat-client";
import { BotChoice } from "./bot-choice";
import { Panel } from "../shared/ui";
import { Check } from "./google-connect";
import { usePluginApi, type PluginMeta, type PluginTest } from "./plugins-api";
import { TELEGRAM, TelegramLogo } from "./telegram-logo";
import { Alert } from "@g4rcez/components/alert";

/** An external link. `children` is optional because `<Trans>` fills it. */
const Link = ({ href, children }: { href: string; children?: React.ReactNode }) => (
  <a
    href={href}
    target="_blank"
    rel="noreferrer noopener"
    className="inline-flex items-center gap-0.5 font-medium text-primary underline-offset-2 hover:underline"
  >
    {children}
    <ArrowSquareOutIcon aria-hidden className="size-3" />
  </a>
);
function Header({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <div
      className="-mx-1 flex items-center gap-3 rounded-lg px-3 py-3"
      style={{
        backgroundImage: `linear-gradient(135deg, ${TELEGRAM.light}26, ${TELEGRAM.base}0d)`,
      }}
    >
      <TelegramLogo className="size-10 shrink-0" />
      <div className="min-w-0">
        <p className="font-semibold leading-tight">{title}</p>
        <p className="text-xs text-muted-foreground">{subtitle}</p>
      </div>
    </div>
  );
}

/** Studio > Plugins > Telegram install: BotFather steps, the token, what bots may do, and which bots get it. */
export function TelegramInstall({
  meta,
  onClose,
  onDone,
}: {
  meta: PluginMeta;
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation(["plugins", "common"]);
  const pluginsApi = usePluginApi();
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [allowSend, setAllowSend] = useState(false);
  const [allowManage, setAllowManage] = useState(false);
  const [busy, setBusy] = useState(false);
  const [local, setLocal] = useState<string>();
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const config = {
      token: String(f.get("token") ?? "").trim(),
      allowSend: allowSend ? "yes" : "",
      allowManage: allowManage ? "yes" : "",
      chatAllowlist: String(f.get("chatAllowlist") ?? "").trim(),
    };
    setBusy(true);
    setLocal(undefined);
    try {
      await pluginsApi.install(meta.id, config, [...chosen]);
      await pluginsApi.connect(meta.id).catch(() => undefined); // first sync; a webhook is reported (and can be removed) from the installed card
      onDone();
    } catch (x) {
      setLocal(errorMessage(x));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Panel title={t("telegram.connect")}>
      <form
        onSubmit={(e) => void submit(e)}
        className="space-y-4"
        aria-label={t("telegram.connect")}
      >
        <Header
          // Not translated: the product's name.
          title="Telegram"
          subtitle={t("telegram.subtitle")}
        />
        <ol className="space-y-1.5 text-sm">
          {[
            <Trans
              t={t}
              i18nKey="telegram.stepOpen"
              components={{ botfather: <Link href="https://t.me/BotFather" /> }}
            />,
            <Trans t={t} i18nKey="telegram.stepNewBot" components={{ code: <code /> }} />,
            t("telegram.stepToken"),
          ].map((s, i) => (
            <li key={i} className="flex items-start gap-2">
              <span
                aria-hidden
                className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold text-foreground"
              >
                {i + 1}
              </span>
              <span className="min-w-0">{s}</span>
            </li>
          ))}
        </ol>
        <Input
          title={t("telegram.token")}
          name="token"
          type="password"
          required
          // Not translated: what a token looks like.
          placeholder="123456789:AAH..."
          info={t("telegram.tokenHelp")}
          autoComplete="off"
        />
        <fieldset className="space-y-2 rounded-lg border p-3 accent-primary">
          <legend className="px-1 text-xs font-medium">{t("telegram.mayDoLater")}</legend>
          <p className="text-xs text-muted-foreground">{t("telegram.readingNote")}</p>
          <Check checked={allowSend} onChange={setAllowSend}>
            {t("telegram.allowSend")}
          </Check>
          <Check checked={allowManage} onChange={setAllowManage}>
            {t("telegram.allowManageInstall")}
          </Check>
          <Input
            title={t("telegram.onlyChats")}
            name="chatAllowlist"
            // Not translated: example chat ids.
            placeholder="-1001234567890, @mychannel"
            info={t("telegram.onlyChatsHelp")}
            autoComplete="off"
          />
        </fieldset>
        {meta.notes && <p className="text-xs text-muted-foreground">{meta.notes}</p>}
        <BotChoice meta={meta} legend={t("general.letBots")} chosen={chosen} onChange={setChosen} />
        {local && <Alert theme="danger">{local}</Alert>}
        <div className="flex items-center justify-between gap-2">
          <Link href="https://core.telegram.org/bots/tutorial">{t("telegram.apiDocs")}</Link>
          <span className="flex gap-2">
            <Button type="button" variant="outline" size="sm" onClick={onClose}>
              {t("common:cancel")}
            </Button>
            <Button type="submit" loading={busy}>
              {t("telegram.connect")}
            </Button>
          </span>
        </div>
        <p className="text-xs leading-snug text-muted-foreground">{t("telegram.trademark")}</p>
      </form>
    </Panel>
  );
}

type Info = {
  username: string | null;
  name: string;
  readsAllGroupMessages: boolean;
  allowSend: boolean;
  allowManage: boolean;
  chatAllowlist: string;
  webhook: boolean;
  chats: { id: string; type: string; title: string; username?: string }[];
};
const GROUP = { icon: UsersIcon, label: "plugins:telegram.type.group" } as const;
const CHAT_TYPE = {
  private: { icon: UserIcon, label: "plugins:telegram.type.private" },
  group: GROUP,
  supergroup: GROUP,
  channel: { icon: MegaphoneIcon, label: "plugins:telegram.type.channel" },
} as const;

/** Installed-card panel: the bot, the chats and groups it can see, a sync button, and the permissions bots have. */
export function TelegramConnect({
  probe,
  onChanged,
  onError,
}: {
  probe?: PluginTest;
  onChanged: () => void;
  onError: (m: string) => void;
}) {
  const { t } = useTranslation(["plugins"]);
  const pluginsApi = usePluginApi();
  const info = probe?.status.info as Info | undefined;
  const [busy, setBusy] = useState<"sync" | "save">();
  const [notice, setNotice] = useState<string>();
  const [confirmHook, setConfirmHook] = useState(false);
  const [allowSend, setAllowSend] = useState(false);
  const [allowManage, setAllowManage] = useState(false);
  const [allowlist, setAllowlist] = useState("");
  useEffect(() => {
    if (info) {
      setAllowSend(info.allowSend);
      setAllowManage(info.allowManage);
      setAllowlist(info.chatAllowlist);
    }
  }, [info?.allowSend, info?.allowManage, info?.chatAllowlist]);
  const dirty = info
    ? allowSend !== info.allowSend ||
      allowManage !== info.allowManage ||
      allowlist.trim() !== info.chatAllowlist
    : false;
  const groups = (info?.chats ?? []).filter((c) => c.type !== "private" && c.type !== "channel");

  async function sync(removeWebhook = false) {
    setBusy("sync");
    setNotice(undefined);
    try {
      const r = await pluginsApi.connect(
        "telegram",
        removeWebhook ? { removeWebhook: true } : undefined,
      );
      setConfirmHook(false);
      setNotice(r.message);
      onChanged();
    } catch (e) {
      if (errorCode(e) === "WEBHOOK_ACTIVE") setConfirmHook(true);
      else onError(errorMessage(e));
    } finally {
      setBusy(undefined);
    }
  }
  async function save() {
    setBusy("save");
    setNotice(undefined);
    try {
      const r = await pluginsApi.connect("telegram", {
        settings: { allowSend, allowManage, chatAllowlist: allowlist.trim() },
      });
      setNotice(r.message);
      onChanged();
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <div className="mt-3 space-y-3 border-t pt-3 text-sm" aria-label={t("telegram.region")}>
      <div
        className="flex flex-wrap items-center gap-2 rounded-lg px-3 py-2"
        style={{
          backgroundImage: `linear-gradient(135deg, ${TELEGRAM.light}1f, ${TELEGRAM.base}0a)`,
        }}
      >
        <TelegramLogo className="size-8 shrink-0" />
        <div className="min-w-0 flex-1">
          {info ? (
            <p className="truncate font-medium">
              {info.name}
              {info.username && (
                <>
                  {" "}
                  <Link href={`https://t.me/${info.username}`}>@{info.username}</Link>
                </>
              )}
            </p>
          ) : (
            <p className="font-medium">{t("telegram.bot")}</p>
          )}
          <p className="text-xs text-muted-foreground">
            {probe?.status.state === "connected" ? (
              <span className="inline-flex items-center gap-1">
                <CheckCircleIcon aria-hidden className="size-3.5 text-primary" />
                {info?.allowSend ? t("telegram.connectedSend") : t("telegram.connected")}
              </span>
            ) : (
              (probe?.status.detail ?? t("telegram.checking"))
            )}
          </p>
        </div>
        <Button loading={busy === "sync"} onClick={() => void sync()}>
          <ArrowsClockwiseIcon aria-hidden className="size-3.5" />
          {t("telegram.sync")}
        </Button>
      </div>

      {confirmHook && (
        <div
          role="alertdialog"
          aria-label={t("telegram.removeWebhookRegion")}
          className="space-y-2 rounded-lg border border-warn/40 bg-warn/10 p-3 text-xs"
        >
          <p>{t("telegram.webhookNote")}</p>
          <div className="flex gap-2">
            <Button loading={busy === "sync"} onClick={() => void sync(true)}>
              {t("telegram.removeWebhook")}
            </Button>
            <Button size="sm" variant="outline" onClick={() => setConfirmHook(false)}>
              {t("telegram.keep")}
            </Button>
          </div>
        </div>
      )}
      {notice && <Alert theme="info">{notice}</Alert>}

      <section aria-label={t("telegram.chatsRegion")} className="space-y-1.5">
        <h4 className="text-xs font-medium">
          {t("telegram.chats")}
          {info ? ` (${info.chats.length})` : ""}
        </h4>
        {!info || info.chats.length === 0 ? (
          <p className="rounded-lg border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">
            {t("telegram.noChats")}
          </p>
        ) : (
          <ul className="max-h-56 divide-y overflow-auto rounded-lg border bg-card">
            {info.chats.map((c) => {
              const kind = Object.hasOwn(CHAT_TYPE, c.type)
                ? CHAT_TYPE[c.type as keyof typeof CHAT_TYPE]
                : GROUP;
              return (
                <li key={c.id} className="flex items-center gap-2.5 px-3 py-2">
                  <kind.icon aria-hidden className="size-4 shrink-0 text-primary" />
                  <span className="min-w-0 flex-1 truncate">
                    {c.title || c.id}
                    {c.username && <span className="text-muted-foreground"> @{c.username}</span>}
                  </span>
                  <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                    {t(kind.label)}
                  </span>
                  <code className="hidden shrink-0 text-xs text-muted-foreground sm:inline">
                    {c.id}
                  </code>
                </li>
              );
            })}
          </ul>
        )}
        {info && groups.length > 0 && !info.readsAllGroupMessages && (
          <p role="note" className="text-xs text-muted-foreground">
            <Trans
              t={t}
              i18nKey="telegram.privacy"
              components={{
                code: <code />,
                botfather: <Link href="https://t.me/BotFather" />,
              }}
            />
          </p>
        )}
      </section>

      <fieldset className="space-y-2 rounded-lg border p-3 accent-primary" disabled={!info}>
        <legend className="px-1 text-xs font-medium">{t("telegram.mayDo")}</legend>
        <Check checked={allowSend} onChange={setAllowSend}>
          {t("telegram.allowSend")}
        </Check>
        <Check checked={allowManage} onChange={setAllowManage}>
          {t("telegram.allowManage")}
        </Check>
        <Input
          title={t("telegram.onlyChats")}
          value={allowlist}
          onChange={(e) => setAllowlist(e.target.value)}
          // Not translated: example chat ids.
          placeholder="-1001234567890, @mychannel"
          info={t("telegram.onlyChatsHelp")}
          autoComplete="off"
        />
        <div className="flex items-center gap-2">
          <Button loading={busy === "save"} disabled={!dirty} onClick={() => void save()}>
            {t("telegram.savePermissions")}
          </Button>
          {!dirty && info && (
            <span className="text-xs text-muted-foreground">{t("telegram.savedState")}</span>
          )}
        </div>
      </fieldset>
      <p className="text-xs leading-snug text-muted-foreground">{t("telegram.trademark")}</p>
    </div>
  );
}
