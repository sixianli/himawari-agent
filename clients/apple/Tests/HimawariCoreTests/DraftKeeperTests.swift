import Foundation
@testable import HimawariCore
import Testing

@MainActor
@Suite struct DraftKeeperTests {
    private let thread = "thread-main"
    private let store = MemoryLocalStore()

    private func photo(_ id: String, bytes: Int = 8) -> ChatAttachment {
        ChatAttachment(id: id, name: "\(id).jpg", content: .image(data: Data(repeating: 7, count: bytes), mimeType: "image/jpeg"))
    }

    private func relaunched(_ files: ChatFileShelf? = nil) async -> ComposerDraft {
        let keeper = DraftKeeper(store: store, files: files)
        let draft = keeper.draft(in: thread)
        await keeper.settled()
        return draft
    }

    @Test func whatWasWrittenAndAttachedIsStillThereAfterTheAppWasKilled() async {
        let keeper = DraftKeeper(store: store, files: nil)
        let draft = keeper.draft(in: thread)
        draft.text = "周五去大阪，先订"
        draft.quoting = "message-1"
        draft.attachments = [photo("a"), photo("b")]
        await keeper.settled()

        let back = await relaunched()
        #expect(back.text == "周五去大阪，先订")
        #expect(back.quoting == "message-1")
        #expect(back.attachments == [photo("a"), photo("b")])
        #expect(back.hasContent)
    }

    @Test func aReplyToAFewWordsComesBackAfterARelaunchAndReplyingToAnotherMessageForgetsThem() async {
        let keeper = DraftKeeper(store: store, files: nil)
        let draft = keeper.draft(in: thread)
        draft.quote("message-1", picked: PickedWords(from: 3, until: 8))
        await keeper.settled()

        let back = await relaunched()
        #expect(back.quoting == "message-1")
        #expect(back.picked == PickedWords(from: 3, until: 8))

        back.quoting = "message-2"
        #expect(back.picked == nil)
    }

