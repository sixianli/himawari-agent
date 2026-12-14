import Foundation

public enum AttachmentUpload: String, Codable, Sendable {
    case text
    case image
}

extension DeviceAPI {
    public func uploadAttachment(requestId: String, content: String, as upload: AttachmentUpload) async throws -> String {
        struct Body: Encodable {
            let requestId: String
            let content: String
            let `as`: AttachmentUpload
        }
        struct Reply: Decodable { let ref: String }
        let body = try JSONEncoder().encode(Body(requestId: requestId, content: content, as: upload))
        let data = try await http.send(DeviceRequest(method: "POST", path: "attachments", body: body))
        let ref = try decode(Reply.self, data).ref
        guard !ref.isEmpty, !ref.contains(where: { $0.isWhitespace || "\"<>".contains($0) }) else {
            throw DeviceAPIError.invalidResponse
        }
        return ref
    }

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
