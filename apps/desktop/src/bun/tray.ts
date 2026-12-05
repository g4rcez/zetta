import { Tray } from "electrobun/bun";
import { t } from "../i18n";
import type { ServerEntry } from "./registry";

type TrayActions = {
  openLauncher(): void;
  openServer(id: string): void;
  quit(): void;
  /** Stops or resumes letting remote servers' bots use this computer. Only offered while something is shared. */
  togglePause?(): void;
};

/** The tray (menu bar on macOS) icon: the servers, the launcher, Quit. Closing every window leaves the app running here. */
export function createTray(actions: TrayActions) {
  const tray = new Tray({
    title: "",
    image: "views://assets/tray.png",
    template: false,
    width: 18,
    height: 18,
  });

  tray.on("tray-clicked", (event) => {
    const action = (event as { data?: { action?: string; data?: { id?: string } } }).data;
    if (!action) return;
    if (action.action === "launcher") actions.openLauncher();
    else if (action.action === "quit") actions.quit();
    else if (action.action === "pause") actions.togglePause?.();
    else if (action.action === "server" && action.data?.id) actions.openServer(action.data.id);
  });

  let servers: ServerEntry[] = [];
  let sharing: { active: boolean; paused: boolean } = { active: false, paused: false };

  const render = () =>
    tray.setMenu([
      ...servers.map((server) => ({
        type: "normal" as const,
        // The server this app runs is stored under an English name; it reads in the language of the menu.
        label: server.kind === "local" ? t("local.title") : server.name,
        action: "server",
        data: { id: server.id },
      })),
      ...(servers.length ? [{ type: "divider" as const }] : []),
      { type: "normal" as const, label: t("tray.servers"), action: "launcher" },
      ...(sharing.active
        ? [
            {
              type: "normal" as const,
              label: sharing.paused ? t("tray.resume") : t("tray.pause"),
              action: "pause",
            },
          ]
        : []),
      { type: "divider" as const },
      { type: "normal" as const, label: t("tray.quit"), action: "quit" },
    ]);

  return {
    setServers(next: ServerEntry[]) {
      servers = next;
      render();
    },
    /** `active`: a remote server's bots may use this computer. `paused`: they may not, for now. */
    setSharing(next: { active: boolean; paused: boolean }) {
      sharing = next;
      render();
    },
  };
}
