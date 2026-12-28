import { appendFileSync } from "node:fs";
import { join } from "node:path";
import Electrobun, { ApplicationMenu, BrowserView, Updater, Utils } from "electrobun/bun";
import type { LauncherRpc, ModeState, Startup } from "../shared/launcher-rpc";
import { setLanguage, t } from "../i18n";
import { discoverServer } from "@zetta/core/server-discovery";
import { attachLocalServer, localServerEnabled, type LocalAttachment } from "./local";
import { createPreferences, type Mode } from "./preferences";
import { createApprovals } from "./companion/approvals";
import { createCompanion } from "./companion/client";
import { createGrants } from "./companion/policy";
import { createEngineRunner } from "./companion/engine";
import { createScreenCapture } from "./companion/screen";
import { createSiteGrants, createUsage } from "./companion/sites";
import { createTunnels } from "./companion/tunnel";
import { createRegistry, sharesCookiesWith } from "./registry";
import { createRemoteLink } from "./remote-link";
import { createSecretBox, macKeychain } from "./secret-box";
import { createTokenStore } from "./token-store";
import { systemLanguage } from "./system-language";
import { acquireInstanceLock } from "./single-instance";
import { createTray } from "./tray";
import { applicationMenu, MENU_ACTIONS, menuAction } from "./menu";
import { createWindows } from "./windows";

// Before anything that shows text: the tray, the menus and the sign-in page.
setLanguage(systemLanguage());

const DEV_SERVER_PORT = 3000;
// The web dev server runs on HTTPS (self-signed, or the ZETTA_TLS_CERT/KEY pair of apps/web/.env); HTTP is the fallback for a custom setup.
const DEV_SERVER_ORIGINS = [
  `https://localhost:${DEV_SERVER_PORT}`,
  `http://localhost:${DEV_SERVER_PORT}`,
];

// One app per user: a second launch hands its arguments to this one and exits.
let focusRunning: () => void = () => {};
const lock = await acquireInstanceLock(
  join(Utils.paths.userData, "run"),
  process.argv.slice(2),
  () => focusRunning(),
);
if (!lock) process.exit(0);
process.on("exit", () => lock.release());

const registry = createRegistry(join(Utils.paths.userData, "servers.json"));
const prefs = createPreferences(join(Utils.paths.userData, "prefs.json"));

/**
 * How the app is used. The person's choice; before they made one (an app from before there was a choice), what it was doing: a server of
 * its own means `local`, remote servers only means `client`. With neither there is nothing to infer and the launcher asks.
 */
function currentMode(): Mode | undefined {
  const chosen = prefs.mode();
  if (chosen) return chosen;
  const rows = registry.list();
  if (rows.some((row) => row.kind === "local")) return "local";
  if (rows.some((row) => row.kind === "remote")) return "client";
  return undefined;
}

/** In the dev channel, the repository's web dev server is a server too (it proxies /api, so web and API share the origin). */
async function addDevServer() {
  if ((await Updater.localInfo.channel()) !== "dev") return;
  for (const origin of DEV_SERVER_ORIGINS) {
    try {
      // Only a liveness probe: Bun does not read the macOS keychain, so the local mkcert CA is unknown to it. The webview trusts it.
      await fetch(origin, { method: "HEAD", tls: { rejectUnauthorized: false } });
      registry.add({ name: t("app.devServer"), kind: "dev", webOrigin: origin, apiOrigin: origin });
      return;
    } catch {}
  }
  console.log("Web dev server not running. Run dev:hmr for live reload.");
}
await addDevServer();

