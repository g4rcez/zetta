/**
 * The installer window: one place for the numbers, used by the artwork generator (so the arrow and the text sit between the two icons) and by
 * the DMG settings (so Finder puts the icons there). Sizes are in points; the artwork is drawn at 1x and 2x.
 */
export const DMG_LAYOUT = {
  /** The volume's name, shown in the window title and on the desktop. */
  volumeName: "Zetta",
  window: { x: 200, y: 120, width: 660, height: 400 },
  iconSize: 128,
  textSize: 13,
  /** Where the centre of each icon goes. */
  app: { x: 165, y: 215 },
  applications: { x: 495, y: 215 },
} as const;

/** The name of the app inside the DMG. */
export const DMG_APP_NAME = "zetta.app";
