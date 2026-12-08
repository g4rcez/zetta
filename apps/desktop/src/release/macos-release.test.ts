import { describe, expect, test } from "bun:test";
import { DMG_APP_NAME, DMG_LAYOUT } from "./dmg-layout";
import { dmgSettings } from "./dmg-settings";
import { developerIds, expandHome, notaryKey, parseEnvFile } from "./macos-release";

describe("parseEnvFile", () => {
  test("reads names and values, with or without export and quotes, and skips comments and blanks", () => {
    const parsed = parseEnvFile(
      [
        "# the names of what signs a release, no secrets",
        "",
        "ELECTROBUN_DEVELOPER_ID=Developer ID Application: Someone (TEAM123456)",
        'export ELECTROBUN_APPLEAPIKEY="ABC123"',
        "  ELECTROBUN_APPLEAPIISSUER = 'uuid-here'  ",
        "not a line",
        "1BAD=name",
      ].join("\n"),
    );
    expect(parsed).toEqual({
      ELECTROBUN_DEVELOPER_ID: "Developer ID Application: Someone (TEAM123456)",
      ELECTROBUN_APPLEAPIKEY: "ABC123",
      ELECTROBUN_APPLEAPIISSUER: "uuid-here",
    });
  });
});

describe("developerIds", () => {
  const output = [
    '  1) AAAA "Tutor Devmode"',
    '  2) BBBB "Apple Development: someone@example.invalid (X1)"',
    '  3) CCCC "Developer ID Application: Someone (TEAM123456)"',
    '  4) CCCC "Developer ID Application: Someone (TEAM123456)"',
    "     4 valid identities found",
  ].join("\n");
  test("lists only Developer ID Application identities, once each", () => {
    expect(developerIds(output)).toEqual(["Developer ID Application: Someone (TEAM123456)"]);
    expect(developerIds("0 valid identities found")).toEqual([]);
  });
});

describe("notaryKey", () => {
  test("needs the issuer, the key id and the key file together", () => {
    const all = {
      ELECTROBUN_APPLEAPIISSUER: "i",
      ELECTROBUN_APPLEAPIKEY: "k",
      ELECTROBUN_APPLEAPIKEYPATH: "/p.p8",
    };
    expect(notaryKey(all)).toEqual({ issuer: "i", keyId: "k", keyPath: "/p.p8" });
    expect(notaryKey({ ...all, ELECTROBUN_APPLEAPIKEY: undefined })).toBeUndefined();
    expect(notaryKey({})).toBeUndefined();
  });
});

describe("dmgSettings", () => {
  const text = dmgSettings({
    appPath: "/tmp/build dir/zetta.app",
    volumeIcon: "/tmp/AppIcon.icns",
    background: "/tmp/bg.png",
  });
  test("puts the app and a shortcut to Applications where the artwork expects them", () => {
    expect(text).toContain(
      `icon_locations = {"${DMG_APP_NAME}": (${DMG_LAYOUT.app.x}, ${DMG_LAYOUT.app.y}), "Applications": (${DMG_LAYOUT.applications.x}, ${DMG_LAYOUT.applications.y})}`,
    );
    expect(text).toContain('symlinks = {"Applications": "/Applications"}');
    expect(text).toContain(
      `window_rect = ((${DMG_LAYOUT.window.x}, ${DMG_LAYOUT.window.y}), (660, 400))`,
    );
    expect(text).toContain('background = "/tmp/bg.png"');
    expect(text).toContain('icon = "/tmp/AppIcon.icns"');
    expect(text).toContain('files = ["/tmp/build dir/zetta.app"]');
  });
  test("is valid Python, and quotes odd paths safely", () => {
    const odd = dmgSettings({
      appPath: '/tmp/a "b"/zetta.app',
      volumeIcon: "/tmp/é.icns",
      background: "/tmp/\\x.png",
    });
    for (const source of [text, odd]) {
      const run = Bun.spawnSync(
        ["python3", "-c", "import sys; compile(sys.stdin.read(), 'settings', 'exec')"],
        {
          stdin: new TextEncoder().encode(source),
        },
      );
      expect(run.exitCode).toBe(0);
    }
  });
});

describe("expandHome", () => {
  test("a leading ~ is the home folder, and nothing else changes", () => {
    expect(expandHome("~/keys/a.p8", "/example/home")).toBe("/example/home/keys/a.p8");
    expect(expandHome("~", "/example/home")).toBe("/example/home");
    expect(expandHome("/abs/~/a", "/example/home")).toBe("/abs/~/a");
    expect(expandHome("~other/a", "/example/home")).toBe("~other/a");
    expect(expandHome("plain", "/example/home")).toBe("plain");
  });
});
