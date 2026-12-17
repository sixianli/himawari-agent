---
status: active
document_type: adr
decision_status: proposed
implementation: not_started
supersedes: ""
superseded_by: ""
amends: "docs/adr/0337-one-rounds-page-lists-everything-the-task-did.md"
date: "2026-12-17"
covers: "apps/agent-service/src/production-thread-titles.ts, apps/agent-service/src/production-run-composition.ts, packages/application/src/ports/model-budget.ts, packages/persistence-sqlite/src/sqlite-model-budget-operations.ts, packages/persistence-sqlite/src/sqlite-subthread-operations.ts, scripts/operations/production-ops.sh"
verified_at: "e03a8ad6751f13ddcfa56348079cc350039604d3"
---

# ADR 0342：旧的各轮由一个单独的后台任务补标题，不再借用某一轮的执行权

<a id="contents"></a>

## 阅读导航

- [两个问题的回答](#answers)
- [前提](#premises)
- [根因](#root-cause)
- [决定](#decision)
- [放弃的做法](#options)
- [后果](#consequences)

本文的“轮”是主对话里的一次运行：你发一句话起一轮，外来的事（新邮件等）进收件箱也起一轮。“执行权”是一轮运行在跑的时候持有的那份租约（程序里叫 execution lease），这一轮结束就交还。“预算账户”是每次模型调用记账挂的对象（程序里叫 budget account），记账时会核对这个对象还有没有效。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。** 给已有内容补数据（回填）这类活，成熟做法是交给一个独立的后台任务：它有自己的状态和认领，跟哪一次用户请求的生死无关；失败了按退避时间重试，服务重启后接着做。Temporal 的重试默认两次之间从 1 秒起按 2 倍拉长、最长 100 秒（<https://docs.temporal.io/encyclopedia/retry-policies>）。本项目的记忆整理也是这样：它不借用某一轮的执行权，用自己的批次记录和预算账户（前提 5）。ChatGPT 和 Claude 的对话标题都是在后台生成的，用户看到的是对话先显示开头几个字，过一会儿换成短标题；它们怎么给老对话补标题，官方没有公开说明（未找到一手来源）。本方案下你看到的：上线后几分钟内，任务列表里旧的各轮从原话开头陆续换成短标题；模型连不上时，等模型恢复后自己接着补，不用你做什么。

**根因还是表面。** 根因。补旧标题的循环挂在某一轮的执行权上，这一轮一结束，后面的调用就全被拒绝。只把“每轮补几条”调大是表面修补：外来事件轮通常 5 秒就结束，能补几条取决于这一轮跑多久。

<a id="premises"></a>

## 前提

代码在 main `e03a8ad67` 上核过。生产数据来自只读运维查询（GitHub Actions 的 Production ops 工作流），只看条数、时间和错误码。

1. [ADR 0337](0337-one-rounds-page-lists-everything-the-task-did.md) 决定 6 原话：“服务器复用上面那条新对话标题的路（同一个提示词、同一个解析、同一个后台预算账户、同样失败时退回原话开头）……已有的各轮上线后补生成一次。”
2. 给标题调模型时，记账挂在这一轮的执行权上：`apps/agent-service/src/production-run-composition.ts` 第 265–267 行 `admission` 在 `!scope.executionLease` 时返回空；第 601–607 行标题调用 `await admission(request)`，`budgetAccount: "thread-title"`。`thread-title` 账户的父对象就是这一轮（`packages/application/src/ports/model-budget.ts` 第 14 行 `{ readonly kind: "thread-title"; readonly runId: RunId }`）。
3. 补旧轮的循环在 `apps/agent-service/src/production-thread-titles.ts` 的 `#titleRounds`。它用触发它的那一轮的请求，每次取 20 条还没起标题的轮，从最新的往前一条一条调模型。某一条失败、而且不是这一轮自己时，就 `return` 停下（第 137–141 行）。
4. 生产读回（12-17）：
   - 运维 task-tree 运行 50042428215：`OPS_TREE_ROUND_TITLES` 显示主对话 267 轮里只有 1 轮有标题，写于 09:55:05Z。
   - 运维 run-timeline 运行 50043463000：09:54:58Z 和 11:36:02Z 两次都是外来事件轮，各跑了约 5 秒（`total_ms` 5170 和 4797），各有 1 次 `thread-title` 调用成功。
   - 运维 diagnose 运行 50044028037：11:36:08.140Z 有 `thread-title.failed`，错误码 `PORT_CONFLICT`，原因“Run execution lease is not held”。这时这一轮已经在 11:36:07 结束。
5. 记忆整理不借用某一轮：它用自己的批次记录，按批次认领来记账（`apps/agent-service/src/production-memory-batch-admission.ts` 第 27–63 行，父对象 `kind: "memory-batch"`）。预算账户的父对象现有 5 种：run、thread-title、occurrence、memory-projection、memory-batch（`packages/application/src/ports/model-budget.ts` 第 12–17 行）。
6. 每一轮自己的标题（你刚发的那句话）在这一轮里生成，生产上成功了（前提 4 的两次调用）。这条路不用改。
7. 同一天 12:21 JST 起，记忆整理调 Claude 被上游以“reasoning_effort: Extra inputs are not permitted”拒绝（运维 diagnose 运行 49990101191 的 Magpie 日志）。起标题的调用这时是成功的（前提 4）。不过模型连不上这种情况，补标题同样会碰到。

<a id="root-cause"></a>

## 根因

ADR 0337 决定 6 要求补旧标题“复用同一个后台预算账户”，而这个账户是绑在某一轮上的（前提 2）。补旧轮的循环是在某一轮里启动的，用的也是这一轮的执行权。这一轮结束、交还执行权以后，循环的下一次调用就被记账拒绝（前提 4）。外来事件轮一般 5 秒左右就结束，所以每轮最多补上 1 条。循环一失败就停（前提 3），下一轮再从头补 1 条。按这个速度，267 轮要等主对话再跑 267 轮。

<a id="decision"></a>

## 决定

1. **补旧标题改成一个单独的后台任务。** 新加一张表：一个主对话一行，记状态（等着、在做、做完、暂停）、谁认领了、试了几次、下次什么时候试。服务启动后检查一次，主对话每起一轮也检查一次。有还没起标题的轮，就认领这个任务，从最新的往前补，一轮调一次模型，直到补完。它跟任何一轮的执行权无关，这一轮结束了也照样做下去。
2. **单独记账。** 预算账户加第 6 种父对象“补标题任务”，跟记忆整理批次一样：记账时核对任务还被这个服务认领着，不占任何一轮的额度。每次调用用的提示词、解析和数据分级，跟每轮自己的标题一样。
3. **失败就停下、等一会儿再试，不拿原话顶替。** 一次调用失败，这个任务就停下来，记下错误码，等 1 分钟、5 分钟、30 分钟、2 小时（之后一直按 2 小时）再接着补。在补上之前，App 本来就显示原话开头。服务重启后从还没补的那一轮接着做。
4. **每一轮自己的标题不变。** 你发一句话，这一轮里给这句话起标题，仍记在 `thread-title` 账户；失败就退回原话开头。补旧标题的循环从 `#titleRounds` 里拿掉，这一轮只给自己起标题。
5. **能读回。** 运维 task-tree 的 `OPS_TREE_ROUND_TITLES` 加上这个任务的状态、试的次数、最后一次的错误码和下次时间。
6. **门槛。** 加一个集成测试，用真实组装的服务（不用假的模型准入）：先存 30 轮没有标题的旧轮，再跑一次 5 秒内结束的外来事件轮，断言 30 轮最后全部有标题；再断言模型拒绝时任务停下、记下下次时间，模型恢复后补完。这个测试要先在现在的代码上失败（复现前提 4），换成新做法后才通过。这次算事故，按事故规则取号记清单。

<a id="options"></a>

## 放弃的做法

- **让这一轮等补完标题再结束。** 267 次调用要几分钟，这期间主对话下一句话要排队等。违反“主对话绝不能卡住”（ADR 0285）。
- **一次调用给 20 轮一起起标题，仍挂在这一轮上。** 外来事件轮 5 秒就结束，还是可能补不完；而且要改提示词和解析，旧标题和新标题会出自两种问法。
- **只把失败后的 `return` 改成接着补下一条。** 执行权已经交还，后面每一条都会被拒绝，补不上。

<a id="consequences"></a>

## 后果

- 上线后，大约 267 次后台调用（每次输入约 300 个 token，输出约 20 个），走生产的 Magpie 套餐，不额外花钱。
- 多一张表、一种预算账户父对象。要新加一个迁移，按“数据库迁移”指令做。
- ADR 0337 决定 6 里“同一个后台预算账户”只对每一轮自己的标题成立；补旧标题改用本文决定 2。
