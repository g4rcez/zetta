import { describe, expect, test } from "bun:test";
import { DEFAULT_MAIL_SETTINGS } from "@zetta/core/mail-provision";
import { DEFAULT_PHONE_SETTINGS, DEFAULT_PHONE_TWILIO_SETTINGS } from "@zetta/core/phone";
import { DEFAULT_SPEECH_SETTINGS } from "@zetta/core/speech";
import { createApp } from "../../app";
import { createIdentityAccess } from "../identity/access";
import type { UpdateChecker } from "../updates/checker";
import { createLauncher } from "../updates/launcher";
import type { InstallationSettings } from "./service";
import type { InstallationServices } from "./routes";

const origin = "https://app.example.invalid";

function app(
  updates?: UpdateChecker,
  extra: Partial<InstallationServices> = {},
  sent: Partial<InstallationSettings>[] = [],
) {
  let saved: InstallationSettings = {
    networkMode: "local",
    publicUrl: null,
    onboarding: "pending",
    laya: "off",
    layaLanguages: ["en"],
    transcribeProvider: "local",
    transcribeModel: "",
    transcribeLanguage: "",
    transcribeBaseUrl: "",
    transcribeConnectionId: null,
    ...DEFAULT_SPEECH_SETTINGS,
    speechConnectionId: null,
    ...DEFAULT_MAIL_SETTINGS,
    mailConnectionId: null,
    mailCursor: null,
    ...DEFAULT_PHONE_SETTINGS,
    ...DEFAULT_PHONE_TWILIO_SETTINGS,
    phoneConnectionId: null,
    phoneTwilioConnectionId: null,
    wahaUrl: "",
    wahaConnectionId: null,
    pushPublicKey: null,
    pushConnectionId: null,
    updateCheck: "on",
  };
  const auth = {
    api: {
      getSession: async ({ headers }: { headers: Headers }) => {
        const id = headers.get("cookie");
        return id
          ? {
              user: { id, name: "Fixture", email: "fixture@example.invalid" },
              session: { id: "s" },
            }
          : null;
      },
    },
    handler: () => new Response("auth"),
  };
  // `admin` set the server up (and so is root); `owner` runs a workspace of their own on it; anyone else is a member.
  const access = createIdentityAccess(auth, async (id) =>
    id === "owner" ? { isAdmin: true, isRoot: false } : { isAdmin: id === "admin" },
  );
  const installation = {
    load: async () => saved,
    update: async (patch: Partial<InstallationSettings>) => {
      sent.push(patch);
      const next = { ...saved, ...patch };
      if (next.networkMode === "network" && !next.publicUrl)
        throw new (await import("./service")).InvalidInstallationError("url");
      return (saved = next);
    },
  };
  return createApp({
    auth,
    installation: {
      access,
      installation,
      runningMode: "local",
      ...(updates ? { updates } : {}),
      ...extra,
    },
    webOrigin: origin,
    desktopOrigins: [],
  });
}
const patch = (a: ReturnType<typeof app>, user: string, body: unknown) =>
  a.handle(
    new Request("http://localhost/api/installation", {
      method: "PATCH",
      headers: { origin, cookie: user, "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );

describe("installation settings", () => {
  test("members read settings and see that a mode change needs a restart", async () => {
    const a = app();
    await patch(a, "admin", { networkMode: "network", publicUrl: "https://zetta.example.invalid" });
    const response = await a.handle(
      new Request("http://localhost/api/installation", { headers: { cookie: "member" } }),
    );
    expect(await response.json()).toEqual({
      networkMode: "network",
      publicUrl: "https://zetta.example.invalid",
      onboarding: "pending",
      laya: "off",
      layaLanguages: ["en"],
      layaModel: "english",
      transcribeProvider: "local",
      transcribeModel: "",
      transcribeLanguage: "",
      transcribeBaseUrl: "",
      transcribeKey: "none",
      // Speech out starts on the device's own voice; push has no key yet. The ids of the sealed keys are never in the answer.
      ...DEFAULT_SPEECH_SETTINGS,
      // Bot addresses start off, with no key; the cursor of the poller is never in the answer.
      ...DEFAULT_MAIL_SETTINGS,
      // Phone numbers start off, with no key; the id of the key's connection is never in the answer.
      ...DEFAULT_PHONE_SETTINGS,
      ...DEFAULT_PHONE_TWILIO_SETTINGS,
      phoneKey: "none",
      phoneTwilioKey: "none",
      wahaUrl: "",
      wahaKey: "none",
      mailKey: "none",
      speechKey: "none",
      pushPublicKey: null,
      updateCheck: "on",
      restartRequired: true,
    });
  });
  test("only an administrator can turn Laya on, with a valid value", async () => {
    const a = app();
    const read = async () =>
      (
        (await (
          await a.handle(
            new Request("http://localhost/api/installation", { headers: { cookie: "member" } }),
          )
        ).json()) as { laya: string }
      ).laya;
    expect(await read()).toBe("off");
    expect((await patch(a, "member", { laya: "on" })).status).toBe(403);
    expect((await patch(a, "admin", { laya: "maybe" })).status).toBe(400);
    expect((await patch(a, "admin", { laya: "on" })).status).toBe(200);
    expect(await read()).toBe("on");
  });
  test("Laya languages: other languages select the multilingual model, bad tags are refused", async () => {
    const a = app();
    const read = async () =>
      (await (
        await a.handle(
          new Request("http://localhost/api/installation", { headers: { cookie: "member" } }),
        )
      ).json()) as { layaLanguages: string[]; layaModel: string };
    expect((await patch(a, "member", { layaLanguages: ["en", "pt-BR"] })).status).toBe(403);
    expect((await patch(a, "admin", { layaLanguages: ["pt_BR"] })).status).toBe(400);
    expect((await patch(a, "admin", { layaLanguages: ["en", "pt-BR"] })).status).toBe(200);
    expect(await read()).toMatchObject({
      layaLanguages: ["en", "pt-BR"],
      layaModel: "multilingual",
    });
    expect((await patch(a, "admin", { layaLanguages: ["en"] })).status).toBe(200);
    expect(await read()).toMatchObject({ layaLanguages: ["en"], layaModel: "english" });
  });
  test("only the admin changes settings", async () => {
    expect((await patch(app(), "member", { onboarding: "done" })).status).toBe(403);
  });
  test("network mode needs an https URL", async () => {
    expect((await patch(app(), "admin", { networkMode: "network" })).status).toBe(400);
    expect(
      (
        await patch(app(), "admin", {
          networkMode: "network",
          publicUrl: "http://zetta.example.invalid",
        })
      ).status,
    ).toBe(400);
  });
  test("only an administrator turns the update check off, with a valid value", async () => {
    const a = app();
    expect((await patch(a, "member", { updateCheck: "off" })).status).toBe(403);
    expect((await patch(a, "admin", { updateCheck: "never" })).status).toBe(400);
    const res = await patch(a, "admin", { updateCheck: "off" });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { updateCheck: string }).updateCheck).toBe("off");
  });
});

describe("GET /api/installation/version", () => {
  const status = {
    build: { commit: "abc1234", date: "2026-11-10T12:00:00.000Z" },
    state: "behind",
    latest: { date: "2026-11-12" },
    changes: [],
    checkedAt: "2026-11-16T00:00:00.000Z",
    check: "on",
  };
  const checker = { tick: async () => {}, status: async () => status } as unknown as UpdateChecker;
  const read = (a: ReturnType<typeof app>, cookie?: string) =>
    a.handle(
      new Request("http://localhost/api/installation/version", {
        headers: cookie ? { cookie } : {},
      }),
    );
  test("it is for signed-in members only", async () => {
    expect((await read(app(checker))).status).toBe(401);
  });
  test("a member reads the build and the state", async () => {
    const res = await read(app(checker), "member");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(status);
  });
  test("a server without the checker says it does not know and that nothing is checked", async () => {
    const res = await read(app(), "member");
    expect(await res.json()).toMatchObject({ build: null, state: "unknown", check: "off" });
  });
  test("the public meta route still carries no version", async () => {
    const res = await app(checker).handle(new Request("http://localhost/api/meta"));
    const text = JSON.stringify(await res.json());
    expect(text).not.toContain("abc1234");
    expect(text.toLowerCase()).not.toContain("version");
  });
});

describe("updating from the app, through the zetta program on the host", () => {
  const status = {
    build: { commit: "abc1234", date: "2026-11-10T12:00:00.000Z" },
    state: "behind",
    latest: { date: "2026-11-12" },
    changes: [{ day: "2026-11-12", type: "feat", scope: "chat", subject: "x", sha: "abc1234" }],
    checkedAt: "2026-11-16T00:00:00.000Z",
    check: "on",
  };
  const HEAD = "a".repeat(40);
  const REMOTE = "b".repeat(40);
  function setup(check: "on" | "off" = "on") {
    let ticks = 0;
    const checker = {
      tick: async () => void ticks++,
      status: async () => ({ ...status, check }),
    } as unknown as UpdateChecker;
    const launcher = createLauncher({ kind: "compose" });
    const a = app(checker, { launcher });
    const send = (
      path: string,
      method: string,
      cookie?: string,
      extra: Record<string, string> = {},
    ) =>
      a.handle(
        new Request(`http://localhost/api/installation/version${path}`, {
          method,
          headers: { ...(cookie ? { cookie } : {}), origin, ...extra },
        }),
      );
    const report = (head = HEAD, remoteHead: string | null = REMOTE, phase = "idle" as const) =>
      launcher.heartbeat({ phase, head, remoteHead, lastResult: null });
    return { send, launcher, report, ticks: () => ticks };
  }

  test("root sees the program's state, a member does not", async () => {
    const { send, report } = setup();
    report();
    const root = (await (await send("", "GET", "admin")).json()) as Record<string, unknown>;
    expect(root.launcher).toMatchObject({ state: "ready", kind: "compose", head: HEAD });
    const member = (await (await send("", "GET", "member")).json()) as Record<string, unknown>;
    expect("launcher" in member).toBe(false);
  });

  test("root sees what an update would do; a member sees none of it", async () => {
    const { send, launcher } = setup();
    const preview = {
      action: "refuse" as const,
      code: "NEVER_BACK" as const,
      running: {
        commit: "a".repeat(12),
        date: "2026-12-12T10:00:00-03:00",
        source: "clone" as const,
      },
      remote: { commit: "b".repeat(40), date: "2026-12-10T09:00:00Z" },
    };
    launcher.heartbeat({
      phase: "idle",
      head: HEAD,
      remoteHead: REMOTE,
      lastResult: null,
      preview,
    });
    const root = (await (await send("", "GET", "admin")).json()) as {
      launcher: { preview: unknown };
    };
    expect(root.launcher.preview).toEqual(preview);
    const member = (await (await send("", "GET", "member")).json()) as Record<string, unknown>;
    expect(JSON.stringify(member)).not.toContain("NEVER_BACK");
    expect("launcher" in member).toBe(false);
    // Without a program there is nothing to say.
    const alone = setup();
    expect(
      ((await (await alone.send("", "GET", "admin")).json()) as { launcher: { preview: unknown } })
        .launcher.preview,
    ).toBeNull();
  });

  test("root sees the steps of an update that runs; a member sees none of it", async () => {
    const { send, launcher } = setup();
    const progress = {
      startedAt: "2026-12-12T10:00:00.000Z",
      current: "zeta-build-step",
      steps: [{ name: "pull", state: "done" as const, ms: 40 }],
    };
    launcher.heartbeat({
      phase: "updating",
      head: HEAD,
      remoteHead: REMOTE,
      lastResult: null,
      progress,
    });
    const root = (await (await send("", "GET", "admin")).json()) as {
      launcher: { progress: unknown };
    };
    expect(root.launcher.progress).toEqual(progress);
    const member = (await (await send("", "GET", "member")).json()) as Record<string, unknown>;
    expect(JSON.stringify(member)).not.toContain("zeta-build-step");
    const alone = setup();
    expect(
      ((await (await alone.send("", "GET", "admin")).json()) as { launcher: { progress: unknown } })
        .launcher.progress,
    ).toBeNull();
  });

  test("root sees how the last update ended, with its reason, steps and log tail; a member sees none of it", async () => {
    const { send, launcher } = setup();
    const lastResult = {
      outcome: "failed" as const,
      from: "aaaaaaaaaaaa",
      to: "aaaaaaaaaaaa",
      at: "2026-12-12T10:05:00.000Z",
      logFile: "/srv/zetta/updater/updater.log",
      reason: { code: "BUILD" as const, text: "The build failed: Failed: bun run build" },
      startedAt: "2026-12-12T10:00:00.000Z",
      finishedAt: "2026-12-12T10:05:00.000Z",
      steps: [{ name: "build", state: "failed" as const, ms: 300_000 }],
      logTail: ["error: Failed: bun run build"],
    };
    launcher.heartbeat({ phase: "idle", head: HEAD, remoteHead: REMOTE, lastResult });
    const root = (await (await send("", "GET", "admin")).json()) as {
      launcher: { lastResult: unknown };
    };
    expect(root.launcher.lastResult).toEqual(lastResult);
    const member = (await (await send("", "GET", "member")).json()) as Record<string, unknown>;
    expect(JSON.stringify(member)).not.toContain("bun run build");
  });

  test("a server nobody reports for says absent", async () => {
    const { send } = setup();
    const root = (await (await send("", "GET", "admin")).json()) as { launcher: { state: string } };
    expect(root.launcher.state).toBe("absent");
  });

  test("the program's commit comparison wins over the changelog's day", async () => {
    const { send, report } = setup();
    report(HEAD, HEAD);
    expect(await (await send("", "GET", "admin")).json()).toMatchObject({
      state: "current",
      changes: [],
    });
    report(HEAD, REMOTE);
    expect(await (await send("", "GET", "admin")).json()).toMatchObject({ state: "behind" });
  });

  test("with the check off the commits are not compared", async () => {
    const { send, report } = setup("off");
    report(HEAD, HEAD);
    expect(await (await send("", "GET", "admin")).json()).toMatchObject({ state: "behind" });
  });

  test("Check now and Update now are for root only, from a trusted origin", async () => {
    const { send, report, launcher } = setup();
    report();
    for (const path of ["/check", "/update"]) {
      expect((await send(path, "POST")).status).toBe(401);
      expect((await send(path, "POST", "member")).status).toBe(403);
      expect((await send(path, "POST", "owner")).status).toBe(403);
      expect(
        (await send(path, "POST", "admin", { origin: "https://evil.example.invalid" })).status,
      ).toBe(403);
    }
    expect(launcher.status().state).toBe("ready");
  });

  test("Check now reads the changelog and asks the program to compare the commits", async () => {
    const { send, report, launcher, ticks } = setup();
    report();
    const res = await send("/check", "POST", "admin");
    expect(res.status).toBe(200);
    expect(ticks()).toBe(1);
    expect(
      launcher.heartbeat({ phase: "idle", head: HEAD, remoteHead: REMOTE, lastResult: null }),
    ).toEqual({ request: "check" });
  });

  test("Check now still answers when the program is not there", async () => {
    const { send, ticks } = setup();
    const res = await send("/check", "POST", "admin");
    expect(res.status).toBe(200);
    expect(ticks()).toBe(1);
  });

  test("Check now with the check off asks the program for nothing", async () => {
    const { send, report, launcher } = setup("off");
    report();
    await send("/check", "POST", "admin");
    expect(
      launcher.heartbeat({ phase: "idle", head: HEAD, remoteHead: REMOTE, lastResult: null }),
    ).toEqual({ request: "none" });
  });

  test("Update now is refused with 409 when the program is not there", async () => {
    const { send } = setup();
    const res = await send("/update", "POST", "admin");
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: "LAUNCHER_ABSENT" } });
  });

  test("Update now hands the update over once and refuses a second", async () => {
    const { send, report, launcher } = setup();
    report();
    const res = await send("/update", "POST", "admin");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ launcher: { state: "updating" } });
    const again = await send("/update", "POST", "admin");
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ error: { code: "LAUNCHER_BUSY" } });
    expect(
      launcher.heartbeat({ phase: "idle", head: HEAD, remoteHead: REMOTE, lastResult: null }),
    ).toEqual({ request: "update" });
  });

  test("a server without the program wired says so", async () => {
    const a = app();
    const res = await a.handle(
      new Request("http://localhost/api/installation/version/update", {
        method: "POST",
        headers: { cookie: "admin", origin },
      }),
    );
    expect(res.status).toBe(409);
  });
});

