import { resolveLanguage } from "@zetta/core/language";
import { Electroview } from "electrobun/view";
import { setLanguage, t } from "../i18n";
import type { LocalState } from "../bun/local-server";
import type { ServerEntry } from "../bun/registry";
import type { ModeState, Sharing, Startup } from "../shared/launcher-rpc";
import type { ConnectResult, LinkState } from "../bun/remote-link";
import type { AddServerResult, LauncherRpc } from "../shared/launcher-rpc";

// The page follows the system's language. The HTML holds the English text and names each message to put there.
const language = resolveLanguage(null, globalThis.navigator?.languages ?? []);
setLanguage(language);
if (document.documentElement) document.documentElement.lang = language;
// A key written in the HTML, which the types cannot check: `i18n.test.ts` does.
const word = (key: string) => String(t(key as never));
for (const node of document.querySelectorAll<HTMLElement>("[data-i18n]"))
  node.textContent = word(node.dataset.i18n!);
for (const node of document.querySelectorAll<HTMLElement>("[data-i18n-label]"))
  node.setAttribute("aria-label", word(node.dataset.i18nLabel!));
for (const node of document.querySelectorAll<HTMLElement>("[data-i18n-placeholder]"))
  node.setAttribute("placeholder", word(node.dataset.i18nPlaceholder!));

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const list = byId<HTMLUListElement>("servers");
const empty = byId<HTMLParagraphElement>("empty");
const form = byId<HTMLFormElement>("add");
const address = byId<HTMLInputElement>("address");
// Not `status`: a top-level `status` in a classic script is `window.status`, a string, and assigning to it would swallow every message.
const note = byId<HTMLParagraphElement>("status");

const problems = {
  "invalid-address": "addProblem.invalid-address",
  unreachable: "addProblem.unreachable",
  "not-zetta": "addProblem.not-zetta",
  "newer-protocol": "addProblem.newer-protocol",
} as const satisfies Record<Exclude<AddServerResult["status"], "added">, string>;

const say = (text: string, kind: "info" | "error" = "info") => {
  note.textContent = text;
  note.className = kind === "error" ? "error" : "";
};

const boot = byId<HTMLElement>("boot");
const pageBox = byId<HTMLElement>("page");
let loaded = false;
let startup: Startup = "ready";

/** The page shows itself once, whole: when it has every answer and no server is about to open. A question for the person never waits. */
function showWhenReady() {
  if (startup === "resuming")
    byId<HTMLParagraphElement>("boot-text").textContent = t("local.starting");
  if (!loaded || (startup === "resuming" && share.pending.length === 0)) return;
  boot.hidden = true;
  pageBox.hidden = false;
}

let links: Record<string, LinkState> = {};
let share: Sharing = { states: {}, paused: false, pending: [] };

const approvalsBox = byId<HTMLElement>("approvals");
const sharingBox = byId<HTMLElement>("sharing");
const sharingText = byId<HTMLDivElement>("sharing-state");
const sharingToggle = byId<HTMLButtonElement>("sharing-toggle");

function renderSharing(next: Sharing) {
  share = next;
  showWhenReady();
  const on = Object.values(next.states).filter((state) => state.enabled).length;
  sharingBox.hidden = on === 0;
  sharingText.textContent = next.paused ? t("sharing.paused") : t("sharing.on", { count: on });
  sharingToggle.textContent = next.paused ? t("sharing.resume") : t("sharing.pause");

  approvalsBox.hidden = next.pending.length === 0;
  approvalsBox.replaceChildren(
    ...next.pending.map((item) => {
      const card = document.createElement("div");
      card.className = "approval";
      const title = document.createElement("div");
      title.className = "name";
      const wants =
        item.method === "run"
          ? "sharing.wantsRun"
          : item.method === "connect"
            ? "sharing.wantsConnect"
            : "sharing.wantsList";
      title.textContent = t(wants, { bot: item.bot, server: item.serverName });
      const what = document.createElement("pre");
      what.textContent = item.detail;
      card.append(title, what);
      if (item.guarded.length) {
        const warning = document.createElement("div");
        warning.className = "origin error";
        warning.textContent = t("sharing.guarded", { words: item.guarded.join(", ") });
        card.append(warning);
      }
      const buttons = document.createElement("div");
      buttons.className = "row";
      const choose = (label: string, decision: "once" | "always" | "deny", cls: string) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = cls;
        button.textContent = label;
        button.addEventListener(
          "click",
          () => void rpc.request.decideApproval({ id: item.id, decision }),
        );
        return button;
      };
      buttons.append(
        choose(t("sharing.allowOnce"), "once", "primary"),
        ...(item.guarded.length
          ? []
          : [
              choose(
                item.method === "connect"
                  ? t("sharing.alwaysSite", { site: item.detail })
                  : t("sharing.always", { bot: item.bot }),
                "always",
                "",
              ),
            ]),
        choose(t("sharing.deny"), "deny", "quiet"),
      );
      card.append(buttons);
      return card;
    }),
  );
}

