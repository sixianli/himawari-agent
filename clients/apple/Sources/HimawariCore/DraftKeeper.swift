import Foundation

struct KeptDraft: Codable, Sendable, Equatable {
    var text: String
    var quoting: String?
    var picked: PickedWords?
    var skill: NamedSkill?
    var attachments: [String]

    var isEmpty: Bool { text.isEmpty && quoting == nil && skill == nil && attachments.isEmpty }
}

@MainActor
public final class DraftKeeper {
    static let settle = Duration.milliseconds(300)

    private let disk: DraftDisk
    private let files: ChatFileShelf?
    private var drafts: [String: ComposerDraft] = [:]
    private var kept: [String: KeptDraft]
    private var unread: [String: [String]] = [:]
    private var waitingWords: [String] = []
    private var scheduled: Task<Void, Never>?
    private var reading: [String: Task<Void, Never>] = [:]

    public init(store: LocalStore, files: ChatFileShelf?) {
        self.files = files
        kept = DraftDisk.words(in: store)
        disk = DraftDisk(store: store, written: Set(kept.values.flatMap(\.attachments)))
    }

    public var attachmentIds: Set<String> { Set(kept.values.flatMap(\.attachments)) }

    public func draft(in threadId: String) -> ComposerDraft {
        if let open = drafts[threadId] { return open }
        let last = kept[threadId]
        let draft = ComposerDraft(text: last?.text ?? "", quoting: last?.quoting, picked: last?.picked, skill: last?.skill)
        drafts[threadId] = draft
        waitingWords.forEach(draft.add)
        let addedWords = !waitingWords.isEmpty
        waitingWords = []
        draft.changed = { [weak self] in self?.keepSoon() }
        if let ids = last?.attachments, !ids.isEmpty { bringBack(ids, to: draft, in: threadId) }
        if addedWords { keepSoon() }
        return draft
    }

    public func add(_ words: String, to threadId: String?) {
        guard let threadId else {
            waitingWords.append(words)
            return
        }
        draft(in: threadId).add(words)
    }

    private func bringBack(_ ids: [String], to draft: ComposerDraft, in threadId: String) {
        unread[threadId] = ids
        reading[threadId] = Task { [weak self, disk, files] in
            let found = await disk.attachments(ids)
            guard let self else { return }
            unread[threadId] = found.unreadable.isEmpty ? nil : found.unreadable
            draft.putBack(found.read.map { files?.found($0) ?? $0 })
            reading[threadId] = nil
            keepSoon()
        }
    }

    private func keepSoon() {
        guard scheduled == nil else { return }
        scheduled = Task { [weak self] in
            try? await Task.sleep(for: Self.settle)
            await self?.keepNow()
        }
    }

    func keepNow() async {
        scheduled = nil
        for (threadId, draft) in drafts {
            let last = KeptDraft(text: draft.wordsToKeep, quoting: draft.quoting, picked: draft.picked, skill: draft.skill, attachments: (unread[threadId] ?? []) + draft.attachments.map(\.id))
            kept[threadId] = last.isEmpty ? nil : last
        }
        await disk.keep(kept, attachments: drafts.values.flatMap(\.attachments))
    }

    func settled() async {
        for task in reading.values { await task.value }
        await scheduled?.value
    }
}

actor DraftDisk {
    static let wordsName = "drafts.json"

    static func attachmentName(_ id: String) -> String {
        "draft-attachment-\(ChatFileShelf.folderName(id)).json"
    }

    static func words(in store: LocalStore) -> [String: KeptDraft] {
        store.read(wordsName).flatMap { try? JSONDecoder().decode([String: KeptDraft].self, from: $0) } ?? [:]
    }

    private let store: LocalStore
    private var written: Set<String>

    init(store: LocalStore, written: Set<String>) {
        self.store = store
        self.written = written
    }

    func keep(_ drafts: [String: KeptDraft], attachments: [ChatAttachment]) {
        for attachment in attachments where !written.contains(attachment.id) {
            guard let data = try? JSONEncoder().encode(attachment),
                  (try? store.write(Self.attachmentName(attachment.id), data)) != nil
            else { continue }
            written.insert(attachment.id)
        }
        guard (try? store.write(Self.wordsName, drafts.isEmpty ? nil : JSONEncoder().encode(drafts))) != nil else { return }
        let wanted = Set(drafts.values.flatMap(\.attachments))
        for id in written.subtracting(wanted) where (try? store.write(Self.attachmentName(id), nil)) != nil {
            written.remove(id)
        }
    }

    func attachments(_ ids: [String]) -> (read: [ChatAttachment], unreadable: [String]) {
        var read: [ChatAttachment] = []
        var unreadable: [String] = []
        for id in ids {
            let name = Self.attachmentName(id)
            if let data = store.read(name) {
                if let attachment = try? JSONDecoder().decode(ChatAttachment.self, from: data) { read.append(attachment) }
            } else if store.contains(name) {
                unreadable.append(id)
            }
        }
        return (read, unreadable)
    }
}
