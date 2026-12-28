# Mobile app (Android and iOS)

Status: accepted design, 2026-12-13. A phone cannot run a server, a bot or the companion, so the phone app is a client of a Zetta server and nothing else.

## Decisions

1. **Same experience as the web, with no second UI.** The app is a native shell (Capacitor 9, a real Xcode project in `apps/mobile/ios` and a real Android Studio project in `apps/mobile/android`) that shows the web UI. Every page of the web app is in the phone app on the day it ships, and a change to a page is one change.
2. **The web UI comes from the server**, as in the desktop app ([desktop-app.md](desktop-app.md), decision 2). The only page inside the app is the **launcher** (`apps/mobile/src/launcher`): the server list, add a server, scan a code, the lock. A server's page is always the version that server runs, and its cookies are first-party.
3. **Native parts:** several servers, sign-in by QR code, a face/fingerprint lock, Share to Zetta, and notifications through a relay that holds the Apple and Google keys (a self-hosted server has neither). The server configured in the phone decides what is sent; the relay only forwards sealed text.
4. **https only.** The phone's systems refuse plain http pages, and the native side answers https pages only. A server on a private network needs a certificate the phone trusts.
5. **Store rules the design answers:** more than a website (launcher, camera, lock, share, notifications); review gets a demo server and account; an account made in the app can be deleted in the app; no link to buy a plan outside the store's own purchase.

## The two doors (security)

Bot-made pages run in iframes of the same web view, and a server is only as trusted as the person who added it. So the native side has two doors, in `packages/mobile-shell` (`ZettaPlugin.swift`, `ZettaPlugin.java`):

