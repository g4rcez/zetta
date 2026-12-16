export const computer = {
  use: "Computer use",
  mode: {
    off: "Off",
    browser: "Browser only",
    desktop: "Browser + desktop",
  },
  help: {
    off: "This bot cannot open pages or control a desktop.",
    browser:
      "This bot can open public pages, read them and click or type in your own private browser. It stops and asks you to take over for sign-ins.",
    desktop:
      "Also lets the bot use your private Linux desktop. Everything runs in your own isolated session, never another person's.",
  },
  turnedOff: "Computer use is off.",
  saved: "Computer use saved.",
  noDesktop: "The desktop is not available in this installation.",
  activity: {
    theBot: "The bot",
    label: "{{name}} computer use",
    youControl: "You are controlling the browser. {{name}} is paused.",
    using: "{{name}} is using the browser",
    usingAt: "{{name}} is using the browser: {{url}}",
    hideLive: "Hide live view",
    watchLive: "Watch live",
    handBack: "Hand back",
    takeOver: "Take over",
    liveView: "Live browser view",
  },
  connect: "Connect to {{name}}'s computer",
  copies: {
    title: "Saved copies",
    help: "Once a day Zetta saves this bot's browser sign-ins, and the shared working folder once for all your bots that use it. The last 7 of each are kept. Pick what to put back: the current state is saved first, and the bots concerned wait until it is done.",
    empty: "No saved copies yet. The first one is saved within a day.",
    loading: "Loading saved copies…",
    refreshFailed: "The list could not be refreshed. Showing the last one.",
    signIns: {
      title: "Browser sign-ins of {{name}}",
      help: "The browser profile of this bot only.",
    },
    shared: {
      title: "Shared files",
      help: "One working folder for all the owner's bots with code access.",
    },
    none: "No copy yet.",
    leave: "Leave as it is",
    absent: "there was nothing then",
    older: "older copy, saved with this bot",
    affects: "Restoring the shared files also rolls them back for: {{bots}}.",
    affectsElsewhere_one: "It also affects {{count}} bot in another workspace.",
    affectsElsewhere_other: "It also affects {{count}} bots in other workspaces.",
    filesOwnerOnly:
      "The shared working folder belongs to the bot's owner, and only they can restore it. You can restore this bot's browser sign-ins.",
    affectsNobody: "No other bot uses this folder now.",
    kind: {
      daily: "Daily copy",
      before_restore: "Saved before a restore",
    },
    restore: "Restore",
    restoreQuestion: {
      profile: "Put the browser sign-ins of {{name}} back to {{date}}? The files stay as they are.",
      files: "Put the shared files back to {{date}}? The browser sign-ins stay as they are.",
      both: "Put the browser sign-ins of {{name}} back to {{profile}} and the shared files back to {{files}}?",
    },
    restoring: "Restoring… the bots concerned wait until it is done.",
    started: "Restore started.",
    done: {
      profile: "Browser sign-ins restored to the copy of {{date}}.",
      files: "Shared files restored to the copy of {{date}}.",
      both: "Restored the browser sign-ins to the copy of {{profile}} and the shared files to the copy of {{files}}.",
    },
    failed: {
      safety_copy_skipped:
        "Not restored: the current state could not be saved first (it is over the size limit, or the browser stayed open). Nothing changed.",
      unsafe_archive:
        "Not restored: the copy holds paths outside the bot's folder. Nothing changed.",
      failed: "Not restored: something went wrong. Nothing changed.",
    },
    skipped: {
      over_cap: "The last copy was not saved: it is bigger than the size limit for saved copies.",
      restoring: "The last copy was not saved: a restore was running.",
      browser_open: "The last copy was not saved: the browser was open.",
      failed: "The last copy could not be saved.",
    },
  },
} as const;
