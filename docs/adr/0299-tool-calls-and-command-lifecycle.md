---
status: active
document_type: adr
decision_status: accepted
supersedes: "https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0071-replaceable-web-search-and-fetch-providers.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0121-web-search-on-by-default-bound-to-search-services-only.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0085-remove-per-turn-system-gaps.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0023-durable-hitl-execution.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0035-tool-deadline-continues-run.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0040-background-output-closed-after-bash-returns.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0053-workspace-auto-approval-like-codex.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0077-workspace-risk-by-operation.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0078-authority-check-once-then-version-compare.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0079-parallel-read-only-tools-and-host-web-tools.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0097-bash-writes-workspace-with-change-ledger.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0098-move-long-bash-commands-to-background.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0119-conversation-speed-prewarm-on-tool-call-and-embedding-retry.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0125-streamed-tool-call-recorded-as-progress-not-snapshots.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0127-settle-unknown-result-run-once-resources-released.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0139-prewarmed-environment-outlives-background-commands.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0140-settle-early-only-without-recoverable-result.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0141-tolerate-transient-broker-errors-while-polling-a-running-command.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0144-log-commands-silent-for-30-seconds-without-stopping-them.md"
superseded_by: ""
date: "2026-11-26"
covers: "apps/agent-service/src/production-background-commands.ts, apps/agent-service/src/production-background-runs.ts, apps/agent-service/src/production-coding-workflow.ts, apps/agent-service/src/production-file-read-services.ts, apps/agent-service/src/production-run-dispatcher.ts, packages/platform-node/src/public-web-egress.ts"
verified_at: "d983b7394ddbe3b8b34cf5085c9b99776e09d8e5"
---

# ADR 0299：工具调用和命令的生命周期

<a id="contents"></a>

## 阅读导航

