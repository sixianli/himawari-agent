import Foundation
import HimawariCore
import SwiftUI

@MainActor
public protocol ChatVoiceInput: AnyObject, Sendable {
    func start(onText: @escaping @MainActor (String) -> Void) async throws
    func finish() async -> String
    func cancel() async
}

extension EnvironmentValues {
    @Entry public var chatVoice: (any ChatVoiceInput)? = nil
    @Entry public var chatOpensAttachSheet = false
    @Entry public var chatReadsPhotoLibrary = true
    @Entry public var chatStartsWithAttachments: [ChatAttachment] = []
    @Entry public var chatOpensSelectText: String? = nil
    @Entry public var chatShowsCopied = false
    @Entry public var chatStartsReplyTo: String? = nil
    @Entry public var chatAttachLimits: AttachmentLimits? = nil
    @Entry public var chatFilePreview: (@MainActor @Sendable (_ file: MessageFile) async -> URL?)? = nil
    @Entry public var chatAttachmentImage: (@MainActor @Sendable (_ ref: String) async -> Data?)? = nil
    @Entry public var chatFileStatus: (@MainActor (_ ref: String) -> ChatFileStatus?)? = nil
    @Entry public var chatPreparingProblem: (@MainActor (_ messageId: String) -> String?)? = nil
    @Entry public var chatOwnerAwaited = false
    @Entry public var chatApprovalCard: (@MainActor (_ runId: String, _ openList: @escaping () -> Void) -> AnyView)? = nil
    @Entry public var chatApprovalRuns: Set<String> = []
    @Entry public var chatBrowserHandBack: BrowserHandBack? = nil
    @Entry public var chatStopRun: (@MainActor @Sendable (_ threadId: String, _ run: ThreadRunSummary) async throws -> Void)? = nil
    @Entry public var chatRoundDeletion: ChatRoundDeletion? = nil
    @Entry public var chatStartsPicking: Set<String>? = nil
    @Entry public var chatStopBackground: (@MainActor @Sendable (_ threadId: String, _ matter: String?) async throws -> Void)? = nil
    @Entry public var chatOpensMemoryBatch: (@MainActor (_ batchIds: [String]) -> Void)? = nil
    @Entry public var chatLaunchOption: (@MainActor @Sendable (_ launch: String) async throws -> Void)? = nil
    @Entry public var chatChooseOption: (@MainActor @Sendable (_ threadId: String, _ message: ThreadMessage, _ item: MessageOptions.Item) async throws -> Void)? = nil
}

#if DEBUG
@MainActor
public final class DemoVoice: ChatVoiceInput {
    public init() {}
    public func start(onText: @escaping @MainActor (String) -> Void) async throws {}
    public func finish() async -> String { "" }
    public func cancel() async {}
}
#endif
