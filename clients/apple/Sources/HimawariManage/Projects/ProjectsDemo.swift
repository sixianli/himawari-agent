#if DEBUG
import Foundation
import HimawariCore
import HimawariDesign
import SwiftUI

@MainActor
public enum ProjectsDemo {
    public static let done = "project-demo-done"
    public static let lacking = "project-demo-lacking"
    public static let working = "project-demo-working"
    public static let several = "project-demo-several"
    public static let led = "project-demo-led"
    public static let planning = "project-demo-planning"

    @MainActor
    private final class Lines {
        var found = lines
    }

    private static let key = ProjectCheckKey(checkId: "check-demo", number: 1)
    private static let missedKey = ProjectCheckKey(checkId: "check-demo", number: 3)

    public static let calmLine = "thread:demo-dark"

    static func store(listsLed: Bool = false) -> ProjectsStore {
        let current = Lines()
        return ProjectsStore(
            projects: [
                ProjectSummary(projectId: done, name: "家庭账本", state: .done, updatedAt: ago(1)),
                ProjectSummary(projectId: working, name: "旅行地图", state: .working, updatedAt: ago(0.2)),
                ProjectSummary(projectId: lacking, name: "照片整理工具", state: .unfinished, updatedAt: ago(26)),
            ] + (listsLed ? [ProjectSummary(projectId: led, name: "团队任务板", state: .asking, updatedAt: ago(0.1))] : []),
            pages: [done: donePage, lacking: lackingPage, working: workingPage, several: severalPage, led: ledPage, planning: planningPage],
            proofs: [
                key: ProjectProof(
                    text: "记一笔账，刷新以后还在",
                    outcome: .met,
                    reason: "记了一笔 420 元的午饭，刷新页面后仍在列表第一行。",
                    evidence: [ProjectProof.Evidence(title: "npm test", text: "12 passed\n0 failed", images: [])]
                ),
                missedKey: ProjectProof(
                    text: "能认出 HEIC 照片",
                    outcome: .unmet,
                    reason: "给了 3 张 HEIC 照片，程序都跳过了。",
                    evidence: [ProjectProof.Evidence(title: "sort-photos ./samples", text: "skipped: IMG_0001.HEIC", images: [])]
                ),
            ],
            changes: ProjectChanges(version: 2, since: 1, files: [
                ProjectChangedFile(path: "src/app.ts", previousPath: nil, kind: .lines, added: 2, removed: 1, hunks: [
                    OwnerFileDiff.Hunk(oldStart: 11, oldLines: 3, newStart: 11, newLines: 4, lines: [
                        OwnerFileDiff.Line(change: .context, oldNumber: 11, newNumber: 11, parts: [OwnerFileDiff.Part(text: "const months = groupByMonth(entries);", changed: false)]),
                        OwnerFileDiff.Line(change: .removed, oldNumber: 12, newNumber: nil, parts: [OwnerFileDiff.Part(text: "render(months);", changed: true)]),
                        OwnerFileDiff.Line(change: .added, oldNumber: nil, newNumber: 12, parts: [OwnerFileDiff.Part(text: "render(months, { chart: true });", changed: true)]),
                        OwnerFileDiff.Line(change: .added, oldNumber: nil, newNumber: 13, parts: [OwnerFileDiff.Part(text: "save(entries);", changed: true)]),
                        OwnerFileDiff.Line(change: .context, oldNumber: 13, newNumber: 14, parts: [OwnerFileDiff.Part(text: "}", changed: false)]),
                    ]),
                ]),
                ProjectChangedFile(path: "public/icon.png", previousPath: nil, kind: .binary, added: 0, removed: 0, hunks: []),
            ]),
            places: [
                "": ProjectPlace(path: "", kind: .directory, sizeBytes: 0, text: nil, entries: [
                    ProjectPlace.Entry(name: "src", directory: true, sizeBytes: 0),
                    ProjectPlace.Entry(name: "README.md", directory: false, sizeBytes: 640),
                ]),
                "src": ProjectPlace(path: "src", kind: .directory, sizeBytes: 0, text: nil, entries: [
                    ProjectPlace.Entry(name: "app.ts", directory: false, sizeBytes: 1_830),
                ]),
                "src/app.ts": ProjectPlace(path: "src/app.ts", kind: .text, sizeBytes: 1_830, text: "const months = groupByMonth(entries);\nrender(months, { chart: true });", entries: []),
                "README.md": ProjectPlace(path: "README.md", kind: .text, sizeBytes: 640, text: "# 家庭账本\n\nnpm install\nnpm start", entries: []),
            ],
            commands: [
                ProjectCommand(id: "demo-1", text: "npm install", output: "added 84 packages in 6s", state: .done),
                ProjectCommand(id: "demo-2", text: "npm run lint", output: "src/map.ts 14:3 error", state: .failed),
                ProjectCommand(id: "demo-3", text: "npm test", output: "✓ 点一个城市\n✓ 点两个城市", state: .running),
            ],
            line: { current.found[$0] },
            mainBranch: ProjectMainBranch(
                repository: "andy/kakeibo", url: pullURL,
                items: [
                    ProjectPullCheck(name: "test", url: pullURL, state: .passed),
                    ProjectPullCheck(name: "build", url: pullURL, state: .passed),
                ],
                merged: [
                    ProjectMainBranch.Merged(number: 2, title: "按分类看", url: pullURL, version: 2, mergedAt: ago(0.4)),
                    ProjectMainBranch.Merged(number: 1, title: "能记账", url: pullURL, version: 1, mergedAt: ago(30)),
                ]
            ),
            merge: { line, _, _ in
                current.found[line.threadId] = ProjectLinePage(
                    projectId: line.projectId, threadId: line.threadId, title: line.title, state: .merging, branch: line.branch,
                    requirements: line.requirements, pull: line.pull.map { pull(number: $0.number, title: $0.title) }
                )
            },
            shared: OwnerFilesStore(files: ManageDemo.latestFiles() + [inviteNote], contents: ["f-invite-1": Data("在“成员”里点“邀请”，把链接发给同事。".utf8)])
        )
    }

