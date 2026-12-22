import Foundation

extension DeviceAPI {
    public func uploadImage(
        _ data: Data,
        name: String,
        requestId: String,
        threadId: String,
        progress: @Sendable (ChatFileStage) -> Void = { _ in }
    ) async throws -> ChatFileUploaded {
        let digest = Hashing.sha256(data).prefix(Self.imageDigestBytes).map { String(format: "%02x", $0) }.joined()
        return try await uploadFile(ChatFileInMemory(data), name: name, requestId: "\(requestId)-image-\(digest)", threadId: threadId, asImage: true, progress: progress)
    }

    static let imageDigestBytes = 8

    public static func attachmentRequestId(_ requestId: String, index: Int) -> String {
        "\(requestId)-\(index)"
    }

    public func attach(_ pieces: [ContextPiece], requestId: String, threadId: String, limits: AttachmentLimits, progress: @escaping @Sendable (String, ChatFileStage) -> Void = { _, _ in }) async throws -> [MessageAttachment] {
        let sources = pieces.map { piece -> (piece: ContextPiece, source: any ChatFileBytes) in
            if let url = piece.fileURL {
                return (piece, ChatFileOnDisk(path: url.path, count: piece.bytes ?? 0))
            }
            return (piece, ChatFileInMemory(Data(piece.content.utf8)))
        }
        for (_, source) in sources {
            if let problem = ChatAttachmentPlanner.fileProblem(bytes: source.count, limits: limits) { throw problem }
        }
        var attachments: [MessageAttachment] = []
        for (index, item) in sources.enumerated() {
            let id = item.piece.id
            let done = try await uploadFile(item.source, name: item.piece.uploadName, requestId: Self.attachmentRequestId(requestId, index: index), threadId: threadId) { stage in
                progress(id, stage)
            }
            attachments.append(done.attachment())
        }
        return attachments
    }
}
