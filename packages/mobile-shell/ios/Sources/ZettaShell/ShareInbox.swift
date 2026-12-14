import Foundation

/// What another app shared to Zetta and has not been sent yet. The share extension (`apps/mobile/ios/App/ZettaShare`) writes it into
/// the folder the app and the extension both own, and opens the app; the app reads it from here. There is one slot: a new share
/// replaces the one before it.
///
/// The folder holds `item.json` (`{ "id", "text", "files": [{ "name", "type", "size", "stored" }] }`) and one file per entry, named by
/// `stored`. The extension has the same layout in its own source, because it cannot link this package.
enum ShareInbox {
    static let group = "group.app.zettabot.mobile"
    static let maxFiles = 10
    static let maxFileBytes = 25 * 1024 * 1024

    struct File {
        let name: String
        let type: String
        let size: Int
        let stored: String
    }

    struct Item {
        let id: String
        let text: String
        let files: [File]

        /// What a page is told: never where the files are kept.
        var summary: [String: Any] {
            ["id": id, "text": text, "files": files.map { ["name": $0.name, "type": $0.type, "size": $0.size] }]
        }
    }

    static var folder: URL? {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)?
            .appendingPathComponent("share", isDirectory: true)
    }

    static func pending() -> Item? {
        guard let folder, let data = try? Data(contentsOf: folder.appendingPathComponent("item.json")),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let id = json["id"] as? String, !id.isEmpty else { return nil }
        let files = (json["files"] as? [[String: Any]] ?? []).prefix(maxFiles).compactMap { row -> File? in
            // `stored` is a name the extension chose; anything that could leave the folder is not one of ours.
            guard let stored = row["stored"] as? String, !stored.isEmpty, !stored.contains("/"), !stored.hasPrefix("."),
                  let name = row["name"] as? String else { return nil }
            return File(name: String(name.prefix(200)), type: row["type"] as? String ?? "application/octet-stream",
                        size: row["size"] as? Int ?? 0, stored: stored)
        }
        let text = String((json["text"] as? String ?? "").prefix(20_000))
        if text.isEmpty && files.isEmpty { return nil }
        return Item(id: id, text: text, files: files)
    }

    /// One file of the waiting share, or nil when it is gone, is not part of this share or is larger than a share may carry.
    static func data(of item: Item, index: Int) -> Data? {
        guard let folder, item.files.indices.contains(index) else { return nil }
        let url = folder.appendingPathComponent(item.files[index].stored)
        guard let size = (try? url.resourceValues(forKeys: [.fileSizeKey]))?.fileSize, size <= maxFileBytes else { return nil }
        return try? Data(contentsOf: url)
    }

    static func discard() {
        guard let folder else { return }
        try? FileManager.default.removeItem(at: folder)
    }
}
