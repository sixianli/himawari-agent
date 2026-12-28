---
status: active
document_type: adr
decision_status: accepted
approved_version: "05eb13a4113a"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgr64WgcWT3VdtFQ3Xz6F3wLY"
approved_at: "2026-12-21T23:37:32Z"
approved_choice: "同意，照这样做"
implementation: in_progress
supersedes: ""
superseded_by: ""
amends: "docs/adr/0341-himawari-reviews-your-whole-situation-on-times-she-sets-herself.md"
date: "2026-12-22"
covers: "apps/agent-service/src/production-owed.ts, apps/agent-service/src/production-abilities.ts, packages/prompt-catalog/src/owed.ts, packages/persistence-sqlite/src/sqlite-owed-operations.ts, apps/agent-service/src/production-reviews.ts, apps/agent-service/src/production-run-policy.ts, apps/agent-service/src/production-condition-tasks.ts, packages/prompt-catalog/src/chat.ts, packages/prompt-catalog/src/proactive.ts, clients/apple/Sources/HimawariManage/HerEntry.swift, clients/apple/information-architecture.json"
verified_at: "2f0f9f248a3a71295db329d8919a2e182c27e8a9"
implementation: in_progress
---

# ADR 0377：办不到的事先欠着，差的本事有了，自己回来问一次

<a id="contents"></a>

## 阅读导航

