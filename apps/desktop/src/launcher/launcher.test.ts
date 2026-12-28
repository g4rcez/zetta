import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";

import type { LocalState } from "../bun/local-server";
import type { ConnectResult, LinkState } from "../bun/remote-link";
import type { ServerEntry } from "../bun/registry";
import type { AddServerResult, ModeState, Sharing, Startup } from "../shared/launcher-rpc";
import { installElectrobunFake, launcherFake } from "../test-support/electrobun-fake";

/** What a test reads of an element of the page (the page lives in happy-dom, whose types are not the test's own DOM types). */
type El = { hidden: boolean; textContent: string | null; click(): void };
/** An element of the page by id. */
const byId = <T = El>(doc: { getElementById(id: string): unknown }, id: string): T =>
  doc.getElementById(id) as T;

/**
 * The launcher page (`index.html` + `index.ts`) run for real in a fake browser (happy-dom). The main process is replaced by the test, which
 * decides what each request answers and sees what the page asked for.
 */
installElectrobunFake();

const page = readFileSync(new URL("./index.html", import.meta.url), "utf8");
const body = page.match(/<div id="boot"[\s\S]*<\/main>/)![0]; // the page without the script and style tags: the test loads the script itself

const entry = (id: string, name: string, lastOpenedAt: string | null = null): ServerEntry => ({
  id,
  name,
  kind: "remote",
  webOrigin: `https://${id}.example.invalid`,
  apiOrigin: `https://${id}.example.invalid`,
  lastOpenedAt,
});
const added = (server: ServerEntry, sharesCookiesWith: string[] = []): AddServerResult => ({
  status: "added",
  server,
  sharesCookiesWith,
});

/** Lets the page's promises settle (a timer of 0 ms is never the 4 s one the remove button waits on). */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

type Answers = {
  addServer?: (params: { address: string }) => Promise<AddServerResult>;
  /** The state of the server this computer runs; null (the default) is an app built without one. */
  local?: LocalState | null;
  /** What starting and stopping it leads to. */
  afterStart?: LocalState;
  afterStop?: LocalState;
  /** How each remote stands (by server id); anything missing is not connected. */
  links?: Record<string, LinkState>;
  connect?: (id: string) => ConnectResult;
  /** What the launcher is told about sharing this computer. */
  sharing?: Sharing;
  shareResult?: boolean;
  /** The app's answer when the switch for the other devices is pressed (false: it refused). */
  ownerResult?: boolean;
  /** How the app is used; by default the person already chose to use servers elsewhere, so the page is the ordinary one. */
  mode?: ModeState;
  /** Whether this computer's server is about to open its window; by default nothing is. */
  startup?: Startup;
};

const localState = (patch: Partial<LocalState> = {}): LocalState => ({
  status: "running",
  error: null,
  origin: "http://127.0.0.1:44000",
  logFile: "/data/local/logs/server.log",
  setupUrl: null,
  ...patch,
});

let window: Window | undefined;
const loads = { count: 0 }; // every load of the page script is a fresh copy of it
afterEach(() => {
  delete (globalThis as { document?: unknown }).document;
  window = undefined;
});

