import { useEffect, useRef, useState } from "react";
import { Button, Input, Select } from "@/components/ui";
import { useTranslation } from "@/i18n";

import {
  chatClient,
  errorMessage,
  type Bot,
  type BotPatch,
  type CommitIdentity,
} from "../chat/chat-client";

/** The bot's own commit address, as the server writes it (`Code Reviewer` is `code_reviewer@zettabot.app`). */
const botAddress = (name: string) =>
  `${
    name
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 64)
      .replace(/_+$/, "") || "bot"
  }@zettabot.app`;

const HELP_KEY = {
  "git-config": "code:help.gitConfig",
  bot: "code:help.bot",
  account: "code:help.account",
  custom: "code:help.custom",
} as const satisfies Record<CommitIdentity, string>;

/** Owner-controlled "Code access" capability of a bot (on by default), and who its commits are signed as. Mount it inside the bot settings. */
export function BotCodeSection({
  bot,
  onBotChange,
}: {
  bot: Bot;
  onBotChange?: (bot: Bot) => void;
}) {
  const { t } = useTranslation(["code", "common"]);
  const [on, setOn] = useState(bot.codeAccess ?? true);
  const [identity, setIdentity] = useState<CommitIdentity>(bot.commitIdentity ?? "git-config");
  const [email, setEmail] = useState(bot.commitEmail ?? "");
  const [status, setStatus] = useState<string>();
  const [busy, setBusy] = useState(false);
  const version = useRef(bot.version);
  useEffect(() => {
    setOn(bot.codeAccess ?? true);
    setIdentity(bot.commitIdentity ?? "git-config");
    setEmail(bot.commitEmail ?? "");
    version.current = bot.version;
  }, [bot.codeAccess, bot.commitIdentity, bot.commitEmail, bot.version]);
  async function save(patch: BotPatch, undo: () => void, ok: string) {
    setBusy(true);
    setStatus(undefined);
    try {
      const updated = await chatClient.updateBot(bot.id, version.current, patch);
      version.current = updated.version;
      onBotChange?.(updated);
      setStatus(ok);
    } catch (e) {
      undo();
      setStatus(errorMessage(e));
    }
    setBusy(false);
  }
  function change(next: boolean) {
    const previous = on;
    setOn(next);
    return save({ codeAccess: next }, () => setOn(previous), next ? t("saved") : t("turnedOff"));
  }
  function changeIdentity(next: CommitIdentity) {
    const previous = identity;
    setIdentity(next);
    // A custom email is saved with its own button, once it is typed.
    if (next === "custom") return;
    return save({ commitIdentity: next }, () => setIdentity(previous), t("identitySaved"));
  }
  const locked = busy || !bot.canEdit;
  return (
    <section aria-label={t("access")} className="space-y-2">
      <Select
        title={t("access")}
        required={false}
        value={on ? "on" : "off"}
        disabled={locked}
        onChange={(e) => void change(e.target.value === "on")}
        options={[
          { value: "on", label: t("on") },
          { value: "off", label: t("off") },
        ]}
      />
      <p className="text-xs text-muted-foreground">
        {on ? t("enabled") : t("disabled")}
        {!bot.canEdit ? ` ${t("common:ownerOnly")}` : ""}
      </p>
      {on && (
        <>
          <Select
            title={t("commitAs")}
            required={false}
            value={identity}
            disabled={locked}
            onChange={(e) => void changeIdentity(e.target.value as CommitIdentity)}
            options={[
              { value: "git-config", label: t("identity.gitConfig") },
              { value: "bot", label: t("identity.bot", { address: botAddress(bot.name) }) },
              { value: "account", label: t("identity.account") },
              { value: "custom", label: t("identity.custom") },
            ]}
          />
          {identity === "custom" && (
            <div className="flex items-end gap-2">
              <Input
                title={t("email")}
                type="email"
                required={false}
                value={email}
                disabled={locked}
                maxLength={254}
                placeholder={t("emailPlaceholder")}
                onChange={(e) => setEmail(e.target.value)}
              />
              <Button
                disabled={locked || !/^\S+@\S+\.\S+$/.test(email.trim())}
                onClick={() =>
                  void save(
                    { commitIdentity: "custom", commitEmail: email.trim() },
                    () => {},
                    t("identitySaved"),
                  )
                }
              >
                {t("common:save")}
              </Button>
            </div>
          )}
          <p className="text-xs text-muted-foreground">{t(HELP_KEY[identity])}</p>
        </>
      )}
      <p role="status" className="text-xs empty:hidden">
        {status}
      </p>
    </section>
  );
}
