export const updates = {
  mark: "Update available",
  version: "Version {{commit}} · {{date}}",
  versionUnknown: "Version unknown",
  kind: {
    feat: "New",
    fix: "Fixed",
    perf: "Faster",
  },
  command: {
    copied: "Command copied.",
    copyError: "Could not copy. Select the command and copy it by hand.",
    title: "Update",
    description:
      "Run this on the computer where Zetta is installed. It pulls the new code, keeps your settings and .env files, rebuilds and restarts Zetta.",
    label: "Update command",
    note: "Installed in another folder? Put <folder>ZETTA_DIR=/path/to/zetta</folder> before <shell>bash</shell>. Zetta is unavailable for a minute while it rebuilds; nothing you stored is touched.",
  },
  verdict: {
    behind: "A newer version is available. Changes were published up to <when>{{date}}</when>.",
    current: "You are up to date. Nothing newer is published.",
    off: "The update check is off, so Zetta does not look for new versions. Turn it on in Studio > Server settings.",
    noStamp:
      "This build carries no version stamp (it was not built by the installer), so Zetta cannot tell whether a newer one exists.",
    unread: "Zetta could not read the list of changes yet. It tries again by itself.",
  },
  page: {
    title: "Update",
    keepCurrent: "Keep this installation current.",
    adminOnly: "Only the administrator can update this installation.",
    versionError: "Could not read the version of this server.",
    changed: "What changed since your version",
  },
} as const;
