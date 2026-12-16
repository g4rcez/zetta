/**
 * A PDF written straight from the artifact's blocks: headings, paragraphs, lists, code and tables laid out on A4 pages. It is a document
 * of the artifact's text in its colours, not a picture of the page: nothing is rendered, so no script runs and no address is opened.
 * It uses the three font families every PDF reader has, which hold Western European text; a character outside them is left out.
 */
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import type { Block, Mark, Run } from "./blocks";
import type { FontFamily } from "../look";
import type { Theme } from "./theme";

const PAGE = { width: 595.28, height: 841.89, margin: 56 } as const;
const WIDTH = PAGE.width - 2 * PAGE.margin;
const HEADING_SIZE = [20, 16, 13, 11.5] as const;
const BODY = 10.5;
const FACES = {
  sans: [
    StandardFonts.Helvetica,
    StandardFonts.HelveticaBold,
    StandardFonts.HelveticaOblique,
    StandardFonts.HelveticaBoldOblique,
  ],
  serif: [
    StandardFonts.TimesRoman,
    StandardFonts.TimesRomanBold,
    StandardFonts.TimesRomanItalic,
    StandardFonts.TimesRomanBoldItalic,
  ],
  mono: [
    StandardFonts.Courier,
    StandardFonts.CourierBold,
    StandardFonts.CourierOblique,
    StandardFonts.CourierBoldOblique,
  ],
} as const satisfies Record<FontFamily, readonly StandardFonts[]>;
const SWAP: Record<string, string> = {
  "→": "->",
  "←": "<-",
  "⇒": "=>",
  "≥": ">=",
  "≤": "<=",
  "≠": "!=",
  "✓": "x",
  "✔": "x",
  "‑": "-",
  "−": "-",
};

const color = (hex: string) =>
  rgb(
    parseInt(hex.slice(0, 2), 16) / 255,
    parseInt(hex.slice(2, 4), 16) / 255,
    parseInt(hex.slice(4, 6), 16) / 255,
  );

type Piece = {
  text: string;
  font: PDFFont;
  color: ReturnType<typeof rgb>;
  width: number;
  space: boolean;
};