    private static var inviteNote: OwnerFile {
        OwnerFile(fileId: "f-invite-1", threadId: "thread-demo", threadTitle: nil, name: "invite.txt", title: "怎么邀请同事", section: .files, kind: .document, origin: .generated, mediaType: "text/plain", sizeBytes: 2048, version: 1, createdAt: ago(20))
    }

    public static func chatCard(_ projectId: String) -> AnyView {
        AnyView(ProjectChatCard(store: store(), projectId: projectId, progress: { _ in nil }, openPage: { _ in }))
    }

    static func linePage(_ threadId: String) -> some View {
        ProjectLineDetailPage(store: store(), project: severalPage, threadId: threadId, title: "", links: ProjectLinks(say: { _ in }))
    }

    public static func talkPage(_ projectId: String, chat: @escaping @MainActor (_ threadId: String, _ words: ProjectChatWords) -> AnyView) -> some View {
        ProjectHomePage(store: store(), projectId: projectId, links: ProjectLinks(say: { _ in }, chat: chat, tell: { _, _ in }))
    }

    public static func lineTalkPage(_ threadId: String, chat: @escaping @MainActor (_ threadId: String, _ words: ProjectChatWords) -> AnyView) -> some View {
        ProjectLineTalkPage(store: store(), project: ledPage, threadId: threadId, title: "", links: ProjectLinks(say: { _ in }, chat: chat, tell: { _, _ in }))
    }

    public static func planPage(_ projectId: String) -> some View {
        ProjectPlanPage(store: store(), projectId: projectId, links: ProjectLinks(say: { _ in }, tell: { _, _ in }))
    }

    static func outputPage() -> some View {
        ProjectOutputPage(store: store(), projectId: working)
    }

    static func changesPage() -> some View {
        ProjectChangesPage(store: store(), projectId: done, projectName: donePage.name, source: .version(2), links: ProjectLinks(say: { _ in }))
    }

