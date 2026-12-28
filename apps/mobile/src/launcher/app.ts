import { resolveLanguage } from "@zetta/core/language";
import type { ParseKeys } from "i18next";
import { addressToOrigin, discoverServer, type FetchLike } from "@zetta/core/server-discovery";
import { setLanguage, t } from "../i18n";
import { pairAddress, parsePairLink } from "../pair-link";
import {
  createRegistry,
  isSecureOrigin,
  lastOpened,
  sharesCookiesWith,
  type ServerEntry,
} from "../registry";
import type { Biometry, ZettaShell } from "../shell";

type Key = ParseKeys;
/** A message named by the page itself (`data-i18n`); the i18n test checks every such name exists. */
const word = (key: string) => String(t(key as never));

/** What the launcher needs from outside: the native side, the page, and how to leave for a server. Tests give fakes. */
export type LauncherDeps = {
  shell: ZettaShell;
  document: Document;
  languages: readonly string[];
  /** Lives as long as the app's process: empty again each time the app starts. */
  session: Pick<Storage, "getItem" | "setItem">;
  go(url: string): void;
  /** Gives up on the server `go` is still waiting for. */
  stay(): void;
  /** How long a server may take before the splash offers the list instead. */
  patienceMs?: number;
};

const STARTED = "zetta.started";
const PATIENCE_MS = 6_000;

const LOCK_TEXT: Record<Exclude<Biometry, "none">, Key> = {
  face: "lock.face",
  fingerprint: "lock.fingerprint",
  passcode: "lock.passcode",
};

/** The launcher asks a server who it is through the native side: a page inside the app cannot read another site's answer itself. */
export const shellFetch =
  (shell: ZettaShell): FetchLike =>
  async (url) => {
    const { status, body } = await shell.getJson({ url });
    return { ok: status >= 200 && status < 300, json: async () => JSON.parse(body) as unknown };
  };

/**
 * The page starts as the splash (index.html) and shows its list only once it knows the person stays here: when it goes back into a
 * server, the splash is all they see until that server's page takes over.
 */
