#if os(macOS) && DEBUG
import HimawariCore

extension ChatSide {
    public func showDemoSteps(of store: ChatStore, in threadId: String) {
        guard let answer = store.messages(in: threadId).last(where: { store.finishedSteps(of: $0, in: threadId) != nil }), let runId = answer.runId else { return }
        open(.steps(ShownSteps(id: answer.messageId, runId: runId)))
    }

    public func showDemoFile(of store: ChatStore, in threadId: String) {
        guard let file = store.messages(in: threadId).flatMap(\.files).first else { return }
        open(.file(file))
    }

    public func showBackground() {
        open(.background)
    }
}
#endif
