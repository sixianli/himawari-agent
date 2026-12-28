import Foundation
import HimawariCore

@MainActor
final class SkillShelf {
    private(set) var skills: [OwnerSkill]
    private(set) var details: [String: OwnerSkillDetail]
    let diffs: [OwnerSkillDiff]
    let trials: [OwnerSkillTrialWork]
    private(set) var preview: SkillImportPreview?

    init(skills: [OwnerSkill], details: [OwnerSkillDetail] = [], diffs: [OwnerSkillDiff] = [], trials: [OwnerSkillTrialWork] = [], preview: SkillImportPreview? = nil) {
        self.skills = skills
        self.details = Dictionary(uniqueKeysWithValues: details.map { ($0.name, $0) })
        self.diffs = diffs
        self.trials = trials
        self.preview = preview
    }

    func install() {
        guard let package = preview?.package else { return }
        let connections = package.connections
        let owned = OwnerSkillPackage(name: package.name, title: package.title, version: package.version, skills: package.skills.map(\.name), connections: connections)
        for skill in package.skills where skill.state != .same {
            skills.removeAll { $0.name == skill.name }
            skills.append(OwnerSkill(name: skill.name, title: skill.title, description: skill.description, origin: .owner, version: 1))
            details[skill.name] = OwnerSkillDetail(name: skill.name, hasBundled: false, quotes: [], reads: 0, lastReadAt: nil, files: skill.files, versions: [], trial: OwnerSkillTrial(state: .running, checks: []), package: package.format == .skill ? nil : owned)
        }
    }

    func changePackage(_ name: String, enabled: Bool) {
        for index in skills.indices where details[skills[index].name]?.package?.name == name {
            skills[index].enabled = enabled
        }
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
                },
                trial: nil
            )
        }
    }
}

#if DEBUG
extension SkillShelf {
    static let expenseName = "expense-report"
    static let documentsName = "documents"
    static let packageName = "meetings"
    static let notesName = "meeting-notes"
    private static let dates = "日期用收据上的"
    private static let totals = "分类各有小计"
    private static let complete = "每张收据都在"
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
                    ],
                    trial: OwnerSkillTrial(state: .better, checks: [
                        .init(text: dates, candidate: 2, baseline: 1, tasks: 2),
                        .init(text: totals, candidate: 2, baseline: 0, tasks: 2),
                        .init(text: complete, candidate: 2, baseline: 2, tasks: 2),
                    ])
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
            ],
            trials: [
                OwnerSkillTrialWork(name: expenseName, tasks: [
                    trialTask("把 12 月出差的 4 张收据整理成报销表", dates: .failed),
                    trialTask("换一份：把 11 月的 5 张收据整理成报销表", dates: .passed),
                ]),
            ],
            preview: SkillImportPreview(digest: "demo", problem: nil, package: .init(
                format: .agentPlugins,
                name: packageName,
                title: "开会",
                version: "1.0.0",
                skills: [
                    .init(name: notesName, title: "写会议纪要", description: "整理会议记录时用", state: .new, replaces: nil, files: [.init(path: OwnerSkillDetail.File.bodyPath, text: "先写结论，再写谁要做什么、哪天之前。没定下来的单独列。", sizeBytes: 78)]),
                    .init(name: "follow-ups", title: "追待办", description: "会后列出谁要做什么时用", state: .new, replaces: nil, files: [.init(path: OwnerSkillDetail.File.bodyPath, text: "每件事写人、事、日期三样，缺哪样就问。", sizeBytes: 57)]),
                ],
                connections: [.init(name: "日历", url: "https://calendar.example/mcp")],
                leftOut: [.init(kind: .automaticCommand, count: 1)]
            ))
        )
    }

    static func demoInstalled() -> SkillShelf {
        let shelf = demo()
        shelf.install()
        shelf.preview = nil
        return shelf
    }

    private static func trialTask(_ objective: String, dates outcome: OwnerSkillTrialWork.Outcome) -> OwnerSkillTrialWork.Task {
        func file(_ text: String) -> OwnerSkillDetail.File {
            OwnerSkillDetail.File(path: "expenses.md", text: text, sizeBytes: text.utf8.count)
        }
        return OwnerSkillTrialWork.Task(
            objective: objective,
            candidate: .init(conclusion: "报销表在 expenses.md。", files: [file("交通\n12/03 出租车 2,400 日元\n小计 2,400 日元\n\n吃饭\n12/03 晚饭 1,800 日元\n小计 1,800 日元\n")], checks: [
                .init(text: dates, outcome: .passed, reason: "每一行都是收据上的日期"),
                .init(text: totals, outcome: .passed, reason: "交通和吃饭下面都有小计"),
                .init(text: complete, outcome: .passed, reason: "收据几张，表里就几行"),
            ]),
            baseline: .init(conclusion: "整理好了，见 expenses.md。", files: [file("出租车 2,400 日元\n晚饭 1,800 日元\n合计 4,200 日元\n")], checks: [
                .init(text: dates, outcome: outcome, reason: outcome == .passed ? "日期都对得上" : "日期写成了今天"),
                .init(text: totals, outcome: .failed, reason: "只有一个总数，没有分类"),
                .init(text: complete, outcome: .passed, reason: "收据几张，表里就几行"),
            ])
        )
    }
}
#endif
