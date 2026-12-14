import Foundation
import HimawariCore

enum E2EAttachment {
    static let bytesVariable = "HIMAWARI_E2E_ATTACH_BYTES"
    static let nameVariable = "HIMAWARI_E2E_ATTACH_NAME"
    static let launched = requested()

    static func requested(_ environment: [String: String] = ProcessInfo.processInfo.environment) -> [ChatAttachment] {
        guard let raw = environment[bytesVariable], let bytes = Int(raw), bytes > 0,
              let shelf = try? ChatFileShelf.applicationSupport()
        else { return [] }
        let name = environment[nameVariable] ?? "e2e-attachment.md"
        let id = "e2e-attachment-\(bytes)"
        guard let kept = try? shelf.keep(content(bytes: bytes), named: name, id: id) else { return [] }
        return [ChatAttachment(id: id, name: name, content: .file(kept), originalBytes: bytes)]
    }

    static func content(bytes: Int) -> Data {
        var data = Data(capacity: bytes)
        var line = 1
        while data.count < bytes {
            data.append(contentsOf: Array("## \(line) memory line \(line)\n".utf8))
            line += 1
        }
        return data.prefix(bytes)
    }
}
