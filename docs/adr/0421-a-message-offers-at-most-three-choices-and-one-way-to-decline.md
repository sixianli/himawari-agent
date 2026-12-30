---
status: active
document_type: adr
decision_status: accepted
approved_version: "fabbddea637a"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrJu2as4Cw5LPC2F1gYLJxKH"
approved_at: "2026-12-29T21:44:26Z"
approved_choice: "同意，去掉"
supersedes: ""
superseded_by: ""
amends: "docs/adr/0285-one-main-thread-subthreads-and-one-inbox.md, docs/adr/0377-what-himawari-cannot-do-yet-is-owed-and-asked-again-once-it-can.md"
date: "2026-12-28"
covers: "packages/prompt-catalog/src/inbox.ts, packages/prompt-catalog/src/owed.ts, apps/agent-service/src/production-message-options.ts, clients/apple/Sources/HimawariChat/MessageOptionsView.swift"
verified_at: cb6a21e1ba798c93273ed833f60d0ba958d05310
---

# ADR 0421：一句话下面最多三个选项，不想要就不点

<a id="contents"></a>

## 阅读导航

- [要你定什么](#ask)
- [两个问题的回答](#answers)
- [前提](#premises)
- [根因](#root-cause)
- [决定](#decisions)
- [实现对照](#implementation-map)
- [放弃的做法](#options)
- [后果](#consequences)

“选项”指 Himawari 一句话下面可以点的按钮。可点原型：<https://claude.ai/artifact/PpbACTfprmewP6vESWSWTV>。

<a id="ask"></a>

## 要你定什么

**同意去掉“不用了”这类只表示拒绝的按钮：不想要，不点、接着说别的就行，按钮自动收起。** 最多 3 个、横着排照旧。你 2026-12-29 圈出来的那一次会变成：

| 现在 | 改后 |
| --- | --- |
| 建提醒: 起床，去三亚凤凰机场…；建提醒: 最迟起床时间…；不用了 | 建提醒 12月30日 05:35: 起床，去三亚凤凰机场… |
| 两个提醒看不出哪个是 5:35、哪个是 5:50 | 问的是 5:35，就只给 5:35，时间写在按钮上 |

讲解不做成按钮：每条是干什么的，正文里先用一句话写清；还想细问就打字。

<a id="answers"></a>

## 两个问题的回答

**大厂遇到同样情况怎么做、用户看到什么。**

- OpenAI 的 Codex：给模型的工具说明写“Provide 2-3 mutually exclusive choices”，并写“Do not include an "Other" option in this list; the client will add a free-form "Other" option automatically.”（[源码](https://github.com/openai/codex/blob/main/codex-rs/core/src/tools/handlers/request_user_input_spec.rs)）。用户看到两三个互不重叠的选择，外加一个自己填。
- Claude：提问工具的每个问题是“Array of 2-4 choices”（[文档](https://code.claude.com/docs/en/agent-sdk/user-input)）。
- 苹果：“Avoid displaying more than four buttons in an action sheet, including the Cancel button.”（[Action sheets](https://developer.apple.com/design/human-interface-guidelines/action-sheets)）；按钮的点击区域至少 44x44 点（[Buttons](https://developer.apple.com/design/human-interface-guidelines/buttons)）。前一条说的是系统弹出的操作表，这里借用它的数量。
- ChatGPT 和 Claude 手机 App 的聊天里给几个按钮，官方没有写明，没查到。

**根因还是表面。** 是根因：改的是模型给选项的规则和它填的格子，不只是把 7 个按钮挤小。只改排版的话，仍是 7 个意思重叠的选择。

<a id="premises"></a>

## 前提

1. 模型看到的说明没有上限，还叫它自己定：[inbox.ts 第 326 行](https://github.com/sixianli/himawari-agent/blob/1ab89ef22/packages/prompt-catalog/src/inbox.ts#L326)“给几个、给什么由你判断，不按事情种类套模板”。
2. 程序的上限是 50 个：[production-message-options.ts 第 60 行](https://github.com/sixianli/himawari-agent/blob/1ab89ef22/apps/agent-service/src/production-message-options.ts#L60) `OPTION_LIMIT = 50`。
3. “不用了”不是模型写的，是程序固定加在最后的：同一条说明里写“程序会在最后自动加一个‘不用了’”。点它会替你发一句“不用了”，再让 Himawari 答一轮；而你接着说任何话，App 本来就会把按钮收起（`clients/apple/Tests/HimawariChatTests/AnsweredOptionsTests.swift`「optionsFoldOnceTheOwnerSaysAnythingAfterThem」）。
4. 界面固定一行一个：[MessageOptionsView.swift 第 13 行](https://github.com/sixianli/himawari-agent/blob/1ab89ef22/clients/apple/Sources/HimawariChat/MessageOptionsView.swift#L13)用竖排容器。设计稿写的高度是 44 点，但系统玻璃按钮在外面又加了一圈，按你的截图量，实际约 58 点高；7 个连间隔约 454 点，占屏幕高度的 53%。
5. Andy 2026-12-28 的问题清单第 10 项：“默认不超过 3 个、最多 4 个”“拒绝/跳过类只保留一个”“很多情况一句话问清楚比 7 个按钮更好”。
6. 未核实：以前其他回答各给了几个选项。现有的只读查询拿不到这个数，编码时加上，上线前后各读一次。

<a id="root-cause"></a>

## 根因

1. **把两个问题乘在了一起。** “要哪条”有 3 种，“先讲讲哪条”又有 2 种，再加跳过，全部摊开就是 6 个。没有规则说一组选项只回答一个问题。
2. **拒绝有两个来源。** 模型写了“两条都跳过”，程序又加一个“不用了”。模型没有地方写合适的拒绝说法，就另写了一个。
3. **界面把每个按钮都当一整行。** 短短四个字也占 58 点高的一行，数量一多就占满屏幕。

<a id="decisions"></a>

## 决定

1. **一组选项只回答一个问题，彼此不重叠。** 同一条话里有几件事要问，先问最要紧的一件。讲解、展开、追问不做成选项：该讲的先写进正文。
2. **最多 3 个，平常 1 到 2 个就够。** 可选的更多时，由模型留下最可能选的几个，或者合成一个方向，点了再问细节。
3. **先想要不要给按钮。** 答案是开放的（预算多少、哪天方便），或者一句话就问清了，就直接问，不给按钮。
4. **不给只表示拒绝的按钮。** 不想要就不点，接着说别的也行，按钮自动收起。没点的当作这次不要，不追问；你用文字拒绝了，由模型记下。要你批准的事（花钱、发给别人、删除）走同意卡，那上面的“不要”照留。以前的消息下面也不再显示它。
5. **意思由模型判断，程序只管数量和格式。** 模型给了超过 3 个，工具不收，说明原因让它在同一轮里合并后重给；两个按钮上的字一样也不收；程序不悄悄砍掉多出来的，也不用词表猜哪个是拒绝。
6. **带动作的选项一样算数。** 按钮上的字仍由程序按真实内容生成，写明能分清的那一处：提醒写哪天几点，邮件写发给谁；写得下就写全，不截断。
7. **按钮横着排，放不下才换行。** 每个至少高 44 点，间隔 8 点；字比现在小一点，跟着系统字号变。长的自己占一行，字号放大时多换几行，不挤不截。每个是一圈淡虚线框、没有底色，同一个样子；点了才变成一条实心的话。系统开了“增强对比度”时线自动变深。iPhone 和 Mac 用同一份。样子见原型第 3 版（<https://claude.ai/artifact/Nfs5WLvs15JgwdLpnHEKHz>，2026-12-29），取代先前的系统玻璃按钮。
8. **欠着的事一次也最多问 3 件。** 真能办的超过 3 件时先问最要紧的，其余接着欠，下次再问。
9. **以前的旧消息照原样显示**，只换成新的排法，不删里面的选项。
10. **过了才算做完。** 真模型考题：两个候选要采用或讲解，结果不超过 3 个、没有只表示拒绝的、意思不重叠；另考五个候选、一条话里两件事、带动作的选项；反向考开放问题和“好的谢谢”，应当没有按钮。界面在模拟器上截图：同一场景的正文结尾和全部按钮同屏，按钮不挡字；最大字号也看一遍。
11. **同意就是全部同意。** 测试过了由线程自己合并、上线，读回生产结果后报告，不再逐步问。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `apps/agent-service/test/message-options-prompt.unit.test.ts`「asks one question per set and keeps explaining out of the options」 | |
| 2 | 已做 | `test/integration/message-options.test.ts`「[ADR-0421] takes at most three options and hands more back instead of dropping any」 | |
| 3 | 已做 | `apps/agent-service/test/message-options-prompt.unit.test.ts`「asks an open question in words instead of offering options」 | |
| 4 | 已做 | `test/integration/message-options.test.ts`「[ADR-0421] shows no button that only declines, not even under an older set that had one, and refuses the model's own」；`test/integration/message-options.test.ts`「[PROPOSAL-3] counts a proposal the owner passed over as not wanted this time, without asking again」 | |
| 5 | 已做 | `test/integration/message-options.test.ts`「[ADR-0421] takes at most three options and hands more back instead of dropping any」；`test/integration/message-options.test.ts`「[ADR-0421] refuses two options whose buttons would read the same」 | |
| 6 | 已做 | `test/integration/message-options.test.ts`「[OPTIONS-3] labels an action from its real arguments, runs it once for two taps, and lets exactly those arguments through」；`apps/agent-service/test/action-button-label.unit.test.ts`「tells two wake-up reminders apart by their time」 | |
| 7 | 已做 | `clients/apple/App/UITests/ChatOptionsTests.swift`「testOptionsSitSideBySideUnderTheAnswerOnOneScreenAndEachIsAFingerHigh」；`clients/apple/Tests/HimawariCoreTests/OptionRowsTests.swift`「anOptionThatDoesNotFitStartsTheNextRow」 | |
| 8 | 已做 | `apps/agent-service/test/message-options-prompt.unit.test.ts`「asks about at most three owed things at a time」 | |
| 9 | 已做 | `test/integration/message-options.test.ts`「[ADR-0421] still shows every option of an older set that had more than three」 | |
| 10 | 已做 | `clients/apple/App/UITests/ChatOptionsTests.swift`「testOptionsSitSideBySideUnderTheAnswerOnOneScreenAndEachIsAFingerHigh」；真模型题集 `evals/reply-options/suite.json` 考过两轮（运行 52273083391、52279150374），没有一次超过 3 个加一个拒绝；去掉拒绝以后的说明还没用真模型重考，考试额度停用中，恢复后补考 | |
| 11 | 已做 | `test/tooling/production-ops.test.mjs`「tool-context counts how many options each set under a reply had, by Tokyo day, without the words on them」；PR 1936 上线后，2026-12-29 21:05 JST 用运维 `tool-context` 读回（运行 52516064193）：新给的 1 组是 2 个选项加 1 个自己写的拒绝话；上线前 30 天 27 组里有 6 组超过 3 个。样本只有 1 组，超过 3 个由 `reply_options_create` 当场退回拦住 | |

<a id="options"></a>

## 放弃的做法

- **分两层：先选“采用 / 讲解 / 跳过”，再选哪条。** 你清单里提到的一种。两个候选时，每次都要多点一次、多等一轮回答；一层 4 个已经放得下。候选更多时仍用它（决定 2）。
- **留一个“不要”按钮（2026-12-28 定过，2026-12-29 取代）。** 那时想的是点一下就能表态；实际上不点就是不要，它只多占一格、多一轮回答。
- **两列等宽的格子。** 字长短不一，长的会被挤成好几行。
- **做成可以多选再提交的勾选框。** 两条候选要点三下，比现在还多。
- **只改排版，或程序只留前 4 个。** 意思重叠还在，还可能砍掉你真正想要的那个。

<a id="consequences"></a>

## 后果

- 模型超了要重给一次，那一轮会多等几秒；说明写清后应当少见，上线后读回次数。
- 工具说明变了，上线后每个对话的缓存要重算一次。
- 回滚办法：退回上一个版本的程序。没有新表，存着的选项新旧版都读得了。
