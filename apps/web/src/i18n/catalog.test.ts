import { LANGUAGES, type Language } from "@zetta/core/language";
import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";

import { en } from "./locales/en";
import { ptBR } from "./locales/pt-BR";

type Tree = { [key: string]: string | Tree };

const CATALOGS: Record<Language, Tree> = { en: en as Tree, "pt-BR": ptBR as Tree };

/** `{"a.b": "text"}` for every message of a catalog. */
const flat = (tree: Tree, prefix = ""): Record<string, string> =>
  Object.assign(
    {},
    ...Object.entries(tree).map(([key, value]) =>
      typeof value === "string" ? { [prefix + key]: value } : flat(value, `${prefix}${key}.`),
    ),
  );

const PLURAL = /_(zero|one|two|few|many|other)$/;
const base = (key: string) => key.replace(PLURAL, "");
/** What a message needs from its caller: `{{values}}` and the tags `<Trans>` fills. */
const holes = (text: string) =>
  [
    ...new Set([
      ...[...text.matchAll(/\{\{\s*([^},\s]+)[^}]*\}\}/g)].map((m) => `{{${m[1]}}}`),
      ...[...text.matchAll(/<\/?([A-Za-z0-9]+)\s*\/?>/g)].map((m) => `<${m[1]}>`),
    ]),
  ].sort();

const english = flat(en as Tree);

describe.each(LANGUAGES)("the %s text", (language) => {
  const messages = flat(CATALOGS[language]);

  test("has every message of the English text, and no other", () => {
    const wanted = new Set(Object.keys(english).map(base));
    const found = new Set(Object.keys(messages).map(base));
    expect([...wanted].filter((key) => !found.has(key))).toEqual([]);
    expect([...found].filter((key) => !wanted.has(key))).toEqual([]);
  });

  test("has a form for every plural category of the language", () => {
    const categories = new Intl.PluralRules(language).resolvedOptions().pluralCategories;
    const plurals = new Set(
      Object.keys(english)
        .filter((k) => PLURAL.test(k))
        .map(base),
    );
    const missing = [...plurals].flatMap((key) =>
      categories.filter((c) => !(`${key}_${c}` in messages)).map((c) => `${key}_${c}`),
    );
    expect(missing).toEqual([]);
  });

  test("has no empty message", () => {
    expect(Object.entries(messages).filter(([, text]) => !text.trim())).toEqual([]);
  });

  test("names no tag after an HTML element that cannot hold text", () => {
    // `<Trans>` parses a message as HTML: `<link>docs</link>` would render an empty link with "docs" outside it.
    const VOID = /<\/?(area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)>/;
    expect(
      Object.entries(messages).filter(([, text]) => VOID.test(text) && !/<br\s*\/>/.test(text)),
    ).toEqual([]);
  });

  test("asks its caller for the same values and tags as the English text", () => {
    const wrong = Object.entries(messages).flatMap(([key, text]) => {
      // A plural form may leave out the number ("one task"), so the forms are compared with all the English forms together.
      const source = PLURAL.test(key)
        ? Object.entries(english)
            .filter(([k]) => base(k) === base(key))
            .map(([, v]) => v)
            .join(" ")
        : english[key]!;
      const expected = holes(source);
      const got = holes(text);
      const ok = PLURAL.test(key)
        ? got.every((h) => expected.includes(h))
        : got.join() === expected.join();
      return ok ? [] : [`${key}: ${got.join(" ")} instead of ${expected.join(" ")}`];
    });
    expect(wrong).toEqual([]);
  });
});

test("every namespace file is part of its language", () => {
  for (const [folder, catalog] of [
    ["en", en],
    ["pt-BR", ptBR],
  ] as const) {
    const files = readdirSync(new URL(`./locales/${folder}`, import.meta.url))
      .filter((f) => f.endsWith(".ts") && f !== "index.ts")
      .map((f) => f.replace(/\.ts$/, "").replace(/-(\w)/g, (_, c: string) => c.toUpperCase()));
    expect(Object.keys(catalog).sort()).toEqual(files.sort());
  }
});
