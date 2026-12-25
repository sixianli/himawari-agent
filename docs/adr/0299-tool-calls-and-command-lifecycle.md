---
status: active
document_type: adr
decision_status: accepted
supersedes: "https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0071-replaceable-web-search-and-fetch-providers.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0121-web-search-on-by-default-bound-to-search-services-only.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0085-remove-per-turn-system-gaps.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0023-durable-hitl-execution.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0035-tool-deadline-continues-run.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0040-background-output-closed-after-bash-returns.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0053-workspace-auto-approval-like-codex.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0077-workspace-risk-by-operation.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0078-authority-check-once-then-version-compare.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0079-parallel-read-only-tools-and-host-web-tools.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0097-bash-writes-workspace-with-change-ledger.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0098-move-long-bash-commands-to-background.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0119-conversation-speed-prewarm-on-tool-call-and-embedding-retry.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0125-streamed-tool-call-recorded-as-progress-not-snapshots.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0127-settle-unknown-result-run-once-resources-released.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0139-prewarmed-environment-outlives-background-commands.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0140-settle-early-only-without-recoverable-result.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0141-tolerate-transient-broker-errors-while-polling-a-running-command.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0144-log-commands-silent-for-30-seconds-without-stopping-them.md"
superseded_by: ""
date: "2026-11-26"
covers: "apps/agent-service/src/production-background-commands.ts, apps/agent-service/src/production-background-runs.ts, apps/agent-service/src/production-payload-broker-handler.ts, apps/agent-service/src/production-tool-call-prewarm.ts, apps/agent-service/src/production-task-environments.ts, apps/agent-service/src/production-run-dispatcher.ts, apps/execution-worker/src/production-sandbox-execution-v2.ts, apps/execution-worker/src/broker-poll-tolerance.ts, packages/platform-node/src/public-web-egress.ts"
verified_at: "7d0ffcd52cbb69d4941871cf9bf08d93f3843da8"
---

# ADR 0299：工具调用和命令的生命周期

<a id="contents"></a>

## 阅读导航

