/** The source text of the phone app's own page (the launcher): `pt-BR.ts` has exactly these keys. A server's pages have their own (apps/web). */
export const en = {
  page: {
    title: "Zetta",
    intro: "Pick a server, or add yours.",
    servers: "Servers",
    empty:
      "No server yet. Scan the code in your Zetta preferences, or type the address of your server.",
    address: "Server address",
    addressPlaceholder: "zetta.example.com",
    add: "Add server",
    scan: "Scan a code",
    scanHint: "On a computer: Preferences, then “Sign in on your phone”.",
  },
  boot: {
    slow: "{{server}} is taking long to answer.",
    servers: "Show servers",
  },
  server: {
    open: "Open",
    remove: "Remove",
    confirmRemove: "Confirm remove",
    sharesCookies:
      "{{others}} is at the same address. Signing in to one signs you out of the other.",
  },
  add: {
    checking: "Checking {{address}}...",
    added: "{{server}} was added.",
    invalid: "That is not an address. Type something like zetta.example.com.",
    notSecure: "The phone app needs a server with https. This address is plain http.",
    unreachable: "No answer from that address. Check it and your connection.",
    notZetta: "That address answers, but it is not a Zetta server.",
    newer: "That server is newer than this app. Update the app.",
    tooMany: "The list is full. Remove a server first.",
  },
  scan: {
    notPairing: "That code is not a Zetta sign-in code.",
    opening: "Signing in to {{server}}...",
    noCamera: "The camera is not available. Allow it in the phone's settings, or type the address.",
  },
  lock: {
    title: "Lock",
    face: "Ask for my face when the app opens",
    fingerprint: "Ask for my fingerprint when the app opens",
    passcode: "Ask for the phone's passcode when the app opens",
    none: "Set up a face, fingerprint or passcode on this phone to lock the app.",
  },
  share: {
    waiting: "Choose the server to send to.",
    files_one: "{{count}} file",
    files_other: "{{count}} files",
    discard: "Discard",
  },
  failed: "Something went wrong. Try again.",
} as const;