let startup: Startup = "ready";
const launcherRpc = BrowserView.defineRPC<LauncherRpc>({
  handlers: {
    requests: {
      listServers: () => registry.list(),
      addServer: async ({ address }) => {
        const found = await discoverServer(address);
        if (found.status !== "found") return found;
        const server = registry.add({
          kind: "remote",
          webOrigin: found.meta.webOrigin,
          apiOrigin: found.meta.apiOrigin,
        });
        servers.changed();
        return {
          status: "added",
          server,
          sharesCookiesWith: sharesCookiesWith(registry.list(), server).map((other) => other.name),
        };
      },
      openServer: ({ id }) =>
        windows.openServer(id, id === local?.entry()?.id ? local.openPath() : undefined),
      startup: () => startup,
      mode: () => modeState(),
      setMode: async ({ mode }) => {
        if (mode === "local") {
          // A build or a run without a server of its own cannot be switched to it; the choice stays what it was.
          const attached = attachLocal();
          if (!attached) return modeState();
          prefs.setMode("local");
          const state = await attached.server.start();
          const entry = attached.entry();
          if (state.status === "running" && entry)
            windows.openServer(entry.id, attached.openPath());
        } else {
          prefs.setMode("client");
          await detachLocal();
        }
        return modeState();
      },
      localState: () => local?.server.state ?? null,
      startLocal: async () => (local ? await local.server.start() : null),
      stopLocal: async () => {
        if (!local) return null;
        await local.server.stop();
        return local.server.state;
      },
      linkStates: () => remoteLink.states(),
      connectRemote: ({ id }) => remoteLink.connect(id),
      disconnectRemote: async ({ id }) => {
        // Signing out of a server ends what its bots may do on this computer.
        companion.forget(id);
        return remoteLink.disconnect(id);
      },
      sharing: () => sharing(),
      shareComputer: async ({ id, on }) => {
        if (!on) return (companion.disable(id), true);
        return companion.enable(id);
      },
      setOwnerAccess: ({ id, on }) => companion.setOwnerAccess(id, on),
      setBotRuns: ({ id, on }) => companion.setBotRuns(id, on),
      decideApproval: ({ id, decision }) => approvals.decide(id, decision),
      setSharingPaused: ({ paused }) => (companion.setPaused(paused), true),
      showLocalLog: () => {
        if (!local) return false;
        Utils.showItemInFolder(local.server.state.logFile);
        return true;
      },
      removeServer: ({ id }) => {
        // The server this app runs is not on the list to remove: it is stopped from the launcher.
        if (registry.get(id)?.kind === "local") return false;
        windows.closeServer(id);
        const removed = registry.remove(id);
        if (removed) servers.changed();
        return removed;
      },
    },
    messages: {},
  },
});

/** The server this app runs on this computer (null in `client` mode, and when this build or run cannot have one). */
let local: LocalAttachment | null = null;
/** `local` as it is now: it is assigned inside functions, so reading it at the top level through this keeps its type. */
const currentLocal = (): LocalAttachment | null => local;
function attachLocal(): LocalAttachment | null {
  local ??= attachLocalServer({
    registry,
    changed: (state) => {
      servers.changed();
      // A server that just came up has none of the remote tokens: hand them over.
      if (state.status === "running") {
        remoteLink.localRestarted();
        void remoteLink.tick();
      }
      try {
        launcherRpc.send.localChanged(state);
      } catch {
        // The launcher window is not open: it reads the state when it opens.
      }
    },
  });
  return local;
}
/** Switching to `client`: the server stops and leaves the list. Its data stays where it is, for the day the person switches back. */
async function detachLocal() {
  const attached = local;
  if (!attached) return;
  local = null;
  const entry = attached.entry();
  await attached.server.stop();
  if (entry) {
    windows.closeServer(entry.id);
    registry.remove(entry.id);
  }
  servers.changed();
}
function modeState(): ModeState {
  return { mode: currentMode() ?? null, canRunLocal: localServerEnabled() };
}

// On macOS the file is sealed with a key kept in the Keychain; elsewhere (or if the Keychain refuses) it stays a private plain file.
const tokenStore = createTokenStore(
  join(Utils.paths.userData, "remote-tokens.json"),
  undefined,
  process.platform === "darwin" && !process.env.ZETTA_DESKTOP_NO_KEYCHAIN
    ? createSecretBox(macKeychain())
    : null,
);

/** Signs in to remote servers and lets this computer's own server use them (see remote-link.ts). */
const remoteLink = createRemoteLink({
  registry,
  tokens: tokenStore,
  // `ZETTA_DESKTOP_OPEN_LOG` (tests only): the sign-in address is appended to that file instead of opening a browser.
  open: (url) =>
    process.env.ZETTA_DESKTOP_OPEN_LOG
      ? appendFileSync(process.env.ZETTA_DESKTOP_OPEN_LOG, `${url}\n`)
      : Utils.openExternal(url),
  clientId: process.env.ZETTA_DESKTOP_CLIENT_ID?.trim() || undefined,
  local: () => {
    const state = local?.server.state;
    const token = local?.server.linkToken;
    return state?.status === "running" && state.origin && token
      ? { origin: state.origin, token }
      : null;
  },
  onChange: () => {
    try {
      launcherRpc.send.linksChanged(remoteLink.states());
    } catch {
      // The launcher window is not open: it reads the states when it opens.
    }
  },
});
remoteLink.start();

