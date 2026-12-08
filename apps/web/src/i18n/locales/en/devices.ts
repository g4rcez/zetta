export const devices = {
  page: {
    title: "Your devices",
    intro:
      "Where you are signed in, which of those are online now, and the computers your phone and your bots can reach.",
  },
  signedIn: {
    title: "Signed in",
    description:
      "Every browser, phone and app signed in to your account. Sign one out and it has to sign in again.",
    loadError: "Could not load your devices.",
    list: "Devices signed in to your account",
    thisDevice: "This device",
    online: "Online now",
    offline: "Offline",
    lastActive: "Last active {{when}}",
    unknownAddress: "Unknown address",
    signedIn: "Signed in {{when}}",
    signOut: "Sign out",
    signOutQuestion: "Sign this device out? It will have to sign in again.",
    signedOut: "That device was signed out.",
    signOutError: "Could not sign that device out. Try again.",
    signOutOthers: "Sign out everywhere else",
    signOutOthersQuestion: "Sign out every other device? They will have to sign in again.",
    othersSignedOut: "Every other device was signed out.",
    othersError: "Could not sign out the other devices. Try again.",
  },
  client: {
    browser: "Browser",
    desktop_app: "Zetta desktop app",
    paired_phone: "Phone paired by QR code",
  },
  form: {
    phone: "Phone",
    tablet: "Tablet",
    computer: "Computer",
    unknown: "Device",
  },
  run: {
    title: "Run a command",
    intro:
      "Run a command from this device, on one of your computers or in the server's sandbox. You see what it prints as it prints.",
    back: "Your devices",
    open: "Run a command",
    target: "Where to run it",
    command: "Command",
    commandPlaceholder: "ls -la ~/Documents",
    run: "Run",
    runAnyway: "Run anyway",
    stop: "Stop",
    server: "This server (sandbox)",
    offline: "offline",
    needsSwitch: "not allowed in the desktop app",
    serverNote:
      "Runs in a sandbox on the server, not on its own files. What it prints appears when the command ends.",
    computerNote:
      "Runs on {{name}}, as you, in your home folder. What it prints appears as it prints.",
    blocked: {
      loading: "Looking for your computers…",
      missing: "That computer is not paired any more. Choose another place.",
      offline: "That computer is not connected right now.",
      off: "That computer does not take commands from your other devices. Turn on “Let my other devices answer” in the desktop app.",
    },
    guarded: "This command uses {{words}}, which can delete files, use root or send mail.",
    guardedQuestion: "Run it anyway? It can delete files or change the computer.",
    startError: "Could not start the command.",
    stopError: "Could not stop the command.",
    output: {
      label: "Output",
      waiting: "Waiting for output…",
      none: "No output.",
      unavailable: "Output is not available any more.",
      status: {
        connecting: "Connecting",
        live: "Live, not saved",
        ended: "Finished, not saved",
        unavailable: "Not available",
      },
    },
    end: {
      done: "Finished with exit code {{code}}.",
      cancelled: "You stopped it.",
      stopped: "It was stopped before it finished.",
      refused_off: "The computer does not take commands from your other devices.",
      refused_needs_confirm: "The computer asks for a confirmation first.",
      refused_busy: "The computer is running as many commands as it takes.",
      unreachable: "The computer went away before it finished.",
      failed: "The command could not be run.",
      truncated: "What it printed was cut.",
    },
  },
  placement: {
    title: "Where it runs",
    description: "On the server, or on one of your own computers.",
    runsOn: "Runs on",
    server: "The server",
    needsSwitch: "not allowed in the desktop app",
    gone: "A computer that is no longer available",
    savedServer: "This bot runs on the server again.",
    savedComputer: "This bot now runs on {{name}}.",
    serverNote: "It runs on the server, as always.",
    computerNote:
      "Claude Code runs on {{name}}, in a folder of its own, with your sign-in there. It has no skills folder, no code folder and no pictures there, and it cannot run commands or change files on that computer.",
    offlineNote:
      "{{name}} is not connected right now. Until it is, this bot cannot answer. It does not move to the server by itself.",
    offNote:
      "{{name}} does not let your bots run there. Turn on “Let my bots run here” in the desktop app. Until then this bot cannot answer.",
    goneNote:
      "Its computer was removed or is no longer shared with this bot. Choose another place. Until then this bot cannot answer.",
    shareFirst: "Only computers shared with this bot are listed.",
    openComputers: "Share a computer with it",
  },
  screen: {
    title: "Screen of {{name}}",
    intro:
      "A picture of the computer's screen, renewed every second or two while this page is open.",
    thisComputer: "this computer",
    alt: "The screen of {{name}}",
    pause: "Pause",
    resume: "Resume",
    refresh: "Refresh now",
    fullSize: "Full size",
    fitScreen: "Fit to screen",
    loading: "Taking a picture…",
    live: "Live",
    paused: "Paused",
    viewOnly: "View only. Nothing you do here clicks or types on that computer.",
    failure: {
      DENIED:
        "That computer does not let your other devices in. Turn on “Let my other devices answer” in the desktop app.",
      UNREACHABLE: "That computer is not connected right now.",
      UNSUPPORTED: "That computer cannot show its screen.",
      UNAVAILABLE:
        "The screen could not be captured. Allow the desktop app under Screen Recording in the computer's privacy settings.",
      OTHER: "Could not get a picture. Trying again.",
    },
  },
  computers: {
    title: "Computers",
    description: "Computers running the Zetta desktop app that are signed in to this server.",
    empty:
      "No computer is connected yet. Open the Zetta desktop app, sign in to this server and turn on sharing for it.",
  },
} as const;
