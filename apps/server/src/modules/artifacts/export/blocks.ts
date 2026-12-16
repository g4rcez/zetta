/**
 * What every download is built from: the artifact's text as a flat list of blocks (headings, paragraphs, list items, code, tables).
 * The file is untrusted. It is only parsed: no script runs, no stylesheet is applied, and nothing a tag points at (an image, a frame, a
 * stylesheet, a local file) is ever opened. An image leaves its alt text and a link keeps its address as text.
 */
import { createRequire } from "node:module";
import { marked } from "marked";
import { stripLook } from "../look";

// Loaded with require, like the HTML sanitizer loads it: the same parser imported both ways in one process fails to start.
const { parseDocument } = createRequire(import.meta.url)(
  "htmlparser2",
) as typeof import("htmlparser2");

export type Mark = "bold" | "italic" | "code" | "link";
export type Run = { text: string; marks: readonly Mark[]; href?: string | undefined };
export type Block =
  | { type: "heading"; level: 1 | 2 | 3 | 4; runs: Run[] }
  | { type: "paragraph"; runs: Run[] }
  | { type: "item"; depth: number; marker: string; runs: Run[] }
  | { type: "code"; text: string }
  | { type: "table"; head: string[]; rows: string[][] }
  | { type: "rule" }
  /** A slide starts here (a `<section>` or an element with the class `slide`). */
  | { type: "slide" };

type Node = {
  type: string;
  data?: string;
  name?: string;
  attribs?: Record<string, string>;
  children?: Node[];
};

/** Never read: code, styles, embedded documents and controls. */
const SKIP = new Set(
  "script style head template noscript svg math iframe frame object embed canvas video audio source track link meta base title select option button input textarea dialog".split(
    " ",
  ),
);
const INLINE: Record<string, Mark | undefined> = {
  b: "bold",
  strong: "bold",
  i: "italic",
  em: "italic",
  cite: "italic",
  code: "code",
  kbd: "code",
  samp: "code",
  tt: "code",
};
const PHRASING = new Set(
  "a abbr b bdi bdo big cite code data del dfn em font i ins kbd label mark q s samp small span strong sub sup time tt u var wbr".split(
    " ",
  ),
);
const MAX_BLOCKS = 20_000;

const textOf = (n: Node): string =>
  n.type === "text"
    ? (n.data ?? "")
    : n.name === "br"
      ? "\n"
      : n.name && SKIP.has(n.name)
        ? ""
        : (n.children ?? []).map(textOf).join("");
