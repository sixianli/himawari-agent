---
status: active
document_type: adr
decision_status: proposed
implementation: not_started
supersedes: ""
superseded_by: ""
amends: "docs/adr/0285-one-main-thread-subthreads-and-one-inbox.md, docs/adr/0377-what-himawari-cannot-do-yet-is-owed-and-asked-again-once-it-can.md"
date: "2026-12-28"
covers: "packages/prompt-catalog/src/inbox.ts, apps/agent-service/src/production-message-options.ts, clients/apple/Sources/HimawariChat/MessageOptionsView.swift"
verified_at: 1ab89ef22b8c0ca81b5fde9fd14538ae1bebf811
---

# ADR 0421：要挑几条就给一张能勾的卡片，只能选一个才给按钮

<a id="contents"></a>

## 阅读导航

- [要你定什么](#ask)
- [两个问题的回答](#answers)
- [前提](#premises)
- [根因](#root-cause)
- [决定](#decisions)
- [放弃的做法](#options)
- [后果](#consequences)

“选项”指 Himawari 一句话下面可以点的按钮。可点原型：<https://claude.ai/artifact/PpbACTfprmewP6vESWSWTV>。

<a id="ask"></a>

## 要你定什么

**同意三种样子：能撤回的先做不问；要挑几条的给一张能勾的卡片；只能选一个的才给几个小按钮。** 你截图里的那一次会变成：

| 现在 | 改后 |
| --- | --- |
| 只采用 /verify、只采用 /insights、两条都采用、先详细讲讲 /verify、先详细讲讲 /insights、两条都跳过、不用了 | 一张卡片：/verify 和 /insights 各一行，名字下面写着是干什么的，建议的已经勾好；下面两个按钮“都不要”“加这 2 条” |
| 7 个按钮，连正文约占屏幕高度的 67% | 2 行加 2 个按钮，连正文约占 32% |
| 想要两条：找到“两条都采用”，点一下 | 点一下“加这 2 条” |
| 只要一条：点一下 | 去掉一个勾，再点“加这 1 条” |

百分比按 393×852 点的屏幕，用原型里的文字量的。

<a id="answers"></a>

## 两个问题的回答

**大厂遇到同样情况怎么做、用户看到什么。**

- OpenAI 的 Codex：给模型的工具说明写“Provide 2-3 mutually exclusive choices”，并写“Do not include an "Other" option in this list; the client will add a free-form "Other" option automatically.”（[源码](https://github.com/openai/codex/blob/main/codex-rs/core/src/tools/handlers/request_user_input_spec.rs)）。用户看到两三个互不重叠的选择，外加一个自己填。
- Claude：提问工具的每个问题是“Array of 2-4 choices”，并且能设成多选：“users can select multiple options”（[文档](https://code.claude.com/docs/en/agent-sdk/user-input)）。
- 苹果：“Avoid displaying more than four buttons in an action sheet, including the Cancel button.”（[Action sheets](https://developer.apple.com/design/human-interface-guidelines/action-sheets)）；按钮的点击区域至少 44x44 点（[Buttons](https://developer.apple.com/design/human-interface-guidelines/buttons)）。前一条说的是系统弹出的操作表，这里借用它的数量。
- ChatGPT 和 Claude 手机 App 的聊天里给几个按钮，官方没有写明，没查到。

**根因还是表面。** 是根因：“要哪几条”本来就是勾选，现在不再用按钮去拼每一种组合。把 7 个按钮挤小、或压到 4 个，候选一多还会再来。

<a id="premises"></a>

## 前提

1. 模型看到的说明没有上限，还叫它自己定：[inbox.ts 第 326 行](https://github.com/sixianli/himawari-agent/blob/1ab89ef22/packages/prompt-catalog/src/inbox.ts#L326)“给几个、给什么由你判断，不按事情种类套模板”。
2. 程序的上限是 50 个：[production-message-options.ts 第 60 行](https://github.com/sixianli/himawari-agent/blob/1ab89ef22/apps/agent-service/src/production-message-options.ts#L60) `OPTION_LIMIT = 50`。
3. “不用了”不是模型写的，是程序固定加在最后的：同一条说明里写“程序会在最后自动加一个‘不用了’”。
4. 界面固定一行一个：[MessageOptionsView.swift 第 13 行](https://github.com/sixianli/himawari-agent/blob/1ab89ef22/clients/apple/Sources/HimawariChat/MessageOptionsView.swift#L13)用竖排容器。设计稿写的高度是 44 点，但系统玻璃按钮在外面又加了一圈，按你的截图量，实际约 58 点高；7 个连间隔约 454 点，占屏幕高度的 53%。
5. Andy 2026-12-28 的问题清单第 10 项：“默认不超过 3 个、最多 4 个”“拒绝/跳过类只保留一个”“很多情况一句话问清楚比 7 个按钮更好”。
6. 未核实：以前其他回答各给了几个选项。现有的只读查询里没找到这个数，编码时加上，上线前后各读一次。

<a id="root-cause"></a>

## 根因

1. **把两个问题乘在了一起。** “要哪条”有 3 种，“先讲讲哪条”又有 2 种，再加跳过，全部摊开就是 6 个。可以同时要几条的事，用“只能点一个”的按钮来问，就只能把每种组合都写成按钮：2 条候选有 3 种要法，3 条有 7 种，4 条有 15 种。
2. **拒绝有两个来源。** 模型写了“两条都跳过”，程序又加一个“不用了”。模型没有地方写合适的拒绝说法，就另写了一个。
3. **界面把每个按钮都当一整行。** 短短四个字也占 58 点高的一行，数量一多就占满屏幕。

<a id="decisions"></a>

## 决定

1. **能撤回的先做，不问。** 只动 Himawari 自己这边、能撤回的事，做完说一句，不给选项。花钱、发给别人、删外面的东西，照旧先问。
2. **可以同时要几条的，给一张能勾的卡片。** 一条候选一行：名字，下面一句它是什么。Himawari 建议的先勾好，点一行就勾上或去掉。最多 4 行；更多时由模型挑出最值得的，其余在正文里带一句。
3. **卡片底下永远只有两个按钮。** 左边“不要”，右边实心，写会发生的事和勾了几条（“加这 2 条”）；一条没勾时右边点不了。你点之前什么都不会发生。沿用现有的成对按钮，字号特大时上下排。
4. **只能选一个的，用几个小按钮。** 最多 3 个，加 1 个“不要”。横着排，放不下才换行，每个至少高 44 点，仍是系统的玻璃按钮。替你发信这类带动作的只用这一种，不能多选：每点一次只同意那一件，字由程序按真实收件人和内容生成，不截断。
5. **一次只问一个问题。** 一条话里有几件事，先问最要紧的。讲解、展开不做成选项：卡片那一行或正文里已经写了，还想细问就打字。
6. **答案是开放的，直接问。** 例如预算多少、哪天方便，不给卡片也不给按钮。
7. **“不要”只有一个，由模型写成合适的话**（“都不要”“先不回”）。工具有专门的格子写它，程序保证只出现一次；没写就用“不用了”。点它仍然算拒绝，记录方式不变。
8. **用哪一种由模型判断，程序只管数量和格式。** 给多了，工具不收，说明原因让它在同一轮里重给；程序不悄悄砍，也不用词表猜哪个是拒绝。
9. **点完变成你的一句话**，写明选了哪几条（“加 /verify、/insights”），上面照旧有“选了”。服务器只收这张卡片里真有的那几条，重复点只算一次。
10. **欠着的事也用这张卡片**，一次最多问 4 件，其余接着欠。
11. **旧消息里的选项不删**，只换成新的横排。还没更新的 App 看不懂新卡片时，仍能看到正文、能打字回答。
12. **过了才算做完。** 真模型考题：两个候选、五个候选、写好的信、能撤回的事、一条话里两件事，各自用对样子、没有重叠、只有一个拒绝；反向考开放问题和“好的谢谢”，应当什么都不给。界面截图：正文结尾和整张卡片同屏、互不遮挡；浅色、深色、最大字号和旁白都看一遍。iPhone 和 Mac 用同一份。
13. **同意就是全部同意。** 测试过了由线程自己合并、上线，读回生产结果后报告，不再逐步问。

<a id="options"></a>

## 放弃的做法

- **第 1 版：最多 3 个按钮加 1 个“不要”，到处都用。** 仍在拿按钮拼组合，3 条候选就写不全。它的好处是“只要一条”少点一下。
- **不先勾好，让你自己勾。** 同意建议要多点几下。先勾好不会替你做主：不点右边的按钮就不生效。
- **分两层：先选“采用 / 讲解 / 跳过”，再选哪条。** 每次多点一次、多等一轮回答。
- **只能选一个的也做成卡片。** 要先选再确认，多点一下；小按钮点了就办。

<a id="consequences"></a>

## 后果

- 工具多一种填法，点选命令要能带几条；服务器先上线，App 随后的 TestFlight 包才看得到新卡片。
- 模型填错要重给一次，那一轮多等几秒；上线后读回次数。
- 工具说明变了，上线后每个对话的缓存要重算一次。
- [界面设计规范](../ui-ux-design-guide.md)第 64、67 条里讲选项的几句，编码时一起改。
- 回滚办法：退回上一个版本的程序。没有新表；回滚后新卡片那几条消息只剩正文。