- **Capacitor's bridge answers the launcher only.** `server.allowNavigation` stays empty on purpose. With a wildcard, every server page would reach Capacitor's built-in plugins (a native HTTP client with no CORS, cookies) and the server list.
- **A server's page uses a narrow channel of our own** (`webkit.messageHandlers.zetta` on iOS, `zettaBridge` on Android). Each message is checked: main frame, https, and an origin on the person's list at that moment. It offers `info`, `showServers`, `haptic`, `chrome` (the page's colour, for the status bar), `scan` (see "Scan") and the share calls. Nothing there reads the list, another server's data or the phone's files. The web side is `apps/web/src/lib/native.ts`.
- **What the window may show is decided natively**: the launcher and the listed origins. A link or redirect to any other site opens the system browser (only after a tap) and never loads inside the app. iOS: `shouldOverrideLoad`. Android: a `BridgeWebViewClient` subclass, because the plugin hook there cannot tell an iframe from the page; a navigation the hook is not asked about is stopped at `onPageStarted`.
- An Android web view too old to say which frame and origin a message came from opens no server at all.
- A scanned QR code is a pairing link only as `https://<server>/pair#<code>` (`apps/mobile/src/pair-link.ts`); its server is checked like a typed address (`discoverServer`) before anything of it opens.

## Findings (Capacitor 9.2, iOS 26.5 simulator, Android 37 emulator)

- Capacitor answers its bridge only to the main frame of trusted origins on both systems, and a plugin can veto a navigation. Both were read in its source and then proven by the checks below.
- Capacitor matches its own pages by host name alone. With the default host, a server reached as `localhost:<port>` was answered with the launcher. The launcher's host is `launcher.localhost`.
- The session cookie (`Secure`, `HttpOnly`) survives the app being killed on both systems. Cookies are per host, not per port: the launcher warns when two servers share a host, as the desktop launcher does.
- Without `viewport-fit=cover` both systems keep the page inside the safe area, so the web app needed no layout change. The strips around the page take the page's colour through `chrome` (`apps/web/src/components/native-chrome.tsx`).
- The iOS project has no synchronized folders: new Swift files belong in the plugin package, which `cap sync` wires in, not in the app target.

## What is built

- `apps/mobile`: launcher, server registry (the desktop's entry format, `remote` only, kept natively), pairing-link parser, English and Portuguese text, both native projects.
- `packages/mobile-shell`: the two doors, the navigation rule, the server check (`getJson`: https, no cookies, no redirects, 64 KB), the lock cover (asks at launch and after a minute away; turning it on or off asks first; Android also marks the window secure), the QR camera (AVFoundation on iOS; Google's code scanner on Android, which needs no camera permission), haptics, the Android back button.
- `packages/core`: `server-discovery.ts` and `navigation.ts` moved from the desktop app and shared by both.
- Server and web: session kind `mobile_app` (from the app's user-agent mark `ZettaMobile/1`; a label only), the adapter `lib/native.ts`, a "Servers" entry in All pages inside the app, haptics on toasts.
- The app goes back into the server opened last when it starts (once per start; coming back to the launcher by "Servers" or by swiping back stays there).

## Opening the app

The person sees one picture, the splash (the logo on `#0f0f11`), and then the screen that is right for them. They never see a page the app is only passing through.

1. **The phone's launch screen**: `LaunchScreen.storyboard` on iOS, the splash theme in `styles.xml` on Android. The strips around the page and the web view's own ground have the same colour (`ZettaPlugin`, `backgroundColor` in `capacitor.config.ts`).
2. **The launcher** starts as the splash (`#boot` in `index.html`). It reads the servers, the lock and a waiting share first. If it goes into a server, the splash stays until that server's page takes over. If not, the list comes up once, complete. After six seconds without an answer, the splash names the server and offers the list; it never changes by itself.
3. **The web app** has the same splash in `apps/web/index.html`, in the theme last used on the device. `lib/boot-splash.ts` lifts it when the router has settled: redirects followed and the sign-in checked. A server older than this shows an empty page in this step.

The splash is dark whatever the phone's setting is, because dark is the web app's default. The list follows the phone's setting. The launcher says what it has painted (`shown`); until then iOS keeps its own copy of the logo over the web view, which takes about half a second to draw its first page.

## Share to Zetta

"Zetta" in the share sheet of other apps takes text, a link, pictures and files (10 files, 25 MB each), and nothing is sent until the person sends it.

1. **Receiving.** iOS: a share extension (`apps/mobile/ios/App/ZettaShare`) copies the item into the folder it shares with the app (app group `group.app.zettabot.mobile`) and opens the app by `zetta://share`. Android: the app's `SEND` and `SEND_MULTIPLE` intent filters; the plugin copies the item into the app's own files (`ShareInbox`). One slot: a new share replaces the one before it.
2. **Which server.** The launcher shows what waits. With one server it opens at once; with several the person picks. The launcher then names that server to the native side (`giveShare`).
3. **Handing over.** Only the main frame of the picked server's page is answered (`shareTake`, `shareFile` one file at a time in base64, `shareDone`), and only once. Every other listed server gets nothing.
4. **In the web app.** `/share` shows what was shared and lists bots and rooms. Picking one opens that chat with the text in the message box and the files attached (`lib/shared-item.ts`, `DraftComposer`). The item is held in memory only; a reload drops it.

The app group has to exist on the Apple developer account and be assigned to both app ids (`app.zettabot.mobile`, `app.zettabot.mobile.share`). Command-line signing with the team given only as an argument does not create it; a build from a project that names the team, opened once in Xcode, does.

## Scan

All pages > Scan (`/scan`, `apps/web/src/features/scan`) reads a QR code or the barcode of a supermarket product.

- **The camera for a server's page** (`scan`, with `kind: "qr" | "product"`). Until 2026-12-24 only the launcher could open it. The page gets the text of the one code the person points at, never a picture; the camera covers the screen, so it cannot run unseen, and the person closes it. One kind at a time, because a package often has a QR code beside its barcode. An app older than this answers `UNKNOWN_METHOD` and the page says to update it.
- **A QR code is a stranger's text** (`scanned-text.ts`). Nothing opens by itself. Only an `http` or `https` address can be opened, by a press, in the system browser, with the site it really goes to shown large and a warning for no encryption, letters of another alphabet and a bare IP address. An address with a user name in it, a Zetta sign-in code (`/pair`: someone else's would sign the phone in to their account) and every other scheme are text. Hidden characters are made visible. What a code holds is never put in the address or sent to the server.
- **A product's barcode** is checked (its last digit) and looked up by the server: `GET /api/products/:gtin`, `apps/server/src/modules/products`. ANVISA publishes no product list by barcode, and its lookup pages refuse programs, so the facts come from [Open Food Facts](https://world.openfoodfacts.org) (open data, ODbL, named on the page) and only the rule is ANVISA's. The server sends the number and nothing about the person.
- **The rule** (`packages/core/src/product-label.ts`) is the front label of Instrução Normativa 75/2020: the limits of annex XV (added sugar, saturated fat, sodium) and the foods of annex XVI that never carry the seal. A missing amount, or one the database estimated, is "not known" and never "below": the database gives a chocolate powder with 75 g of sugar an estimated 0 g of added sugar.
- **Not here:** recalls and bans. The page links to ANVISA's own list and says that Zetta does not check it.

## Notifications

The web views of the phone app have no Push API: iOS gives Web Push only to a web app added to the home screen from Safari, and the Android web view has none. Inside the app, Preferences > Notifications says the app cannot get pushes; the same server in the phone's browser (or added to the home screen on iOS) gets them through Web Push like any browser.

Native push needs Apple and Google credentials that a self-hosted server does not have, so it goes through the relay of decision 3, which is not built. The extension point is the server's sender (`apps/server/src/modules/push/sender.ts`): it reads the person's targets from `store.ts` and sends one short payload (`PushPayload`: title, one line, in-app link) per target. A native target (a relay token per device) is a second kind of target with its own delivery next to `deliver`, and needs a column or table for the token (not added: a schema change).

## Checks

From `apps/mobile`, after `bun run certs` at the repository root:

- `bun e2e/ios.ts` (29 checks) and `JAVA_HOME=<a JDK> bun e2e/android.ts` (23 checks): the shell against two stand-in https servers. Both: list, refusals, the native doors from a page and from an iframe, links and redirects to other sites, back, restart into the last server, cookie, a share (only the picked server takes it, once), removing a server. iOS also: a shared file, a scanned sign-in code, and the lock (on, covered at start, a wrong face, the right face).
- `bun e2e/real-web.ts`: a real Zetta server (its own database and folders) and the real web app inside the iOS app, 12 checks: add the server, sign in on the real page, the session is listed as the phone app, the page fits and stays inside the safe area, still signed in after a restart, a shared link and file land in a bot's message box, and a real pairing code signs a signed-out phone in.

The iOS script uses a simulator of its own; the Android emulator image is started read-only. Development builds carry a test driver (`TestDriver.swift`, compiled out of a release) and trust the repository's development certificate authority. On a simulator the driver stands in for the three things a script cannot do: the camera (it gives the text a code would hold), the phone's face check (it gives the answer) and the share sheet (the script writes the item where the extension would). On Android the script shares text only.

## Phases

1. Shell, launcher, several servers: built.
2. Web adapter, session kind, safe area and theme colour: built.
3. QR sign-in: built.
4. Lock: built.
5. Share to Zetta: built.
6. Notifications: contract (`packages/core/src/push.ts`) and the server's Web Push sender built; the relay (`apps/push-relay`), the iOS notification extension and the Android messaging service are not.
7. Release: icons, privacy manifest and store answers, signed builds, CI.

## Limits

No offline use. Nothing runs on the phone. A server must be https. A server older than this work shows the phone app as a browser in the device list and otherwise works. On Android the QR reader needs Google Play services. A share is one item at a time and is lost if the web page is reloaded before a bot or room is picked.