async function open(servers: ServerEntry[] = [], answers: Answers = {}) {
  launcherFake.reset();
  window = new Window({ url: "http://localhost/" });
  window.document.body.innerHTML = body;
  Object.defineProperty(globalThis, "document", {
    value: window.document,
    configurable: true,
    writable: true,
  });

  const asked = {
    list: 0,
    add: [] as string[],
    open: [] as string[],
    remove: [] as string[],
    start: 0,
    stop: 0,
    log: 0,
    connect: [] as string[],
    disconnect: [] as string[],
    share: [] as { id: string; on: boolean }[],
    decide: [] as { id: string; decision: string }[],
    owner: [] as { id: string; on: boolean }[],
    pause: [] as boolean[],
    setMode: [] as string[],
  };
  let mode: ModeState = answers.mode ?? { mode: "client", canRunLocal: true };
  let sharing: Sharing = answers.sharing ?? { states: {}, paused: false, pending: [] };
  const links: Record<string, LinkState> = { ...answers.links };
  launcherFake.request = {
    startup: async () => answers.startup ?? "ready",
    mode: async () => mode,
    setMode: async (params) => {
      const { mode: next } = params as { mode: "client" | "local" };
      asked.setMode.push(next);
      mode = { ...mode, mode: next };
      return mode;
    },
    listServers: async () => (asked.list++, servers),
    addServer: async (params) => {
      const { address } = params as { address: string };
      asked.add.push(address);
      return answers.addServer
        ? answers.addServer({ address })
        : added(entry("new", "new.example.invalid"));
    },
    openServer: async (params) => (asked.open.push((params as { id: string }).id), true),
    removeServer: async (params) => (asked.remove.push((params as { id: string }).id), true),
    localState: async () => answers.local ?? null,
    startLocal: async () => (asked.start++, answers.afterStart ?? localState()),
    stopLocal: async () => (asked.stop++, answers.afterStop ?? localState({ status: "stopped" })),
    showLocalLog: async () => (asked.log++, true),
    linkStates: async () => ({ ...links }),
    sharing: async () => sharing,
    shareComputer: async (params) => {
      const { id, on } = params as { id: string; on: boolean };
      asked.share.push({ id, on });
      if (answers.shareResult === false) return false;
      sharing = {
        ...sharing,
        states: {
          ...sharing.states,
          [id]: { enabled: on, connected: on, paused: false, ownerAccess: false, botRuns: false },
        },
      };
      return true;
    },
    setOwnerAccess: async (params) => {
      const { id, on } = params as { id: string; on: boolean };
      asked.owner.push({ id, on });
      if (answers.ownerResult === false || !sharing.states[id]?.enabled) return false;
      sharing = {
        ...sharing,
        states: { ...sharing.states, [id]: { ...sharing.states[id]!, ownerAccess: on } },
      };
      return true;
    },
    decideApproval: async (params) => (
      asked.decide.push(params as { id: string; decision: string }),
      true
    ),
    setSharingPaused: async (params) => {
      const { paused } = params as { paused: boolean };
      asked.pause.push(paused);
      sharing = { ...sharing, paused };
      return true;
    },
    connectRemote: async (params) => {
      const { id } = params as { id: string };
      asked.connect.push(id);
      const result = answers.connect?.(id) ?? ({ status: "connected" } as ConnectResult);
      if (result.status === "connected")
        links[id] = {
          status: "connected",
          localLinked: true,
          connectedAt: "2026-11-19T10:00:00.000Z",
        };
      return result;
    },
    disconnectRemote: async (params) => {
      const { id } = params as { id: string };
      asked.disconnect.push(id);
      delete links[id];
      return true;
    },
  };
  await import(`./index.ts?launcher=${++loads.count}`);
  await settle();

  const doc = window.document;
  const q = <T extends Element>(selector: string) => doc.querySelector(selector) as unknown as T;
  return {
    asked,
    doc,
    form: q<HTMLFormElement>("#add"),
    address: q<HTMLInputElement>("#address"),
    note: q<HTMLElement>("#status"),
    empty: q<HTMLElement>("#empty"),
    submitButton: q<HTMLButtonElement>("#add button"),
    rows: () => [...doc.querySelectorAll("#servers li")] as unknown as HTMLLIElement[],
    names: () => [...doc.querySelectorAll("#servers .name")].map((el) => el.textContent),
    button: (row: HTMLLIElement, text: string) =>
      [...row.querySelectorAll("button")].find((b) => b.textContent === text) as HTMLButtonElement,
    /** Types the address and submits the form. Returns the submit event, to see whether the page cancelled it. */
    submit: async (value: string, form: HTMLFormElement, input: HTMLInputElement) => {
      input.value = value;
      const event = new window!.Event("submit", { cancelable: true }) as unknown as Event;
      form.dispatchEvent(event);
      await settle();
      return event;
    },
  };
}

