---
status: active
document_type: adr
decision_status: accepted
approved_version: "b13b5a26fb30"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrYNBEY49MyRcbEv6Lob3Nk9"
approved_at: "2026-12-30T00:14:00Z"
approved_choice: "同意，照方案改"
supersedes: ""
superseded_by: ""
amends: "docs/adr/0390-say-one-true-sentence-before-the-first-tool.md, docs/adr/0426-answer-in-time-when-thinking-runs-long.md"
date: "2026-12-29"
covers: "clients/apple/Sources/HimawariChat/ProcessRowView.swift, clients/apple/Sources/HimawariChat/FileChangeNote.swift, packages/application/src/services/round-progress.ts, packages/application/src/services/opening-line.ts, packages/application/src/services/context-formation-service.ts, packages/application/src/services/recall-on-its-way.ts, packages/runtime-pi/src/held-answer.ts"
verified_at: 352699d972fe7b2f848af97d00179c55d4806e15
---

# ADR 0429：回答前那一行只说真事，没有就不写字

<a id="ask"></a>

## 要定什么

**同意把回答前那一行改小、只留一句真话，并照下面两处提速。** 可点的原型：<https://claude.ai/artifact/PP5ReyRMCFSND7NnZwvu2K>（第 1 版）。

起因是 Andy 2026-12-30 的两句话：“这里这么大的字体，不美观！不优雅！”；“‘在准备’是准备啥？……我感觉准备的步骤在一次 loop 里面太多了，且显示出来对用户没啥价值”。loop 指模型想一下、用一次工具、再回到模型的一圈。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。**

- 苹果《Human Interface Guidelines》：“Avoid labeling a spinning progress indicator.”，“Avoid vague terms like *loading* or *authenticating* because they seldom add value.”（<https://developer.apple.com/design/human-interface-guidelines/progress-indicators>）；“instead of ‘Processing…’, say ‘Finding substitutions for ingredients’”（<https://developer.apple.com/design/human-interface-guidelines/generative-ai>）。
- Claude App 想的时候有一行带计时的“Thinking”，可以点开（<https://support.claude.com/en/articles/8664678>）。这一行的字号、没话说时显示什么，Claude 和 ChatGPT 都没有公开写明，查不到，不拿来当依据。

**根因还是表面。** 样子的根因：字号单独定成 17 点，回答改成 16 点时（ADR 0420）它没跟着改，还有一份动着时用的样式各写各的。“在准备”的根因：程序把“等模型反应”和“模型在写工具调用”都算成“准备”，见 `packages/application/src/services/round-progress.ts` 的 `PREPARING`。慢的根因是每圈都要等模型约 3 秒，不是我们准备太多。

<a id="facts"></a>

## 事实

生产机 2026-12-30 06:52 到 08:21 JST，Andy 的 8 轮（只读，运行 52636230419、52637518805）。

| 这一轮 | 圈数 | 开头我们自己准备 | 后面每圈我们自己准备 | 等模型反应，合计 | 全程 |
| --- | --- | --- | --- | --- | --- |
| 06:52 天气 | 3 | 6.6 秒 | 3.8、0.1 秒 | 8.4 秒 | 25.0 秒 |
| 07:43 到 07:44 通话，5 轮 | 1 到 2 | 1.5 到 2.5 秒 | 0.1 到 0.2 秒 | 2.7 到 5.4 秒 | 5.5 到 10.5 秒 |
| 08:19 天气 | 2 | 1.3 秒 | 0.1 秒 | 6.0 秒 | 17.8 秒 |
| 08:20 新闻 | 5 | 1.1 秒 | 0.1 到 0.2 秒 | 15.5 秒 | 40.1 秒 |

- “新闻”那一轮，“在准备”长的出现 5 次，合计约 17 秒，其中我们自己的准备 1.6 秒，其余是等模型。每圈重做的只有把新结果接到末尾，约 0.1 秒；找记忆、挑旧对话、拼上下文每轮只做一次。
- 06:52 那两次长准备是磁盘卡住，归性能那条线（PR 2066 及后续）。
- 开头最长的一步是挑旧对话：做了的 6 轮各 0.66 到 0.95 秒，其中 3 轮一段也没挑出来。
- 对话约 10 万 token（模型计长度的单位）时，等第一个字中位约 3 秒；5 千到 2 万 token 约 1.3 秒（12-29 全天，运行 52634561760）。
- 截图里两句都是真的：第 6 秒说“先搜新闻”，搜索 7.5 秒做完，第 11.6 秒起在看昨天那份简报的样式。旧的那句留在气泡里，所以对不上。

<a id="premises"></a>

## 前提

1. 每圈一开始就写成“在准备”。`packages/application/src/services/round-progress.ts` 的 `PREPARING`：“runtime.turn_started”“runtime.thinking.ended”“runtime.tool_call.started”。
2. 过期的开场白在正式回答开始时才收掉。[ADR 0390](0390-say-one-true-sentence-before-the-first-tool.md) 决定 6（PR 2062）：“正式的回答开始写时，过期的那句开头就从气泡里收掉”。
3. 模型的工具调用紧跟在开场白后面。今早有开场白的 5 轮，开场白开始到工具调用开始隔 0.03 到 0.14 秒。
4. 挑旧对话到停线就不做，做的时候挡在问模型之前。`packages/application/src/services/context-formation-service.ts`。

<a id="decision"></a>

## 决定