- [背景](#context)
- [决定](#decision)
  - [批准和恢复](#approval)
  - [工作区里自动放行，其余先问](#auto-approval)
  - [动手前后都核对当前授权](#authority)
  - [并行的只读工具和网页工具](#parallel)
  - [命令可以改文件，每次改动都留记录](#ledger)
  - [超时、后台命令和输出](#long-commands)
  - [结果未知时的收尾](#unknown)
  - [流式工具调用和日志](#progress)
  - [不让 Himawari 自己拖慢每一轮](#no-self-wait)
- [放弃的做法](#rejected)
- [后果](#consequences)

<a id="context"></a>

## 背景

一次工具调用从模型写出它、经过批准、在主人的电脑里执行、到结果回到模型，中间每一步怎么做，原来分散在十六份 ADR 里（0023、0035、0040、0053、0071、0085、0121、0077 到 0079、0097、0098、0119、0125、0127、0139 到 0141、0144），后面的多次修正前面的。这份 ADR 只写现在为真的做法。工具在哪里执行、怎样隔离，见 [ADR 0298](0298-where-tools-run.md)。旧文全文在 `supersedes` 列的固定提交链接里。

<a id="decision"></a>

## 决定

<a id="approval"></a>

### 批准和恢复

- 需要主人批准的动作，运行停在 `awaiting_approval`。批准或拒绝写成持久记录；恢复由持有租约（一段时间内只许一个进程接手的占用记录）的进程按记录继续，批准这一动作本身不执行任何东西。
- 运行停在 `awaiting_approval` 时放掉执行租约，不占主人的电脑，别的运行照常执行命令。做法照 ChatGPT agent“等确认时用户随时能打断”（<https://openai.com/index/introducing-chatgpt-agent/>）：等人的时候不占资源。
- 等主人回答的时间不算进本轮执行期限：停下时记下停的时刻和之前已经等过多久（`suspension.suspendedAt`、`pausedMs`），恢复时记下恢复时刻（`resumedAt`），执行期限顺延等过的总时长（`packages/application/src/ports/run-checkpoints.ts` 的 `pausedDeadline`）；到期清算（`production-run-expiry.ts`）用同一个顺延后的期限。[ADR 0369](0369-long-jobs-move-to-one-background-layer-with-the-whole-conversation.md) 第 5 条以后，执行期限只管一步，整轮没有总期限；到期清算改用 `recoveryDeadline`（同一个文件）：顺延后的第一轮期限，和“最后一次存进度 + 一整轮时限”，取较晚的那个。同意卡片的有效期和执行期限脱钩，默认 7 天，实例配置 `deadlines.approvalWaitMs` 可改（1 分钟到 30 天）；卡片过期后运行照常恢复，那一步按“卡片已过期”拒绝，模型照实告诉主人。照 Claude Code 和 ChatGPT agent：确认框一直等人，不替人做决定。
- 已经发出但没确认结果的外部动作进入 `reconciling_external_result`，只对账，不自动重发。

<a id="auto-approval"></a>

### 工作区里自动放行，其余先问

- 在主人授权的工作区里，读、写、编辑和在主人电脑里跑的命令（编码工具不联网）直接放行（`ALLOW`），做法参照 Codex 的工作区自动批准。
- 写工作区以外的地方、联网的命令、推送、对外发送、碰密钥，先问（`ASK`）。
- 风险按操作分级：read、ls、find、grep 为低；write、edit 为中；bash 为高；网页工具为中；删除为高；不可恢复的删除为最高。

<a id="authority"></a>

### 动手前后都核对当前授权

- 每次编码工具调用先取一次当前绑定：这一轮还持有执行租约、运行属于这个对话、模型在配置里、目录授权还有效（`apps/agent-service/src/production-file-read-services.ts` 的 `binding`）。绑定和参数一起冻结。
- 问授权之前、放行之后动手之前、执行完之后各再核对一次；目录授权换了版本、租约换了、过了期限，就报 `CODING_CONTEXT_CHANGED`，不接着做（`apps/agent-service/src/production-coding-workflow.ts` 的 `active`）。
- 放行只在真正交给电脑之前记一次用量；记不上就不执行（`AUTHORIZATION_COMMIT_FAILED`）。

<a id="parallel"></a>

### 并行的只读工具和网页工具

- web_search、web_fetch 在服务进程里执行，统一经 `packages/platform-node/src/public-web-egress.ts` 和共用的 undici 连接器出网，不经过主人的电脑。
- 读网页时同时问网址所属网站自己的公开嵌入接口（oEmbed 标准，`packages/platform-node/src/site-post.ts`），推文这类读网页服务打不开的帖子靠它读（[ADR 0391](0391-share-a-post-from-x-to-himawari-instead-of-mentioning-it-in-public.md)）。网址只发给同一个网站的接口，所以搜索服务地址列表不变，不用重新同意。
- 只读工具标成 `executionMode: "parallel"`，可以同时跑；write、edit、bash 若被标成并行，直接拒绝。
- 搜索和读网页的服务方按配置的列表依次回退（`packages/application/src/ports/web-providers.ts` 登记 `exa-public` 和 `deepseek`，`packages/platform-node/src/web-provider-chain.ts` 按顺序尝试）：限流、超时、服务不可用时换下一家。读网页只收 http(s) 网址，拒绝带账号密码和本机地址。主机侧对同一查询有缓存和熔断。
- 联网搜索和读网页默认打开，不逐次询问。开关只和同意时的搜索服务地址列表绑定；配置里的服务地址变了，开关才显示为关，并说明原因。付款、发邮件、改文件、执行命令等不可撤回的操作仍按上面的规则先问。

<a id="ledger"></a>

### 命令可以改文件，每次改动都留记录

- 编码工具在主人电脑的工作目录里读、建、改文件；按路径读写的工具碰受保护的文件名时拒绝（`PI_PROTECTED_PATH`）。
- `write`、`edit`、`bash` 每跑完一次，服务器收进这一步新建、改了、删了的文件，登记成产物、记进“做过的事”，能撤回；收不进来时报 `COMPUTER_DRAFT_FAILED`，不假装成功（[ADR 0298](0298-where-tools-run.md#user-computers)、[ADR 0338](0338-himawari-asks-before-touching-your-files-it-was-not-asked-to.md)）。

<a id="long-commands"></a>

### 超时、后台命令和输出

- 命令在电脑里按这次调用的截止时间限时，到点停掉整个命令；主人点停也会停掉它。不自动重跑，这一轮继续。
- 命令前台最多等 `commandWaitMs`（默认 30 秒），还没结束就转为后台，模型拿到 `background-command:` 开头的编号。后台命令登记在 `run_background_holds` 表；`ProductionBackgroundRuns` 每 10 秒续一次租约；命令结束后用一轮系统通知把结果告诉模型；服务重启或换版本后按编号接回还在跑的命令，接不回来的才记成 `interrupted`（做法见 [ADR 0369 的实现说明](0369-long-jobs-move-to-one-background-layer-with-the-whole-conversation.md#implementation-notes)）。
- 在工作区读写和跑命令的工具自己生成同意卡片（`production-coding-workflow.ts`），卡片有效期同样是“发起时刻 + `deadlines.approvalWaitMs`”，再不超过目录授权的到期时间，不再取本轮执行期限。真正动手时以这一步的执行期限为上限（从这一步开始时算起，一整轮时限）。执行期限顺延后会变，所以判断“是不是同一次工具调用”时不比执行期限（`executionIdentity`、`stableCall`），对话续接数据（`runtime-continuation-service.ts`）也不记执行期限。
- 主进程退出后，再静默 100 毫秒就关掉标准输出，不等后台子进程；结果文字提示模型把长输出重定向到文件。

<a id="unknown"></a>

### 结果未知时的收尾

- 命令已经发到主人的电脑、服务重启后没拿到结果的，这次调用报“结果未知”（`COMPUTER_RESULT_UNKNOWN`），不自动重做，由模型先检查现状再决定；已经写进草稿的改动照样收进来登记。
- 后台命令在服务重启时没结束的，记成 `interrupted` 告诉模型。

<a id="progress"></a>

### 流式工具调用和日志

- 模型流式输出时数据库只记每一步，写文件的进度（路径、行数）放在内存里，见 [ADR 0325](0325-run-progress-is-kept-in-memory-and-only-steps-are-stored.md)。

<a id="no-self-wait"></a>

### 不让 Himawari 自己拖慢每一轮

- 网关的命令接口收下命令后立刻叫醒调度器，不等每秒一次的兜底轮询。
- 起标题、记忆写入等后台模型调用和回答同时开始；找记忆和读档案同时进行。
- 找记忆的向量请求 3 秒没回就重发一次，只重发一次。
- 流式事件只在阶段、结束状态或诊断码变化时才写进度检查点。
- 每轮结束写一行分段计时 `run.timing`，查慢在哪一段。

[返回目录](#contents)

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
