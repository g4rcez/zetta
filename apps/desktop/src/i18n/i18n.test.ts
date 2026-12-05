import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { appleLanguages, systemLanguage } from "../bun/system-language";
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

describe("the desktop text", () => {
  const english = flat(en as Tree);
  const portuguese = flat(ptBR as Tree);
  test("has the same messages in both languages, plus Portuguese's `many`", () => {
    const wanted = Object.keys(english);
    const many = wanted.filter((k) => k.endsWith("_one")).map((k) => k.replace(/_one$/, "_many"));
    expect(Object.keys(portuguese).sort()).toEqual([...wanted, ...many].sort());
  });
  test("has every message the launcher page names", () => {
    const html = readFileSync(new URL("../launcher/index.html", import.meta.url), "utf8");
    const named = [...html.matchAll(/data-i18n(?:-label|-placeholder)?="([^"]+)"/g)].map(
      (m) => m[1]!,
    );
    expect(named.length).toBeGreaterThan(10);
    expect(named.filter((key) => !(key in english))).toEqual([]);
  });
  test("asks for the same values", () => {
    for (const [key, text] of Object.entries(english))
      expect([key, holes(portuguese[key]!)]).toEqual([key, holes(text)]);
  });
});

describe("the main process's language", () => {
  const apple = () => '(\n    "pt-BR",\n    "en-BR"\n)\n';
  test("reads the system's list on macOS", () => {
    expect(appleLanguages(apple())).toEqual(["pt-BR", "en-BR"]);
    expect(systemLanguage({}, "darwin", apple)).toBe("pt-BR");
  });
  test("takes LANG elsewhere, and the override first", () => {
    expect(systemLanguage({ LANG: "pt_BR.UTF-8" }, "linux")).toBe("pt-BR");
    expect(systemLanguage({ ZETTA_DESKTOP_LANGUAGE: "en" }, "darwin", apple)).toBe("en");
  });
});
