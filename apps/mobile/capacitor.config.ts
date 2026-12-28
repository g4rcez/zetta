import type { CapacitorConfig } from "@capacitor/cli";

/**
 * The phone app is a shell: the only page inside it is the launcher (`dist/`, built from `src/launcher`). A server's own web UI is
 * loaded from that server, as in the desktop app (docs/decisions/mobile-app.md).
 *
 * Capacitor answers its bridge only to the app's own bundled page, so its plugins are the launcher's. `allowNavigation` stays empty on
 * purpose: a server's page is let into the window by the Zetta plugin (`shouldOverrideLoad`, only origins on the person's list) and talks
 * to the native side through that plugin's own narrow channel (packages/mobile-shell), never through Capacitor's bridge.
 */
const config: CapacitorConfig = {
  appId: "app.zettabot.mobile",
  appName: "Zetta",
  webDir: "dist",
  // Behind the pages: the splash's own ground, so nothing white shows between the launch screen, the launcher and a server's page.
  backgroundColor: "#0f0f11",
  // The launcher's own address. Not plain `localhost`: Capacitor matches its own pages by host name alone, so a server reached as
  // `localhost:<port>` (a development server, the end-to-end stand-ins) would be answered with the launcher instead.
  server: { androidScheme: "https", hostname: "launcher.localhost" },
  // A label for the server's list of signed-in devices ("Zetta phone app"). It decides nothing about access.
  appendUserAgent: "ZettaMobile/1",
  ios: { limitsNavigationsToAppBoundDomains: false },
  android: { allowMixedContent: false },
};

export default config;
