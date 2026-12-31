---
status: active
document_type: adr
decision_status: accepted
approved_version: "10f207f3f2d3"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrDAMumWNaQSV9k2b4SwweYg"
approved_at: "2026-12-23T07:39:11Z"
approved_choice: "同意，照原型改"
supersedes: ""
superseded_by: ""
amends: "docs/adr/0369-long-jobs-move-to-one-background-layer-with-the-whole-conversation.md, docs/adr/0386-the-developer-pages-answer-one-decision-each.md"
date: "2026-12-23"
covers: ""
verified_at: "b7dffbeefac7eef8dad1bf19f7e62009c82077e6"
---

# ADR 0395：每件事的进度只跟着你那句话，新问题不等旧任务

<a id="contents"></a>

## 阅读导航

- [要你定什么](#ask)
- [两个问题的回答](#answers)
- [发生了什么](#facts)
- [根因：为什么修过几次还会再出现](#root-cause)
- [前提](#premises)
- [决定](#decision)
- [实现对照](#implementation)
- [两件同时动手，会不会互相弄坏](#side-by-side)
- [会删掉的旧代码](#removed)
- [和别的线程怎么分工](#other-threads)
- [上线顺序和验收](#delivery-order)
- [费用](#cost)
- [放弃的做法](#options)
- [后果](#consequences)

本文的“一轮”指 Himawari 为你一句话从头忙到答完的整个过程。“一步”指其中一次动作，例如打开一个网页。“让路”指旧的一轮转到后台接着做，不挡你的新问题。

<a id="ask"></a>

## 要你定什么

照这个原型改吗？原型能点，六种情形和开发者页都在里面：<https://claude.ai/artifact/C53UFCyeuhqTMRTQChGGjQ>

```mermaid
flowchart LR
  A["你说一句话"] --> B["这句话下面一行进度"]
  B --> C["答案"]
  D["你又说一句"] --> E["马上开始"]
  D -.->|"旧的还没完"| F["旧的让到后台，<br/>留在自己那句话下面"]
  F -->|"做完"| G["结果作为新消息，<br/>带着你当时那句话"]
```

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做，用户看到什么。**

- Claude Code：还没开始处理的话显示成灰色，“so you can tell which messages Claude hasn't started on yet”；手上的活可以转后台，“that work moves to the background and keeps running, and Claude reads your messages in the same turn”（<https://code.claude.com/docs/en/interactive-mode>）。后台那件要你同意时，“surfaces the prompt in your main session and names the subagent that is asking”（<https://code.claude.com/docs/en/sub-agents>）。
- OpenAI 的开发文档：后台的活带编号，“Save `delegation.id` so you can match updates to that request”；“Live speech and delegated work continue independently”（<https://developers.openai.com/api/docs/guides/live-delegation>）。
- Muse：一个长对话里能连着交代几件事；正在做什么显示在头像下面，点开看记录（<https://muse.ai/blog/how-we-designed-muse>）。
- ChatGPT 和 Claude 的手机 App 遇到同样情况怎么显示，没有找到官方说明。

**根因还是表面。** 根因。App 里“没做完就放到最底下”这条规则、服务器上“一次只放一轮”这条规则，都整个换掉，不再给它们加例外。

<a id="facts"></a>

## 发生了什么

生产记录，2026-12-23，JST（运维工具 run-trace 的 GitHub 运行 51271380804、run-timeline 的 51271386025）：

| 时间 | 发生的事 |
| --- | --- |
| 14:22:17 | 你让它用 Mac 的 Chrome 依次试五个网站 |
| 14:26:01 到 14:31:01 | 打开 yodobashi.com 等满 5 分钟，失败 |
| 14:31:04 | 再开一次，停下等你同意 |
| 15:57:26 | 你点了同意，旧任务接着做 |
| 15:58:48 | 你问“有什么新邮件吗？” |
| 16:02:31 | 旧任务又停下等你同意，邮件这句才开始 |
| 16:02:39 | 邮件答完 |

邮件这句干等了 3 分 43 秒，真正回答只用了 8 秒。等的时候屏幕写“在准备”。旧任务的两行挂在它下面，走着的 1:36:38 是从 14:22 算起的，其中约 1 小时 26 分在等你点同意，手上那一步当时只跑了约 1 分半。

开发者页的“这一轮”把同一段等待写成了“准备 3.7 分钟”。是同一轮：页面写找记忆 683 毫秒、拼上下文 23 毫秒，生产记录里这两步合起来正好 706 毫秒，开始于收到后 222.8 秒；第一次发给模型 74,665 token，页面写 7.5 万。所以真正的准备不到 1 秒，其余都是在等旧任务。

<a id="root-cause"></a>

## 根因：为什么修过几次还会再出现

四条规则从一开始就错了：

1. **位置看“做没做完”。** App 把没做完的轮一律接到聊天最底下，不看它属于哪句话。
2. **时间看“整轮从什么时候开始”。** 等你的时间、已经做完的步骤都算进去。
3. **一次只放一轮。** 旧的停下等你时会让开，你一点同意又变回“正在做”，后面的新问题重新被挡住。到点的提醒更糟：旧任务在做、在等你同意，都进不来，要等它整件结束才说出口。
4. **没人记“真正开始”的时间。** 服务器只记了几点收到，页面就把从收到到第一次问模型全算成“准备”。聊天里写“在准备”、开发者页写“准备 3.7 分钟”，都是这样来的。

以前每次只补了其中一种情况：

| 日期 | 你看到的 | 当时怎么修 | 留下了什么 |
| --- | --- | --- | --- |
| 11-26（提交 `7d0ffcd52`） | 上一轮的字出现在新问题下面 | 换轮时清掉旧字 | 正在写的字仍按“一个对话一份”存 |
| 11-28（提交 `5fff6314c`） | 没做成的一轮挂在底下 | 没做成、停了的改挂到自己那句话 | 还在做的、等你的仍在最底下 |
| 11-30（I-261130-nmu3） | 后台那轮的想法钉在最底下 | 后台那轮的字不发给 App | “没做完就放最底下”没动 |
| 12-09（PR 1119） | 等你同意时整个对话卡住 | 等同意的不再挡路 | 一恢复又挡 |
| 12-23（PR 1648） | 后台命令没跑完时新问题在等 | 只剩后台命令的不再挡路 | 又多一种例外 |

<a id="premises"></a>

## 前提

以下按 main 的 `b7dffbeef` 核对。

| 编号 | 前提 | 来源和原话 |
| --- | --- | --- |
| 1 | 没做完的轮一律接到最底下 | `clients/apple/Sources/HimawariCore/Execution.swift` 第 443 行：`for run in runs where !shown.contains(run.runId) && !ProcessLine.terminalRunStatuses.contains(run.status)` |
| 2 | 时间从整轮最早的记录算 | 同一文件第 255 行 `startedAt`：`records.map(\.occurredAt).min()`；`clients/apple/Sources/HimawariChat/ChatRows.swift` 第 249 行用它 |
| 3 | 等同意的让路，恢复后又挡 | `packages/persistence-sqlite/src/sqlite-run-dispatch-operations.ts` 第 301 行，挡路的状态是 `'accepted', 'building_context', 'running', 'reconciling_external_result'`，没有等同意 |
| 4 | 中间隔着一句已经答完的，新话插不进旧的一轮，只能另开一轮去排队 | `packages/persistence-sqlite/src/sqlite-thread-operations.ts` 第 1629 行：`.some(({ runId: middle }) => !joined.has(middle))` |
| 5 | 两轮同时做，不会写乱同一段历史 | `packages/persistence-sqlite/src/sqlite-run-payload-artifact-operations.ts` 第 399 行：`Conversation segment belongs to another Run`，写别的轮那一段会被拒绝。12-23 14:24 那轮就是在旧任务等你时另开的，正常答完 |
| 6 | 旧任务晚做完时，它的结果可能不进后面的对话 | `packages/application/src/services/context-projection-service.ts` 第 378 行：`if (message.runId && coveredRunIds.includes(message.runId)) continue;`。会丢的顺序：旧的在做，新的一轮开始，旧的答完，新的才答完，再下一轮就看不到旧的结果。这个顺序 12-23 已复现（方案 ADR 0369 的线程写的测试，本线程也跑过） |
| 7 | 两件事能同时用电脑，不用等对方：每一轮有自己的一份草稿和一台草稿电脑，每次命令跑完再存进真文件 | `apps/agent-service/src/production-computer-tools.ts` 的 `execute`：`draft: input.runId`；[ADR 0298](0298-where-tools-run.md)：“每一轮在自己的草稿层上跑”。机器内存不够时才排队，最多等 2 分钟（`scripts/operations/computers/settings.json` 的 `"waitMs": 120000`） |
| 8 | 同时最多 3 轮，而且没有给你的新问题留位子：三件旧的都在做，第四句就开不了 | `apps/agent-service/src/production-run-dispatcher.ts` 第 536 行 `const freeSlots = limit - this.#executing.size;`。配置里的 `"foregroundReserved": 1` 只管定时任务那张表（`packages/persistence-sqlite/src/sqlite-durable-operations.ts` 第 4535 行），上一版写成“留 1 个给你的新问题”，是错的 |
| 9 | 没做成的只有最新一句能再试 | `clients/apple/Sources/HimawariCore/Execution.swift` 第 451 行：`guard let question = messages.last(where: { $0.role == .owner }), question.runId == runId` |
| 10 | 头像下的“后台在办”和它点开的一页已经有了，只列子任务 | [`BackgroundWorkView.swift` 的 `BackgroundWorkCapsule`](https://github.com/sixianli/himawari-agent/blob/ddc916721bbfe3fea1fe4f21e07cb1c8f7c75f3d/clients/apple/Sources/HimawariChat/BackgroundWorkView.swift) |
| 11 | 你同意过的规矩：进度只占一行，在原处换，不往下堆 | [界面设计规范](../ui-ux-design-guide.md)第 57 条：“换了一件事就在原地换，不往下堆” |
| 12 | 首字目标：一半 5 秒内，九成 8 秒内 | ADR 0390（[PR 1585](https://github.com/sixianli/himawari-agent/pull/1585)）：“一半的回答在 5 秒内、九成在 8 秒内见到第一个字” |
| 13 | 两件先后改同一个文件，后一件不会盖掉前一件；但之后它再改这个文件，会悄悄不存 | `packages/runtime-sandbox/src/user-computer/drafts.ts` 的 `syncFile`：先记 `held[relative] = true`，以后每次都 `if (held[relative]) return;`，不再报出来。2026-12-23 用真的草稿层跑过，见[下面那张表](#side-by-side) |
| 14 | 同一个对话里的两件事共用一个网页 | 云端：`apps/agent-service/src/production-browser-tools.ts` 第 499 行 `publicSession(invocation.context?.threadId ?? …)`，按对话分。Mac：`clients/chrome-extension/worker.js` 只有一个 `session`，新的一打开网页就 `release(session.run, false)`，而点击、输入不核对是哪一轮。读代码得出，没有跑过 |
| 15 | 开发者页的“准备”从收到算到第一次问模型，排队也在里面 | `apps/agent-service/src/developer-screens/run-spans.ts`：`start: created,` 和 `prepEnd = firstCall ? at(firstCall.startedAt, end) : end`；[PR 1606](https://github.com/sixianli/himawari-agent/pull/1606) 里还是这样 |
| 16 | 真正开始的时间现在存不住 | `run_execution_leases` 有 `claimed_at`，但一轮只有一行；等过同意再接着做时，`packages/persistence-sqlite/src/sqlite-run-dispatch-operations.ts` 第 514 行 `claimed_at=excluded.claimed_at` 会改成后来的时间。在等哪一件，没有地方记 |
| 17 | 到点的提醒、邮件、回顾、后台的结果，只要主对话有一轮没结束就进不来 | `apps/agent-service/src/production-inbox-delivery.ts` 第 267 行：`if (busy.some((run) => !TERMINAL.has(run.status))) return { status: "yield" };`。12-23 复现：旧任务在做、在等同意时，提醒各试 20 次都被退回，它结束后才说出来。这违反 [ADR 0285](0285-one-main-thread-subthreads-and-one-inbox.md) 决定 6：“提醒到点一定在主对话留一条消息” |
| 18 | 下一轮接着谁的历史写，看谁的消息最新 | `packages/persistence-sqlite/src/sqlite-thread-operations.ts` 的 `readNewestHead`：`ORDER BY MAX(sequence) DESC`。12-23 复现：旧任务最后答完时，下一句会接到旧任务那条线上，它做的全部过程进了主对话，中间几轮只剩问答的字 |
| 19 | 判断“你有没有亲口说过”只认你在这一轮里的原话 | `apps/agent-service/src/production-owner-intent.ts` 的 `collectOwnerWords`：只读这一轮的那句和插进这一轮的话。转述的不认，会多问你一次 |

<a id="decision"></a>

## 决定

1. **每件事认一句话，由服务器说。** 每一轮、它分出的子任务、它后来交回的结果，服务器都写明是为你哪句话做的；几句话合成一轮时，认最后一句。App 不自己猜。不是你说的话引起的活（邮件、到点的提醒）没有这句话，就不在聊天里画进度，只在它真开口时出那条消息。
2. **一句话下面只有一行，只有六种样子。** 在排队、在做、在等你同意（下面带同意卡）、没做成（写明原因）、停了、做完了。App 里不再有“最底下的进度”这种东西：进度是那句话的一部分，没有那句话就画不出来。六种由服务器算好，手机和 Mac 照画。
3. **只有“在做”有时间，算的是手上这一步。** 满 10 秒才出现，换一步从头算。另外五种的数据里没有开始时间，所以走不了秒。同一步失败后再来，在同一行写“再试一次”，前几次点进去看。
4. **有别的事等着进来，旧的就让路。** 你说新话时，旧的一轮停下等过你，或者手上这一步 3 秒内做不完，当场让；到点的提醒 3 秒内轮不到，也让；邮件、回顾、后台的结果等满 1 分钟才让，免得你的一句短问题被一封信挤开。让路就是转到后台，自己接着做完，从此不挡任何事，也不再变回来，也不占名额。子任务、提醒、邮件再多，也永远给你最新那句留一个位子，所以它随到随开；机器忙不过来时，排队的是后台那几件。3 秒和 1 分钟读配置。手上这一步很快做完，或者它正在写回答，照旧把你的话接进同一轮。
5. **旧的和新的互相知道。** 新的一轮看得到旧那件做到哪、是不是在等你，并且写明“还在做，别重做”。你说的是在改旧那件（例如“改成下周”），它把你的原话带过去，不转述；先存下来再送，服务重启也不丢。
6. **两件同时做，谁也不弄坏谁。** 两件能同时用电脑，不用等对方。改同一个文件时，后存的那件不盖掉先存的：它先换成最新那份，在上面重新改；最后仍没改成，就在回答里明说。上网时，旧的没做完，新的就另开一个标签页，登录共用。
7. **旧任务的结果带着你当时那句话回来。** 作为新消息出现在最下面，上面引用原话，点它跳回去；原处写“做完了 · 看结果”。后面每一轮都看得到这个结果。让路以后，主对话只接着最新那句往下写：旧任务之后的过程不进主对话，做完只把结果加在最后，写好的历史不改。
8. **等你点头的不会被埋住。** 头像下面写“1 件等你同意”，点开“后台在办”，每件用你的原话作标题，当场能同意、不用、停掉，点标题跳回原处。和现在的“后台在办”是同一页，子任务归到它那句话名下。输入框上的停止按钮只停最新那句。
9. **没做成的随时能在原处再试。** 不用你重打，也不多发一条一样的话。
10. **等了多久、在等哪一件，当场记下。** 每一轮几点收到、几点真正开始、中间在等哪一件，服务器当场记，不事后推算。聊天里的“在排队”和开发者页都读这一份；开发者页把“排队”和“准备”分成两行，“准备”只算真正开始以后。因为别的活多等了 8 秒以上（读配置），自动记成事故，不等你来发现。

<a id="implementation"></a>

## 实现对照

决定 8 里头像下的小条和“后台在办”这一页由 [ADR 0434](0434-tasks-page-by-what-happens.md) 取代：件数写在输入框左边的“任务”按钮上，点开是任务页，同意、不用、停掉都还在那里。

决定 7 里“作为新消息出现在最下面”和“做完了 · 看结果”由 [ADR 0430](0430-answers-stay-with-the-question-they-answer.md) 取代：答案接在自己的问题下面，后面的问题已经先答了才放到最下面。

十条决定都做完并上线了。[验收表](#delivery-order)第一行里的“8 秒内开始回答”没过，超出的时间不在等旧任务，改由 [ADR 0426](0426-answer-in-time-when-thinking-runs-long.md) 决定 5 读回，2027-01-05 前。

2026-12-25 从生产读回两次“旧任务在做时又问一句”（运维工具 run-timeline 的 GitHub 运行 51715094783、51781959195）：

| 看什么 | 11:28 JST | 17:00 JST |
| --- | --- | --- |
| 新问题等旧任务 | 3.1 秒 | 3.1 秒 |
| 收到到第一次问模型 | 5.0 秒 | 4.6 秒 |
| 收到到第一个字 | 10.6 秒 | 10.5 秒 |
| 旧任务 | 没被打断，后来因为 [I-261225-xsod](../incidents/I-261225-xsod.md) 失败 | 自己做完，结果回到对话里 |

从 11:28 到 17:18 JST，其余各轮等别的活都不到 0.4 秒。

2026-12-29 又读了 12-22 到 12-29 00:46 JST 的逐轮记录（运行 52329461162、52329539361、52330064674、52330263983），只算“旧任务在做时又问一句”：

| 时期 | 次数 | 等旧任务 | 收到到第一个字 |
| --- | --- | --- | --- |
| 上线前，12-23 15:58 JST | 1 | 222.8 秒 | 230.9 秒 |
| 上线后，12-25 到 12-27 | 5 | 四次 3.1 秒以内，一次 8.3 秒 | 10.5 到 18.9 秒 |
| [ADR 0418](0418-your-words-reach-the-job-at-once.md) 上线后，12-29 00:23 JST | 1 | 0.5 秒 | 9.5 秒 |

8.3 秒那次，旧任务正在写字，照决定 4 等它写完；ADR 0418 上线后，判断模型认定是另一件事就不再等，拿不准时仍照决定 4 等。

2026-12-30 最后读了一次（运行 52620993284，到 12-29 23:43 JST ADR 0426 上线为止），ADR 0418 上线以来共 18 次，其中 17 次是语音通话里连着说的：

- 等旧任务：中位 1.5 秒，最长 3.1 秒，没有一次超过 8 秒的报警线。
- 第一个字：11 次有单独回答，5.8 到 23.2 秒，只有 1 次在 8 秒内；另外 7 次没有单独回答，没有第一个字可算。
- 没有旧任务的普通轮：46 轮，中位 5.8 秒，36 轮在 8 秒内；ADR 0418 上线前是 79 轮，中位 7.6 秒，42 轮在 8 秒内。

第一个字超出 8 秒的时间不在等旧任务。12-29 凌晨查到两处：

- 挑旧对话那一步（PR 1874）在 12-28 21:02 到 12-29 00:41 JST 的 10 轮里每次都等满 1 秒上限，同一时刻的判断请求全部返回 502。由做它的线程修。
- 模型自己开口慢。旧对话长短有没有影响还没定论：12-28 晚上同为低档思考，二十多万 token 时约 5.2 秒，六到八万时约 2 秒；但把 12-24 17:20 JST 以后开口前没用工具的 104 轮分组，从发出请求到第一个字，15 万以上中位 6.2 到 6.4 秒，以下 5.1 到 5.7 秒，只差约 1 秒。怎么更早开口由 [ADR 0410](0410-say-first-and-never-stop-to-compact.md) 做。

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/integration/round-progress.test.ts`「[I-261223-ow8q] in the real order of 2026-12-23 keeps the old job's step off the new question and starts each clock at the round's own start」；`test/integration/subthreads.test.ts`「[ADR-0395] ties every subthread, and the round that reports back, to the message that asked for it」；`clients/apple/Tests/HimawariCoreTests/TranscriptLayoutTests.swift`「theOldJobsStepStaysUnderItsOwnWordsWhenANewQuestionIsAsked」 | |
| 2 | 已做 | `packages/gateway-contracts/test/thread-contracts-v3.contract.test.ts`「[ADR-0395] knows six kinds of round lines, and only a working one carries a clock」；`clients/apple/Tests/HimawariCoreTests/ProcessLineTests.swift`「theServersSixLinesReadBackAndOnlyWorkingCarriesAStartTime」；`clients/apple/Tests/HimawariCoreTests/TranscriptLayoutTests.swift`「[I-261223-ow8q] in any order, an answer is under its own question or below everything with that question quoted」 | 2026-12-30 起，同意卡在的时候不再另写“在等你同意”那一行，由卡自己说（`ChatRowsTests`「aWaitingRunKeepsItsCardInOneRowOfItsOwnAndTheCardAloneSaysItWaits」） |
| 3 | 已做 | `test/integration/round-progress.test.ts`「does not count the wait for a yes as time spent on the step」；`test/integration/round-progress.test.ts`「says it is doing a failed step again, and REVERSE: not when the next step is a different one」；`clients/apple/Tests/HimawariChatTests/ChatRowsTests.swift`「onlyARoundThatJustGotDoneCountsAsFinishedWithTheWholeTimeTheOwnerWaited」 | |
| 4 | 已做 | `test/integration/owner-messages-inbox.test.ts`「[I-261223-ow8q] in the real order of 2026-12-23, starts the next question at once after the old job got its yes」；`test/integration/owner-messages-inbox.test.ts`「joins the same round when the step ends within 3 seconds」；`test/integration/owner-messages-inbox.test.ts`「goes ahead on its own after 3 seconds, and the old job never sees it」；`test/integration/owner-messages-inbox.test.ts`「waits past 3 seconds while the old round writes its answer, then joins it」；`test/integration/inbox-main-thread.test.ts`「says a due reminder within 3 seconds while the job is %s, and leaves the job alone」；`test/integration/inbox-main-thread.test.ts`「holds a mail back for a whole minute before it goes ahead of the job」；`test/integration/inbox-main-thread.test.ts`「[I-261225-aehm] moves an outside event's run to the background when the owner speaks, and it goes on from where it was」；`test/integration/side-by-side-rounds.test.ts`「in random orders, only ever adds to the end of the conversation, tells every result once and never leaves the newest question waiting (group %i)」；`apps/agent-service/test/production-run-dispatcher-concurrency.unit.test.ts`「[ADR-0395] starts the owner's question at once while other work fills every slot」 | |
| 5 | 已做 | `test/integration/subthreads.test.ts`「[ADR-0395] lists the rounds of the main conversation that went to the background, and only while they are still open」；`test/integration/subthreads.test.ts`「[ADR-0395] passes the owner's own words to the job in the background, now and again after a restart, once each」；`test/integration/subthreads.test.ts`「REVERSE: [ADR-0395] passes nothing on to a job that ended, that never moved to the background, that does not exist, or from a round the owner said nothing in」；`test/integration/answered-call.test.ts`「[ADR-0428-D12] [ADR-0395-D5] a step still going is never shown as failed, and what it found comes back for the next question」 | |
| 6 | 已做 | 改同一个文件不互相盖掉（`packages/runtime-sandbox/test/user-computer-drafts.unit.test.ts`「[I-261223-xkg9] 两轮同时改同一个文件，没存上就绝不当成存上了」、`test/integration/file-change-note.test.ts`「[I-261223-xkg9] 轮结束时最后的改动没存上：补一条系统消息写明哪些文件；反向：都存上了、或只是工作目录外的，就不补」）；登录共用一个浏览器，各开各的标签页（`test/integration/browser-two-jobs.test.ts`「gives the later job its own tab, so the earlier one still clicks its own page」） | |
| 7 | 已做 | `test/integration/side-by-side-rounds.test.ts`「in random orders, only ever adds to the end of the conversation, tells every result once and never leaves the newest question waiting (group %i)」；`clients/apple/Tests/HimawariChatTests/ChatRowsTests.swift`「anAnswerStandsUnderItsQuestionUnlessALaterOneWasAnsweredFirstAndThenItQuotesTheOldOne」；`clients/apple/Tests/HimawariCoreTests/TranscriptLayoutTests.swift`「aResultThatComesBackLateQuotesTheOldQuestionAndTheOldPlacePointsToIt」 | |
| 8 | 已做 | `clients/apple/Tests/HimawariCoreTests/OngoingWorkTests.swift`「anOlderJobStillGoingShowsHowManyAreBehindTheNewQuestion」；`clients/apple/Tests/HimawariCoreTests/OngoingWorkTests.swift`「onlyTheQuestionBeingAnsweredShowsNoStrip」；`clients/apple/App/UITests/JobsUnderTheirQuestionTests.swift`「testTheTasksPageShowsEveryJobAndStoppingOneLeavesTheOthersGoing」 | |
| 9 | 已做 | `test/integration/round-progress.test.ts`「[ADR-0395] tries a failed round again under the same words, adds no message, and puts one round in its place」；`clients/apple/Tests/HimawariChatTests/ChatRowsTests.swift`「tryingAgainShowsAtOnceInTheSamePlaceEvenWithLaterQuestionsAndComesBackIfItCouldNotStart」 | |
| 10 | 已做 | `test/integration/round-progress.test.ts`「writes down which round a queued one waits for, only while it has not started」；`apps/agent-service/test/developer-run-screens.unit.test.ts`「[ADR-0395] shows the wait for an earlier job on its own line, names that job, and counts only what follows as preparing」；`test/tooling/prep-time-gate.test.mjs`「[I-261223-ow8q] 12-23 那样因为旧任务等了 222.8 秒的一轮，一轮就红，说清哪一轮、在等谁、等了多久」 | |

<a id="side-by-side"></a>

## 两件同时动手，会不会互相弄坏

决定 6 的依据和做法。文件那几行是 2026-12-23 用 main 的草稿代码和真的 Linux 草稿层（overlayfs）跑出来的，脚本在项目文件 `round-progress/draft-conflict/`；网页那两行是读代码得出的。生产的电脑外面还有一层隔离（gVisor）。2026-12-23 在生产用的那一版（runsc 20261123.1）里实测：重新挂载草稿，读过的文件仍是旧内容；只有普通容器（runc）会刷新。所以下表第三行不靠重新挂载。

| 两件事 | 现在 | 改成 |
| --- | --- | --- |
| 改不同的文件 | 互不影响 | 不动 |
| 先后改同一个文件 | 后一件不会盖掉前一件，工具也告诉它“没收进”。但它再读，读到的还是自己那份旧的；再改，悄悄不存，工具却说成功 | 没收进时，把草稿里这个文件换成最新那份，它刚才那份另放一边给它参照；它重新改，照常存 |
| 一件读过的文件，另一件改了 | 再读还是旧内容，删掉的文件也还看得见 | 每次命令前，把别的任务存过的文件写进这一轮的草稿。它自己还没存的改动都在 |
| 几乎同一瞬间存同一个文件 | 相差 0 和 1 毫秒时 40 次全都悄悄盖掉，2 毫秒时 20 次里 13 次，5 毫秒以上 60 次里 0 次 | 同一个人的文件排着队存，存一次几毫秒 |
| 轮流改同一个超过 32 MB 的文件 | 悄悄盖掉：这么大的不比内容 | 改成比大小和修改时间 |
| 在云端浏览器上网 | 共用一个页面，新的打开别的网址，旧的那页就没了 | 旧的没做完时，新的另开标签页；旧的做完了，新的接着用它那页 |
| 在你 Mac 的 Chrome 上网 | 新的一打开网页，旧的那页被放掉，旧的下一次点击会落在新的页面上 | 每件一个标签页；点击、输入前核对这一页是不是自己的，不是就不动 |

这些现在就会碰到：旧任务停下等你同意时，新的一轮已经能同时跑。登记为事故 [I-261223-xkg9](../incidents/I-261223-xkg9.md)。

<a id="removed"></a>

## 会删掉的旧代码

| 在哪 | 删什么 | 换成 |
| --- | --- | --- |
| `Execution.swift` 的 `TranscriptLayout.entries` | 把没做完的轮接到最底下的循环，没做成、停了的单独分支 | 进度跟着那句话一起画 |
| `Execution.swift` 的 `ProcessLine` | `startedAt`，从步骤记录推状态的那段，上一步没成时多出来的那一行 | 服务器给的一种样子 |
| `ChatStore.swift` | 正在写的字“一个对话一份”，取最后一轮的 [`latestProcessLine`](https://github.com/sixianli/himawari-agent/blob/b7dffbeefac7eef8dad1bf19f7e62009c82077e6/clients/apple/Sources/HimawariChat/ChatStore.swift) | 每一轮各存各的 |
| [`ChatRows.swift` 的 `approvalSpots`](https://github.com/sixianli/himawari-agent/blob/b7dffbeefac7eef8dad1bf19f7e62009c82077e6/clients/apple/Sources/HimawariChat/ChatRows.swift) | 找不到位置就放最底下 | 跟着那句话 |
| 开发者页 `run-spans.ts` 的“准备” | 从收到算到第一次问模型 | 从真正开始算；前面单独一行“排队” |
| `sqlite-run-dispatch-operations.ts` 两处、`sqlite-thread-operations.ts` 的 `foldOwnerRuns` | 等同意、只剩后台命令、中间隔着一轮，三处各写一遍的例外 | 一个“已让到后台”的标记 |
| `production-inbox-delivery.ts` 第 267 行和 `#ownerWaiting` | 有一轮没结束就退回去等 | 不算“已让到后台”的那轮 |
| `sqlite-thread-operations.ts` 的 `readNewestHead` | 按谁的消息最新选历史 | 只跟着主对话那条线；歇下来时的整理（`production-run-composition.ts` 的 `readLatestRuntimeHistory`）也跟着它 |

<a id="other-threads"></a>

## 和别的线程怎么分工

- **长活转后台（[ADR 0369](0369-long-jobs-move-to-one-background-layer-with-the-whole-conversation.md)）。** 它的决定 4 第 3 点原定“你又说了话，程序转”，用分身（带着整段聊天、另开一个在后台做的 sub agent）接着做；改成原来那一轮自己接着做，不断、不多花钱，由本方案做。第 2 点（满约 2 分钟程序转）换成本方案决定 4：有别的事等着进来才让。它当初放弃“让主对话同时跑两轮”有两条理由：“两轮会往同一段历史里写”，前提 5 说明现在不会；“先后顺序乱，缓存也保不住”，由决定 7 的“主对话只接着最新那句往下写”解决。它的两条线程 2026-12-23 都核对过并赞成；它跟着改的那一版写在同一个 PR 里，用同一张卡同意。分身当天又比过，没过线，不做了（它的决定 10，[PR 1659](https://github.com/sixianli/himawari-agent/pull/1659)，另一张卡同意）；长活都由主对话自己做，所以插话能不能马上得到回答，全靠本方案的让路。让路上线后，它拿三件长活各量一次。后台能同时做几件，照它的决定 6 按当时的机器和额度算。
- **共用的浏览器（ADR 0392）。** 那一行的文字和右边那段说明由它改；Mac 的 Chrome 打开网页没有时限也归它。本方案接在它合入之后。它定的“各对话各用各的标签页”，本方案细到“同一对话里没做完的每件各用各的”，两边先说好函数名再写。
- **开发者页（ADR 0386，[PR 1606](https://github.com/sixianli/himawari-agent/pull/1606)）。** 它决定 15 里“超过它配置的时间却没转后台”换成本方案决定 10 的 8 秒，新版本也在同一个 PR 里。“排队”和“准备”分开由本方案做，跟第 2 步同一个 PR，等 1606 合入后再改：数据是这一步才有的，页面由服务器给内容，App 不用重新出包。
- **Mac App 重做（ADR 0394）。** Mac 和 iPhone 共用同一份聊天（[PR 1647](https://github.com/sixianli/himawari-agent/pull/1647)），改一次两边都有。

<a id="delivery-order"></a>

## 上线顺序和验收

四步都属于这次，连着做完，每步一个 PR：

1. **新问题不再被挡，两件同时做也不互相弄坏。** 决定 4、6，和决定 7 的“主对话只接着最新那句往下写”。让路和防弄坏同一个 PR 上线，不先放开再补。其中改文件那几条是线上现在就有的毛病，由改文件先进草稿的线程按 I-261223-xkg9 先修，这一步直接用修好的。
2. **服务器写明每件事是为哪句话、是六种里的哪一种、几点真正开始、在等哪一件。** 决定 1，和决定 10 的记录、开发者页。
3. **iPhone 和 Mac 换成新画法，删掉旧代码。** 决定 2、3、7、8。
4. **话能带给旧任务，原处再试，自动记事故。** 决定 5、9，和决定 10 的事故。

自动检查：把 12-23 那一串真实顺序（等同意、中间答完一句、点同意、又问一句）照样放一遍，旧代码上必须失败；再用随机排出来的几百种顺序检查，进度行永远紧跟自己那句话，主对话的历史只在最后加、前面一个字不改。两件同时改文件也这样检查：随机排几百种先后，最后要么两件的改动都在，要么没改成的那件明说了，有一次悄悄不存就算失败。三个子任务把位子占满时，你说的话照样马上开始。

在你 iPhone 上验收：

| | 试什么 | 过的标准 |
| --- | --- | --- |
| 该成 | 让它办一件要几分钟的事，中途问邮件 | 邮件 8 秒内开始回答，旧任务留在原处接着走 |
| 该成 | 旧任务等你同意时问别的，再从头像下点同意 | 做完后结果带着原话回来 |
| 该成 | 旧任务做到一半说“改成下周” | 旧那件照改，不重做 |
| 该成 | 让它写一份要几分钟的报告，中途另说一句“在报告最后加一行今天的日期” | 报告写完，那一行在，正文也完整 |
| 该成 | 旧任务在做、在等你同意时，各设一个 2 分钟后的提醒 | 两个提醒都准时出来 |
| 该成 | 旧任务在做时问一句邮件，再到开发者页点开这一句 | “排队”和“准备”各一行，排队写明在等哪一件、不超过约 3 秒，两段加起来等于收到到第一次问模型 |
| 不该动 | 只问一句天气 | 头像下没有小条，没有引用，和现在一样；开发者页没有“排队”这一行 |
| 不该动 | 停在等你同意，放着不管 | 不走秒，不写“在做” |

<a id="cost"></a>

## 费用

开发期用真模型验决定 5，估计 1 美元以内，用已定的评测密钥。平时你在旧任务做到一半时插一句话，会多一次模型调用，按 ADR 0369 的估算约 1 到 3 美分；主模型走套餐时不另付钱。

<a id="options"></a>

## 放弃的做法

- **只改 App，把那一行挪到旧问题下面。** 看着对了，邮件还是要干等 3 分 43 秒。
- **恢复后仍排队，只把“在准备”改成“在排队”。** 说了实话，但没解决。
- **让新话一律插进旧的一轮。** 要等手上这一步做完才看得到，这一步最长 5 分钟。
- **每次让路都开一个分身。** 要停下手上的活、重新带一遍上下文，而原来那一轮本来就能接着做。
- **两件排队用电脑，或者锁住整个文件夹。** 不会互相改到，但一条命令最长能跑 30 分钟，新问题又得干等。
- **程序自动把两份改动拼在一起。** 同一段改得不一样时，程序判断不了谁对；让它自己看着最新那份重新改。
- **把等你同意的卡搬到聊天最底下。** 又回到“旧的挤在新问题下面”；从头像下点开就能同意，不用往回翻。

<a id="consequences"></a>

## 后果

- 两件事可能同时答，最下面会先后出现两条回答；晚到的那条带引用，看得出在答哪句。
- 两轮同时做时，新的一轮只看得到旧那件让路之前的过程和之后的结果，看不到中间每一步；要细节时用现有的查看工具取。
- [ADR 0285 的规格](https://github.com/sixianli/himawari-agent/blob/b6fa2255f19243ffdc9ba2c762a9131756a57654/docs/execution/specs/2026-11-24-main-thread-subthreads-inbox-design.md#steps)里你的话怎么进正在答的那一轮，编码时一起改。

[↑ 回到阅读导航](#contents)
