import { useQuery } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";

import { Button, Input, Select } from "@/components/ui";
import { intlLocale, useTranslation } from "@/i18n";
import { errorMessage, type Bot } from "../chat/chat-client";
import type { PhoneProviderId } from "@zetta/core/phone";
import { phoneApi, phoneQueries, type BotPhoneNumber, type PhoneOffer } from "./phone-api";
import { PROVIDER_NAME } from "./phone-provider";

const INBOUND = [
  { value: "owner_only", labelKey: "phone:bot.onlyMe" },
  { value: "anyone", labelKey: "phone:bot.anyone" },
  { value: "off", labelKey: "phone:bot.nobody" },
] as const;
const OUTBOUND = [
  { value: "on", labelKey: "phone:bot.mayCall" },
  { value: "off", labelKey: "phone:bot.noCalls" },
] as const;

type AskProps = { bot: Bot; offer: PhoneOffer };
/**
 * Ask for a number: a country from the list the administrator allowed, an optional area code and, only when two providers are ready,
 * which provider holds the number (the installation's default is chosen to begin with).
 */
function AskForNumber({ bot, offer }: AskProps) {
  const { t } = useTranslation(["phone"]);
  const ready = (offer.providers ?? []).map((p) => p.id);
  const choice = ready.length > 1;
  const [provider, setProvider] = useState<PhoneProviderId>(
    offer.defaultProvider && ready.includes(offer.defaultProvider)
      ? offer.defaultProvider
      : (ready[0] ?? "telnyx"),
  );
  const [country, setCountry] = useState(offer.countries[0] ?? "");
  const [area, setArea] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    phoneApi
      .request(bot.id, {
        country,
        areaCode: area.trim() || null,
        ...(choice ? { provider } : {}),
      })
      .catch((e) => setError(errorMessage(e)))
      .finally(() => setBusy(false));
  }
  const approval = offer.mode === "operator_approval";
  return (
    <form onSubmit={submit} className="space-y-3" aria-label={t("bot.give")}>
      <p className="text-xs text-pretty text-muted-foreground">
        {t("bot.none", { name: bot.name })} {approval ? t("bot.approval") : t("bot.bought")}
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Select
          title={t("bot.country")}
          name="phoneCountry"
          required={false}
          value={country}
          options={offer.countries.map((c) => ({ value: c, label: c }))}
          onChange={(e) => setCountry(e.target.value)}
        />
        <Input
          title={t("bot.areaCode")}
          name="phoneArea"
          inputMode="numeric"
          autoComplete="off"
          value={area}
          onChange={(e) => setArea(e.target.value)}
        />
        {choice && (
          <Select
            title={t("provider")}
            name="phoneProvider"
            required={false}
            value={provider}
            options={ready.map((id) => ({ value: id, label: PROVIDER_NAME[id] }))}
            onChange={(e) => setProvider(e.target.value as PhoneProviderId)}
          />
        )}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" disabled={busy || !bot.canEdit || !country}>
          {busy ? t("bot.asking") : approval ? t("bot.ask") : t("bot.give")}
        </Button>
        {error && (
          <span role="alert" className="text-sm text-destructive">
            {error}
          </span>
        )}
      </div>
    </form>
  );
}