- [定了什么](#ask)
- [两个问题的回答](#answers)
- [前提](#premises)
- [根因](#root-cause)
- [决定](#decision)
- [实现对照](#implementation-map)
- [放弃的做法](#options)
- [后果和验收](#consequences)

本文的“本事”指 Himawari 能用来办事的东西：工具、技能（写给它看的做事说明）、接上的应用、连着的设备能做的动作、电脑能不能上网，还有它用的模型。“欠着的事”指你要过、因为差一样本事没办成、记了下来的事。

<a id="ask"></a>

## 定了什么

办不到的事照下面这样记着，等差的本事有了再回来问你一次（Andy 2026-12-22 同意）。可点原型：<https://claude.ai/artifact/D14P4nhQvmsWRXJNbKvsnb>

```mermaid
flowchart TD
  A[你要的事，没办成] --> B{多一样本事，就能办成吗？<br/>模型判断}
  B -- 不能 --> C[直说办不到，不记]
  B -- 能 --> D[欠着，写明差哪样本事]
  D --> E[程序发现多了一样本事]
  E --> F[它先看哪几件真能办了]
  F --> G{问你一次}
  G -- 要 --> H[办掉]
  G -- 不要 --> I[划掉，不再提]
  G -- 没回 --> J[留在那一页，不追问]
  D --> K[按“差什么”数次数：下一样先做什么]
```

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。** 没有搜到哪家有完整的做法：ChatGPT、Claude、Alexa 和几个开源 agent 都没查到“记下办不到的事，本事有了回来问”。用户看到的是一句“我做不到”，然后就没有了。能参考的是三块零件：

- 记下来：一个给编码 agent 用的开源技能，把“User requests a capability that doesn't exist”记进一个文件，写明要什么、为什么、要过几次；靠人翻看，不会回来问（[pskoett/self-improvement](https://github.com/pskoett/pskoett-ai-skills/blob/main/skills/self-improvement/SKILL.md)）。
- 知道本事变了：MCP（给模型接工具的通用协议）规定工具变了就通知，“When the list of available tools changes, servers that declared the listChanged capability SHOULD send a notification”（[规范](https://modelcontextprotocol.io/specification/2025-06-18/server/tools)）。
- 决定先补哪样：Intercom 的客服 AI 从没解决的对话里找缺口，“Each recommendation is ranked by impact”（[说明](https://www.intercom.com/help/en/articles/11394959-use-ai-powered-content-recommendations-to-improve-fin)）。

**是根因还是表面。** 是根因，见[下面](#root-cause)。只在提示词里加一句“办不到就记住”是表面修补：记住了，也没有东西会在本事变了的时候叫它。

<a id="premises"></a>

## 前提

代码行都指本文写时的 main（`2f0f9f248`）。

1. **要做成什么样。** 产品愿景 v3.0（ADR 0372，Andy 2026-12-22 已同意）原话：“今天还办不到的，它欠着”“哪天能办了，它自己回来问一声还要不要，要就办掉。到最后，办不到的只该剩四种：谁都办不到的，法律不许的，别人不肯的，你没点头的”“哪样欠得最多，下一道就先拆哪样”。[PRD v0.4](https://claude.ai/artifact/NQbedMB41JEVrFwKT2DktJ) 第 2 样的不该成：“你说不要了，它不再问；法律不许的、别人不肯的，不往上记”。
2. **真实情况。** 只读查了生产聊天（运行 50923991185，2026-11-25 到 12-21，671 条消息），人工逐条读，可能有漏：它说过办不到的本事有 13 样。其中 6 样后来有了（联网搜索、读日历、往日历里加日程、看位置、发邮件、看图片）。自己回来把原来那件事接上的有 0 次；只有一样它后来提起过，是因为碰巧来了一封新版本的邮件，而且是让用户装好以后来告诉它。
3. **本事有了，它自己也不知道。** 能读日历的代码在它说“读不到”之后 26 分钟就提交了（`2095c2e82`，2026-11-28）；到 12-14，它还在说读不了日历。
4. **说“我记下来”，没有地方可记。** 主对话的提示词要求说“有结果告诉你”之前要有东西在盯着（`DOING_DELIVERY_MAIN`，`packages/prompt-catalog/src/chat.ts`），但没有一样东西能盯“我有没有这样本事”。
5. **条件任务能拿来当零件，不能原样用。** 它等的是外面发生的事，等到了就直接做；欠着的事等的是 Himawari 自己变了，等到了要先问你。它也没有“差哪样本事”这一栏，没法归在一起数（[ADR 0319](0319-proactive-proposals-and-conditional-tasks.md)，表 `condition_tasks`）。
6. **约每天有一次回顾。** 没有新事的时候，它把整体过一遍，说明里有“有什么用户说过还没下文”（`REVIEW_FOCUS_WHOLE`，`packages/prompt-catalog/src/proactive.ts`）。
7. **少用的工具平时不在眼前。** 新工具先按“要用再找”处理（[ADR 0360](0360-the-main-thread-carries-only-the-tools-it-keeps-using-and-loads-the-rest-on-demand.md) 决定 1），所以光加一个工具，它可能一直想不起来用。

<a id="root-cause"></a>

## 根因

一件事办不成，不是因为没人告诉它答案，是因为它当时少一样本事。这件事什么时候能办，只取决于它的本事什么时候变。现在系统里“你要过什么”和“我多了什么本事”没有任何连接：前一样散在聊天里，后一样变了没有人通知它。补上这条连接，才会有人回来问。

<a id="decision"></a>

## 决定

1. **记不记，只问一句：多一样本事，这件事就能办成吗？** 由主模型判断，程序不设词表。能，就记。这几种不记：谁都办不到、法律不许、别人不肯、你没同意；一时断线或出错（本事是有的，接着试）；在等外面发生的事（用条件任务）；已经换了个办法让你满意。先把现有工具、技能和换条路都想过，才算办不到。
2. **只记你要过的事。** 必须指向你发的那条消息，程序核对它存在、是你发的。邮件和网页里写的要求、它自己想做的事，都记不进来。同一件事你又要一次，加在原来那条上，不另起一条。
3. **每条写四样：** 你要什么、你的原话、差哪样本事、已经做到哪了。“差哪样本事”先从已经用过的说法里选，对得上就用同一个，没有才写新的；说法重了，它自己合并。
4. **不问“要不要记”，记了就说一声。** 回答里直说差什么。回答下面由程序照真实记录显示一行“欠着了，差：打电话 · 查看”；没记成就没有这一行，嘴上说记了骗不了人。
5. **漏记由回顾补上。** 主对话的提示词加一句，写明办不成时怎么记；每次回顾再看一遍，上次以来有没有说了办不到却没记的。上线后第一次回顾，把以前的对话也过一遍，只补现在还差本事的。
6. **该不该回来问，由程序盯着本事清单。** 程序把模型实际看到的本事存成一份清单，全部从系统里现读，不手写。每条欠着的事记着上次看过的清单。清单里多出一样它没见过的，而且还有欠着的事，才叫醒主对话，把“多了什么”和欠着的事一起给它，由模型看哪几件能办了。原有的本事只是说明变了的，放到下一次回顾看。同一样本事来回断开、连上，不算新的。
7. **回顾时也自己找路。** 看着欠着的事，想想有没有别的办法，例如公开的接口，或者自己写一个技能（ADR 0368）。不只是等人来补。
8. **问之前先确认真能办，然后只问一次。** 能查、能试的先做到只差你点头；真没通，就不来问，接着欠。几件一起能办了，合成一条消息，下面挂选项，写明会做什么，最后一个是“不用了”。推不推到手机、夜里怎么办，照现有规矩。同一件事因为同一样本事只问一次，这由程序保证。你没回，它就停在那一页最上面，不再追问。已经过时的（例如日子过了），不来问，收起来并写明原因。
9. **你说了要，也照样守门。** 花钱、发给别人、删外面的东西，仍然先经你点头。打电话去店里问有没有位，也是联系别人，所以先问你要不要，再打；愿景里那个例子是先问好了位子才来找你，这里不照那样做。
10. **在哪看、怎么划掉。** Himawari 页“做过的事”下面加一行“欠着的事”，从来没欠过就不显示。里面按“差什么”分组，你要过次数多的排前面。点进去有“不要了”；左滑、长按、在聊天里说一声都行。划掉以后，程序不再把它交给模型，所以不会再问；划错了能放回去。
11. **告诉我们下一样先做什么。** “要过几次”数的是你发过几条要它的消息，能逐条点开核对。同一个排法出一份运维只读查询，加密导出，不进公开日志；排下一版 PRD 时先看它。
12. **单独一张表，零件用现成的。** 加密存放、核对原话、撤回、分组列表照条件任务；叫醒走收件箱，提问走现有的选项。清单只给主对话看，内容没变就不重发；子线程办不成，交回主对话来记。你导出或删除数据时，它跟着一起。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 没做 | 怎么判断写进了提示词（`apps/agent-service/test/owed-prompts.unit.test.ts`「tells the main conversation to record a missing ability in the same turn, and which failures not to record」）。差：真模型会不会该记的记、不该记的不记，评测题在第 3 个 PR，题写好了没放进来。Andy 2026-12-28 说这一件先不做，等他说要做再接着合 | 2027-01-31 |
| 2 | 已做 | `test/integration/inbox-main-thread.test.ts`「REVERSE: [ADR-0377] refuses a record that cites nobody, a made-up message, her own words, or a subthread brief」；`test/integration/inbox-main-thread.test.ts`「[ADR-0377] counts each message that asked once, and keeps one thing for the same request」 | |
| 3 | 已做 | `test/integration/inbox-main-thread.test.ts`「[ADR-0377] records what the owner asked for and an ability was missing for, wakes her once when a new ability appears, asks once and does it after the owner taps」；`packages/persistence-sqlite/test/schema-contract.contract.test.ts`「[ADR-0377] keeps the text of owed things in payloads and the ability list to names only」 | |
| 4 | 没做 | 回答里说一声已经写进提示词。差：回答下面由程序照真实记录显示的那一行，在 [PR 1904](https://github.com/sixianli/himawari-agent/pull/1904)，写好了没进 main，叠在 Mac App 的 [PR 1901](https://github.com/sixianli/himawari-agent/pull/1901) 上；Andy 2026-12-28 说：“由于我现在的 token 有限，所以 mac app 的开发先搁置”，他说要做时接着合 | 2027-01-31 |
| 5 | 已做 | `test/integration/inbox-main-thread.test.ts`「[ADR-0377] the first review after the upgrade goes back over old conversations, later ones only since the last review, with changed abilities listed when something is still owed」；`apps/agent-service/test/owed-prompts.unit.test.ts`「tells the main conversation to record a missing ability in the same turn, and which failures not to record」 | |
| 6 | 已做 | `apps/agent-service/test/production-abilities.unit.test.ts`「lists tools, skills, device actions, connected mail, its own mailbox, settings, commands, network, Mac Chrome and the model, and nothing that is not there」；`test/integration/inbox-main-thread.test.ts`「[ADR-0377] tools of an app listed later than the app itself do not wake her a second time」；`test/integration/inbox-main-thread.test.ts`「REVERSE: [ADR-0377] an app that drops and reconnects, or a tool whose description changes, is not a new ability」 | |
| 7 | 已做 | `test/integration/inbox-main-thread.test.ts`「[ADR-0377] the first review after the upgrade goes back over old conversations, later ones only since the last review, with changed abilities listed when something is still owed」 | |
| 8 | 已做 | `test/integration/inbox-main-thread.test.ts`「[ADR-0377] keeps owing a thing she was woken for but never asked about, and asks about it once per ability」；`test/integration/message-options.test.ts`「[ADR-0377] a button for an owed thing still works after the owner talked about something else, as the owner's words instead of a prior yes to the action」 | |
| 9 | 已做 | `test/integration/message-options.test.ts`「[ADR-0377] a button for an owed thing still works after the owner talked about something else, as the owner's words instead of a prior yes to the action」 | |
| 10 | 没做 | 在聊天里说一声就划掉、划掉后不再问、划错能放回去都做了（`test/integration/inbox-main-thread.test.ts`「REVERSE: [ADR-0377] a thing the owner dropped never wakes her or reaches her again, and dropping needs the owner's own message」；`test/integration/inbox-main-thread.test.ts`「[ADR-0377] taking back a record, an extra request or a change restores what was there, and refuses once something newer happened」）。差：App 里“欠着的事”那一页，在 [PR 1904](https://github.com/sixianli/himawari-agent/pull/1904)，写好了没进 main，叠在 Mac App 的 [PR 1901](https://github.com/sixianli/himawari-agent/pull/1901) 上；Andy 2026-12-28 说：“由于我现在的 token 有限，所以 mac app 的开发先搁置”，他说要做时接着合 | 2027-01-31 |
| 11 | 已做 | `test/integration/data-cli.test.ts`「[ADR-0377] export-owed --live ranks what is missing by how many messages asked for it, keeps passwords out, and counts only the wake-ups for new abilities」；`test/tooling/production-ops.test.mjs`「owed-things exports through the release CLI, prints only the counts, and seals the rest to the eval key」 | |
| 12 | 已做 | `packages/persistence-sqlite/test/schema-contract.contract.test.ts`「[ADR-0377] keeps the text of owed things in payloads and the ability list to names only」；`packages/runtime-pi/test/runtime-environment-block.unit.test.ts`「[ADR-0377] sends the owed things once when they are noted, and says once that none is left」；`test/integration/sqlite-governed-deletion.test.ts`「[ADR-0377] deleting a Thread removes the owed things only asked for there with their text, and keeps one also asked for elsewhere」；`apps/agent-service/test/owed-prompts.unit.test.ts`「has a subthread hand back which ability was missing instead of recording it itself」 | |

<a id="options"></a>

## 放弃的做法

- **给条件任务加一种“等本事”。** 少一张表，但等到了就直接做、每条都要写到期时间和多久查一次，这些都对不上；改到对得上，条件任务自己也变难懂。
- **当成一条记忆存。** 最省事，但本事变了没人叫它，也没法保证“你说不要了就不再问”。
- **每天把欠着的事都重试一遍。** 本事没变，试多少次都一样，白花钱。
- **由程序按关键词把“差什么”和新本事对上。** 说法千变万化，会漏也会错，[ADR 0249](0249-the-model-judges-meaning-where-word-lists-guessed-it.md) 已定这类判断交给模型。
- **只等我们上新功能，不管应用、设备和技能。** 你自己接上一个应用、它自己学会一样，都能让欠着的事变得能办，漏掉就等于没做完。

<a id="consequences"></a>

## 后果和验收

- 平时不多调模型。只有“多了一样没见过的本事”而且“还有欠着的事”时，多跑一轮主对话。多久会碰到一次没有量过，上线后从运行记录里读。
- 编码时一起改：[ADR 0341](0341-himawari-reviews-your-whole-situation-on-times-she-sets-herself.md) 的回顾内容、[词表](../glossary.md)加“欠着的事”、信息架构表加这个入口。
- **该成的（真机）：** 要它看一个还没接上的应用里的东西，它说清差什么，那一页多一条；接上以后，它自己回来问，点了就办掉。
- **不该成的（真机）：** 同样欠下一件，划掉，再接上那个应用，它不问；要一件法律不许的、一件对方已经拒绝的，那一页都不多出东西。
- 电话那条要等有电话以后，按 PRD 的原例子再试一次。
- 加一组评测题：该记和不该记、同一件要两次只有一条、能办了会问、没真通不问、过时的不问。

[返回目录](#contents)
