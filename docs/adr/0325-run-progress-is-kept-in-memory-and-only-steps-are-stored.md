---
status: active
document_type: adr
decision_status: accepted
supersedes: ""
superseded_by: ""
date: "2026-12-06"
covers: "packages/runtime-pi/src/pi-runtime-adapter.ts, packages/application/src/services/execution-live-feed.ts, packages/application/src/services/thread-execution-projection.ts, packages/application/src/services/product-thread-gateway-adapter.ts, apps/agent-service/src/production-run-composition.ts, apps/agent-service/src/production-http-composition.ts, clients/apple/Sources/HimawariCore/Execution.swift, clients/apple/Sources/HimawariChat/ChatStore.swift"
verified_at: "83ed6acf0034135ee8120adaf62f5397455be2b0"
---

# ADR 0325：一轮回答只把每一步存进数据库，输出中的进度放在内存里

<a id="contents"></a>

## 阅读导航

- [两个问题的回答](#answers)
- [前提](#premises)
- [决定](#decision)
- [实现对照](#implementation-map)
- [放弃的做法](#options)
- [后果](#consequences)

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做。** Vercel AI SDK 的可续传流式输出把正在输出的内容放在 Redis（一种内存数据库）里，到期就丢，数据库只记“现在有哪条流在跑”，整条消息在输出结束时才存。LangGraph（LangChain 的 Agent 框架）的持久检查点按“一步”存，不按一个字存。Temporal（长任务编排引擎）的心跳进度只记住最新一份。三家都是：每一步的结果进持久存储，输出中的进度只留最新、放内存。

**这是不是根因。** 是。2026-12-06 18:16 JST 那一轮跑了 275 秒，其中约 90 秒计算时间花在写过程记录上，手机一直只显示“在想”。两个症状来自同一件事：模型每输出一小段，就把到目前为止的整条消息加密存一份，再让手机从数据库读回来。这次不让这些进度进数据库，而不是把它们写得更快。

<a id="premises"></a>

## 前提

1. Andy 2026-12-06 23:16 JST 在方案文档 [过程记录只存每一步，进度走实时通道](https://claude.ai/artifact/9kMfSJrVE6U3JFe3hgtjD8) 的“要 Andy 定的事”下回复“都同意按照你的建议来”：同意方向，同意服务器重启时不保留输出中的半截文字，同意新开一份 ADR 把“不存流式快照”扩到全部流式进度。
2. 生产实测（东京机只读诊断，Actions 运行 47632712875 的 `run.timing` 行）：`trace.record.n=5302 ms=89665`、`payload.commit.n=10648`。
3. 改动前，每个 `message_update` 都把整条消息存一份：`packages/runtime-pi/src/pi-runtime-adapter.ts` 的 `mapEvent` 对 `message_start`、`message_update`、`message_end` 都调用 `projection.capture`；存不过来时只把排队的片段合并，存储一直跑满。
4. 断线恢复和迟到结果恢复读的是 `message_end`、`compaction_end` 时写的历史：同文件里 `captureHistory` 只在这两个事件调用。
5. 手机读“输出中”的记录，只用到写文件的行数、思考和正文开始的时刻、工具调用开始的时刻：`packages/application/src/services/thread-execution-projection.ts` 里由 `thinkingBoundary`、`outputBoundary`、`streaming.lines` 生成的记录；手机的步骤只取 `tool` 类记录（`clients/apple/Sources/HimawariCore/Execution.swift` 的 `ProcessLine.steps`）。
6. ADR 0299 已经定过“不存每一刻的参数快照”，放弃的做法里写“存流式参数的每一刻快照：记录暴涨，对恢复没有用”，但只落到了工具参数（[ADR 0299 改动前的版本](https://github.com/sixianli/himawari-agent/blob/83ed6acf0034135ee8120adaf62f5397455be2b0/docs/adr/0299-tool-calls-and-command-lifecycle.md#progress)）。
7. 业界做法见[两个问题的回答](#answers)，来源：<https://ai-sdk.dev/docs/ai-sdk-ui/chatbot-resume-streams>（“Streams in Redis expire after a set time”，“Your persistence layer saves the activeStreamId in the chat data”）、<https://docs.langchain.com/oss/python/langgraph/checkpointers>（“LangGraph creates a checkpoint at each super-step boundary”）、<https://docs.temporal.io/encyclopedia/detecting-activity-failures>（“continues receiving Heartbeats from the Activity and remembers the most recent one”）。

<a id="decision"></a>

## 决定

依据产品愿景的“记忆可靠性”之后的“主动性与效率”：持久记录只放恢复和回看用得上的事实，等待时的流畅交给内存。

1. **数据库只记状态变化。** 一次模型调用记开始、结束（带最终消息和用量），中间只记思考开始和结束、正文开始、工具调用开始这几个时刻；这几条只存结构，正文和思考的文字一律清空，工具参数只留路径。输出中的其他更新不写过程记录、不加密存储。记录条数只和步骤数有关，和回答多长无关。工具调用的意图和结果、压缩、这一轮的状态变化照旧。
2. **写文件的进度放在内存里。** 运行时把每个正在写的工具调用的名字、路径、Himawari 给这一步写的那句话和图标（`activity`、`activityIcon`，各截到 200 字）、已写字节数交给 `ExecutionLiveFeed`（每轮只留最新一份，内容变了才更新，消息结束时清掉）。已写字节数是除路径和那句话以外、已经生成的参数值的 UTF-8 字节数；网页文件常常一行很长，行数不随内容涨，所以不用行数。读这一轮的步骤时，进行中的轮次把这份进度附在最后，作为不入库的记录（编号沿用最后一条已存记录，`id` 以 `live:` 开头）；已结束的轮次不附。手机连接的“有变化”标记里多一项内存进度的版本号，已写字节数变了手机也会收到通知。写文件工具（`write`）已经写出的文件内容也只放在 `ExecutionLiveFeed` 里，每个调用只留最新一份，不进数据库，也不放进上面那份进度和 `live:` 记录；变了只把新增的部分用 `thread.execution_tool_content` 事件推给手机（`itemId` 和这一步的工具记录相同，`offset` 是已推的长度），手机刚连上时先收到一份全文，好让写文件时的文件卡片点开能看到已写的部分（2026-12-07，会话页重设计第 3 步 <https://claude.ai/artifact/7cM6semfyB8SKKjJwaBxnJ>）。
3. **服务器重启时输出中的半截内容不保留。** 内存清空后，手机看到的是已经存下的每一步和这一轮的状态；半截内容本来不参与恢复（前提 4）。
4. **门槛。** `packages/runtime-pi/test/pi-runtime-adapter.compat.test.ts` 里“records the same steps for a streamed reply of %i pieces”对 10 段和 1000 段输出断言写进数据库的记录完全相同、且不含输出中的文字；以后谁再把流式进度写进数据库，1000 段那一例就会变红。`test/integration/device-api.test.ts` 经设备接口断言写文件进度能读到、会更新、不入库，结束的轮次不再显示。
5. **完成的一步直接推给手机。** 手机打开一段对话时连上的进度通道（`execution-stream`），不再只发“有变化”让手机整段重读对话、再从头翻这一轮的记录，而是发 `thread.execution_records`：这一轮从上次推到的编号（`afterSequence`）往后新存下的每一步、内存里的写文件进度，以及这一轮的状态和版本号。`product-thread-gateway-adapter.ts` 的 `watchExecution` 只对进行中的轮次读过程记录；打开对话时已经结束的轮次只看它的资源（例如还没收回的电脑），不再把整条过程记录从头扫一遍。资源有变化时才仍发 `thread.execution_changed`。
6. **手机按编号追加。** 手机收到推来的步骤，编号接得上就直接追加（同一条只留一份，写文件进度只留最新一份）；接不上（中间断过线）才从自己已有的最后一条往后补读一次。轮次状态直接改在手边的对话上，只有这一轮结束时才重读一次对话，拿最终回答。这一轮结束前读到的步骤不算完整：结束后再打开步骤页或那一行时补读一次，只有结束之后读到的才不再重读，免得断线错过推送时半截步骤一直留着（事故 I-261209-q8w4）。
7. **那一行说现在在做什么。** 对话里进行中那一行按最新的记录显示：模型还没开始想时写“在准备”，真在想（记到思考开始、还没结束）时才写“在想”，开始写回答时写“在写回答”（回答文字已经在气泡里出现时这一行收起），在做某一步时写 Himawari 给这一步写的那句话。一步做完、模型又开始下一次调用时，这一行跟着换成模型此刻在做的事。步骤页（长按“查看步骤”和“任务”里的每一轮）读同一份记录，推来一步就多一行。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `packages/runtime-pi/test/pi-runtime-adapter.compat.test.ts`「retains thinking-stream boundaries while coalescing deltas」；`packages/runtime-pi/test/pi-runtime-adapter.compat.test.ts`「records the same steps for a streamed reply of %i pieces, however long the reply grows」 | |
| 2 | 已做 | `packages/runtime-pi/test/pi-runtime-adapter.compat.test.ts`「reports a streamed file write as its path, the model's words and icon, the bytes and the text written so far, without storing each moment of it」；`packages/application/test/execution-live-feed.unit.test.ts`「keeps only the latest writing progress of a run and tells watchers it moved」；`packages/application/test/execution-live-feed.unit.test.ts`「pushes only the new text of a file being written, keeps the latest for late watchers, and never stores it as progress」 | |
| 3 | 已做 | `packages/application/test/execution-live-feed.unit.test.ts`「pushes only the new text of a file being written, keeps the latest for late watchers, and never stores it as progress」 | |
| 4 | 已做 | `packages/runtime-pi/test/pi-runtime-adapter.compat.test.ts`「records the same steps for a streamed reply of %i pieces, however long the reply grows」 | |
| 5 | 已做 | `packages/application/test/thread-execution-watch.unit.test.ts`「pushes the new steps of a Run in progress and never scans the Trace of a finished one」；`packages/application/test/thread-execution-watch.unit.test.ts`「does not ask the phone to reread the conversation while a Run only adds steps」 | |
| 6 | 已做 | `clients/apple/Tests/HimawariCoreTests/ExecutionMergeTests.swift`「appendsPushedStepsAfterTheOnesAlreadyShown」；`clients/apple/Tests/HimawariCoreTests/ExecutionMergeTests.swift`「aGapAsksToCatchUpInsteadOfGuessing」；`clients/apple/Tests/HimawariChatTests/RoundStepsRefreshTests.swift`「aRoundWhoseStepsWereReadMidwayShowsItsToolOnceItHasEndedEvenWithoutAnyLiveUpdate」 | |
| 7 | 已做 | `packages/gateway-contracts/test/thread-contracts-v3.contract.test.ts`「[ADR-0395] knows six kinds of round lines, and only a working one carries a clock」；`clients/apple/Tests/HimawariCoreTests/ProcessLineTests.swift`「theServersSixLinesReadBackAndOnlyWorkingCarriesAStartTime」；`clients/apple/Tests/HimawariCoreTests/ProcessLineTests.swift`「aRunKeepsTheNewerOfTwoStepsAtTheSameRevisionAndTheHigherRevisionAlwaysWins」；`clients/apple/Tests/HimawariChatTests/ChatRowsTests.swift`「theLineGivesWayToTheAnswerBeingWrittenAndComesBackWhenItStops」 | |

<a id="options"></a>

## 放弃的做法

- 只做批量写：写入次数少一些，但存的还是每一刻的整条消息，总量仍随长度平方增长。
- 快照节流（隔一段时间存一次）：仍把临时进度写进数据库，间隔是写死的数，长回答照样平方增长。
- 只存新增的字：总量变线性，但条数还是几千，而且没有读者需要它。
- 引入 Redis：Vercel 用它是因为服务没有状态、会开多个实例；Himawari 的生产服务是一个进程，手机连的和跑模型的是同一个进程，内存通道 `ExecutionLiveFeed` 已经在用（正文文字就走它）。以后真要开多个实例再加。
- 只改手机：服务器 90 秒照旧。

<a id="consequences"></a>

## 后果

- 一轮回答写数据库的次数从和输出长度相关，变成只和步骤数相关。
- 服务器在输出中途重启，这一步已经写出的半截文字找不回来，要等模型重新生成。
- 旧版 App 照样能用：它读到的记录变少，写文件进度仍从同一个接口读到。
- 推步骤以后，没更新的旧版 App 不认识 `thread.execution_records`，回答进行中那一行不再跟着动，最终回答照常出现；TestFlight 每次合并都会出新包，装上就好。