describe("the address of a provider on the private network", () => {
  test("is refused while the setting is off, accepted when it is turned on, refused again when off, with no restart", async () => {
    let allowed = false;
    const a = app(undefined, { allowPrivate: async () => allowed });
    const save = async () =>
      (
        await patch(a, "admin", {
          speechProvider: "compatible",
          speechBaseUrl: "http://127.0.0.1:9000/v1",
        })
      ).status;
    expect(await save()).toBe(400);
    allowed = true;
    expect(await save()).toBe(200);
    allowed = false;
    expect(await save()).toBe(400);
  });
  test("a policy that cannot answer refuses", async () => {
    const a = app(undefined, {
      allowPrivate: async () => {
        throw new Error("settings unreadable");
      },
    });
    expect(
      (
        await patch(a, "admin", {
          speechProvider: "compatible",
          speechBaseUrl: "http://127.0.0.1:9000/v1",
        })
      ).status,
    ).toBe(400);
  });
});

describe("the shared WhatsApp server", () => {
  const waha = (check: () => Promise<{ ok: boolean; message: string }>) => ({
    key: { state: async () => "set" as const },
    check,
  });
  const post = (a: ReturnType<typeof app>, user: string) =>
    a.handle(
      new Request("http://localhost/api/installation/waha/test", {
        method: "POST",
        headers: { origin, cookie: user, "content-type": "application/json" },
        body: "{}",
      }),
    );
  test("the installation shows only that a key is saved, never the key or its connection id", async () => {
    const a = app(undefined, { waha: waha(async () => ({ ok: true, message: "ok" })) });
    const r = await a.handle(
      new Request("http://localhost/api/installation", { headers: { cookie: "member" } }),
    );
    const text = await r.text();
    expect(JSON.parse(text)).toMatchObject({ wahaKey: "set" });
    expect(text).not.toContain("wahaConnectionId");
  });
  test("Test is for administrators and answers with the check's sentence", async () => {
    let calls = 0;
    const a = app(undefined, {
      waha: waha(async () => (calls++, { ok: false, message: "The server could not be reached." })),
    });
    expect((await post(a, "member")).status).toBe(403);
    expect(calls).toBe(0);
    const r = await post(a, "admin");
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: false, message: "The server could not be reached." });
  });
});

