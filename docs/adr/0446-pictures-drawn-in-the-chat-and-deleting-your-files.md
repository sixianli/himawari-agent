---
status: active
document_type: adr
decision_status: accepted
approved_version: "363c4ee6d8db"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgr9edQyWZCVzBNwo5DSEHUsF"
approved_at: "2027-01-01T09:24:53Z"
approved_choice: "同意,三处都改"
supersedes: ""
superseded_by: ""
amends: "docs/adr/0338-himawari-asks-before-touching-your-files-it-was-not-asked-to.md"
date: "2027-01-01"
covers: "apps/agent-service/src/production-file-changes.ts, apps/agent-service/src/production-file-change-approvals.ts, clients/apple/Sources/HimawariManage/HerWork/HeldFileChangePage.swift, clients/apple/Sources/HimawariManage/DeviceActions/HeldDeletionCard.swift, clients/apple/Sources/HimawariChat/DrawingBlock.swift, clients/apple/Sources/HimawariChat/MessageFilesView.swift, packages/prompt-catalog/src/chat.ts"
verified_at: c63df05ceb599528c951c8d3791f982aa18856d1
---

# ADR 0446：图直接画在聊天里；自己这件事里新建的文件自己收走，删你的文件才问

**Andy 2027-01-01 同意：这三处一起改。** 让它画图，图直接出现在聊天里；它自己刚建的文件自己删，不来问；删你的文件时，一张卡说清删哪几个、删了能不能找回。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。**

