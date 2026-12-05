import { isTwilioAccountSid, type PhoneProviderId } from "@zetta/core/phone";

import { intlLocale, t } from "@/i18n";

import type { Installation, PhoneSettingsPatch } from "../onboarding/installation-api";

export type KeyState = NonNullable<Installation["phoneKey"]>;
export type RequestMode = NonNullable<Installation["phoneRequestMode"]>;

export const TELNYX_PRICING = "https://telnyx.com/pricing/numbers";
export const TELNYX_VOICE_PRICING = "https://telnyx.com/pricing/voice-api";
export const TWILIO_PRICING = "https://www.twilio.com/en-us/voice/pricing/us";

/** How a provider card reads to the administrator. */
export type CardStatus = "not_connected" | "connected" | "key_unavailable" | "needs_attention";
export const CARD_STATUS_KEY = {
  not_connected: "phone:card.status.notConnected",
  connected: "phone:card.status.connected",
  key_unavailable: "phone:card.status.keyUnavailable",
  needs_attention: "phone:card.status.needsAttention",
} as const satisfies Record<CardStatus, string>;
/** What the last Test said about a provider. */
export type TestVerdict = "untested" | "passed" | "failed";

/** The part of the page a sentence belongs to. */
export type Area = PhoneProviderId | "access" | "limits";
/** The field a sentence is about, or the whole part. */
export type PhoneField =
  | "form"
  | "key"
  | "publicKey"
  | "application"
  | "sid"
  | "address"
  | "mode"
  | "countries"
  | "maxNumbers"
  | "maxCallMinutes"
  | "dailyMinutes"
  | "dailyCalls";
export type Problem = { field: PhoneField; text: string };
export type Note = { kind: "ok" | "error"; field: PhoneField; text: string };

/** What a provider is good for, in one line (docs/operations/phone.md). */
export const GOOD_FOR_KEY = {
  telnyx: "phone:card.goodFor.telnyx",
  twilio: "phone:card.goodFor.twilio",
} as const satisfies Record<PhoneProviderId, string>;

export const MODE_CHOICES = [
  {
    value: "off",
    labelKey: "phone:access.mode.off.label",
    hintKey: "phone:access.mode.off.hint",
  },
  {
    value: "owner_request",
    labelKey: "phone:access.mode.ownerRequest.label",
    hintKey: "phone:access.mode.ownerRequest.hint",
  },
  {
    value: "operator_approval",
    labelKey: "phone:access.mode.operatorApproval.label",
    hintKey: "phone:access.mode.operatorApproval.hint",
  },
] as const satisfies readonly { value: RequestMode; labelKey: string; hintKey: string }[];

/** What the person is typing and has not saved yet. A field that is not here shows what is saved. */
export type Drafts = {
  address?: string;
  telnyxPublicKey?: string;
  telnyxApplication?: string;
  twilioSid?: string;
  mode?: RequestMode;
  countries?: string[];
  defaultProvider?: PhoneProviderId;
  maxNumbers?: string;
  maxCallMinutes?: string;
  dailyMinutes?: string;
  dailyCalls?: string;
};

/** The settings as the page shows them: a draft where there is one, else what is saved. A server older than this page reads as off. */
export type PhoneView = {
  address: string;
  telnyxPublicKey: string;
  telnyxApplication: string;
  twilioSid: string;
  mode: RequestMode;
  countries: string[];
  defaultProvider: PhoneProviderId;
  maxNumbers: string;
  maxCallMinutes: string;
  dailyMinutes: string;
  dailyCalls: string;
};

/** Two-letter codes, upper case, once each. */
export function parseCountries(raw: string | undefined): string[] {
  const out: string[] = [];
  for (const part of (raw ?? "").split(/[\s,;]+/)) {
    const code = part.trim().toUpperCase();
    if (code && !out.includes(code)) out.push(code);
  }
  return out;
}

export function savedView(s: Installation): PhoneView {
  return {
    address: s.phonePublicUrl ?? "",
    telnyxPublicKey: s.phonePublicKey ?? "",
    telnyxApplication: s.phoneApplicationId ?? "",
    twilioSid: s.phoneTwilioAccountSid ?? "",
    mode: s.phoneRequestMode ?? "off",
    countries: parseCountries(s.phoneCountries),
    defaultProvider: s.phoneDefaultProvider ?? "telnyx",
    maxNumbers: String(s.phoneMaxNumbers ?? 5),
    maxCallMinutes: String(s.phoneMaxCallMinutes ?? 30),
    dailyMinutes: String(s.phoneDailyMinutesPerBot ?? 60),
    dailyCalls: String(s.phoneDailyCallsPerBot ?? 20),
  };
}

export function viewOf(saved: Installation, drafts: Drafts): PhoneView {
  const base = savedView(saved);
  const out: PhoneView = { ...base };
  for (const key of Object.keys(drafts) as (keyof Drafts)[]) {
    const v = drafts[key];
    if (v !== undefined) (out as Record<string, unknown>)[key] = v;
  }
  return out;
}

