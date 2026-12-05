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
} as const;
