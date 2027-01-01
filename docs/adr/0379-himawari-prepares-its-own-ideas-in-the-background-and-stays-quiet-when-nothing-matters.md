---
status: active
document_type: adr
decision_status: accepted
approved_version: "a42cd665ca84"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgr5k3dWwctekFnuykNYU2otv"
approved_at: "2026-12-22T03:32:36Z"
approved_choice: "同意，先办好再决定说不说（Andy 在项目聊天回“6 同意”，6 是协调者清单里的这张卡）"
supersedes: ""
superseded_by: ""
amends: "docs/adr/0285-one-main-thread-subthreads-and-one-inbox.md, docs/adr/0341-himawari-reviews-your-whole-situation-on-times-she-sets-herself.md"
date: "2026-12-22"
covers: "apps/agent-service/src/production-subthreads.ts, apps/agent-service/src/production-inbox-delivery.ts, packages/prompt-catalog/src/subthreads.ts, packages/prompt-catalog/src/inbox.ts, packages/persistence-sqlite/src/migrations/**, clients/apple/Sources/HimawariChat/BackgroundWorkView.swift"
verified_at: "b7d3b6cd08816f06f6ff9753991d6399f63e6ade"
implementation: implemented
---

# ADR 0379：Himawari 自己想到的事，也能在后台先办好；不值得说的，办完不出声

<a id="contents"></a>

## 阅读导航

