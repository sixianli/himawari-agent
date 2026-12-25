---
status: active
document_type: adr
decision_status: proposed
implementation: not_started
supersedes: ""
superseded_by: ""
amends: "docs/adr/0286-the-main-model-reads-and-writes-memory-itself.md, docs/adr/0300-how-memory-works-now.md"
date: "2026-12-25"
covers: "packages/application/src/services/context-formation-service.ts, packages/memory-engine/src/hybrid-memory-provider.ts, packages/memory-engine/src/conversation-turns.ts, packages/application/src/embedding-profiles.ts, apps/agent-service/src/developer-screens/evals.ts"
verified_at: 43b3ef65f643945deb18c79f92fe92c014f0c61b
---

# ADR 0412：该用哪条记忆由模型判断，不看相似度分数

<a id="contents"></a>

## 阅读导航

- [要你定什么](#ask)
- [两个问题的回答](#answers)
- [前提](#premises)
- [根因](#root-cause)
- [决定](#decisions)
- [放弃的做法](#options)
- [后果](#consequences)

一页图：<https://claude.ai/artifact/VgujKe73ojXwmE2HeSXi58>。本文说的“相似度”，是把两句话各变成一串数字再比有多像，得到 0 到 1 的一个分数。“判断模型”是 OpenCode Go 套餐里的 Jev，只做选择题，一次零点几秒（[ADR 0403](0403-judgments-leave-vercel-and-use-the-claude-plan.md)）。“记忆清单”是对话开头附给主模型的那份全部记忆，每条一句话。

<a id="ask"></a>

## 要你定什么

每说一句话，该翻出哪几条记忆、哪几段以前的对话，从“字面像不像”改成让判断模型看“对回应这句话有没有用”。

<a id="answers"></a>

## 两个问题的回答

**ChatGPT 和 Claude 怎么做、用户看到什么。** 都是模型决定用不用。OpenAI：“ChatGPT decides which available information is relevant to a response”，“looks for relevant context when it is likely to improve a response”，用上了就在回答下面列出处（<https://help.openai.com/en/articles/8590148-memory-faq>）。Claude：“can automatically find the saved memory that's relevant and use it in its reply”，搜旧对话时带原对话的链接（<https://support.claude.com/en/articles/11817273>）。Anthropic 给开发者的建议是常驻一份小清单，“serves as an index, which shows Claude what it knows and where to find it”，其余 “read or searched when Claude needs them”（<https://www.anthropic.com/engineering/components-of-agent-memory>）。用户看到的是：问建议时自然带上自己的情况，说“好的”时不会冒出旧事。

**是根因还是表面。** 调相似度门槛是表面：它把两类题此消彼长，见[根因](#root-cause)。本方案换掉的是判断的依据。

<a id="premises"></a>

## 前提

1. **现在只看相似度。** `packages/application/src/embedding-profiles.ts:47` 把聊天门槛定为 0.3；`packages/memory-engine/src/hybrid-memory-provider.ts:223` 按它留或丢。旧对话走同一把尺（`packages/memory-engine/src/conversation-turns.ts:488`），过线的一直装到字数上限。
2. **主模型本来就看得到全部记忆。** `packages/application/src/services/owner-profile-service.ts:37` 的清单上限是 10 万字；`packages/application/src/services/context-formation-service.ts:308` 写明清单里的记忆不从每轮附加里排除。生产清单现在 18 条，约 2,000 字，一条不漏。
3. **这套题只考每轮附加的那一步。** 294 道题直接调检索，不经过清单，也不看最终回答。所以“联想 29/48”不等于真对话漏了 19 件。
4. **真对话里，附上的多半没用。** 逐轮看了 12-08 到 12-25 能读到上下文的 58 轮：40 轮一条相关记忆没附；其余 18 轮附了约 30 条，约 8 条有用。有一轮问的是建议，附上的只是字面沾边的一条，回答里真正贴合的几点全来自开头的清单。有用没用是我逐条读的，不是程序算的。
5. **旧对话才是大头。** “新闻”附了 46 段、约 2 万字，“写一个难一点的网页小游戏”附了 48 段、约 1.8 万字。
6. **旧对话不能一刀切。** 自动附旧对话让公开题集 LoCoMo 从 78.8% 升到 91.2%、LongMemEval 从 66.7% 升到 86.7%（`evals/memory-benchmark/2026-11-28-auto-turns`）。
7. **研究结论一致。** RPEval：“semantic similarity alone fails to filter irrelevant memories”（<https://arxiv.org/abs/2601.16621>）。OP-Bench 让模型逐条判留还是丢，乱用记忆的毛病平均改善 29%，LoCoMo 还涨约 3%（<https://arxiv.org/abs/2601.13722>）。
8. **你 11-25 的要求没变。** ADR 0286 决定 6 记着：“不要设这个上限……那不应该是去优化记忆召回的逻辑和准确度吗？”本方案正是改逻辑和准确度，不加条数上限。

<a id="root-cause"></a>

## 根因

相似度回答的是“这两句像不像”，要的答案是“知道这件事，回应会不会不一样”。两者不是一回事：

- 有用但不像：“周末去哪爬山”和“膝盖刚动过手术”。答错的 19 道联想题，该找的记忆多半排在前 4 名，分数却只有 0.13 到 0.29，过不了 0.30。
- 像但没用：“好的”“继续”和几十段旧对话都像；日文邮件的客套话和日文记忆也像。答错的 28 道不相关题都是这样。
- 另 2 道是长邮件里的青霉素过敏，被几百字的其他内容冲淡。

两类分数叠在一起，任何一条线都分不开。同样的题只挪门槛：

| 门槛 | 联想找到（主卷加留出卷 39 题） | 不相关误带（78 题） |
| --- | --- | --- |
| 0.30（现在） | 19 | 1 |
| 0.20 | 32 | 17 |
| 0.10 | 39 | 76 |

**57 次同分**也说清了：题目、模型文件、门槛都固定，计算没有随机，每次上线只是把同一道算术重做一遍。它能发现检索代码被改坏（合并前已有同一道门槛），发现不了真对话变差，也不是 57 次新的证明。

<a id="decisions"></a>

## 决定

1. **相似度只负责捞，不负责定。** 聊天不再用 0.30 这条线。每轮用原来的检索，把最靠前的一批记忆和旧对话当候选。
2. **判断模型逐条定。** 对每条候选回答一题：回应这句话时，知道它会不会让回应更对、更贴合你？会才附，一条都不会就一条不附。判断时一起给它看最近一轮对话，这样“那他呢”“继续”也判得对。它和别的轮前判断同时问，不一个等一个。不再设分数线：它选“会”就附。考试里把线抬到 600，不相关的多对 6 到 8 题，直接问到的却少 2 到 5 题，漏掉你问的比多附一条更糟。
3. **一秒内没答上来，这轮不附，不让你干等。** 主模型仍有完整清单，也能自己用 `memory_search`、`conversation_search` 去查；资料里写明“这轮没来得及翻旧对话”。不退回旧的相似度办法，不留两套。
4. **附多少仍归 ADR 0406。** 它管旧对话怎么排版、总共多长；本方案只管哪几段该附。先按有没有用挑，再按它的长度装。
5. **考试走真路径。** 294 道旧题和 57 条旧成绩一条不删，245 分留作对照。新成绩经过判断模型，走和真对话同一段代码。再加两套：最近一轮有上文的接话题；主模型最终回答有没有用对记忆。只在判断题目、模型、检索代码或题集变了时重考，另外每周考一次防止模型在背后变了；没重考的上线，页面写“没有相关改动，沿用某日成绩”，不再重复记一次。
6. **补一个真对话的数。** 每周抽真对话，判断附上的记忆和旧对话有几成在回答里用上了，写明怎么算的。先拿人工逐条看过的样本核对判断准不准，准了才上页面。内容只留在生产机。

<a id="exam"></a>

### 考试证据

同样 294 道题，一道没改：

| 做法 | 直接问到的 108 题 | 要联想的 48 题 | 不相关、不该附的 138 题 | 合计 294 |
| --- | --- | --- | --- | --- |
| 现在（开发者页那 57 次） | 107 | 29 | 109 | 245 |
| 判断模型，第 1 遍 | 107 | 48 | 129 | 284 |
| 判断模型，第 2 遍 | 107 | 48 | 128 | 283 |
| 判断模型，第 3 遍 | 106 | 48 | 128 | 282 |

算法和原来一样：附上的里面有该有的那条算对，不相关的题一条没附算对，旧对话只看前五段。运行 [51737174230](https://github.com/sixianli/himawari-agent/actions/runs/51737174230)，没答上来 0 次。联想和不相关两类一起涨，直接问到的和现在差不超过 1 道。更早的第一场（[51727380487](https://github.com/sixianli/himawari-agent/actions/runs/51727380487)）是 278；看过错题后在题目说明里加了一句“‘上面’‘刚才那段’指眼前的对话”，所以第二场的成绩是调过说明之后的，不是从没见过的题。考试时判断模型只看到这一句话，候选是题集里的全部记忆或旧对话（24 到 30 条），不是从几千段里捞出来的。

再让主模型（DeepSeek）真的回答 158 题，看回答用没用上该用的记忆，分两场考（“现在”在第一场，“判断模型挑的”在第二场，只附把握过 600 的）：

| 附给主模型的 | 直接 41 题用上 | 联想 39 题用上 | 不相关 78 题没扯进记忆 | 158 题里又想去翻记忆的 |
| --- | --- | --- | --- | --- |
| 清单，加相似度附的（现在） | 32 | 38 | 62 | 21 |
| 只有清单（考了两场） | 32、32 | 39、37 | 64、56 | 31、36 |
| 清单，加判断模型挑的 | 31 | 38 | 63 | 20 |

**这张表说明什么。** 记忆只有几十条、清单全列得下的时候，附哪几条不影响回答用不用得上，差别都在两场之间的波动以内；附上挑好的几条，主模型想再去翻的次数少三到四成，每翻一次你多等几秒。所以你眼下能感觉到的变化主要在旧对话：不再为一句“好的”带上几十段。记忆多到清单列不下时，挑得准才直接影响回答。旧对话那半没有考最终回答，编码时用公开题补上。

<a id="options"></a>

## 放弃的做法

- **调低或调高门槛。** 见上面的表，抬一边就压一边。
- **换更大的向量模型。** 比的仍是像不像。
- **用词表认出“好的”“继续”。** 你定过理解意思交给模型。
- **只靠主模型自己查，每轮什么都不附。** 最像 Claude 搜旧对话的做法，但前提 6 的两套题会掉十几分，而且每查一次你多等几秒。
- **记忆只留清单，每轮只挑旧对话。** 回答一样好，但主模型想再去翻记忆的次数多了一半以上（上表 31、36 次对 20 次）；而且清单迟早列不下。反正同一次判断里顺带就能挑。

<a id="consequences"></a>

## 后果

- **代价：每轮晚约 0.3 秒开口。** 考试里判断中位 287 毫秒，每 20 次里最慢的 1 次超过 375 毫秒，最多等 1 秒。“先开口再动手”那份方案（[PR 1860](https://github.com/sixianli/himawari-agent/pull/1860)）要求要用工具的回答 10 秒内开口，这 0.3 秒算在它里面。少附旧对话能省回一点：按那份方案里“28 万 token 每次多等约 2 秒”推算，少读约 1.8 万 token 省约 0.1 秒，抵不掉。这是推算，上线后和它一起读回。准备阶段的计时里把这次判断单列一栏毫秒数，读回时分得清是谁慢。
- 每轮判断的花费约 0.0003 美元，算在套餐里。
- 上线前必须过：294 题考 3 遍，每遍直接不低于 106、联想不低于 46、不相关不低于 125；ADR 0406 用过的 130 道公开题分数不掉；判断没答上来为 0。没过就改题目说明，不降标准。
- 上线后验收，正向：先记一条“膝盖刚动过手术”，过后问“周末去哪爬山”，附上的有这一条。反向：说“好的”，一条不附。两样都在真实 App 上截图。
- 要改的文档：[ADR 0286](0286-the-main-model-reads-and-writes-memory-itself.md) 决定 6 里“只看相关度”、[ADR 0300](0300-how-memory-works-now.md#retrieval) 的截断和门槛两条。

[返回目录](#contents)