export async function startLauncher({
  shell,
  document,
  languages,
  session,
  go,
  stay,
  patienceMs = PATIENCE_MS,
}: LauncherDeps) {
  // Only the first launcher of a start goes back into a server. After that the person came here themselves (Servers, or swiping back).
  const starting = session.getItem(STARTED) === null;
  session.setItem(STARTED, "1");
  const language = resolveLanguage(null, languages);
  setLanguage(language);
  document.documentElement.lang = language;
  for (const el of document.querySelectorAll<HTMLElement>("[data-i18n]"))
    el.textContent = word(el.dataset.i18n!);
  for (const el of document.querySelectorAll<HTMLInputElement>("[data-i18n-placeholder]"))
    el.placeholder = word(el.dataset.i18nPlaceholder!);

  const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const list = $<HTMLUListElement>("servers");
  const note = $<HTMLParagraphElement>("note");
  const say = (text: string, kind: "info" | "error" = "info") => {
    note.textContent = text;
    note.dataset.kind = kind;
  };

  const registry = await createRegistry({
    read: async () => (await shell.loadServers()).json,
    write: (json, origins) => shell.saveServers({ json, origins }),
  });

  const window = document.defaultView!;
  const boot = $("boot");
  const slow = $("boot-slow");
  let leaving = false;
  let patience: ReturnType<typeof setTimeout> | undefined;
  /** Two frames on, what was just shown is on the screen. Only looks depend on the answer, so a refusal changes nothing. */
  const tellShown = (view: "splash" | "list") =>
    window.requestAnimationFrame(() =>
      window.requestAnimationFrame(() => void shell.shown({ view }).catch(() => undefined)),
    );
  const showList = () => {
    clearTimeout(patience);
    leaving = false;
    render();
    boot.hidden = true;
    $("page").hidden = false;
    tellShown("list");
  };
  const leaveFor = (entry: ServerEntry, address: string) => {
    leaving = true;
    slow.hidden = true;
    $("page").hidden = true;
    boot.hidden = false;
    patience = setTimeout(() => {
      $("boot-text").textContent = t("boot.slow", { server: entry.name });
      slow.hidden = false;
    }, patienceMs);
    tellShown("splash");
    go(address);
  };
  $("boot-servers").addEventListener("click", () => {
    stay();
    showList();
  });
  // Swiping back brings this page as it was left, which is the splash.
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) showList();
  });

  // While something shared waits, opening a server goes to its share page.
  let sharing = false;
  const open = async (
    entry: ServerEntry,
    address = `${entry.webOrigin}/${sharing ? "share" : ""}`,
  ) => {
    await registry.touch(entry.id);
    // The person picked this server for what they shared: from now its page may take it, and no other.
    if (sharing) await shell.giveShare({ origin: entry.webOrigin });
    leaveFor(entry, address);
  };

  const render = () => {
    const servers = registry
      .list()
      .sort((a, b) => (b.lastOpenedAt ?? "").localeCompare(a.lastOpenedAt ?? ""));
    $("empty").hidden = servers.length > 0;
    list.replaceChildren(
      ...servers.map((entry) => {
        const item = document.createElement("li");
        const openButton = document.createElement("button");
        openButton.type = "button";
        openButton.className = "open";
        const name = document.createElement("span");
        name.className = "name";
        name.textContent = entry.name;
        const host = document.createElement("span");
        host.className = "host";
        host.textContent = new URL(entry.webOrigin).host;
        openButton.append(name, host);
        openButton.addEventListener("click", () => void open(entry));

        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "remove";
        remove.textContent = t("server.remove");
        // The first tap arms it, the second removes: a list on a phone is easy to touch by accident.
        remove.addEventListener("click", () => {
          if (!remove.dataset.armed) {
            remove.dataset.armed = "true";
            remove.textContent = t("server.confirmRemove");
            return;
          }
          void registry.remove(entry.id).then(render);
        });
        item.append(openButton, remove);

        const others = sharesCookiesWith(servers, entry);
        if (others.length) {
          const warn = document.createElement("p");
          warn.className = "warn";
          warn.textContent = t("server.sharesCookies", {
            others: others.map((other) => other.name).join(", "),
          });
          item.append(warn);
        }
        return item;
      }),
    );
  };

  /** Checks an address and puts the server on the list. Returns it, or null after saying why not. */
  const add = async (input: string): Promise<ServerEntry | null> => {
    // A phone has no server of its own, so an address typed without a scheme is always https (the desktop app reads `localhost` as http).
    const typed = input.trim();
    const origin = addressToOrigin(
      /^[a-z][a-z0-9+.-]*:\/\//i.test(typed) || !typed ? typed : `https://${typed}`,
    );
    if (!origin) return (say(t("add.invalid"), "error"), null);
    if (!isSecureOrigin(origin)) return (say(t("add.notSecure"), "error"), null);
    say(t("add.checking", { address: new URL(origin).host }));
    const found = await discoverServer(origin, shellFetch(shell));
    if (found.status !== "found") {
      const why: Record<typeof found.status, Key> = {
        "invalid-address": "add.invalid",
        unreachable: "add.unreachable",
        "not-zetta": "add.notZetta",
        "newer-protocol": "add.newer",
      };
      return (say(word(why[found.status]), "error"), null);
    }
    try {
      // The answer's `name` is the product's ("zetta"), not this server's: the list names a server by its host.
      const entry = await registry.add({
        webOrigin: found.meta.webOrigin,
        apiOrigin: found.meta.apiOrigin,
      });
      render();
      say(t("add.added", { server: entry.name }));
      return entry;
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const key: Key =
        code === "NOT_SECURE" ? "add.notSecure" : code === "TOO_MANY" ? "add.tooMany" : "failed";
      return (say(word(key), "error"), null);
    }
  };

  $<HTMLFormElement>("add").addEventListener("submit", (event) => {
    event.preventDefault();
    const field = $<HTMLInputElement>("address");
    void add(field.value).then((entry) => {
      if (entry) field.value = "";
    });
  });

  $("scan").addEventListener("click", () => {
    void (async () => {
      let text: string | null;
      try {
        text = (await shell.scan()).text;
      } catch {
        return say(t("scan.noCamera"), "error");
      }
      if (text === null) return;
      const link = parsePairLink(text);
      if (!link) return say(t("scan.notPairing"), "error");
      // The code's own server is checked like a typed address before anything of it opens.
      const entry = registry.findByOrigin(link.origin) ?? (await add(link.origin));
      if (!entry) return;
      say(t("scan.opening", { server: entry.name }));
      await open(entry, pairAddress(entry.webOrigin, link.code));
    })().catch(() => say(t("failed"), "error"));
  });

  /** The lock switch, as this phone can offer it. */
  const showLock = async () => {
    const lock = $<HTMLInputElement>("lock");
    const settings = await shell.getSettings();
    if (settings.biometry === "none") {
      $("lock-none").hidden = false;
      return;
    }
    $("lock-row").hidden = false;
    $("lock-label").textContent = word(LOCK_TEXT[settings.biometry]);
    lock.checked = settings.lock === "biometric";
    lock.addEventListener("change", () => {
      const wanted = lock.checked ? "biometric" : "off";
      void shell.setLock({ lock: wanted }).then(
        ({ changed }) => {
          if (!changed) lock.checked = !lock.checked;
        },
        () => {
          lock.checked = !lock.checked;
        },
      );
    });
  };

  try {
    await showLock();

    // Something shared from another app waits here until the person picks the server it goes to.
    const { item } = await shell.pendingShare();
    if (item) {
      const files = item.files.length ? t("share.files", { count: item.files.length }) : "";
      $("share-text").textContent = [t("share.waiting"), item.text.slice(0, 120), files]
        .filter(Boolean)
        .join(" ");
      $("share").hidden = false;
      sharing = true;
      $("share-discard").addEventListener("click", () => {
        void shell.discardShare().then(() => {
          $("share").hidden = true;
          sharing = false;
        });
      });
    }

    // A tapped notification names its server and page: open it when that server is still on the list and the path is one of its own.
    const asked = await shell.takeOpenRequest();
    if (asked) {
      const entry = registry.findByOrigin(asked.origin);
      if (entry && asked.path.startsWith("/") && !asked.path.startsWith("//"))
        await open(entry, entry.webOrigin + asked.path);
    } else if (item && registry.list().length === 1) {
      await open(registry.list()[0]!);
    } else if (starting && !item) {
      // The app was closed (or the phone closed it): go back to where the person was, still signed in, not to this list.
      const last = lastOpened(registry.list());
      if (last) await open(last);
    }
  } finally {
    // Whatever went wrong above, the person is never left on the splash with nowhere to go.
    if (!leaving) showList();
  }

  return { add, registry };
}