    @Test func aDraftKeptBeforeWordsCouldBePickedStillOpens() async {
        try? store.write(DraftDisk.wordsName, Data(#"{"\#(thread)":{"text":"带伞吗","quoting":"message-1","attachments":[]}}"#.utf8))
        let back = await relaunched()
        #expect(back.text == "带伞吗")
        #expect(back.quoting == "message-1")
        #expect(back.picked == nil)
    }

    @Test func aHeldPasswordIsNotKeptOnDiskAndTheWordsAroundItAre() async {
        let keeper = DraftKeeper(store: store, files: nil)
        let draft = keeper.draft(in: thread)
        draft.text = "周五看电影，密码是Blue7River，先订"
        await keeper.settled()
        #expect(draft.holdBack(draft.text))
        await keeper.settled()
        let words = store.read(DraftDisk.wordsName).map { String(decoding: $0, as: UTF8.self) }
        #expect(words?.contains("Blue7River") == false)
        #expect(await relaunched().text == "周五看电影，密码是，先订")
        #expect(draft.text == "周五看电影，密码是Blue7River，先订")
    }

    @Test func aNamedSkillIsStillThereAfterTheAppWasKilledAndGoneOnceItWasSent() async {
        let skill = NamedSkill(name: "expense-report", title: "做报销表")
        let keeper = DraftKeeper(store: store, files: nil)
        let draft = keeper.draft(in: thread)
        draft.name(skill)
        await keeper.settled()
        #expect(await relaunched().skill == skill)

        draft.skill = nil
        await keeper.settled()
        #expect(await relaunched().skill == nil)
    }

    @Test func aDraftKeptBeforeSkillsCouldBeNamedStillOpens() async throws {
        try store.write(DraftDisk.wordsName, Data(#"{"thread-main":{"text":"周五去大阪","attachments":[]}}"#.utf8))
        let back = await relaunched()
        #expect(back.text == "周五去大阪")
        #expect(back.skill == nil)
    }

    @Test func whatWasSentDoesNotComeBack() async {
        let keeper = DraftKeeper(store: store, files: nil)
        let draft = keeper.draft(in: thread)
        draft.text = "发出去"
        draft.quoting = "message-1"
        draft.attachments = [photo("a")]
        await keeper.settled()
        draft.text = ""
        draft.quoting = nil
        draft.detach([photo("a")])
        await keeper.settled()

        let back = await relaunched()
        #expect(!back.hasContent)
        #expect(back.quoting == nil)
        #expect(!store.contains(DraftDisk.wordsName))
        #expect(!store.contains(DraftDisk.attachmentName("a")))
    }

    @Test func aFailedSendPutsThePhotoBackAndItIsKeptAgain() async {
        let keeper = DraftKeeper(store: store, files: nil)
        let draft = keeper.draft(in: thread)
        draft.attachments = [photo("a")]
        await keeper.settled()
        draft.detach("a")
        await keeper.settled()
        draft.putBack([photo("a")])
        await keeper.settled()

        #expect(await relaunched().attachments == [photo("a")])
    }

    @Test func writingMoreWordsNeverWritesThePhotosAgain() async {
        let counted = CountingStore(store)
        let keeper = DraftKeeper(store: counted, files: nil)
        let draft = keeper.draft(in: thread)
        draft.attachments = [photo("a", bytes: 1_000_000)]
        await keeper.settled()
        for letter in "几点出门去车站" {
            draft.text.append(letter)
            await keeper.keepNow()
        }
        #expect(counted.writes(of: DraftDisk.attachmentName("a")) == 1)
        #expect(counted.writes(of: DraftDisk.wordsName) >= 7)
    }

    @Test func manyLettersAtOnceAreWrittenTogether() async {
        let counted = CountingStore(store)
        let keeper = DraftKeeper(store: counted, files: nil)
        let draft = keeper.draft(in: thread)
        for _ in 0..<200 { draft.text.append("字") }
        await keeper.settled()
        #expect(counted.writes(of: DraftDisk.wordsName) == 1)
        #expect(await relaunched().text.count == 200)
    }

    @Test func wordsFromAnotherPageAreAddedBelowWhatIsAlreadyWritten() async {
        let keeper = DraftKeeper(store: store, files: nil)
        let draft = keeper.draft(in: thread)
        draft.text = "我正在写的话"
        draft.attachments = [photo("a")]
        keeper.add("把这条规则改一下：", to: thread)
        #expect(keeper.draft(in: thread) === draft)
        #expect(draft.text == "我正在写的话\n把这条规则改一下：")
        #expect(draft.attachments == [photo("a")])

        draft.text = "  "
        keeper.add("把这条规则改一下：", to: thread)
        #expect(draft.text == "把这条规则改一下：")
        keeper.add("", to: thread)
        #expect(draft.text == "把这条规则改一下：")
    }

    @Test func wordsSaidBeforeTheChatIsFoundWaitForIt() async {
        let keeper = DraftKeeper(store: store, files: nil)
        keeper.add("把这条规则改一下：", to: nil)
        let draft = keeper.draft(in: thread)
        #expect(draft.text == "把这条规则改一下：")
        await keeper.settled()
        #expect(await relaunched().text == "把这条规则改一下：")
    }

    @Test func anotherChatsDraftIsLeftAlone() async {
        let keeper = DraftKeeper(store: store, files: nil)
        keeper.draft(in: "thread-other").text = "别的对话"
        keeper.draft(in: "thread-other").attachments = [photo("other")]
        await keeper.settled()

        let next = DraftKeeper(store: store, files: nil)
        next.draft(in: thread).text = "这个对话"
        await next.settled()

        let last = DraftKeeper(store: store, files: nil)
        #expect(last.attachmentIds == ["other"])
        let other = last.draft(in: "thread-other")
        await last.settled()
        #expect(other.text == "别的对话")
        #expect(other.attachments == [photo("other")])
        #expect(last.draft(in: thread).text == "这个对话")
    }

    @Test func aPhotoThatCannotBeReadYetIsNotThrownAway() async {
        let keeper = DraftKeeper(store: store, files: nil)
        keeper.draft(in: thread).attachments = [photo("a"), photo("b")]
        await keeper.settled()

        let locked = CountingStore(store)
        locked.unreadable = [DraftDisk.attachmentName("a")]
        let whileLocked = DraftKeeper(store: locked, files: nil)
        let draft = whileLocked.draft(in: thread)
        await whileLocked.settled()
        #expect(draft.attachments == [photo("b")])
        draft.text = "锁屏时写的"
        await whileLocked.settled()

        let back = await relaunched()
        #expect(back.attachments == [photo("a"), photo("b")])
        #expect(back.text == "锁屏时写的")
    }

    @Test func theFileBehindAnAttachmentIsKeptAndFoundAfterTheAppFolderMoved() async throws {
        let base = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: base) }
        let before = ChatFileShelf(directory: base.appendingPathComponent("before", isDirectory: true))
        let kept = try before.keep(Data("行程".utf8), named: "行程.txt", id: "file-1")
        let keeper = DraftKeeper(store: store, files: before)
        keeper.draft(in: thread).attachments = [ChatAttachment(id: "file-1", name: "行程.txt", content: .file(kept))]
        await keeper.settled()
        #expect(DraftKeeper(store: store, files: before).attachmentIds == ["file-1"])

        let after = ChatFileShelf(directory: base.appendingPathComponent("after", isDirectory: true))
        try FileManager.default.moveItem(at: before.directory, to: after.directory)
        let back = await relaunched(after)
        let file = try #require(back.attachments.first?.file)
        #expect(try file.read(offset: 0, length: file.count) == Data("行程".utf8))
    }
}

private final class CountingStore: LocalStore, @unchecked Sendable {
    private let inner: MemoryLocalStore
    private let lock = NSLock()
    private var counts: [String: Int] = [:]
    var unreadable: Set<String> = []

    init(_ inner: MemoryLocalStore) {
        self.inner = inner
    }

    func writes(of name: String) -> Int { lock.withLock { counts[name, default: 0] } }
    func read(_ name: String) -> Data? { unreadable.contains(name) ? nil : inner.read(name) }
    func contains(_ name: String) -> Bool { inner.contains(name) }
    func names() -> [String] { inner.names() }

    func write(_ name: String, _ data: Data?) throws {
        lock.withLock { counts[name, default: 0] += 1 }
        try inner.write(name, data)
    }

    func removeAll() throws { try inner.removeAll() }
}
