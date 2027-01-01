import Foundation

public enum ContextPieceSource: String, Codable, Sendable, Equatable {
    case frontApp
    case document
    case selection
    case droppedFile
}

public struct ContextPiece: Codable, Sendable, Equatable, Identifiable {
    public let id: String
    public let source: ContextPieceSource
    public let name: String
    public let content: String
    public let kind: AttachmentKind
    public let bytes: Int?
    public let fileURL: URL?
    public let bundleId: String?

    public init(id: String = OutgoingMessage.newId(), source: ContextPieceSource, name: String, content: String, kind: AttachmentKind = .text, bytes: Int? = nil, fileURL: URL? = nil, bundleId: String? = nil) {
        self.id = id
        self.source = source
        self.name = MessageAttachments.cleanName(name)
        self.content = content
        self.kind = kind
        self.bytes = bytes
        self.fileURL = fileURL
        self.bundleId = bundleId
    }

    public var uploadName: String {
        guard fileURL == nil, URL(fileURLWithPath: name).pathExtension.isEmpty else { return name }
        return name + ".txt"
    }
}

public struct FrontApp: Sendable, Equatable {
    public let name: String
    public let bundleId: String?

    public init(name: String, bundleId: String?) {
        self.name = name
        self.bundleId = bundleId
    }
}

public struct ContextSnapshot: Sendable, Equatable {
    public var frontApp: FrontApp?
    public var document: URL?
    public var selection: String?

    public init(frontApp: FrontApp? = nil, document: URL? = nil, selection: String? = nil) {
        self.frontApp = frontApp
        self.document = document
        self.selection = selection
    }
}

public struct ContextLabels: Sendable {
    public let frontApp: @Sendable (FrontApp) -> String
    public let selection: @Sendable (Int) -> String

    public init(frontApp: @escaping @Sendable (FrontApp) -> String, selection: @escaping @Sendable (Int) -> String) {
        self.frontApp = frontApp
        self.selection = selection
    }
}

public enum ContextGathering {
    public static func pieces(
        from snapshot: ContextSnapshot,
        seesFrontmost: Bool,
        labels: ContextLabels,
        fileSize: (URL) -> Int?
    ) -> [ContextPiece] {
        var pieces: [ContextPiece] = []
        if seesFrontmost, let app = snapshot.frontApp {
            let content = app.bundleId.map { "\(app.name) (\($0))" } ?? app.name
            pieces.append(ContextPiece(source: .frontApp, name: labels.frontApp(app), content: content, bundleId: app.bundleId))
        }
        if seesFrontmost, let document = snapshot.document, document.isFileURL {
            pieces.append(filePiece(document, source: .document, bytes: fileSize(document)))
        }
        if let selection = snapshot.selection?.trimmingCharacters(in: .whitespacesAndNewlines), !selection.isEmpty {
            pieces.append(ContextPiece(source: .selection, name: labels.selection(lineCount(selection)), content: selection))
        }
        return pieces
    }

    public static func filePiece(_ url: URL, source: ContextPieceSource, bytes: Int?) -> ContextPiece {
        ContextPiece(source: source, name: url.lastPathComponent, content: "", kind: .file, bytes: bytes, fileURL: url)
    }

    public static func fileSize(_ url: URL) -> Int? {
        let values = try? url.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey])
        guard values?.isRegularFile == true else { return nil }
        return values?.fileSize
    }

    public static func lineCount(_ text: String) -> Int {
        text.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline).count
    }

    public static func merge(_ current: [ContextPiece], adding new: [ContextPiece]) -> [ContextPiece] {
        merge(current, adding: new, limit: nil).pieces
    }

    public static func merge(_ current: [ContextPiece], adding new: [ContextPiece], limit: Int?) -> (pieces: [ContextPiece], overflowed: Bool) {
        var result = current
        var overflowed = false
        for piece in new where !result.contains(where: { $0.fileURL != nil && $0.fileURL == piece.fileURL }) {
            if let limit, result.count >= limit {
                overflowed = true
                continue
            }
            result.append(piece)
        }
        return (result, overflowed)
    }
}
