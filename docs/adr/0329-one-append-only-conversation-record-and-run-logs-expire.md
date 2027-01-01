---
status: active
document_type: adr
decision_status: accepted
approved_version: "4f594ef4c188"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrVXKzRxLowY2vzsVLHPtUwz"
approved_at: "2026-12-12T09:00:49Z"
approved_choice: "同意(版本 4f594ef4c188)"
supersedes: ""
superseded_by: ""
date: "2026-12-12"
covers: "packages/runtime-pi/src/pi-runtime-adapter.ts, packages/runtime-pi/src/rebuilt-session.ts, packages/runtime-pi/src/pi-round.ts, packages/runtime-pi/src/pi-tool-batch-continuation.ts, packages/application/src/services/runtime-history-service.ts, packages/application/src/services/context-projection-service.ts, packages/platform-node/src/payload-protector.ts, packages/persistence-sqlite/src/sqlite-durable-operations.ts, scripts/operations/production-ops.sh"
verified_at: "9d3219b54cbfaaee3aaa4af3c884241d3f98a0cc"
---

# ADR 0329：对话只追加存一份，运行日志到期删除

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

**大厂怎么做。** Claude Code 把每条消息、工具调用和结果按顺序只追加一次写进一个 JSONL 文件（每行一条 JSON），恢复对话就是把这个文件读回来，30 天后删。Temporal（长任务编排引擎）每一步只追加一条事件，崩溃后按事件历史重放到断点。OpenAI 的对话接口把每个对话条目存一次，后面只引用编号。LangGraph（LangChain 的 Agent 框架）默认每一步存全量状态，文档自己提醒会越积越大，新出了只存增量的方式。Himawari 用的 Pi 运行时（`@earendil-works/pi-coding-agent` 1.5.0）自己的会话文件也是只追加的条目。共同点：对话本身就是检查点，每条只存一次。

**这是不是根因。** 是。2.1 GB 的产品库里，同一段对话被三处代码各自反复整份复制：每调一次模型存整份请求、每调一批工具存整段对话、每条消息结束存一份整段历史清单。这三处分别是 2026-08-25、09-07、09-13 加的，每次都想“多存一份保险”，没人看全系统已经存了几份、谁在读、什么时候删。这次把对话收成一份只追加的记录，其余副本不再写，并加两道门槛防止再加回来。

<a id="premises"></a>

## 前提

