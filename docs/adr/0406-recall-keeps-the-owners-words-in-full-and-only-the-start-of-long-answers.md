---
status: active
document_type: adr
decision_status: accepted
approved_version: "734b1c2e1207"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrQYEds4fcP6gmXMFiWV1Gb5"
approved_at: "2026-12-24T12:49:44Z"
approved_choice: "同意,照方案改"
implementation: implemented
supersedes: ""
superseded_by: ""
amends: "docs/adr/0361-each-round-attaches-only-new-or-changed-material-and-old-recalled-conversations-shrink-at-clearing.md"
date: "2026-12-24"
covers: "packages/memory-engine/src/conversation-recall.ts, packages/memory-engine/src/conversation-turns.ts, packages/runtime-pi/src/turn-material.ts, packages/prompt-catalog/src/memory.ts, apps/agent-service/src/production-conversation-recall.ts"
verified_at: e49cc525943caed7cc20e50b7da9ab97f1160f45
---

# ADR 0406：每轮找回以前的对话，你的话全留，长回答只留开头

<a id="contents"></a>

## 阅读导航

- [要定什么](#ask)
- [两个问题的回答](#answers)
- [前提](#premises)
- [量到的事实](#facts)
- [决定](#decisions)
- [放弃的做法](#options)
- [上线顺序和验收](#delivery-order)
- [后果](#consequences)

“找回”指你每说一句话，程序自动从以前的聊天里挑出相关的几段原话，附在这句话前面给模型看。“一段”指你说的一次话和 Himawari 对它的回答。“token”是模型计长度和计费的单位，一个汉字大约 1 个。“覆盖率”指题目的答案所在的那句原话，有多少真的被附上了。

<a id="ask"></a>

## 要定什么

**每轮自动找回的旧对话里，你说的话全留，Himawari 以前的长回答只留开头，要看全文再打开；一轮最多附 9,000 token。** 现在一轮找回约 1.8 万字，八成是它自己以前的长回答。改后段数一样多，约 8 千字。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。**

- Claude App 不自动附旧对话，由模型去搜，搜索“appear as tool calls during your conversations”（在对话里显示成工具调用，<https://support.claude.com/en/articles/11817273-use-claudes-chat-search-and-memory-to-build-on-previous-context>）。
- ChatGPT 打开“Reference chat history”后会自动带上以前聊天里的相关信息，附多少没有公开（<https://help.openai.com/en/articles/11146739-how-does-reference-saved-memories-work>）。
- Mem0（专做记忆的公司）自报每次约 6,900 token，LoCoMo 92.5 分、LongMemEval 94.4 分（<https://mem0.ai/blog/mem0-the-token-efficient-memory-algorithm>）。
- Anthropic 的原则是“finding the smallest possible set of high-signal tokens”（最少的、最有用的内容），并推荐先附一部分、其余由模型自己去取：“retrieving some data up front for speed, and pursuing further autonomous exploration at its discretion”（<https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents>）。

本方案就是后一种。用户看到的是：回答照常，“参考了以前的这些对话”照常列；需要旧回答的细节时，多一步“打开以前的对话”。

**根因还是表面。** 根因。占地方的不是你说过的话，是 Himawari 自己以前的长回答：一段旧对话被找中，整篇旧回答就跟着进来，占掉大半地方。只把总量砍小，会连有用的一起砍掉；先去掉长回答的后半截，段数不减，总量自然小。

<a id="premises"></a>

## 前提

1. 找回按相关度从高到低，整段往里装，装满为止。`packages/memory-engine/src/conversation-turns.ts` 的 `recall`：“if (used >= input.maximumCharacters) break;”。
2. 上限按字数、跟着窗口走。`apps/agent-service/src/production-conversation-tools.ts`：“DEFAULT_TOOL_RESULT_SHARE = 0.02”，窗口 100 万就是 2 万字；`apps/agent-service/src/tenant-conversation-search.ts` 把同一个 `toolPageCharacters` 传给了找回。这个 2% 本来是给“工具一次返回多少”定的（[ADR 0286](0286-the-main-model-reads-and-writes-memory-itself.md) 决定 6：“工具一次返回不超过 2%”），不是为找回量出来的。
3. Andy 2026-11-25 说过相关记忆“不要设这个上限……那不应该是去优化记忆召回的逻辑和准确度吗？”（同一条决定）。那句说的是记忆，不是旧对话原话；本方案照同样的意思，先让找回的内容更有用，再收总量。
4. 自动找回不能停：[ADR 0361](0361-each-round-attaches-only-new-or-changed-material-and-old-recalled-conversations-shrink-at-clearing.md) 前提 5 记着，打开后 LoCoMo 从 78.8 升到 91.2，LongMemEval 从 70.0 升到 86.7，“模型自己很少主动搜”。
5. 找回的对话可以按编号打开看全文：`packages/prompt-catalog/src/tools.ts` 的 `tools.conversation-open`，“打开以前的一段对话，读某个位置前后的原话”。
6. 前几轮附过、还在上下文里的那几行不再重附，12-24 01:39 JST 已上线（PR 1662，`packages/runtime-pi/src/turn-material.ts`）。

<a id="facts"></a>

## 量到的事实

**生产**（只量字数）

- 12-23 14:22～16:46 JST 的 11 轮（运维运行 51277800231）：平均一轮附 27 段、17,836 字，其中 Himawari 的旧回答 14,077 字（79%），你的话 1,962 字（11%），其余是每段的日期和编号。
- 12-24 01:40～18:00 JST 的 18 轮（运维运行 51551425718，全在去重之后）：重复附的是 0；每轮新附的程序估算中位 4,984、平均 6,239、最多 12,829。估算只有真数的约七成。
- 附过的会一直留在历史里，直到清理。12-24 14:40 JST 那次请求里留着 14 份找回，程序估 68,132，占整个请求 194,057 的三分之一以上（运维运行 51551021456）。

**公开题重放**（用生产的找回代码和同款向量模型，没调用收费模型）

LongMemEval 18 题，32 句证据，旧回答一篇中位约 2,400 个英文字：

| 做法 | 附多少英文字 | 覆盖率 |
| --- | --- | --- |
| 11 月评测时的做法：整段照放，上限 2 万英文字 | 16,882 | 84% |
| 生产现在：整段照放，上限折成 7 万英文字 | 32,757 | 91% |
| **本方案：最相关一段全文，其余长回答只留开头，上限折成 4 万英文字** | **11,541** | **91%** |
| 所有长回答都只留开头 200 字，上限 2 万英文字 | 7,349 | 81% |

LoCoMo 是两个人闲聊，每句都短，留开头不起作用，只看总量。全部 1,531 题：上限 1 万、2 万、3 万英文字时覆盖率是 72%、80.5%、86.6%。再取其中 3 段对话 382 题往上量：2 万是 84.1%，4 万（本方案）是 90.7%，7 万（生产现在）是 93.6%。所以这类短句聊天，本方案比现在少约 3 个百分点，比 11 月评测时高约 7 个。

**换算成 token。** 英文约 4.4 字一个 token，中文约 1 字一个；同样的内容，英文字数约是中文的 3.5 倍（1,299 句英中对照语料）。所以生产的 2 万中文字相当于 7 万英文字，约 1.8 万 token，是 11 月评测时（2 万英文字，约 4,500 token）的约四倍；9,000 token 折成约 4 万英文字，仍是当时的两倍，也多于 Mem0 每次约 6,900。

**套到那 11 轮真实对话上试算**：上限 9,000 token 时原来的 27 段平均放得下 26 段、约 7,200 字（现在 17,836 字）；剩下的地方还能再放一两段，所以按约 8,000 字算，少一半多。上限 7,000 token 时只放得下 22 段。

<a id="decisions"></a>

## 决定

1. **你说的话全留，长回答只留开头。** 找回的每段里，你的原话一字不少；Himawari 的旧回答超过约 80 token 的只留开头，后面标明“后面还有，用 `conversation_open` 看全文”。最相关的那一段例外，回答也给全文。
2. **一轮最多附 9,000 token，按 token 算，不按字数，也不再跟着模型窗口变大。** 窗口小的模型另外不超过窗口的 2%。放不下的，从最不相关的开始不附。
3. **以前只给过开头的，这次排到最相关就补全文。** 已经附过全文的照旧不重附。
4. **不够时让模型自己去翻。** 附的那段话开头说明写清：这里只有开头，回答要用到旧回答的细节、清单或数字时，先打开再答，不凭开头猜。
5. **上线前真模型对比一次，没变差才上。** 新旧两种做法各答 LongMemEval 30 题和 LoCoMo 抽 100 题，再加 6 道“答案在旧回答后半段”的中文题。前两套题新做法答对的比旧做法少 3 题以上就不上线；6 道里至少 5 道要会打开全文再答。

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `packages/memory-engine/test/conversation-recall.unit.test.ts`「最相关的一段连回答都给全文，其余的长回答只给开头，并写明从第几条打开」；`packages/memory-engine/test/conversation-recall.unit.test.ts`「用户的话再长也一字不少」 | |
| 2 | 已做 | `packages/memory-engine/test/conversation-recall.unit.test.ts`「放不下时先不附最不相关的」；`packages/memory-engine/test/conversation-recall.unit.test.ts`「窗口小的模型不超过窗口的 2%，窗口再大也不变多」 | |
| 3 | 已做 | `packages/runtime-pi/test/turn-material.unit.test.ts`「is sent in full once it becomes the closest passage」 | |
| 4 | 已做 | `packages/memory-engine/test/conversation-recall.unit.test.ts`「写明用户的话是全文、长回答只有开头、要细节先打开」 | |
| 5 | 已做 | 2026-12-24 考过，没变差：130 道公开题旧做法答对 109 道、新做法 112 道（LoCoMo 86 对 86，LongMemEval 23 对 26）；6 道“答案在旧回答后半段”的中文题，6 道都打开全文并答对。[129 道](https://github.com/sixianli/himawari-agent/actions/runs/51599310123)，[剩下 1 道](https://github.com/sixianli/himawari-agent/actions/runs/51603256920)。判分的门槛是 `test/tooling/recall-openings-score.test.mjs`「130 道对 112 道以上、比整段照放少对 2 道以内、6 道里 5 道打开并答对才算通过」 | |

<a id="options"></a>

## 放弃的做法

- **只把上限砍小、照样整段放。** 上限 1 万英文字时 LongMemEval 掉到 72%，LoCoMo 掉到 72%。
- **所有长回答都只留开头，包括最相关的那段。** 更省，但最相关那段常要用到回答的细节，覆盖率 81%，低于现在。
- **上限定 7,000 token。** 更省一点，但现在的 27 段只放得下 22 段，LoCoMo 那 382 题掉到 88%。
- **按相似度差距提前截断，或只按相似度排。** 重放过，都不比现在好。
- **停掉自动找回，全交给模型搜。** Claude 是这样，但我们的评测里会掉十几分（前提 4）。
- **先让模型给每段旧对话写一句摘要。** 每轮多一次模型调用和等待，摘要还可能写错；留原文开头没有这两个问题。

<a id="delivery-order"></a>

## 上线顺序和验收

1. 改找回的排版和上限、去重补全文，加门槛测试：你的话不被截；只有最相关一段的回答是全文；中英文都不超过 9,000 token；只给过开头的下次能补全文。反向用例：短回答不加“后面还有”。
2. 决定 5 的对比。用生产现在用的 OpenCode Go 套餐里的 DeepSeek，最多花 1 美元的套餐额度，到上限自动停。
3. 通过才合并上线。上线后看两天：每轮附多少、模型打开旧对话的次数。

<a id="consequences"></a>

## 后果

- 同样的对话，找回的字数少一半多，历史涨得更慢，整理旧对话的次数也会少。前几轮附过的现在已经不重附，去掉重复以后每轮实际再少多少，上线后读回。
- 全是短句的旧聊天，排在很后面的几句可能附不上（上面 LoCoMo 少约 3 个百分点），要靠模型自己去搜。
- 用到旧回答细节时，可能多一次“打开以前的对话”，多等几秒。
- “你好”这种短话仍会附一些旧对话，只是少得多。判断一句话要不要找旧对话得靠模型，会让每句话都多等，这次不做。
- LongMemEval 只有 18 题 32 句证据，样本小；覆盖率也只说明那句话附上了没有，不等于答对；所以有决定 5。