    #if os(macOS)
    public static func reading() -> some View {
        PaneStack(close: {}) { changesPage() }
    }
    #endif

    private static let lookedAt = Date(timeIntervalSince1970: 1_797_841_200)
    private static func ago(_ hours: Double) -> Date { Date(timeIntervalSinceNow: -hours * 3_600) }

    private static let pullURL = URL(string: "https://github.com/andy/kakeibo/pull/3")!

    private static func github(_ name: String, _ pull: ProjectPull?) -> ProjectGithub {
        ProjectGithub(repository: "andy/\(name)", url: URL(string: "https://github.com/andy/\(name)")!, madeHere: true, autoMerge: true, pull: pull)
    }

    private static let donePage = ProjectPage(
        projectId: done, name: "家庭账本", state: .done, updatedAt: ago(1), threadId: "thread:demo-done", program: "web",
        requirements: [
            ProjectRequirement(text: "记一笔账，刷新以后还在", outcome: .met, reason: nil, check: key),
            ProjectRequirement(text: "按月看花了多少", outcome: .met, reason: nil, check: key),
        ],
        versions: [
            ProjectVersion(number: 1, title: "能记账", backTo: nil, createdAt: ago(30), program: "web", threadId: "thread:demo-done"),
            ProjectVersion(number: 2, title: "加上每月的图", backTo: nil, createdAt: ago(1), program: "web", threadId: "thread:demo-done"),
        ],
        opens: ProjectOpens(threadId: "thread:demo-done", version: 2),
        github: github("kakeibo", ProjectPull(
            number: 3, title: "加上每月的图", url: pullURL, state: .open,
            items: [
                ProjectPullCheck(name: "test", url: pullURL, state: .passed),
                ProjectPullCheck(name: "build", url: pullURL, state: .passed),
            ],
            lookedAt: lookedAt
        )),
        spentMicros: 1_400_000, orderSpentMicros: 420_000, budgetMicros: 3_000_000
    )

    private static func pull(number: Int, title: String, mergeCommit: String? = nil) -> ProjectPull {
        ProjectPull(
            number: number, title: title, url: pullURL, state: .open,
            items: [
                ProjectPullCheck(name: "test", url: pullURL, state: .passed),
                ProjectPullCheck(name: "build", url: pullURL, state: .passed),
            ],
            lookedAt: lookedAt, mergeCommit: mergeCommit
        )
    }

    static let askingLine = "thread:demo-month"
    static let readyLine = "thread:demo-publish"
    static let solvedLine = "thread:demo-export"
    public static let draggingLine = "thread:demo-dark"
    public static let finishedLine = "thread:demo-category"