- [背景](#context)
- [决定](#decision)
  - [批准和恢复](#approval)
  - [工作区里自动放行，其余先问](#auto-approval)
  - [授权只查一次，之后比版本号](#authority)
  - [并行的只读工具和网页工具](#parallel)
  - [命令可以改工作区，留改动记录](#ledger)
  - [超时、后台命令和输出](#long-commands)
  - [预热和环境期限](#prewarm)
  - [结果未知时的收尾](#unknown)
  - [流式工具调用和日志](#progress)
  - [不让 Himawari 自己拖慢每一轮](#no-self-wait)
- [实现对照](#implementation-map)
- [放弃的做法](#rejected)
- [后果](#consequences)

<a id="context"></a>

## 背景

一次工具调用从模型写出它、经过批准、在沙箱里执行、到结果回到模型，中间每一步怎么做，原来分散在十六份 ADR 里（0023、0035、0040、0053、0071、0085、0121、0077 到 0079、0097、0098、0119、0125、0127、0139 到 0141、0144），后面的多次修正前面的。这份 ADR 只写现在为真的做法。工具在哪里执行、怎样隔离，见 [ADR 0298](0298-where-tools-run.md)。旧文全文在 `supersedes` 列的固定提交链接里。

<a id="decision"></a>

## 决定

每条的细节在下面各小节。

1. **需要主人批准的动作让运行停下来等，等的时间不算进执行期限。** 批准或拒绝都写成持久记录，由持有租约的进程接着跑；同意卡片默认 7 天有效，过期后那一步按拒绝处理，运行照常继续。
2. **授权目录里的读写和不联网命令直接放行，其余先问。** 写目录以外、联网命令、推送、对外发送、碰密钥都先问。
3. **一次运行只完整核对一次授权，之后只比授权版本号。** 版本号变了或超过复用时间就重新完整核对；授权被撤销时正在跑的命令停止。
4. **只读工具可以同时跑。** 会改文件、跑命令的工具标成并行就拒绝这一轮。
5. **搜索和读网页在服务进程里做，只连公网地址，服务方按配置依次换。**
6. **命令超过前台等待时间就转后台，结束后告诉模型。** 服务重启时没跑完的如实记成被中断。
7. **模型一开始写命令或改文件的调用就预热运行环境。** 预热失败不影响真正的调用。
8. **结果没确认的外部动作只对账，不自动重发；轮询时的临时连接错误容忍 10 秒。**
9. **命令长时间没动静只写诊断，不停命令。**
10. **后台的模型调用不拖慢回答。** 找记忆和读档案同时进行，每轮写一行分段计时。

<a id="approval"></a>

### 批准和恢复

- 需要主人批准的动作，运行停在 `awaiting_approval`。批准或拒绝写成持久记录；恢复由持有租约（一段时间内只许一个进程接手的占用记录）的进程按记录继续，批准这一动作本身不执行任何东西。
- 运行停在 `awaiting_approval`、执行租约已放、也没有还在跑的后台命令时，资源回收按“到期”停掉它的任务环境（命令运行的隔离环境），放开工作区，别的运行的命令不用排队等主人点同意；批准后接着跑，下一次命令新建一个环境（`packages/persistence-sqlite/src/sqlite-execution-environment-operations.ts` 的 `listLeftovers`）。做法照 ChatGPT agent“等确认时用户随时能打断”（<https://openai.com/index/introducing-chatgpt-agent/>）：等人的时候不占资源。
- 等主人回答的时间不算进本轮执行期限：停下时记下停的时刻和之前已经等过多久（`suspension.suspendedAt`、`pausedMs`），恢复时记下恢复时刻（`resumedAt`），执行期限顺延等过的总时长（`packages/application/src/ports/run-checkpoints.ts` 的 `pausedDeadline`）；到期清算（`production-run-expiry.ts`）用同一个顺延后的期限。[ADR 0369](0369-long-jobs-move-to-one-background-layer-with-the-whole-conversation.md) 第 5 条以后，执行期限只管一步，整轮没有总期限；到期清算改用 `recoveryDeadline`（同一个文件）：顺延后的第一轮期限，和“最后一次存进度 + 一整轮时限”，取较晚的那个。同意卡片的有效期和执行期限脱钩，默认 7 天，实例配置 `deadlines.approvalWaitMs` 可改（1 分钟到 30 天）；卡片过期后运行照常恢复，那一步按“卡片已过期”拒绝，模型照实告诉主人。照 Claude Code 和 ChatGPT agent：确认框一直等人，不替人做决定。
- 已经发出但没确认结果的外部动作进入 `reconciling_external_result`，只对账，不自动重发。

<a id="auto-approval"></a>

### 工作区里自动放行，其余先问

- 在主人授权的工作区里，读、写、编辑和不联网的沙箱命令直接放行（`ALLOW`），做法参照 Codex 的工作区自动批准。
- 写工作区以外的地方、联网的命令、推送、对外发送、碰密钥，先问（`ASK`）。
- 风险按操作分级：read、ls、find、grep 为低；write、edit 为中；bash 为高；网页工具为中；删除为高；不可恢复的删除为最高。

<a id="authority"></a>

### 授权只查一次，之后比版本号

- 一次运行第一次调用工具时完整核对一次授权，之后只比对授权版本号 `authority_revision`（授权一变，数据库触发器就加一）。同一结果最多复用 60 秒（`RESOLVED_AUTHORITY_REUSE_MS`）。
- 撤销授权通过 250 毫秒一次的轮询被发现，正在跑的命令随之停止。

<a id="parallel"></a>

### 并行的只读工具和网页工具

- web_search、web_fetch 在服务进程里执行，统一经 `packages/platform-node/src/public-web-egress.ts` 和共用的 undici 连接器出网，不进沙箱。
- 读网页时同时问网址所属网站自己的公开嵌入接口（oEmbed 标准，`packages/platform-node/src/site-post.ts`），推文这类读网页服务打不开的帖子靠它读（[ADR 0391](0391-share-a-post-from-x-to-himawari-instead-of-mentioning-it-in-public.md)）。网址只发给同一个网站的接口，所以搜索服务地址列表不变，不用重新同意。
- 只读工具标成 `executionMode: "parallel"`，可以同时跑；write、edit、bash 若被标成并行，直接拒绝。
- 搜索和读网页的服务方按配置的列表依次回退（`packages/application/src/ports/web-providers.ts` 登记 `exa-public` 和 `deepseek`，`packages/platform-node/src/web-provider-chain.ts` 按顺序尝试）：限流、超时、服务不可用时换下一家。读网页只收 http(s) 网址，拒绝带账号密码和本机地址。主机侧对同一查询有缓存和熔断。
- 联网搜索和读网页默认打开，不逐次询问。开关只和同意时的搜索服务地址列表绑定；配置里的服务地址变了，开关才显示为关，并说明原因。付款、发邮件、改文件、执行命令等不可撤回的操作仍按上面的规则先问。

<a id="ledger"></a>

### 命令可以改工作区，留改动记录

- bash 在工作区里可以读、建、改文件；受保护的文件名仍然挡住。
- 这一轮改了哪些文件怎么记、怎么撤回，按 [ADR 0338](0338-himawari-asks-before-touching-your-files-it-was-not-asked-to.md) 做；原来命令前后各拍一次快照比差异的做法不再用。

<a id="long-commands"></a>

### 超时、后台命令和输出

- 工具超过时限时报 `SANDBOX_TOOL_DEADLINE_EXCEEDED`，模型收到固定说明，不自动重跑，这一轮继续。
- 命令前台最多等 `commandWaitMs`（默认 30 秒），还没结束就转为后台，模型拿到 `background-command:` 开头的编号。后台命令登记在 `run_background_holds` 表；`ProductionBackgroundRuns` 每 10 秒续一次租约；命令结束后用一轮系统通知把结果告诉模型；服务重启或换版本后按编号接回还在跑的命令，接不回来的才记成 `interrupted`（做法见 [ADR 0369 的实现说明](0369-long-jobs-move-to-one-background-layer-with-the-whole-conversation.md#implementation-notes)）。
- 读 Mac 文件、在工作区读写和跑命令这几类工具自己生成同意卡片（`production-file-read-workflow.ts`、`production-coding-workflow.ts`），卡片有效期同样是“发起时刻 + `deadlines.approvalWaitMs`”，再不超过目录授权的到期时间，不再取本轮执行期限；各步骤的一次性凭证也用这个有效期。真正动手时以这一步的执行期限为上限（从这一步开始时算起，一整轮时限）。执行期限顺延后会变，所以判断“是不是同一次工具调用”时不比执行期限（`executionIdentity`、`stableCall`、`resumeIdentity`），对话续接数据（`runtime-continuation-service.ts`）也不记执行期限；工具结果恢复（`production-tool-result-recovery.ts`）按那一步自己的期限核对。
- 转后台那一刻命令要是还在排队等工作区（`sandbox_admission_queue` 里还是 `queued`），工具结果照实说“还没开始运行、在排队等另一条命令用完工作区”，不说“运行超过 30 秒”（`BACKGROUND_HANDOFF_QUEUED`）。
- 主进程退出后，再静默 100 毫秒就关掉标准输出，不等后台子进程；结果文字提示模型把长输出重定向到文件。

<a id="prewarm"></a>

### 预热和环境期限

- 模型在流式输出里一开始写 bash、write、edit 的调用（`toolcall_start`），就预热沙箱（`apps/agent-service/src/production-tool-call-prewarm.ts`），同一轮只预热一次；预热失败只写诊断，真正的调用照常冷启动。
- 预热建的环境和命令自己建的环境用同一个期限算法 `environmentDeadline()`。已有环境比这次需要的早到期，就重建。
- 命令在启动前被拒绝时记成 `SANDBOX_TOOL_NOT_STARTED`，确认清理后告诉模型“工具未启动”，这一轮继续，不自动重试。
- 找记忆的向量请求 3 秒没回就重发一次，只重发一次。
- 网页走查原来给对话耗时设的上限（简单问题 4 秒、执行命令 12 秒）在 2026-11-30 随网页走查删掉。

<a id="unknown"></a>

### 结果未知时的收尾

- 工具结果未知的运行，只有同时满足三条时才提前收尾：所有资源已确认释放；没有还能恢复的迟到结果；没有还在等的模型调用。否则等迟到结果恢复。
- 轮询正在跑的命令时，和中转进程之间的临时连接错误容忍 10 秒（`BROKER_POLL_GRACE_MS`），超过才算失败。

<a id="progress"></a>

### 流式工具调用和日志

- 模型流式输出时数据库只记每一步，写文件的进度（路径、行数）放在内存里，见 [ADR 0325](0325-run-progress-is-kept-in-memory-and-only-steps-are-stored.md)。
- 命令 30 秒没有任何输出时写诊断 `sandbox.command.silent`，不停止命令。
- 命令退出未知、启动前被拒、执行中丢失、因轮询出错被取消，各写一条诊断，不静默吞掉。

<a id="no-self-wait"></a>

### 不让 Himawari 自己拖慢每一轮

- 网关的命令接口收下命令后立刻叫醒调度器，不等每秒一次的兜底轮询。
- 起标题、记忆写入等后台模型调用和回答同时开始；找记忆和读档案同时进行。
- 流式事件只在阶段、结束状态或诊断码变化时才写进度检查点。
- 每轮结束写一行分段计时 `run.timing`，查慢在哪一段。

[返回目录](#contents)

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/integration/authorization-scope-continuity.test.ts`「keeps a coding approval card past the run deadline and runs it when the paused run resumes」；`test/integration/permission-grants.test.ts`「persists no-UI approval waiting and resumes after service reconstruction」；`test/integration/owner-wait-across-restart.test.ts`「does not send an approved action again when the version that was sending it died halfway」 | |
| 2 | 已做 | `apps/agent-service/test/workspace-auto-authorization.unit.test.ts`「[R2-T2] enables the policy by default and records the enabled audit」；`apps/agent-service/test/workspace-auto-authorization.unit.test.ts`「[R2-T2] asks for a network-capable bash and approves only an offline one」 | |
| 3 | 已做 | `apps/agent-service/test/production-payload-broker-handler.unit.test.ts`「[NL-4] runs the full check once and then reuses it while the authority version is unchanged」；`apps/agent-service/test/production-payload-broker-handler.unit.test.ts`「[NL-4] runs the full check again when the authority version changes」；`apps/agent-service/test/production-payload-broker-handler.unit.test.ts`「does not disclose bytes when a Grant is revoked during input decryption」 | |
| 4 | 已做 | `apps/agent-service/test/production-runtime-tools.unit.test.ts`「[NL-1] marks only service-process read-only tools for parallel execution」；`packages/runtime-pi/test/pi-runtime-adapter.compat.test.ts`「refuses a run that marks a file-changing tool as parallel before creating a session」 | |
| 5 | 已做 | `packages/platform-node/test/public-web-egress.unit.test.ts`「refuses an allowed host whose address is not public before connecting」；`packages/platform-node/test/web-provider-chain.unit.test.ts`「moves to the next provider only after a retryable failure and reports the attempt」 | |
| 6 | 已做 | `apps/agent-service/test/production-background-commands.unit.test.ts`「moves a slow command to the background and notifies once with its result」；`apps/agent-service/test/production-background-runs.unit.test.ts`「[BG-4] marks commands interrupted after a restart and finishes without a lease」 | |
| 7 | 已做 | `apps/agent-service/test/production-tool-call-prewarm.unit.test.ts`「prewarms once per Run, only for enabled sandboxed tools, and reports the result」；`apps/agent-service/test/production-tool-call-prewarm.unit.test.ts`「reports a failed prewarm without throwing into the model stream」 | |
| 8 | 已做 | `apps/execution-worker/test/production-execution-worker.unit.test.ts`「preserves unknown external results and reconciles them without replaying execution」；`apps/execution-worker/test/broker-poll-tolerance.unit.test.ts`「retries within the grace window and cancels once it has lasted too long」 | |
| 9 | 已做 | `apps/agent-service/test/command-silence-watch.unit.test.ts`「reports a command that stops polling, and only once」 | |
| 10 | 已做 | `test/integration/context-formation.test.ts`「searches memory while the owner profile is still being composed」；`apps/agent-service/test/production-stage-timing.unit.test.ts`「writes one line with the time spent in each stage since the previous mark」 | |

<a id="rejected"></a>

## 放弃的做法

- 每次调用都完整核对授权：开销大，换来的只是比版本号已经能发现的变化。
- 结果未知时自动重发：可能把外部动作做两次。
- 命令超时就终止整轮：一次超时不该让整件事失败，模型可以换做法。
- 存流式输出的每一刻快照：见 [ADR 0325](0325-run-progress-is-kept-in-memory-and-only-steps-are-stored.md#options)。

[返回目录](#contents)

<a id="consequences"></a>

## 后果

- 正常在工作区里干活不用主人一次次点批准；碰外部的才问。
- 长命令不卡住对话，结果晚到也能接上。
- 结果未知时宁可多等也不重发，代价是偶尔收尾慢。

[返回目录](#contents)
