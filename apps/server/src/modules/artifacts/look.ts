/**
 * The look of one artifact: a few colours and two font names a person asked for in the chat ("navy headings, Georgia for titles").
 * It is data, never CSS: colours are `#rrggbb` and fonts come from a fixed list, so nothing a bot writes here can load a file or a URL.
 * The look travels inside the file, as a comment on its first line, so every version carries its own and the artifact table stays as it is.
 */
import { z } from "zod";
import type { ArtifactKind } from "@zetta/db/schema/artifacts";
import { ARTIFACT_CSS } from "./design-system";

/** Fonts a look may name, with the family each falls back to where the font is not installed. */
export const LOOK_FONTS = {
  Arial: "sans",
  Helvetica: "sans",
  Verdana: "sans",
  Tahoma: "sans",
  "Trebuchet MS": "sans",
  Calibri: "sans",
  Georgia: "serif",
  "Times New Roman": "serif",
  Garamond: "serif",
  Palatino: "serif",
  Cambria: "serif",
  "Courier New": "mono",
} as const;
export type LookFont = keyof typeof LOOK_FONTS;
export type FontFamily = (typeof LOOK_FONTS)[LookFont];
const FONT_NAMES = Object.keys(LOOK_FONTS) as LookFont[];

const color = z
  .string()
  .regex(/^#[0-9a-f]{6}$/i)
  .transform((v) => v.toLowerCase());
const font = z.preprocess(
  (v) =>
    typeof v === "string"
      ? (FONT_NAMES.find((n) => n.toLowerCase() === v.trim().toLowerCase()) ?? v)
      : v,
  z.enum(FONT_NAMES as [LookFont, ...LookFont[]]),
);
export const lookSchema = z.strictObject({
  heading: color.optional(),
  text: color.optional(),
  accent: color.optional(),
  background: color.optional(),
  headingFont: font.optional(),
  bodyFont: font.optional(),
});
export type Look = z.infer<typeof lookSchema>;
/** What a bot sends: fields to change, or `"default"` to go back to the Zetta look. */
export const lookArg = z.union([z.literal("default"), lookSchema]);
export type LookArg = z.infer<typeof lookArg>;

/** The kinds whose file can carry a look. */
export const takesLook = (kind: ArtifactKind) => kind === "html" || kind === "markdown";
/** A file bigger than this is neither restyled nor converted. */
export const MAX_LOOK_BYTES = 2 * 1024 * 1024;

const MARK = /^﻿?<!-- zetta:look (\{[^\n]{0,400}?\}) -->\r?\n?/;

const clean = (look: Look | undefined): Look | undefined => {
  if (!look) return undefined;
  const set = Object.fromEntries(Object.entries(look).filter(([, v]) => v !== undefined)) as Look;
  return Object.keys(set).length ? set : undefined;
};

/** The look a file carries, or nothing. Whatever the first line holds is validated again: the file is not trusted. */
export function readLook(text: string): Look | undefined {
  const m = MARK.exec(text);
  if (!m) return undefined;
  try {
    return clean(lookSchema.parse(JSON.parse(m[1]!)));
  } catch {
    return undefined;
  }
}
/** The file without its look line. */
export const stripLook = (text: string) => text.replace(MARK, "");
/** The file with this look as its first line; without a look, the bare file. */
export function withLook(text: string, look: Look | undefined) {
  const set = clean(look);
  const bare = stripLook(text);
  return set ? `<!-- zetta:look ${JSON.stringify(set)} -->\n${bare}` : bare;
}
/** New fields win; the rest of the earlier look stays. */
export const mergeLook = (before: Look | undefined, next: Look | undefined) =>
  clean({ ...before, ...clean(next) });

const GENERIC = {
  sans: "ui-sans-serif,system-ui,sans-serif",
  serif: "ui-serif,serif",
  mono: "ui-monospace,monospace",
} as const satisfies Record<FontFamily, string>;
const stack = (f: LookFont) => `"${f}",${GENERIC[LOOK_FONTS[f]]}`;
const LIGHT_TOKENS = /^:root\{([^}]*)\}/.exec(ARTIFACT_CSS)?.[1] ?? "";

/**
 * The stylesheet that puts a look on top of the design system in an HTML artifact. An artifact with its own colours is shown the same in
 * light and dark, because a colour a person picked for one cannot be turned into the other.
 */
export function lookCss(look: Look | undefined) {
  const l = clean(look);
  if (!l) return "";
  const tokens = [
    l.background && `--background:${l.background};--card:${l.background}`,
    l.text && `--foreground:${l.text};--card-foreground:${l.text}`,
    l.accent && `--primary:${l.accent};--ring:${l.accent};--chart-1:${l.accent}`,
  ].filter(Boolean);
  const colored = l.heading || tokens.length > 0;
  return [
    colored && `@media (prefers-color-scheme:dark){:root{${LIGHT_TOKENS}}}`,
    tokens.length > 0 && `:root{${tokens.join(";")}}`,
    l.bodyFont && `body{font-family:${stack(l.bodyFont)}}`,
    (l.heading || l.headingFont) &&
      `h1,h2,h3,h4,h5,h6{${[l.heading && `color:${l.heading}`, l.headingFont && `font-family:${stack(l.headingFont)}`].filter(Boolean).join(";")}}`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** The part of the bot instructions about an artifact's look. */
export const lookPrompt = () =>
  `To change an HTML or Markdown artifact's look when the user asks, send only {"title":"<its title>","look":{...}} (no path or content): it saves a new version, and later versions and downloads keep the look. look: heading, text, accent, background ("#rrggbb"), headingFont, bodyFont (${FONT_NAMES.join(", ")}); send only what changes, or "look":"default". A presentation is one <section> per slide (Markdown: slides split by ---, each starting with a heading), so the user can download it as slides.`;
