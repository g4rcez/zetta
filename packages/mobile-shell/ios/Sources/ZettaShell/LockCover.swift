import LocalAuthentication
import UIKit

/// The lock: a plain cover over the app's window. With the lock on, the cover goes up whenever the app leaves the foreground (so the
/// app switcher never shows a chat) and comes down after the phone's own face, fingerprint or passcode check, which is asked at launch
/// and after a minute away.
final class LockCover {
    private let store: ShellStore
    private let window: () -> UIWindow?
    private var cover: UIView?
    private var leftAt: Date?
    private var unlocked = false
    private var asking = false
    private static let grace: TimeInterval = 60
    static let coverName = "zetta-lock-cover"

    init(store: ShellStore, window: @escaping () -> UIWindow?) {
        self.store = store
        self.window = window
    }

    func start() {
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(resigned), name: UIApplication.willResignActiveNotification, object: nil)
        center.addObserver(self, selector: #selector(background), name: UIApplication.didEnterBackgroundNotification, object: nil)
        center.addObserver(self, selector: #selector(active), name: UIApplication.didBecomeActiveNotification, object: nil)
        // The app is often already active when this starts, so no notification will say so: cover it now.
        coverAtLaunch(tries: 100)
    }

    /// At launch the window may not be there yet. The cover goes up as soon as it is, and then the face is asked for.
    private func coverAtLaunch(tries: Int) {
        guard store.lock == "biometric", !unlocked else { return }
        guard window() != nil || tries == 0 else {
            return DispatchQueue.main.asyncAfter(deadline: .now() + 0.02) { [weak self] in self?.coverAtLaunch(tries: tries - 1) }
        }
        raise()
        if UIApplication.shared.applicationState == .active, !asking { ask() }
    }

    @objc private func resigned() {
        // The system's own face/passcode sheet also makes the app resign: do not treat that as leaving.
        guard store.lock == "biometric", !asking else { return }
        raise()
    }

    @objc private func background() {
        guard store.lock == "biometric" else { return }
        if leftAt == nil { leftAt = Date() }
    }

    @objc private func active() {
        guard store.lock == "biometric" else { return lower() }
        if asking { return }
        let away = leftAt.map { Date().timeIntervalSince($0) } ?? 0
        leftAt = nil
        if unlocked && away < LockCover.grace { return lower() }
        unlocked = false
        raise()
        ask()
    }

    private func ask() {
        asking = true
        LockCover.authenticate { [weak self] ok in
            guard let self else { return }
            self.asking = false
            if ok {
                self.unlocked = true
                self.lower()
            }
        }
    }

    private func raise() {
        guard cover == nil, let window = window() else { return }
        let view = UIView(frame: window.bounds)
        view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        // The splash's ground and logo (the app's own `Splash` image), so opening a locked app is still one picture.
        view.backgroundColor = UIColor(hex: "#0f0f11")
        view.accessibilityIdentifier = LockCover.coverName
        let logo = UIImageView(image: UIImage(named: "Splash"))
        logo.isAccessibilityElement = true
        logo.accessibilityLabel = "Zetta"
        var config = UIButton.Configuration.filled()
        config.title = LockCover.text("Unlock", "Desbloquear")
        config.buttonSize = .large
        config.baseBackgroundColor = UIColor(hex: "#47c7a1")
        config.baseForegroundColor = UIColor(hex: "#09090b")
        let button = UIButton(configuration: config, primaryAction: UIAction { [weak self] _ in self?.ask() })
        for part in [logo, button] {
            part.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(part)
        }
        let safe = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            logo.centerXAnchor.constraint(equalTo: safe.centerXAnchor),
            logo.centerYAnchor.constraint(equalTo: safe.centerYAnchor),
            button.centerXAnchor.constraint(equalTo: safe.centerXAnchor),
            button.topAnchor.constraint(equalTo: logo.bottomAnchor, constant: 32)
        ])
        window.addSubview(view)
        cover = view
    }

    private func lower() {
        cover?.removeFromSuperview()
        cover = nil
    }

    /// The app's own two languages, for the few words the native side shows.
    static func text(_ english: String, _ portuguese: String) -> String {
        (Locale.preferredLanguages.first ?? "en").lowercased().hasPrefix("pt") ? portuguese : english
    }

    /// "none", "face", "fingerprint" or "passcode": what this phone can check.
    static func biometry() -> String {
        let context = LAContext()
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: nil) else { return "none" }
        switch context.biometryType {
        case .faceID: return "face"
        case .touchID: return "fingerprint"
        default: return "passcode"
        }
    }

    #if DEBUG
    /// Development builds only: the end-to-end scripts answer the check themselves, because a simulator's own sheet cannot be driven.
    static var scriptedAnswer: ((@escaping (Bool) -> Void) -> Void)?
    #endif

    static func authenticate(_ done: @escaping (Bool) -> Void) {
        #if DEBUG
        if let scriptedAnswer { return scriptedAnswer(done) }
        #endif
        let context = LAContext()
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: nil) else {
            return DispatchQueue.main.async { done(false) }
        }
        let reason = text("Unlock Zetta", "Desbloquear o Zetta")
        context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { ok, _ in
            DispatchQueue.main.async { done(ok) }
        }
    }
}