describe("requests that take a while", () => {
  test("the page lets a request run longer than a sign-in can take (five minutes), not Electrobun's one second", async () => {
    await open([entry("a", "Alpha")]);
    expect(launcherFake.maxRequestTime).toBeGreaterThan(5 * 60_000);
  });

  test("anything that is hidden stays hidden: no rule of the page's own stylesheet can show it again", () => {
    const css = readFileSync(new URL("./index.css", import.meta.url), "utf8");
    // `ul { display: grid }` once beat the browser's `[hidden]`, and the server list showed under the first-run choice.
    expect(css).toMatch(/\[hidden\]\s*\{\s*display:\s*none\s*!important/);
  });
});

describe("while the app opens", () => {
  const shows = (doc: Parameters<typeof byId>[0]) => ({
    splash: !byId(doc, "boot").hidden,
    page: !byId(doc, "page").hidden,
  });
  const tell = (name: string, value: unknown) =>
    launcherFake.handlers!.messages[name]!(value as never);
  const question: Sharing = {
    states: {},
    paused: false,
    pending: [
      {
        id: "p1",
        serverId: "a",
        serverName: "Alpha",
        bot: "Writer",
        method: "run",
        detail: "ls",
        guarded: [],
      } as unknown as Sharing["pending"][number],
    ],
  };

  test("the page shows once it has its answers", async () => {
    const { doc } = await open([entry("a", "Alpha")]);
    expect(shows(doc)).toEqual({ splash: false, page: true });
  });

  test("while this computer's server starts, the splash says so and the list stays away until the wait is over", async () => {
    const { doc } = await open([entry("a", "Alpha")], {
      startup: "resuming",
      local: localState({ status: "starting", origin: null }),
    });
    expect(shows(doc)).toEqual({ splash: true, page: false });
    expect(doc.getElementById("boot-text")!.textContent).toContain("Starting");
    tell("startupChanged", "ready");
    expect(shows(doc)).toEqual({ splash: false, page: true });
  });

  test("a question for the person is never hidden behind the splash", async () => {
    const { doc } = await open([entry("a", "Alpha")], { startup: "resuming" });
    tell("sharingChanged", question);
    expect(shows(doc)).toEqual({ splash: false, page: true });
    expect(byId(doc, "approvals").hidden).toBe(false);
  });
});

describe("how the app is used", () => {
  const first = { mode: null, canRunLocal: true } as const;
  test("before the person chose, only the choice is shown: no list, no address form", async () => {
    const { doc, form, empty } = await open([], { mode: first });
    expect(byId(doc, "welcome").hidden).toBe(false);
    expect(form.hidden).toBe(true);
    expect(byId(doc, "servers").hidden).toBe(true);
    expect(empty.hidden).toBe(true);
    expect(byId(doc, "mode").hidden).toBe(true);
    expect(doc.getElementById("welcome")!.textContent).toContain("Connect to a server");
    expect(doc.getElementById("welcome")!.textContent).toContain("Run Zetta on this computer");
  });

  test("'Connect to a server' saves the choice and brings up the address form", async () => {
    const { asked, doc, form } = await open([], { mode: first });
    byId(doc, "welcome-client").click();
    await settle();
    expect(asked.setMode).toEqual(["client"]);
    expect(byId(doc, "welcome").hidden).toBe(true);
    expect(form.hidden).toBe(false);
    expect(byId(doc, "mode-text").textContent).toContain("only uses servers elsewhere");
  });

  test("'Run Zetta on this computer' saves the choice and shows this computer's server", async () => {
    const { asked, doc } = await open([], {
      mode: first,
      local: localState({ status: "starting" }),
    });
    byId(doc, "welcome-local").click();
    await settle();
    expect(asked.setMode).toEqual(["local"]);
    expect(byId(doc, "welcome").hidden).toBe(true);
    expect(byId(doc, "local").hidden).toBe(false);
  });

  test("a build that cannot run a server offers only the connection", async () => {
    const { doc } = await open([], { mode: { mode: null, canRunLocal: false } });
    expect(byId(doc, "welcome-local").hidden).toBe(true);
    expect(byId(doc, "welcome-client").hidden).toBe(false);
  });

  test("afterwards the person can switch, and the page says which one it is", async () => {
    const { asked, doc } = await open([entry("a", "Alpha")], {
      mode: { mode: "client", canRunLocal: true },
    });
    const text = byId(doc, "mode-text");
    const toggle = byId(doc, "mode-switch");
    expect(text.textContent).toContain("only uses servers elsewhere");
    expect(toggle.textContent).toBe("Run Zetta on this computer");
    toggle.click();
    await settle();
    expect(asked.setMode).toEqual(["local"]);
    expect(text.textContent).toContain("runs a Zetta server on this computer");
    expect(toggle.textContent).toBe("Only use other servers");
    toggle.click();
    await settle();
    expect(asked.setMode).toEqual(["local", "client"]);
  });

  test("where a server cannot run, a client has nothing to switch to", async () => {
    const { doc } = await open([entry("a", "Alpha")], {
      mode: { mode: "client", canRunLocal: false },
    });
    expect(byId(doc, "mode-switch").hidden).toBe(true);
  });

  test("once chosen, the list and the form are the page", async () => {
    const { form, empty, doc } = await open([], { mode: { mode: "client", canRunLocal: true } });
    expect(byId(doc, "welcome").hidden).toBe(true);
    expect(form.hidden).toBe(false);
    expect(empty.hidden).toBe(false);
  });
});

describe("the server list", () => {
  test("is asked for when the page opens, and an empty list says how to add the first server", async () => {
    const { asked, empty, rows } = await open([]);
    expect(asked.list).toBe(1);
    expect(rows()).toHaveLength(0);
    expect(empty.hidden).toBe(false);
    expect(empty.textContent).toContain("Add the address of your Zetta server");
  });

  test("shows each server's name and address, the most recently opened first, then by name", async () => {
    const { names, rows, empty } = await open([
      entry("c", "Charlie"),
      entry("a", "Alpha"),
      entry("old", "Old", "2026-11-01T10:00:00.000Z"),
      entry("new", "New", "2026-11-10T10:00:00.000Z"),
    ]);
    expect(names()).toEqual(["New", "Old", "Alpha", "Charlie"]);
    expect(empty.hidden).toBe(true);
    expect(rows()[0]!.querySelector(".origin")!.textContent).toBe("https://new.example.invalid");
  });

  test("a list sent by the app replaces what is on screen", async () => {
    const { names, empty } = await open([entry("a", "Alpha")]);
    launcherFake.handlers!.messages.serversChanged!([
      entry("b", "Beta"),
      entry("c", "Carol"),
    ] as never);
    expect(names()).toEqual(["Beta", "Carol"]);

    launcherFake.handlers!.messages.serversChanged!([] as never);
    expect(names()).toEqual([]);
    expect(empty.hidden).toBe(false);
  });

  test("Open asks the app to open that server", async () => {
    const { asked, rows, button } = await open([entry("a", "Alpha"), entry("b", "Beta")]);
    button(rows()[1]!, "Open").click();
    await settle();
    expect(asked.open).toEqual(["b"]);
  });
});

describe("removing a server", () => {
  /** The remove button waits 4 seconds for its confirmation: the test takes that timer and runs it by hand. */
  async function withTimers<T>(run: (lapse: () => void) => Promise<T>) {
    const timers: (() => void)[] = [];
    const real = globalThis.setTimeout;
    globalThis.setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) =>
      ms === 4_000 ? (timers.push(fn), 0) : real(fn, ms, ...rest)) as unknown as typeof setTimeout;
    try {
      return await run(() => timers.splice(0).forEach((fn) => fn()));
    } finally {
      globalThis.setTimeout = real;
    }
  }

  test("one click only asks to confirm; the second click removes", async () => {
    await withTimers(async () => {
      const { asked, rows, button } = await open([entry("a", "Alpha")]);
      const remove = button(rows()[0]!, "Remove");
      remove.click();
      expect(remove.textContent).toBe("Confirm remove");
      expect(asked.remove).toEqual([]);

      remove.click();
      await settle();
      expect(asked.remove).toEqual(["a"]);
    });
  });

  test("the question lapses after a few seconds and asks again", async () => {
    await withTimers(async (lapse) => {
      const { asked, rows, button } = await open([entry("a", "Alpha")]);
      const remove = button(rows()[0]!, "Remove");
      remove.click();
      expect(remove.textContent).toBe("Confirm remove");

      lapse();
      expect(remove.textContent).toBe("Remove");
      remove.click(); // a fresh first click: asks again, removes nothing
      expect(remove.textContent).toBe("Confirm remove");
      expect(asked.remove).toEqual([]);
    });
  });
});