sharingToggle.addEventListener("click", async () => {
  await rpc.request.setSharingPaused({ paused: !share.paused });
  renderSharing(await rpc.request.sharing({}));
});
let lastServers: ServerEntry[] = [];

const linkProblems = {
  DISCOVERY_FAILED: "signInProblem.DISCOVERY_FAILED",
  DENIED: "signInProblem.DENIED",
  STATE_MISMATCH: "signInProblem.STATE_MISMATCH",
  TIMEOUT: "signInProblem.TIMEOUT",
  EXCHANGE_FAILED: "signInProblem.EXCHANGE_FAILED",
  REFRESH_FAILED: "signInProblem.REFRESH_FAILED",
  NO_REFRESH: "signInProblem.NO_REFRESH",
  NOT_REMOTE: "signInProblem.NOT_REMOTE",
  UNKNOWN: "signInProblem.UNKNOWN",
} as const satisfies Record<Exclude<ConnectResult, { status: "connected" }>["error"], string>;

function linkText(state: LinkState | undefined): string {
  if (!state || state.status === "disconnected") return "";
  if (state.status === "signin-needed") return t("link.signInNeeded");
  // Only an app that runs a server of its own has one to link: in client mode "signed in" is all there is to say.
  if (localNow === null) return t("link.signedIn");
  return state.localLinked ? t("link.linked") : t("link.waiting");
}

const newest = (a: ServerEntry, b: ServerEntry) =>
  (b.lastOpenedAt ?? "").localeCompare(a.lastOpenedAt ?? "") || a.name.localeCompare(b.name);

