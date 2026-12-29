---
status: active
document_type: adr
decision_status: accepted
approved_version: "bfc76ab39cc2"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgr9Li2C5Bg37UcZDNJaAFQ56"
approved_at: "2026-12-21T20:22:48Z"
approved_choice: "全部照建议"
implementation: implemented
supersedes: ""
superseded_by: ""
amends: "docs/adr/0285-one-main-thread-subthreads-and-one-inbox.md, docs/adr/0298-where-tools-run.md, https://github.com/sixianli/himawari-agent/blob/a7e5327d61c61f7160bfab460e357d1b101f9a18/docs/adr/0254-capability-reactivation-is-one-atomic-command.md, docs/adr/0302-decision-records-and-calibration.md, docs/adr/0319-proactive-proposals-and-conditional-tasks.md, docs/adr/0301-the-owners-rule-book.md, docs/adr/0320-subthreads-form-a-task-tree-that-stops-together.md, docs/adr/0313-app-code-mode.md, docs/adr/0322-one-list-of-what-himawari-did-and-how-to-undo.md"
date: "2026-12-21"
covers: ""
verified_at: d983b7394ddbe3b8b34cf5085c9b99776e09d8e5
---

# ADR 0364：12-17 评估后改 7 份已同意 ADR 的决定

<a id="contents"></a>

## 阅读导航

