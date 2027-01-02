---
status: active
document_type: adr
decision_status: accepted
approved_version: "8ff856cd9715"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrFWguX6Z6LZdUtdBUnCcNH8"
approved_at: "2026-12-22T06:02:17Z"
approved_choice: "看完了，同意"
supersedes: ""
superseded_by: ""
amends: ""
date: "2026-12-22"
covers: "packages/memory-engine/src/hybrid-memory-provider.ts, packages/memory-engine/src/conversation-turns.ts, apps/agent-service/src/production-run-memory.ts, apps/agent-service/src/production-inbox-delivery.ts, packages/application/src/services/run-execution-input-service.ts, packages/application/src/services/context-formation-service.ts"
verified_at: "aa96d6e6381865341c04149b711415e566fedc9a"
---

# ADR 0389：每轮只算一次向量，只拿来的内容去找记忆和旧对话

<a id="contents"></a>

## 阅读导航

- [两个问题的回答](#answers)
- [前提](#premises)
- [事实](#facts)
- [决定](#decision)
- [实现对照](#implementation)
- [预计效果](#expected)
- [放弃的做法](#options)
- [后果](#consequences)

“向量”指本机的小模型把一段文字换成的一串数字，意思相近的文字数字也相近，用来找相关的记忆和以前的对话。“准备”指一轮开始到把请求发给大模型这一段。“后台轮”指新邮件这类外来的事触发、不是 Andy 发消息触发的一轮。

给 Andy 看的一页图：<https://claude.ai/artifact/JYpXQiiS6S5XAebZqL2TrQ>。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。** ChatGPT 不是每条消息都找：“ChatGPT looks for relevant context when it is likely to improve a response”（<https://help.openai.com/en/articles/8590148-memory-faq>）。Claude 找以前的对话是模型自己调的一个工具，相关的已存记忆可以每条消息自动找（<https://support.claude.com/en/articles/11817273>）。OpenAI 的延迟指南建议互不依赖的事同时做、只读的查找提前开始（<https://developers.openai.com/api/docs/guides/latency-optimization>）。三家 App 多久出第一个字，官方没有公布，查不到。

**根因还是表面。** 根因。慢在同一段文字反复算，不准在拿了不该拿的文字去找、又只用上了第一段。本方案把这三处改对，不是调超时或少找几条。

<a id="premises"></a>

## 前提

1. 拿去找的是整条事件消息。`packages/application/src/services/run-execution-input-service.ts` 第 207 行：`memoryQueryRef: promptRef`。后台轮的这条消息开头是固定说明，`packages/prompt-catalog/src/inbox.ts` 的 `INBOX_EVENTS_PREFACE`：“以下是系统送来的事，不是用户说的话……”。
2. 找记忆本来就该分段、每段都用。`packages/memory-engine/src/hybrid-memory-provider.ts` 的 `search` 对每段各找一次，取每条记忆的最好分数；每段 320 字，最多 8 段（`packages/application/src/embedding-profiles.ts` 第 64 行、`packages/memory-engine/src/query-chunks.ts` 第 1 行）。
3. 一轮里几段共用一个调用编号。`apps/agent-service/src/production-run-memory.ts` 的 `embedOnce` 用 `context.embeddingSlot ?? "context-memory-search:v1"`，第二次用同一编号时抛 `EMBEDDING_RESULT_REQUIRES_RECONCILIATION`，那一段只剩按字面找。
4. 找旧对话把整段文字再算一遍。`packages/memory-engine/src/conversation-turns.ts` 的 `recall`：`embedder.embedQuery(input.query)`，不分段。
5. 一次向量超过 3 秒就放弃，这次查找的向量部分为空。`apps/agent-service/src/production-run-memory.ts` 第 31 行：`FIRST_EMBEDDING_ATTEMPT_MS = 3_000`。
6. 每轮自动找不能停。`evals/memory-benchmark/2026-11-28-auto-turns/` 的 `outcomes.jsonl`：只带记忆时 LoCoMo 答对 1213/1540，每轮自动带旧对话时 1404/1540；LongMemEval 30 题是 20 和 26。本方案不动“要不要找”。

<a id="facts"></a>

## 事实

生产机最近 7 天 158 轮（运维动作 `run-timeline`，运行 50979528161，截至 2026-12-22 13:06 JST）：

| 准备时间 | 中位 | 最慢一成 | 其中算向量，中位 |
| --- | --- | --- | --- |
| Andy 发的消息（71 轮） | 0.8 秒 | 1.5 秒以上 | 0.1 秒 |
| 后台轮（85 轮） | 3.7 秒 | 5.4 秒以上 | 2.7 秒 |

后台轮第一次向量（找记忆的第一段）中位 0.63 秒，第二次（找旧对话，整段）中位 2.0 秒。85 轮里有 14 轮的第二次到了 3 秒上限，那次多半白等，按意思找旧对话也落空（按耗时推断，没有逐条读日志）。

第 3 条前提已在本机复现：走真实数据库登记的集成测试里，两段的查询第二段被拒，报的就是上面那个错误码。

免费题集 `evals/memory-retrieval/long-mail.json`（18 封有该找到的记忆、6 封无关的长邮件，30 条记忆），本机向量模型和生产同一个文件，没花钱：

| 找记忆 | 该找的排第一 | 进前三 | 找到 | 6 封无关邮件带回 |
| --- | --- | --- | --- | --- |
| 现在 | 6 | 12 | 15 | 19 条 |
| 只修编号 | 14 | 17 | 17 | 21 条 |
| 本方案 | 15 | 17 | 17 | 18 条 |

| 找旧对话 | 排第一 | 进前五 | 找到 | 6 封无关邮件带回 |
| --- | --- | --- | --- | --- |
| 现在 | 4 | 14 | 15 | 24 段 |
| 本方案 | 11 | 17 | 18 | 29 段 |

题集是编的，只有 24 题。找旧对话那组是把同样 30 条记忆改写成短对话临时测的，还不是仓库里的正式题集。

<a id="decision"></a>

## 决定

1. **只拿来的内容去找。** 用户轮用用户的话，后台轮只用事件自己的内容，不带固定说明和编号。发给大模型的消息一个字不变。
2. **每段都真的用上。** 一轮里每一段有自己的调用编号，同一段重试才算重复。
3. **一轮只算一次。** 找记忆算出的各段向量，找旧对话直接用；旧对话每段各找一次，取最好的分数，不再拿整段重算。
4. **一轮算向量合计最多等 3 秒。** 到点就用已经算好的几段，不整次作废。
5. **门槛。** 三条集成测试走真实数据库登记：两段都拿到向量；一轮里同一段文字只算一次；到 3 秒时前面算好的段仍有结果。找旧对话的题补进仓库的免费题集，和找记忆一起，成绩低于现在就红。上线后按生产新数据收紧 `ci/prep-time-targets.json` 里后台轮的上限。

<a id="implementation"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/integration/owner-messages-inbox.test.ts`「[ADR-0389] looks things up with what came in, while the message she reads stays the same」；`test/integration/inbox-main-thread.test.ts`「[ADR-0389] holds only what the event says as the text to look things up with, and only while the round runs」 |  |
| 2 | 已做 | `test/integration/automatic-memory-embedding.test.ts`「[ADR-0389] gives every part of a long text its own vector, so what the last part is about is found too」 |  |
| 3 | 已做 | `test/integration/automatic-memory-embedding.test.ts`「[ADR-0389] embeds the same text once in a round, and finding past conversations uses those vectors」 |  |
| 4 | 已做 | `test/integration/automatic-memory-embedding.test.ts`「[ADR-0389] stops embedding after three seconds in total and still uses the parts already done」 |  |
| 5 | 已做 | 三条集成测试和找旧对话的题集已进仓库；后台轮的上限照生产新数据收紧：中位 3500 改成 2800 毫秒，最慢一成 5300 改成 4700 毫秒（2026-12-31 15:00 JST 起 59 轮，中位 2254、最慢一成 3749 毫秒起，[运行 53232414932](https://github.com/sixianli/himawari-agent/actions/runs/53232414932)）。超过就红：`test/tooling/prep-time-gate.test.mjs`「只有后台轮变慢时红，而且说清是哪一类」 | |

<a id="expected"></a>

## 预计效果

后台轮准备从中位 3.7 秒降到约 2 秒。这是推算：3.7 秒减去已经在本机改好的叫醒等待（约 0.4 秒），再把 2.7 秒向量换成两段左右（每段约 0.6 秒）。上线后用同一个运维动作读回真数。

Andy 自己发的短消息本来就只有一段，这项改动几乎不省时间；他粘贴长文字时受益和后台轮一样。他的第一个字中位 3.7 秒里约 2.7 秒在等大模型，不在本方案里。

<a id="options"></a>

## 放弃的做法

- **后台轮不找旧对话。** 最快，但“这封邮件和上周聊的那件事有关”就想不起来了。
- **邮件一到先算好向量，再开始这一轮。** 页面上的准备会变短，但从邮件到达到提醒的总时间不变，只是把等待挪了地方。
- **只修编号。** 找记忆变准，但要多算几段，更慢，无关的也带回更多。
- **换更小的向量模型。** 要重算全部已存向量，还要重测准不准，收益没有数据。

<a id="consequences"></a>

## 后果

- 长文字能找到的记忆和旧对话变多，无关的旧对话略多（6 封里从 24 段到 29 段）；上线后看生产附带的份量。
- 实现和三条测试放在同一个 PR。已存的向量不用重算，数据库表不变。
