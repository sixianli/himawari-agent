---
status: active
document_type: adr
decision_status: accepted
approved_version: "570d5cf001b3"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgr5WSDx6zjVc2jFyssbN6FLh"
approved_at: "2026-12-24T02:10:30Z"
approved_choice: "同意，照 ADR 0405 改"
implementation: implemented
supersedes: ""
superseded_by: ""
amends: ""
date: "2026-12-24"
covers: "packages/application/src/services/run-retry.ts, packages/application/src/services/context-projection-service.ts, packages/runtime-pi/src/rebuilt-history.ts, scripts/operations/prep-time-gate.mjs"
verified_at: da5a1d9e3bfa1229ffac04734a0ea0e04795f972
---

# ADR 0405：对话读不回时退一轮接着聊，不拿几百条旧消息重拼

<a id="ask"></a>

## 要定什么

**万一又读不回刚才的对话，退回上一轮还好的那份接着聊，不再把整段对话推倒重拼。**

| 出了什么事 | 现在 | 改成 |
| --- | --- | --- |
| 上一轮存的对话读不回 | 整段丢掉，拿最多 1000 条旧问答重拼，常常当场再整理一次，多等约 50 秒 | 用再上一轮的那份，缺的那轮补上问答原文；你察觉不到 |
| 模型服务方拒收这段对话 | 同上 | 同上，只再试一次 |
| 模型服务方一时忙或断线 | 同上，好好的对话也被丢掉 | 对话原样不动，再试一次 |
| 额度用完、钥匙失效 | 同上，白试一次 | 不再试，直接告诉你原因 |