type NumberProps = { bot: Bot; number: BotPhoneNumber };
function YourNumber({ bot, number }: NumberProps) {
  const { t } = useTranslation(["phone"]);
  const [owner, setOwner] = useState(number.ownerNumber ?? "");
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string }>();
  function run(work: () => Promise<unknown>, done: string) {
    setBusy(true);
    setMessage(undefined);
    work()
      .then(() => setMessage({ kind: "ok", text: done }))
      .catch((e) => setMessage({ kind: "error", text: errorMessage(e) }))
      .finally(() => setBusy(false));
  }
  const editable = number.status === "active" || number.status === "pending_review";
  const locked = number.pinLockedUntil !== null;
  return (
    <section className="space-y-4" aria-label={t("bot.number")}>
      {number.number ? (
        <code className="rounded bg-muted px-2 py-1 text-sm break-all">{number.number}</code>
      ) : (
        <p className="text-sm">
          {t("bot.requested", {
            place: `${number.country}${number.areaCode ? ` (${number.areaCode})` : ""}`,
          })}
        </p>
      )}
      {number.provider && (
        <p className="text-xs text-muted-foreground">
          {t("bot.providerLine", { name: PROVIDER_NAME[number.provider] })}
        </p>
      )}
      <p role="status" className="text-xs text-pretty text-muted-foreground">
        {number.note}
        {number.status === "held" && number.heldUntil
          ? ` ${t("bot.releasedOn", {
              date: new Date(number.heldUntil).toLocaleDateString(intlLocale()),
            })}`
          : ""}
      </p>
      {editable && (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <Select
              title={t("bot.whoMayCall")}
              name="phoneInbound"
              required={false}
              value={number.inbound}
              options={INBOUND.map((o) => ({ value: o.value, label: t(o.labelKey) }))}
              onChange={(e) =>
                run(
                  () => phoneApi.update(bot.id, { inbound: e.target.value as never }),
                  t("bot.saved"),
                )
              }
            />
            <Select
              title={t("bot.callsOut")}
              name="phoneOutbound"
              required={false}
              value={number.outbound}
              options={OUTBOUND.map((o) => ({ value: o.value, label: t(o.labelKey) }))}
              onChange={(e) =>
                run(
                  () => phoneApi.update(bot.id, { outbound: e.target.value as never }),
                  t("bot.saved"),
                )
              }
            />
          </div>
          <div className="space-y-2">
            <Input
              title={t("bot.ownNumber")}
              name="phoneOwner"
              autoComplete="off"
              value={owner}
              placeholder="+1 555 0100"
              onChange={(e) => setOwner(e.target.value)}
            />
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={busy || owner === (number.ownerNumber ?? "")}
              onClick={() =>
                run(
                  () => phoneApi.update(bot.id, { ownerNumber: owner.trim() || null }),
                  t("bot.saved"),
                )
              }
            >
              {t("bot.saveOwnNumber")}
            </Button>
          </div>
          <div className="space-y-2">
            <Input
              title={t("bot.pin")}
              name="phonePin"
              type="password"
              inputMode="numeric"
              autoComplete="off"
              value={pin}
              placeholder={number.pinSet ? t("bot.pinSet") : t("bot.pinDigits")}
              onChange={(e) => setPin(e.target.value)}
            />
            <p className="text-xs text-pretty text-muted-foreground">
              {t("bot.pinHelp")}
              {locked ? ` ${t("bot.pinLocked")}` : ""}
            </p>
            <div className="flex gap-2">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={busy || !number.ownerNumber || !/^\d{4,8}$/.test(pin)}
                onClick={() => {
                  const value = pin;
                  setPin("");
                  run(() => phoneApi.setPin(bot.id, value), t("bot.pinSaved"));
                }}
              >
                {t("bot.savePin")}
              </Button>
              {number.pinSet && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => run(() => phoneApi.setPin(bot.id, null), t("bot.pinRemoved"))}
                >
                  {t("bot.removePin")}
                </Button>
              )}
            </div>
            {!number.ownerNumber && (
              <p className="text-xs text-muted-foreground">{t("bot.saveNumberFirst")}</p>
            )}
          </div>
        </>
      )}
      {number.status !== "held" && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy || !bot.canEdit}
          onClick={() =>
            run(
              () => phoneApi.release(bot.id),
              number.status === "requested" ? t("bot.withdrawn") : t("bot.released"),
            )
          }
        >
          {number.status === "requested" ? t("bot.withdraw") : t("bot.release")}
        </Button>
      )}
      {message && (
        <p
          role={message.kind === "error" ? "alert" : "status"}
          className={
            message.kind === "error" ? "text-sm text-destructive" : "text-sm text-muted-foreground"
          }
        >
          {message.text}
        </p>
      )}
    </section>
  );
}

/** The bot's phone number, in the bot settings. It appears when an administrator set phone up once in Studio. */
export function BotPhoneSection({ bot }: { bot: Bot }) {
  const { t } = useTranslation(["phone", "common"]);
  const q = useQuery(phoneQueries.forBot(bot.id));
  if (q.isPending)
    return (
      <p role="status" className="text-xs text-muted-foreground">
        {t("common:loading")}
      </p>
    );
  const data = q.data;
  if (!data) return null;
  if (data.number && data.number.status !== "failed")
    return <YourNumber key={data.number.id} bot={bot} number={data.number} />;
  if (!data.offer.on || data.offer.mode === "off" || data.offer.countries.length === 0)
    return <p className="text-xs text-pretty text-muted-foreground">{t("bot.off")}</p>;
  return (
    <div className="space-y-3">
      {data.number?.status === "failed" && (
        <p role="status" className="text-xs text-pretty text-muted-foreground">
          {t("bot.lastFailed")}
        </p>
      )}
      <AskForNumber bot={bot} offer={data.offer} />
    </div>
  );
}
