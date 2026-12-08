import { DMG_APP_NAME, DMG_LAYOUT } from "./dmg-layout";

/** A string as a Python literal. JSON strings are valid Python strings (escapes included). */
const py = (value: string) => JSON.stringify(value);

export type DmgSettingsInput = {
  /** The app bundle to put in the image. */
  appPath: string;
  /** The `.icns` shown for the mounted volume. */
  volumeIcon: string;
  /** The background PNG; a `name@2x.png` next to it makes it sharp on Retina screens. */
  background: string;
};

/**
 * The settings file `dmgbuild` reads (it is Python, so it is written to a temporary folder at build time and not kept in the repository):
 * the app and a shortcut to Applications, their places in the window, the background, and the volume icon.
 */
export function dmgSettings(input: DmgSettingsInput): string {
  const L = DMG_LAYOUT;
  return [
    "# Written by apps/desktop/scripts/build-macos.ts. Do not edit.",
    `format = "UDZO"`,
    `files = [${py(input.appPath)}]`,
    `symlinks = {"Applications": "/Applications"}`,
    `icon = ${py(input.volumeIcon)}`,
    `background = ${py(input.background)}`,
    `window_rect = ((${L.window.x}, ${L.window.y}), (${L.window.width}, ${L.window.height}))`,
    `default_view = "icon-view"`,
    `show_status_bar = False`,
    `show_tab_view = False`,
    `show_toolbar = False`,
    `show_pathbar = False`,
    `show_sidebar = False`,
    `icon_size = ${L.iconSize}`,
    `text_size = ${L.textSize}`,
    `arrange_by = None`,
    `icon_locations = {${py(DMG_APP_NAME)}: (${L.app.x}, ${L.app.y}), "Applications": (${L.applications.x}, ${L.applications.y})}`,
    "",
  ].join("\n");
}
