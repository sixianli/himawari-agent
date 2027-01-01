---
status: active
document_type: adr
decision_status: accepted
approved_version: "1141d4a51d22"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgr2P6i9NbeVBrkAW8VxvL7VM"
approved_at: "2026-12-31T08:05:06Z"
approved_choice: "同意,连错的一起撤回"
supersedes: ""
superseded_by: ""
amends: "docs/adr/0396-the-main-conversation-keeps-one-model-and-only-self-contained-jobs-pick-their-own.md"
date: "2026-12-31"
covers: ""
verified_at: 00333bcd7564df4168214d009fd10a41857a11f5
---

# ADR 0440：后台整理记忆，想多深照考得最好的那一档

<a id="ask"></a>

## 要定什么

**改了一条记忆以后，Himawari 会去改和它有关的别的记忆，这件活现在常常做错。我建议照下面 6 条修，并把线上已经标错、改错的撤回。**

```mermaid
flowchart LR
  A[你改了一条记忆] --> B{是事实变了，<br/>还是只删掉重复的？}
  B -- 只删重复的 --> C[新：什么都不标]
  B -- 事实变了 --> D[新：用考得最好的型号和思考档位]
  D --> E[改对的，改掉]
  D --> F[拿不准的，列给你]
  D -. 没有一种考过线 .-> G[新：先不动你的记忆]
```

| 考试（同一个型号 DeepSeek，每题考 3 遍，3 遍全对才算对） | 不思考 | 低档思考 |
| --- | --- | --- |
| 现在的说明，原来 13 题 | **3**（线上现在这样） | 11 |
| 写清楚的说明，原来 13 题 | 10 | 12 |
| 写清楚的说明，加 5 道照线上样子出的新题，共 18 题 | 14 | **17**（改完这样） |

线上 12-04 到 12-31 的全部记录，逐条判过：

| | 一共 | 错的 |
| --- | --- | --- |
| 自动改写了别的记忆 | 2 条 | 1 条多写了一句没有依据的话，1 条漏掉半句 |
| 标成“可能过时” | 1 条 | 1 条 |
| 标成“拿不准，请你看” | 13 条 | 11 条 |

标错只会在回答下面和记忆页多出提示，不影响它回答时用哪些记忆。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。**

- Claude 在后台不定期整理记忆：“links related notes, merges duplicates, and moves outdated lines under a History heading”（<https://support.claude.com/en/articles/11817273-using-claude-s-chat-search-and-memory-to-build-on-previous-context>）。合并重复和标过时是两件事，不会因为合并了重复就去怀疑别的记忆。
- ChatGPT 也在后台整理，会随时间更新过时的说法，用户看到的是一页摘要，可以改（<https://openai.com/index/chatgpt-memory-dreaming>）。
- 想多深怎么定，Anthropic 的建议是拿自己的活去考：“Evaluate performance on your specific use cases before deploying”（<https://platform.claude.com/docs/en/build-with-claude/effort>）。

**根因还是表面。** 根因，有三个：

1. **线上关着思考，当初考试开着。** 功能 12-04 上线那天就写死了关思考，考试脚本自己发请求，没有关，所以“12/13”考的不是线上那种做法。
2. **说明里两句话含糊。** “有关系但拿不准”没说怎样才算有关系，“删掉一条”没说别的记忆不受影响，所以话题相近的也被标。
3. **每晚合并重复也被当成事实变了。** 删掉重复的那条，会触发一次“去看看别的记忆要不要改”，连留下的那条都会被标成过时。线上 12 处标错里有 6 处是这样来的。

<a id="premises"></a>

## 前提

| 前提 | 来源 |
| --- | --- |
| 后台记忆的活一律关思考 | `apps/agent-service/src/service-main.ts` 里 `generate` 的 `disableThinking: true` |
| 考试成绩已经按“型号＋档位”分开记、分开比，但线上只取型号，丢掉档位 | `packages/application/src/services/examined-model-choice.ts` 的 `fullResults`；`apps/agent-service/src/model-jobs.ts` 的 `run` 只把 `modelRef` 传下去 |
| 现在没有合格线，成绩最好的只有 3/13 也会被选中 | 同上，`bestExaminedModelForJob` |
| 只要记忆进了回收站就触发，不看是不是合并重复 | `packages/persistence-sqlite/src/migrations/20261206224938_memory_cascade_requests_for_imports.sql` 的触发器；`apps/agent-service/src/production-memory-dream.ts` 的 `forget` |
| 回收站里的记忆 7 天后彻底删除 | `packages/gateway-contracts/src/contracts-v2.ts` 的 `MEMORY_TRASH_RETENTION_DAYS` |
| 考试成绩 | 工作流 Eval with Claude (manual) 的运行：52835606150、52902718778（现在的说明）；52914441872、52913929008（写清楚的说明） |
| 线上的条数 | 运维动作 `memory-changes` 的运行 52912105453；对错是我逐条判的，内容不写进公开仓库 |
| 之前定过“小活关不关思考按模型的能力定” | [ADR 0396](0396-the-main-conversation-keeps-one-model-and-only-self-contained-jobs-pick-their-own.md) 决定 10；这份把它改成按考试成绩定 |

