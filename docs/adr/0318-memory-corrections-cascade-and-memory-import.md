---
status: active
document_type: adr
decision_status: accepted
supersedes: ""
superseded_by: ""
date: "2026-12-03"
covers: ""
verified_at: "5aeedf0d60be2af5ee74305b06342d53f5cb3ffa"
---

# ADR 0318：改了一个事实，推出来的记忆和规则跟着改；别家 AI 的记忆一次导入

<a id="contents"></a>

## 阅读导航

- [背景](#context)
- [前提](#premises)
- [决定](#decision)
- [实现对照](#implementation-map)
- [业界怎么做](#industry)
- [放弃的做法](#options)
- [后果](#consequences)

<a id="context"></a>

## 背景

PRD v0.3 把“级联修改”列为长期记忆里 Andy 最看重的一项：改了一个事实，由它推出来的记忆和规则跟着改。现在的代码做不到，根因是写记忆时没记下“这条是从哪几条推出来的”：只有整理记忆时的归纳会留下依据，聊天里存的、后台抽取的、导入的都没有，所以改了“我住大阪”，系统找不到受它影响的记忆。已有的触发器只把少数有依据的下游标出来，等主人自己处理，不会改。完整方案和讨论在 [记忆级联修改和导入：方案](https://claude.ai/artifact/2j9bCcsMBrRLvvtd92588v)，Andy 2026-12-03 同意了其中要他定的三件事。

<a id="premises"></a>

## 前提

1. PRD 的要求：[PRD v0.3](https://github.com/sixianli/himawari-agent/blob/2f0f9f248a3a71295db329d8919a2e182c27e8a9/docs/prd-v0.3.md#memory)“有推导记录的，自动改；只是相关、没有推导记录的，交给模型判断，有把握就改，没把握的列给主人”。
2. 愿景：`docs/product-vision.md` 第 63 行“纠正应传播到受其影响的推断与行为。规则不是记忆，是硬性设定”；第 59 行“用户主权 > 边界与可逆性 > 记忆可靠性 > 主动性与效率”。
3. 现有依据只来自归纳：迁移 `packages/persistence-sqlite/src/migrations/0095_correction_propagation.sql` 第 497 到 516 行的触发器只认 `change.action = 'reflect'`，依据表是 `memory_consolidation_change_basis`；标出的下游写进 `memory_review_items`，规则改成待重审（ADR 0300 “改了记忆，推出来的东西跟着重审”一节）。
4. 存记忆将由主模型自己做：ADR 0286 第 1 条；它的第 3 步（实时存）在 2026-12-03 的 main 上还没有写记忆的工具。
5. 导入已有一套：`apps/agent-service/src/memory-import-preview.ts` 解析文件，类别和是否重复由服务端的模型判断（ADR 0300“怎样记下记忆”一节）。

<a id="decision"></a>

## 决定

1. **写的时候就记依据。** 每条记忆写入时带依据：要么是主人原话（现有引文核对），要么是推出它的那几条记忆的编号和版本。主模型的存改工具、做梦、过渡期的后台抽取共用一段写入代码；导入的记忆既不是主人在这里说的原话，也不是推出来的，出处记成它的导入批次，不走这段代码。程序只校验编号存在、属于同一个人、不成环；是不是真的“推出来的”由模型说，不用词表。
2. **数据结构。** 推导关系是有向无环图，存成 SQLite 里的一张边表：每行一条箭头，记上下游记忆的编号和版本、哪一批写的、生效和失效时间；旧箭头不删，只记失效时间。现有归纳的依据迁进这张表。往下找用递归查询（`WITH RECURSIVE`），按先上游后下游的顺序处理。不用图数据库，也不预存全部间接关系：一个人几千条记忆，递归查询毫秒级。
3. **一次级联是一批，在后台跑，不拖慢回答。** 第一档，有推导记录的：沿边找到全部下游，模型带着新依据重写；推不出新说法的只标“已过时”，不编内容。第二档，没有推导记录的：用现有三路检索找过了相关门槛的候选，模型对每条三选一（改并写出新说法、拿不准、无关）；改了的补记一条箭头，拿不准的列给主人。层数、每批条数、候选数的上限写在配置里。
4. **规则按后果分开（Andy 2026-12-03 选定）。** 只管提醒、不对外动手的规则，和记忆一样自动改、可撤回；会发消息、花钱、删东西、改别人看得到的东西的规则，先停用，附上模型改好的版本，主人点一下才生效。算不算“对外动手”由规则类型在 `packages/application/src/rules/rule-types.ts` 里登记的结果决定，程序判断，不靠模型猜。依据“用户主权”：规则是主人定的硬设定，事实变了不等于意愿变了，而对外动作撤不回。
5. **只在连带改了别的记忆时，对话里说一句（Andy 2026-12-03 同意）。** 普通存一条照旧不说；动了主人没直接提到的记忆或规则时，回答下面多一条短消息，列出这一批改了哪几条、哪几条拿不准，带“撤回”。这是 ADR 0286 第 5 条“存记忆不打扰主人”的唯一例外。记忆页另有一区按批列出最近的连带改动。
6. **一键撤回整批。** 撤回把这一批改过的记忆和规则恢复到改之前的版本（用现有的“恢复到任一版”和历史记录），不撤回主人自己那句改动；之后又被改过的条目跳过并说明。
7. **别家 AI 的记忆一次导入。** 照 Claude 的做法：给主人一段提示词，他贴进 ChatGPT 或 Claude，把得到的文字贴回来；现有文件导入保留。模型拆成一句一条并判类别；密码、密钥用现有识别代码拒存；重复的跳过；和已有记忆冲突的不覆盖，走第二档。整次导入在一个数据库事务里，失败什么都不留；成功就是一批，能整批撤回。不加预览确认页。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/integration/memory-write-tools.test.ts`「an inferred memory records what it was worked out from, and changing that fact finds it」；`test/integration/memory-derivations.test.ts`「refuses a basis that makes a cycle, names itself, is empty, is missing, or belongs to someone else」 | |
| 2 | 已做 | `packages/persistence-sqlite/test/memory-derivations-migration.contract.test.ts`「turns the basis of old inferred changes into arrows and ignores other changes」；`test/integration/memory-derivations.test.ts`「follows the arrows down in upstream-first order and up again, and ignores unrelated memories」；`test/integration/memory-derivations.test.ts`「a new revision replaces the old arrows, and the replaced arrows no longer count」 | |
| 3 | 已做 | `test/integration/memory-cascade.test.ts`「rewrites what was derived along the derivation edges, asks about related memories, and leaves the rest」；`test/integration/memory-cascade.test.ts`「marks what was derived from a forgotten memory as possibly stale instead of rewriting it」；`test/integration/memory-cascade.test.ts`「[I-261214-dt9k] follows every cascade still pending after the turn that asked for it has ended, each charged to its own claimed batch」 | |
| 4 | 已做 | `test/integration/memory-cascade.test.ts`「[ADR-0318-rules] updates a reminder-only rule the change made out of date in the same batch, shows it, and the batch undo restores it」；`packages/persistence-sqlite/test/correction-propagation-migration.contract.test.ts`「[ADR-0318-rules] a cascade that suspends a rule with a suggestion lets the owner adopt it in one tap, and the batch undo then no longer touches it」；`packages/application/test/rule-review-service.unit.test.ts`「[ADR-0318-rules] asks the owner only when a type involved acts outside, or is not registered」 | |
| 5 | 已做 | `test/integration/memory-cascade.test.ts`「[I-261216-5cu7] shows the cascade as one line under the reply of the run that made it, lists it on the memory page with the change that started it, and hides both once the batch is undone」；`clients/apple/Tests/HimawariChatTests/MemoryNoticeTests.swift`「aReplyWithoutMemoryChangesShowsNoLine」；`clients/apple/Tests/HimawariManageTests/MemoryChangeBatchTests.swift`「testRecentTidyUpsListBatchesNotUndoneNewestFirst」 | |
| 6 | 已做 | `test/integration/memory-cascade.test.ts`「undoes the whole cascade batch, and the undo does not start another cascade」；`clients/apple/Tests/HimawariManageTests/MemoryChangeBatchTests.swift`「testUndoingABatchSendsItsIdAndReportsWhatChangedLater」 | |
| 7 | 已做 | `test/integration/memory-cascade.test.ts`「[ADR-0318-import] imports what another AI remembered as one batch: passwords never reach a model, repeats and known facts are skipped, and a memory it may contradict is flagged, not overwritten」；`test/integration/memory-cascade.test.ts`「[ADR-0318-import] leaves nothing behind when a part of the paste could not be read, and makes no batch when nothing in it is new」；`clients/apple/Tests/HimawariManageTests/DataTransferTests.swift`「testPastedAnswerIsImportedInOneCommandWithoutAPreview」 | |

<a id="industry"></a>

## 业界怎么做

- ChatGPT（<https://help.openai.com/en/articles/8590148-memory-faq>）和 Claude（<https://support.claude.com/en/articles/12123587-importing-and-exporting-your-memory-from-chatgpt-and-other-ai-providers>）让用户直接改一份记忆摘要；都没有“连带改了哪些”。Claude 的导入是贴一段文字，追加不覆盖。
- Mem0 让模型拿新事实和相似旧记忆比，选 ADD、UPDATE、DELETE 或 NONE（<https://docs.mem0.ai/open-source/features/custom-update-memory-prompt>）；Zep 的 Graphiti 给冲突的旧边记失效时间、不删（<https://blog.getzep.com/beyond-static-knowledge-graphs/>）。两者都只处理直接冲突的那一条，没有沿推导关系往下改，也不告诉用户。
- 记下推导依据、改了前提就重算结论，是真值维护系统的做法（Doyle 1979，<https://doi.org/10.1016/0004-3702(79)90008-0>）。第一档照它做，第二档照 Mem0 和 Graphiti 做，并补上它们没有的告知和整批撤回。

<a id="options"></a>

## 放弃的做法

- **改完事实再全库搜一遍相关的。** 没有依据，只能靠相似度猜，漏改和误改都多，是表面修补；只当第二档兜底。
- **规则也全部自动改。** 已经发出去的消息、付出去的钱撤不回来。
- **规则全部等主人点头。** 只管提醒的规则改错了和记忆一样能撤回，全部等主人会多出不必要的点击。
- **连带改动也不在对话里说、只在记忆页看。** 主人不知道改了什么就没机会撤回；Andy 先选了这个又撤回。
- **上图数据库或闭包表。** 多一套要同步的存储，或者每写一条都要更新一大片，这个规模用不上。
- **旧记忆一次性补依据。** 要对全库跑一遍模型，花钱；旧记忆先全部走第二档。

<a id="consequences"></a>

## 后果

- 依赖 ADR 0286 第 3 步：写入时记依据要和主模型的存改工具一起做。顺序是推导关系表和写入记依据、两档级联和整批撤回、对话消息和规则“一键生效”、粘贴导入，每步一个 PR。
- 新增一套级联评测题（该改、不该改、该列出），量漏改率和误改率，跑分用 OpenCode Go 套餐里的模型；改到检索代码的 PR 还要过 `test/tooling/memory-retrieval-gate.test.ts` 这道免费检索门槛。
- 四步都已做完，现在的做法写在 [ADR 0300](0300-how-memory-works-now.md#downstream)。现有规则类型都只提醒，所以规则页上主人采用停用规则改法的按钮等第一种会对外动手的规则类型上线时再做。