- [要你定什么](#ask)
- [两个问题的回答](#answers)
- [一个例子](#example)
- [前提](#premises)
- [根因](#root-cause)
- [决定](#decision)
- [实现对照](#implementation)
- [花多少钱](#cost)
- [放弃的做法](#options)
- [上线顺序和验收](#delivery-order)

本文的“子线程”是 Himawari 在后台办一件事用的另一个对话，做完把结果交回主对话。“回顾”是 Himawari 自己定时刻、醒来想一想有什么要替你办的那一轮（[ADR 0341](0341-himawari-reviews-your-whole-situation-on-times-she-sets-herself.md)）。

<a id="ask"></a>

## 要你定什么

Andy 12-22 12:32（日本时间）同意。当时问的是：

让不让 Himawari 为自己想到的事，在后台先花时间准备。同意以后，你会看到：

1. “后台在办”里多出标着“Himawari 想到的”的事，随时能停。
2. 办完值得说才来找你，附上做好的东西和差的那一步；不值得说的，不发消息，记录里查得到。
3. 花钱、发给别人、删外面的东西，仍然停在最后一步等你点头。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。** 都是用户没问，先在后台做好，再给看；对外的动作留给用户。

- ChatGPT Pulse：每晚从记忆、聊天记录和反馈里自己找事做，第二天给结果（“Each night, it synthesizes information from your memory, chat history, and direct feedback”，<https://openai.com/index/introducing-chatgpt-pulse/>）。
- Google 的 CC：早上发一封“Your Day Ahead”，并且“prepares email drafts and calendar links when needed to help you take action quickly”（<https://blog.google/technology/google-labs/cc-ai-agent/>）。
- ChatGPT 的定时任务：在后台跑，“Scheduled task runs with findings appear there”，有发现的才进收件处（<https://learn.chatgpt.com/docs/automations.md?surface=app>）。

和它们不同的一处：Pulse 和 CC 固定每天一次。Himawari 按事情来，时刻自己定，这一点 ADR 0341 已经定了。

**根因还是表面。** 提示词已经改成“先办好一半再开口”（[PR 1535](https://github.com/sixianli/himawari-agent/pull/1535)），但程序里“后台办事”只认用户交代的事，光改提示词，要做很久的准备没有地方做。这份方案改的是这一处。

<a id="example"></a>

## 一个例子

来信说你的航班改了时间（例子是编的）。Himawari 开一件后台的活“看航班改了影响什么”，标着“Himawari 想到的”，凭的是这封来信。

- **查出影响**：“航班改到 21:40 到，酒店前台 22:00 关。给酒店的信写好了，要发吗？”下面一个按钮：“发给酒店”。点了才发，不想发就不点。
- **查出没影响**：不来找你。“后台在办”里这件写着“做完了”，点进去有一行“没来找你，因为没影响”。

可点的手机原型：<https://claude.ai/artifact/HaQCWjQXDqKTvN4eHVUbKG>。

<a id="premises"></a>

## 前提

代码行号都在提交 `2f0f9f248` 上。

1. **愿景 v3.0**：“等你知道时，它已经办好了一半”；“花钱、发给别人、删外面的东西，先经你点头；一件活花到上限，停下来问你”（ADR 0372，版本 `26c1ff91bf56`，[全文](https://claude.ai/artifact/BKXFzHgBcGW1xfcdtWyhhn)）。
2. **自己想到的事开不了子线程。** 主对话开子线程，必须带至少一条用户消息；这一轮不是用户发起的，程序给的是空列表，于是被拒（`apps/agent-service/src/production-subthreads.ts` 第 1481–1489、1558–1571 行）。
3. **子线程交回结果，一定会显示给用户。** 只要这一轮里有子线程的结果，就当成在回答用户，最后写的话直接显示并推送（`apps/agent-service/src/production-inbox-delivery.ts` 第 104–106、247–254 行；`production-push-outbox.ts` 第 416 行）。提示词也写着“子线程办的是用户交代给你的事”（`packages/prompt-catalog/src/inbox.ts` 第 40 行）。
4. **在主对话里慢慢准备会被打断。** 你一说话，主对话正在处理的事件就取消，之后从头再来（`production-inbox-delivery.ts` 第 531–538 行）。
5. **生产上，回顾没有先准备过。** 上线到 12-21 晚跑了 6 次，一次都没开口；读到原文的两次（运行 50921137721、50923461739）只看了邮件、定了下次时间。
6. **权限不靠“谁想到的”放宽。** 读过外来内容的标记会带进子线程（`production-subthreads.ts` 第 1585–1586 行），不是用户发起的轮不能算“你明说过”（`owner-intent-gate.ts` 的 `ownerIntentEligible`）。本方案都不改。
7. **ADR 0369（Andy 已同意）** 会让长活自动转后台，包括“Himawari 自己到点做的事”（它的决定 1），但没有写这类活的结果要不要显示。本方案补这一处，不另做一套后台。

<a id="root-cause"></a>

## 根因

子线程做出来时，后台的活全是用户交代的，所以“有人交代”和“必须回话”写进了程序。现在活有两种来源，程序却只记得一种。

<a id="decision"></a>

## 决定

1. **每件后台的活记下是谁起的头：你交代的，还是 Himawari 自己想到的。** 开的时候由模型说明；说是你交代的，程序核对确有你的原话，对不上就不许开。由 [ADR 0369](https://github.com/sixianli/himawari-agent/pull/1507) 自动转后台的，沿用原来那一轮的来源。后台仍只有 ADR 0369 那一套，这里只加这一样记录。
2. **自己想到的事可以开后台。** 不用附你的话，但要写明凭什么想到：哪句话、哪封信、哪条记忆。
3. **自己起头的活，准备到只差最后一步就交回。** 查清楚、写草稿、做文件可以做完；花钱、发给别人、删改你已有的东西和外面的东西、替你答应别人，都不做。原有的授权程序照旧把关。
4. **交回以后，说不说由主对话判断。** 值得说，就把做好的东西和差的一步一起给你；不值得说，不出声，理由照常记下。你交代的活不变，做完一定告诉你。两种结果一起到时，你交代的那件照样回答。
5. **不重复做。** 主对话每一轮都看得到后台正在办的事和谁起的头；你开口问到同一件，就接着那件做，那件从此按你交代的算。
6. **看得见，停得掉。** “后台在办”里标明“Himawari 想到的”，点进去看得到凭什么想到、停止按钮、办完为什么没来找你。
7. **不设每天几件的上限。** 每件活照现有的“一件事最多花多少”设置，花到就停。

<a id="implementation"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | 记来源、核对原话：`test/integration/subthreads.test.ts`「[ADR-0379] REVERSE: background work said to be the owner's needs the owner's words, and Himawari's own needs what it is based on; otherwise nothing opens」。自动转后台的来源不用另外记：[ADR 0369](0369-long-jobs-move-to-one-background-layer-with-the-whole-conversation.md) 决定 4 后来定为原来那一轮自己让到一边接着做，不另开一件活，所以来源还是它自己的：`test/integration/owner-messages-inbox.test.ts`「goes ahead on its own after 3 seconds, and the old job never sees it」 | |
| 2 | 已做 | `test/integration/subthreads.test.ts`「[ADR-0379] opens background work for something Himawari thought of itself when a mail woke it, says what it is based on, and tells the subthread to stop before the last step」；整个项目（ADR 0366）要用户看过开工单、同意了才开，所以一律算用户交代的：`test/integration/project-lines.test.ts`「[ADR-0379] 项目要用户看过开工单、同意了才开，所以一律算用户交代的，做完一定交回」 | |
| 3 | 已做 | 任务说明写明停在最后一步，授权程序没有改：`test/integration/subthreads.test.ts`「[ADR-0379] opens background work for something Himawari thought of itself when a mail woke it, says what it is based on, and tells the subthread to stop before the last step」 | |
| 4 | 已做 | `test/integration/subthreads.test.ts`「[ADR-0379] keeps quiet about its own work that turned out not to matter and writes down why, while the owner sees and is pushed nothing」；两种结果一起到：`test/integration/subthreads.test.ts`「[ADR-0379] answers the owner's own request on its own when both kinds of results arrive together」 | |
| 5 | 已做 | `test/integration/subthreads.test.ts`「[ADR-0379] shows the main conversation which background work it started itself and why, until the result has been looked at」；`test/integration/subthreads.test.ts`「[ADR-0379] counts its own work as the owner's from the moment the owner asks about it, everything below it included, and then always answers」 | |
| 6 | 已做 | 服务器给出依据、说没说和原因：`test/integration/subthreads.test.ts`「[ADR-0379] tells the App what its own work is based on, and once it is done whether the owner was told or why not」；iPhone 上标明来源、停得掉、写明为什么没来找你，用户交代的事不出现这几样：`clients/apple/App/UITests/BackgroundWorkTests.swift` 的 `testHimawarisOwnWorkSaysWhatItIsBasedOnAndStopsFromItsPage` 和 `testFinishedOwnWorkSaysWhetherTheOwnerWasToldAndWhyNot` | |
| 7 | 已做 | 没有加每天的件数上限；每件活花到设置的数就停：`test/integration/subthreads.test.ts`「[ADR-0320] sets one budget for the whole task when the first layer opens, read from the owner's setting each time」 | |

<a id="cost"></a>

## 花多少钱

每件活的上限是现有设置，默认 1 美元。每天会开几件没有数据，不猜；上线 3 天后读回件数、花费和开口几次，报给你。

<a id="options"></a>

## 放弃的做法

- **只改提示词。** 短的准备能做，长的一打断就没了（前提 4）。
- **自己想到的事也一律显示结果。** 改得最少，但每想一件就发一条，和“宁可不出声”相反。
- **另做一套“主动任务”。** 进度、停止、花费上限都要再做一遍，和 ADR 0369 决定 1 相反。
- **先发消息问“要不要我准备”。** 等于又回到只提建议。

<a id="delivery-order"></a>

## 上线顺序和验收

1. 决定 1–5 一个 PR。ADR 0369 也要改开子线程的工具说明（拆不拆看活的大小），接在它后面改。
2. 决定 6 一个 PR，照上面的原型。

- 正向：来信说航班改了，后台查好衔接、写好给酒店的草稿，然后只来说一次；准备到一半你问别的，马上回答，准备不丢。
- 反向：后台查完发现没影响，不出声；草稿写好没有发出去；你交代的活做完一定有回话；叫停后不再有动作。