- 画图：Claude 的[自定义图](https://support.claude.com/en/articles/13979539-custom-visuals-in-chat-and-cowork)“rendered inline as part of the response”，图就在回答里；但它的手机 App 不显示，“They don’t render on Claude for iOS or Claude for Android”。我们的 iPhone App 已经能在点开的页面里运行网页，所以手机上也能做到。
- 删文件：[Claude Code 的自动模式](https://code.claude.com/docs/en/permission-modes)默认拦的是“Irreversibly destroying files that existed before the session”，也就是这次开始之前就有的文件；这次自己新建的不在里面。

**根因还是表面。** 根因。Andy 2027-01-01 看到的两张同意卡来自事故 [I-270101-zb76](../incidents/I-270101-zb76.md)：它先被逼着把自查截图放进交付区（已在 [PR 2237](https://github.com/sixianli/himawari-agent/pull/2237) 改掉），程序又不分文件是谁、什么时候建的，一律当成“你已有的”。这份方案改第二段，不按文件名认截图。

<a id="premises"></a>

## 前提

1. 现在任何一轮删任何没删掉的文件都扣下来问：`apps/agent-service/src/production-file-changes.ts` 的 `holdFor` 把 `thread_artifacts` 里没标删除的全部路径放进 `remove`，没有一项看是不是这一轮建的。
2. 这是照已同意的规则做的：[ADR 0338](0338-himawari-asks-before-touching-your-files-it-was-not-asked-to.md) 决定 2 写“任何一轮删你已有的文件，留在草稿里不收，同时给你发一张卡片”，开头把“你的文件”定义成表里没标删除的行。所以这里是改规则，要 Andy 同意。
3. 删掉的文件能找回：同一份 ADR 决定 4 写“撤回就是用副本恢复到改之前（删掉的就恢复回来）”。副本可能没存成，`apps/agent-service/src/production-thread-artifacts.ts` 里 `copyRef` 可以是空的，这时撤不回。
4. 卡片现在的字没写能不能找回：`apps/agent-service/src/production-file-change-approvals.ts` 写的是“删除先放在草稿里，你同意了才真的删；不同意就保持原样。”
5. 聊天里的回答不认图片：`clients/apple/Sources/HimawariCore/AnswerMarkdown.swift` 的 `AnswerBlock` 只有段落、标题、列表、引用、代码、表格、横线。
6. 聊天列表里同时有好几张活的网页时的内存和滚动，2027-01-01 在模拟器上量过（[运行 53143103680](https://github.com/sixianli/himawari-agent/actions/runs/53143103680)，8 张一直在动的图来回滑，每档跑两遍）：每张活的图约占 30 MB，App 自己一直在 63～76 MB；同时活 1、2、3 张时晚到的帧是 5～7%、9～10%、6～8%，看不出随张数变多。所以最多同时活 3 张，其余显示静止画面。真机还没量。

<a id="decisions"></a>

## 决定

1. **自己这件事里新建的文件，自己删，不问。** “这件事”指你一句话（或一件外来的事）引起的那一轮，连同它派出去的子任务、转到后台接着做的部分。一个文件的第一版是这件事里由 Himawari 写出来的，就不扣；你传来的、别的事里留下的，照旧先问你。程序看的是存下来的“谁在哪一轮建的”，不看文件名，也不由模型自己说。建了又删的不出卡片、不进“做过的事”；存下的副本照旧保留，“照片和文件”里标“已删”。
2. **外来的事改你的文件，照旧先问。** ADR 0338 里关于改动的规则不变。
3. **让它画图，图直接画在回答里。** 模型把图做成一个网页、SVG 或图片文件，在回答里该出现的位置用图片写法引用它；App 就在那里画出来。能拖能点的图在聊天里就能拖能点，点右上角放大到全屏。图不能联网，也碰不到聊天里别的内容。画在回答里的文件，下面不再重复出一张文件卡片，在“照片和文件”里照样找得到。画不出来时退回文件卡片，不留空白。
4. **话和样子一致。** 画在聊天里的图，回答直接讲图，不说“打开文件看”；只有你要文件时才交文件卡片。
5. **删你的文件，同一件事只出一张卡。** 还没答的那张卡在，后来又要删的并进同一张。卡上列出每个文件的缩略图和名字，点缩略图看文件；每个都能单独留下。按钮写“不删”和“删掉 2 个”，删除用系统红，不再放“看改动”。改文字文件的卡保留“看改动”。
6. **能不能找回，写在卡上，不截断。** 每个文件都存了副本，写“删了也能找回：在‘做过的事’里点撤回”；有没存成副本的，点名写“删了找不回”。由程序照实际有没有副本写。

<a id="implementation"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/integration/held-file-change-approval.test.ts`「[I-270101-zb76] 这一轮自己建的文件自己删：不扣、不发卡、不进做过的事，真文件删掉、副本和“已删”留着」；`test/integration/held-file-change-approval.test.ts`「[I-270101-zb76] 派出去的子任务建的，主对话收到结果后删，也算同一件事；别的一轮来删同一个文件就先问」；`test/integration/held-file-change-approval.test.ts`「[ADR-0446] 反向：云电脑里早就有、但没登记过的文件，这一轮改过再删，也先问」；真实云电脑里的整条路在 `test/qualification/own-files-qualification.ts` | |
| 2 | 已做 | `test/integration/held-file-change-approval.test.ts`「[ADR-0446] 反向：外来的事改你已有的文件，照旧先问」；`test/integration/held-file-change-approval.test.ts`「[ADR-0446] 反向：一封邮件和子任务结果一起送到的那一轮，不能借“同一件事”删你让它做的文件；自己这轮建的可以」 | |
| 3 | 已做 | 真 App 连真服务器：`clients/apple/App/UITests/EndToEndTests.swift`「testAPictureHimawariDrewPlaysInsideItsAnswerAndOnlyAFileItHandedOverIsACard」；拖、放大不丢状态、画不出来退回卡片、几张图同时活着还滑得动：`clients/apple/App/UITests/ChatDrawingsTests.swift` | |
| 4 | 已做 | `npm run check:prompt-catalog`；`packages/prompt-catalog/src/chat.ts` 的 `chat.capabilities.workspace-file-cards`；发给模型的原文在 `docs/prompts/apps__agent-service__src__production-run-policy.txt` | |
| 5 | 已做 | 服务器并进同一张卡、按留下的删：`test/integration/held-file-change-approval.test.ts`「[ADR-0446] 同一件事先后要删两个你的文件：并进同一张卡，写明能找回；旧样子的卡点不动，留下的那个不删」；真实云电脑里在 `test/qualification/own-files-qualification.ts`；App 的卡、逐个留下、点图看文件：`clients/apple/App/UITests/FileDeletionCardTests.swift` | |
| 6 | 已做 | `test/integration/held-file-change-approval.test.ts`「[ADR-0446] 没存副本的那个点名写“删了找不回”，写在最前面、不截断」「[ADR-0446] 卡上写了能找回就真能找回：文件是在别的对话里存的，删掉后点撤回，内容和原来一样」；App 上整句显示、跟着留下哪个变：`clients/apple/App/UITests/FileDeletionCardTests.swift`「testAFileWithNoCopyIsNamedAsGoneForGoodUntilItIsKept」 | |

<a id="options"></a>

## 放弃的做法

- 按文件名认出截图和草稿再放行：写死，会认错。
- 删文件一律不问，反正能撤回：你的东西不见了自己却不知道，和“删东西先问”冲突。
- 只把截断的字放出来：卡片照样一张张来烦你。
- 画图只出图片：手机上省事，但不能拖、不能点，放大后字会糊。

<a id="delivery-order"></a>

## 先后

先做服务器的决定 1、5、6，再做 App 的卡片和聊天里的图。两处界面都不动通话页和聊天顶部的形象，等看画面（[PR 2233](https://github.com/sixianli/himawari-agent/pull/2233)）和定制形象两条线合进去后再改同一批文件。