describe("adding a server", () => {
  test("checks the address, then confirms and clears the field", async () => {
    let answer!: (result: AddServerResult) => void;
    const { asked, form, address, note, submitButton, submit } = await open([], {
      addServer: () => new Promise((resolve) => (answer = resolve)),
    });

    await submit("zetta.example.invalid", form, address);
    expect(asked.add).toEqual(["zetta.example.invalid"]);
    expect(note.textContent).toBe("Checking the server...");
    expect(submitButton.disabled).toBe(true);

    answer(added(entry("z", "zetta.example.invalid")));
    await settle();
    expect(note.textContent).toBe("Added zetta.example.invalid.");
    expect(note.className).toBe("");
    expect(address.value).toBe("");
    expect(submitButton.disabled).toBe(false);
  });

  test("sends the address without the spaces around it", async () => {
    const { asked, form, address, submit } = await open();
    await submit("   zetta.example.invalid  ", form, address);
    expect(asked.add).toEqual(["zetta.example.invalid"]);
  });

  test("never lets the form reload the page, with an address or without one", async () => {
    const { form, address, submit } = await open();
    expect((await submit("zetta.example.invalid", form, address)).defaultPrevented).toBe(true);
    expect((await submit("", form, address)).defaultPrevented).toBe(true);
  });

  test("an empty address asks nothing", async () => {
    const { asked, form, address, note, submit } = await open();
    await submit("    ", form, address);
    expect(asked.add).toEqual([]);
    expect(note.textContent).toBe("");
  });

  test("a server on the same host as another says that signing in to one signs out the other", async () => {
    const { form, address, note, submit } = await open([], {
      addServer: async () => added(entry("b", "Beta"), ["Alpha", "Gamma"]),
    });
    await submit("localhost:4000", form, address);
    expect(note.textContent).toBe(
      "Added Beta. It is on the same host as Alpha, Gamma: signing in to one signs you out of the other.",
    );
  });

  const problems: [Exclude<AddServerResult["status"], "added">, string][] = [
    ["invalid-address", "That is not a web address. Use something like zetta.example.com."],
    ["unreachable", "Could not reach that address. Check it and your connection."],
    ["not-zetta", "That address answered, but it is not a Zetta server this app can use."],
    ["newer-protocol", "That server needs a newer version of this app."],
  ];
  for (const [status, sentence] of problems)
    test(`says so in plain words when the address is ${status}, and keeps what was typed`, async () => {
      const { form, address, note, submit } = await open([], {
        addServer: async () => ({ status }),
      });
      await submit("zetta.example.invalid", form, address);
      expect(note.textContent).toBe(sentence);
      expect(note.className).toBe("error");
      expect(address.value).toBe("zetta.example.invalid");
    });

  test("an unexpected failure says so and lets the person try again", async () => {
    const { form, address, note, submitButton, submit } = await open([], {
      addServer: async () => {
        throw new Error("the channel closed");
      },
    });
    await submit("zetta.example.invalid", form, address);
    expect(note.textContent).toBe("Something went wrong. Try again.");
    expect(note.className).toBe("error");
    expect(submitButton.disabled).toBe(false);
  });

  test("a zetta://add link fills the address and asks the person to check it, without adding it", async () => {
    const { asked, doc, address, note } = await open();
    launcherFake.handlers!.messages.promptAdd!("https://zetta.example.invalid" as never);
    expect(address.value).toBe("https://zetta.example.invalid");
    expect(doc.activeElement?.id).toBe("address"); // the launcher calls `address.focus()`
    expect(note.textContent).toBe(
      'Check this address, then press "Add server": https://zetta.example.invalid',
    );
    expect(asked.add).toEqual([]);
  });
});