/** The draft fields that really differ from what is saved. */
export function changedFields(saved: Installation, drafts: Drafts): (keyof PhoneView)[] {
  const base = savedView(saved);
  const view = viewOf(saved, drafts);
  return (Object.keys(base) as (keyof PhoneView)[]).filter(
    (k) => JSON.stringify(base[k]) !== JSON.stringify(view[k]),
  );
}

export const isOn = (s: Installation, id: PhoneProviderId) =>
  id === "telnyx" ? (s.phoneProvider ?? "off") !== "off" : s.phoneTwilio === "on";
export const keyStateOf = (s: Installation, id: PhoneProviderId): KeyState =>
  (id === "telnyx" ? s.phoneKey : s.phoneTwilioKey) ?? "none";

export function statusOf(on: boolean, key: KeyState, verdict: TestVerdict): CardStatus {
  if (!on) return "not_connected";
  if (key === "unavailable") return "key_unavailable";
  if (key === "none" || verdict === "failed") return "needs_attention";
  return "connected";
}

/** The fields that belong to each provider's card. The address is shared by both. */
export const CARD_FIELDS: Record<PhoneProviderId, (keyof PhoneView)[]> = {
  telnyx: ["address", "telnyxPublicKey", "telnyxApplication"],
  twilio: ["address", "twilioSid"],
};

const count = (v: string) => (/^\d{1,5}$/.test(v.trim()) ? Number(v.trim()) : undefined);
const ADDRESS_OK = /^https:\/\/[^/\s]+\/?$/;

/** `own`: this person runs the server and may change its public address. */
export type PublicAddress = "own" | "server";

type ProviderInput = {
  view: PhoneView;
  keyState: KeyState;
  secret: string;
  /** Whose the public address is to this person: `server` means only whoever runs the server changes and sends it. */
  publicAddress?: PublicAddress;
};

/** The patch that connects (or updates) one provider, or the sentence that says what is missing and where. */
export function providerPatch(id: PhoneProviderId, i: ProviderInput): PhoneSettingsPatch | Problem {
  const { view } = i;
  if (id === "telnyx") {
    if (i.keyState !== "set" && i.secret.length < 8)
      return { field: "key", text: t("phone:setup.telnyxKeyNeeded") };
    if (!view.telnyxPublicKey.trim())
      return { field: "publicKey", text: t("phone:setup.publicKeyNeeded") };
    if (!view.telnyxApplication.trim())
      return { field: "application", text: t("phone:setup.applicationNeeded") };
  } else {
    if (!isTwilioAccountSid(view.twilioSid.trim()))
      return { field: "sid", text: t("phone:setup.sidInvalid") };
    if (i.keyState !== "set" && i.secret.length < 8)
      return { field: "key", text: t("phone:setup.twilioTokenNeeded") };
  }
  const owns = (i.publicAddress ?? "own") === "own";
  if (!ADDRESS_OK.test(view.address.trim()))
    return {
      field: "address",
      text: owns ? t("phone:setup.addressInvalid") : t("phone:setup.addressByOperator"),
    };
  const address = owns ? { phonePublicUrl: view.address.trim() } : {};
  return id === "telnyx"
    ? {
        phoneProvider: "telnyx",
        phonePublicKey: view.telnyxPublicKey.trim(),
        phoneApplicationId: view.telnyxApplication.trim(),
        ...address,
      }
    : {
        phoneTwilio: "on",
        phoneTwilioAccountSid: view.twilioSid.trim(),
        ...address,
      };
}

export const isProblem = (v: PhoneSettingsPatch | Problem): v is Problem =>
  "field" in v && "text" in v;

/** Who can ask and where. The default provider travels only when both are connected. */
export function accessPatch(view: PhoneView, both: boolean): PhoneSettingsPatch {
  return {
    phoneRequestMode: view.mode,
    phoneCountries: view.countries.join(", "),
    ...(both ? { phoneDefaultProvider: view.defaultProvider } : {}),
  };
}

const LIMITS = [
  ["phoneMaxNumbers", "maxNumbers"],
  ["phoneMaxCallMinutes", "maxCallMinutes"],
  ["phoneDailyMinutesPerBot", "dailyMinutes"],
  ["phoneDailyCallsPerBot", "dailyCalls"],
] as const;

export function limitsPatch(view: PhoneView): PhoneSettingsPatch | Problem {
  const out: Record<string, number> = {};
  for (const [key, field] of LIMITS) {
    const n = count(view[field]);
    if (n === undefined) return { field, text: t(`phone:limits.${field}`) };
    out[key] = n;
  }
  return out as PhoneSettingsPatch;
}

/** Countries a person can pick from; any other code that is already saved still shows as a chip. */
export const COUNTRY_CHOICES = [
  "AR",
  "AU",
  "BR",
  "CA",
  "CL",
  "CO",
  "DE",
  "ES",
  "FR",
  "GB",
  "IE",
  "IN",
  "IT",
  "JP",
  "MX",
  "NL",
  "NZ",
  "PT",
  "US",
  "ZA",
] as const;

export function countryName(code: string): string {
  try {
    return new Intl.DisplayNames([intlLocale()], { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
}
