import Foundation
import HimawariCore
import SwiftUI

@MainActor
public protocol ChatVoiceInput: AnyObject, Sendable {
    func levels() -> [Double]
    func start(onText: @escaping @MainActor (String) -> Void) async throws
    func finish() async -> String
    func cancel() async
}

public enum ChatVoiceProblem: Error {
    case microphoneDenied
}

extension EnvironmentValues {
    @Entry public var chatVoice: (any ChatVoiceInput)? = nil
    @Entry public var chatCall: VoiceConversation? = nil
    @Entry public var chatSightPicture: (@MainActor (CallCamera) -> AnyView)? = nil
    @Entry public var chatStartsDictating = false
    @Entry public var chatInsidePage = false
    @Entry public var chatPlaceholder: String? = nil
    @Entry public var chatEmptyNote: String? = nil
    @Entry public var chatOpensAttachSheet = false
    @Entry public var chatReadsPhotoLibrary = true
    @Entry public var chatStartsWithAttachments: [ChatAttachment] = []
    @Entry public var chatOpensSelectText: String? = nil
    @Entry public var chatShowsCopied = false
    @Entry public var chatShowsSentTimes = false
    @Entry public var chatStartsReplyTo: String? = nil
    @Entry public var chatAttachLimits: AttachmentLimits? = nil
    @Entry public var chatFilePreview: (@MainActor @Sendable (_ file: MessageFile) async -> URL?)? = nil
    @Entry public var chatAttachmentImage: (@MainActor @Sendable (_ ref: String) async -> Data?)? = nil
    @Entry public var chatFileStatus: (@MainActor (_ ref: String) -> ChatFileStatus?)? = nil
    @Entry public var chatOpenSentFile: (@MainActor @Sendable (_ attachment: ShownAttachment) async throws -> URL)? = nil
    @Entry public var chatPreparingProblem: (@MainActor (_ messageId: String) -> String?)? = nil
    @Entry public var chatAwaitingOwner = 0
    @Entry public var chatOwedReady = 0
    @Entry public var chatApprovalCard: (@MainActor (_ runId: String, _ openList: @escaping () -> Void, _ leavePage: @escaping () -> Void) -> AnyView)? = nil
    @Entry public var chatProjectCard: (@MainActor (_ projectId: String) -> AnyView)? = nil
    @Entry public var chatApprovalRuns: Set<String> = []
    @Entry public var chatBrowserHandBack: BrowserHandBack? = nil
    @Entry public var chatStopRun: (@MainActor @Sendable (_ threadId: String, _ run: ThreadRunSummary) async throws -> Void)? = nil
    @Entry public var chatRoundDeletion: ChatRoundDeletion? = nil
    @Entry public var chatStartsPicking: Set<String>? = nil
    @Entry public var chatTryAgain: (@Sendable (_ threadId: String, _ runId: String) async throws -> Void)? = nil
    @Entry public var chatPlaceWords: PlaceWords? = nil
    @Entry public var chatStopBackground: (@MainActor @Sendable (_ threadId: String, _ matter: String?) async throws -> Void)? = nil
    @Entry public var chatOpensMemoryBatch: (@MainActor (_ batchIds: [String]) -> Void)? = nil
    @Entry public var chatOpensLetters: (@MainActor (_ letters: [MessageLetter]) -> Void)? = nil
    @Entry public var chatOpensMain: (@MainActor () -> Void)? = nil
    @Entry public var chatOpensModels: (@MainActor () -> Void)? = nil
    @Entry public var chatOpensSoul: (@MainActor @Sendable () -> Void)? = nil
    @Entry public var chatUndoesSoul: (@MainActor @Sendable (_ notice: SoulNotice) async throws -> Void)? = nil
    @Entry public var chatOpensSkill: (@MainActor @Sendable (_ name: String) -> Void)? = nil
    @Entry public var chatNamableSkills: (@MainActor @Sendable () async -> [NamedSkill])? = nil
    @Entry public var chatOpensOwed: (@MainActor (_ itemIds: [String]) -> Void)? = nil
    @Entry public var chatLaunchOption: (@MainActor @Sendable (_ launch: String) async throws -> Void)? = nil
    @Entry public var chatChooseOption: (@MainActor @Sendable (_ threadId: String, _ message: ThreadMessage, _ item: MessageOptions.Item) async throws -> Void)? = nil
}

#if DEBUG
@MainActor
public final class DemoVoice: ChatVoiceInput {
    private let words: String
    private var speaking: Task<Void, Never>?
    private var heard = ""

    public init(words: String = "") {
        self.words = words
    }

    public func levels() -> [Double] { words.isEmpty ? [] : [0.35, 1, 0.65, 0.2] }

    public func start(onText: @escaping @MainActor (String) -> Void) async throws {
        heard = ""
        speaking = Task { [weak self, words] in
            for index in words.indices {
                try? await Task.sleep(for: .milliseconds(40))
                guard !Task.isCancelled else { return }
                let said = String(words[...index])
                self?.heard = said
                onText(said)
            }
        }
    }

    public func finish() async -> String {
        speaking?.cancel()
        return heard
    }

    public func cancel() async {
        speaking?.cancel()
        heard = ""
    }
}
#endif
