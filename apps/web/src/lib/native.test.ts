import { describe, expect, test } from "bun:test";
import { callNative, nativeKind, rgbToHex, scanCode, takeNativeShare } from "./native";

const PHONE = "Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/15E148 ZettaMobile/1";

const androidPage = (answer: (message: { id: string; method: string }) => string | null) => {
  const listeners = new Set<(event: { data: string }) => void>();
  return {
    navigator: { userAgent: PHONE },
    listeners,
    zettaBridge: {
      postMessage(text: string) {
        const reply = answer(JSON.parse(text));
        if (reply !== null) queueMicrotask(() => [...listeners].forEach((l) => l({ data: reply })));
      },
      addEventListener: (_: "message", l: (event: { data: string }) => void) =>
        void listeners.add(l),
      removeEventListener: (_: "message", l: (event: { data: string }) => void) =>
        void listeners.delete(l),
    },
  };
};

describe("the native door", () => {
  test("a browser has none, even one that carries the handler's name", () => {
    expect(nativeKind({ navigator: { userAgent: "Mozilla/5.0 Safari" } })).toBe("none");
    expect(
      nativeKind({
        navigator: { userAgent: "Mozilla/5.0 Safari" },
        webkit: { messageHandlers: { zetta: { postMessage: async () => ({}) } } },
      }),
    ).toBe("none");
    expect(nativeKind({ navigator: { userAgent: PHONE } })).toBe("none");
    expect(callNative("haptic", {}, { navigator: { userAgent: "x" } })).rejects.toThrow(
      "NO_NATIVE",
    );
  });

  test("iOS answers the posted message", async () => {
    const seen: unknown[] = [];
    const page = {
      navigator: { userAgent: PHONE },
      webkit: {
        messageHandlers: {
          zetta: { postMessage: async (m: unknown) => (seen.push(m), { kind: "mobile" }) },
        },
      },
    };
    expect(nativeKind(page)).toBe("mobile");
    expect(await callNative("info", { a: 1 }, page)).toEqual({ kind: "mobile" });
    expect(seen).toEqual([{ method: "info", args: { a: 1 } }]);
  });

  test("Android answers by id, and other answers are left alone", async () => {
    const page = androidPage(({ id, method }) =>
      method === "info"
        ? JSON.stringify({ id, result: { platform: "android" } })
        : JSON.stringify({ id, error: "UNKNOWN_METHOD" }),
    );
    expect(nativeKind(page)).toBe("mobile");
    const [info, bad] = await Promise.allSettled([
      callNative("info", {}, page),
      callNative("nope", {}, page),
    ]);
    expect(info).toEqual({ status: "fulfilled", value: { platform: "android" } });
    expect(bad.status === "rejected" && bad.reason.message).toBe("UNKNOWN_METHOD");
    expect(page.listeners.size).toBe(0);
  });

  test("Android ignores an answer that is not JSON or carries another id", async () => {
    const page = androidPage(() => "not json");
    const pending = callNative("info", {}, page);
    queueMicrotask(() => {
      const listener = [...page.listeners][0]!;
      listener({ data: JSON.stringify({ id: "someone-else", result: 1 }) });
    });
    const state = await Promise.race([
      pending.then(() => "answered"),
      Bun.sleep(30).then(() => "waiting"),
    ]);
    expect(state).toBe("waiting");
    pending.catch(() => undefined);
  });
});

describe("the page colour", () => {
  test.each([
    ["rgb(9, 9, 11)", "#09090b"],
    ["rgb(243 243 245)", "#f3f3f5"],
    ["rgba(255, 255, 255, 1)", "#ffffff"],
    ["rgb(0 0 0 / 50%)", "#000000"],
  ])("%s is %s", (color, hex) => expect(rgbToHex(color)).toBe(hex));
  test.each(["rgba(0, 0, 0, 0)", "transparent", "oklch(0.2 0 0)", "", "#fff"])(
    "%s is not a colour to send",
    (color) => expect(rgbToHex(color)).toBeNull(),
  );
});

describe("what another app shared", () => {
  const iosPage = (answer: (method: string, args: Record<string, unknown>) => unknown) => {
    const asked: string[] = [];
    return {
      asked,
      navigator: { userAgent: PHONE },
      webkit: {
        messageHandlers: {
          zetta: {
            postMessage: async (message: unknown) => {
              const { method, args } = message as { method: string; args: Record<string, unknown> };
              asked.push(method);
              return answer(method, args);
            },
          },
        },
      },
    };
  };

  test("a browser has nothing to take", async () => {
    expect(await takeNativeShare({ navigator: { userAgent: "Mozilla/5.0 Safari" } })).toBeNull();
  });

  test("nothing waiting is null, and nothing else is asked", async () => {
    const page = iosPage(() => ({ item: null }));
    expect(await takeNativeShare(page)).toBeNull();
    expect(page.asked).toEqual(["shareTake"]);
  });

  test("text and files come over, a file that cannot be read is left out, and the native side is told it is done", async () => {
    const page = iosPage((method, args) => {
      if (method === "shareTake")
        return {
          item: {
            id: "s1",
            text: "see this",
            files: [
              { name: "note.bin", type: "application/octet-stream", size: 5 },
              { name: "gone.pdf", type: "application/pdf", size: 9 },
            ],
          },
        };
      if (method === "shareFile") {
        if (args.index === 1) throw new Error("GONE");
        return { data: btoa("hello") };
      }
      return {};
    });
    const share = await takeNativeShare(page);
    expect(share?.text).toBe("see this");
    expect(share?.files.map((file) => [file.name, file.type])).toEqual([
      ["note.bin", "application/octet-stream"],
    ]);
    expect(await share!.files[0]!.text()).toBe("hello");
    expect(page.asked).toEqual(["shareTake", "shareFile", "shareFile", "shareDone"]);
  });
});

test("the camera gives the text of one code, or null when it is closed, and says when the app is too old", async () => {
  const seen: unknown[] = [];
  const phone = (answer: () => Promise<unknown>) => ({
    navigator: { userAgent: PHONE },
    webkit: {
      messageHandlers: {
        zetta: { postMessage: (m: unknown) => (seen.push(m), answer()) },
      },
    },
  });
  expect(
    await scanCode(
      "product",
      phone(async () => ({ text: "7891000100103" })),
    ),
  ).toBe("7891000100103");
  expect(seen).toEqual([{ method: "scan", args: { kind: "product" } }]);
  expect(
    await scanCode(
      "qr",
      phone(async () => ({ text: null })),
    ),
  ).toBeNull();
  await expect(
    scanCode(
      "qr",
      phone(() => Promise.reject(new Error("UNKNOWN_METHOD"))),
    ),
  ).rejects.toThrow("UNKNOWN_METHOD");
});
