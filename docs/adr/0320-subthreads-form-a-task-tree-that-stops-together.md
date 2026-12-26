---
status: active
document_type: adr
decision_status: accepted
supersedes: ""
superseded_by: ""
amends: "docs/adr/0285-one-main-thread-subthreads-and-one-inbox.md"
date: "2026-12-03"
covers: "apps/agent-service/src/production-subthreads.ts, packages/application/src/ports/subthreads.ts, packages/persistence-sqlite/src/sqlite-subthread-operations.ts, packages/gateway-contracts/src/thread-contracts-v3.ts"
verified_at: "d7f08f89489608346265a56f7182d4ad0e90dfb8"
---

# ADR 0320：子线程组成一棵任务树，最多三层，整棵树共用预算、一起停

<a id="contents"></a>

## 阅读导航

- [背景](#context)
- [决定](#decision)
- [实现对照](#implementation-map)
- [没有选的做法](#options)
- [后果](#consequences)
- [参考](#links)

<a id="context"></a>

## 背景

[PRD](../prd-v0.4.md#conversation) 要求：子线程最多再开一层子线程，算上主对话最多三层，层数可改；一整棵任务树共用一笔费用预算；停一个任务时它下面全部一起停，正在调的工具中断、还在等同意的请求撤回，停完说清哪些撤不回；也可以只停其中一个子线程；主任务结束而子线程还在跑时测试报错。

现有代码只认一层（main 上 d7f08f89 核过）：

- 只有主对话能开子线程，`production-subthreads.ts` 的 `run()` 在对话不是主对话时直接拒绝。
- 预算按每个子线程各算，默认值 `DEFAULT_SUBTHREAD_BUDGET_MICROS` 写死为 0.5 美元。
- 停子线程只能由主对话里的模型调用 `subthread_stop`，它取消那个子线程的运行和定时任务；取消运行时没有撤回同意卡片的代码，App 里也没有停的按钮。
- 没有检查游离子线程的程序。

对标（2026-12-02 查）：Claude Code 允许子代理再开子代理，默认主对话下面最多 3 层，到上限时不给子代理开子代理的工具，后台子代理可以单独停（[子代理文档](https://code.claude.com/docs/en/sub-agents)）。OpenAI Codex 限制同时开着的子线程数，子线程的批准请求会冒到主界面并标明来自哪个子线程（[子代理文档](https://learn.chatgpt.com/docs/agent-configuration/subagents)）。Google ADK 用一个取消信号传遍整次运行，子代理、模型请求、正在调的工具一起中断，已经提交的事件保留（[取消运行](https://adk.dev/runtime/cancel/)）。三家都没有整棵树共用的费用预算，这一条是本项目按 ADR 0285 的花钱原则加的。

<a id="decision"></a>

## 决定

2026-12-21 起：查清模型为什么几乎不用子任务之前，本 ADR 不再加功能（[ADR 0364](0364-adjust-seven-accepted-decisions-after-the-december-review.md) 决定 7）。

1. **任务树。** 每个子线程记下上级、所属的树、所在层数（主对话 0 层）。上级可以是子线程。结果只交给直接上级，主对话只看到第 1 层交回的结果。
2. **层数是设置，两道拦。** 默认 3 层（含主对话），主人在设置里可改，程序每次开子线程时读当前值。新线程在最后一层时，开它时就不给它开子线程的工具；模型仍然调用时，程序按层数拒绝。一个线程的工具在开出来时定好、之后不变（[ADR 0303](0303-what-the-model-is-sent.md)），改层数只影响之后新开的线程。写代码的项目例外，固定四层，不看这个设置（[ADR 0414](0414-one-coordinator-runs-a-whole-project-until-the-final-check.md) 决定 13）。
3. **拆不拆交给模型。** 不设关键词或固定门槛（[ADR 0249](0249-the-model-judges-meaning-where-word-lists-guessed-it.md)）。提示词照 Anthropic 多代理研究系统的写法：简单的自己做，做到一半发现量大再开子线程，已做完的写进任务说明。对不对由拆任务评测来量。
4. **整棵树一起停。** App 里的停止、主人在聊天里说停、上级调用停子线程，都走同一个程序：先在一次数据库事务里把这个节点和它下面全部标成已停，之后它们不能再开运行或子线程；再取消这些节点未结束的运行（现有中断信号会中断模型请求和接了这个信号的工具；没接信号的工具会跑完，结果丢弃，并在报告里照实列出）；撤回这些运行还在等同意的卡片；取消定时任务；最后从工具调用记录里列出已经做完、对外有影响的动作，由主对话告诉主人停了什么、哪些撤不回。只停一个子线程时，同级照常跑，上级收到“已停”通知后自己决定。
5. **聊天里的“停止回复”只停主对话正在说的那句**，不连带后台子线程（Andy 2026-12-03 定）。
6. **整棵树共用预算。** 每棵树一笔总预算，开第 1 层子线程时定，默认 1 美元，主人在设置里可改（Andy 2026-12-03 定）。开下一层时可以给它划一个不超过上级余额的上限，只是限制那一支、不预先扣钱，上级余额为零就拒绝；花费按整棵树所有运行加总，总额只有一个；花到上限时整棵树停下，沿用现有超预算流程。全产品的花费上限照旧。
7. **不许游离。** 同时在跑的子线程数仍受现有运行位限制，本 ADR 不另加数量上限。游离指：一个节点已经结束（交回结果或已停），它下面还有没结束的节点或在跑的运行。交回结果时下面还有子线程没结束就拒绝，上级要么等它们，要么停掉它们（下面的子线程在等主人同意时，上级会一直等，界面显示“等你同意”）；已结束的线程不再排新运行；每个子线程集成测试结束时检查全库没有游离节点，有就失败；服务启动和定时巡检也查，生产上查到就停掉并记日志。
8. **界面。** 在“后台在办”上加一层层点开：任务列表；点开看子线程和孙线程（缩进），各自第几步、什么状态；再点开看每一步（任务列表和每一轮页面的具体做法见 [ADR 0337](0337-one-rounds-page-lists-everything-the-task-did.md)）。任务和子线程都可以左滑停止。子线程和孙线程发出的同意卡片写明来自哪个任务、哪个子线程（Codex 的做法）。数据接口在现有后台在办快照里给每个子线程加上级和层数两个字段，不另开接口。
9. **给评测的只读汇总。** 输入一次主对话运行的编号，返回这棵树的汇总，版本号 himawari-task-tree-summary.v1：每个子线程一行（编号、上级、层数、任务原文、结果原文、状态），开了几个、到第几层、超层被拦几次、第一次拆之前主对话调了几次工具和上下文多大、上下文涨了多少、主对话和子线程各花多少、叫停后游离个数和停下用了多少毫秒。token 数取服务方返回的用量，函数只读数据库、不调模型、同样输入同样输出。字段已和评测体系线程对齐。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/integration/subthreads.test.ts`「[ADR-0320] lets a subthread open one below it, recording its parent, root, layer and the layers allowed then」；`test/integration/subthreads.test.ts`「[ADR-0320] sends what a lower subthread says and returns to the subthread above it, not to the main conversation」 | |
| 2 | 已做 | `test/integration/subthreads.test.ts`「[ADR-0320] reads the number of layers from the setting: two layers is today's one-level behaviour」；`test/integration/subthreads.test.ts`「REVERSE: refuses a subthread on the last layer, and one that names owner messages, and opens nothing」 | |
| 3 | 已做 | `test/integration/subthreads.test.ts`「[ADR-0369] tells the main conversation to split by how big each part is, not by how many things were asked, and never asks it for message ids it cannot see」；`npm run check:eval-suites` | |
| 4 | 已做 | `test/integration/subthreads.test.ts`「[ADR-0320] stops a subthread together with everything below it and lists what can't be undone」；`test/integration/subthreads.test.ts`「[ADR-0320] the owner stops a whole task from the App: every subthread of that matter stops and the main conversation is told」；`test/integration/subthreads.test.ts`「[ADR-0320] stopping a subthread withdraws the approval card its run was waiting on」；`test/integration/subthreads.test.ts`「[ADR-0322] stopping a task tree cancels what is still waiting to be sent and says which done actions can be undone」 | |
| 5 | 已做 | `test/integration/subthreads.test.ts`「[ADR-0320] stopping the main conversation's own answer leaves its subthread working」 | |
| 6 | 已做 | `test/integration/subthreads.test.ts`「[ADR-0320] sets one budget for the whole task when the first layer opens, read from the owner's setting each time」；`test/integration/subthreads.test.ts`「[ADR-0320] counts what lower subthreads spend against the task's one budget and pauses the whole task when it is reached」；`test/integration/subthreads.test.ts`「[ADR-0320] gives a lower subthread only a cap carved from what its parent has left, without taking the money up front」 | |
| 7 | 已做 | `test/integration/subthreads.test.ts`「[ADR-0320] refuses to hand a result up while a subthread below is still going, and takes it once that one is stopped」；`test/integration/subthreads.test.ts`「[ADR-0320] finds subthreads left going under a finished one and stops them, and the patrol leaves a healthy tree alone」 | |
| 8 | 已做 | `test/integration/subthreads.test.ts`「[ADR-0320] gives the App one main conversation round's task tree in the background work row shape, even after it finished」；`test/integration/subthreads.test.ts`「[ADR-0320] lists lower subthreads under their parent with their layer, and marks every layer above one that waits for the owner」；`test/integration/subthreads.test.ts`「[ADR-0320] the owner stops one subthread from the App: everything below it stops, its parent is told and carries on」 | |
| 9 | 已做 | `test/integration/subthreads.test.ts`「[ADR-0320] sums up one main conversation run's task tree for evals from the database alone」 | |

<a id="options"></a>

## 没有选的做法

- **在现有一层结构上逐条补特例**（停的时候顺手找孙线程、预算另开一张表加总）：每一条都要单独找“下面还有谁”，漏一处就留下游离线程。改成树以后，停、算钱、查游离都是对同一棵树的一次查询。
- **程序按工具调用次数或上下文大小强制拆**：会把“要不要拆”变成写死的门槛，违反 ADR 0249；拆得对不对交给评测发现。
- **按每个子线程各自预算再加一个总上限**：两套数字主人要分别理解，Claude Code、Codex、ADK 也都没有这种叠法。

<a id="consequences"></a>

## 后果

- 数据库要加迁移：子线程的上级允许是子线程，并加所属树和层数，号用 `npm run migration:new` 生成。
- 子线程能拿到开、发消息、停、查看子线程的工具（最后一层除外），这些工具改动的是发给模型的工具定义，按 [ADR 0303](0303-what-the-model-is-sent.md) 只在新开线程时定。
- 停止时撤回同意卡片是新行为，开工第一步先写测试复现现在不撤回的问题。
- 改动都在 `ci/core-areas.json` 列出的核心目录里，每个 PR 写“安全依据”并点名会跑的测试。
- 编码分 5 个 PR：任务树和层数拦截；整棵树一起停；共用预算和游离检查；界面；评测汇总函数。
- 完成后去掉本文件的 `implementation: in_progress`，并把 [ADR 0285](0285-one-main-thread-subthreads-and-one-inbox.md) 里被本 ADR 改掉的那句核对一遍。

<a id="links"></a>

## 参考

- [PRD「对话」](../prd-v0.4.md#conversation)
- [ADR 0285](0285-one-main-thread-subthreads-and-one-inbox.md)
- [方案文档（项目内，含对标表）](https://claude.ai/artifact/ManpAaRSV4dKebXk9ftaZw)
- [Anthropic：多代理研究系统](https://www.anthropic.com/engineering/multi-agent-research-system)

[↑ 回到阅读导航](#contents)
