import Foundation

/// What the app keeps on the phone: the server list (written only by the launcher), the origins the window may show, and the lock choice.
/// It lives in the app's own defaults, which no page can read; pages reach it only through `ZettaPlugin`.
final class ShellStore {
    private let defaults: UserDefaults
    private var cachedOrigins: Set<String>?

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    var serversJSON: String? {
        defaults.string(forKey: "zetta.servers")
    }

    /// The https origins of the servers on the list. The window's main frame may show these and the launcher, nothing else.
    var origins: Set<String> {
        if let cachedOrigins { return cachedOrigins }
        let stored = Set(defaults.stringArray(forKey: "zetta.origins") ?? [])
        cachedOrigins = stored
        return stored
    }

    func save(serversJSON: String, origins: [String]) {
        let clean = Set(origins.compactMap(ShellStore.normalize))
        defaults.set(serversJSON, forKey: "zetta.servers")
        defaults.set(Array(clean), forKey: "zetta.origins")
        cachedOrigins = clean
    }

    /// "off" or "biometric".
    var lock: String {
        get { defaults.string(forKey: "zetta.lock") == "biometric" ? "biometric" : "off" }
        set { defaults.set(newValue == "biometric" ? "biometric" : "off", forKey: "zetta.lock") }
    }

    /// `https://host[:port]` of an address, or nil for anything that is not https or carries a user name.
    static func normalize(_ text: String) -> String? {
        guard let url = URL(string: text), url.scheme?.lowercased() == "https", let host = url.host, !host.isEmpty,
              url.user == nil, url.password == nil else { return nil }
        return origin(scheme: "https", host: host, port: url.port)
    }

    static func origin(scheme: String, host: String, port: Int?) -> String {
        // An IPv6 address is written in brackets in an origin.
        let lower = host.contains(":") ? "[\(host.lowercased())]" : host.lowercased()
        if let port, port != 0, port != 443 { return "\(scheme)://\(lower):\(port)" }
        return "\(scheme)://\(lower)"
    }

    func allows(_ url: URL) -> Bool {
        guard let origin = ShellStore.normalize(url.absoluteString) else { return false }
        return origins.contains(origin)
    }
}
