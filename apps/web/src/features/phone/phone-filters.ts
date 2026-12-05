import {
  PHONE_PROVIDER_IDS,
  type PhoneNumberStatus,
  type PhoneProviderId,
} from "@zetta/core/phone";
import { searchText } from "../shared/search-params";

/** The statuses the Numbers page filters on (a released number is no longer listed). */
export const PHONE_STATUS_FILTERS = [
  "requested",
  "pending_review",
  "active",
  "held",
  "failed",
] as const satisfies readonly PhoneNumberStatus[];
export type PhoneStatusFilter = (typeof PHONE_STATUS_FILTERS)[number];

/** What the address of the Numbers page holds. A filter at its default (all) is left out. */
export type PhoneSearch = {
  status?: PhoneStatusFilter;
  provider?: PhoneProviderId;
  q?: string;
};

/** Drops every value that is not understood, so a hand-edited address never breaks the page. */
export function parsePhoneSearch(raw: Record<string, unknown>): PhoneSearch {
  const status = PHONE_STATUS_FILTERS.find((s) => s === raw.status);
  const provider = PHONE_PROVIDER_IDS.find((p) => p === raw.provider);
  const q = searchText(raw.q, 100);
  return {
    ...(status ? { status } : {}),
    ...(provider ? { provider } : {}),
    ...(q ? { q } : {}),
  };
}
