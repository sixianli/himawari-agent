---
status: active
document_type: adr
decision_status: accepted
approved_version: "8cae35d59b77"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgr8hjwjgRYVMtrz4FLuuK6sJ"
approved_at: "2026-12-29T22:40:19Z"
approved_choice: "同意，写进去并上线"
implementation: implemented
supersedes: ""
superseded_by: ""
amends: "docs/adr/0338-himawari-asks-before-touching-your-files-it-was-not-asked-to.md"
date: "2026-12-28"
covers: "clients/apple/Sources/HimawariChat/FileChangeNote.swift, apps/agent-service/src/production-file-change-notes.ts"
verified_at: 1ab89ef22b8c0ca81b5fde9fd14538ae1bebf811
---

# ADR 0422：没提到的文件改动只占一行小字，点开才看改了什么

<a id="ask"></a>

## 要定什么

**Himawari 改了文件却没说时，聊天里从一张大卡片改成一行灰色小字，点开才看改了什么。** 可点原型第 1 版：<https://claude.ai/artifact/3LZBPGy8pof2b9Uz3x1GTb>。

| | 现在 | 改成 |
| --- | --- | --- |
| 聊天里 | 一张卡片：“系统补充”“这一轮改了 1 个文件，Himawari 没提”、文件名、+5 −0、说明、一个按钮 | 一行灰色小字：“顺手改了 himawari-update-log.md” |
| 点开 | 点文件名才看到改动 | 点那一行直接看到改动，下面能撤回 |

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。** Claude 给不写代码的人用的 Cowork，官方页说会让你看到它打开了哪些文件、用了什么工具（<https://claude.com/cowork>）；改动在手机上怎么摆，没有查到官方说明。苹果《Human Interface Guidelines》：“Use a disclosure control to hide details until they’re relevant.”（<https://developer.apple.com/design/human-interface-guidelines/disclosure-controls>）

**根因还是表面。** 这张卡片是照查事故的需要做的：把“模型没说”这件事和行数都摆出来。用户要知道的只有一件：哪个文件变了，不想要能不能退回。所以改的是说什么和放在哪一层，不是把卡片缩小。

<a id="premises"></a>

## 前提

1. Andy 2026-12-28 第二批反馈 PDF 的附带观察，写明不是单独的反馈：“可与第一批问题 8（步骤详情呈现）一并考虑：文件变更提示对普通用户的呈现层级。”
2. [ADR 0338](0338-himawari-asks-before-touching-your-files-it-was-not-asked-to.md) 决定 5：“改了东西不许一句不说。”起因是事故 [I-261216-l8rv](../incidents/I-261216-l8rv.md)：Himawari 没说一声就改了、删了 Andy 的游戏文件。所以不能把提示整个去掉。
3. `clients/apple/Sources/HimawariChat/FileChangeNote.swift` 现在画卡片头、标题、每个文件一行、说明和“在‘做过的事’里看”按钮。
4. 点开以后的改动页和撤回已经有：`clients/apple/Sources/HimawariManage/HerWork/NoteFileChangePage.swift`。

<a id="decisions"></a>

## 决定

1. **聊天里只占一行灰色小字，** 前面一个文件图标，后面一个箭头。只有一个文件写“顺手改了”加文件名，几个文件写“顺手改了 3 个文件”；全是新建的写“顺手新建了”。不写“系统补充”“Himawari 没提”，也不写行数。
2. **点这一行就看到改了什么。** 一个文件直接打开现有的改动页，下面有撤回；几个文件先列出文件名，再点进去。
3. **撤回以后，那一行写“已撤回”。**
4. **只改了 Himawari 自己的工作记录，就不在聊天里提。** 例如它每晚给自己记的“查过什么、没有新版本”。是不是自己的记录，由判断模型看文件路径、开头的内容和这一轮怎么开始的来定，不靠文件名；这一轮没提的文件要全都是，才不提。拿不准、判断没回来、里面有一个别的文件，都照旧提一句。不提的也照样记进“做过的事”，能撤回。这一条收窄 [ADR 0338](0338-himawari-asks-before-touching-your-files-it-was-not-asked-to.md) 决定 5；删文件先问你不变。
5. **改动没存进去的那句提醒不收起来，** 因为那是没做成，照旧写全。

<a id="implementation"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `clients/apple/App/UITests/ChatComposerTests.swift`「testARoundThatChangedAFileAndSaidNothingGetsANoteThatOpensTheChangesAndUndoesIt」；`clients/apple/Tests/HimawariChatTests/FileChangeNoteTests.swift`「oneFileIsNamedAndSeveralAreCounted」 |  |
| 2 | 已做 | `clients/apple/App/UITests/ChatComposerTests.swift`「testARoundThatChangedAFileAndSaidNothingGetsANoteThatOpensTheChangesAndUndoesIt」；`clients/apple/App/UITests/ChatComposerTests.swift`「testARoundThatChangedSeveralFilesListsThemAndOnlyTheUndoneOneSaysSo」 |  |
| 3 | 已做 | `clients/apple/App/UITests/ChatComposerTests.swift`「testARoundThatChangedSeveralFilesListsThemAndOnlyTheUndoneOneSaysSo」；`clients/apple/Tests/HimawariChatTests/FileChangeNoteTests.swift`「theLineSaysUndoneOnlyWhenEveryFileWasPutBack」 |  |
| 4 | 已做 | `test/integration/file-change-note.test.ts`「[I-261216-l8rv] 重放 12-15 收件箱那一轮：改你的文件扣下发卡、不进补话；新建的文件没提就补一条」；`test/integration/file-change-note.test.ts`「只改了 Himawari 自己的记录：聊天里不冒一行，判断时看得到文件名、开头和这一轮怎么开始的」；`test/integration/file-change-note.test.ts`「[I-261216-l8rv] 反向：里面有一个是你的文件、拿不准、判断连不上，都照旧提一句」 |  |
| 5 | 已做 | 没存进去的那句没有文件，仍由 `clients/apple/Sources/HimawariChat/ChatView.swift` 整句写出；`test/integration/file-change-note.test.ts`「[I-261223-xkg9] 轮结束时最后的改动没存上：补一条系统消息写明哪些文件；反向：都存上了、或只是工作目录外的，就不补」 |  |

<a id="options"></a>

## 放弃的做法

- 整个去掉：你的文件会在你不知道的时候变，事故 I-261216-l8rv 就是这样。
- 只记进“做过的事”、聊天里不出现：你得自己想起来去翻。
- 靠文件名认出哪些是 Himawari 自己的记录：会把你的文件当成它的。现在交给判断模型看内容，拿不准照旧提示（决定 4，2026-12-30 改）。
