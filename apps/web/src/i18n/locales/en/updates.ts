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
  check: {
    button: "Check for updates",
    checking: "Checking…",
    checkedAt: "Last checked {{when}}.",
    never: "Not checked yet.",
    error: "Could not check for updates.",
  },
  update: {
    title: "Update this server",
    description:
      "Pulls the newest code and rebuilds Zetta the way the installer does. Your settings, .env files and data are kept.",
    now: "Update now",
    question: "Zetta restarts and is away for about a minute. Update now?",
    confirm: "Update",
    running:
      "Updating. Zetta restarts and is away for about a minute. This page keeps checking and tells you when it is done.",
    restarting: "Zetta is restarting. This page reconnects by itself.",
    done: "Updated from {{from}} to {{to}}, {{when}}.",
    reloadHint: "Reload the page to use the new version.",
    reload: "Reload",
    failed:
      "The last update did not finish ({{from}} to {{to}}, {{when}}). The old version keeps running. The log is {{file}} on the computer that runs Zetta.",
    started: "Update started.",
    error: "Could not start the update.",
    busy: "An update is already running.",
    absent: "The program that updates this server is not running. Start it with the command below.",
  },
  launcher: {
    absentTitle: "This server is not running under the zetta program, so it cannot update itself.",
    absentBody:
      "Run this on the computer where Zetta is installed. It updates Zetta and starts it under the zetta program. After that, this page updates it with a button.",
    startHint:
      "Installed with this command before? Run <start>zetta start</start> on that computer and reload this page. It starts again by itself after a reboot.",
    composeTitle: "The zetta program is not running on this server, so it cannot update itself.",
    vpsTitle: "The updater on this server is not running, so it cannot update itself.",
    vpsBody:
      "Until it runs, update from the computer you installed it from. This installs the newest Zetta on the server over SSH.",
    vpsStartHint:
      "On the server, start the updater with <start>sudo systemctl start zetta-updater</start>. A server set up before this existed first needs <bootstrap>zetta infra bootstrap</bootstrap> and then <deploy>zetta infra deploy</deploy>, from your computer. After that, this page updates it with a button.",
  },
  page: {
    title: "Update",
    keepCurrent: "Keep this installation current.",
    adminOnly: "Only the administrator can update this installation.",
    versionError: "Could not read the version of this server.",
    changed: "What changed since your version",
  },
} as const;
