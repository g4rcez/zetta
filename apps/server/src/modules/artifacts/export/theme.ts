import { LOOK_FONTS, type FontFamily, type Look, type LookFont } from "../look";

/** A look with every value filled in: what a person chose, and the Zetta defaults for the rest. Colours are `rrggbb`, without the `#`. */
export type Theme = {
  heading: string;
  text: string;
  accent: string;
  /** Only when the person chose one: a download has a white page otherwise. */
  background: string | undefined;
  muted: string;
  border: string;
  headingFont: LookFont;
  bodyFont: LookFont;
  headingFamily: FontFamily;
  bodyFamily: FontFamily;
};

const hex = (v: string) => v.replace("#", "").toUpperCase();
const mix = (a: string, b: string, t: number) =>
  [0, 2, 4]
    .map((i) =>
      Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")
    .toUpperCase();

export function themeOf(look: Look | undefined): Theme {
  const text = hex(look?.text ?? "#18181b");
  const page = hex(look?.background ?? "#ffffff");
  const headingFont = look?.headingFont ?? "Arial";
  const bodyFont = look?.bodyFont ?? "Arial";
  return {
    heading: hex(look?.heading ?? look?.text ?? "#18181b"),
    text,
    accent: hex(look?.accent ?? "#015a45"),
    background: look?.background ? page : undefined,
    // Table headers, code and lines follow the page: a tint of the text colour over it.
    muted: mix(page, text, 0.07),
    border: mix(page, text, 0.2),
    headingFont,
    bodyFont,
    headingFamily: LOOK_FONTS[headingFont],
    bodyFamily: LOOK_FONTS[bodyFont],
  };
}

/** Text for an XML file: escaped, and without the characters XML 1.0 cannot hold. */
export const xml = (s: string) =>
  s
    // oxlint-disable-next-line no-control-regex -- removes control characters on purpose
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
