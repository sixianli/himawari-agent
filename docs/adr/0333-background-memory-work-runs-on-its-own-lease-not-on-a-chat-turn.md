---
status: active
document_type: adr
decision_status: accepted
approved_version: "09b77dca2a8b"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrUV56SDWaum7JetNmg7Gghf"
approved_at: "2026-12-14T03:55:07Z"
approved_choice: "同意(版本 09b77dca2a8b)"
implementation: implemented
supersedes: ""
superseded_by: ""
date: "2026-12-14"
covers: "apps/agent-service/src/production-memory-background.ts, apps/agent-service/src/production-memory-background-status.ts, apps/agent-service/src/production-memory-batch-admission.ts, scripts/check-background-memory-budget.mjs, apps/agent-service/src/production-memory-cascade.ts, apps/agent-service/src/production-memory-dream.ts, apps/agent-service/src/production-memory-episodes.ts, apps/agent-service/src/production-titled-runtime.ts, apps/agent-service/src/production-run-composition.ts, packages/persistence-sqlite/src/sqlite-memory-change-batch-operations.ts, packages/persistence-sqlite/src/sqlite-model-budget-operations.ts"
verified_at: "f02b01194e615a77c1cdf5a8044a26edaea17193"
---

# ADR 0333：后台记忆工作有自己的执行权，不再搭一轮对话的车

<a id="contents"></a>

## 阅读导航