const squash = (s: string) => s.replace(/\s+/g, " ");
/** Only addresses a person can follow from a document; `javascript:`, `file:` and the rest are dropped. */
const safeHref = (v: string | undefined) =>
  v && /^(https?:\/\/|mailto:)[^\s"<>]+$/i.test(v.trim()) ? v.trim().slice(0, 2000) : undefined;

/** The blocks of an HTML document, in reading order. */
export function htmlToBlocks(html: string): Block[] {
  const out: Block[] = [];
  let runs: Run[] = [];
  let inSlide = 0;
  const push = (b: Block) => {
    if (out.length < MAX_BLOCKS) out.push(b);
  };
  const tidy = (list: Run[]) => {
    const merged: Run[] = [];
    for (const r of list) {
      const last = merged.at(-1);
      if (last && last.href === r.href && last.marks.join() === r.marks.join()) last.text += r.text;
      else merged.push({ ...r });
    }
    for (const r of merged) r.text = squash(r.text);
    for (let i = 1; i < merged.length; i++)
      if (merged[i - 1]!.text.endsWith(" ")) merged[i]!.text = merged[i]!.text.replace(/^ /, "");
    if (merged[0]) merged[0].text = merged[0].text.trimStart();
    const end = merged.at(-1);
    if (end) end.text = end.text.trimEnd();
    return merged.filter((r) => r.text !== "");
  };
  const paragraph = (r: Run[]): Block => ({ type: "paragraph", runs: r });
  /** What loose text becomes right now: a paragraph, or a line of the list item being read. */
  let line = paragraph;
  const flush = (make: (r: Run[]) => Block = line) => {
    const done = tidy(runs);
    runs = [];
    if (done.length) push(make(done));
  };
  const table = (n: Node) => {
    const head: string[] = [];
    const rows: string[][] = [];
    const visit = (x: Node) => {
      if (x.name === "tr") {
        const cells = (x.children ?? []).filter((c) => c.name === "td" || c.name === "th");
        const texts = cells.map((c) => squash(textOf(c)).trim());
        if (!head.length && !rows.length && cells.length && cells.every((c) => c.name === "th"))
          head.push(...texts);
        else if (texts.length) rows.push(texts);
      } else if (x.name !== "table" || x === n) (x.children ?? []).forEach(visit);
    };
    visit(n);
    if (head.length || rows.length) push({ type: "table", head, rows: rows.slice(0, 2000) });
  };
  type Ctx = { marks: readonly Mark[]; href?: string | undefined; depth: number };
  const walk = (n: Node, c: Ctx, list?: { marker: "bullet" | "number"; n: number }) => {
    if (n.type === "text") {
      if (n.data) runs.push({ text: n.data, marks: c.marks, href: c.href });
      return;
    }
    const name = n.name;
    if (!name) return void (n.children ?? []).forEach((k) => walk(k, c));
    if (SKIP.has(name)) return;
    const kids = (next: Ctx = c) => (n.children ?? []).forEach((k) => walk(k, next));
    if (name === "br") return void runs.push({ text: " ", marks: c.marks });
    if (name === "img") {
      const alt = squash(n.attribs?.alt ?? "").trim();
      if (alt) runs.push({ text: `[${alt}]`, marks: [...c.marks, "italic"] });
      return;
    }
    if (name === "a") {
      const href = safeHref(n.attribs?.href);
      return kids(href ? { ...c, marks: [...c.marks, "link"], href } : c);
    }
    const mark = INLINE[name];
    if (mark) return kids(c.marks.includes(mark) ? c : { ...c, marks: [...c.marks, mark] });
    if (PHRASING.has(name)) return kids();
    // Everything else is a block: what was being written before it ends here.
    flush();
    const level = /^h([1-6])$/.exec(name)?.[1];
    if (level) {
      kids();
      return flush((r) => ({
        type: "heading",
        level: Math.min(Number(level), 4) as 1 | 2 | 3 | 4,
        runs: r,
      }));
    }
    if (name === "pre") {
      const text = textOf(n).replace(/\r\n?/g, "\n").replace(/\n+$/, "");
      if (text.trim()) push({ type: "code", text: text.slice(0, 200_000) });
      return;
    }
    if (name === "hr") return push({ type: "rule" });
    if (name === "table") return table(n);
    if (name === "ul" || name === "ol") {
      const state = { marker: name === "ol" ? ("number" as const) : ("bullet" as const), n: 0 };
      for (const k of n.children ?? []) walk(k, { ...c, depth: c.depth + 1 }, state);
      return flush();
    }
    if (name === "li") {
      let marker = list?.marker === "number" ? `${++list.n}.` : "•";
      const depth = Math.min(Math.max(c.depth - 1, 0), 6);
      const outer = line;
      // Only the first line of an item carries its marker.
      line = (r) => {
        const b: Block = { type: "item", depth, marker, runs: r };
        marker = "";
        return b;
      };
      const mine = line;
      for (const k of n.children ?? []) {
        line = mine;
        walk(k, c);
      }
      line = mine;
      flush();
      line = outer;
      return;
    }
    const slide =
      inSlide === 0 && (name === "section" || /(^|\s)slide(\s|$)/.test(n.attribs?.class ?? ""));
    if (slide) {
      push({ type: "slide" });
      inSlide++;
    }
    kids();
    flush();
    if (slide) inSlide--;
  };
  walk(parseDocument(stripLook(html)) as unknown as Node, { marks: [], depth: 0 });
  flush();
  return out;
}

/** The blocks of a Markdown file. Its frontmatter is metadata, not text, and is left out. */
export function markdownToBlocks(text: string): Block[] {
  const body = stripLook(text).replace(/^﻿?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/, "");
  return htmlToBlocks(marked.parse(body, { async: false, gfm: true }));
}

/** Plain text: one paragraph per run of lines. */
export const textToBlocks = (text: string): Block[] =>
  text
    .replace(/\r\n?/g, "\n")
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .slice(0, MAX_BLOCKS)
    .map((p) => ({ type: "paragraph", runs: [{ text: squash(p), marks: [] }] }));

export type Slide = { title: Run[]; blocks: Block[] };

const toSlide = (blocks: Block[]): Slide => {
  const at = blocks.findIndex((b) => b.type === "heading");
  const head = at === 0 ? (blocks[0] as Extract<Block, { type: "heading" }>) : undefined;
  return { title: head?.runs ?? [], blocks: head ? blocks.slice(1) : blocks };
};
const split = (blocks: Block[], on: "slide" | "rule") => {
  const parts: Block[][] = [[]];
  for (const b of blocks) {
    if (b.type === on) parts.push([]);
    else if (b.type !== "slide") parts.at(-1)!.push(b);
  }
  return parts.filter((p) => p.length > 0);
};

/**
 * The slides of a presentation, or none when the artifact is not one. A presentation has two or more marked slides, or (Markdown decks)
 * three or more parts split by rules where every part starts with a heading.
 */
export function slidesOf(blocks: Block[]): Slide[] {
  if (blocks.filter((b) => b.type === "slide").length >= 2)
    return split(blocks, "slide").map(toSlide);
  const parts = split(blocks, "rule");
  return parts.length >= 3 && parts.every((p) => p[0]!.type === "heading")
    ? parts.map(toSlide)
    : [];
}

export const plain = (runs: readonly Run[]) => runs.map((r) => r.text).join("");