function row(server: ServerEntry): HTMLLIElement {
  const item = document.createElement("li");
  const info = document.createElement("div");
  info.className = "info";
  const name = document.createElement("div");
  name.className = "name";
  name.textContent = server.name;
  const origin = document.createElement("div");
  origin.className = "origin";
  origin.textContent = server.webOrigin;
  info.append(name, origin);
  const linkLine = document.createElement("div");
  linkLine.className = "origin";
  linkLine.textContent = linkText(links[server.id]);
  linkLine.hidden = !linkLine.textContent;
  if (server.kind === "remote") info.append(linkLine);

  const open = document.createElement("button");
  open.className = "primary";
  open.type = "button";
  open.textContent = t("server.open");
  open.addEventListener("click", () => void rpc.request.openServer({ id: server.id }));

  const remove = document.createElement("button");
  remove.className = "quiet";
  remove.type = "button";
  remove.textContent = t("server.remove");
  let armed: ReturnType<typeof setTimeout> | undefined;
  remove.addEventListener("click", () => {
    if (armed === undefined) {
      remove.textContent = t("server.confirmRemove");
      armed = setTimeout(() => {
        armed = undefined;
        remove.textContent = t("server.remove");
      }, 4_000);
      return;
    }
    clearTimeout(armed);
    void rpc.request.removeServer({ id: server.id });
  });

  const connected = links[server.id] && links[server.id]!.status !== "disconnected";
  const link = document.createElement("button");
  link.className = "quiet";
  link.type = "button";
  link.textContent = !connected
    ? t("server.connect")
    : links[server.id]!.status === "signin-needed"
      ? t("server.signInAgain")
      : t("server.disconnect");
  link.addEventListener("click", async () => {
    link.disabled = true;
    try {
      if (connected && links[server.id]!.status === "connected") {
        await rpc.request.disconnectRemote({ id: server.id });
      } else {
        say(t("server.finishSignIn"));
        const result = await rpc.request.connectRemote({ id: server.id });
        say(
          result.status === "connected"
            ? t("server.signedIn", { server: server.name })
            : t(linkProblems[result.error]),
          result.status === "connected" ? "info" : "error",
        );
      }
      links = await rpc.request.linkStates({});
      render(lastServers);
    } finally {
      link.disabled = false;
    }
  });

  const sharingOn = share.states[server.id]?.enabled === true;
  const shareButton = document.createElement("button");
  shareButton.className = "quiet";
  shareButton.type = "button";
  shareButton.textContent = sharingOn ? t("server.stopSharing") : t("server.share");
  shareButton.addEventListener("click", async () => {
    shareButton.disabled = true;
    try {
      const done = await rpc.request.shareComputer({ id: server.id, on: !sharingOn });
      if (!done) say(t("server.shareRefused"), "error");
      else if (!sharingOn) say(t("server.shared", { server: server.name }));
      renderSharing(await rpc.request.sharing({}));
      render(lastServers);
    } finally {
      shareButton.disabled = false;
    }
  });
  // The person's other devices (a phone) answering what waits here: a separate choice, off until they make it.
  const ownerOn = share.states[server.id]?.ownerAccess === true;
  const ownerButton = document.createElement("button");
  ownerButton.className = "quiet";
  ownerButton.type = "button";
  ownerButton.textContent = ownerOn ? t("server.ownerOff") : t("server.ownerOn");
  ownerButton.addEventListener("click", async () => {
    ownerButton.disabled = true;
    try {
      const done = await rpc.request.setOwnerAccess({ id: server.id, on: !ownerOn });
      if (!done) say(t("server.ownerRefused"), "error");
      else if (!ownerOn) say(t("server.ownerAllowed", { server: server.name }));
      renderSharing(await rpc.request.sharing({}));
      render(lastServers);
    } finally {
      ownerButton.disabled = false;
    }
  });
  // The server's bots running their engine on this computer: its own choice, off until they make it.
  const botsOn = share.states[server.id]?.botRuns === true;
  const botsButton = document.createElement("button");
  botsButton.className = "quiet";
  botsButton.type = "button";
  botsButton.textContent = botsOn ? t("server.botsOff") : t("server.botsOn");
  botsButton.addEventListener("click", async () => {
    botsButton.disabled = true;
    try {
      const done = await rpc.request.setBotRuns({ id: server.id, on: !botsOn });
      if (!done) say(t("server.ownerRefused"), "error");
      else if (!botsOn) say(t("server.botsAllowed", { server: server.name }));
      renderSharing(await rpc.request.sharing({}));
      render(lastServers);
    } finally {
      botsButton.disabled = false;
    }
  });
  const signedIn = links[server.id]?.status === "connected";

  // The buttons sit together and wrap under the text when the window is narrow, so none is ever cut off.
  const actions = document.createElement("div");
  actions.className = "actions";
  actions.append(
    open,
    ...(server.kind === "remote" ? [link] : []),
    ...(server.kind === "remote" && (signedIn || sharingOn) ? [shareButton] : []),
    ...(server.kind === "remote" && sharingOn ? [ownerButton, botsButton] : []),
    remove,
  );
  item.append(info, actions);
  return item;
}

let localEntry: ServerEntry | undefined;
let localNow: LocalState | null = null;

const localCard = byId<HTMLElement>("local");
const localText = byId<HTMLDivElement>("local-state");
const localOpen = byId<HTMLButtonElement>("local-open");
const localToggle = byId<HTMLButtonElement>("local-toggle");
const localLog = byId<HTMLButtonElement>("local-log");

const localProblems = {
  START_TIMEOUT: "local.startTimeout",
  CRASHED: "local.crashed",
} as const;

function renderLocal(state: LocalState | null) {
  localNow = state;
  localCard.hidden = state === null;
  if (!state) return;
  const problem = localProblems[state.error as keyof typeof localProblems];
  const text: Record<LocalState["status"], string> = {
    stopped: t("local.stopped"),
    starting: t("local.starting"),
    running: state.origin ? t("local.runningAt", { origin: state.origin }) : t("local.running"),
    failed: state.error?.startsWith("MISSING_")
      ? t("local.noServer")
      : t(problem ?? "local.couldNotStart"),
  };
  localText.textContent = text[state.status];
  localText.className = state.status === "failed" ? "origin error" : "origin";
  localOpen.disabled = state.status !== "running" || !localEntry;
  const active = state.status === "starting" || state.status === "running";
  localToggle.textContent = active
    ? t("local.stop")
    : state.status === "failed"
      ? t("local.tryAgain")
      : t("local.start");
}

const welcome = byId<HTMLElement>("welcome");
const modeBar = byId<HTMLElement>("mode");
const modeText = byId<HTMLSpanElement>("mode-text");
const modeSwitch = byId<HTMLButtonElement>("mode-switch");
const welcomeClient = byId<HTMLButtonElement>("welcome-client");
const welcomeLocal = byId<HTMLButtonElement>("welcome-local");
let modeNow: ModeState = { mode: null, canRunLocal: false };

