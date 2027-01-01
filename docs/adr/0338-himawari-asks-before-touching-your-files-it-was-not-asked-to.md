---
status: active
document_type: adr
decision_status: accepted
approved_version: "b1cd645974d4"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrJ956Z6iCtVfK7tXcHQFgUx"
approved_at: "2026-12-16T12:32:40Z"
approved_choice: "同意（版本 b1cd645974d4）"
implementation: implemented
supersedes: ""
superseded_by: ""
amends: "docs/adr/0285-one-main-thread-subthreads-and-one-inbox.md"
date: "2026-12-16"
covers: "clients/apple/Sources/HimawariManage/HerWork/FilesPage.swift, apps/agent-service/src/production-files-control.ts, apps/agent-service/src/workspace-auto-authorization.ts, apps/agent-service/src/production-tool-actions.ts, apps/agent-service/src/production-coding-workflow.ts, apps/agent-service/src/production-thread-artifacts.ts, apps/agent-service/src/action-undo.ts, packages/prompt-catalog/src/inbox.ts"
verified_at: "296c42dcc49cf59eeffa1fd8fa90c12914385302"
---

# ADR 0338：Himawari 动你已有的文件按“实际改了什么”来管，先在草稿上改、要你同意的同意了才动真文件，每次改动都能看到改了哪几行

<a id="contents"></a>

## 阅读导航