- [起因](#context)
- [前提](#premises)
- [决定](#decisions)
- [实现对照](#implementation-map)
- [后果](#consequences)

本文的“ADR”是仓库 `docs/adr/` 下记录一个重要决定的文档。“外来内容”指不是 Andy 自己写的内容，例如网页、别人发来的邮件。“旧进程沙箱”指 ADR 0298 里在服务器进程旁边用 SRT（Anthropic 开源的沙箱运行库）加 Job Host（单独跑工具的子进程）执行命令的那一套，和现在实际在用的“每人一台电脑”（每人一个 gVisor 隔离的小电脑）不是一回事。

<a id="context"></a>

## 起因

2026-12-17 Andy 让把全部已同意的 ADR 和 main 的代码对一遍，并逐份判断“这个决定是不是最好、有没有必要”。结果写在 Claude Doc《每份 ADR 的决定：是不是最好、有没有必要（12-17）》（<https://claude.ai/artifact/Ra7maD9kpiynu6VBLze2Af>）。文档“要 Andy 定的事”一节列了 7 条要改已同意决定的建议。2026-12-21 Andy 在决策卡 cmsg_01EE1hey9cboYNfwFnBv5dgr9Li2C5Bg37UcZDNJaAFQ56 上选了“全部照建议”。下面[决定](#decisions)一节逐条照那一节原文写，没有增减。

<a id="premises"></a>

## 前提

1. 生产读数（2026-12-17，运维工作流 production-ops 只读）：每人一台电脑开着（运行 50011546123）；旧进程沙箱的操作记录和旧沙箱任务都是 0 条（运行 50011565586）；子任务一共开过 11 个，全在第 1 层，12-08 之后没再开，12-01 起主对话 300 轮只有 2 轮用了子任务工具（运行 50011582834）；“做过的事”账里连接应用和 Code Mode 的有后果调用 0 条、撤回 0 次（运行 50011806069）。
2. `capability.reactivate` 命令在 iPhone 和 Mac 客户端里没有调用方：评估时 grep `clients/apple/Sources` 只在自动生成的能力表 `ClientCapabilities.swift` 里出现（2026-12-17）。
3. ADR 0341 的回顾工具和漏说记录已经做完上线：PR 1368、1376、1400、1457 已合入 main（`apps/agent-service/src/production-reviews.ts`、`apps/agent-service/src/production-missed-records.ts`，另一个线程 2026-12-21 在 main d983b739 上核对）。
4. 文档治理规则：“决定变了，新 ADR 取代旧的……只改了一部分时，把旧 ADR 里过期的几句换成一句指向新 ADR 的话”（`.agents/instructions/document-governance.md`）。所以本 ADR 记下改了什么，旧 ADR 里过期的句子改成指向这里。

<a id="decisions"></a>

## 决定

1. **ADR 0285 决定 7 收紧。** 花钱、发给别人、删外部数据，即使没读过外来内容，也先问，或者等几秒、期间可以撤回再执行。其余“改外面的账号和设备、改规则，没读过外来内容直接做”不变。
2. **ADR 0298 删旧进程沙箱。** 删掉 SRT、Job Host、容器严格模式整套代码；0298 只写每人一台电脑。
3. **删 ADR 0254。** 删掉“能力重新启用”命令 `capability.reactivate` 和这份 ADR。
4. **ADR 0302 删校准周报和只记不用的推送反馈。** 校准周报和“只记不用”的推送反馈信号删掉；决策记录保留，作为调试数据。
5. **ADR 0319 决定 1 改成指向 ADR 0341。** “不加新的定时器去想提案”改为：由 Himawari 自己定回顾时刻、回顾时看全局（ADR 0341）。0341 的回顾工具和漏说记录已经做完（前提 3），不再另做最小版。
6. **ADR 0301 规则手册先读生产用量。** 先读生产上规则的用量，用得少再出简化方案给 Andy；这一步本身不需要 Andy 再定。
7. **ADR 0320 任务树、0313 Code Mode、0322 撤回不再加功能。** 先查模型为什么不用它们（前提 1），查清前这三份不加新功能。

<a id="implementation-map"></a>

## 实现对照

按 ADR 0349，没做的到期日是同意那天（2026-12-21）加 14 天。

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | 决定写进 [ADR 0285](0285-one-main-thread-subthreads-and-one-inbox.md#spend-send-delete) 第 7 条并做完（PR 1510）：`packages/application/test/policy-fact-registry.unit.test.ts`「[ADR-0285] never lets a step that may spend, send or change something outside go ahead on its own, whether or not outside content was read and even when the owner asked for it」 | |
| 2 | 已做 | `packages/platform-node/test/startup-configuration.unit.test.ts`「refuses the removed process sandbox configuration」；不再出现「runInSrtEnvironment、taskEnvironments」 | |
| 3 | 已做 | 不再出现「capability.reactivate」；0254 原文同一个改动删掉 | |
| 4 | 已做 | `test/integration/proactive-insight-status.test.ts`「undoing a finished reminder reopens it」；旧反馈的表 `decision_signals` 已由迁移 `20261223100340_drop_retired_tables` 删掉；不再出现「ProductionObservation、LedgerObservationPort、recordDecisionSignal、WebPushReaction、buildReport」。`web_push_feedback` 表苹果推送仍在写，留着 | |
| 5 | 已做 | 本 ADR 同一个提交改了 0319 原文；0341 的回顾工具：`test/integration/inbox-main-thread.test.ts`「[ADR-0341] wakes her in the main conversation when a review she set comes due, with what to look at, why and the owner's rules, as a run the owner did not start」 | |
| 6 | 已做 | 生产读数和简化方案写成 [ADR 0374](0374-standing-requests-are-memories-and-only-permissions-and-quiet-hours-stay-program-rules.md)，Andy 2026-12-22 同意；方案的同意记录由 `npm run check:adr-approval` 核对 | |
| 7 | 已做 | 原因查清：生产上没有出现需要拆开做的活。改法写进 [ADR 0369](0369-long-jobs-move-to-one-background-layer-with-the-whole-conversation.md)，撤回按钮的缺陷写在 [ADR 0322](0322-one-list-of-what-himawari-did-and-how-to-undo.md)；同意记录由 `npm run check:adr-approval` 核对 | |

<a id="consequences"></a>

## 后果

- 0285、0298、0302、0319、0301、0320、0313、0322 里被改的句子换成一句指向本 ADR 的话；0254 在删命令的那个改动里整份删除。
- 只为旧进程沙箱存在的检查，随 [PR 1520](https://github.com/sixianli/himawari-agent/pull/1520) 一起删了，不留没人用的检查。
- 0320、0313、0322 暂停加功能，不等于删掉：查出原因后如果要删或改，另写 ADR 给 Andy 定。