describe("the page itself", () => {
  test("opens the channel to the app once", async () => {
    await open();
    expect(launcherFake.created).toBe(1);
  });
});

describe("this computer's server", () => {
  const thisComputer = (): ServerEntry => ({
    ...entry("local", "This computer"),
    kind: "local",
    webOrigin: "http://127.0.0.1:44000",
    apiOrigin: "http://127.0.0.1:44000",
  });

  test("an app built without one shows no card", async () => {
    const { doc } = await open([entry("a", "A")]);
    expect((doc.querySelector("#local") as unknown as HTMLElement).hidden).toBe(true);
  });

  test("shows where it runs, opens it, and keeps it out of the list that can be removed", async () => {
    const { asked, doc, names } = await open([thisComputer(), entry("a", "A")], {
      local: localState(),
    });
    const card = doc.querySelector("#local") as unknown as HTMLElement;
    expect(card.hidden).toBe(false);
    expect(doc.querySelector("#local-state")!.textContent).toBe(
      "Running at http://127.0.0.1:44000",
    );
    expect(names()).toEqual(["A"]);
    (doc.querySelector("#local-open") as unknown as HTMLButtonElement).click();
    await settle();
    expect(asked.open).toEqual(["local"]);
  });

  test("cannot be opened until it runs", async () => {
    const { doc } = await open([thisComputer()], { local: localState({ status: "starting" }) });
    expect((doc.querySelector("#local-open") as unknown as HTMLButtonElement).disabled).toBe(true);
    expect(doc.querySelector("#local-state")!.textContent).toContain("Starting");
  });

  test("stops, and starts again", async () => {
    const { asked, doc } = await open([thisComputer()], { local: localState() });
    const toggle = doc.querySelector("#local-toggle") as unknown as HTMLButtonElement;
    expect(toggle.textContent).toBe("Stop");
    toggle.click();
    await settle();
    expect(asked.stop).toBe(1);
    expect(doc.querySelector("#local-state")!.textContent).toBe("Stopped");
    expect(toggle.textContent).toBe("Start");
    toggle.click();
    await settle();
    expect(asked.start).toBe(1);
  });

  test("says why it failed, in words, and offers to try again", async () => {
    const { doc } = await open([thisComputer()], {
      local: localState({ status: "failed", error: "START_TIMEOUT" }),
    });
    expect(doc.querySelector("#local-state")!.textContent).toBe("It did not start in time.");
    expect((doc.querySelector("#local-toggle") as unknown as HTMLElement).textContent).toBe(
      "Try again",
    );
  });

  test("a build that lacks the server says so", async () => {
    const { doc } = await open([], {
      local: localState({ status: "failed", error: "MISSING_SERVERENTRY" }),
    });
    expect(doc.querySelector("#local-state")!.textContent).toBe(
      "This build does not include the server.",
    );
  });

  test("shows the log in the file manager", async () => {
    const { asked, doc } = await open([thisComputer()], { local: localState() });
    (doc.querySelector("#local-log") as unknown as HTMLButtonElement).click();
    await settle();
    expect(asked.log).toBe(1);
  });
});

