import type { CSSProperties } from "react";

/** The look a person asked for on one artifact. The server checks it: colours are `#rrggbb` and fonts come from its list. */
export type ArtifactLook = {
  heading?: string;
  text?: string;
  accent?: string;
  background?: string;
  headingFont?: string;
  bodyFont?: string;
};

/** The look travels as the first line of the file; it is not text of the document. */
const LOOK_LINE = /^\uFEFF?<!-- zetta:look \{[^\n]{0,400}?\} -->\r?\n?/;
export const stripLookLine = (text: string) => text.replace(LOOK_LINE, "");

const SERIF = new Set(["Georgia", "Times New Roman", "Garamond", "Palatino", "Cambria"]);
const stack = (font: string) =>
  `"${font.replace(/["\\;{}<>]/g, "")}", ${font === "Courier New" ? "monospace" : SERIF.has(font) ? "serif" : "sans-serif"}`;

/**
 * What the Markdown preview puts on its column for a look: `data-look` names the parts index.css restyles, and the style holds the values.
 * An artifact with its own colours is drawn on a light page in both themes, like its page preview and its downloads.
 */
export function lookProps(look: ArtifactLook | null | undefined) {
  if (!look) return {};
  const colored = Boolean(look.heading || look.text || look.accent || look.background);
  const parts = [
    look.heading && "heading",
    look.headingFont && "heading-font",
    look.accent && "accent",
    colored && "page",
  ].filter(Boolean);
  const style = {
    ...(look.heading ? { "--look-heading": look.heading } : {}),
    ...(look.headingFont ? { "--look-heading-font": stack(look.headingFont) } : {}),
    ...(look.accent ? { "--look-accent": look.accent, "--primary": look.accent } : {}),
    ...(look.background ? { "--background": look.background } : {}),
    ...(look.text ? { "--foreground": look.text } : {}),
    ...(look.bodyFont ? { fontFamily: stack(look.bodyFont) } : {}),
  } as CSSProperties;
  return {
    ...(parts.length ? { "data-look": parts.join(" ") } : {}),
    ...(colored ? { "data-theme-preview": "light" } : {}),
    style,
  };
}
