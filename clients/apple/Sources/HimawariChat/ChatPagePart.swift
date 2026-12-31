import HimawariCore
import HimawariDesign
import SwiftUI

struct ChatPagePart<Look: Equatable, Content: View>: View {
    let name: String
    let look: Look
    @ViewBuilder let content: () -> Content

    var body: some View {
        StableContent(key: look) {
            HoldsWhileCoveringScrolls { measured }
        }
    }

    private var measured: Content {
        MainWork.shared.note("chat-part")
        return MainWork.shared.measure(name) { content() }
    }
}

struct ChatPageLook: Equatable {
    let store: ObjectIdentifier
    let threadId: String
    let call: ObjectIdentifier?
    let insidePage: Bool
    let reduceMotion: Bool
}

struct ChatAvatarLook: Equatable {
    let page: ChatPageLook
    let focused: Bool
    let ownerAwaited: Int
    let opens: Bool
}

struct ChatEmptyLook: Equatable {
    let page: ChatPageLook
    let inCall: Bool
    let note: String?
}

struct ChatTasksLook: Equatable {
    let page: ChatPageLook
    let waiting: Int
}

struct ChatStopLook: Equatable {
    let picture: ObjectIdentifier?
    let stopping: Bool
    let wanted: Bool
    let offered: Bool
}

struct ChatComposerLook: Equatable {
    let page: ChatPageLook
    let stop: ChatStopLook
    let voice: Bool
    let placeholder: String?
    let limits: AttachmentLimits?
    let focused: Bool
    let dictating: Bool
    let inCall: Bool
    let typingInCall: Bool
    let opensTasks: Bool
    let waiting: Int
    let passwordCardWaiting: Bool
}

struct ChatPictureLook: Equatable {
    let page: ChatPageLook
    let stop: ChatStopLook
    let phone: ObjectIdentifier?
    let bottomInset: CGFloat
    let approvals: ApprovalCards
    let after: String?
}

struct ChatFollowUpLook: Equatable {
    let page: ChatPageLook
    let stop: ChatStopLook
    let looking: Bool
    let since: Date
}

struct ChatMacCommandsLook: Equatable {
    let avatar: ChatAvatarLook
    let stop: ChatStopLook
    let attaches: Bool
}
