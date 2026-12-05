import { queryOptions } from "@tanstack/react-query";
import { PAGE_LIMIT_MAX } from "@zetta/core/page";

import { t } from "@/i18n";
import { callPage, fetchAllPages } from "@/lib/page";
import { serverOrigin } from "@/lib/server-origin";
import { call, type OutputStyleKey } from "../chat/chat-client";
import { STATIC } from "@/lib/query-policy";

export type StyleScope = "private" | "installation";
export type BuiltinStyle = {
  key: Exclude<OutputStyleKey, "custom">;
  name: string;
  description: string;
  body: string;
};
export type OutputStyle = {
  id: string;
  name: string;
  description: string;
  body: string;
  scope: StyleScope;
  version: number;
  /** True for a style the signed-in user owns. */
  mine: boolean;
  ownerName: string;
  updatedAt: string;
};
export type StyleDraft = { name: string; description: string; body: string };

const BUILTIN_KEY = {
  default: {
    name: "outputStyles:builtin.default.name",
    description: "outputStyles:builtin.default.description",
  },
  proactive: {
    name: "outputStyles:builtin.proactive.name",
    description: "outputStyles:builtin.proactive.description",
  },
  concise: {
    name: "outputStyles:builtin.concise.name",
    description: "outputStyles:builtin.concise.description",
  },
  explanatory: {
    name: "outputStyles:builtin.explanatory.name",
    description: "outputStyles:builtin.explanatory.description",
  },
  learning: {
    name: "outputStyles:builtin.learning.name",
    description: "outputStyles:builtin.learning.description",
  },
} as const satisfies Record<BuiltinStyle["key"], { name: string; description: string }>;

const isBuiltin = (key: string): key is BuiltinStyle["key"] => Object.hasOwn(BUILTIN_KEY, key);

/** A built-in style's name and description in the language shown; one this app does not know keeps the server's text. */
export const builtinText = (style: Pick<BuiltinStyle, "key" | "name" | "description">) =>
  isBuiltin(style.key)
    ? { name: t(BUILTIN_KEY[style.key].name), description: t(BUILTIN_KEY[style.key].description) }
    : { name: style.name, description: style.description };

/** The name of the style a draft picked. A custom style is named by its row, which a draft does not carry. */
export const styleLabel = (key: OutputStyleKey) =>
  isBuiltin(key) ? t(BUILTIN_KEY[key].name) : t("outputStyles:custom");

export const outputStylesApi = {
  /** Every style: the pickers are selects. The built-ins come beside each page. */
  list: async () => {
    const first = await callPage<OutputStyle, { builtins: BuiltinStyle[] }>("/api/output-styles", {
      limit: PAGE_LIMIT_MAX,
    });
    const styles = first.nextCursor
      ? await fetchAllPages<OutputStyle>("/api/output-styles")
      : first.items;
    return { builtins: first.builtins, styles };
  },
  create: (v: StyleDraft & { scope?: StyleScope }) =>
    call<{ style: OutputStyle }>("/api/output-styles", "POST", v).then((r) => r.style),
  update: (id: string, expectedVersion: number, v: Partial<StyleDraft> & { scope?: StyleScope }) =>
    call<{ style: OutputStyle }>(`/api/output-styles/${id}`, "PATCH", {
      expectedVersion,
      ...v,
    }).then((r) => r.style),
  archive: (id: string) => call(`/api/output-styles/${id}`, "DELETE"),
  /** Creates a private style from a Claude Code style file. */
  importFile: (markdown: string) =>
    call<{ style: OutputStyle }>("/api/output-styles/import", "POST", { markdown }).then(
      (r) => r.style,
    ),
};

/** One key for the list: after a write to a style, invalidate `["output-styles"]`. */
export const outputStylesQueries = {
  list: () =>
    queryOptions({ queryKey: ["output-styles"], queryFn: () => outputStylesApi.list(), ...STATIC }),
};

/** The file itself: the server answers with an attachment, so a plain link downloads it. */
export const exportUrl = (target: { id: string } | { builtin: string }) =>
  new URL(
    "builtin" in target
      ? `/api/output-styles/builtin/${target.builtin}/export`
      : `/api/output-styles/${target.id}/export`,
    serverOrigin(),
  ).href;
