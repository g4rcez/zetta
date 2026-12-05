import { describe, expect, test } from "bun:test";
import { resolveLanguage } from "./language";

describe("resolveLanguage", () => {
  test("the person's choice wins over the device", () => {
    expect(resolveLanguage("en", ["pt-BR"])).toBe("en");
    expect(resolveLanguage("pt-BR", ["en-US"])).toBe("pt-BR");
  });

  test("with no choice, the first device language we have wins", () => {
    expect(resolveLanguage(null, ["pt-BR", "en-US"])).toBe("pt-BR");
    expect(resolveLanguage(null, ["en-GB", "pt-BR"])).toBe("en");
    expect(resolveLanguage(null, ["fr-FR", "pt", "en"])).toBe("pt-BR");
    expect(resolveLanguage(undefined, ["pt_PT"])).toBe("pt-BR");
    expect(resolveLanguage(null, ["PT-br"])).toBe("pt-BR");
  });

  test("a device with none of ours reads English", () => {
    expect(resolveLanguage(null, ["fr-FR", "de"])).toBe("en");
    expect(resolveLanguage(null, [])).toBe("en");
    expect(resolveLanguage("es" as never, ["pt-BR"])).toBe("pt-BR");
  });
});