- [两个问题的回答](#answers)
- [前提](#premises)
- [决定](#decision)
- [实现对照](#implementation-map)
- [上线顺序](#delivery-order)
- [放弃的做法](#options)
- [后果](#consequences)

<a id="answers"></a>

## 两个问题的回答

**大厂遇到同样情况怎么做、用户看到什么。**

- **LangChain 的 LangMem（开源的 agent 记忆库）。** 记忆整理是对话之外的后台任务：`ReflectionExecutor` 在对话之后延迟一段时间再处理，新消息来了就取消重排，官方建议生产上延迟 30 到 60 分钟（<https://langchain-ai.github.io/langmem/guides/delayed_processing>）；后台记忆“subconsciously”抽取，agent 照常继续（<https://langchain-ai.github.io/langmem/background_quickstart>）。它的本地执行器把待办放在内存里，重启就丢，社区帖子专门讨论过怎么补（<https://forum.langchain.com/t/discussion-a-recovery-mechanism-for-langmems-localreflectionexecutor-to-survive-application-restarts/1588>），所以我们要的是存在库里、重启接着做的版本。
- **Temporal（成熟的持久任务引擎）。** 后台任务有自己的租约和心跳，执行它的进程没了心跳就算这次失败，按重试策略在别的进程上再跑，重试能读到上次心跳留下的进度（<https://docs.temporal.io/develop/typescript/activities/timeouts>）。它社区里有人踩过“上线换进程也被算成一次重试、三次后整个任务失败”（<https://community.temporal.io/t/retry-policy-for-activity-failed-due-to-worker-deployments/19301>），所以换进程打断的那次不能算次数。
- **用户看到什么。** 改了一条记忆，相关的记忆过一会儿就跟着改好，不需要再说一句话去“推”它；上线、重启都不会让它失败或卡住。

**这是根因还是表面修补。** 根因。出错的不是某个数字或时机，而是“后台记忆工作的模型调用挂在一轮对话的预算账户和执行权上”这个做法：一轮对话几秒就结束，后台工作要的时间不受它控制，只要一遍里有第二次模型调用就会和它赛跑。只在级联里多加一次“这轮还在吗”的判断、或者把被拒改成静默跳过，是表面修补，见[放弃的做法](#options)。

<a id="premises"></a>

## 前提

1. 生产实测（production-ops diagnose 运行 49206814432）：`cascade:17` 状态 `failed`、`attempts` 1、`charged_attempts` 0、错误码 `PORT_CONFLICT`，开始 2026-12-14T03:28:48.959Z，结束 03:28:49.000Z；级联请求 14 条已做、3 条待做，全部是 02:44 那一次改动排的。
2. 生产实测（run-timeline 运行 49207279872）：触发它的那一轮 `run:bf82189e…` 03:28:39.205Z 开始，第 9063 毫秒 `runtime.completed`，这一轮里已有 4 次 `memory-consolidation` 调用；`cascade:17` 在这一轮结束约 0.7 秒后才去申请模型调用。
3. 后台记忆工作的模型调用记在这一轮的账户下：`apps/agent-service/src/production-run-composition.ts` 第 667–672 行 `const gate = await admission(request)` 和 `budgetAccount: "thread-title"`。
4. 准入要求这一轮还在跑：`packages/persistence-sqlite/src/sqlite-model-budget-operations.ts` 第 1022 行 `"Run is not execution-eligible for a new model allocation"`（错误码 `PORT_CONFLICT`）。
5. 这一轮只等后台工作的“第一次准入”就结束：`apps/agent-service/src/production-titled-runtime.ts` 第 48 行起动级联，第 53–57 行到 `runtime.completed` 等的只是 [memoryAdmission](https://github.com/sixianli/himawari-agent/blob/f02b01194e615a77c1cdf5a8044a26edaea17193/apps/agent-service/src/production-titled-runtime.ts#L53-L57)；级联一遍最多做 `requestsPerPass` 条（`apps/agent-service/src/production-memory-cascade.ts` 第 365 行逐条做），片段总结一遍做多段（`apps/agent-service/src/production-memory-episodes.ts` 第 132 行），做梦同样从 `start(request)` 起。
6. 一条失败就停下这一遍，剩下的等下一轮对话（`apps/agent-service/src/production-memory-cascade.ts` 第 443 行 `throw error`），没花钱的失败还会让级联 10 分钟内都不再试（第 51 行 [REFUSED_RETRY_INTERVAL_MS](https://github.com/sixianli/himawari-agent/blob/f02b01194e615a77c1cdf5a8044a26edaea17193/apps/agent-service/src/production-memory-cascade.ts#L51)）。所以 Andy 不说话，待做的级联就一直不动。
7. 进程被停时正在跑的批次留在 `running`，下次 `begin` 把它算作一次花了钱的尝试（`packages/persistence-sqlite/src/sqlite-memory-change-batch-operations.ts` 第 317 行 `charged_attempts = min(charged_attempts + 1, 100)`），换进程打断三次就会被放弃。
8. 已有先例：找记忆的向量请求用自己的执行权准入，不挂在对话上（`apps/agent-service/src/production-run-memory.ts` 第 195 行 `kind: "memory-projection"`，按任务的认领人、尝试次数和认领到期时间核对）。

<a id="decision"></a>

## 决定

1. **后台记忆工作是存在库里的任务，各自认领。** 级联、做梦、片段总结每一份工作（级联和做梦是一个批次，片段总结是一段）由服务里一个后台工作者认领，记下认领人和认领到期时间，干活时续期。模型调用用新的预算父级 memory-batch，准入时核对“这份工作仍由我认领、没过期”，和找记忆的向量请求同一种做法；不再引用任何一轮对话。每份工作一个预算账户，分级记见过的最高级（沿用 I-94 的规则）。
2. **什么时候做。** 记忆一改（排了级联请求）、一段对话够整理、服务启动、上次失败的退避时间到了，后台工作者就醒来去做；不再等 Andy 发下一条消息。轮次只负责“排上”，不负责“做”。
3. **失败和重试。** 没花钱的失败（准入被拒、网关断线、进程要停）不算次数，按退避间隔再试，间隔从 1 分钟起每次翻倍、最长 1 小时，参数放在配置里；花了钱的失败照旧满 3 次才放弃或对半拆（ADR 0318、I-261212-hijf 的规则不变）。一遍里某条失败不挡后面的条。
4. **上线换进程。** 收到停止时不再认领新工作，手上这份在停服等待时间内做完就交，做不完就留着；新进程启动后，认领到期的工作自动接着做。模型已经回了内容的，用存下的输出接着落库（现有 `output_ref`），不重新调用；这种被打断的那次不算花钱的尝试。
5. **删掉过时的部分。** 轮次里起动级联、做梦、片段总结和为它们等准入的那段（`production-titled-runtime.ts` 里的 `memoryAdmission`），级联的 10 分钟冷却，后台记忆工作挂在这一轮账户上的路径。标题仍随这一轮生成，不在本 ADR 范围。
6. **门槛。** 用真实 SQLite 和真实准入的集成测试：一轮对话结束后还有 3 条待做级联，全部做完（旧代码上第二条以 `PORT_CONFLICT` 失败，用这次的生产时序复现）；做到一半停掉服务、换一个进程，接着做完，花钱次数不涨；反向：认领过期的旧进程再申请模型调用被拒。另在 `npm run check` 加一步：后台记忆工作的源码不许再用这一轮的准入（`admission(request)`）。事故 I-261214-dt9k 以这道门槛关闭。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/integration/memory-cascade.test.ts`「[I-261214-dt9k] follows every cascade still pending after the turn that asked for it has ended, each charged to its own claimed batch」；`npm run check:background-memory-budget` | |
| 2 | 已做 | `apps/agent-service/test/production-titled-runtime.unit.test.ts`「wakes background memory work even when the Run throws」；`test/integration/memory-dream.test.ts`「dreams once a night, again only when enough new owner messages piled up, and not while memory is paused」 | |
| 3 | 已做 | `test/integration/memory-cascade.test.ts`「keeps a cascade pending through refused model calls without counting them, and follows it once the model answers」；`test/integration/memory-cascade.test.ts`「skips a cascade only after three tries the model was paid for」 | |
| 4 | 已做 | `test/integration/memory-cascade.test.ts`「[I-261214-dt9k] finishes a cascade a stopped service left running without counting the interruption, and the old holder can no longer spend on it」 | |
| 5 | 已做 | 不再出现「memoryAdmission」 | |
| 6 | 已做 | `test/integration/memory-cascade.test.ts`「[I-261214-dt9k] follows every cascade still pending after the turn that asked for it has ended, each charged to its own claimed batch」；`test/tooling/background-memory-budget.test.mjs`「[I-261214-dt9k] 拦下 cascade:17 那种写法：级联借那一轮对话的预算、对话一结束就被拒」 | |

<a id="delivery-order"></a>

## 上线顺序

1. 一个 PR：库里加认领字段（迁移）、预算父级 memory-batch、后台工作者、三类工作改走它、删轮次里的起动代码、门槛测试和检查。
2. 合并后自动上线；新进程启动就会接着做现在待做的 3 条级联（含 `cascade:17`），用 production-ops diagnose 读回它们变成已做、没有新的失败批次。

<a id="options"></a>

## 放弃的做法

- **每条级联前先问“这一轮还在不在”，不在就停。** 判断和申请之间仍有空隙，照样会撞；而且待做的工作还是只能等 Andy 下一句话才动。
- **让这一轮等后台工作全部做完再结束。** 一次级联最长 5 分钟（`requestTimeoutMs`），Andy 会看到回答写完了却一直“在想”。
- **把这次的 `PORT_CONFLICT` 当成没事、静默跳过。** 不报错了，但工作照样没做，只是看不见。

<a id="consequences"></a>

## 后果

- 记忆的连带修改在改完后很快完成，和有没有下一轮对话无关；上线、重启不再让它失败或被算成一次失败。
- 后台模型调用不再和主对话共用一轮的账户，开发者页和花费记录里按“记忆后台”单独计；总花费不变（同样的调用次数）。
- 多了一个常驻的后台工作者，要在服务健康状态里显示它在不在跑、有没有积压。

<a id="implementation-notes"></a>

## 实现记录

照“决定”一节做，下面几处是实现时定的细节，和决定的文字不完全一样，写在这里不改决定一节：

- **认领人就是正在跑的那次启动。** 决定第 1 条写“认领到期时间、干活时续期”。实现里认领人记的是服务的启动编号（`memory_change_batches.claimed_by`）：一个库同一时刻只有一个服务能写（[ADR 0448](0448-one-machine-one-lock-decides-who-writes.md)）；准入时要求批次在跑、认领人等于这次申请的认领人（`sqlite-model-budget-operations.ts` 的 memory-batch 分支），否则以 `PORT_CONFLICT` “Memory batch is not claimed by this service”拒绝。换进程后启动编号换了，新进程开始这份工作时改写认领人；所以不另记到期时间、也不用续期。
- **什么时候醒。** 后台工作（`production-memory-background.ts`）在服务启动、每轮对话结束（`production-titled-runtime.ts` 结束时叫醒）、失败退避到期和定时检查时跑一遍。从记忆页或导入改的记忆不经过对话，由定时检查接上，默认最多晚 1 分钟；检查间隔、首次退避、最长退避在配置 `memory.background`（`checkEveryMs`、`firstRetryMs`、`longestRetryMs`）里，默认 1 分钟、1 分钟、1 小时。
- **没有对话时用哪个模型。** 有最近一轮对话就记在它名下（批次的 `sourceRunId` 指向它）；服务刚启动还没有对话时，用主人选的聊天模型，没选就用主模型。
- **后台的向量请求只走本地免费模型。** 级联、做梦、片段总结找相关记忆时的向量请求改走维护通道（`embedForMaintenance`），不再记在某一轮对话的账上。维护通道只接受免费的本地向量模型；配置成收费向量模型时这些请求会被拒、按退避重试。生产用的是本地模型。
- **片段总结也记成批次**（种类 `episode`，编号 `episode:<对话>:<起>:<止>`），用来认领和记账；不在记忆页和对话里显示。片段总结失败不会放弃，按退避一直重试，和改之前一样。
- **预算账户表不加列。** `model_budget_accounts` 是上线时逐行核对历史的表（`scripts/delivery-mode/make-packet.py` 的 `preserved_tables`），加列会让上线前后的核对对不上。所以 memory-batch 账户不另设批次编号列，批次编号只放在账户编号里（`memory-batch:<批次>`，表的约束检查前缀）；迁移 `20261214040056_memory_batch_budget.sql` 用“整表存到临时表、重建、原样插回”的方式只放宽两条约束，并登记在 `ROW_PRESERVING_REBUILDS`，出包时核对迁移文字一字不差。代价是账户不再用外键连到批次：批次只会随主人一起删，账户本来就随主人删。
- **停服。** 收到停止就不再开始新的一遍；手上这一遍最多等停服等待时间（`deadlines.providerRequestMs` 加 30 秒），等不完就留给下一个进程，这次不算花钱的尝试。
- **健康显示（第二个 PR）。** “后果”一节说的“在服务健康状态里显示后台记忆工作在不在跑、有没有积压”照 Andy 2026-12-14 同意的原型（https://claude.ai/artifact/PxT5DePGgkdCN5mnTgGmvV ，版本 1797225906-e295）做：服务器自检多一项可选的 `memory-background`，`server.status.snapshot` 多一个 `memoryBackground` 详情（`production-memory-background-status.ts` 的 `MemoryBackgroundMonitor` 算）。积压条数和最早时间每次现查：连带修改数库里没做完的请求，片段总结用和真做时同一段判断（`MemoryEpisodeService.dueBacklog`），做梦用和真做时同一段判断（`ProductionMemoryDream.backlog`）；重试来自后台工作者的退避记录（原因码、是否花了钱、下次时间）；最近 24 小时做完和放弃的批数来自批次表。变黄：排上超过 `lateAfterChecks` 个检查间隔还没开始、在等重试、或 24 小时内有放弃；变红：服务开着但超过同样的时间没检查过一次（刚启动时从启动算起），这时推送提醒一次，恢复后再推一次。检查间隔和变黄的门槛都读配置 `memory.background`（新加 `lateAfterChecks`，默认 2）。iPhone 和 Mac 的服务器状态页“服务”里多一行“记忆后台整理”，点进去是详情页。
