import { uuidv7 } from "@zetta/core/uuid";
import { describe, expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestSettings } from "../settings/testing";
import { ComputerError } from "./service";
import { osOptions } from "./os";
import {
  androidBlocked,
  androidDockerArgs,
  createVmService,
  type VmDocker,
  type VmExec,
  type VmRow,
  type VmStore,
} from "./vm";

const docker: VmDocker = {
  bin: "docker",
  image: "zetta-desktop:latest",
  images: { android: "zetta-android:latest" },
  memory: "2g",
  cpus: "2",
  pids: 1024,
  shm: "1g",
};
const code = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e) => (e as ComputerError).code,
  );

describe("the phone's container", () => {
  const args = androidDockerArgs(docker, { id: "abc", memoryMb: 4096, cpus: 2, kvmGid: 994 });
  test("it gets the host's KVM and nothing else new, and keeps the desktop's hardening", () => {
    expect(args).toContain("--cap-drop=ALL");
    expect(args).toContain("--security-opt=no-new-privileges");
    expect(args.slice(args.indexOf("--device"), args.indexOf("--device") + 2)).toEqual([
      "--device",
      "/dev/kvm",
    ]);
    expect(args.filter((a) => a === "--device")).toHaveLength(1);
    expect(args.slice(args.indexOf("--group-add"), args.indexOf("--group-add") + 2)).toEqual([
      "--group-add",
      "994",
    ]);
    expect(args).not.toContain("--privileged");
  });
  test("it opens no port and does not use a sandboxed runtime, which cannot pass KVM through", () => {
    expect(args).not.toContain("-p");
    const sandboxed = androidDockerArgs(
      { ...docker, runtime: "runsc" },
      { id: "abc", memoryMb: 4096, cpus: 2 },
    );
    expect(sandboxed).not.toContain("--runtime");
    expect(sandboxed).not.toContain("--group-add");
  });
  test("its memory and processors come from the settings, and the state is on a volume of its own", () => {
    expect(args[args.indexOf("--memory") + 1]).toBe("4096m");
    expect(args[args.indexOf("--cpus") + 1]).toBe("2");
    expect(args).toContain("zetta-vm-abc:/home/agent/.android");
    // The emulator is given a gigabyte less than the container, so the container is not killed for its overhead.
    expect(args).toContain("EMULATOR_RAM_MB=3072");
    expect(args.at(-1)).toBe("zetta-desktop:latest");
  });
});

describe("what a server needs for a phone", () => {
  test("Linux with KVM and the image, each with its own reason", () => {
    expect(androidBlocked({ platform: "darwin", kvm: true, image: true })).toContain(
      "Linux server with KVM",
    );
    expect(androidBlocked({ platform: "win32", kvm: true, image: true })).toContain(
      "Docker Desktop",
    );
    expect(androidBlocked({ platform: "linux", kvm: false, image: true })).toContain("/dev/kvm");
    expect(androidBlocked({ platform: "linux", kvm: true, image: false })).toContain("image");
    expect(androidBlocked({ platform: "linux", kvm: true, image: true })).toBeUndefined();
  });
  test("the list says why a phone cannot be made, and why it is off", () => {
    const blocked = osOptions(["debian", "android"], { android: "no kvm" }).find(
      (o) => o.id === "android",
    )!;
    expect([blocked.available, blocked.note]).toEqual([false, "no kvm"]);
    const off = osOptions(["debian"]).find((o) => o.id === "android")!;
    expect(off.available).toBe(false);
    expect(off.note).toContain("Not turned on");
    expect(osOptions(["debian", "android"]).find((o) => o.id === "android")!.available).toBe(true);
  });
});

