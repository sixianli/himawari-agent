# 让路和带话：对外的样子

这份只写外面看得到的样子。为什么这样做、要做到什么，看 `docs/adr/0395-each-job-stays-under-the-message-that-asked-for-it.md`。只做服务器部分，App 不动。没写到的你自己定。

## 对话快照里每一轮多一项 `progress`

`GET /api/device/v1/threads/:threadId` 的 `payload.runs[]`，每一轮多一项：

| 字段 | 意思 |
| --- | --- |
| `messageId` | 这一轮为哪句话做的；几句合成一轮时是最后一句；不是用户说的话引起的，是 `null` |
| `forMessageId` | 子任务或交回结果的那一轮，追到最初那句话；普通一轮和 `messageId` 一样 |
| `receivedAt` | 几点收到 |
| `startedAt` | 几点真正开始，没开始是 `null`；等过同意再接着做，不改 |
| `waitedForRunId` | 开始前在等哪一轮，没等过是 `null` |
| `inBackground` | 有没有让到后台 |
| `line` | 六种样子里的哪一种 |

`line` 只有这几种，除了 `working`、`failed`，别的不带任何别的字段：

- `{"kind": "queued"}` 在排队
- `{"kind": "working", "doing": {"activity", "text", "icon", "startedAt", "again"}}` 在做。`activity` 是 `preparing`、`thinking`、`answering`、`step` 之一；`text` 是手上这一步的名字，不是 `step` 时是 `null`；`startedAt` 是手上这一步几点开始；`again` 是同一步刚失败过又在做
- `{"kind": "waiting"}` 在等用户同意
- `{"kind": "failed", "reasonCode", "triedAgain"}` 没做成
- `{"kind": "stopped"}` 停了
- `{"kind": "done"}` 做完了

旧字段照旧发，老 App 还在用。

## 发给模型的内容

有事让到后台还没做完时，新的一轮最后那条用户消息里附上清单，每件写明它那一轮的编号（`runId` 原样）和用户当时那句话，分清“还在做”和“停在等用户同意”。没有这样的事就不附。清单不进以前的消息：写好的历史一个字不改，只往后加。

## 新工具 `background_job_tell`

模型用它把用户这一轮的原话带给后台那件事。

- 参数：`job`（清单里那件的编号）、`withdraw_approval`（true 表示这句话改了它正等同意的内容，旧卡收回）。两个都必填，不收别的。
- 成功回 `{"hears": "now"}`（手上这一步做完就看到）或 `{"hears": "when_it_continues"}`（已经存好，它接着做时看到）。收回了旧卡，多一项 `withdrawn_approvals`，是收回几张。
- 不成回错误码：`UNKNOWN_JOB` 清单里没有这个编号，`JOB_FINISHED` 那件已经结束，`NOTHING_SAID` 这一轮没有用户说的话。
- 那件事看到的是用户的原话，一字不差，放在一条新的用户消息里，和用户平时的话一样用 `<owner-message>` 包着。每句只送一次，服务重启也不丢。