/** Before the person has chosen how to use the app, only the choice is shown; after, the list and the address form are. */
function renderMode(next: ModeState) {
  modeNow = next;
  const chosen = next.mode !== null;
  welcome.hidden = chosen;
  welcomeLocal.hidden = !next.canRunLocal;
  form.hidden = !chosen;
  list.hidden = !chosen;
  empty.hidden = !chosen || lastServers.length > 0;
  modeBar.hidden = !chosen;
  if (!chosen) return;
  modeText.textContent = t(next.mode === "local" ? "mode.local" : "mode.client");
  modeSwitch.textContent = t(next.mode === "local" ? "mode.toClient" : "mode.toLocal");
  // A build that cannot run a server has nothing to switch to.
  modeSwitch.hidden = next.mode === "client" && !next.canRunLocal;
}
async function choose(mode: "client" | "local", button: HTMLButtonElement) {
  button.disabled = true;
  try {
    renderMode(await rpc.request.setMode({ mode }));
    renderLocal(await rpc.request.localState({}));
    render(await rpc.request.listServers({}));
  } finally {
    button.disabled = false;
  }
}
welcomeClient.addEventListener("click", () => void choose("client", welcomeClient));
welcomeLocal.addEventListener("click", () => void choose("local", welcomeLocal));
modeSwitch.addEventListener(
  "click",
  () => void choose(modeNow.mode === "local" ? "client" : "local", modeSwitch),
);

function render(servers: ServerEntry[]) {
  lastServers = servers;
  localEntry = servers.find((server) => server.kind === "local");
  const others = servers.filter((server) => server.kind !== "local");
  list.replaceChildren(...[...others].sort(newest).map(row));
  empty.hidden = modeNow.mode === null || servers.length > 0;
  renderLocal(localNow);
}

localOpen.addEventListener("click", () => {
  if (localEntry) void rpc.request.openServer({ id: localEntry.id });
});
localToggle.addEventListener("click", async () => {
  const active = localNow?.status === "starting" || localNow?.status === "running";
  localToggle.disabled = true;
  try {
    renderLocal(active ? await rpc.request.stopLocal({}) : await rpc.request.startLocal({}));
  } finally {
    localToggle.disabled = false;
  }
});
localLog.addEventListener("click", () => void rpc.request.showLocalLog({}));

// Electrobun cuts a request off after one second by default. Signing in waits for the person (up to five minutes), the first start of this
// computer's server takes a minute and pairing a computer talks to the server, so none of them fits in a second: a cut request made the
// page say "Finish signing in" for ever after the sign-in had worked.
const RPC_REQUEST_TIMEOUT_MS = 6 * 60_000;
const rpc = Electroview.defineRPC<LauncherRpc>({
  maxRequestTime: RPC_REQUEST_TIMEOUT_MS,
  handlers: {
    requests: {},
    messages: {
      serversChanged: render,
      localChanged: renderLocal,
      sharingChanged: renderSharing,
      startupChanged: (next) => {
        startup = next;
        showWhenReady();
      },
      linksChanged: (next) => {
        links = next;
        render(lastServers);
      },
      // A zetta://add link: fill the field, never add on its own. The person checks the address and presses the button.
      promptAdd: (value) => {
        address.value = value;
        address.focus();
        say(t("server.checkAddress", { address: value }));
      },
    },
  },
});
new Electroview({ rpc });

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const value = address.value.trim();
  if (!value) return;
  const button = form.querySelector("button")!;
  button.disabled = true;
  say(t("server.checking"));
  try {
    const result = await rpc.request.addServer({ address: value });
    if (result.status === "added") {
      address.value = "";
      const shared = result.sharesCookiesWith;
      say(
        shared.length
          ? t("server.addedShared", {
              server: result.server.name,
              others: shared.join(", "),
            })
          : t("server.added", { server: result.server.name }),
      );
    } else {
      say(t(problems[result.status]), "error");
    }
  } catch {
    say(t("server.failed"), "error");
  } finally {
    button.disabled = false;
  }
});

void Promise.all([
  rpc.request.linkStates({}).then((states) => {
    links = states;
  }),
  rpc.request.sharing({}).then(renderSharing),
  rpc.request.listServers({}).then(render),
  rpc.request.localState({}).then(renderLocal),
  rpc.request.mode({}).then(renderMode),
  rpc.request.startup({}).then((next) => {
    startup = next;
  }),
]).finally(() => {
  // Drawn again now that every answer is in: a row shows its server's link and sharing too.
  render(lastServers);
  loaded = true;
  showWhenReady();
});