    private static let lines: [String: ProjectLinePage] = [
        "thread:demo-done": ProjectLinePage(
            projectId: done, threadId: "thread:demo-done", title: "加上每月的图", state: .waitingMerge, branch: "himawari/monthly-chart",
            requirements: [], pull: pull(number: 3, title: "加上每月的图", mergeCommit: "3f2a1b0")
        ),
        askingLine: ProjectLinePage(
            projectId: several, threadId: askingLine, title: "首页先看这个月", state: .asking, branch: "himawari/this-month",
            requirements: [ProjectRequirement(text: "打开就看到这个月花了多少", outcome: .met, reason: nil, check: key)],
            pull: pull(number: 5, title: "首页先看这个月"),
            conflict: ProjectLinePage.Conflict(theirs: "首页先看全年", ours: "首页先看这个月", together: nil, question: "首页先看哪个？", choices: ["先看全年", "先看这个月"])
        ),
        readyLine: ProjectLinePage(
            projectId: several, threadId: readyLine, title: "发到网上", state: .waitingMerge, branch: "himawari/publish",
            requirements: [ProjectRequirement(text: "推送主分支就更新网站", outcome: .met, reason: nil, check: key)],
            pull: pull(number: 6, title: "发到网上", mergeCommit: "9c8d7e6")
        ),
        draggingLine: ProjectLinePage(
            projectId: led, threadId: draggingLine, title: "拖动卡片", state: .working, branch: "himawari/drag-cards",
            requirements: [ProjectRequirement(text: "拖到别的列，刷新以后位置还在", outcome: nil, reason: nil, check: nil)], pull: nil,
            steps: [
                ProjectLinePage.Step(text: "做出几列", done: true), ProjectLinePage.Step(text: "能拖动", done: true),
                ProjectLinePage.Step(text: "记住位置", done: false), ProjectLinePage.Step(text: "跑测试", done: false),
            ],
            takenOver: true,
            letters: [
                ProjectLinePage.Letter(from: "拖动卡片", to: "导出表格", about: "位置用什么数存", text: "导出的时候要按位置排吗？我打算用小数存位置。", at: ago(0.6), answered: true),
                ProjectLinePage.Letter(from: "导出表格", to: "拖动卡片", about: "位置用什么数存", text: "要按位置排，小数可以，从小到大就行。", at: ago(0.5), answered: true),
            ]
        ),
        finishedLine: ProjectLinePage(
            projectId: led, threadId: finishedLine, title: "登录", state: .done, branch: "himawari/sign-in",
            requirements: [ProjectRequirement(text: "登录以后只看得到自己团队的任务", outcome: .met, reason: nil, check: key)], pull: nil
        ),
        solvedLine: ProjectLinePage(
            projectId: several, threadId: solvedLine, title: "导出表格", state: .merging, branch: "himawari/export-table",
            requirements: [ProjectRequirement(text: "导出的表格里有每一笔", outcome: .met, reason: nil, check: key)],
            pull: pull(number: 4, title: "导出表格"),
            conflict: ProjectLinePage.Conflict(theirs: "给每一笔加了“分类”", ours: "只导出名字和金额两列", together: "导出多一列“分类”", question: nil, choices: []),
            fixes: [ProjectLinePage.Fix(checks: ["build"], fixed: true)]
        ),
    ]

    private static let severalPage = ProjectPage(
        projectId: several, name: "记账网页", state: .asking, updatedAt: ago(0.1), threadId: "thread:demo-several", program: "web",
        requirements: [ProjectRequirement(text: "能记一笔并看到合计", outcome: .met, reason: nil, check: key)],
        lines: [
            ProjectLine(threadId: askingLine, title: "首页先看这个月", state: .asking, updatedAt: ago(0.1)),
            ProjectLine(threadId: readyLine, title: "发到网上", state: .waitingMerge, updatedAt: ago(0.1)),
            ProjectLine(threadId: "thread:demo-dark", title: "深色模式", state: .working, updatedAt: ago(0.1)),
            ProjectLine(threadId: nil, title: "图表也跟着变深", state: .waiting, after: "深色模式", updatedAt: ago(0.1)),
            ProjectLine(threadId: solvedLine, title: "导出表格", state: .merging, updatedAt: ago(0.1)),
            ProjectLine(threadId: "thread:demo-category", title: "按分类看", state: .done, updatedAt: ago(0.4)),
        ],
        versions: [
            ProjectVersion(number: 1, title: "能记账", backTo: nil, createdAt: ago(30), program: "web", threadId: "thread:demo-several"),
            ProjectVersion(number: 2, title: "按分类看", backTo: nil, createdAt: ago(0.4), program: "web", threadId: "thread:demo-category"),
        ],
        opens: ProjectOpens(threadId: "thread:demo-category", version: 2),
        github: github("kakeibo", nil),
        spentMicros: 2_300_000, orderSpentMicros: 2_300_000, budgetMicros: 5_000_000
    )

