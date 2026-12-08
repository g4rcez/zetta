/**
 * The application menu on macOS. A shortcut such as Cmd+Q or Cmd+W exists only if a menu item carries it: Electrobun gives the editing
 * roles (copy, paste ...) their keys on its own, but not Quit, Hide, Close or full screen, so every standard command is spelled out here
 * with its key. The names in `MENU_ACTIONS` are what the menu sends back when an item that is not a role is chosen.
 */
export type MenuItem =
  | { type: "divider" }
  | {
      label: string;
      role?: string;
      action?: string;
      accelerator?: string;
      submenu?: MenuItem[];
    };

export const MENU_ACTIONS = { servers: "menu-servers", quit: "menu-quit" } as const;

type Text = (key: string) => string;

const divider: MenuItem = { type: "divider" };

/** The menu bar of the app, in the language of `t` (keys under `menu.` and the tray's `servers` and `quit`). */
export function applicationMenu(t: Text): MenuItem[] {
  return [
    {
      label: t("menu.app"),
      submenu: [
        { label: t("tray.servers"), action: MENU_ACTIONS.servers, accelerator: "Command+," },
        divider,
        { label: t("menu.hide"), role: "hide", accelerator: "Command+H" },
        { label: t("menu.hideOthers"), role: "hideOthers", accelerator: "Command+Alt+H" },
        { label: t("menu.showAll"), role: "showAll" },
        divider,
        { label: t("tray.quit"), action: MENU_ACTIONS.quit, accelerator: "Command+Q" },
      ],
    },
    {
      label: t("menu.edit"),
      submenu: [
        { label: t("menu.undo"), role: "undo", accelerator: "Command+Z" },
        { label: t("menu.redo"), role: "redo", accelerator: "Command+Shift+Z" },
        divider,
        { label: t("menu.cut"), role: "cut", accelerator: "Command+X" },
        { label: t("menu.copy"), role: "copy", accelerator: "Command+C" },
        { label: t("menu.paste"), role: "paste", accelerator: "Command+V" },
        {
          label: t("menu.pasteAndMatchStyle"),
          role: "pasteAndMatchStyle",
          accelerator: "Command+Alt+Shift+V",
        },
        { label: t("menu.selectAll"), role: "selectAll", accelerator: "Command+A" },
      ],
    },
    {
      label: t("menu.view"),
      submenu: [
        {
          label: t("menu.toggleFullScreen"),
          role: "toggleFullScreen",
          accelerator: "Control+Command+F",
        },
      ],
    },
    {
      label: t("menu.window"),
      submenu: [
        { label: t("menu.minimize"), role: "minimize", accelerator: "Command+M" },
        { label: t("menu.zoom"), role: "zoom" },
        { label: t("menu.close"), role: "close", accelerator: "Command+W" },
        divider,
        {
          label: t("menu.cycleThroughWindows"),
          role: "cycleThroughWindows",
          accelerator: "Command+`",
        },
        { label: t("menu.bringAllToFront"), role: "bringAllToFront" },
      ],
    },
  ];
}

/** The action named by an `application-menu-clicked` event, or undefined for one this module did not make. */
export function menuAction(event: unknown): string | undefined {
  const action = (event as { data?: { action?: unknown } } | undefined)?.data?.action;
  return typeof action === "string" ? action : undefined;
}