1. Andy 2026-12-12 13:21 JST 在决策卡“同意按方案（12-12 13:20 版）清理产品库吗？”上选“同意，并删掉约 1.1 GB 旧记录”，13:30 JST 在线程里说“要我定的那两条，我都同意”（保留期正常 14 天、出问题的 90 天；一次删掉约 1.1 GB 旧过程记录）。方案：[产品库 2 GB 的原因和清理方案](https://claude.ai/artifact/Nx9cAVYKTJ8Zce6CEJrk4a)。
2. 生产只读实测（运维动作 `db-size`，Actions 运行 48885167452）：库 2104 MB；工具恢复检查点 `runtime-continuation` 556 MB / 694 条，单条最大 2.3 MB；`runtime:` 键（整份请求和逐条消息副本）665 MB / 75,357 条；`runtime_history` 快照 91.8 MB、逐条消息 26.9 MB；`context.formed` 57.5 MB（生产不传工具和规则清单，见 `apps/agent-service/src/production-run-policy.ts` 的 `capabilities: []`、`policies: []`，所以主要是候选消息清单）；最终回答 0.2 MB。
3. 整份请求没有读取方：`pi-round.ts` 的 `before_provider_request` 是唯一写入点，全仓库 grep `provider_request` 没有读的地方（2026-12-12 提交 75aae8c6d 已停写）。
4. 检查点只在一轮没跑完时有人读：[sqlite-queued-tool-batch.ts](https://github.com/sixianli/himawari-agent/blob/d983b7394ddbe3b8b34cf5085c9b99776e09d8e5/packages/persistence-sqlite/src/sqlite-queued-tool-batch.ts) 只查 `r.status='running'` 且 `c.terminal_status IS NULL` 的轮次；它存的是 `capturePiToolBatch`（`pi-tool-batch-continuation.ts`）给的整段会话条目加系统提示。
5. 历史快照在每条消息结束时整份重写：`pi-round.ts` 在每个 `message_end`、`compaction_end` 调 `captureHistory`，`runtime-history-service.ts` 的 `save` 每次写一份列出全部消息引用的 `snapshot`。
6. Pi 的会话本来就是只追加的条目：`SessionManager._appendEntry` 只往 `fileEntries` 末尾加，`appendCompaction` 记 `firstKeptEntryId`（`node_modules/@earendil-works/pi-coding-agent/dist/core/session-manager.js`）。Himawari 每轮新建会话时按消息重建历史（`rebuilt-session.ts` 的 `prehydrateSession` 对 `nativeHistory.messages` 逐条 `appendMessage`），检查点截取时也核对按条目重建和按消息看到的模型内容一致（`pi-tool-batch-continuation.ts` 的 `PI_CONTINUATION_PREFIX_INVALID`）。所以按消息只追加，和现在模型看到的内容完全一致。
7. 记忆每次修改都留旧版本：`memory_history_events` 表每行记 `memory_id`、`kind`（created、updated、edited、restored 等）和那一版内容的 `content_ref`（`packages/persistence-sqlite/src/migrations/0065_memory_history.sql`）。
8. 载荷加密不压缩：`payload-protector.ts` 的 `protect` 直接对明文做 AES-256-GCM（2026-12-12 提交 10f532f49 起能读压缩格式）。
9. 业界来源：<https://code.claude.com/docs/en/claude-directory>（会话存成 JSONL，`cleanupPeriodDays` 默认 30 天）、<https://docs.temporal.io/workflow-execution/event>（事件历史只追加，按历史重放）、<https://developers.openai.com/api/docs/guides/conversation-state>（对话条目存一次，响应默认留 30 天）、<https://docs.langchain.com/oss/python/langgraph/checkpointers>（默认每步存全量）、<https://docs.langchain.com/langsmith/usage-and-billing>（运行记录基础保留 14 天）。

<a id="decision"></a>

## 决定

依据产品愿景的“记忆可靠性”：对话、回答和记忆永久可靠地留着；只为查问题用的记录按价值保留，不让它们拖慢和撑大产品。

1. **对话记录只有一份，只追加。** 模型看到的每条消息（Andy 的话、回答、工具调用、工具结果、压缩摘要）内容加密存一次（沿用 `runtime_history` 按内容摘要存的 `message:` 条目）；顺序用一张只追加的表记：每条消息结束时只追加一行“第几条是哪条消息”，不再重写整份清单。正常情况下新的一轮接着上一轮往后追加；压缩后模型看到的开头变了，就新起一段，只写摘要和保留下来的那几条的引用（几十字节一行，不复制内容），旧的段原样留着供回看。每一轮记下“读到哪一段的第几条为止”；下一轮带历史、宕机后接着做、回头查看都按这个位置读。`runtime_history` 的整份快照不再写；从旧对话分出来的新对话只钉住这个位置。
2. **工具检查点只存几百字节。** 等工具时只记“对话记录读到哪个位置、在等哪个工具调用、几个计数器和工具进度”；那次回答和已完成的工具结果本来就在对话记录里，系统提示由检查点里已有的身份摘要保证没变。挂起前先等对话记录写到那次回答。续跑时按位置读出消息，用和下一轮带历史同一条路径重建会话。
3. **运行日志只记发生了什么。** 回答和工具结果这两种消息结束时，过程记录只记指向对话记录那一条的编号；工具意图、工具结果事件只记调用编号、工具名和判定（成功、失败、没发出、结果不明），参数和结果全文都从对话记录读，读出来给手机看时再遮掉密码和密钥。输出中的边界只记结构，不带文字（ADR 0325）。调模型只记请求和响应的时刻、HTTP 状态码。
4. **组上下文只记用上了什么。** `context.formed` 现在每轮把这条对话的全部候选消息（编号、内容引用、排除原因）列一遍，对话越长这一条越大；本身不含记忆原文，记忆和档案块按内容引用存、早已去重。改成只记选中的消息编号、记忆编号和版本（内容引用）、档案块用到的记忆编号；没选上的只记数量和各原因的个数；被想起的旧对话只记引用（原话预览在 `conversation.recall.used` 里）。组上下文时记忆一直是现查记忆表，不读这份日志。
5. **先压缩再加密。** 新写的载荷先用 zstd 压缩再加密（`zstd-aes-256-gcm-envelope-v2`，格式名写进认证数据），旧的 v1 照常能读。
6. **追加过程记录不再全读。** 序号用 `max(sequence)`，范围只读第一条，父事件按主键查（已在提交 16a327a93 完成）。
7. **运行日志按价值保留。** 过程记录及其载荷、组上下文记录、记忆检索记录：正常轮次留 14 天，失败、超时、Andy 标过的轮次留 90 天，每天定时删。对话记录、最终回答、记忆不在其中，永久保留。保留期从这份 ADR 的登记表读，不写死在删除代码里。
8. **一次清掉旧数据。** 上线停服的几分钟里：把每个线程最新的历史快照转成对话记录条目，删掉旧快照、逐条副本、检查点全文、整份请求副本和已过期的过程记录（约 1.1 GB），重写一次库文件并打开增量整理（`auto_vacuum=INCREMENTAL`）。删掉的数据在异地备份里按备份保留规则还留约 4 周。
9. **两道门槛。** 写入量：除对话记录和最终回答外，多写的字节不能随内容变大，谁把全文副本加回来 CI 就红；每轮不随内容变的固定记账设上限，只许降不许涨（怎么量、实测多少见“实现说明”）。登记：每种写进 `run_payload_artifacts` 和过程记录载荷的数据都要在登记表里写明谁读它、留多久；代码里出现登记表没有的写入，CI 报错。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/integration/runtime-history.test.ts`「appends each new message once instead of rewriting the whole history」；`test/integration/runtime-history.test.ts`「continues an earlier turn without copying its messages and keeps every covered run」；`test/integration/runtime-history.test.ts`「starts a new segment after compaction and leaves the earlier history readable」 | |
| 2 | 已做 | `test/integration/runtime-history.test.ts`「resumes its own run from a tool checkpoint position after a restart without copying any message」；`packages/runtime-pi/test/tool-batch-state.unit.test.ts`「refuses to save a checkpoint while the conversation record lags behind the session」 | |
| 3 | 已做 | `packages/runtime-pi/test/runtime-event-contract.unit.test.ts`「keeps no run-log copy of the owner's words or tool results, which the conversation record already holds」；`packages/runtime-pi/test/runtime-event-contract.unit.test.ts`「keeps only the shape of an answer in progress, never its words, links or credentials」 | |
| 4 | 已做 | `test/integration/context-formation.test.ts`「selects relevant permitted memories with provenance and traces each formation phase」；`test/integration/run-write-volume.test.ts`「[ADR-0329] a turn with five tool calls writes its content once」 | |
| 5 | 已做 | `packages/platform-node/test/payload-protector.unit.test.ts`「compresses before encrypting, so repeated text is stored small and still opens」；`packages/platform-node/test/payload-protector.unit.test.ts`「[ADR 0331] still opens a payload stored in the frozen uncompressed v1 envelope under the old sensitive label」 | |
| 6 | 已做 | `test/integration/session-trace.test.ts`「keeps concurrent runtime and authorization records without sequence collisions」 | |
| 7 | 已做 | 14 天、90 天到期删已做：`test/integration/run-log-retention.test.ts`「removes a finished turn's run logs after 14 days and keeps the conversation, answer and thread」；`test/integration/run-log-retention.test.ts`「keeps a failed turn's run logs for 90 days」。“Andy 标过的轮次留 90 天”不做：一直没有标记入口，Andy 2026-12-28 选了不做 | |
| 8 | 已做 | `test/integration/legacy-run-storage-conversion.test.ts`「turns an old whole snapshot into the conversation record and then removes the snapshot」；库文件已在 2026-12-14 上线时重写过一次，2.19 GB 变成 627 MB，用完的整理命令随 PR 1530 删掉 | |
| 9 | 已做 | `test/integration/run-write-volume.test.ts`「writes no more beside the conversation when the tool results grow, and keeps per-turn bookkeeping under its ceiling」；`packages/application/test/run-artifact-registry.unit.test.ts`「[ADR-0329] every run artifact kind is registered with a reader and a retention」 | |

<a id="delivery-order"></a>

## 上线顺序

每步一个 PR，前一步上线后再合下一步，保证上线失败自动退回旧版本时旧代码仍能读新数据。

1. 追加过程记录不再全读；停存整份请求；能读压缩格式（本 ADR 同一个 PR）。
2. 生产写入切到压缩格式。
3. 对话记录表和写入，读取切到对话记录，检查点改成只记位置（`pi-tool-batch.v4`）。旧快照和 `pi-tool-batch.v3` 检查点仍按原样读，挂在审批上的轮次跨上线也能续跑，第 5 步转换后删掉这两种读法。不再并写旧快照：自动退回只发生在上线读回阶段，那时还没有新轮次；之后若手动退回第 2 步的版本，旧代码找不到新轮次的快照，会用更早一轮的快照，新轮次按聊天消息补进模型历史（看得到原话和回答，看不到工具细节）。
4. 运行日志和组上下文只记编号；停写逐条副本；写入量门槛（副本去完这一步才能过，所以和它一起上）。
5. 登记门槛和登记表（每天删到期数据按登记表的保留期删，两者同一张表，一起上）；每天定时删到期运行日志；一次性转换、删除和重写库文件（上线脚本里执行），生产读回验证库大小和对话可读。

<a id="implementation-notes"></a>

## 实现说明

这一节写“决定”里各条的具体做法和实测数字，按实测调整，不进决定一节。

- **写入量门槛怎么量（第 9 条）。** `test/integration/run-write-volume.test.ts` 用真实的生产组装跑两轮各调 5 次工具的回答，工具结果一轮每个 300 字节、一轮 6000 字节。“除新内容外”指全文副本：除对话记录条目和最终回答外，两轮多写的字节相差不超过 1 KB（改之前多写约 142 KB，第 4 步之前约 65 KB，现在约 3 字节）。每轮还有不随内容变的固定记账（每条过程记录本身、给手机的通知、计费），实测约 188 KB（改之前约 338 KB），做不到几 KB，另设上限 200 KB，做完下一条后按实测收紧。
- **压缩后的载荷记下原文大小（第 5 条）。** 压缩后密文大小不再等于原文大小，聊天导出估算大小、沙箱读取设上限都要原文大小。`zstd-aes-256-gcm-envelope-v2` 信封多存一个 `plaintextBytes`：解压时用它设上限并核对。它不进认证数据，这样退回到只认 v1 写入的版本时仍能读新写的载荷。
- **过程记录行里不重复各列（第 3 条）。** 每条过程记录原来占三行：`trace_events` 一行（`record_json` 把各列整份重复一遍，每条约 590 字节）、`payloads` 一行（`encryption_metadata_json` 每条约 500 字节）、`run_payload_artifacts` 一行。已做：`record_json` 只存列里没有的字段，读时把列补回去，每轮固定记账从约 188 KB 降到约 160 KB，门槛上限收到 168 KB。没做：把小载荷并进同一行、把加密信息压成只留必需字节。实测这两项每轮再省约 53 KB，按每天约 10 轮、留 14 天算，稳定后只少约 8 MB；代价是加密信息和载荷读法两次改存储格式，每次都要先上能读新格式的版本、再上写新格式的版本（防止上线失败退回旧版本后读不了），还要改导出、恢复点、密钥轮换等十来处读加密信息的地方。8 MB 不值这个风险，所以不做；以后库里过程记录的占比再变大，再按这里的实测重新算。
- **每天删到期运行日志（第 7 条）。** 哪种数据算运行日志、留几天，都写在登记表 `packages/application/src/ports/run-artifact-registry.ts`，删除代码里不写种类和天数；登记表没有的种类不删，只计数写进诊断日志。服务启动时删一次，之后每 24 小时一次，每个事务最多 20 轮，事务之间让出事件循环，不长时间占写锁。第 7 条里“Andy 标过的轮次留 90 天”不做，也没有标记入口（Andy 2026-12-28 选的）；失败和超时的照旧留 90 天。
- **一次清掉旧数据（第 8 条）具体分三处做，都在上线流程里，但不全在停服那几分钟。** 理由是停服时间越短越好，而删除可以小批量在线做，不挡聊天。
  - 旧快照转成对话记录：新版本服务启动、开始接单之前做（上线流程要等服务就绪才算成功，所以这一步仍在上线窗口里）。不只转每个线程最新那份，而是所有快照都转：同一线程后一份和前一份开头相同的部分只存一次（新段落挂在前一段后面），总条目数和真实消息数同量级，比只留最新一份多存的很少，换来任何旧引用（分叉对话、存量上下文信封）都还能读。还有没结束的轮次挂着旧格式工具检查点时拒绝启动，上线自动退回，等那些轮次结束（审批最长等 7 天）再上。
  - 删旧副本、旧快照、检查点全文和过期运行日志：服务起来后在后台按登记表小批量删，快照只在本轮已有对话记录后删，读不出的快照留着。
  - 重写库文件并打开增量整理：放在当时每次上线都有的停服步骤里做（命令 himawari db compact，要先删完才有空页可收，所以排在上线之后的下一次）。生产库已经打开增量整理，每天删完用 `PRAGMA incremental_vacuum` 把空页还给磁盘。上线不再停服（[ADR 0351](0351-deploys-hand-over-to-the-new-version-without-the-app-noticing.md) 决定 6）以后，这条命令没有地方可跑，也不再需要，2026-12-22 连代码一起删除；新建的库在建第一张表之前就打开增量整理（`packages/persistence-sqlite/src/migration-engine.ts` 的 `openQualifiedDatabase`）。
- **第 4 步以前的轮次。** 旧格式的工具过程记录读法已删，这些轮次在手机步骤页上的工具步骤显示“结果没确认”，最多 14 天后随运行日志一起删掉；对话、回答不受影响。

<a id="options"></a>

## 放弃的做法

- 跑完就删检查点、其余照旧：库会变小，但每次调工具仍要写几百 KB 到 2 MB，宕机恢复也还靠副本。
- 大块内容按指纹去重：实测文件读取总共 11 MB，换来的复杂度不值。
- 不加密运行日志：网页和工具结果里常有 Andy 的私人内容，和对话同等对待。
- 运行日志永久保留：查问题主要看最近几天，出问题的留 90 天足够；对标 LangSmith 基础 14 天。

<a id="consequences"></a>

## 后果

- 库从 2.1 GB 预计降到 0.5~0.8 GB，之后每天只涨几 MB；每轮省掉发请求前存档的约 0.2 秒和每次调工具前的大块写入。
- 14 天以前的正常轮次查不到过程细节，对话和回答不受影响。
- 一次性转换把所有旧快照都转成对话记录，同一线程共用的开头只存一次；之前被压缩掉的中间版本仍按快照当时的样子可读，最终回答和手机上的聊天记录不受影响。
- [ADR 0294](0294-building-on-pi.md#continuation) 里审批挂起存什么的那一句已按本 ADR 第 2 条改写。