- [这次出了什么事](#what-happened)
- [两个问题的回答](#answers)
- [前提](#premises)
- [决定](#decision)
- [实现对照](#implementation-map)
- [上线顺序](#delivery-order)
- [放弃的做法](#options)
- [后果](#consequences)

本文的“你的文件”指 Himawari 交给你、或你传给它、出现在 App“照片和文件”里的文件（数据库表 `thread_artifacts` 里没标删除的行）。“外来事件轮”指收件箱为一件外来的事（新邮件、通知等，`inbox_events.external_content` 为真）在主对话里另起的一次运行，编号以 `run:inbox:` 开头；子任务交回结果引起的运行接的是你交代的那一轮（[ADR 0337](0337-one-rounds-page-lists-everything-the-task-did.md)），不算外来事件轮。“你发起的轮”指你发一条消息或点一个选项引起的运行。决定 2 里“任何一轮删你已有的文件”都先问，2027-01-01 起有一个例外：同一件事里 Himawari 自己新建的文件自己删，不问；同一件事里先后要删你的几个文件，并进同一张还没答的卡（[ADR 0446](0446-pictures-drawn-in-the-chat-and-deleting-your-files.md) 决定 1、5）。

<a id="what-happened"></a>

## 这次出了什么事

事故 [I-261216-l8rv](../incidents/I-261216-l8rv.md)。12-15 15:26 JST 一封 PayPay 保险邮件、18:11 JST 一封 Google 的 WPS 登录通知各引起一次外来事件轮。模型（Claude Sonnet 5.5）翻到主对话历史里之前交给你的游戏，自己判断“照搬原作不该做”，用命令把游戏改名另存为 「yard-defense.html」、改了角色设定，18:11 那轮还删掉了 「plants-vs-zombies.html」。你没要求，提示词也没要求。18:11 那轮给你的说明（“旧的 plants-vs-zombies.html 我已经删掉了”）写在最后的文字里，按外来事件轮的规则算内部想法，你看不到。证据：运维 `run-trace` 运行 49782286389（at=2026-12-15T06:20Z）导出的两轮消息、工具调用和文件记录。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。** ChatGPT agent “requests permission before taking actions of consequence”，做有实际后果的事前先问你（<https://openai.com/index/introducing-chatgpt-agent/>）。Claude Code 默认改文件、跑命令都要你点同意；自动模式由一个模型在动作执行前审查，默认拦下“Irreversibly destroying files that existed before the session”（不可逆地删掉会话开始前就有的文件），并专门找“actions that go beyond your request … or follow hostile content Claude read”（超出你请求的动作、照着读到的外来内容做的动作）；被拦时 Claude 收到原因，你能在“Recently blocked”里看到并批准重试（<https://code.claude.com/docs/en/permission-modes>）。Claude Code 的检查点能撤回它用改文件工具做的改动，但原话承认“A file that only Bash commands changed isn't tracked”，只被命令改过的文件撤不回（<https://code.claude.com/docs/en/checkpointing>）。GitHub 的 PR 页面“Files changed”按行显示改动，删掉的行红色、加上的行绿色，没变的部分折叠（<https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/reviewing-changes-in-pull-requests/reviewing-proposed-changes-in-a-pull-request>）。OpenAI Codex 的复查面板默认显示没提交的改动，能切到“只看上一轮”，点文件展开收起它的差异，不要的改动可以撤回（<https://developers.openai.com/codex/app/review>）。Cursor 的代理改完文件后每处改动有 Keep / Undo，每个文件有 Keep File / Undo File（Cursor 员工在官方论坛的回复，不是正式文档：<https://forum.cursor.com/t/bring-back-per-change-apply-inline-diff-review-you-re-throwing-away-your-best-ux-advantage/160856>）。OpenAI Codex 的云端任务“Each task has its own workspace”，改动先留在任务自己的工作区里，你“Inspect changed files and check results … commit or open a pull request when you're ready”，看过再收（<https://learn.chatgpt.com/docs/cloud>）。共同点：超出请求的、毁掉原有文件的动作，在真的动手之前拦下让人定，不是先做了再撤；用户看得到被拦的动作，也看得到具体改了哪几行，不只是“改了某个文件”。

**根因还是表面。** 根因有三处，都在程序上，不在这次模型想了什么：(1) 命令按工具定权限，不按实际效果，命令里删文件永远不算“删除”；(2) 自动放行不看这一轮是不是外来事件引起的，外来事件轮能随意改你已有的文件；(3) 文件改动不进“做过的事”，改完可以一句不说。只改提示词（叫模型别动无关文件）是表面修补，模型照不照做没人拦。本方案让每一轮先在自己的一份草稿上改，按草稿里实际改了哪些文件来判断，需要你同意的在你同意之前根本不碰真文件；不靠解析命令文字，也不靠模型自觉。

<a id="premises"></a>

## 前提

都在 main `296c42dc` 上核过。

1. 工具登记表里命令一律算“运行代码”，不算删除，也不进“做过的事”：`apps/agent-service/src/production-tool-actions.ts` 第 186–192 行 `tool: "bash"`、`undo: "not_listed"`、`actionKind: "INSTALL_OR_EXECUTE_CODE"`。
2. 工作区自动放行只在动作类型是删除时不放行：`apps/agent-service/src/workspace-auto-authorization.ts` 第 202 行 `intent.actionKind === "DELETE" ||`；同一个判断里没有任何一项看这一轮是不是外来事件引起的。登记表每行的 `mayFollowExternalContent` 字段（同上第 90 行等）在仓库里没有代码读它（`grep -rn mayFollowExternalContent apps packages` 只有登记表本身）。
3. 命令改了哪些文件，系统在命令跑完后才知道：main `296c42dc` 上 [`production-coding-workflow.ts`](https://github.com/sixianli/himawari-agent/blob/296c42dcc49cf59eeffa1fd8fa90c12914385302/apps/agent-service/src/production-coding-workflow.ts) 的登记函数对命令用 `files.changedSince` 找改过的文件，再用 [`production-thread-artifacts.ts`](https://github.com/sixianli/himawari-agent/blob/296c42dcc49cf59eeffa1fd8fa90c12914385302/apps/agent-service/src/production-thread-artifacts.ts) 里找不见了的文件并标删除的函数（第 3 步实现后两者都换成草稿层收进时报的改动清单）。
4. 你的文件每个版本都存了一份副本，删掉的仍能打开：`packages/persistence-sqlite/src/migrations/0060_thread_artifacts.sql` 的 `copy_ref` 列；`apps/agent-service/src/production-files-control.ts` 第 69 行 `deleted: artifact.deletedAt !== null` 把删掉的文件仍列出、标“已删”。所以任何一次改动或删除，都能从副本恢复到改之前。
5. “做过的事”一键撤回只认登记过的几类动作，文件改动不在里面：`apps/agent-service/src/action-undo.ts` 第 154 行 `ONE_TAP_UNDO_CAPABILITY_REFS`。
6. 外来事件轮最后写的文字你看不到：`packages/prompt-catalog/src/inbox.ts` 第 10 行“这一轮你最后写的文字用户看不到，只记作你这次的想法。要对用户说话，用 user_notify 工具。”
7. App 里能看文件的历史版本，但看不到两版之间具体改了什么：`clients/apple/Sources/HimawariManage/HerWork/FilesPage.swift` 第 156–163 行 `makeViewerItem` 用 `store.versions(of:)` 列出旧版本，每版只能整份打开；服务端 `apps/agent-service/src/production-files-control.ts` 第 177 行 `files.versions.read` 只返回版本列表，仓库里没有算两版差异的代码（`grep -rn DiffView clients apps packages` 没有结果）。
8. 已同意的产品规则：[ADR 0285](0285-one-main-thread-subthreads-and-one-inbox.md) 决定第 7 条“发出去、删东西先问，Andy 给过的长期同意在读过外来内容后不算数”。现在的代码没做到“删东西先问”（前提 1、2）。
9. Pi 编码代理（`@earendil-works/pi-coding-agent` 1.5.0，`packages/runtime-pi` 依赖它）自带 jsdiff 8.0.4：它的改文件工具用 `Diff.createTwoFilesPatch` 出改动（`dist/core/tools/edit-diff.js` 第 264–268 行，上下文 4 行），终端界面用 `Diff.diffWords` 标出一行里变了的词（`dist/modes/interactive/components/diff.js` 第 20–25 行）；`npm ls diff` 显示仓库里只有这一处用它。
10. Himawari 的电脑是每人一个 gVisor 容器（`scripts/operations/computers/settings.json` 的 `"runtime": "runsc"`），你的文件在宿主机上一个 ext4 磁盘映像里，挂到宿主机目录后再绑定进容器（`packages/runtime-sandbox/src/user-computer/disk.ts` 第 48–52 行 `mkfs.ext4`、`mount -o loop`；`packages/runtime-sandbox/src/user-computer/manager.ts` 第 827–828 行 `type=bind,source=${home}`）。宿主机能挂 overlayfs；把 overlayfs 叠在这个目录上、再绑定进 gVisor 是否可行，还没在生产机上试过（未核实，见上线顺序第 2 步）。

<a id="decision"></a>

## 决定

1. **每一轮先在自己的草稿上改，真文件不动。** 一轮开始时，系统在 Himawari 的电脑上给这一轮叠一层草稿（Linux 的 overlayfs：下层是真文件，只读；这一轮的写、改、删全部落在上层）。这一轮的命令、改文件、写文件都在叠起来的视图里做，自己前后看得到自己的改动，真文件一个字节都不变。每次工具调用结束，系统看上层：哪些是新建的、哪些改了你已有的文件（按内容的 sha256 比）、哪些删了你已有的文件。不用解析命令，也不用事后还原。
2. **该收的当场收进去，要你同意的留在草稿里等你。** 新建的文件，以及你发起的轮里改你已有的文件，每次工具调用结束就收进真文件（照常存版本、出文件卡片）。外来事件轮改或删你已有的文件、任何一轮删你已有的文件，留在草稿里不收，同时给你发一张卡片：写明哪一轮、因为哪件事、想对哪个文件做什么，并直接显示改动差异（第 6 条）。你点“同意”，系统把草稿里这份改动收进真文件（照删）；点“不要”，草稿里这份丢掉，真文件从头到尾没动过。告诉模型的是“这个改动要 Andy 同意，已提交给他，还没生效”。
3. **同意时真文件已经变了，就再问一次。** 卡片等你的时候，别的轮可能已经改了同一个文件。你点“同意”时系统先比对：真文件还是发卡片时那一版，就收进去；已经变了，不覆盖，卡片改成写明“这个文件之后又改过”，给出新的差异让你重新定。这样 ADR 0285 决定第 7 条“删东西先问”在命令上也成立：先问，再删。
4. **每一次改动和删除都进“做过的事”，能一键撤回。** 写明哪一轮、哪个文件，点开就是这次改动的差异（第 6 条），撤回就是用副本恢复到改之前（删掉的就恢复回来）。把它加进一键撤回的登记（前提 5）。
5. **改了东西不许一句不说。** 一轮里改过、新建过、删过你的文件，而之后没有一条你看得见的消息提到这些文件时（按 [PR 1332](https://github.com/sixianli/himawari-agent/pull/1332) 已有的“写完后第一句看得见的话”判断），系统在这一轮结束时自动发一条看得见的消息，按“做过的事”列出改了哪些文件、每个文件改了多少行（点开看差异），怎么撤回。程序只判断“改了文件、之后有没有看得见的话”，不判断模型写的文字是什么意思。
6. **加看文件改动的差异视图，用现成的库、照 coding agent 的做法。** 算差异用 jsdiff（npm 包 `diff`，BSD-3 许可，我们依赖的 Pi 编码代理已经带着它，Pi 的改文件工具就用它出差异，见前提 9），不自己写算法：服务端新加一个只读查询，给定一个文件的两个版本，从已存的副本取出两份内容，用它的 `structuredPatch` 按行分成几段改动，每段前后各带 3 行没变的上下文（和 GitHub 一样），段与段之间没变的行折叠成“省略 N 行”；成对的改前行和改后行再用 `diffWords` 标出这一行里具体变了哪几个词（Pi 和 GitHub 都这么做）。App 用系统组件按行画：删掉的行红底、加上的行绿底、行号在左，顶部写“+加了几行 −删了几行”，不嵌网页。照 Codex 的复查面板和 Cursor 的改动复查：能切换“这一轮改了什么”和“和任意旧版本比”，一轮改了几个文件时每个文件一段、能展开收起，每个文件旁有“撤回这个文件”。图片和其他不能按行比的文件，左右并排显示改前和改后；删除显示整份删掉的内容，新建显示整份新内容。用到它的地方：第 2、3 条的同意卡片、第 4 条“做过的事”的每一行、第 5 条自动补的那条消息、聊天里文件卡片（文件有第 2 版及以后时多一个“看改动”）、“照片和文件”里任意两个版本之间。界面先出可点原型给 Andy 看，同意后再写代码。差异按需现算，不另存；单个文件超过上限时只显示改动的行数和“打开新旧两版”，上限从配置读，不写死。

<a id="implementation-map"></a>

## 实现对照

决定 6 里“聊天里文件卡片多一个‘看改动’”由 [ADR 0430](0430-answers-stay-with-the-question-they-answer.md) 决定 8 取代：点开文件，在“更多”里看。

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `packages/runtime-sandbox/test/user-computer-drafts.unit.test.ts`「改、建、删都收进真文件，并按工作目录报出每个文件改了什么」；`packages/runtime-sandbox/test/user-computer-drafts.unit.test.ts`「[I-261216-l8rv] 删你的文件：真文件一直在，报待同意；点“不要”以后真文件原样」 | |
| 2 | 已做 | `test/integration/held-file-change-approval.test.ts`「[I-261216-l8rv] 重放 12-15 18:11 收件箱那一轮删游戏文件：删除扣在草稿里、发同意卡，点不要后文件原样」；`test/integration/held-file-change-approval.test.ts`「[I-261216-l8rv] 外来事件轮改你的文件：同意后才收进真文件，登记新版本，做过的事写明是你同意的」；`test/integration/held-file-change-approval.test.ts`「[I-261216-l8rv] 反向：你自己让它做的这一轮改你的文件，照常当场收进，不发卡」 | |
| 3 | 已做 | `test/integration/held-file-change-approval.test.ts`「[I-261216-l8rv] 等你回答时文件被别的改动改过：点同意不覆盖，按现在的样子重算差异、换一张新卡再问」；`packages/runtime-sandbox/test/user-computer-drafts.unit.test.ts`「反向：发卡以后真文件又被别的轮改过，点“同意”也不覆盖」 | |
| 4 | 已做 | `apps/agent-service/test/production-coding-workflow.unit.test.ts`「[撤回] 改过的文件一键撤回回到上一版，删掉的文件撤回后照副本放回原处」；`clients/apple/App/UITests/SettingsPagesTests.swift`「testAChangedFileInDoneActionsShowsItsLineCountsOpensTheChangesAndUndoesInOneTap」 | |
| 5 | 已做 | `test/integration/file-change-note.test.ts`「[I-261216-l8rv] 你让改的那一轮写完文件后中途停下、没说话：轮结束补一条系统消息，文件卡挂在它下面」；`test/integration/file-change-note.test.ts`「[I-261216-l8rv] 改完文件后说过一句看得见的话：不补消息，文件卡照常挂在那句话下面」 | |
| 6 | 已做 | `apps/agent-service/test/file-diff.unit.test.ts`「[iOS] 删掉的一行显示的是旧文件里原来的字，空格也不变；新加的一行显示新文件里的字」；`apps/agent-service/test/file-diff.unit.test.ts`「[iOS] 一行里只标出真正改了的字：旧行标删掉的，新行标新加的」；`clients/apple/App/UITests/SettingsPagesTests.swift`「testFileChangesShowTheRoundsChangedLinesAndAFoldOpensOnTap」 | |

<a id="delivery-order"></a>

## 上线顺序

1. 第 6 条：差异查询和差异视图（先出可点原型）。
2. 第 1 条的可行性先在生产机上试：在 gVisor 里的 Himawari 电脑上叠 overlayfs 草稿层，跑命令、读上层、收进真文件，量出每次工具调用多花的时间。试不通就停下来报告，不换成“先改后还原”。
3. 第 1、4 条：每轮草稿层、改动进“做过的事”和一键撤回，点开看差异（这一步所有改动都照常收进去，只多记录）。
4. 第 2、3 条：外来事件轮的改动和所有删除留在草稿里、发卡片；用这次 12-15 18:11 那一轮的真实工具调用做测试，证明删 「plants-vs-zombies.html」 时真文件始终在、卡片发出、点“不要”后文件原样。
5. 第 5 条：改了东西没说话时自动补一条消息。
每一步各一个 PR，界面部分（卡片、“做过的事”的新行）先出可点原型给 Andy 看。

<a id="options"></a>

## 放弃的做法

- **解析命令文字找 `rm`。** 删文件的写法太多（`mv` 覆盖、脚本里的 `os.remove`、`find -delete`），永远漏；系统本来就在命令跑完后知道改了哪些文件（前提 3），按效果判断是准的。
- **只改提示词，叫模型别动无关文件。** 这是靠模型自觉，没有程序拦，正是这次出事的地方。
- **外来事件轮完全不给工作区工具。** 外来事件轮也有正当的用处（例如把邮件附件存成文件），新建文件不伤你已有的东西，不该一起禁掉。
- **先让命令改真文件，事后发现不该改再用副本还原、再问你（本 ADR 上一版的做法）。** 顺序反了：你还没同意，文件已经被删过一次；还原之前如果服务重启或还原失败，删就成了真的；别的轮在这一两秒里会读到被删的状态；你点“不要”时还得再撤一次。Andy 12-16 21:23 JST 指出这一点。草稿层让真文件在你同意之前完全不动。
- **执行前把你的文件设成不可改（chattr +i）。** 真文件确实不会被动，但命令会直接报错，模型拿不到“改成什么样”，没东西给你看；而且分不出改和删，你发起的轮里该直接改的也改不了。
- **像 Claude Code 自动模式那样每个动作执行前让一个模型审查。** 每次调用都要多花一次模型钱，判断也是猜；草稿层里改了什么是精确算出来的，也不花钱。
- **自己写差异算法，或在 App 里另找一个 Swift 差异库。** jsdiff 是最常用的 JavaScript 差异库，Pi 已经带着，服务端算一次、App 只管画，iPhone 和 Mac 共用同一份结果；Swift 标准库的 `difference(from:)` 只给插入和删除的位置，不分段、不带上下文，还得自己补，没必要。
- **每处改动单独 Keep / Undo（Cursor 的做法）。** Cursor 是给程序员一边写代码一边挑着收；你要的是看清改了什么、整份文件能撤回，按文件撤回已经够，按处撤回会让卡片和“做过的事”多出一层按钮。
- **只列出改了哪些文件、让你自己打开新旧两版去比。** 现在 App 就是这样（前提 7），你看不出改了哪几行，等于没告诉你。
- **删除不问，因为有副本能恢复。** 副本让删除能撤回，但 Andy 定过“删东西先问”（前提 8）；删除比改动少得多，问一次的代价小。

<a id="consequences"></a>

## 后果

- 外来事件轮想动你已有的文件时，你会多收到一张卡片；这是故意的，换来的是没有你看不见的改动。
- 每次工具调用多一步“看草稿、收进去”，要在上线顺序第 2 步量出实际多花的时间；一轮内的命令看到的是叠起来的视图，和现在用起来一样。
- 要你同意的改动在你点之前一直放在草稿里，别的轮看到的是真文件原样。
- 事故 I-261216-l8rv 的门槛是上线顺序第 4 步的测试。
