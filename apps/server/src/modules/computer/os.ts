import { computerOsList } from "@zetta/db/schema/features";

export type OsId = (typeof computerOsList)[number];
export const OS_IDS = computerOsList;

type Entry = { id: string; family: "linux" | "windows" | "macos" | "android"; label: string };
/** What a person can run as a container computer. `browser`: the image has Chromium (Ubuntu ships it only as a snap, which does not run in a container). */
const RUNNABLE: (Entry & { id: OsId; browser: boolean })[] = [
  { id: "debian", family: "linux", label: "Debian 13", browser: true },
  { id: "ubuntu", family: "linux", label: "Ubuntu 24.04", browser: false },
  // An emulated phone. It has a browser (the system's own), and it is driven with adb, not a desktop tool.
  { id: "android", family: "android", label: "Android phone", browser: true },
];
/** Listed so people see the whole picture, but they cannot be created: a Linux container cannot run them. */
const NOT_RUNNABLE: (Entry & { note: string })[] = [
  {
    id: "windows",
    family: "windows",
    label: "Windows",
    note: "Needs a Windows virtual machine and a licence; container computers are Linux only.",
  },
  {
    id: "macos",
    family: "macos",
    label: "macOS",
    note: "Only as this server's own desktop (the local target), which is not available yet.",
  },
];

/** A computer that is a phone: it takes taps and swipes, has no desktop, and is driven with adb. */
export const isPhone = (os: OsId) => os === "android";

export const hasBrowser = (os: OsId) => RUNNABLE.find((o) => o.id === os)?.browser ?? false;

/**
 * The list a person picks from: every system, with whether it can be created now and why not. `blocked` names a system this server
 * cannot run even when it is turned on (a phone with no KVM), with the reason.
 */
export function osOptions(offered: readonly OsId[], blocked: Partial<Record<OsId, string>> = {}) {
  return [
    ...RUNNABLE.map((o) => {
      const reason = blocked[o.id];
      const available = offered.includes(o.id) && !reason;
      return {
        id: o.id,
        family: o.family,
        label: o.label,
        browser: o.browser,
        available,
        ...(available
          ? {}
          : {
              note:
                reason ??
                (o.id === "android"
                  ? "Not turned on for this server (Studio > Settings, systems)."
                  : "Not turned on for this server (Studio > Server settings)."),
            }),
      };
    }),
    ...NOT_RUNNABLE.map((o) => ({ ...o, browser: false, available: false })),
  ];
}