describe("signing in to a remote server", () => {
  const signedIn = (): LinkState => ({
    status: "connected",
    localLinked: true,
    connectedAt: "2026-11-19T10:00:00.000Z",
  });
  const linkButton = (row: HTMLLIElement) =>
    [...row.querySelectorAll("button")].find((b) =>
      ["Connect", "Disconnect", "Sign in again"].includes(b.textContent ?? ""),
    ) as unknown as HTMLButtonElement;

  test("a server that is not signed in offers Connect, and connecting asks the app and shows the result", async () => {
    // This computer runs a server of its own, so signing in links it.
    const { asked, rows, note } = await open([entry("a", "A")], { local: localState() });
    const button = linkButton(rows()[0]!);
    expect(button.textContent).toBe("Connect");
    button.click();
    await settle();
    expect(asked.connect).toEqual(["a"]);
    expect(note.textContent).toBe("Signed in to A.");
    expect(linkButton(rows()[0]!).textContent).toBe("Disconnect");
    expect(rows()[0]!.textContent).toContain("This computer's server can use it.");
  });

  test("with no server on this computer, signed in just says so: there is nothing to link", async () => {
    const { rows } = await open([entry("a", "A")], { links: { a: signedIn() } });
    const text = rows()[0]!.textContent ?? "";
    expect(text).toContain("Signed in.");
    expect(text).not.toContain("This computer's server");
    expect(text).not.toContain("once it is running");
  });

  test("a row keeps its buttons together, so a narrow window wraps them instead of cutting any off", async () => {
    const { rows } = await open([entry("a", "A")], { links: { a: signedIn() } });
    const actions = rows()[0]!.querySelector(".actions");
    expect(actions).not.toBeNull();
    expect([...actions!.querySelectorAll("button")].map((b) => b.textContent)).toEqual([
      "Open",
      "Disconnect",
      "Share this computer",
      "Remove",
    ]);
  });

  test("a refused sign-in says why and stays disconnected", async () => {
    const { rows, note } = await open([entry("a", "A")], {
      connect: () => ({ status: "failed", error: "DENIED" }),
    });
    linkButton(rows()[0]!).click();
    await settle();
    expect(note.textContent).toBe("Sign-in was cancelled.");
    expect(note.className).toBe("error");
    expect(linkButton(rows()[0]!).textContent).toBe("Connect");
  });

  test("a server that is signed in offers Disconnect, and disconnecting asks the app", async () => {
    const { asked, rows } = await open([entry("a", "A")], { links: { a: signedIn() } });
    expect(linkButton(rows()[0]!).textContent).toBe("Disconnect");
    linkButton(rows()[0]!).click();
    await settle();
    expect(asked.disconnect).toEqual(["a"]);
    expect(linkButton(rows()[0]!).textContent).toBe("Connect");
  });

  test("a server whose tokens were refused asks to sign in again", async () => {
    const { rows } = await open([entry("a", "A")], {
      links: { a: { ...signedIn(), status: "signin-needed" } },
    });
    expect(linkButton(rows()[0]!).textContent).toBe("Sign in again");
    expect(rows()[0]!.textContent).toContain("Sign in again to keep this server linked.");
  });

  test("the app's own server has no sign-in button: it is not a remote", async () => {
    const own: ServerEntry = { ...entry("local", "This computer"), kind: "local" };
    const { doc } = await open([own], { local: localState() });
    expect(doc.querySelectorAll("#servers button")).toHaveLength(0);
  });
});