describe("a workspace's own settings", () => {
  const outside = { operatorWorkspace: async () => false };

  test("its admin changes them, and nothing that is the server's", async () => {
    const a = app(undefined, outside);
    expect((await patch(a, "owner", { speechProvider: "off" })).status).toBe(200);
    expect((await patch(a, "owner", { phoneMaxNumbers: 3 })).status).toBe(200);
    for (const server of [
      { laya: "off" },
      { updateCheck: "off" },
      { publicUrl: "https://zetta.example.invalid" },
      { networkMode: "local" },
      { onboarding: "done" },
      { phonePublicUrl: "https://zetta.example.invalid" },
      { layaLanguages: ["en"] },
    ])
      expect([server, (await patch(a, "owner", server)).status]).toEqual([server, 403]);
    expect((await patch(a, "member", { speechProvider: "off" })).status).toBe(403);
  });

  test("choosing the local engine with the model field emptied is allowed and leaves the server's model alone", async () => {
    const sent: Partial<InstallationSettings>[] = [];
    const a = app(undefined, outside, sent);
    expect((await patch(a, "owner", { transcribeProvider: "off" })).status).toBe(200);
    const back = await patch(a, "owner", { transcribeProvider: "local", transcribeModel: "" });
    expect(back.status).toBe(200);
    expect(sent.at(-1)).toEqual({ transcribeProvider: "local" });
  });

  test("which local model runs is the server's choice", async () => {
    const a = app(undefined, outside);
    expect((await patch(a, "owner", { transcribeModel: "" })).status).toBe(200);
    expect((await patch(a, "owner", { transcribeModel: "Xenova/whisper-base" })).status).toBe(403);
    expect((await patch(a, "admin", { transcribeModel: "Xenova/whisper-base" })).status).toBe(200);
  });

  test("outside the operator's workspace a typed address is public https, the WhatsApp one included", async () => {
    const a = app(undefined, outside);
    for (const wahaUrl of [
      "http://127.0.0.1:3010",
      "https://127.0.0.1:3010",
      "http://localhost:3010",
    ])
      expect([wahaUrl, (await patch(a, "owner", { wahaUrl })).status]).toEqual([wahaUrl, 400]);
    expect((await patch(a, "owner", { wahaUrl: "" })).status).toBe(200);
  });

  test("a bot address domain the workspace's mail account does not hold is refused", async () => {
    const mail = {
      reader: {
        provider: async () => ({
          domainStatus: async (d: string) => ({ found: d === "mine.example.invalid" }),
        }),
      },
      key: { state: async () => "set" },
    } as never;
    const a = app(undefined, { ...outside, mail });
    const theirs = await patch(a, "owner", { mailDomain: "theirs.example.invalid" });
    expect(theirs.status).toBe(400);
    expect(await theirs.text()).toContain("does not know theirs.example.invalid");
    expect((await patch(a, "owner", { mailDomain: "mine.example.invalid" })).status).toBe(200);
  });

  test("the operator's workspace keeps the WhatsApp server next to Zetta", async () => {
    const a = app(undefined, { operatorWorkspace: async () => true });
    expect((await patch(a, "admin", { wahaUrl: "http://127.0.0.1:3010" })).status).toBe(200);
  });
});