export async function toPdf(
  blocks: Block[],
  theme: Theme,
  title: string,
  paging: "flow" | "slides" = "flow",
) {
  const doc = await PDFDocument.create();
  doc.setTitle(title);
  doc.setCreator("Zetta");
  doc.setProducer("Zetta");
  const cache = new Map<string, PDFFont>();
  const face = (family: FontFamily, marks: readonly Mark[] = [], bold = false) => {
    const name =
      FACES[marks.includes("code") ? "mono" : family][
        (bold || marks.includes("bold") ? 1 : 0) + (marks.includes("italic") ? 2 : 0)
      ]!;
    let font = cache.get(name);
    if (!font) cache.set(name, (font = doc.embedStandardFont(name)));
    return font;
  };
  const known = new Set(face("sans").getCharacterSet());
  /** Only what the fonts can draw: a few signs become ASCII, tabs and odd spaces become spaces, the rest is left out. */
  const fit = (text: string) => {
    let out = "";
    for (const ch of text.normalize("NFC")) {
      const code = ch.codePointAt(0)!;
      if (known.has(code) && code >= 32) out += ch;
      else if (SWAP[ch]) out += SWAP[ch];
      else if (/\s/u.test(ch)) out += " ";
    }
    return out;
  };

  let page!: PDFPage;
  let y = 0;
  const paint = theme.background ? color(theme.background) : undefined;
  const newPage = () => {
    page = doc.addPage([PAGE.width, PAGE.height]);
    if (paint)
      page.drawRectangle({ x: 0, y: 0, width: PAGE.width, height: PAGE.height, color: paint });
    y = PAGE.height - PAGE.margin;
  };
  const room = (height: number) => {
    if (y - height < PAGE.margin) newPage();
  };
  newPage();

  /** Breaks runs into lines no wider than `width`. A word longer than a line is cut. */
  const wrap = (
    runs: readonly Run[],
    size: number,
    width: number,
    family: FontFamily,
    ink: string,
    bold = false,
  ) => {
    const lines: Piece[][] = [[]];
    let used = 0;
    const add = (p: Piece) => {
      const gap = p.space && lines.at(-1)!.length ? p.font.widthOfTextAtSize(" ", size) : 0;
      if (used + gap + p.width > width && lines.at(-1)!.length) {
        lines.push([]);
        used = 0;
        add({ ...p, space: false });
        return;
      }
      lines.at(-1)!.push({ ...p, space: gap > 0 });
      used += gap + p.width;
    };
    let glued = false;
    for (const r of runs) {
      const font = face(family, r.marks, bold);
      const tint = color(r.marks.includes("link") ? theme.accent : ink);
      const text = fit(r.text);
      const words = text.split(" ");
      words.forEach((w, i) => {
        // A run that starts without a space continues the word before it ("bold" + "," stay together).
        const space = i > 0 || !glued;
        if (w === "") return;
        let rest = w;
        let first = true;
        while (rest) {
          let take = rest.length;
          while (take > 1 && font.widthOfTextAtSize(rest.slice(0, take), size) > width) take--;
          const part = rest.slice(0, take);
          add({
            text: part,
            font,
            color: tint,
            width: font.widthOfTextAtSize(part, size),
            space: first ? space : false,
          });
          rest = rest.slice(take);
          first = false;
        }
      });
      glued = text !== "" && !text.endsWith(" ");
    }
    return lines.filter((l) => l.length);
  };
  const draw = (lines: Piece[][], size: number, x: number, lead = 1.45) => {
    for (const l of lines) {
      room(size * lead);
      y -= size * lead;
      let at = x;
      for (const p of l) {
        if (p.space) at += p.font.widthOfTextAtSize(" ", size);
        page.drawText(p.text, { x: at, y: y + size * 0.3, size, font: p.font, color: p.color });
        at += p.width;
      }
    }
  };
  const gap = (h: number) => {
    y -= h;
  };

  let slides = 0;
  for (const b of blocks) {
    switch (b.type) {
      case "slide":
        if (paging === "slides" && slides++ > 0) newPage();
        break;
      case "heading": {
        const size = HEADING_SIZE[b.level - 1]!;
        // A heading never ends a page: it moves on with the line after it.
        room(size * 1.45 + 40);
        gap(size * 0.5);
        draw(
          wrap(b.runs, size, WIDTH, theme.headingFamily, theme.heading, true),
          size,
          PAGE.margin,
          1.3,
        );
        gap(size * 0.35);
        break;
      }
      case "paragraph":
        draw(wrap(b.runs, BODY, WIDTH, theme.bodyFamily, theme.text), BODY, PAGE.margin);
        gap(7);
        break;
      case "item": {
        const indent = 16 * (b.depth + 1);
        const lines = wrap(b.runs, BODY, WIDTH - indent, theme.bodyFamily, theme.text);
        room(BODY * 1.45);
        if (b.marker)
          page.drawText(fit(b.marker), {
            x: PAGE.margin + indent - 13,
            y: y - BODY * 1.45 + BODY * 0.3,
            size: BODY,
            font: face(theme.bodyFamily),
            color: color(theme.accent),
          });
        draw(lines, BODY, PAGE.margin + indent);
        gap(3);
        break;
      }
      case "code": {
        const size = 8.5;
        const font = face("mono");
        const perLine = Math.max(Math.floor((WIDTH - 16) / font.widthOfTextAtSize("m", size)), 10);
        const lines = b.text.split("\n").flatMap((l) => {
          const text = fit(l.replace(/\t/g, "  "));
          const parts: string[] = [];
          for (let i = 0; i < Math.max(text.length, 1); i += perLine)
            parts.push(text.slice(i, i + perLine));
          return parts;
        });
        gap(2);
        for (const l of lines) {
          const h = size * 1.4;
          room(h);
          y -= h;
          page.drawRectangle({
            x: PAGE.margin,
            y,
            width: WIDTH,
            height: h + 0.5,
            color: color(theme.muted),
          });
          page.drawText(l, {
            x: PAGE.margin + 8,
            y: y + size * 0.35,
            size,
            font,
            color: color(theme.text),
          });
        }
        gap(10);
        break;
      }
      case "rule":
        room(16);
        gap(8);
        page.drawLine({
          start: { x: PAGE.margin, y },
          end: { x: PAGE.margin + WIDTH, y },
          thickness: 0.75,
          color: color(theme.border),
        });
        gap(8);
        break;
      case "table": {
        const cols = Math.max(b.head.length, ...b.rows.map((r) => r.length), 1);
        const w = WIDTH / cols;
        const size = 9;
        const row = (cells: string[], head: boolean) => {
          const texts = Array.from({ length: cols }, (_, i) =>
            wrap(
              [{ text: cells[i] ?? "", marks: head ? ["bold"] : [] }],
              size,
              w - 10,
              theme.bodyFamily,
              theme.text,
            ).slice(0, 40),
          );
          const h = Math.max(...texts.map((t) => t.length), 1) * size * 1.4 + 8;
          room(h);
          const top = y;
          texts.forEach((lines, i) => {
            page.drawRectangle({
              x: PAGE.margin + i * w,
              y: top - h,
              width: w,
              height: h,
              borderColor: color(theme.border),
              borderWidth: 0.5,
              ...(head ? { color: color(theme.muted) } : {}),
            });
            lines.forEach((l, n) => {
              let at = PAGE.margin + i * w + 5;
              for (const p of l) {
                if (p.space) at += p.font.widthOfTextAtSize(" ", size);
                page.drawText(p.text, {
                  x: at,
                  y: top - 4 - (n + 1) * size * 1.4 + size * 0.35,
                  size,
                  font: p.font,
                  color: p.color,
                });
                at += p.width;
              }
            });
          });
          y = top - h;
        };
        gap(4);
        if (b.head.length) row(b.head, true);
        b.rows.forEach((r) => row(r, false));
        gap(12);
        break;
      }
    }
  }
  return doc.save({ useObjectStreams: false });
}