describe("sharing this computer", () => {
  const signedIn = (): LinkState => ({
    status: "connected",
    localLinked: true,
    connectedAt: "2026-11-19T10:00:00.000Z",
  });
  const buttonText = (row: HTMLLIElement, text: string) =>
    [...row.querySelectorAll("button")].find((b) => b.textContent === text) as unknown as
      | HTMLButtonElement
      | undefined;
  const pending = (over: Partial<Sharing["pending"][number]> = {}): Sharing["pending"][number] => ({
    id: "p1",
    serverName: "Cloud",
    bot: "ops",
    method: "run",
    detail: "uname -a",
    guarded: [],
    askedAt: 1,
    ...over,
  });

  test("only a server that is signed in offers sharing", async () => {
    const { rows } = await open([entry("a", "A"), entry("b", "B")], { links: { a: signedIn() } });
    expect(buttonText(rows()[0]!, "Share this computer")).toBeDefined();
    expect(buttonText(rows()[1]!, "Share this computer")).toBeUndefined();
  });

  test("turning it on asks the app, says what it means and turns the button around", async () => {
    const { asked, rows, note } = await open([entry("a", "A")], { links: { a: signedIn() } });
    buttonText(rows()[0]!, "Share this computer")!.click();
    await settle();
    expect(asked.share).toEqual([{ id: "a", on: true }]);
    expect(note.textContent).toContain("You decide each time.");
    expect(buttonText(rows()[0]!, "Stop sharing")).toBeDefined();
  });

  test("a server that does not accept the computer is reported", async () => {
    const { rows, note } = await open([entry("a", "A")], {
      links: { a: signedIn() },
      shareResult: false,
    });
    buttonText(rows()[0]!, "Share this computer")!.click();
    await settle();
    expect(note.className).toBe("error");
    expect(note.textContent).toContain("did not accept");
  });

  test("what waits for the person is shown in full, with the choices", async () => {
    const { asked, doc } = await open([entry("a", "A")], {
      links: { a: signedIn() },
      sharing: {
        states: {
          a: { enabled: true, connected: true, paused: false, ownerAccess: false, botRuns: false },
        },
        paused: false,
        pending: [pending()],
      },
    });
    const box = doc.querySelector("#approvals") as unknown as HTMLElement;
    expect(box.hidden).toBe(false);
    expect(box.textContent).toContain("ops on Cloud wants to run:");
    expect(box.textContent).toContain("uname -a");
    const labels = [...box.querySelectorAll("button")].map((b) => b.textContent);
    expect(labels).toEqual(["Allow once", "Always for ops", "Deny"]);
    (box.querySelectorAll("button")[1] as unknown as HTMLButtonElement).click();
    await settle();
    expect(asked.decide).toEqual([{ id: "p1", decision: "always" }]);
  });

  test("a delete, root or mail command offers only Allow once and Deny, and says why", async () => {
    const { doc } = await open([entry("a", "A")], {
      links: { a: signedIn() },
      sharing: {
        states: {
          a: { enabled: true, connected: true, paused: false, ownerAccess: false, botRuns: false },
        },
        paused: false,
        pending: [pending({ detail: "rm -rf x", guarded: ["rm"] })],
      },
    });
    const box = doc.querySelector("#approvals") as unknown as HTMLElement;
    expect([...box.querySelectorAll("button")].map((b) => b.textContent)).toEqual([
      "Allow once",
      "Deny",
    ]);
    expect(box.textContent).toContain("This uses rm, which always asks.");
  });

  describe("the owner's other devices", () => {
    const sharedOn = (ownerAccess = false) => ({
      links: { a: signedIn() },
      sharing: {
        states: {
          a: { enabled: true, connected: true, paused: false, ownerAccess, botRuns: false },
        },
        paused: false,
        pending: [],
      },
    });

    test("the switch is offered only while sharing is on, and starts off", async () => {
      const off = await open([entry("a", "A")], { links: { a: signedIn() } });
      expect(buttonText(off.rows()[0]!, "Let my other devices answer")).toBeUndefined();
      const on = await open([entry("a", "A")], sharedOn());
      expect(buttonText(on.rows()[0]!, "Let my other devices answer")).toBeDefined();
      expect(buttonText(on.rows()[0]!, "Stop letting my other devices answer")).toBeUndefined();
    });

    test("turning it on goes through the app, says what it allows and what it does not, and offers to turn it off", async () => {
      const { asked, rows, note } = await open([entry("a", "A")], sharedOn());
      buttonText(rows()[0]!, "Let my other devices answer")!.click();
      await settle();
      expect(asked.owner).toEqual([{ id: "a", on: true }]);
      expect(note.textContent).toContain("can now allow or refuse what waits here");
      expect(note.textContent).toContain("delete, use root or send mail");
      expect(buttonText(rows()[0]!, "Stop letting my other devices answer")).toBeDefined();
      buttonText(rows()[0]!, "Stop letting my other devices answer")!.click();
      await settle();
      expect(asked.owner).toEqual([
        { id: "a", on: true },
        { id: "a", on: false },
      ]);
      expect(buttonText(rows()[0]!, "Let my other devices answer")).toBeDefined();
    });

    test("a refusal from the app is reported and leaves the button as it was", async () => {
      const { asked, rows, note } = await open([entry("a", "A")], {
        ...sharedOn(),
        ownerResult: false,
      });
      buttonText(rows()[0]!, "Let my other devices answer")!.click();
      await settle();
      expect(asked.owner).toEqual([{ id: "a", on: true }]);
      expect(note.className).toBe("error");
      expect(note.textContent).toContain("Turn on sharing for this server first");
      expect(buttonText(rows()[0]!, "Let my other devices answer")).toBeDefined();
    });
  });

  test("pausing and resuming go through the app", async () => {
    const { asked, doc } = await open([entry("a", "A")], {
      links: { a: signedIn() },
      sharing: {
        states: {
          a: { enabled: true, connected: true, paused: false, ownerAccess: false, botRuns: false },
        },
        paused: false,
        pending: [],
      },
    });
    const toggle = doc.querySelector("#sharing-toggle") as unknown as HTMLButtonElement;
    expect((doc.querySelector("#sharing") as unknown as HTMLElement).hidden).toBe(false);
    toggle.click();
    await settle();
    expect(asked.pause).toEqual([true]);
    expect(toggle.textContent).toBe("Resume");
    expect(doc.querySelector("#sharing-state")!.textContent).toContain("Paused");
  });

  test("with nothing shared there is no sharing bar and no approvals box", async () => {
    const { doc } = await open([entry("a", "A")]);
    expect((doc.querySelector("#sharing") as unknown as HTMLElement).hidden).toBe(true);
    expect((doc.querySelector("#approvals") as unknown as HTMLElement).hidden).toBe(true);
  });
});

test("on a Portuguese system the whole page reads in Portuguese", async () => {
  Object.defineProperty(globalThis, "navigator", {
    value: { languages: ["pt-BR", "en-US"] },
    configurable: true,
  });
  try {
    await open([entry("a", "Equipe")], {
      local: localState({ status: "stopped" }),
      sharing: {
        states: {
          a: { enabled: true, connected: true, paused: false, ownerAccess: false, botRuns: false },
        },
        paused: false,
        pending: [],
      },
    });
    const text = document.body.textContent!.replace(/\s+/g, " ");
    for (const wanted of [
      "Escolha um servidor",
      "Endereço do servidor",
      "Adicionar servidor",
      "Este computador",
      "Parado",
      "Iniciar",
      "Abrir",
      "Remover",
      "1 servidor pode pedir para usá-lo",
    ])
      expect(text).toContain(wanted);
    expect(document.getElementById("address")!.getAttribute("placeholder")).toBe(
      "zetta.example.com ou localhost:3000",
    );
  } finally {
    delete (globalThis as { navigator?: unknown }).navigator;
  }
});