function memoryStore(): VmStore & { rows: VmRow[] } {
  const rows: VmRow[] = [];
  const row = (userId: string, v: Partial<VmRow>): VmRow => ({
    id: uuidv7(),
    workspaceId: "00000000-0000-7000-8000-00000000000a",
    ownerUserId: userId,
    name: "Default",
    kind: "default",
    target: "vm",
    driver: "cua",
    os: "debian",
    createdByBotId: null,
    purpose: null,
    status: "stopped",
    createdAt: new Date(),
    lastStartedAt: null,
    deletedAt: null,
    endpoint: null,
    connectionId: null,
    ...v,
  });
  const live = (u: string) => rows.filter((r) => r.ownerUserId === u && r.status !== "deleted");
  return {
    rows,
    list: async (u) => live(u),
    get: async (u, id) => live(u).find((r) => r.id === id),
    ensureDefault: async (u) => {
      const hit = live(u).find((r) => r.kind === "default");
      if (hit) return hit;
      const r = row(u, {});
      rows.push(r);
      return r;
    },
    create: async (u, v) => {
      const r = row(u, {
        kind: "extra",
        name: v.name,
        ...(v.target ? { target: v.target } : {}),
        ...(v.driver ? { driver: v.driver } : {}),
        ...(v.os ? { os: v.os } : {}),
      });
      rows.push(r);
      return r;
    },
    setDriver: async () => {},
    count: async (u) => live(u).length,
    setStatus: async (id, status) => {
      rows.find((x) => x.id === id)!.status = status;
    },
    resetRunning: async () => {},
  };
}

/** A container CLI that runs phones: `adb` answers what a start and a few actions need. */
function fakeDocker(over: { image?: boolean } = {}) {
  const containers = new Map<string, "running" | "exited">();
  const log: string[][] = [];
  const exec: VmExec = async (args) => {
    log.push(args);
    const [cmd] = args;
    const name = args[args.length - 1]!;
    if (cmd === "image")
      return over.image === false ? { code: 1, stdout: "" } : { code: 0, stdout: "sha256:phone\n" };
    if (cmd === "inspect")
      return containers.has(name)
        ? { code: 0, stdout: `sha256:phone ${containers.get(name) === "running"}\n` }
        : { code: 1, stdout: "" };
    if (cmd === "run") {
      containers.set(args[args.indexOf("--name") + 1]!, "running");
      return { code: 0, stdout: "id\n" };
    }
    if (cmd === "start" && containers.has(name)) {
      containers.set(name, "running");
      return { code: 0, stdout: "" };
    }
    if (cmd === "stop") {
      if (containers.has(name)) containers.set(name, "exited");
      return { code: 0, stdout: "" };
    }
    if (cmd === "port") return { code: 0, stdout: "127.0.0.1:41234\n" };
    if (cmd === "exec" && args[2] === "adb") {
      const adb = args.slice(3).join(" ");
      if (adb === "shell getprop sys.boot_completed") return { code: 0, stdout: "1\n" };
      if (adb === "get-state") return { code: 0, stdout: "device\n" };
      return { code: 0, stdout: "" };
    }
    return { code: 0, stdout: "" };
  };
  return {
    exec,
    containers,
    log,
    adb: () =>
      log.filter((a) => a[0] === "exec" && a[2] === "adb").map((a) => a.slice(3).join(" ")),
  };
}

async function setup(
  opts: { kvm?: boolean; platform?: NodeJS.Platform; image?: boolean; offer?: boolean } = {},
) {
  const settings = createTestSettings();
  if (opts.offer !== false) await settings.set("vmOs", ["debian", "android"]);
  const store = memoryStore();
  const d = fakeDocker({ image: opts.image ?? true });
  const vm = createVmService({
    store,
    docker,
    exec: d.exec,
    tokenRoot: await mkdtemp(join(tmpdir(), "zetta-phone-")),
    settings: settings.service,
    allowPrivate: true,
    android: {
      platform: opts.platform ?? "linux",
      kvm: () => (opts.kvm === false ? undefined : { gid: 994 }),
      execBytes: async () => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5, 6]),
    },
  });
  return { vm, store, d, settings };
}