<a id="decisions"></a>

## 决定

1. **想多深跟着考试走。** 有考题的后台小活（起标题、情景摘要、每晚整理、合并记忆、步骤结果），考的是“型号＋思考档位”，线上就用考得最好的那一对，不再写死关思考。每个型号从最低一档考起，往上一档，直到多想也不再多对一题以上。还没考过的活，用主对话的模型和它平常的档位。
2. **会改你记忆的活要过线才动手。** 每晚整理和合并记忆，最多错一题才算过线。没有一种过线，就先不改、不标，等考过了再补做，并在运维诊断里报出来。界面不变。
3. **合并重复不算事实变了。** 每晚删掉重复的那条时，不再去怀疑别的记忆；原来由它推出来的记忆，改记成由留下的那条推出来的。
4. **说明写清两句。** 什么叫“有关系”：这次改动让它很可能不再属实，或很可能用不上了；只是话题相近的不标。“删掉一条”：只是不要这一条，不说明别的不对。改写后意思没变的，程序直接不写。
5. **考的和线上用的必须是同一种做法。** 考试和线上从同一处取说明、档位和长度上限，加一道自动检查，两边不一样就不让合并。考题补上照线上样子出的长记忆。
6. **已经错的撤回，只动错的。** 改完上线后，撤掉标错的 12 处标记，去掉多写的那句，补回漏掉的半句；历史都留着，以后还能改回来。另外，每晚整理 12-31 01:00 JST 合并重复时，留下的那条没带上你名字的日文读法，也补回去；被删的那条 1-7 01:00 JST 会彻底删除，所以这一项一同意就先做。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `apps/agent-service/test/model-jobs.unit.test.ts`「[I-261231-cak1] 同一个型号关着思考 3/13、低档 12/13，就用低档」；`test/tooling/exam-plan.test.mjs`「新款从它自己最低的一档考起」 | |
| 2 | 已做 | `apps/agent-service/test/model-jobs.unit.test.ts`「REVERSE [I-261231-cak1] 一种过线的都没有，就不问模型，也不拿主对话的模型顶上」；`apps/agent-service/test/production-memory-background.unit.test.ts`「[ADR-0440] leaves work that changes memories alone until an exam is passed, says so once, and does it afterwards」 | |
| 3 | 已做 | `test/integration/memory-derivations.test.ts`「[ADR-0440] hands what was derived from a merged duplicate to the memory that is kept, and asks no one to doubt it」 | |
| 4 | 已做 | `apps/agent-service/test/prompt-wording.unit.test.ts`「写清什么才算有关系，也写清删掉一条不等于别的记忆不对」；`test/integration/memory-cascade.test.ts`「[ADR-0440] writes nothing when the rewrite says the same words again」 | |
| 5 | 已做 | `test/tooling/exam-asks-like-production.test.ts`「%s，想到 %s 这一档」 | |
| 6 | 已做 | `test/integration/memory-cascade.test.ts`「[ADR-0440] works through a sealed list of corrections once: undoes the batches it names, rewords what is unchanged, and leaves what changed since」 | |

<a id="cost"></a>

## 花多少、慢多少

合并记忆每次约 0.0003 美元，27 天里跑了 33 次。多数约 3 秒，在后台做，不拖慢回答。多考几档，每种活约 0.15 美元（估计），算在已有的每周考试预算里。

<a id="options"></a>

## 放弃的做法

- **只打开思考，不改说明。** 原来的题还错 2 道，合并重复引出的误标一处都不少。
- **只改说明，不打开思考。** 18 题错 4 道。
- **换成主对话在用的 Muse。** 13 题只对 7 道，想得更深也没变好。
- **不再自动改，全列给你确认。** 你要看的提示会更多，和“级联修改”的本意相反（[ADR 0318](0318-memory-corrections-cascade-and-memory-import.md)）。