1. **这一行用系统的脚注字（默认 13 点，跟着系统字号变），灰色，图标跟着字一起变大变小，左边和气泡里的字对齐。** 做事中、等你同意、没做成、停了、断网、改了文件、后台的活，全用同一个组件和同一份样式，多出来的几份删掉。
2. **没有真东西可说时，只有三个轻轻闪的点，不写字。** 删掉“在准备”“在想”“在写回答”。读屏软件（VoiceOver）念“正在回答”。
3. **一件事做完、等模型接着想的时候，那一行留在原处，不跳回空点。** 有了下一件真事才换。想超过 6 秒照 ADR 0426 写它在想什么。
4. **调工具前的那一句开场白写在这一行，不进气泡。** 下一次回复里的步骤顶掉它，同一时刻只有一句。开场白超过一句的，照旧进气泡。为分清后面跟的是工具还是正文，第一句最多晚 0.5 秒显示。ADR 0390 决定 6 判定要留下的话，回答写出来时照样放进回答。
5. **真卡住才说原因。** 5 秒没动静时写明是模型没回应、换了一条路，还是服务器自己慢；断网照旧写断网。
6. **先发问，不等挑旧对话。** 两件事同时开始，模型的字和工具调用先扣着：没挑出东西就放出来；挑出了就作废，把旧对话接在末尾重问，前面一个字不改。已经给你看过一个字就不再作废。作废的不进历史和步骤页，用掉的额度照实记账。到停线时本来就不挑，也就没有这一步。
7. **互不相干的事一次发出去。** 提示词里“查资料时几个查询一起发”扩大到看旧文件、读邮件这类不靠对方结果的步骤。
8. **目标和读回。** 上线满 3 天读生产：去挑了、但什么也没挑出来的轮，从发出到问模型中位 1.3 秒以内（现在 3 轮中位 2.1 秒）；挑出了的不比现在慢；后面每圈 0.2 秒以内。达不到就接着查。

<a id="split"></a>

## 谁做哪一段

- 上一句答完就提前备好下一句要用的（对话、记忆、工具）：语音那条线照 ADR 0428 做一套，打字也用它，这里不另写。
- 数据库、磁盘、历史读写：性能那条线。
- 等模型反应：ADR 0426 决定 1 的快速版，2027-01-24 考过再换。短请求实测 1.3 变 0.7 秒，长对话没量过。

<a id="cost"></a>

## 代价

- 挑出旧对话的轮，多付一次开头的输入。前面都在缓存里，“新闻”那轮一次约 0.0004 美元。
- 直接回答的轮，第一句最多晚 0.5 秒出现。
- 决定 7 多查了用不上的东西时，白花一次工具调用。

<a id="options"></a>

## 放弃的做法

- **只把字改小：** “在准备”还是会一圈一圈跳出来。
- **换个说法，例如“在等模型”：** 说的是真话，但你做不了什么，每圈都闪一次。
- **两圈之间变回三个点：** 有字没字来回闪。
- **不挑旧对话：** 会答得更差。

<a id="acceptance"></a>

## 怎么算做好

- 正向：问“新闻？”，从头到尾同一时刻只有一句，换步骤时原处替换。反向：直接能答的问题，除了三个点什么字都不出现。
- 正向：挑不出旧对话时，第一个字提前出现。反向：挑出来时，答案用得上旧对话，作废的那次没有动过任何工具。
- 深色、浅色、默认和最大字号各截一张真 App 的图。

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `clients/apple/App/UITests/ChatComposerTests.swift`「testEveryLineOfTheChatGrowsWithTheTextSize」「testAModelThatDoesNotRespondIsSaidAndForHowLong」；真 App 截图：[运行 52647063423](https://github.com/sixianli/himawari-agent/actions/runs/52647063423) | |
| 2 | 已做 | `clients/apple/App/UITests/ChatComposerTests.swift`「testNothingToSayIsThreeDotsWithoutAWordAndVoiceOverHearsThatItIsAnswering」；真 App 截图同上 | |
| 3 | 已做 | `test/integration/round-progress.test.ts`「[ADR-0429] keeps the last real thing on the line while the model is asked again, and says nothing before there is one」 | |
| 4 | 已做 | `packages/application/test/opening-line.unit.test.ts`「never shows it in a bubble, and drops it once the next reply starts a step」 | |
| 5 | 已做 | `test/integration/round-progress.test.ts`「[ADR-0429] tells a watching App what is stuck after five seconds without any new record, once, and REVERSE: not while the model is thinking」 | |
| 6 | 已做 | `test/integration/asks-while-recalling.test.ts`「throws the first reply away, asks again with the old conversation at the end, and books both requests」；`packages/runtime-pi/test/asks-while-recalling.compat.test.ts`「[ADR-0429] runs no held tool until recall has settled」 | |
| 7 | 已做 | `apps/agent-service/test/prompt-wording.unit.test.ts`「[ADR-0429] asks for every read-only step that needs no other result to go out together, not only web searches」；模型照不照做，2027-01-02 还说不准：上线后要用工具的步骤只记到 16 批，其中 2 批一次发了不止一个（上线前 178 批里 35 批） | |
| 8 | 已做 | 2027-01-02 读回（[运行 53232414932](https://github.com/sixianli/himawari-agent/actions/runs/53232414932)，上线两天二十一小时）：没翻到旧对话的 57 轮，从发出到问模型中位 0.75 秒（目标 1.3 秒以内）；翻到、重问过的 47 轮，第一个字中位 5.2 秒，上线前挑过的 39 轮是 7.3 秒，但中间换了模型，所以只说明没变慢；后面每圈 26 次，中位 0.11 秒、最长 0.19 秒（[运行 53232607776](https://github.com/sixianli/himawari-agent/actions/runs/53232607776)）。停线时没挑的 20 轮不算在内。以后由每日核对看着：`test/tooling/prep-time-gate.test.mjs`「[ADR-0429] [I-261222-tysi] REVERSE：同样那 15 轮每轮真慢了 0.3 秒就红，不被挑旧对话盖住」 | |
