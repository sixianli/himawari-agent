---
status: active
document_type: adr
decision_status: accepted
approved_version: "92ba155dd00a"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrKqf5f8ydMy8zHRsKm2XbL9"
approved_at: "2026-12-18T07:48:06Z"
approved_choice: "看完了，同意"
implementation: implemented
supersedes: ""
superseded_by: ""
amends: "docs/adr/0339-the-main-thread-keeps-its-prompt-cache-warm-and-sent-history-stays-put.md"
date: "2026-12-18"
covers: "packages/runtime-pi/src/pi-runtime-adapter.ts, packages/runtime-pi/src/runtime-environment-block.ts, packages/runtime-pi/src/memory-snapshot-block.ts, packages/runtime-pi/src/tool-result-clearing.ts, packages/runtime-pi/src/request-parts.ts, packages/prompt-catalog/src/runtime.ts, packages/application/src/services/context-formation-service.ts, apps/agent-service/src/developer-screens/run.ts"
verified_at: "976a7e92171ddb458b0d5752bbe6c0bf721a4432"
---

# ADR 0361：每轮只附新的和变了的资料，旧轮找回的对话在清理时换成能取回的短条

<a id="contents"></a>

## 阅读导航

- [两个问题的回答](#answers)
- [前提](#premises)
- [生产上的事实](#facts)
- [决定](#decision)
- [实现对照](#implementation-map)
- [预计效果](#expected)
- [上线顺序](#delivery-order)
- [放弃的做法](#options)
- [后果](#consequences)

本文的“资料”指每轮附在你消息前面、`<himawari-context>` 标签里的那一段：当地时间、你立的规矩（owner-rules）、近期安排（owner-agenda）、找到的几条记忆（memory）、记忆清单（memory-snapshot）、记忆变化（memory-changes）、自动找回的以前对话原话（conversation-recall）、运行环境说明（runtime-environment，写着能不能用电脑、能不能搜网页这类情况）。“token”是模型计费和计长度的单位，一个汉字大约 1 个。“一代”指从新对话或上一次压缩之后开始、到下一次压缩为止的这段对话。“缓存”指模型服务方的提示词缓存：请求开头和上一次逐字相同的那一段按很低的价钱收。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。** 常驻的说明在一段对话里只放一次，要用的细节按需取，旧的取回结果用完就清。Claude Code 的项目说明“Claude reads them at the start of every session”，子目录的说明“loads each one once Claude reads, writes, or edits another file in that subdirectory”，压缩后再重新放一次（<https://code.claude.com/docs/en/memory>）；它不在每轮消息前重贴一遍。Anthropic 的记忆工具文档：“Rather than loading all relevant information up front, an agent records what it learns in memory files and reads them back on demand”（<https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool>）。Anthropic 的上下文工程文章把“清掉对话深处旧的工具结果”称为最安全、最轻的一种压缩，理由是模型很少需要再看原文（<https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents>）。Himawari 自己的 [ADR 0332](0332-attached-files-go-whole-into-your-computer-and-himawari-reads-them-on-demand.md) 对附件也是这个做法：“之后的轮次历史里只带文件卡，不再每轮重贴全文”。用户看到的是：回答照常；开发者页“以前的对话”那一块明显变小，同样的聊天更晚才压缩。

**根因还是表面。** 根因。“以前的对话”大，不是因为聊得多，而是每轮都把资料整段重附一遍、留在历史里：生产上 44 轮里，资料有 34% 和上一轮附的一模一样，45% 是以前附过的；最大的一块“找回的以前对话”一次 1.2 万 token 以上，用过之后一直留在历史里直到压缩。本方案改的是“附什么、附过的留多久”，不是删资料或调页面上的数。

<a id="premises"></a>

## 前提

1. 发出去的内容只追加。`.agents/instructions/prompt-prefix.md` 第 4 条：“发过的内容（系统提示、工具定义、每一条历史消息）不改、不重排、不删，只在末尾追加。例外只有 [ADR 0303] 写明的换新、压缩和成批清理旧工具结果。”第 13 条：“清理旧工具结果要成批、少做、能取回原文。”所以“不重附”只影响新的一轮，不碰发过的历史；“清掉旧的找回对话”必须并进已有的成批清理，不能另开一次改写。
2. 清理的时机已经定了。[ADR 0339](0339-the-main-thread-keeps-its-prompt-cache-warm-and-sent-history-stays-put.md) 决定 4：“清理旧工具结果只在两种时候做：这一轮开头缓存已经过期……并且超过清理线；或者上下文到了压缩线，必须腾地方……清了哪些记在对话历史里，之后每次请求照记录重放。”
3. 资料段已经声明旧的作废。`packages/prompt-catalog/src/runtime.ts` 的 `CHAT_TURN_CONTEXT_PREFACE` 原话：“更早的消息里附的时间和资料只反映当时，不代表现在，以本条消息里的为准；有两个例外：运行环境说明，最近附上的那份一直有效，直到附上新的一份；记忆清单，最近附上的那份一直有效”。也就是说，模型已经被告知旧轮资料过时，只有两种例外按“最近一份有效”处理。
4. “只附变了的”已经有两种资料在做。`packages/runtime-pi/src/runtime-environment-block.ts` 的 `splitRuntimeEnvironment` 在和历史里上一份相同时不附（`previous === current.content ? undefined : environment`）；`packages/runtime-pi/src/memory-snapshot-block.ts` 的 `splitMemorySnapshot` 在历史里已有记忆清单时只附“记忆变化”。其余几种（规矩、近期安排、记忆、找回的对话、时间前言）每轮整段重附。
5. 自动找回以前的对话不能停。项目记忆 `/conversation-recall-noise-2026-12-06.md` 记的评测：11-28 打开每轮自动带原话后，LoCoMo 从 78.8 升到 91.2，LME 从 70.0 升到 86.7，模型自己很少主动搜。本方案只动“找回的原话在以后各轮留多久”，不动“这一轮要不要找”。
6. 找回的对话能按编号再打开。`packages/prompt-catalog/src/tools.ts` 的 `tools.conversation-open`：“打开以前的一段对话，读某个位置前后的原话。conversationId 和 sequence 取自 conversation_search 的结果”。

<a id="facts"></a>

## 生产上的事实

来源：运维动作 `tool-context`（PR 1413、1420、1423、1426），运行 50246269943（2026-12-18 07:2x UTC）读生产库。每次请求各部分的大小从 12-16 23:05 UTC 起才有记录，有资料的主对话轮 44 轮。下面是估算值（`approximateTokens`，约为回执真数的 71%）；“和上一轮相同”是摘要和这位主人上一轮附的同一块相同，“以前附过”是这位主人以前任何一轮附过（不分代，所以含压缩后合理的重附）。

| 资料 | 附了几轮 | 合计 | 和上一轮相同 | 以前附过 | 不同版本数 |
| --- | --- | --- | --- | --- | --- |
| 找回的以前对话 | 25 | 77,074 | 4,212 | 12,636 | 7（常见一份 702，被触发时约 12,563） |
| 运行环境说明 | 35 | 46,313 | 38,056（82%） | 39,366 | 6（每份约 1,385） |
| 时间（含固定前言） | 44 | 10,472 | 0 | 0 | 44（每份 238） |
| 记忆 | 62 | 7,540 | 3,281 | 6,750 | 6 |
| 你立的规矩 | 44 | 7,436 | 6,422 | 7,098 | 2 |
| 记忆清单 | 5 | 6,753 | 0 | 2,720 | 3 |
| 近期安排 | 23 | 2,553 | 2,442 | 2,442 | 1 |
| 合计 | | 158,210 | 54,413（34%） | 71,012（45%） | |

- 每轮附的资料平均约 3,600（真数约 5,000）。“以前的对话”里历史资料中位 33,262（运行 50227443947），约占历史的七成，就是这些每轮的资料攒下来的。
- **运行环境说明的“只附变了的”在生产上没起作用。** 代码写的是和上一份相同就不附，可 35 次里 82% 的份量和上一轮附的完全相同。是哪一步认不出上一份，还没复现；编码时先用生产存下的真实消息复现（见[上线顺序](#delivery-order)第 1 步）。
- 时间那一块每轮 238，其中约 200 是每轮都一样的固定前言（前提 3 那段话）。

<a id="decision"></a>

## 决定

1. **一代里附过、没变的资料不再重附。** 规矩、近期安排、每条记忆、找回的对话，都照运行环境说明和记忆清单现在的做法：程序看这一代历史里已经附过的那份（按内容摘要比，不按位置），相同就不附，变了才附新的一份。压缩后的新一代第一轮全部重附一次（和 Claude Code 压缩后重放项目说明一样）。“哪些已附过”从这一代的历史消息里读，不另存状态，所以和历史永远一致。
2. **修好运行环境说明的去重，并加门槛。** 先用生产存下的真实历史消息复现“上一份认不出”，找到根因再修；门槛测试用这份真实消息的形状（不是测试里手拼的形状），反向用例是去掉修复后必须失败。生产事实 82% 的重复是一次没被发现的缺陷，按事故记（`npm run incident:new`），提交写事故号。
3. **固定前言只说一次，并说清“没变就不重附”。** `CHAT_TURN_CONTEXT_PREFACE` 移到系统提示的固定部分（按 [ADR 0321](0321-prompt-changes-reach-the-main-thread-and-get-evaluated.md)，只对新对话和压缩后的第一轮生效），措辞改为：每种资料以这一代里最近附上的那份为准，没变的不会重附；时间每轮都附。每轮的资料段只留时间一行和变了的资料。
4. **旧轮找回的对话在成批清理时换成短条。** 找回的以前对话和工具结果一样算“可清理”：只在 ADR 0339 决定 4 的两个时机、随同一次清理一起做，换成一行短条，写明当时找回了哪些对话（conversationId 和 sequence）、可以用 `conversation_open` 再打开；这一轮自己的找回排在最后清。清了哪些照 0339 记在历史里、之后照记录重放。不为它单独改写历史，所以不多丢一次缓存。
5. **开发者页“以前的对话”可以点开看分项。** 点开分成“以前各轮附的资料（按种类）”“你说的话”“回答”“工具调用和结果”，数字来自 `request-parts.ts` 记的同一份请求；为此历史里的资料不再记成一整块 `turn-context`，按种类拆开记。界面改动先出可点原型给你看，同意后再写。
6. **门槛。** `check:prompt-prefix`（`packages/runtime-pi/test/prompt-prefix.compat.test.ts`）加用例：同一代连续几轮资料不变时，第二轮起资料段里只有时间；某条记忆变了只附那一条；压缩后第一轮全部重附；每次请求仍以前一次请求开头。清理用例：找回的对话只在清理时机被换成短条，短条里的编号能被 `conversation_open` 打开。运维 `tool-context` 的“和上一轮相同”份量上线后读回，除压缩后的第一轮外应接近 0。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `packages/runtime-pi/test/prompt-prefix.compat.test.ts`「sends only the time when nothing changed, only the changed item, an emptied standing item once, and everything again after compaction」；`packages/runtime-pi/test/turn-material.unit.test.ts`「only looks at the generation after the last compaction summary」 | |
| 2 | 已做 | `packages/runtime-pi/test/prompt-prefix.compat.test.ts`「[I-261218-jwws] sends an unchanged runtime environment once even when it names a UTC instant the turn shows in the owner's time zone」 | |
| 3 | 已做 | `packages/runtime-pi/test/prompt-prefix.compat.test.ts`「sends only the time when nothing changed, only the changed item, an emptied standing item once, and everything again after compaction」 | |
| 4 | 已做 | `packages/runtime-pi/test/tool-result-clearing.unit.test.ts`「[ADR-0361-D4] old recalled conversations shrink together with old tool results」；`packages/runtime-pi/test/prompt-prefix.compat.test.ts`「[CLEAR-8] [ADR-0361-D4] a recall from an earlier turn shrinks to a note in the same clearing, and requests only append before and after it」] | |
| 5 | 已做 | `apps/agent-service/test/developer-run-screens.unit.test.ts`「splits the material earlier turns carried by kind, largest first, and opens each kind's text」；`clients/apple/App/UITests/SettingsPagesTests.swift`「testEarlierMaterialListsEachKindAndOpensItsText」 | |
| 6 | 已做 | `packages/runtime-pi/test/prompt-prefix.compat.test.ts`「sends only the time when nothing changed, only the changed item, an emptied standing item once, and everything again after compaction」；`packages/runtime-pi/test/prompt-prefix.compat.test.ts`「[CLEAR-8] [ADR-0361-D4] a recall from an earlier turn shrinks to a note in the same clearing, and requests only append before and after it」]；`npm run check:prompt-prefix` | |

<a id="expected"></a>

## 预计效果

按上表粗算：决定 1、2 去掉“和上一轮相同”的 34%，并让以前附过的那些不再在后面各轮重复出现；决定 3 每轮再省约 200。每轮新附的资料从平均约 3,600 降到约 1,800（估算值），其中多数是这一轮真正新找回的对话。决定 4 让那些 1.2 万一块的找回原话在清理时机之后只剩一行。历史里的资料按现在每代十几轮算，中位从约 3.3 万（估算）降到约 1 万上下，“以前的对话”大约少 2 万多（真数约 3 万）。确切数字上线后用 `tool-context` 读回。

<a id="delivery-order"></a>

## 上线顺序

1. 复现并修运行环境说明的去重（决定 2）：用运维 `eval-chats` 导出的真实主对话（只读、加密传出）拿到一条带运行环境说明的历史消息，写成测试复现，修好后门槛通过。
2. 决定 1 的通用去重和决定 3 的前言改动，加决定 6 的门槛。
3. 决定 4 并进 ADR 0339 的清理，加清理门槛。
4. 开发者页决定 5（先出可点原型给你看，同意后再写）。
5. 评测：用能力题集和长任务题集各跑开、关两遍，重点看要用以前对话和记忆的题有没有掉分；开跑前报费用和用哪把 key。不降才在生产打开。

<a id="options"></a>

## 放弃的做法

- **停掉每轮自动找回以前的对话，全交给模型自己搜。** 最省，但前提 5 的评测说明模型很少主动搜，记忆题会掉十几分。
- **每轮把旧轮资料从历史里删掉。** 每删一次整段缓存重算，违反只追加规则；决定 4 只在已有的清理时机顺带做。
- **把规矩、近期安排放进系统提示。** 它们会变，放进系统提示一变就整段缓存重算；按一代附一次、变了再附，效果一样且不动开头。
- **只把资料写短。** 能省一些，但重复附的问题还在，找回的长原话也照样一直留着。

<a id="consequences"></a>

## 后果

- “以前的对话”变小，同样的聊天更晚压缩；资料段每轮更短，第一个字出来得稍快。
- 模型要靠“这一代里最近附上的那份”理解规矩、安排和记忆，这一点写进固定前言；评测通过才打开。
- 旧轮找回的原话被清掉后，模型要再看得用 `conversation_open`，多一次工具调用。
- `.agents/instructions/prompt-prefix.md` 第 2 条“每轮会变的值……只放在最后一条用户消息里”不变；第 13 条要补一句：可清理的除旧工具结果外，还有旧轮自动找回的以前对话。
