import Foundation
import HimawariCore
import ImageIO
import SwiftUI
import UniformTypeIdentifiers

enum AttachFailure: Error, Equatable {
    case unreadable
    case noLocation
    case problem(ChatAttachmentProblem)
    case imagesUnsupported
}

public enum AttachReader {
    static let jpegQuality: CGFloat = 0.85

    @concurrent
    public static func image(data: Data, name: String, id: String = OutgoingMessage.newId()) async -> ChatAttachment? {
        guard let jpeg = ImageDownsampling.jpeg(data, quality: jpegQuality) else { return nil }
        let original = try? ChatFileShelf.applicationSupport().keep(data, named: originalName(data, base: name), id: id)
        return ChatAttachment(id: id, name: name, content: .image(data: jpeg, mimeType: "image/jpeg", original: original), originalBytes: data.count)
    }

    static func originalName(_ data: Data, base: String) -> String {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let identifier = CGImageSourceGetType(source) as String?,
              let ext = UTType(identifier)?.preferredFilenameExtension
        else { return base }
        return "\(base).\(ext)"
    }

    @concurrent
    static func file(at url: URL, limits: AttachmentLimits) async throws -> ChatAttachment {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let name = url.lastPathComponent
        let size = (try? url.resourceValues(forKeys: [.fileSizeKey]))?.fileSize
        if let problem = ChatAttachmentPlanner.fileProblem(bytes: size, limits: limits) {
            throw problem == .fileUnreadable ? AttachFailure.unreadable : AttachFailure.problem(problem)
        }
        let type = UTType(filenameExtension: url.pathExtension) ?? .data
        if type.conforms(to: .image), limits.imageCharacters == 0 { throw AttachFailure.imagesUnsupported }
        if type.conforms(to: .image), let data = try? Data(contentsOf: url), let attachment = await image(data: data, name: name) {
            return attachment
        }
        let id = OutgoingMessage.newId()
        guard let kept = try? ChatFileShelf.applicationSupport().keep(copyOf: url, id: id) else { throw AttachFailure.unreadable }
        return ChatAttachment(id: id, name: name, content: .file(kept), originalBytes: kept.count)
    }
}
