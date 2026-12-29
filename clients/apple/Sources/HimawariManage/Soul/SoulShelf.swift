import Foundation
import HimawariCore

@MainActor
final class SoulShelf {
    private(set) var details: [SoulVersionDetail]
    private let maximumCharacters: Int
    private let proposal: SoulProposal?

    init(details: [SoulVersionDetail], maximumCharacters: Int, proposal: SoulProposal? = nil) {
        self.details = details
        self.maximumCharacters = maximumCharacters
        self.proposal = proposal
    }

    var snapshot: SoulSnapshot {
        SoulSnapshot(
            version: details.last?.version ?? 0,
            text: details.last?.text ?? "",
            maximumCharacters: maximumCharacters,
            versions: details.reversed().map(item),
            proposal: proposal
        )
    }

    func detail(_ version: Int) -> SoulVersionDetail? {
        details.first { $0.version == version }.map { SoulVersionDetail(item($0), text: $0.text, changes: $0.changes, quotes: $0.quotes) }
    }

    func apply(_ edit: SoulEdit) {
        guard let last = details.last else { return }
        let number = last.version + 1
        switch edit {
        case .text(let text):
            add(SoulVersion(version: number, source: .ownerEdit, createdAt: Date(), current: true), text, after: last.text)
        case .version(let version):
            guard let old = detail(version) else { return }
            add(SoulVersion(version: number, source: .restored, restoredFrom: version, createdAt: Date(), current: true), old.text, after: last.text)
        }
    }

    private func item(_ detail: SoulVersionDetail) -> SoulVersion {
        SoulVersion(version: detail.version, source: detail.source, restoredFrom: detail.restoredFrom, createdAt: detail.createdAt, current: detail.version == details.last?.version)
    }

    private func add(_ version: SoulVersion, _ text: String, after earlier: String) {
        let old = earlier.split(whereSeparator: \.isNewline).map(String.init)
        let new = text.split(whereSeparator: \.isNewline).map(String.init)
        let changes = old.filter { !new.contains($0) }.map { SoulChange(before: $0, after: nil) }
            + new.filter { !old.contains($0) }.map { SoulChange(before: nil, after: $0) }
        details.append(SoulVersionDetail(version, text: text, changes: changes))
    }
}

#if DEBUG
extension SoulShelf {
    private static let long = "先给结论，再补必要的细节。简单的事几句话说完，不堆标题和列表。"
    private static let short = "只说结论。要细节时再展开。"

    private static func words(_ speaking: String) -> String {
        """
        说话
        \(speaking)
        自然、直接、真诚，像熟人。不客套，不说空话，不奉承。

        判断
        说实话，包括不爱听的。觉得不对就当面说哪里不对，再给更好的做法。
        不确定就说不确定，并说怎么核实。

        主动
        想到了先动手：查清、比好、写好草稿，办好一半再开口。

        克制
        其他拿不准要不要说的，就不说。
        """
    }

    static func demo(proposing: Bool = false) -> SoulShelf {
        let now = Date()
        return SoulShelf(
            details: [
                SoulVersionDetail(SoulVersion(version: 1, source: .factory, createdAt: now.addingTimeInterval(-400_000), current: false), text: words(long), changes: []),
                SoulVersionDetail(
                    SoulVersion(version: 2, source: .chat, createdAt: now.addingTimeInterval(-90_000), current: true),
                    text: words(short),
                    changes: [SoulChange(before: long, after: short)],
                    quotes: [SoulQuote(text: "以后跟我说话只说结论，我要细节再问你", saidAt: now.addingTimeInterval(-90_000))]
                ),
            ],
            maximumCharacters: 1_500,
            proposal: proposing ? SoulProposal(approvalId: "approval-soul", changes: []) : nil
        )
    }

    static func tooLong() -> SoulShelf {
        let shelf = demo()
        return SoulShelf(details: shelf.details, maximumCharacters: 100)
    }
}
#endif
