import { describe, expect, test } from "bun:test";
import { ORG_RANK_LABELS, ORG_RANKS } from "@zetta/core/org";
import { ORG_PRESETS, ORG_ROLE_TEMPLATES, presetRows } from "@zetta/core/org-templates";

import { rankLabel, shownPreset, shownPresetTitles, shownRole, templateSeed } from "./org-text";

describe("the English text of the locale files is the package's text", () => {
  test("levels", () => {
    for (const rank of ORG_RANKS) expect(rankLabel(rank)).toBe(ORG_RANK_LABELS[rank]);
  });

  test("role templates", () => {
    for (const template of ORG_ROLE_TEMPLATES) expect(shownRole(template)).toEqual(template);
  });

  test("structures and the seats they make", () => {
    for (const preset of ORG_PRESETS) {
      expect(shownPreset(preset)).toEqual(preset);
      expect(shownPresetTitles(preset).map((r) => r.title)).toEqual(
        presetRows(preset).map((r) => r.title),
      );
    }
  });

  test("a seat made in English sends no words: the server writes the template's", () => {
    expect(templateSeed("cto")).toEqual({});
  });
});
