import { queryOptions } from "@tanstack/react-query";

import { pageInfiniteOptions, withQuery } from "@/lib/page";
import { queryClient } from "@/lib/query-client";
import { call } from "../chat/chat-client";
import type { PhoneSearch } from "./phone-filters";
import type {
  PhoneInboundMode,
  PhoneNumberStatus,
  PhoneOptoutReason,
  PhoneOutboundMode,
  PhoneProviderId,
  PhoneRequestMode,
} from "@zetta/core/phone";

/** What `GET /api/bots/:id/phone` answers (apps/server/src/modules/phone/service.ts, `PhoneNumberView`). Never a PIN or its hash. */
export type BotPhoneNumber = {
  id: string;
  botId: string;
  /** Which provider holds the number. */
  provider: PhoneProviderId;
  number: string | null;
  country: string;
  areaCode: string | null;
  status: PhoneNumberStatus;
  /** A sentence about where the number stands, written by the server. */
  note: string;
  inbound: PhoneInboundMode;
  outbound: PhoneOutboundMode;
  ownerNumber: string | null;
  pinSet: boolean;
  pinLockedUntil: string | null;
  heldUntil: string | null;
  createdAt: string;
};
export type PhoneOffer = {
  on: boolean;
  mode: PhoneRequestMode;
  countries: string[];
  maxNumbers: number;
  /** The providers a number can be asked from. A server older than this page sends none. */
  providers?: { id: PhoneProviderId; countries: string[] }[];
  /** What a request that names no provider uses. */
  defaultProvider?: PhoneProviderId | null;
};
/** A call a bot of this person is placing now (`GET /api/phone/calls/live`). `requestedIn` is the chat that asked for it. */
export type LivePhoneCall = {
  id: string;
  botName: string;
  number: string | null;
  status: "ringing" | "active";
  requestedIn: string | null;
  startedAt: string;
};
export type PhoneAdminNumber = BotPhoneNumber & {
  ownerUserId: string;
  ownerName: string;
  botName: string;
  botKind: "chief" | "specialist";
};
/** A bot an administrator may give a number to (`GET /api/phone/bots`). */
export type PhoneAssignableBot = {
  id: string;
  name: string;
  kind: "chief" | "specialist";
  ownerUserId: string;
  ownerName: string;
  /** It has a number or a request now, so it cannot be given a second. */
  hasNumber: boolean;
};
export type PhoneOptout = {
  id: string;
  number: string;
  reason: PhoneOptoutReason;
  createdAt: string;
};

const refresh = () => queryClient.invalidateQueries({ queryKey: ["phone"] });
const path = (botId: string) => `/api/bots/${encodeURIComponent(botId)}/phone`;

export const phoneApi = {
  forBot: (botId: string) =>
    call<{ number: BotPhoneNumber | null; offer: PhoneOffer }>(path(botId)),
  request: (
    botId: string,
    input: { country: string; areaCode?: string | null; provider?: PhoneProviderId },
  ) => call<{ number: BotPhoneNumber }>(path(botId), "POST", input).then(refresh),
  update: (
    botId: string,
    patch: {
      inbound?: PhoneInboundMode;
      outbound?: PhoneOutboundMode;
      ownerNumber?: string | null;
    },
  ) => call<{ number: BotPhoneNumber }>(path(botId), "PATCH", patch).then(refresh),
  setPin: (botId: string, pin: string | null) =>
    call<{ number: BotPhoneNumber }>(`${path(botId)}/pin`, "PUT", { pin }).then(refresh),
  release: (botId: string) => call<{ ok: true }>(path(botId), "DELETE").then(refresh),
  offer: () => call<PhoneOffer>("/api/phone/offer"),
  hangUp: (id: string) =>
    call<{ ok: true }>(`/api/phone/calls/${encodeURIComponent(id)}/hangup`, "POST", {}),
  approve: (id: string) =>
    call<unknown>(`/api/phone/numbers/${id}/approve`, "POST", {}).then(refresh),
  reject: (id: string) =>
    call<unknown>(`/api/phone/numbers/${id}/reject`, "POST", {}).then(refresh),
  operatorRelease: (id: string) =>
    call<unknown>(`/api/phone/numbers/${id}/release`, "POST", {}).then(refresh),
  attach: (input: { botId: string; number: string; provider?: PhoneProviderId }) =>
    call<{ number: BotPhoneNumber }>("/api/phone/numbers/attach", "POST", input).then(refresh),
  reassign: (id: string, botId: string) =>
    call<unknown>(`/api/phone/numbers/${id}/reassign`, "POST", { botId }).then(refresh),
  addOptout: (number: string) =>
    call<unknown>("/api/phone/optouts", "POST", { number }).then(refresh),
  removeOptout: (id: string) => call<unknown>(`/api/phone/optouts/${id}`, "DELETE").then(refresh),
};

export const phoneQueries = {
  offer: () =>
    queryOptions({
      queryKey: ["phone", "offer"],
      queryFn: () => phoneApi.offer(),
      staleTime: 5 * 60_000,
    }),
  /** The calls that run now for one chat. */
  live: (conversationId: string | undefined) =>
    pageInfiniteOptions<LivePhoneCall>(
      ["phone", "live", conversationId ?? ""],
      "/api/phone/calls/live",
      { conversationId },
    ),
  forBot: (botId: string) =>
    queryOptions({ queryKey: ["phone", "bot", botId], queryFn: () => phoneApi.forBot(botId) }),
  /** The numbers the filters keep, requests first. The server does the filtering. */
  numbers: ({ status, provider, q }: PhoneSearch) =>
    pageInfiniteOptions<PhoneAdminNumber>(
      ["phone", "numbers", { status, provider, q }],
      "/api/phone/numbers",
      { status, provider, q },
    ),
  numbersSummary: ({ status, provider, q }: PhoneSearch) =>
    queryOptions({
      queryKey: ["phone", "numbers-summary", { status, provider, q }],
      queryFn: () =>
        call<{ total: number; matching: number }>(
          withQuery("/api/phone/numbers/summary", { status, provider, q }),
        ),
    }),
  /** The bots a number may be given to. `q` is what is typed in the picker. */
  bots: (q: string) =>
    pageInfiniteOptions<PhoneAssignableBot>(["phone", "bots", q], "/api/phone/bots", { q }),
  optouts: () => pageInfiniteOptions<PhoneOptout>(["phone", "optouts"], "/api/phone/optouts"),
};
