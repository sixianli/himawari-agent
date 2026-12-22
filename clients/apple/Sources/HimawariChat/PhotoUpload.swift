import HimawariCore
import HimawariDesign
import SwiftUI

struct PhotoUpload: Equatable {
    let received: Int
    let total: Int
    let paused: Bool

    init?(_ status: ChatFileStatus?) {
        guard case let .uploading(received, total) = status?.stage, total > 0 else { return nil }
        self.init(received: received, total: total, paused: status?.paused == true)
    }

    private init(received: Int, total: Int, paused: Bool) {
        self.received = min(received, total)
        self.total = total
        self.paused = paused
    }

    var fraction: Double { Double(received) / Double(total) }

    static func all(in text: String, status: (String) -> ChatFileStatus?) -> PhotoUpload? {
        let photos = MessageAttachments.shown(text).attachments.filter { $0.kind == .image }.map { status($0.ref) }
        var received = 0
        var total = 0
        for photo in photos {
            switch photo?.stage {
            case let .uploading(sent, size):
                received += min(sent, size)
                total += size
            case let .placing(size), let .done(size, _):
                received += size
                total += size
            case nil:
                continue
            }
        }
        guard total > 0, received < total else { return nil }
        return PhotoUpload(received: received, total: total, paused: photos.contains { $0?.paused == true })
    }

    func line(online: Bool) -> String {
        guard paused else { return L.format("chat.photo.sent", ChatFileSize.pair(received, of: total)) }
        return L.format(online ? "chat.photo.paused" : "chat.photo.offline", ChatFileSize.text(received))
    }
}

struct PhotoUploadVeil: View {
    let upload: PhotoUpload?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack {
            if let upload {
                UploadRing(fraction: upload.fraction)
            }
        }
        .animation(reduceMotion ? nil : .easeOut(duration: DesignTokens.Chat.composerSwapSeconds), value: upload)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}