/** Lets remote servers' bots work on this computer, with the person here in charge (see companion/). */
const sharing = () => ({
  states: companion.states(),
  paused: companion.paused,
  pending: approvals.list(),
});
const tellLauncher = () => {
  try {
    launcherRpc.send.sharingChanged(sharing());
  } catch {
    // The launcher window is not open: it reads the state when it opens.
  }
  tray.setSharing({
    active: Object.values(companion.states()).some((s) => s.enabled),
    paused: companion.paused,
  });
};
const approvals = createApprovals({ onChange: tellLauncher });
const siteGrants = createSiteGrants(join(Utils.paths.userData, "companion-sites.json"));
const usage = createUsage(join(Utils.paths.userData, "companion-usage.json"));
const companion = createCompanion({
  registry,
  tokens: tokenStore,
  grants: createGrants(join(Utils.paths.userData, "companion-grants.json")),
  approvals,
  sites: siteGrants,
  tunnels: createTunnels({
    grants: siteGrants,
    usage,
    approvals,
    serverName: (id) => registry.get(id)?.name ?? "A Zetta server",
    attention: () => windows.showLauncher(),
  }),
  // macOS only: the person's other devices can see this screen while the switch for them is on.
  screen: createScreenCapture(),
  // The bots of a server may run Claude Code here, in a folder of their own under the app's data, once the person turns that on.
  engine: createEngineRunner({ root: join(Utils.paths.userData, "bots") }),
  accessToken: (id) => remoteLink.freshAccessToken(id),
  // A request waits for the person: bring the launcher forward, where the question is.
  attention: () => windows.showLauncher(),
  onChange: tellLauncher,
});

const windows = createWindows({ registry, launcherRpc });
/** Quit from the tray or from Cmd+Q: the same sequence. */
const quitApp = () => {
  companion.stop();
  windows.beginQuit();
  lock.release();
  // The server (and the Postgres inside it) stops first; the app quits when it has, or after a few seconds.
  if (local) void local.server.stop().finally(() => Utils.quit());
  else Utils.quit();
};
const tray = createTray({
  openLauncher: () => windows.showLauncher(),
  openServer: (id) => windows.openServer(id),
  togglePause: () => companion.setPaused(!companion.paused),
  quit: quitApp,
});

/** The list changed: the tray menu and the launcher page show the new one. */
const servers = {
  changed() {
    tray.setServers(registry.list());
    try {
      launcherRpc.send.serversChanged(registry.list());
    } catch {
      // The launcher window is not open: it reads the list when it opens.
    }
  },
};
servers.changed();
companion.start();

focusRunning = () => windows.focusAny();
Electrobun.events.on("reopen", () => windows.focusAny());
Electrobun.events.on("before-quit", () => {
  windows.beginQuit();
  lock.release();
  if (local) void local.server.stop();
});

// macOS only: a shortcut (Cmd+C, Cmd+Q, Cmd+W ...) exists only as a key of a menu item, so the app spells out every standard one
// (src/bun/menu.ts). Elsewhere the web pages and the system handle their own keys.
if (process.platform === "darwin") {
  ApplicationMenu.setApplicationMenu(applicationMenu((key) => String(t(key as never))));
  ApplicationMenu.on("application-menu-clicked", (event) => {
    const action = menuAction(event);
    if (action === MENU_ACTIONS.quit) quitApp();
    else if (action === MENU_ACTIONS.servers) windows.showLauncher();
  });
}

// What the app does with a server of its own follows the person's choice. `client` leaves no server of this computer on the list.
const mode = currentMode();
if (mode === "local") attachLocal();
else if (mode === "client") dropLocalEntry();
/** A server of this computer left on the list by an earlier run is not a server any more. */
function dropLocalEntry() {
  const stale = registry.list().find((row) => row.kind === "local");
  if (stale) registry.remove(stale.id);
}

// Open where the person left off: the most recently opened server, or the only one. With none, the launcher asks for an address.
const known = registry
  .list()
  .sort((a, b) => (b.lastOpenedAt ?? "").localeCompare(a.lastOpenedAt ?? ""));
const first = known[0];
const resumes = Boolean(first && (first.lastOpenedAt || known.length === 1));
// A local server entry is opened below, when the server answers; opening its address now would show an error page. Until then the launcher
// window holds the splash.
const resumesLocal = resumes && Boolean(currentLocal()) && first?.kind === "local";
if (resumes && !resumesLocal && first) windows.openServer(first.id);
else {
  if (resumesLocal) startup = "resuming";
  windows.showLauncher();
}
/** The wait is over: the launcher, behind the server's window or in front with the reason, is its ordinary page again. */
function startupDone() {
  if (startup === "ready") return;
  startup = "ready";
  try {
    launcherRpc.send.startupChanged(startup);
  } catch {
    // The launcher page is not there yet: it asks when it loads.
  }
}

// The local server starts in the background; its window opens when it answers, if it is where the person left off (or is the first run).
const startedLocal = currentLocal();
if (startedLocal) {
  const attached = startedLocal;
  const lastWasLocal = first?.kind === "local" && Boolean(first.lastOpenedAt);
  const fresh = known.length === 0;
  void attached.server
    .start()
    .then((state) => {
      const entry = attached.entry();
      if (state.status !== "running" || !entry) {
        windows.showLauncher();
        return;
      }
      if (lastWasLocal || fresh || !entry.lastOpenedAt)
        windows.openServer(entry.id, attached.openPath());
      // Unless a question for the person came up on it meanwhile.
      if (startup === "resuming" && approvals.list().length === 0) windows.hideLauncher();
    })
    .finally(startupDone);
}

console.log("Zetta desktop started.");
