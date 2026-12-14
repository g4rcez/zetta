#if DEBUG
import Foundation
import WebKit

/// Development builds only (compiled out of a release): lets the end-to-end scripts in `apps/mobile/e2e` drive the app on a simulator.
/// When the app is started with `ZETTA_E2E_DIR`, it runs each `cmd-<n>.js` it finds there in the page that is showing and writes what
/// the script returned to `out-<n>.json`. Without that variable nothing here runs.
final class TestDriver {
    private let folder: URL
    private weak var webView: WKWebView?
    private var timer: Timer?
    private var running = Set<Int>()

    init?(webView: WKWebView?) {
        guard let path = ProcessInfo.processInfo.environment["ZETTA_E2E_DIR"], !path.isEmpty else { return nil }
        self.folder = URL(fileURLWithPath: path, isDirectory: true)
        self.webView = webView
    }

    func start() {
        timer = Timer.scheduledTimer(withTimeInterval: 0.2, repeats: true) { [weak self] _ in self?.tick() }
    }

    /// `scan.txt` in the folder stands in for the camera: its text is what "Scan a code" reads, once.
    func scannedText() -> String? {
        let file = folder.appendingPathComponent("scan.txt")
        guard let text = try? String(contentsOf: file, encoding: .utf8) else { return nil }
        try? FileManager.default.removeItem(at: file)
        return text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// `face.txt` in the folder stands in for the phone's face check: "match" passes, anything else does not. The check waits for the
    /// file, as the real one waits for the person.
    func answerFace(_ done: @escaping (Bool) -> Void, tries: Int = 100) {
        let file = folder.appendingPathComponent("face.txt")
        if let text = try? String(contentsOf: file, encoding: .utf8) {
            try? FileManager.default.removeItem(at: file)
            return done(text.trimmingCharacters(in: .whitespacesAndNewlines) == "match")
        }
        guard tries > 0 else { return done(false) }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { [weak self] in self?.answerFace(done, tries: tries - 1) }
    }

    private func tick() {
        // The lowest command with no answer yet: the scripts keep counting when the app is restarted in the middle of a run.
        let names = (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
        let waiting = names.compactMap { name -> Int? in
            guard name.hasPrefix("cmd-"), name.hasSuffix(".js"), let n = Int(name.dropFirst(4).dropLast(3)) else { return nil }
            return names.contains("out-\(n).json") || running.contains(n) ? nil : n
        }.min()
        guard let number = waiting, let webView,
              let script = try? String(contentsOf: folder.appendingPathComponent("cmd-\(number).js"), encoding: .utf8) else { return }
        running.insert(number)
        webView.callAsyncJavaScript(script, arguments: [:], in: nil, in: .page) { [folder] result in
            // `locked`: the lock's cover is over the page (the page below still runs scripts, so the scripts cannot see it themselves).
            let locked = webView.window?.subviews.contains { $0.accessibilityIdentifier == LockCover.coverName } ?? false
            var answer: [String: Any] = ["url": webView.url?.absoluteString ?? "", "locked": locked]
            switch result {
            case .success(let value): answer["value"] = JSONSerialization.isValidJSONObject([value]) ? value : String(describing: value)
            case .failure(let error): answer["error"] = String(describing: error)
            }
            let data = (try? JSONSerialization.data(withJSONObject: answer)) ?? Data("{}".utf8)
            let out = folder.appendingPathComponent("out-\(number).json")
            try? data.write(to: out.appendingPathExtension("tmp"))
            try? FileManager.default.moveItem(at: out.appendingPathExtension("tmp"), to: out)
        }
    }
}
#endif
