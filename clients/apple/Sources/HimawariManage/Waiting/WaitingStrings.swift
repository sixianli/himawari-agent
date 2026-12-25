import Foundation

extension M {
    static func agentSent(_ name: String, _ count: Int) -> String {
        text("\(name) 送来 \(count) 条记忆", ja: "\(name) から記憶が \(count) 件", en: "\(name) sent \(count) \(count == 1 ? "memory" : "memories")")
    }
    static func agentSentTitle(_ name: String) -> String { text("\(name) 送来的", ja: "\(name) から届いたもの", en: "From \(name)") }
    static var declineMemories: String { text("不要", ja: "保存しない", en: "Don't Save") }
    static var saveMemories: String { text("存下", ja: "保存", en: "Save") }
    static var declineAllMemories: String { text("都不要", ja: "すべて保存しない", en: "Save None") }
    static func saveSomeMemories(_ count: Int) -> String { text("存下 \(count) 条", ja: "\(count) 件を保存", en: "Save \(count)") }
    static func projectNotesAsk(_ name: String) -> String {
        text("\(name) 想放一个项目的笔记进来", ja: "\(name) がプロジェクトのメモを入れたいそうです", en: "\(name) wants to add notes from a project")
    }
    static func projectNotesName(_ name: String?) -> String {
        let shown = name ?? unnamedProject
        return text("项目：\(shown)", ja: "プロジェクト：\(shown)", en: "Project: \(shown)")
    }
    static var projectNotesUse: String {
        text("只给别的 agent 查，不进你的记忆。以后这个项目的不再问。", ja: "ほかの agent が調べるためだけに使い、あなたの記憶には入りません。このプロジェクトについては今後確認しません。", en: "Only for other agents to look up; it doesn't go into your memories. You won't be asked about this project again.")
    }
    static var unnamedProject: String { text("没起名的项目", ja: "名前のないプロジェクト", en: "Unnamed project") }
    static var declineProject: String { text("不要", ja: "入れない", en: "Don't Add") }
    static var approveProject: String { text("放进来", ja: "入れる", en: "Add") }
    static func batchOutcome(saved: Int, declined: Int) -> String {
        if saved == 0 { return text("没要", ja: "保存しませんでした", en: "Not saved") }
        if declined == 0 { return text("存下 \(saved) 条", ja: "\(saved) 件を保存", en: "Saved \(saved)") }
        return text("存下 \(saved) 条，\(declined) 条没要", ja: "\(saved) 件を保存、\(declined) 件は保存せず", en: "Saved \(saved), \(declined) not saved")
    }
    static func projectNotesHandled(_ project: String?, _ agent: String) -> String {
        let shown = project ?? unnamedProject
        return text("\(agent) 的项目笔记“\(shown)”", ja: "\(agent) のプロジェクトメモ「\(shown)」", en: "Project notes “\(shown)” from \(agent)")
    }
    static func projectOutcome(_ approval: AgentProjectApproval) -> String {
        switch approval {
        case .approved: text("放进来了", ja: "入れました", en: "Added")
        case .declined: text("你点了不要", ja: "入れないを選びました", en: "You chose not to add it")
        case .pending: L.text("approval.status.pending")
        }
    }
    static var savedOnes: String { text("存下的", ja: "保存したもの", en: "Saved") }
    static var declinedOnes: String { text("没要的", ja: "保存しなかったもの", en: "Not saved") }
    static var reopenBatch: String { text("撤销，重新选", ja: "取り消して選び直す", en: "Undo and Choose Again") }
    static var reopenBatchDetail: String {
        text("存下的会从记忆里拿走，这一批回到“等你同意”。", ja: "保存したものは記憶から外れ、このまとまりは「同意待ち」に戻ります。", en: "What was saved leaves your memories, and this batch goes back to waiting for you.")
    }
    static var memoryGone: String { text("这条已经删了", ja: "これは削除済みです", en: "This one was deleted") }

    static func confirmSaveFromAgent(_ count: Int, _ name: String) -> String {
        text("存下 \(name) 送来的 \(count) 条记忆", ja: "\(name) から届いた記憶 \(count) 件を保存", en: "Save \(count) \(count == 1 ? "memory" : "memories") from \(name)")
    }
    static func confirmDeclineFromAgent(_ name: String) -> String {
        text("不要 \(name) 送来的记忆", ja: "\(name) から届いた記憶を保存しない", en: "Don't save the memories from \(name)")
    }
    static func confirmProjectNotes(_ project: String?, approve: Bool) -> String {
        let shown = project ?? unnamedProject
        return approve
            ? text("放进“\(shown)”的笔记", ja: "「\(shown)」のメモを入れる", en: "Add notes from “\(shown)”")
            : text("不要“\(shown)”的笔记", ja: "「\(shown)」のメモを入れない", en: "Don't add notes from “\(shown)”")
    }
    static func confirmReopenBatch(_ name: String) -> String {
        text("撤销对 \(name) 送来的记忆的选择", ja: "\(name) から届いた記憶の選択を取り消す", en: "Undo your choice on the memories from \(name)")
    }

    static var agentMemories: String { text("它存下的记忆", ja: "保存した記憶", en: "Memories It Saved") }
    static var agentMemoriesEmpty: String { text("还没有它存下的记忆", ja: "まだ保存した記憶はありません", en: "It hasn't saved any memories yet") }
    static func savedBatch(_ date: Date?, _ count: Int) -> String {
        let counted = text("\(count) 条", ja: "\(count) 件", en: "\(count) \(count == 1 ? "memory" : "memories")")
        return [date.map { SystemDate.dayAndTime($0) }, counted].compactMap { $0 }.joined(separator: " · ")
    }
    static var undoSavedBatch: String { text("撤销这批", ja: "このまとまりを取り消す", en: "Undo This Batch") }
    static var undoSavedBatchDetail: String {
        text("这一批会从记忆里拿走，同样的内容以后也不再来问你。", ja: "このまとまりは記憶から外れ、同じ内容は今後確認しません。", en: "This batch leaves your memories, and the same content won't be offered again.")
    }
    static func confirmUndoSavedBatch(_ name: String) -> String {
        text("撤销 \(name) 存下的一批记忆", ja: "\(name) が保存した記憶のまとまりを取り消す", en: "Undo a batch of memories saved by \(name)")
    }
    static var projectNotes: String { text("项目笔记", ja: "プロジェクトメモ", en: "Project Notes") }
    static var projectNotesFoot: String {
        text("只给别的 agent 查，不进你的记忆。关掉后不再给，也不再收新的。", ja: "ほかの agent が調べるためだけに使い、あなたの記憶には入りません。オフにすると渡さず、新しいものも受け取りません。", en: "Only for other agents to look up; not part of your memories. When off, they aren't shared and new ones aren't accepted.")
    }
    static func projectNotesCount(_ count: Int) -> String { text("\(count) 条", ja: "\(count) 件", en: "\(count) \(count == 1 ? "note" : "notes")") }
    static func savedByAgent(_ name: String) -> String { text("\(name) 存进来的", ja: "\(name) が保存", en: "Saved by \(name)") }
}
