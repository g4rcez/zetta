import UIKit
import UniformTypeIdentifiers

/// "Zetta" in the share sheet of other apps. It copies what was shared (text, a link, pictures, files) into the folder this
/// extension and the app both own, opens the app, and closes. The app then asks which server and which bot or room it goes to;
/// nothing is sent from here.
///
/// The folder layout is the one `ShareInbox` reads (packages/mobile-shell): `item.json` and one file per entry. There is one slot.
final class ShareViewController: UIViewController {
    private static let group = "group.app.zettabot.mobile"
    private static let maxFiles = 10
    private static let maxFileBytes = 25 * 1024 * 1024
    private var started = false

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        let label = UILabel()
        let portuguese = (Locale.preferredLanguages.first ?? "en").lowercased().hasPrefix("pt")
        label.text = portuguese ? "Enviando para o Zetta…" : "Sending to Zetta…"
        label.font = .preferredFont(forTextStyle: .headline)
        label.adjustsFontForContentSizeCategory = true
        label.textAlignment = .center
        label.numberOfLines = 0
        let spinner = UIActivityIndicatorView(style: .medium)
        spinner.startAnimating()
        let stack = UIStackView(arrangedSubviews: [spinner, label])
        stack.axis = .vertical
        stack.spacing = 12
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            stack.leadingAnchor.constraint(equalTo: view.layoutMarginsGuide.leadingAnchor),
            stack.trailingAnchor.constraint(equalTo: view.layoutMarginsGuide.trailingAnchor)
        ])
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard !started else { return }
        started = true
        Task { @MainActor in
            let saved = await collect()
            if saved { openApp() }
            // The sheet stays a moment so the switch to the app is not a flash.
            try? await Task.sleep(nanoseconds: 300_000_000)
            extensionContext?.completeRequest(returningItems: nil)
        }
    }

    // MARK: - Reading what was shared

    private func collect() async -> Bool {
        guard let folder = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: Self.group)?
            .appendingPathComponent("share", isDirectory: true) else { return false }
        try? FileManager.default.removeItem(at: folder)
        guard (try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)) != nil else { return false }

        var texts: [String] = []
        var files: [[String: Any]] = []
        let items = extensionContext?.inputItems.compactMap { $0 as? NSExtensionItem } ?? []
        for item in items {
            for provider in item.attachments ?? [] {
                if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) || !isWords(provider) {
                    guard files.count < Self.maxFiles, let file = await copyFile(provider, to: folder, index: files.count) else { continue }
                    files.append(file)
                } else if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
                    if let url = try? await provider.loadItem(forTypeIdentifier: UTType.url.identifier) as? URL {
                        texts.append(url.absoluteString)
                    }
                } else if let text = try? await provider.loadItem(forTypeIdentifier: UTType.plainText.identifier) as? String {
                    texts.append(text)
                }
            }
            // A page shared from a browser often carries its title here and the address as an attachment.
            if let words = item.attributedContentText?.string, !words.isEmpty, !texts.contains(words) { texts.insert(words, at: 0) }
        }
        let text = String(texts.joined(separator: "\n").prefix(20_000))
        if text.isEmpty && files.isEmpty { return false }
        let json: [String: Any] = ["id": UUID().uuidString, "text": text, "files": files]
        guard let data = try? JSONSerialization.data(withJSONObject: json) else { return false }
        return (try? data.write(to: folder.appendingPathComponent("item.json"), options: .atomic)) != nil
    }

    /// A link or plain text, as opposed to a file.
    private func isWords(_ provider: NSItemProvider) -> Bool {
        provider.hasItemConformingToTypeIdentifier(UTType.url.identifier)
            || provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier)
    }

    private func copyFile(_ provider: NSItemProvider, to folder: URL, index: Int) async -> [String: Any]? {
        let wanted = [UTType.image, UTType.movie, UTType.audio, UTType.pdf, UTType.data]
        guard let type = wanted.first(where: { provider.hasItemConformingToTypeIdentifier($0.identifier) }) else { return nil }
        let stored = "f\(index)"
        let target = folder.appendingPathComponent(stored)
        return await withCheckedContinuation { done in
            // The system's copy is gone when this block returns, so the file is copied inside it.
            provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, _ in
                guard let url, let size = (try? url.resourceValues(forKeys: [.fileSizeKey]))?.fileSize,
                      size <= Self.maxFileBytes, (try? FileManager.default.copyItem(at: url, to: target)) != nil else {
                    return done.resume(returning: nil)
                }
                let kind = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
                let name = provider.suggestedName.map { suggested in
                    suggested.contains(".") || url.pathExtension.isEmpty ? suggested : "\(suggested).\(url.pathExtension)"
                } ?? url.lastPathComponent
                done.resume(returning: ["name": name, "type": kind, "size": size, "stored": stored])
            }
        }
    }

    // MARK: - Handing over to the app

    /// An extension has no `UIApplication.shared`; the one that hosts it is found up the responder chain.
    private func openApp() {
        guard let url = URL(string: "zetta://share") else { return }
        var responder: UIResponder? = self
        while let current = responder {
            if let application = current as? UIApplication {
                application.open(url, options: [:], completionHandler: nil)
                return
            }
            responder = current.next
        }
    }
}
