import Foundation
import HimawariCore

@MainActor
final class SkillShelf {
    private(set) var skills: [OwnerSkill]
    private(set) var details: [String: OwnerSkillDetail]
    let diffs: [OwnerSkillDiff]

    init(skills: [OwnerSkill], details: [OwnerSkillDetail] = [], diffs: [OwnerSkillDiff] = []) {
        self.skills = skills
        self.details = Dictionary(uniqueKeysWithValues: details.map { ($0.name, $0) })
        self.diffs = diffs
    }

    func change(_ name: String, _ action: OwnerSkill.Action, version: Int?) {
        guard let index = skills.firstIndex(where: { $0.name == name }) else { return }
        switch action {
        case .enable: skills[index].enabled = true
        case .disable: skills[index].enabled = false
        case .delete:
            skills.remove(at: index)
            details[name] = nil
        case .restore:
            let old = skills[index]
            skills[index] = OwnerSkill(name: name, title: old.title, description: old.description, origin: version == nil ? .bundled : .owner, enabled: old.enabled, version: version)
            guard let detail = details[name] else { return }
            details[name] = OwnerSkillDetail(
                name: name,
                hasBundled: detail.hasBundled,
                quotes: detail.quotes,
                reads: detail.reads,
                lastReadAt: detail.lastReadAt,
                files: detail.files,
                versions: detail.versions.map {
                    OwnerSkillDetail.Version(version: $0.version, reason: $0.reason, createdAt: $0.createdAt, current: $0.version == version)
                }
            )
        }
    }
}

#if DEBUG
extension SkillShelf {
    static let expenseName = "expense-report"
    static let documentsName = "documents"
    private static let line = "按交通、吃饭、住宿分段，每段下面算小计；分不清归哪类的先问主人。"

    static func demo(now: Date = Date(), calendar: Calendar = .current) -> SkillShelf {
        func daysAgo(_ days: Int) -> Date { calendar.date(byAdding: .day, value: -days, to: now) ?? now }
        let body = "每张收据一行。日期照收据上的写，看不清就留空并告诉主人，不要填今天。\n\(line)\n做完数一遍：收据几张，表里就几行。"
        let after = "做报销表\n把收据整理成报销表时用\n\n\(body)\n"
        return SkillShelf(
            skills: [
                OwnerSkill(name: expenseName, title: "做报销表", description: "把收据整理成报销表时用", origin: .owner, version: 2),
                OwnerSkill(name: documentsName, title: "做文档", description: "做 Word、Excel、PDF，或读 PDF 时用", origin: .bundled),
                OwnerSkill(name: "writing-skills", title: "写技能", description: "把一类事的做法存成技能时用", origin: .bundled, enabled: false),
            ],
            details: [
                OwnerSkillDetail(
                    name: expenseName,
                    hasBundled: false,
                    quotes: [
                        .init(text: "日期要用收据上的，不是今天", saidAt: daysAgo(9)),
                        .init(text: "交通、吃饭、住宿分开，各算小计", saidAt: daysAgo(9)),
                    ],
                    reads: 4,
                    lastReadAt: daysAgo(1),
                    files: [
                        .init(path: OwnerSkillDetail.File.bodyPath, text: body, sizeBytes: body.utf8.count),
                        .init(path: "scripts/check_rows.py", text: "import csv, sys\nrows = list(csv.reader(open(sys.argv[1])))\nprint(len(rows) - 1)\n", sizeBytes: 84),
                    ],
                    versions: [
                        .init(version: 2, reason: "你说要分类算小计之后改的", createdAt: daysAgo(8), current: true),
                        .init(version: 1, reason: "第一次存下", createdAt: daysAgo(9), current: false),
                    ]
                ),
                OwnerSkillDetail(name: documentsName, hasBundled: true, quotes: [], reads: 1, lastReadAt: daysAgo(6), files: [.init(path: OwnerSkillDetail.File.bodyPath, text: "做文档", sizeBytes: 9)], versions: []),
            ],
            diffs: [
                OwnerSkillDiff(name: expenseName, version: 2, files: [
                    .init(path: OwnerSkillDetail.File.bodyPath, text: after, kind: .lines, added: 1, removed: 0, beforeLineCount: 5, afterLineCount: 6, hunks: [
                        .init(oldStart: 4, oldLines: 2, newStart: 4, newLines: 3, lines: [
                            .init(change: .context, oldNumber: 4, newNumber: 4, parts: [.init(text: "每张收据一行。日期照收据上的写，看不清就留空并告诉主人，不要填今天。", changed: false)]),
                            .init(change: .added, oldNumber: nil, newNumber: 5, parts: [.init(text: line, changed: false)]),
                            .init(change: .context, oldNumber: 5, newNumber: 6, parts: [.init(text: "做完数一遍：收据几张，表里就几行。", changed: false)]),
                        ]),
                    ]),
                ]),
            ]
        )
    }
}
#endif