这改的是 2026-11-28 上线的做法（[PR 849](https://github.com/sixianli/himawari-agent/pull/849)）。Andy 当时的原话是“万一某段历史内容让上一轮失败，就再重试一次。如果还不行的话，不用告诉我少带了哪段，告诉我原因。”这句话保留：仍然只再试一次，仍然只在失败时说原因。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做。** Claude Code 把两种失败分开处理：

- 服务方忙、断线：用同一份对话再试。原话：“Claude Code retries transient failures up to 10 times with exponential backoff before showing you an error.”（<https://code.claude.com/docs/en/errors>）
- 对话记录本身坏了：退到坏掉之前。原话：“step back to a checkpoint before the corrupted turn and continue from there”，由用户自己按 `/rewind`（同一页）。

ChatGPT 遇到这种情况怎么做，没有找到官方说明。这里和 Claude Code 的差别是：退一轮由程序自动做，因为 Himawari 的用户在手机上聊天，不该自己去找从哪里退。

**根因还是表面。** 这次读不回的根因是读对话的查询写错了，已由 [PR 1719](https://github.com/sixianli/himawari-agent/pull/1719) 单独改好，12-24 01:33 JST 上线（事故 I-261223-y4bh）。这份方案改的是另一个根因：程序不看失败的原因，一律推倒重拼，而且不留记录。它让一个小错变成每次多等近一分钟，也让同一个错在三小时里发生 5 次却没有任何提示。

<a id="premises"></a>

## 前提

1. 方案写下时不分原因。[当时的 run-coordinator.ts](https://github.com/sixianli/himawari-agent/blob/eab01f37c/packages/application/src/services/run-coordinator.ts) 里 `retryable` 只看这一轮失败了、没动过工具、是第一遍，然后带上 `historyFallback: "thread_messages"` 再跑。
2. 再跑时整段丢掉。[当时的 context-projection-service.ts](https://github.com/sixianli/himawari-agent/blob/eab01f37c/packages/application/src/services/context-projection-service.ts) 去掉存下的对话，只留问答原文。
3. 每一轮都各自存了一份“到这一轮为止的对话”，旧的不删改，能按轮取（`packages/application/src/ports/run-payload-artifacts.ts` 的 `conversationHead`；[ADR 0329](0329-one-append-only-conversation-record-and-run-logs-expire.md)）。
4. 读出一份对话时，程序知道它包含了哪几轮；没包含的轮会用问答原文补在后面（`context-projection-service.ts` 的 `readHistory` 用 `coveredRunIds` 排除已包含的）。所以退一轮不用新的存储，也不会漏掉你说过的话。
5. 服务方忙时，请求层已经自动重发 2 次（[ADR 0297](0297-how-model-calls-work.md#retry)）。
6. 失败记录里已能带真正的内部错误码（[PR 1664](https://github.com/sixianli/himawari-agent/pull/1664)，2026-12-24 00:02 JST 合并）。

<a id="facts"></a>

## 生产上的事实

12-23 20:32 到 23:32 JST 共 5 轮走了重拼。最后一次带了约 760 条旧消息，请求约 48 万 token（模型计长度的单位），超过聊天中途整理旧对话的线（30 万，[ADR 0387](0387-the-main-thread-compacts-while-you-are-away-and-not-while-you-wait.md)），于是当场整理，多等约 50 秒。工具查到的内容和已经加载的工具都没有了。来源：只读生产记录 run-trace 和 run-timeline。

<a id="decision"></a>

## 决定

1. **读不回就退一轮。** 从最近一轮往前，找第一份读得回的对话接着用；之后的几轮用问答原文补上。这在给模型发请求之前做完，不算一次重试。
2. **服务方拒收这段对话，退一轮再试一次。** 上一份对话被服务方收下过，所以新出的问题只可能在最近一轮加进去的内容里。再失败就告诉用户原因。
3. **服务方忙或断线，对话原样不动，再试一次。** 额度用完、钥匙失效不再试，直接说原因。
4. **一份都读不回，才用问答原文重拼，而且限长。** 从新到旧装，最多装到聊天中途整理线的一半，不会一开口就触发整理；同时告诉模型更早的内容可以用查旧对话的工具去翻。
5. **每次都留记录，并且会报警。** 记下是哪种原因、内部错误码、退了几轮。每天清晨读生产耗时的那道检查（`.github/workflows/prep-time.yml`）加一项：前一天出现过退一轮或重拼就报红，照事故处理。

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/integration/unreadable-conversation.test.ts`「answers from the round before the unreadable one, with the unreadable round's own words added」 | |
| 2 | 已做 | `test/integration/unreadable-conversation.test.ts`「leaves out the latest round's record when the provider refuses the conversation: %s」 | |
| 3 | 已做 | `test/integration/model-call-refused-retry.test.ts`「[ADR-0405] sends the same bytes once more when the line dropped mid-answer, books the dropped call and leaves the run resumable」 | |
| 4 | 已做 | `test/integration/unreadable-conversation.test.ts`「rebuilds from the newest words within the limit when no round can be read, and says where the rest is」 | |
| 5 | 已做 | `test/tooling/prep-time-gate.test.mjs`「[ADR-0405] 前一天有一轮的对话读不回、退了一轮，就红，说清是哪一轮；不受别的上限何时生效影响」 | |

<a id="options"></a>

## 放弃的做法

- 只修读对话的那处错，不改这里：下次换一个原因，仍会整段丢掉而且没人知道。
- 逐条找出坏的是哪一条：服务方的报错不一定指明，猜错会丢掉好的内容。退一轮不用猜。
- 读不回时直接报错让用户重发：同一个错会一直在，用户重发也没用。

<a id="consequences"></a>

## 后果

- 退一轮时，那一轮的工具结果会丢，只剩问答原文；比现在丢掉全部少得多。
- 退一轮以后，请求的开头和之前收下过的那份相同，模型服务方存着的开头（缓存）大多还能用；重拼则要整段重付。
- 不改已存的数据，不加数据表，不花额外的钱。

<a id="acceptance"></a>

## 怎么算做好

- 正向：把最近一轮存的对话弄坏，再问一句；回答照常，请求里有前面几轮的工具结果和最近一轮的问答原文，没有触发整理。
- 反向：对话都好、服务方回一次“忙”；再试时发出的内容和第一次逐字相同。
- 反向：对话都好、没有失败；不出现任何退一轮的记录，每天的检查不报红。
- 弄坏一轮后跑每天的检查，它必须报红。
