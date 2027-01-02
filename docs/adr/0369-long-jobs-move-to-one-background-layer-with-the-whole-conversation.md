---
status: active
document_type: adr
decision_status: accepted
approved_version: "47fe537dc39a"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrYAcfyDKiunQxzs3wnYiQqx"
approved_at: "2026-12-23T09:05:32Z"
approved_choice: "不做分身"
supersedes: ""
superseded_by: ""
amends: "docs/adr/0285-one-main-thread-subthreads-and-one-inbox.md, docs/adr/0320-subthreads-form-a-task-tree-that-stops-together.md"
date: "2026-12-22"
covers: "apps/agent-service/src/production-subthreads.ts, apps/agent-service/src/production-inbox-delivery.ts, packages/prompt-catalog/src/subthreads.ts, packages/application/src/services/run-coordinator.ts, packages/application/src/services/run-execution-input-service.ts, packages/runtime-pi/src/pi-runtime-adapter.ts, apps/agent-service/src/production-background-room.ts"
verified_at: "f84bec09d539f99169fd4319a51e42651a2c751e"
---

# ADR 0369：长活由主对话自己做，有别的事进来就让到后台接着做，到点不掐断

<a id="contents"></a>

## 阅读导航

- [一句话](#ask)
- [两个问题的回答](#answers)
- [前提](#premises)
- [根因](#root-cause)
- [决定](#decision)
- [实现对照](#implementation-map)
- [对比结果](#comparison)
- [花多少钱](#cost)
- [上线顺序](#delivery-order)
- [实现说明](#implementation-notes)
- [放弃的做法](#options)
- [后果](#consequences)

本文的“长活”指要做很多步、或者要等很久的事。“一轮”指 Himawari 从收到消息到说完话的一次运行。“让路”指正在做的那一轮转到后台自己接着做完，不再挡后面的事。另开一个 AI 去做（英文叫 sub agent）有两种，差别在它开始时知道多少：“从空白开始的”看不到主对话，只拿到一段任务说明，也就是现在的子线程，照样留着；“分身”带着主对话到这一刻的全部内容，Claude Code 里叫 fork，比过以后决定不做。

<a id="ask"></a>

## 一句话

**长活由主对话自己做；有别的事要进来，原来那一轮让到后台，自己接着做完，主对话当场空出来。语音、浏览器、写代码、技能四件事都用这一层，不各建一套。** 这一版改两处：原来打算一看是长活就另开一个“分身”去做，12-23 比过，没过事先定的线，不做了（[对比结果](#comparison)）；要不要拆给子线程，看活的大小。到点不掐断已经上线；让路随 [ADR 0395](0395-each-job-stays-under-the-message-that-asked-for-it.md) 做。

```mermaid
flowchart LR
  A["你说一件事"] --> B["主对话自己做"]
  B -->|"没有别的事在等"| C["做完，直接回答你"]
  B -->|"做到一半，你又说了话，<br/>或提醒、邮件在等着进来"| H["让到后台：原来那一轮<br/>自己接着做完"]
  H -.->|"主对话当场空出来"| E["马上接下一件"]
  B -->|"几件互不相干、<br/>每件都要做很久"| D["每件开一个，<br/>同时做"]
  H --> F["需要时另一个从头验收"]
  D --> F
  F --> G["结果回到聊天"]
```

整体评估和图在[定位和架构评估](https://claude.ai/artifact/BKXFzHgBcGW1xfcdtWyhhn)。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做，用户看到什么。**

- Claude Code：活做到一半，你可以按一个键让新话马上送到，手上那件“that work moves to the background and keeps running, and Claude reads your messages in the same turn”（<https://code.claude.com/docs/en/interactive-mode>）。它也会自己开分身，“Claude can start a fork on its own while fork mode is on, as it is by default”，并且说分身比从空白开始的省：“a fork costs less than a fresh subagent for tasks that need the same context”。同一页也列了什么时候该由主对话自己做，里面有“Multiple phases share significant context”和“Latency matters”（<https://code.claude.com/docs/en/sub-agents>）。我们量出来，分身确实比从空白开始的省，但比主对话自己做慢、贵，所以只学它“自己做，有新话就转后台”这一半。跑得久的命令到时限不停掉，“was moved to the background”（<https://code.claude.com/docs/en/tools-reference>）。
- ChatGPT 的实时语音：“Live speech and delegated work continue independently”；打断说话时“leaves backend work running”（<https://developers.openai.com/api/docs/guides/live-delegation>）。
- Muse：一个长的主对话，“Muse can manage multiple tasks and do it in the background while the app is closed”（<https://muse.ai/blog/how-we-designed-muse>）。

**根因还是表面。** 根因。长活和随时能说话原来只能二选一，是因为做长活的那一轮占着主对话不放。让它能放手，就不用再造一个带全部上下文的分身。提示词改过几轮，让模型更愿意开子线程，效果不稳（前提 3、4），而且把活拆出去只会更慢、更贵（前提 11、12）；再改提示词让它多开，是表面修补。

<a id="premises"></a>

## 前提

第 1、2 条按 2026-12-22 的 main（`f84bec09d`）核对，这两处 12-23 已经照决定第 5 条改掉；其余按 `776cecbc7` 核对。

| 编号 | 前提 | 来源和原话 |
| --- | --- | --- |
| 1 | 主对话自己做的一轮，到 5 分钟直接记成失败，不接着做 | [scripts/delivery-mode/packet-template/maintenance/production-shape-config-template.json](https://github.com/sixianli/himawari-agent/blob/df23db950a/scripts/delivery-mode/packet-template/maintenance/production-shape-config-template.json) 第 129 行 `"runMs": 300000`；`packages/application/src/services/run-coordinator.ts` 第 473 行 `RUN_EXECUTION_DEADLINE_EXCEEDED`；`apps/agent-service/src/developer-screens/failed.ts` 第 35 行“跑太久，超过时限”。生产当前值没有直接读回（未核实） |
| 2 | 只有子线程被掐断后会接着做 | `apps/agent-service/src/production-inbox-delivery.ts` 第 345 到 347 行，`cutOff` 只在交给子线程的那条路里判断 |
| 3 | 生产上几乎不开子线程 | 一共 11 个，全在第 1 层，12-08 以后没再开；其中 4 个是定时任务自带的，4 个是你明说要拆，模型自己决定拆的只有 3 个（[子任务用量报告](https://claude.ai/artifact/VT94wwZ1B8vQmqiM7eLpPu)，12-22 的生产只读查询） |
| 4 | 评测里也不稳：该拆的 9 次只开了 4 次、过了 2 次；改过提示词后会开 3 到 4 个，但 4 次都没在 8 分钟内交回 | 12-06、12-09 任务树题集实跑（题集在 `scripts/evals/task-tree-live.eval.ts`），当时用的是 DeepSeek V4.1 Flash，不是现在的主模型 |
| 5 | 开子线程要先写一长串说明，因为对方看不到主对话 | `packages/prompt-catalog/src/subthreads.ts` 的 `tools.open-subthread`：“它看不到主对话的全文，只看到你写的任务说明” |
| 6 | 你在它干活时说的话，要等手上这一步做完才看到 | [Pi 二次开发规范](../pi-development-guide.md)：“`deliverAs: "steer"` 在当前这轮工具跑完、下一次请求模型之前送达” |
| 7 | 同时最多 3 轮，没有给你的话留位子 | 同前提 1 的文件第 124 行 `"totalRuns": 3`；`apps/agent-service/src/production-run-dispatcher.ts` 第 536 行 `const freeSlots = limit - this.#executing.size;`，不分是不是你说的话。第 125 行的 `"foregroundReserved": 1` 只管定时任务这类后台活（`packages/persistence-sqlite/src/sqlite-durable-operations.ts` 第 4535 行）。生产当前值未核实 |
| 8 | “做完手上这一步先停、下次接着走”已经有现成零件 | [ADR 0351](0351-deploys-hand-over-to-the-new-version-without-the-app-noticing.md) 上线交接用的 `pauseForHandover` |
| 9 | 进度、叫停、花费上限、结果交回、“后台在办”已经做好 | [ADR 0320](0320-subthreads-form-a-task-tree-that-stops-together.md)、[ADR 0337](0337-one-rounds-page-lists-everything-the-task-did.md) |
| 10 | 两轮同时做不会写乱同一段历史，但后面的话该接哪一轮要另外定 | 每一轮只写自己那段，写到别的轮会被拒：`packages/persistence-sqlite/src/sqlite-run-payload-artifact-operations.ts` 第 399 行 `Conversation segment belongs to another Run`。接哪一轮现在按谁的消息最新选：`packages/persistence-sqlite/src/sqlite-thread-operations.ts` 第 2254 行 `ORDER BY MAX(sequence) DESC`。2026-12-23 在本机照真实顺序跑过：旧任务最后答完，下一句会接到旧任务那段上，中间聊的只剩问答的字；新的一轮最后答完，旧任务的结果会丢。怎么改由 [ADR 0395](0395-each-job-stays-under-the-message-that-asked-for-it.md) 定 |
| 11 | 开子线程又贵又慢，这一点属实；但现在不开，主要是因为还没有要拆的大活 | [同一份报告](https://claude.ai/artifact/VT94wwZ1B8vQmqiM7eLpPu)：12-08 起你发的 145 条消息里，没有一条是几件互不相干的事；同一个新闻问题，自己并行查 40 秒答完，拆成 4 个用了 4 分 17 秒，内容更多，能证实的慢处有两个：第 4 个因为同时最多 3 件，干等约 1 分 40 秒；67 次工具调用里 26 次是记计划和交结果（是不是重查了主对话已经知道的东西，搜索词过了保存期，证实不了）；12-06 的评测里，拆的平均 0.072 美元，不拆的 0.0175 美元，约 4 倍，只有 9 次，当大概看。所以本方案是为写项目、长时间调研、实时语音这些大活准备的，不是为了让模型多开子线程。Sonnet 5.5 遇到真该拆的事会不会拆，没测过 |
| 12 | 分身没过事先定的线：主对话自己做一样做得成，而且更快、更省 | [对比结果](#comparison)。题和脚本在 [PR 1626](https://github.com/sixianli/himawari-agent/pull/1626)，四次运行：[小活第一遍](https://github.com/sixianli/himawari-agent/actions/runs/51234159434)、[小活第二遍](https://github.com/sixianli/himawari-agent/actions/runs/51249553776)、[长活第一次](https://github.com/sixianli/himawari-agent/actions/runs/51264324460)、[长活第二次](https://github.com/sixianli/himawari-agent/actions/runs/51276562080) |

<a id="root-cause"></a>

## 根因

你要的是两样同时成立：随时能说话，长活也做得完。原来只能二选一：

- 主对话自己做：上下文全，但做的时候占着主对话，5 分钟到点就失败。
- 开子线程：不占主对话，也能接着做，但它从空白开始。模型要先写一长串说明，对方看不到主对话里已经知道的东西，容易漏；实测也更慢、更贵，但有多少该算在从空白开始头上，证实不了（前提 11）。

缺的是第三种：不占主对话，又带着全部上下文。语音、浏览器、写代码、技能四件事都要它；没有它，四个方案会各补一套。

12-22 想的是另开一个带全部上下文的分身。12-23 量出来，主对话自己做本来就最快、最省（前提 12），它只差两样：到点别掐断，有别的事来时能让开。所以第三种不用另造，让原来那一轮自己会让路就行。

<a id="decision"></a>

## 决定

1. **后台做长活只有一层。** 语音里交代的事、浏览器办事、做项目、技能试跑、Himawari 自己到点做的事，凡是要做很久的，不管是让到后台的那一轮，还是从空白开始的子线程，都用同一套进度、叫停和花费上限，结果都回到聊天里，不另建任务系统。
2. **长活由主对话自己做，不另开分身。** 主对话本来就带着全部上下文，不用写任务说明，也不用转述结果；比过，它最快、最省，一样做得成（第 10 条）。
3. **拆不拆看活的大小，从空白开始的只留两种用途。** 几次查询能答完的，主对话自己同时查；一件活再长，只要前后相连，也自己做到底。从空白开始的只用在两处：一是验收，不能让它先入为主；二是和手上的事互不相干、又要做很久的活，这样几件能同时做，例如分头查几样资料。由模型判断，不设固定门槛。
4. **有别的事等着进来，才让到后台。** 主对话正做着，你又说了话，或者到点的提醒、邮件、后台交回的结果在等着进来，原来那一轮就让路：自己转到后台接着做完，手上那一步不断。什么时候让、让了以后怎么接话，由 [ADR 0395](0395-each-job-stays-under-the-message-that-asked-for-it.md) 定。没有别的事在等，就不转；已经开始写回答的不转。转了以后，进度留在它自己那句话下面，聊天里不另外报一句。
5. **到时限不掐断。** 主对话和后台都一样：到一轮的时限，做完手上这一步，换下一轮接着做，不再记成失败。只有四种情况会停：做完了、你叫停、花到上限、试了几种办法都没有进展。后两种要告诉你做到哪、还差什么。
6. **同时做几件按当时算。** 按机器空着的内存和模型额度现算，不写死 3 件。主对话永远留一个位子。
7. **验收只做一套。** 要验收的活由另一个从空白开始的来验：只给它“要什么、怎样算做完”和做出来的东西，不给做的过程；每一条过没过都要附证据，没有证据不算过。写代码方案（[PR 1504](https://github.com/sixianli/himawari-agent/pull/1504) 决定 5）和技能方案（[PR 1502](https://github.com/sixianli/himawari-agent/pull/1502) 决定 4）用同一套。
8. **试跑只做一套。** 试跑时，发出去、花钱、改外部账号和删外部数据一律不真做，只记下打算做什么。技能试跑和评测用同一套。
9. **权限跟着走。** 让到后台的那一轮和从空白开始的子线程，都带着原来的“读过外来内容”标记，同一套授权；要你同意的照样出卡片，写明是哪件活。子线程的层数照 [ADR 0320](0320-subthreads-form-a-task-tree-that-stops-together.md)。
10. **比过了，分身不做。** 2026-12-23 拿同一批题比了三种办法：主对话自己做、分身、从空白开始的。事先定的线是“分身的交回率更高、中位用时不更长”，两条都没过：主对话自己做 9 次全办成，分身不可能更高；三件几分钟的长活，分身每件慢 28 到 81 秒，花费是 1.4 到 2 倍。分身剩下的长处是中途插话马上有人答，这由第 4 条的让路来给。让路上线后，用同样三件长活各量一次插话；有一件 8 秒内没开始回答，就带着数据回来重新定。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | 技能试跑（[PR 1848](https://github.com/sixianli/himawari-agent/pull/1848)）和语音里交代的事（[PR 1564](https://github.com/sixianli/himawari-agent/pull/1564)）都接上了。`test/integration/skill-trials.test.ts`「自己写的技能：带着它比不带好、该读时读得到，就存下来并记进做过的事；做的人看不到检查项」；`test/integration/device-voice-call.test.ts`「[ADR-0428-D11] tells how a round ended even when the call never heard news of it」 | |
| 2 | 已做 | 分身没有进 main。`test/integration/subthreads.test.ts`「[ADR-0369] keeps one long job in the main conversation, because it now makes way when the user says something else」 | |
| 3 | 已做 | `test/integration/subthreads.test.ts`「[ADR-0369] tells the main conversation to split by how big each part is, not by how many things were asked, and never asks it for message ids it cannot see」；`test/integration/subthreads.test.ts`「[ADR-0369] keeps one long job in the main conversation, because it now makes way when the user says something else」 | |
| 4 | 已做 | `test/integration/owner-messages-inbox.test.ts`「goes ahead on its own after 3 seconds, and the old job never sees it」；`clients/apple/Tests/HimawariCoreTests/TranscriptLayoutTests.swift`「theOldJobsStepStaysUnderItsOwnWordsWhenANewQuestionIsAsked」；什么时候让见 [ADR 0395](0395-each-job-stays-under-the-message-that-asked-for-it.md) 决定 4 | |
| 5 | 已做 | `test/integration/run-coordinator.test.ts`「keeps working through many rounds and completes instead of failing at the first one」；`test/integration/run-coordinator.test.ts`「interrupts a step that has gone silent for longer than a whole round and never accepts its late answer」；`test/integration/subthreads.test.ts`「[ADR-0369] tells a long main run to go on until its own spending reaches the owner's limit, then to wrap up」；`test/integration/subthreads.test.ts`「[ADR-0369] measures a subthread's round against its own budget and tells the main conversation once」；`test/integration/subthreads.test.ts`「[ADR-0369] lets a subthread's run go on for as long as it needs, however long it has been queued or running」 | |
| 6 | 已做 | `apps/agent-service/test/production-run-dispatcher-concurrency.unit.test.ts`「[ADR-0395] starts the owner's question at once while other work fills every slot」；`test/integration/background-work-at-once.test.ts`「runs eight jobs at once when the machine still fits them, not the three the configuration names」；`test/integration/background-work-at-once.test.ts`「fills the memory that is free, keeps a computer for the main conversation, and starts the next job when one ends」；`test/integration/background-work-at-once.test.ts`「halves what it runs at once when the model provider says too many requests, and carries on once requests succeed」 | |
| 7 | 已做 | 公用的验收已经做了，做项目在用（`packages/persistence-sqlite/test/acceptance-checks.unit.test.ts`「[ADR-0366-D6][ADR-0369-D7] a piece of work only counts as done when someone else checked this version and showed evidence」）。技能也用它：`test/integration/skill-trials.test.ts`「技能页点开试跑：两份做出来的东西和各自的检查都在；没有试跑记录的是空的，没有的技能读不到」 | |
| 8 | 已做 | 公用的试跑做好了（`apps/agent-service/test/production-trials-tools.unit.test.ts`「定提醒：记下打算做什么，不问授权出口，也不去做；只读的照常真做」；`test/integration/trials.test.ts`「做完一遍：任务说明带“这是一次试跑”，交回结论、产出文件、打算做没真做的动作、花费和有没有读技能」）。技能（`test/integration/skill-trials.test.ts`「自己写的技能：带着它比不带好、该读时读得到，就存下来并记进做过的事；做的人看不到检查项」）和 20 件真事的评测（`apps/agent-service/src/production-real-jobs.ts`，[PR 1903](https://github.com/sixianli/himawari-agent/pull/1903)）都用它 | |
| 9 | 已做 | 让到后台的那一轮照旧带着授权和“读过外来内容”的标记（`test/integration/owner-messages-inbox.test.ts`），同意卡放在要它的那句话下面（`clients/apple/App/UITests/JobsUnderTheirQuestionTests.swift`「testAnEarlierJobWaitingForYouStaysUnderItsOwnQuestionAndTheTasksButtonCountsIt」）。试跑里要问主人的直接拒绝：`test/integration/authorization-scope-continuity.test.ts`「[ADR-0369] 试跑里本来要问主人的动作直接拒绝，不留等人点的同意卡」；语音里要点头的照样出卡：`packages/application/test/voice-call.unit.test.ts`「[ADR-0428-D6] 等你同意时说一次，不同的事各说一次」 | |
| 10 | 已做 | 比过了，结果见[对比结果](#comparison)，分身没进 main；让路上线后用同样三件长活量过插话，7.4、5.1、6.3 秒就有回答（[PR 1776](https://github.com/sixianli/himawari-agent/pull/1776)）。`test/integration/subthreads.test.ts`「[ADR-0369] keeps one long job in the main conversation, because it now makes way when the user says something else」 | |

<a id="comparison"></a>

## 对比结果

2026-12-23，主模型 Sonnet 5.5，走真实的产品路径。每件活、每种办法各跑 1 次，全部做成：

| 几分钟的长活 | 主对话自己做 | 分身 | 从空白开始的 |
| --- | --- | --- | --- |
| 回 56 封客人来信，中途改补发日期 | 163 秒，0.46 美元 | 195 秒，0.63 美元 | 248 秒，0.83 美元 |
| 聊了很久以后，跑一遍月结 | 211 秒，0.14 美元 | 239 秒，0.28 美元 | 271 秒，0.38 美元 |
| 聊了很久以后，读 20 份访谈写报告 | 222 秒，0.68 美元 | 303 秒，0.97 美元 | 296 秒，1.03 美元 |
| 中途问一句别的，多久答上 | 18 到 47 秒 | 约 1 秒 | 约 1 秒，回信那次 42 秒 |
| 做完以后，主对话的记录有多长 | 4.7 万到 10 万 token | 2.6 万到 4.4 万 token | 3.2 万到 4.3 万 token |

- 之前还比过 6 件不到一分半钟的小活，跑了两遍：主对话自己做 6 次全办成，中位 35 秒，每件 0.11 美元；分身 11 次全办成，57 秒，0.21 美元；从空白开始的 12 次办成 11 次，64 秒，0.28 美元。没办成的那次是交回结果的工具坏了，已经修好（[PR 1642](https://github.com/sixianli/himawari-agent/pull/1642)）。
- 分身多花的时间里，有 16 到 20 秒是把活交出去、再把结果转述回来，按每次运行的起止时间算。其余是它自己做得慢一些，只跑了 1 次，说不准是不是总这样。
- 每件只有 1 次，差几秒的不能当真；分身比主对话自己做慢、贵，三件方向一致。最长的一件约 5 分钟，几十分钟的没量过。
- 从空白开始的做回信那次，带着两处后来才修的毛病（[PR 1650](https://github.com/sixianli/himawari-agent/pull/1650)、[PR 1653](https://github.com/sixianli/himawari-agent/pull/1653)），用时、花费和插话那几个数偏高。
- 让路上线后用同样三件长活又各量了一次插话：7.4、5.1、6.3 秒就有回答（[PR 1776](https://github.com/sixianli/himawari-agent/pull/1776)），第 10 条留的那次复核做完了。

<a id="cost"></a>

## 花多少钱

- 对比一共花了 15.18 美元：小活两轮 9.08 美元（你批了 10 美元），长活一轮 6.10 美元（你批了约 8 美元）。剩下的不再花。
- 平时：让路不多花钱，原来那一轮本来就带着全部上下文。不做分身，长活也就不用多付四成到一倍。
- 让路上线后量一次插话（第 10 条）：三件长活各 1 次，照这次的花费约 1.3 美元，用同一个 Claude 评测 key。

<a id="delivery-order"></a>

## 上线顺序

1. 到时限不掐断（第 5 条）。2026-12-23 10:39 JST 已上线（[PR 1531](https://github.com/sixianli/himawari-agent/pull/1531)）。
2. 对比（第 10 条）。做完了。比的是事办成没有、用了多久、花了多少、主对话长了多少，不数开了几个。
3. 让路（第 4 条，和第 1、9 条里让到后台的那一轮）。随 [ADR 0395](0395-each-job-stays-under-the-message-that-asked-for-it.md) 上线，上线后照第 10 条量一次插话。
4. 拆不拆看活的大小（第 2、3 条）。把主对话提示词“哪怕每件都不难，也每件开一个子线程”（`packages/prompt-catalog/src/chat.ts` 第 33 行）和开子线程的工具说明，换成按活的大小判断。原来那句和 Anthropic 的写法相反：“Do not delegate work you can finish yourself in a handful of tool calls”（<https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5>）。“一件长活也自己做到底”那句要等第 3 步的让路上线后才放出去，不然你插话要干等 18 到 47 秒。评这次改动时不数开了几个，题集 `test/fixtures/task-tree-eval/questions.json` 里的 `minOpened` 不再当判据。
5. 同时做几件按当时算（第 6 条）。接在让路后面，因为让到后台的那些轮也要算进去。
6. 验收和试跑两个公用件（第 7、8 条）。
7. 接上项目、技能、语音、浏览器，由各自的线程接。

**验收。** 在生产上真做：

- 正向：查很多步的长活做到一半，问一句别的，8 秒内开始回答，长活的结果随后回来；长活做着，或者停着等你同意时，到点的提醒照样准时说出来；超过 5 分钟的活做得完；做到一半说“改成下周”，后台那件照改；一句话交代三件各要查很久的事，三件同时做；上线换版本时后台的活不断。
- 反向：问天气不转后台；一句话问三件小事，每件查一两次就能答的，不开子线程；已经在写回答的不转；叫停以后不再有动作；读过外来网页的那一轮让到后台以后要发邮件，照样先问。

<a id="implementation-notes"></a>

## 实现说明

写“决定”里各条的具体做法，按编码时查到的事实调整，不进决定一节。

- **第 5 条（到时限不掐断）已做。**
  - 时限（配置键 `deadlines.runMs`）只管一步：每次工具从开始时算起，各有一整段时限。每满一轮，程序查一次花费，在下一个工具结果后面追加一条说明（`chat.round-finished`），同一次运行接着做。历史、提示词和工具都不动，缓存照样命中。
  - 没有照前提 8 用 `pauseForHandover` 先停再接：重新接要核对提示词、工具和授权版本，中途连上一个应用就会被拒绝（`RUNTIME_CONTINUATION_BINDING_CHANGED`），长活反而更容易断。
  - 花到上限：主对话比的是这一轮自己花的钱和一棵任务树的上限（设置项 `subthreadTreeBudgetDollars`）；子线程照旧比自己和上层的上限。到了就追加 `chat.round-spend-limit`，之后的工具一律不执行，模型只写做到哪、还差什么。
  - 没有进展：沿用现有的绕圈判断（`packages/runtime-pi/src/pi-tool-progress-guard.ts`）。停下时它写的总结留在对话里，以前直接丢掉。
  - 一步超过时限再加 30 秒没有任何动静，才当成卡住，记 `RUN_EXECUTION_DEADLINE_EXCEEDED`。
  - 服务中断后，恢复的期限从最后一次存进度算起，给一整轮，不再看第一轮的截止时间。
  - 后台的活由收件箱（把任务、邮件、提醒这些事件交给一次运行去做的那一层）投递，它以前另有一道总时限：10 分钟没做完就取消这次运行，过一会儿从头重做，三次后放弃。这道总时限已经拿掉。配置键 `runPolicy.inbox.runTimeoutMinutes` 没有改名，现在只管一件事：主对话里的一次运行停下来等你同意，或者你点了同意以后它迟迟没有接着做，最多等多久。
  - 上线或重启停下服务时，收件箱以前也会取消正在做的运行，新版本从头再做一遍。现在不取消：事件表的 `run_id` 列一开始就记下是哪次运行在做，新版本拿到同一个事件时接着等那一次运行；它在没人等的时候已经做完了，就从交回结果那一步接上。
  - 判断一个事件是不是卡死，不再按时间猜本进程在不在做，只看它是不是正在本进程手里。
  - 上线时正在跑的命令不再被停掉。以前命令挂在主程序和电脑服务的连接上，哪一头换版本它都会停，停下来等你同意时也会停。现在命令在电脑里自己跑，输出先写在电脑里（`packages/runtime-sandbox/src/user-computer/kept-commands.ts`），按“哪次运行、哪次调用”算出的编号找回来：
    - 连接断了，主程序在 60 秒内反复重连，接上同一条命令，不重跑。
    - 主程序换了版本，恢复点里带着后台命令的编号，新版本接回去；这一轮已经答完、只剩命令在跑的，新版本等旧租约到期（最多 30 秒）后接回去，等它做完再照常另起一轮告诉你。这 30 秒里命令照跑。
    - 旧版本等到上限还没停到能交接的地方，或者主程序突然崩溃，那一轮没人接手；新版本照旧按中断处理它，同时停掉它的命令，不让命令没人管地跑到时限。
    - 停下来等你同意时，命令接着跑，你点完以后模型会看到它的结果。
    - 你叫停，或者命令到了自己的时限（现在 30 分钟），照旧真的停掉。
    - 接不回来（例如电脑整台重启过）就说“命令被中断，结果没有拿到”，不猜结果。
    - 三处限制：第一次带着这个改动上线时，旧版本没有存编号，那一次仍会说中断；换版本那一刻还在排队、没真正开始的命令也接不回来；电脑服务重启后，电脑访问外网用的代理会换地址，正在联网的命令会断网。最后一条现在碰不到：你自己那台电脑里的命令不能上网；做项目的电脑能上网，但它的代理地址和凭据是固定的，重启后不变。
- **第 6 条（同时做几件按当时算）已做。** 以前后台最多同时做 3 件，这个数写在生产配置里（`concurrency.totalRuns`），派活的程序（`apps/agent-service/src/production-run-dispatcher.ts`）照着它发。现在派活的程序不看这个数，有事在排队才问还能再做几件（`apps/agent-service/src/production-background-room.ts`），取下面两个数里小的：
  - **机器还放得下几件。** 每件活都可能开一台自己的电脑，所以由管电脑的服务来答（`packages/runtime-sandbox/src/user-computer/memory.ts` 的 `computersThatFit`）：机器空着的内存，减去一直给系统留的那份，减去正在用的电脑以后还可能涨的部分，加上闲着的电脑收掉能还回来的，再除以一台电脑最多能用的内存。按上限算，不按刚开机要用的算：开机时要 512 MB，做起来能涨到 2 GB，几件一起涨会把内存占满，系统可能先停掉主程序。
  - **模型还受得住几件。** 模型服务商没有说过“太多了”，就不限。说了（HTTP 429 或 529），就降到当时件数的一半，它写了等多久就等到那时；之后请求每成功一次加一点，慢慢加回去。这是网络拥塞控制用了几十年的办法，先慢慢加、出错就减半，Netflix 的 [concurrency-limits](https://github.com/Netflix/concurrency-limits) 也这样做。额度用完（不是一时太多）不算在内：那时程序会换别的模型接着做，不照它写的时间让后台一直等。
  - **给主对话留一个位子。** 两个数都先减 1。你的话本来就不排队，留这一份是为了它要用电脑时有内存。
  - **至少做一件。** 后台一件都没有时，不管内存和额度怎样，都先做一件，不会一直等下去。问不到管电脑的服务时，一次只做一件。
  - **问的时候不耽误你的话。** 先派你的话，再算其余的；问电脑服务要一点时间，结果回来再派，读数最多用 5 秒。
  - 一次外部故障会让正在做的几件一起失败。以前超过 4 次就停掉整个服务，现在这个上限跟着“最近一段时间里最多同时做过几件”走，免得件数多了以后，一次故障就把服务停掉。
  - 排队的原因变了会记一条日志（`runs.waiting_for_room`，写明是内存、模型额度还是问不到电脑服务），用来在生产上核对。
  - 配置里的 `concurrency.totalRuns` 还留着，只用来定一次恢复几件没做完的活，和上一条里失败次数的下限。
- **第 8 条（试跑只做一套）已做**，入口是 `apps/agent-service/src/production-trials.ts`。
  - 一遍试跑就是一个从空白开始的子线程，挂在一个只给它用的隐藏线程下面，所以交回、花费和提问都不会惊动主对话。写进任务说明的最后一段告诉模型这是试跑。
  - 发出去、花钱、改外部账号、改你的数据和设置，都在授权出口那一处拦下：只记下工具名、参数和同意卡上会显示的内容，不问你，也不真做。工具动作登记表里标了 `ownThreadOnly` 的四个工具（交回结果、写共享结果、记计划）只动它自己这个对话，照常真做。登记表里没有的工具一律不真做。
  - 文件和命令真做，写进工作区上面的一层副本。做完把改动和内容存下来（一遍合计 32 MB，再多只记大小和摘要），然后丢掉副本，真工作区不变。副本里写文件不看“写文件要先问”这个设置；别的本来要问你的动作直接拒绝，不留同意卡。
  - 能带一份还没启用的技能，也能让这一遍看不到某个技能，用来比“有没有这个技能”。
  - 开跑前能先往副本里放几个文件，用来另开一遍验收别人做出的东西。放进去的不算这一遍自己的改动；放不进去就不跑，记成没准备好。
  - 每一遍自带花费上限，同时只跑一遍，服务重启后接着管。结果留 14 天。
  - 技能（ADR 0368）来调用它；评测那一侧还没换过来。
- **第 2、3 条（长活自己做，拆不拆看大小）已做**，改的是提示词：[PR 1661](https://github.com/sixianli/himawari-agent/pull/1661) 和 [PR 1776](https://github.com/sixianli/himawari-agent/pull/1776)。分身的代码只在评测分支上（[PR 1626](https://github.com/sixianli/himawari-agent/pull/1626)），不进 main。
- **第 4 条（有别的事进来就让到后台）已做**，在 [ADR 0395](0395-each-job-stays-under-the-message-that-asked-for-it.md) 的编码里：[PR 1665](https://github.com/sixianli/himawari-agent/pull/1665) 和 [PR 1740](https://github.com/sixianli/himawari-agent/pull/1740)。
- **第 7 条（验收只做一套）的公用件已有**，入口是 `apps/agent-service/src/production-acceptance.ts`，现在只有做项目在用。
- **第 1、9 条还没做完**：要等技能、语音、浏览器都接到这一套上才算。

<a id="options"></a>

## 放弃的做法

- **一看是长活就另开分身。** 每件都更慢、更贵，做成的一样多（第 10 条）。还要多养一种子线程，管它能不能再开下一层、开头就很长时怎么压缩。
- **继续改提示词，让模型多开子线程。** 已经改过几轮，会开了也交不回（前提 4）。
- **按工具次数或上下文大小强制拆开。** [ADR 0320](0320-subthreads-form-a-task-tree-that-stops-together.md) 已经否掉，理由是“会把‘要不要拆’变成写死的门槛”。第 4 条不替模型判断要不要拆，只看有没有别的事在等，把同一件事挪个地方做，所以不违反它。
- **单纯把 5 分钟调长。** 长活能做完，但做的时候一直占着主对话，语音会等得更久。
- **每件事各建一套后台。** 四份方案各写各的最快，但进度、叫停、花费、验收会有四种样子，以后每改一处要改四遍。
- **做满约 2 分钟就转后台。** 没有别的事在等，转了谁也没得到好处；有事在等，也不该等满 2 分钟。
- **你又说话时停下手上的活，另开一个分身接着做。** 手上那一步要断开重来；原来那一轮本来就带着全部上下文，让它自己接着做就行。

<a id="consequences"></a>

## 后果

- 你 11-24 说的“开一个干净上下文的子线程”照旧，这里只说清什么时候值得开。[PRD 第 1 项](../prd-v0.4.md#conversation)和 [ADR 0285](0285-one-main-thread-subthreads-and-one-inbox.md) 决定 2 写的把大事拆开，指几件互不相干、每件都要做很久的；一件前后相连的长活，主对话自己做。上一版打算把这两份改成默认用分身，不改了。
- [愿景](../product-vision.md)里“顾不过来的，它分身”说的是很多事同时办，照旧：每件跟着你那句话，先来的让到后台做完；几件互不相干的大活分开同时做。不做的只是“带着全部聊天另开一个”这种做法。
- Himawari 自己想到的事，照 [ADR 0379](0379-himawari-prepares-its-own-ideas-in-the-background-and-stays-quiet-when-nothing-matters.md) 仍然可以另开子线程先办好：它和你正在说的事互不相干，算第 3 条的第二种用途。
- 没有别的事插进来的长活，过程留在主对话里。读 20 份访谈那次，主对话的记录从 2.8 万长到 10 万 token，用分身只到 4 万。太长时由 [ADR 0387](0387-the-main-thread-compacts-while-you-are-away-and-not-while-you-wait.md) 的整理处理。
- 让到后台以后的过程不回主对话，主对话只记得交回的结果；要细节时用现有的查看工具取。
- 做项目的线也从空白开始，这一点由写代码方案 ADR 0366 的决定 4 定（[PR 1504](https://github.com/sixianli/himawari-agent/pull/1504)）：那台项目电脑能上公网，所以只给开工单，不带你和 Himawari 的聊天内容。它不在第 3 条的两种用途里，进度、叫停、花费和交回结果仍照第 1 条共用。
- 改提示词和工具说明的那一次，缓存要重建一次。
- 你在 [ADR 逐份评估](https://claude.ai/artifact/Ra7maD9kpiynu6VBLze2Af)里定过：先查清模型为什么不用子任务，查清之前不再加功能。原因已经查清（前提 11），量过的三件长活又都是主对话自己做最好，所以这里不加新的一种子线程。

[↑ 回到阅读导航](#contents)
