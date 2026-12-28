import Capacitor
import Foundation
import UIKit
import WebKit

/// The native side of the phone app.
///
/// Two doors, on purpose:
/// 1. The Capacitor methods below (`pluginMethods`). Capacitor answers its bridge only to the main frame of the app's own bundled page,
///    so these are the launcher's: the server list, asking a server who it is, the camera, the lock.
/// 2. The `zetta` message handler, for a server's own page. It answers only the main frame of an https origin that is on the person's
///    list, and offers a short fixed set of harmless calls (`handle(page:)`). A page a bot wrote runs in an iframe and is never answered.
///
/// The plugin also decides what the window's main frame may show (`shouldOverrideLoad`): the launcher and the listed servers. Any other
/// site opens in the system browser, so a page we do not know never runs inside the app.
@objc(ZettaPlugin)
public class ZettaPlugin: CAPPlugin, CAPBridgedPlugin, WKScriptMessageHandlerWithReply {
    public let identifier = "ZettaPlugin"
    public let jsName = "Zetta"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "loadServers", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "saveServers", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getJson", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "scan", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getSettings", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setLock", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pendingShare", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "discardShare", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "giveShare", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "takeOpenRequest", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "shown", returnType: CAPPluginReturnPromise)
    ]

    let store = ShellStore()
    private var lockCover: LockCover?
    private var scanner: ScannerViewController?
    /// The page a tapped notification asked for, kept until the launcher takes it.
    var openRequest: (origin: String, path: String)?
    /// The server the person sent the waiting share to (they pick it in the launcher). Only its page may take the share.
    private var shareTarget: String?
    /// The share the launcher was already shown for, so coming back to the app does not leave a server twice for the same one.
    private var announcedShare: String?
    #if DEBUG
    private var testDriver: TestDriver?
    #endif

    /// The launcher's list, light and dark (`--bg` in apps/mobile/src/launcher/index.css). Its dark is also the splash's ground.
    private static let darkGround = UIColor(hex: "#0f0f11") ?? .black
    private static let listGround = UIColor { $0.userInterfaceStyle == .dark ? darkGround : UIColor(hex: "#fbfbfc") ?? .white }

    override public func load() {
        paintSplash(tries: 100)
        coverWithLogo()
        webView?.configuration.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "zetta")
        webView?.scrollView.bounces = false
        webView?.allowsBackForwardNavigationGestures = true
        #if DEBUG
        testDriver = TestDriver(webView: webView)
        testDriver?.start()
        if let driver = testDriver { LockCover.scriptedAnswer = { done in driver.answerFace(done) } }
        #endif
        let cover = LockCover(store: store) { [weak self] in self?.bridge?.viewController?.view.window }
        cover.start()
        lockCover = cover
        // A share that waits when the app starts is shown by the launcher that is loading anyway.
        announcedShare = ShareInbox.pending()?.id
        NotificationCenter.default.addObserver(self, selector: #selector(cameBack), name: UIApplication.didBecomeActiveNotification,
                                               object: nil)
        // The share extension opens the app by its own address (`zetta://share`), also when the app is already in front.
        NotificationCenter.default.addObserver(self, selector: #selector(cameBack), name: .capacitorOpenURL, object: nil)
    }

    // MARK: - The colours around the page

    /// The app starts on the splash, which is dark whatever the phone's setting is. The window may not be there yet.
    private func paintSplash(tries: Int) {
        guard bridge?.viewController?.view.window != nil || tries == 0 else {
            return DispatchQueue.main.asyncAfter(deadline: .now() + 0.01) { [weak self] in self?.paintSplash(tries: tries - 1) }
        }
        // A page that already said its own colour keeps it.
        if !painted { paint(Self.darkGround, style: .dark) }
    }

    /// The launch screen goes away before the web view has drawn anything. The same logo, at the same place, covers that moment.
    private func coverWithLogo() {
        guard let webView else { return }
        let cover = UIView(frame: webView.bounds)
        cover.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        cover.backgroundColor = Self.darkGround
        cover.isUserInteractionEnabled = false
        let logo = UIImageView(image: UIImage(named: "Splash"))
        logo.translatesAutoresizingMaskIntoConstraints = false
        cover.addSubview(logo)
        NSLayoutConstraint.activate([
            logo.centerXAnchor.constraint(equalTo: cover.centerXAnchor),
            logo.centerYAnchor.constraint(equalTo: cover.centerYAnchor)
        ])
        webView.addSubview(cover)
        logoCover = cover
        // A page that never says it is there is shown as it is.
        DispatchQueue.main.asyncAfter(deadline: .now() + 4) { [weak self] in self?.liftLogo() }
    }

    private func liftLogo() {
        logoCover?.removeFromSuperview()
        logoCover = nil
    }

    private var logoCover: UIView?
    private var painted = false

    /// The strips beside the page (status bar, home indicator) take its colour.
    private func paint(_ color: UIColor, style: UIUserInterfaceStyle) {
        painted = true
        webView?.backgroundColor = color
        webView?.scrollView.backgroundColor = color
        webView?.isOpaque = false
        let window = bridge?.viewController?.view.window
        window?.backgroundColor = color
        window?.rootViewController?.view.backgroundColor = color
        bridge?.viewController?.view.backgroundColor = color
        window?.overrideUserInterfaceStyle = style
    }

    // MARK: - What the window may show

    override public func shouldOverrideLoad(_ navigationAction: WKNavigationAction) -> NSNumber? {
        guard let url = navigationAction.request.url else { return true }
        // A frame inside a page (a bot's artifact, an embedded viewer) is the page's own business and has no native door.
        if let frame = navigationAction.targetFrame, !frame.isMainFrame { return nil }

        let scheme = url.scheme?.lowercased() ?? ""
        if isLauncher(url) || url.absoluteString == "about:blank" { return nil }
        if scheme == "https", store.allows(url) {
            // A link that asks for a new window (`target=_blank`, `window.open`) to the same server opens here.
            if navigationAction.targetFrame == nil {
                webView?.load(navigationAction.request)
                return true
            }
            return false
        }
        if ["https", "http", "mailto", "tel"].contains(scheme) {
            // Only something the person did leaves the app; a page cannot bounce them to a site by itself.
            if navigationAction.navigationType == .linkActivated || navigationAction.targetFrame == nil {
                UIApplication.shared.open(url, options: [:], completionHandler: nil)
            }
            return true
        }
        // `javascript:`, `file:`, `data:`, `blob:` and every other scheme open nowhere as a page.
        return true
    }

    /// Something was shared while the app was open on a server: the launcher asks where it goes.
    @objc private func cameBack() {
        guard let waiting = ShareInbox.pending(), waiting.id != announcedShare else { return }
        announcedShare = waiting.id
        shareTarget = nil
        showLauncher()
    }

    private func isLauncher(_ url: URL) -> Bool {
        guard let local = bridge?.config.localURL else { return false }
        return url.scheme == local.scheme && url.host == local.host && url.port == local.port
    }

    func showLauncher() {
        guard let local = bridge?.config.localURL else { return }
        DispatchQueue.main.async { self.webView?.load(URLRequest(url: local)) }
    }

    // MARK: - A server's page

    public func userContentController(_ userContentController: WKUserContentController,
                                      didReceive message: WKScriptMessage,
                                      replyHandler: @escaping (Any?, String?) -> Void) {
        let from = message.frameInfo.securityOrigin
        let origin = ShellStore.origin(scheme: from.protocol.lowercased(), host: from.host, port: from.port)
        guard message.frameInfo.isMainFrame, from.protocol.lowercased() == "https", store.origins.contains(origin),
              let body = message.body as? [String: Any], let method = body["method"] as? String else {
            replyHandler(nil, "REFUSED")
            return
        }
        handle(page: method, args: body["args"] as? [String: Any] ?? [:], origin: origin, reply: replyHandler)
    }

    /// Everything a server's page can ask. Nothing here reads the server list, another server's data or the
    /// phone's files; the one thing it hands over is what the person shared to this server (`ShareInbox`).
    private func handle(page method: String, args: [String: Any], origin: String, reply: @escaping (Any?, String?) -> Void) {
        switch method {
        case "info":
            let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
            reply(["kind": "mobile", "platform": "ios", "version": version, "protocol": 1], nil)
        case "showServers":
            showLauncher()
            reply([:], nil)
        case "haptic":
            Haptics.play(args["style"] as? String ?? "light")
            reply([:], nil)
        case "chrome":
            // The page says which colour it paints, so the strips beside it (status bar, home indicator) match its theme.
            if let color = UIColor(hex: args["background"] as? String ?? "") {
                let dark = args["scheme"] as? String == "dark"
                DispatchQueue.main.async {
                    self.paint(color, style: dark ? .dark : .light)
                    self.liftLogo()
                }
            }
            reply([:], nil)
        case "scan":
            // The person sees the camera and closes it when they want; the page gets the text of the one code they point it at, never a
            // picture. What the text says is the page's to judge.
            guard let kind = ScanKind(rawValue: args["kind"] as? String ?? "") else { return reply(nil, "INVALID") }
            read(kind) { result in
                switch result {
                case .success(let text): reply(["text": text.map { $0 as Any } ?? NSNull()], nil)
                case .failure: reply(nil, "NO_CAMERA")
                }
            }
        case "shareTake":
            // Only the server the person picked for this share, and only once: `shareDone` forgets it.
            guard origin == shareTarget, let item = ShareInbox.pending() else { return reply(["item": NSNull()], nil) }
            reply(["item": item.summary], nil)
        case "shareFile":
            guard origin == shareTarget, let item = ShareInbox.pending(), item.id == args["id"] as? String,
                  let index = args["index"] as? Int else { return reply(nil, "REFUSED") }
            DispatchQueue.global(qos: .userInitiated).async {
                let data = ShareInbox.data(of: item, index: index)?.base64EncodedString()
                DispatchQueue.main.async {
                    if let data { reply(["data": data], nil) } else { reply(nil, "GONE") }
                }
            }
        case "shareDone":
            guard origin == shareTarget else { return reply(nil, "REFUSED") }
            ShareInbox.discard()
            shareTarget = nil
            reply([:], nil)
        default:
            reply(nil, "UNKNOWN_METHOD")
        }
    }

    // MARK: - The launcher

    @objc func loadServers(_ call: CAPPluginCall) {
        call.resolve(["json": store.serversJSON as Any])
    }

    @objc func saveServers(_ call: CAPPluginCall) {
        guard let json = call.getString("json"), json.utf8.count <= 256 * 1024,
              let origins = call.getArray("origins") as? [String], origins.count <= 100 else {
            return call.reject("INVALID")
        }
        store.save(serversJSON: json, origins: origins)
        call.resolve()
    }

    @objc func getJson(_ call: CAPPluginCall) {
        guard let text = call.getString("url"), let url = URL(string: text), url.scheme?.lowercased() == "https",
              url.user == nil, url.password == nil else {
            return call.reject("INVALID")
        }
        JsonFetch.get(url) { result in
            switch result {
            case .success(let answer): call.resolve(["status": answer.status, "body": answer.body])
            case .failure: call.reject("UNREACHABLE")
            }
        }
    }

    @objc func scan(_ call: CAPPluginCall) {
        read(.qr) { result in
            switch result {
            case .success(let text): call.resolve(["text": text as Any])
            case .failure: call.reject("NO_CAMERA")
            }
        }
    }

    /// Opens the camera for one code. Refused while something else is already on top of the page, the camera itself included.
    private func read(_ kind: ScanKind, done: @escaping (Result<String?, Error>) -> Void) {
        #if DEBUG
        // A simulator has no camera: the end-to-end scripts hand over the text a code would hold.
        if let text = testDriver?.scannedText() { return done(.success(text)) }
        #endif
        DispatchQueue.main.async {
            guard let host = self.bridge?.viewController, host.presentedViewController == nil else {
                return done(.failure(ScannerViewController.Failure.unavailable))
            }
            ScannerViewController.present(from: host, kind: kind, done: done)
        }
    }

    @objc func getSettings(_ call: CAPPluginCall) {
        call.resolve(["lock": store.lock, "biometry": LockCover.biometry()])
    }

    @objc func setLock(_ call: CAPPluginCall) {
        let wanted = call.getString("lock") == "biometric" ? "biometric" : "off"
        // Changing the lock in either direction asks first: someone holding an unlocked phone cannot switch it off quietly.
        LockCover.authenticate { ok in
            if ok { self.store.lock = wanted }
            call.resolve(["changed": ok])
        }
    }

    @objc func pendingShare(_ call: CAPPluginCall) {
        call.resolve(["item": ShareInbox.pending()?.summary ?? NSNull()])
    }

    @objc func discardShare(_ call: CAPPluginCall) {
        ShareInbox.discard()
        shareTarget = nil
        call.resolve()
    }

    @objc func giveShare(_ call: CAPPluginCall) {
        guard let origin = ShellStore.normalize(call.getString("origin") ?? ""), store.origins.contains(origin) else {
            return call.reject("INVALID")
        }
        shareTarget = origin
        call.resolve()
    }

    /// The launcher's splash or list is on the screen, and the strips take its colour. The list follows the phone's own light or dark setting.
    @objc func shown(_ call: CAPPluginCall) {
        let list = call.getString("view") == "list"
        DispatchQueue.main.async {
            self.paint(list ? Self.listGround : Self.darkGround, style: list ? .unspecified : .dark)
            self.liftLogo()
            call.resolve()
        }
    }

    @objc func takeOpenRequest(_ call: CAPPluginCall) {
        guard let asked = openRequest else { return call.resolve() }
        openRequest = nil
        call.resolve(["origin": asked.origin, "path": asked.path])
    }
}

enum Haptics {
    static func play(_ style: String) {
        DispatchQueue.main.async {
            switch style {
            case "success": UINotificationFeedbackGenerator().notificationOccurred(.success)
            case "warning": UINotificationFeedbackGenerator().notificationOccurred(.warning)
            case "error": UINotificationFeedbackGenerator().notificationOccurred(.error)
            case "selection": UISelectionFeedbackGenerator().selectionChanged()
            case "medium": UIImpactFeedbackGenerator(style: .medium).impactOccurred()
            default: UIImpactFeedbackGenerator(style: .light).impactOccurred()
            }
        }
    }
}

extension UIColor {
    /// `#rrggbb`, and nothing else.
    convenience init?(hex: String) {
        guard hex.count == 7, hex.hasPrefix("#"), let value = UInt32(hex.dropFirst(), radix: 16) else { return nil }
        self.init(red: CGFloat((value >> 16) & 0xff) / 255, green: CGFloat((value >> 8) & 0xff) / 255,
                  blue: CGFloat(value & 0xff) / 255, alpha: 1)
    }
}
