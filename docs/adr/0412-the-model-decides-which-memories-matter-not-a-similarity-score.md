---
status: active
document_type: adr
decision_status: accepted
approved_version: "5d6798c54c71"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgr6MajYNcedHWoV1F21suGUd"
approved_at: "2026-12-25T07:20:45Z"
approved_choice: "同意，照方案改"
implementation: in_progress
supersedes: ""
superseded_by: ""
amends: "docs/adr/0286-the-main-model-reads-and-writes-memory-itself.md, docs/adr/0300-how-memory-works-now.md"
date: "2026-12-25"
covers: "packages/application/src/services/context-formation-service.ts, packages/memory-engine/src/hybrid-memory-provider.ts, packages/memory-engine/src/conversation-turns.ts, packages/application/src/embedding-profiles.ts, apps/agent-service/src/developer-screens/evals.ts"
verified_at: "d18df2a81e93774bf84e3b922665958aecacb83b"
---

# ADR 0412：每轮只附主模型看不到的，附不附由模型判断，不看相似度分数

<a id="contents"></a>

## 阅读导航

- [定了什么](#ask)
- [两个问题的回答](#answers)
- [前提](#premises)
- [根因](#root-cause)
- [从头推](#first-principles)
- [决定](#decisions)
- [实现对照](#implementation)
- [考试证据](#exam)
- [放弃的做法](#options)
- [后果](#consequences)

一页图：<https://claude.ai/artifact/VgujKe73ojXwmE2HeSXi58>。本文说的“相似度”，是把两句话各变成一串数字再比有多像，得到 0 到 1 的一个分数。“判断模型”是 OpenCode Go 套餐里的 Jev，只做选择题，一次零点几秒（[ADR 0403](0403-judgments-leave-vercel-and-use-the-claude-plan.md)）。“记忆清单”是对话开头附给主模型的那份全部记忆，每条一句话。

<a id="ask"></a>

## 定了什么

Andy 12-25 16:20 JST 同意：每说一句话，只附主模型还看不到、又对回应有用的：清单里已有的记忆不再附第二遍；以前的对话由判断模型逐段看“有没有用”，不再比“字面像不像”。

<a id="answers"></a>

## 两个问题的回答

**ChatGPT 和 Claude 怎么做、用户看到什么。** 都是模型决定用不用。OpenAI：“ChatGPT decides which available information is relevant to a response”，“looks for relevant context when it is likely to improve a response”，用上了就在回答下面列出处（<https://help.openai.com/en/articles/8590148-memory-faq>）。Claude：“can automatically find the saved memory that's relevant and use it in its reply”，搜旧对话时带原对话的链接（<https://support.claude.com/en/articles/11817273>）。Anthropic 给开发者的建议是常驻一份小清单，“serves as an index, which shows Claude what it knows and where to find it”，其余 “read or searched when Claude needs them”（<https://www.anthropic.com/engineering/components-of-agent-memory>）。用户看到的是：问建议时自然带上自己的情况，说“好的”时不会冒出旧事。

**是根因还是表面。** 调相似度门槛是表面：它把两类题此消彼长，见[根因](#root-cause)。本方案去掉了重复附记忆这一步，并换掉挑旧对话的依据。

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

<a id="first-principles"></a>

## 从头推

主模型答得好，只需要两样：该看见的都看见了，没用的没混进来。所以每份资料先问“它是不是已经看见了”，看见了就不必再附；没看见又给不全的，才需要挑。

| 资料 | 主模型看得见吗 | 谁来挑最合适 |
| --- | --- | --- |
| 记忆，清单列得下 | 全看得见 | 主模型自己。它最懂当下在聊什么 |
| 记忆，清单列不下的部分 | 只知道“还有几条没列出” | 先由判断模型挑 |
| 以前的对话 | 看不见，也不知道有什么可查 | 先由判断模型挑，要细节再自己打开 |

比过三种做法：

| 做法 | 记忆 | 旧对话 | 结论 |
| --- | --- | --- | --- |
| 什么都不附，要用时自己查 | 够用 | 公开题 130 道只对 6 道 | 旧对话不行 |
| 记忆和旧对话都挑过再附（本文上一版） | 多附一遍，没有更好 | 同下 | 记忆那半多余 |
| 只附看不见的（选它） | 够用，少一步 | 130 道对 109 道，现在的办法也是 109 道，附的字少到十二分之一 | 选它 |

<a id="decisions"></a>

## 决定

1. **清单里有的记忆，每轮不再附。** 主模型对着完整清单自己挑。
2. **旧对话由判断模型逐段定。** 相似度只负责捞，不再用 0.30 这条线：每轮把最靠前的 100 段旧对话当候选，对每段问一题：回应这句话时，知道它会不会让回应更对、更贴合你？会才附，一段都不会就一段不附，不设分数线。判断时一起给它看最近一轮对话，这样“那他呢”“继续”也判得对。它和别的轮前判断同时问，不一个等一个。
3. **清单列不下的记忆，用同一次判断一起挑。** 现在一条也没有；清单装满以后自动开始，不用再改一次。没有清单的场合也照这条：看不见的才挑。
4. **一秒内没答上来，这轮不附，不让你干等。** 主模型仍有清单，也能自己用 `memory_search`、`conversation_search` 去查；资料里写明“这轮没来得及翻旧对话”。不退回旧的相似度办法，不留两套。
5. **附多少仍归 ADR 0406。** 它管旧对话怎么排版、总共多长；本方案只管哪几段该附。
6. **考试改考结果。** 294 道旧题和 57 条旧成绩一条不删，245 分留作对照。以后记忆题考主模型最终回答有没有用对，旧对话题考挑得对不对，走和真对话同一段代码；再加一套最近一轮有上文的接话题。只在判断题目、模型、检索代码或题集变了时重考，另外每周考一次，防止模型在背后变了；没重考的上线，页面写“没有相关改动，沿用某日成绩”。
7. **补一个真对话的数。** 每周抽真对话，判断附上的旧对话有几成在回答里用上了，写明怎么算的。先拿人工逐条看过的样本核对判断准不准，准了才上页面。内容只留在生产机。

<a id="implementation"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/integration/context-formation.test.ts`「[ADR-0412-D1] never brings a memory again that is already in the list, asks nothing about it, and still marks the related ones as seen」 | |
| 2 | 已做 | `test/integration/conversation-turns.test.ts`「[ADR-0412-D2] offers the closest hundred old conversations with no similarity threshold, so one that shares no words can still be picked」；两场考试都过了（见“编码时的考试”），生产配置 `scripts/delivery-mode/instances/andy-production.json` 上线时打开了 `recallPick`。2026-12-29 06:03 JST 起生产上关过一段：每轮等满 1 秒也没挑成（事故 I-261229-z7fb），更快的写法 12-29 13:58 JST 重考过了，Andy 12-29 15:15 JST 选了“现在打开，加自动刹车”，用到 85% 停，当天重新打开；21:32 JST 他又选了改成 80%，因为照平时用量，停在 85% 时额度约 2027-01-23 就用完，聊天会断。打开时必须写明套餐用到多少就停（`judgments.recallPick.plan`，5 小时、每周、每月任一档到线就停，读不到用量也停，额度重算后自己恢复），免得挤掉聊天：`apps/agent-service/test/plan-usage-brake.unit.test.ts` | |
| 3 | 已做 | `test/integration/context-formation.test.ts`「[ADR-0412-D3] judges the memories the list has no room for together with the old conversations, and brings only the needed ones」；`test/integration/memory-engine-index.test.ts`「[ADR-0412-D3] looks only among the memories it is given, however little they resemble the question, and REVERSE keeps the similarity floor when not told otherwise」 | |
| 4 | 已做 | `test/integration/conversation-turns.test.ts`「[ADR-0412-D4] writes that the old conversations were not all looked through, with whatever was picked, and REVERSE says nothing of the kind when they were」；`packages/runtime-pi/test/turn-material.unit.test.ts`「[ADR-0412-D4] says every time that the old conversations were not looked through, and REVERSE does not send the same passages whole again」；毫秒数是 `test/tooling/production-ops.test.mjs` 里的 `pick_ms`；每天的准备时间检查把它单独判（中位 500 毫秒、最慢一成 1000 毫秒，`ci/prep-time-targets.json` 的 `recallPick`），不混进准备时间：`test/tooling/prep-time-gate.test.mjs`「[ADR-0412] REVERSE：挑得太慢会红；准备的其余部分变慢，也不会被挑旧对话盖住」；ADR 0429 以后你发来的话不等挑完就问模型，这样的轮不从准备时间里减挑的时间，只有等挑完才问的轮才减：同一文件「[ADR-0429] [I-261222-tysi] REVERSE：同样那 15 轮每轮真慢了 0.3 秒就红，不被挑旧对话盖住」 | |
| 5 | 已做 | 挑中的几段仍走 ADR 0406 的排版：`packages/memory-engine/test/conversation-recall.unit.test.ts`「放不下时先不附最不相关的」 | |
| 6 | 已做 | 考试走和真对话同一段代码，判分是 `test/tooling/recall-pick-score.test.mjs`；112 道旧对话题每次合并前免费考，用考试时判断模型的真实回答（`evals/memory-retrieval/recorded-picks.json`），题目说明一改就要求重考。上线后先用 `node scripts/evals/eval.mjs --suite recall-pick --inputs` 把真正要问模型的每道题过一遍（不发出去）算出指纹，变了或这周还没考才重考，因为额度用完没答的那场不算考过，没变就用 `--carry` 记一笔沿用：`test/tooling/eval-after-deploy-workflow.test.mjs`、`test/tooling/eval-suites.test.mjs`；页面写沿用哪天的成绩、旧成绩留作对照：`apps/agent-service/test/developer-pages.unit.test.ts`「上线时没有相关改动就写沿用哪天的成绩，首页那一格也这么写」。原型 <https://claude.ai/artifact/CsTsA1iatRPkrzr3AQ2oa5>（1798194360-a216，Andy 2026-12-25 20:43 JST 同意） | |
| 7 | 没做 | 记录这一半已有：不抽样，每轮回答写完后都在后台判一次，附上的旧对话逐段问判断模型“回答里用上了没有”，按周汇总；生产机上只记运行编号、有没有列为出处、用没用上，不记任何内容，判不出来的单独记，不算没用上：`test/integration/recall-use.test.ts`「[ADR-0412-D7] whether the old conversations given to the model were used in the answer」；读回用运维 `recall-use`：`test/tooling/production-ops-recall-use.test.mjs`。打开前考过 `evals/recall-use/suite.json`：58 段编的旧对话各判 3 遍，第一场没用上的 114 次错 13 次没过（[52296531714](https://github.com/sixianli/himawari-agent/actions/runs/52296531714)），看过错题改了题目说明，第二场 174 次全对（[52297239349](https://github.com/sixianli/himawari-agent/actions/runs/52297239349)），所以它不是从没见过的题；标注是 Claude 写的，没有人复核过，不算人工核对。还差：攒够真对话后人工逐条核对判断准不准，准了再出开发者页原型给 Andy 看。挑旧对话 2026-12-29 06:03 JST 起先关着（见第 2 行），Andy 当天定了不加钱、考试停到 2027-01-24，重新打开后才有数据可核对，所以往后推 | 2027-02-14 |

<a id="exam"></a>

## 考试证据

同样 294 道题，一道没改：

| 做法 | 直接问到的 108 题 | 要联想的 48 题 | 不相关、不该附的 138 题 | 合计 294 |
| --- | --- | --- | --- | --- |
| 现在（开发者页那 57 次） | 107 | 29 | 109 | 245 |
| 判断模型，第 1 遍 | 107 | 48 | 129 | 284 |
| 判断模型，第 2 遍 | 107 | 48 | 128 | 283 |
| 判断模型，第 3 遍 | 106 | 48 | 128 | 282 |

算法和原来一样：附上的里面有该有的那条算对，不相关的题一条没附算对，旧对话只看前五段。运行 [51737174230](https://github.com/sixianli/himawari-agent/actions/runs/51737174230)，没答上来 0 次。联想和不相关两类一起涨，直接问到的和现在差不超过 1 道。更早的第一场（[51727380487](https://github.com/sixianli/himawari-agent/actions/runs/51727380487)）是 278；看过错题后在题目说明里加了一句“‘上面’‘刚才那段’指眼前的对话”，所以第二场的成绩是调过说明之后的，不是从没见过的题。题目不设分数线；把线抬到 600，不相关的多对 6 到 8 题，直接问到的却少 2 到 5 题。考试时判断模型只看到这一句话，候选是题集里的全部记忆或旧对话（24 到 30 条），不是从几千段里捞出来的。

再让主模型（DeepSeek）真的回答 158 题，看回答用没用上该用的记忆，分两场考（“现在”在第一场，“判断模型挑的”在第二场，只附把握过 600 的）：

| 附给主模型的 | 直接 41 题用上 | 联想 39 题用上 | 不相关 78 题没扯进记忆 | 158 题里又想去翻记忆的 |
| --- | --- | --- | --- | --- |
| 清单，加相似度附的（现在） | 32 | 38 | 62 | 21 |
| 只有清单（考了两场） | 32、32 | 39、37 | 64、56 | 31、36 |
| 清单，加判断模型挑的 | 31 | 38 | 63 | 20 |

**这张表说明什么。** 清单全列得下的时候，再附哪几条，回答用没用对都一样，差别在两场之间的波动以内。唯一的差别是少翻几次记忆，但那是考试里没给工具、模型空喊的次数；读到的 95 轮真对话里，它一次也没有翻过记忆。所以清单里有的，不值得每轮再挑一遍。

旧对话那半，用两套公开记忆题考最终回答。每题问一件以前聊过的事：

| 每轮附给主模型的旧对话 | LoCoMo 100 道 | LongMemEval 30 道 | 合计 130 | 平均附多少字 |
| --- | --- | --- | --- | --- |
| 现在：过 0.30 就装，整段照放 | 86 | 23 | 109 | 约 5.3 万 |
| [ADR 0406](0406-recall-keeps-the-owners-words-in-full-and-only-the-start-of-long-answers.md)：过 0.30 就装，长回答只留开头 | 86 | 26 | 112 | 约 3.0 万 |
| 判断模型挑过再附，长回答只留开头 | 84 | 25 | 109 | 约 0.45 万 |
| 什么都不附，给了搜索工具 | 0 | 6 | 6 | 0 |

题是英文的，字数按英文字母算，约为同样内容中文字数的 3.5 倍。后两行是运行 [51741861258](https://github.com/sixianli/himawari-agent/actions/runs/51741861258)，前两行是 ADR 0406 上次考的同一批题（运行 51599310123、51603256920），不是同一天考的。什么都不附的那次，说明里写了“先搜原话再回答，不要猜”，它仍只在 6 道里搜过；那次也没有给记忆清单，所以比真对话更难。

**比 ADR 0406 少 3 道，原因是候选给少了，不是判断模型挑错。** 考试只把最靠前的 40 段给它看。丢的 6 道 LoCoMo 题里，5 道查得到证据排在第几：4 道整个在 40 名以外（第 46 到 75 名），1 道的三段证据有两段在 86、95 名。用上次 1,531 道题的排名算，前 40 段装得下 75% 的证据，前 100 段装得下 86%，再往后几乎不涨。所以候选定为 100 段。编码时用 100 段重考，130 道对 118 道，见下一段。

**编码时的考试（2026-12-25，走和真对话同一段代码，候选 100 段，不设分数线）。** 打开的条件都过了：

| 考什么 | 要求 | 成绩 | 运行 |
| --- | --- | --- | --- |
| 294 道旧题，三遍，每遍直接问到的 | ≥106/108 | 108、108、108 | [51756094291](https://github.com/sixianli/himawari-agent/actions/runs/51756094291) |
| 要联想的 | ≥46/48 | 47、47、47 | 同上 |
| 不相关、不该附的 | ≥125/138 | 131、132、133 | 同上 |
| 36 道接话题，该挑的和不该挑的 | 各 ≥90% | 18/18、18/18，三遍一样 | 同上 |
| 没答上来 | 0 | 0，中位 0.26 秒，95% 在 0.36 秒内 | 同上 |
| 130 道公开题 | ≥112 | 118（LoCoMo 90/100，LongMemEval 28/30），平均附约 0.6 万字 | [51761870904](https://github.com/sixianli/himawari-agent/actions/runs/51761870904)、[51765968910](https://github.com/sixianli/himawari-agent/actions/runs/51765968910) |

两点要知道。294 题之前考过一次没过（51754088402，直接问到的 105、106、105），看过错题后在题目说明里加了一句“点名说到某个人、某样东西，而这一条写的正是它，也算”，所以这份成绩是调过说明之后的。公开题分两次考完：第一次考到 114 道时，判断模型在 18:30 到 18:32 之间突然都没答上来，剩下 16 道 20 分钟后补考，没有一道重考过；当时没记下对方回了什么，原因没查到，现在成绩文件会记。真对话里碰到这种情况，照决定 4 这轮不附。

**“回答用没用对记忆”的过线标准（2026-12-28 定，之后不调低）。** 只考该用上某条记忆的 80 道旧题：至少 60 道的回答用上了该用的那条，最多 4 道没答上来；没答上来的算没对。第一次成绩（[52284140787](https://github.com/sixianli/himawari-agent/actions/runs/52284140787)）是 69 道对、2 道空答案。标准是看过这次成绩后定的，留出的 9 道是给主模型每次回答不一样的余量。另外 78 道不相关的题不再考：记忆清单一直在主模型眼前，它答“你能做什么”时顺带提到你在备考并不算错，逐条看过，那些“用了记忆”的回答大多是这一种，算成答错会让页面上的数字误导人。

<a id="options"></a>

## 放弃的做法

- **调低或调高门槛。** 见上面的表，抬一边就压一边。
- **换更大的向量模型。** 比的仍是像不像。
- **用词表认出“好的”“继续”。** 你定过理解意思交给模型。
- **旧对话也只靠主模型自己查。** 最像 Claude 搜旧对话的做法，也不用多一次判断。但它不知道有什么可查，就不会去查：2026-11-28 的 30 道 LongMemEval 题，给了搜索工具却只在 3 道里用过，对 21 道；自动附的对 26 道（`evals/memory-benchmark/2026-11-28-auto-turns/longmemeval/outcomes.jsonl`）。上面 130 道题的结果更清楚。
- **记忆也挑过再附。** 本文上一版的做法。见上面的表：清单列得下时没有更好。

<a id="consequences"></a>

## 后果

- **代价：每轮晚约 0.7 秒开口。** 这是 2026-12-29 上线后在生产上读到的：19 轮真对话挑一次 627 到 980 毫秒，中位约 730，没有一轮到 1 秒。方案当初按考试估的是 0.2 到 0.5 秒，少算了生产机到判断模型的网络往返，很小的题也要约 0.5 秒。每日核对的中位上限原来照估计定成 500 毫秒，按这 19 轮实测改成 850 毫秒，最慢一成 1000 毫秒不变；850 是协调者在 Andy 定的 1 秒以内选的，不是 Andy 逐条批的。同一天把前后互不相干的准备改成同时做，省了多少现在证明不了：提速前那几轮多半赶上机器正忙着上线。考试里短句题的判断中位 287 毫秒；长的公开题上，每批 40 段的中位在 179 到 492 毫秒之间。100 段分几批同时问，最多等 1 秒。“先开口再动手”那份方案（[PR 1860](https://github.com/sixianli/himawari-agent/pull/1860)）要求要用工具的回答 10 秒内开口，这段时间算在它里面。少附旧对话能省回一点：按那份方案里“28 万 token 每次多等约 2 秒”推算，少读约 1.8 万 token 省约 0.1 秒，抵不掉。这是推算，上线后和它一起读回。准备阶段的计时里把这次判断单列一栏毫秒数，读回时分得清是谁慢。
- 每轮判断的花费约 0.0015 美元（按 40 段 0.0006 美元推算到 100 段），算在套餐里。
- 上线前必须过：294 题让判断模型挑 3 遍，每遍直接不低于 106、联想不低于 46、不相关不低于 125；ADR 0406 用过的 130 道公开题不低于 112；判断没答上来为 0。没过就改题目说明，不降标准。
- 上线后验收，正向：以前聊过膝盖刚动过手术，过后问“周末去哪爬山”，附上的有那一段，回答避开陡坡。反向：说“好的”，一条不附。两样都在真实 App 上截图。
- 要改的文档：[ADR 0286](0286-the-main-model-reads-and-writes-memory-itself.md) 决定 6 里“只看相关度”、[ADR 0300](0300-how-memory-works-now.md#retrieval) 的截断和门槛两条。

[返回目录](#contents)
