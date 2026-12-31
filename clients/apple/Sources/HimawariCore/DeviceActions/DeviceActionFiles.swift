import Foundation

public enum DeviceActionFilePart: String, Sendable {
    case sheet
    case view
    case original
}

public protocol DeviceActionFileSending: Sendable {
    func send(_ source: any ChatFileBytes, as part: DeviceActionFilePart, named name: String, for actionId: String) async throws
}

public protocol DeviceActionFileFetching: Sendable {
    func handedOver(for actionId: String, sha256: String) async throws -> Data
}

extension DeviceAPI: DeviceActionFileFetching {
    public func handedOver(for actionId: String, sha256: String) async throws -> Data {
        let data = try await http.send(DeviceRequest(method: "GET", path: "\(Self.actionFilesRoute)/content/\(actionId)"))
        guard try Hashing.sha256Hex(ChatFileInMemory(data), pieceBytes: max(data.count, 1)) == sha256 else { throw ChatFileError.sourceChanged }
        return data
    }
}

extension DeviceAPI: DeviceActionFileSending {
    static let actionFilesRoute = "actions/files"

    public func send(_ source: any ChatFileBytes, as part: DeviceActionFilePart, named name: String, for actionId: String) async throws {
        struct Begin: Encodable {
            let actionId: String
            let part: String
            let name: String
            let bytes: Int
            let sha256: String
        }
        struct Complete: Encodable { let uploadId: String }
        try await deliver(source, begin: { digest in
            try JSONEncoder().encode(Begin(actionId: actionId, part: part.rawValue, name: MessageAttachments.cleanName(name), bytes: source.count, sha256: digest))
        }, complete: { uploadId in
            try JSONEncoder().encode(Complete(uploadId: uploadId))
        })
    }

    private func deliver(_ source: some ChatFileBytes, begin: (String) throws -> Data, complete: (String) throws -> Data) async throws {
        try await sendInPieces(source, route: Self.actionFilesRoute) { digest in
            try await beginUpload(Self.actionFilesRoute, body: try begin(digest), bytes: source.count)
        } complete: { uploadId in
            _ = try await http.send(DeviceRequest(method: "POST", path: "\(Self.actionFilesRoute)/complete", body: try complete(uploadId)))
        }
    }
}