    private static let ledPage = ProjectPage(
        projectId: led, name: "团队任务板", state: .asking, updatedAt: ago(0.1), threadId: "thread:demo-several", program: "web",
        requirements: [],
        lines: [
            ProjectLine(threadId: askingLine, title: "邀请同事", state: .asking, updatedAt: ago(0.1)),
            ProjectLine(threadId: calmLine, title: "拖动卡片", state: .working, updatedAt: ago(0.1)),
            ProjectLine(threadId: solvedLine, title: "导出表格", state: .merging, updatedAt: ago(0.1)),
            ProjectLine(threadId: nil, title: "手机上也好用", state: .waiting, after: "拖动卡片", updatedAt: ago(0.1)),
            ProjectLine(threadId: "thread:demo-category", title: "登录", state: .done, updatedAt: ago(0.4)),
        ],
        versions: [ProjectVersion(number: 1, title: "能登录", backTo: nil, createdAt: ago(4), program: "web", threadId: "thread:demo-category")],
        opens: ProjectOpens(threadId: "thread:demo-category", version: 1),
        github: github("team-board", nil),
        spentMicros: 2_300_000, orderSpentMicros: 2_300_000, budgetMicros: 15_000_000,
        plan: ProjectPlan(
            talkThreadId: "thread-device-0000000000000000000000000000000a",
            stages: [
                ProjectPlan.Stage(title: "能登录，能建任务", state: .passed),
                ProjectPlan.Stage(title: "几个人一起用", state: .now),
                ProjectPlan.Stage(title: "手机上也好用", state: .later),
            ],
            checklist: [
                ProjectPlan.Item(text: "登录以后只看得到自己团队的任务", met: true, stage: 0),
                ProjectPlan.Item(text: "建一个任务，刷新以后还在", met: true, stage: 0),
                ProjectPlan.Item(text: "两个人同时看，一个人拖动，另一个人马上看到", met: false, stage: 1),
                ProjectPlan.Item(text: "手机宽度下不用左右滑", met: false, stage: 2),
                ProjectPlan.Item(text: "哪一页都没有报错", met: false),
            ],
            replaced: [ProjectPlan.Replaced(messageId: "m4", text: "首页先看全队的任务")]
        ),
        files: ProjectFiles(
            given: [ProjectFiles.File(artifactId: "f-old-tasks", name: "旧任务表格.csv")],
            made: [ProjectFiles.File(artifactId: "f-invite-1", name: "怎么邀请同事.txt")]
        )
    )

    private static let planningPage = ProjectPage(
        projectId: planning, name: "旅行分账", state: .working, updatedAt: ago(0), threadId: nil, program: nil,
        requirements: [], versions: [], spentMicros: 0, orderSpentMicros: 0, budgetMicros: 10_000_000,
        plan: ProjectPlan(talkThreadId: "thread-device-0000000000000000000000000000000a")
    )

    private static let lackingPage = ProjectPage(
        projectId: lacking, name: "照片整理工具", state: .unfinished, updatedAt: ago(26), threadId: "thread:demo-lacking", program: nil,
        requirements: [
            ProjectRequirement(text: "按拍摄日期分文件夹", outcome: .met, reason: nil, check: key),
            ProjectRequirement(text: "能认出 HEIC 照片", outcome: .unmet, reason: "给了 3 张 HEIC 照片，程序都跳过了。", check: missedKey),
        ],
        versions: [], spentMicros: 900_000, orderSpentMicros: 900_000, budgetMicros: 2_000_000
    )

    private static let workingPage = ProjectPage(
        projectId: working, name: "旅行地图", state: .working, updatedAt: ago(0.2), threadId: "thread:demo-working", program: nil,
        requirements: [ProjectRequirement(text: "点一个城市能看到去过哪几天", outcome: nil, reason: nil, check: nil)],
        versions: [],
        github: github("travel-map", ProjectPull(
            number: 1, title: "点城市看日期", url: pullURL, state: .open,
            items: [
                ProjectPullCheck(name: "test", url: pullURL, state: .failed),
                ProjectPullCheck(name: "build", url: nil, state: .running),
            ],
            lookedAt: lookedAt
        )),
        spentMicros: 200_000, orderSpentMicros: 200_000, budgetMicros: 2_000_000
    )
}
#endif