describe("a phone computer", () => {
  test("it is offered only when the system is on and the host can run it", async () => {
    const on = await setup();
    expect((await on.vm.options()).os.find((o) => o.id === "android")!.available).toBe(true);
    const mac = await setup({ platform: "darwin" });
    const note = (await mac.vm.options()).os.find((o) => o.id === "android")!;
    expect([note.available, note.note]).toEqual([
      false,
      expect.stringContaining("Linux server with KVM"),
    ]);
    expect(
      (await (await setup({ kvm: false })).vm.options()).os.find((o) => o.id === "android")!.note,
    ).toContain("/dev/kvm");
    expect(
      (await (await setup({ image: false })).vm.options()).os.find((o) => o.id === "android")!.note,
    ).toContain("image");
    const off = await setup({ offer: false });
    expect((await off.vm.options()).os.find((o) => o.id === "android")!.available).toBe(false);
  });

  test("it cannot be made when it is off or the host cannot run it, and it is driven with adb", async () => {
    expect(
      await code((await setup({ offer: false })).vm.create("alice", { name: "P", os: "android" })),
    ).toBe("UNSUPPORTED");
    expect(
      await code((await setup({ kvm: false })).vm.create("alice", { name: "P", os: "android" })),
    ).toBe("UNSUPPORTED");
    const { vm, store } = await setup();
    // Whatever driver was asked for, a phone uses adb.
    const made = await vm.create("alice", { name: "Pixel", os: "android", driver: "cua" });
    expect([made.os, made.driver, made.target]).toEqual(["android", "adb", "vm"]);
    expect(store.rows.at(-1)!.driver).toBe("adb");
    expect(
      await code(vm.create("alice", { name: "Local phone", os: "android", target: "local" })),
    ).toBe("UNSUPPORTED");
  });

  test("it starts with KVM, waits for the boot, and opens no port", async () => {
    const { vm, d } = await setup();
    const made = await vm.create("alice", { name: "Pixel", os: "android" });
    const started = await vm.start("alice", made.id);
    expect(started.status).toBe("running");
    const run = d.log.find((a) => a[0] === "run")!;
    expect(run).toContain("--device");
    expect(run).toContain("/dev/kvm");
    expect(run).not.toContain("-p");
    expect(run.at(-1)).toBe("zetta-android:latest");
    expect(d.adb()).toContain("shell getprop sys.boot_completed");
    await vm.closeAll();
  });

  test("a running phone is reused, not started again", async () => {
    const { vm, d } = await setup();
    const made = await vm.create("alice", { name: "Pixel", os: "android" });
    await vm.start("alice", made.id);
    await vm.start("alice", made.id);
    expect(d.log.filter((a) => a[0] === "run")).toHaveLength(1);
    await vm.closeAll();
  });

  test("a start is refused with the reason when the host cannot run a phone", async () => {
    const { vm, store } = await setup();
    const made = await vm.create("alice", { name: "Pixel", os: "android" });
    // The host loses the image after the phone was made.
    const noImage = await setup({ image: false });
    noImage.store.rows.push({ ...store.rows.at(-1)! });
    const e = await noImage.vm.start("alice", made.id).catch((x) => x);
    expect((e as ComputerError).code).toBe("UNSUPPORTED");
  });

  test("one phone at a time for each person, by default", async () => {
    const { vm, settings } = await setup();
    const a = await vm.create("alice", { name: "One", os: "android" });
    const b = await vm.create("alice", { name: "Two", os: "android" });
    await vm.start("alice", a.id);
    expect(await code(vm.start("alice", b.id))).toBe("LIMIT");
    await settings.set("androidMaxRunningPerUser", 2);
    // The general limit on running computers still holds.
    await settings.set("vmMaxRunningPerUser", 1);
    expect(await code(vm.start("alice", b.id))).toBe("LIMIT");
    await settings.set("vmMaxRunningPerUser", 3);
    expect(await code(vm.start("alice", b.id))).toBe("ok");
    // Another person has their own count.
    const c = await vm.create("bob", { name: "Bobs phone", os: "android" });
    expect(await code(vm.start("bob", c.id))).toBe("ok");
    await vm.closeAll();
  });

  test("taps and swipes go through adb; Back, Home and a long press too", async () => {
    const { vm, d } = await setup();
    const made = await vm.create("alice", { name: "Pixel", os: "android" });
    await vm.start("alice", made.id);
    await vm.act("alice", made.id, "agent", { type: "click", x: 100, y: 200 });
    await vm.act("alice", made.id, "agent", { type: "swipe", x1: 1, y1: 2, x2: 3, y2: 4 });
    await vm.act("alice", made.id, "agent", { type: "back" });
    await vm.act("alice", made.id, "agent", { type: "home" });
    await vm.act("alice", made.id, "agent", { type: "long_press", x: 9, y: 8 });
    expect(d.adb().slice(-5)).toEqual([
      "shell input tap 100 200",
      "shell input swipe 1 2 3 4 300",
      "shell input keyevent 4",
      "shell input keyevent 3",
      "shell input swipe 9 8 9 8 800",
    ]);
    await vm.closeAll();
  });

  test("an address is opened in the phone's browser only when it is a public web address", async () => {
    const { vm, d } = await setup();
    const made = await vm.create("alice", { name: "Pixel", os: "android" });
    await vm.start("alice", made.id);
    await vm.act("alice", made.id, "agent", { type: "navigate", url: "https://example.com/a" });
    expect(d.adb().at(-1)).toBe(
      "shell am start -a android.intent.action.VIEW -d 'https://example.com/a'",
    );
    expect(
      await code(
        vm.act("alice", made.id, "agent", { type: "navigate", url: "file:///etc/passwd" }),
      ),
    ).toBe("BLOCKED_URL");
    expect(
      await code(
        vm.act("alice", made.id, "agent", { type: "navigate", url: "javascript:alert(1)" }),
      ),
    ).toBe("BLOCKED_URL");
    await vm.closeAll();
  });

  test("a person who holds the screen locks the bot out, and a stale epoch is refused", async () => {
    const { vm } = await setup();
    const made = await vm.create("alice", { name: "Pixel", os: "android" });
    await vm.start("alice", made.id);
    const epoch = vm.epochOf("alice", made.id);
    vm.takeover("alice", made.id, true);
    expect(await code(vm.act("alice", made.id, "agent", { type: "back" }))).toBe(
      "HUMAN_IN_CONTROL",
    );
    // The person can still tap.
    expect(await code(vm.act("alice", made.id, "user", { type: "back" }))).toBe("ok");
    vm.takeover("alice", made.id, false);
    expect(await code(vm.act("alice", made.id, "agent", { type: "back" }, { epoch }))).toBe(
      "STALE_CONTROL",
    );
    expect(
      await code(
        vm.act(
          "alice",
          made.id,
          "agent",
          { type: "back" },
          { epoch: vm.epochOf("alice", made.id) },
        ),
      ),
    ).toBe("ok");
    await vm.closeAll();
  });

  test("the screen is a PNG and the text is the numbered phone screen", async () => {
    const { vm } = await setup();
    const made = await vm.create("alice", { name: "Pixel", os: "android" });
    await vm.start("alice", made.id);
    expect(
      Buffer.from(await vm.screenshot("alice", made.id), "base64")
        .subarray(1, 4)
        .toString(),
    ).toBe("PNG");
    await vm.closeAll();
  });

  test("a phone has no desktop keyboard layout, no VNC and no sign-in fill", async () => {
    const { vm } = await setup();
    const made = await vm.create("alice", { name: "Pixel", os: "android" });
    await vm.start("alice", made.id);
    expect(await code(vm.keyboard("alice", made.id, "us"))).toBe("UNSUPPORTED");
    expect(() => vm.vncTicket("alice", made.id)).toThrow(ComputerError);
    expect(await code(vm.fillCredential("alice", made.id, {} as never, async () => "x"))).toBe(
      "UNSUPPORTED",
    );
    await vm.closeAll();
  });

  test("a person's paste on a phone is typed through adb", async () => {
    const { vm, d } = await setup();
    const made = await vm.create("alice", { name: "Pixel", os: "android" });
    await vm.start("alice", made.id);
    await vm.paste("alice", made.id, "hello there");
    expect(d.adb().at(-1)).toBe("shell input text 'hello%sthere'");
    await vm.closeAll();
  });
});

describe("actions only a phone has", () => {
  test("a desktop answers UNSUPPORTED to every one of them", async () => {
    const settings = createTestSettings();
    const store = memoryStore();
    const d = fakeDocker();
    const vm = createVmService({
      store,
      docker,
      exec: d.exec,
      connect: async () => ({
        call: async (tool: string) =>
          tool === "list_windows"
            ? {
                text: 'Found 1 windows:\n  window_id=42 pid=7 "Example - Chromium" 1050x780+0+0 app=Chromium',
                isError: false,
              }
            : { text: "ok", isError: false },
        close: async () => {},
      }),
      tokenRoot: await mkdtemp(join(tmpdir(), "zetta-phone-")),
      settings: settings.service,
    });
    const desktop = await vm.start("alice");
    for (const action of [
      { type: "swipe", x1: 1, y1: 1, x2: 2, y2: 2 },
      { type: "long_press", x: 1, y: 1 },
      { type: "back" },
      { type: "home" },
      { type: "install", path: "/tmp/a.apk" },
    ] as const)
      expect(await code(vm.act("alice", desktop.id, "agent", action))).toBe("UNSUPPORTED");
    await vm.closeAll();
  });
});
