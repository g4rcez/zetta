import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { en } from "./en";
import { ptBR } from "./pt-BR";

type Tree = { [key: string]: string | Tree };
const flat = (tree: Tree, prefix = ""): Record<string, string> =>
  Object.assign(
    {},
    ...Object.entries(tree).map(([key, value]) =>
      typeof value === "string" ? { [prefix + key]: value } : flat(value, `${prefix}${key}.`),
    ),
  );
const holes = (text: string) => [...text.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort();

describe("the phone app's text", () => {
  const english = flat(en as Tree);
  const portuguese = flat(ptBR as Tree);
  test("has the same messages in both languages, plus Portuguese's `many`", () => {
    const wanted = Object.keys(english);
    const many = wanted.filter((k) => k.endsWith("_one")).map((k) => k.replace(/_one$/, "_many"));
    expect(Object.keys(portuguese).sort()).toEqual([...wanted, ...many].sort());
  });
  test("has every message the launcher page and its code name", () => {
    const html = readFileSync(new URL("../launcher/index.html", import.meta.url), "utf8");
    const code = readFileSync(new URL("../launcher/app.ts", import.meta.url), "utf8");
    const named = [
      ...[...html.matchAll(/data-i18n(?:-placeholder)?="([^"]+)"/g)].map((m) => m[1]!),
      ...[...code.matchAll(/"((?:page|boot|server|add|scan|lock|share)\.[A-Za-z]+)"/g)].map(
        (m) => m[1]!,
      ),
    ];
    expect(named.length).toBeGreaterThan(15);
    const known = new Set(Object.keys(english).map((key) => key.replace(/_(one|other)$/, "")));
    expect(named.filter((key) => !known.has(key))).toEqual([]);
  });
  test("asks for the same values", () => {
    for (const [key, text] of Object.entries(english))
      expect([key, holes(portuguese[key]!)]).toEqual([key, holes(text)]);
  });
});
