import { describe, expect, test } from "bun:test";
import { withDesignSystem } from "./design-system";
import { lookArg, lookCss, lookSchema, mergeLook, readLook, stripLook, withLook } from "./look";

describe("an artifact's look", () => {
  test("travels as the first line of the file and reads back the same", () => {
    const look = { heading: "#1e3a5f", headingFont: "Georgia" } as const;
    const file = withLook("<!doctype html><h1>Hi</h1>", look);
    expect(file.startsWith("<!-- zetta:look ")).toBe(true);
    expect(readLook(file)).toEqual(look);
    expect(stripLook(file)).toBe("<!doctype html><h1>Hi</h1>");
    // Writing it again replaces the line; no look takes it away.
    expect(withLook(file, { accent: "#b45309" }).match(/zetta:look/g)).toHaveLength(1);
    expect(withLook(file, undefined)).toBe("<!doctype html><h1>Hi</h1>");
  });
  test("takes only hex colours and fonts from the list, never CSS or an address", () => {
    expect(lookSchema.parse({ heading: "#1E3A5F", bodyFont: "georgia" })).toEqual({
      heading: "#1e3a5f",
      bodyFont: "Georgia",
    });
    for (const bad of [
      { heading: "navy" },
      { heading: "url(https://example.invalid/x)" },
      { heading: "#fff;background:url(https://example.invalid)" },
      { headingFont: "Comic Neue" },
      { headingFont: "x;}</style><script>" },
      { css: "body{}" },
      { fontUrl: "https://example.invalid/f.woff" },
    ])
      expect(lookArg.safeParse(bad).success).toBe(false);
    expect(lookArg.parse("default")).toBe("default");
  });
  test("a look line the file made up is checked again when read", () => {
    expect(readLook('<!-- zetta:look {"heading":"red;}</style>"} -->\n<h1>x</h1>')).toBeUndefined();
    expect(
      readLook('<!-- zetta:look {"heading":"#112233","extra":1} -->\n<h1>x</h1>'),
    ).toBeUndefined();
    expect(readLook("<h1>x</h1>")).toBeUndefined();
  });
  test("new fields are added to the look the file had", () => {
    expect(mergeLook({ heading: "#111111", accent: "#222222" }, { heading: "#333333" })).toEqual({
      heading: "#333333",
      accent: "#222222",
    });
    expect(mergeLook(undefined, undefined)).toBeUndefined();
  });
  test("the preview gets the look after the design system, with nothing to load", () => {
    const css = lookCss({ heading: "#1e3a5f", accent: "#b45309", headingFont: "Georgia" });
    expect(css).toContain("color:#1e3a5f");
    expect(css).toContain('font-family:"Georgia",ui-serif,serif');
    expect(css).toContain("--primary:#b45309");
    expect(css).not.toMatch(/url\(|@import|https?:/);
    const page = withDesignSystem("<html><head></head><body></body></html>", css);
    expect(page.indexOf('id="zetta-look"')).toBeGreaterThan(page.indexOf('id="zetta-design"'));
    expect(lookCss(undefined)).toBe("");
    expect(withDesignSystem("<p>x</p>")).not.toContain("zetta-look");
  });
});
