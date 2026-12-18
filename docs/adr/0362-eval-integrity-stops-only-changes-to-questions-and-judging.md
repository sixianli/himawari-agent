---
status: active
document_type: adr
decision_status: accepted
approved_version: "2476b458d2b7"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrKXUYYz6YKeFVESvKZvLBAq"
approved_at: "2026-12-18T13:28:44Z"
approved_choice: "同意第二版"
implementation: in_progress
supersedes: ""
superseded_by: ""
amends: ""
date: "2026-12-18"
covers: "scripts/evals/integrity.mjs, scripts/evals/suites.mjs, scripts/evals/eval.mjs, evals/*/suite.json"
verified_at: "0a4dd669ce20f757c073ebc33615c043aa60348a"
---

# ADR 0362：评测保护只拦改题目和改判分的 PR，跑题的改动自动放行

<a id="contents"></a>

## 阅读导航

- [两个问题的回答](#answers)
- [前提](#premises)
- [事实](#facts)
- [决定](#decision)
- [上线顺序](#delivery-order)
- [放弃的做法](#options)

<a id="answers"></a>

## 两个问题的回答

- **大厂怎么做。** 评测框架都把一套评测拆成三块：题目、让被测模型答题的“跑题”部分、判分。英国 AI 安全研究所的 Inspect 写明“一个评测至少由数据集、solver（让模型答题的步骤）和 scorer（判分器）组成”（<https://inspect.aisi.org.uk/tasks.html>）；EleutherAI 的 lm-evaluation-harness 要求题目或判分一有破坏性改动就把题集版本号加一，好让人分清成绩是不是同一把尺子量的（<https://github.com/EleutherAI/lm-evaluation-harness/blob/main/docs/new_task_guide.md>）。要审的是题目和判分，跑题部分照普通代码改。
- **根因还是补丁。** 根因有两层。一是评测保护（`eval-integrity`，PR 删减或放宽评测时要 Andy 回 `/eval-ok` 的检查）按“文件有没有被题集提到”来拦，不看文件是不是判分。二是我们的跑题代码里混着判分：好几个跑题文件自己算最终成绩，算法还是“只除以跑了的题”。所以光改检查不够，要让判分有一份不在跑题代码里的核对，再放行跑题文件。只给几个文件开白名单是补丁，不做。

<a id="premises"></a>

## 前提

1. 现在跑题命令里出现的文件一律算判分：`scripts/evals/integrity.mjs` 的 `evaluate()` 对 `run.command` 解析出的文件逐个 `add(file, "改了判分脚本")`（`filesForTokens(tokens, base)` 那段）。
2. `judges` 里列的文件改一行就拦：同一函数里 `add(file, head.has(file) ? "改了裁判或判分文件" : "删除了裁判或判分文件")`。
3. 有 7 个题集的 `judges` 和 `questions` 直接写的是 `*-live.eval.ts`，这些文件同时含题目、跑题和判分（`evals/memory-write/suite.json` 等）。
4. 结果记录目前不检查题有没有跑全：`scripts/evals/suites.mjs` 的 `resultProblems()` 只要求 `questions` “至少一项”，没有和题集的题号比。
5. 跑题文件自己算成绩：`scripts/evals/task-tree-live.eval.ts` 写结果时 `value: ran.length === 0 ? 0 : passed / ran.length`，`ran` 只含跑了的题；`long-task-live.eval.ts` 同样。它们在 `task-tree`、`long-task` 题集里不算判分文件。
6. 规则：“评测保护检查 `eval-integrity` 失败时……不为让它通过而改它的范围”（`.claude/rules/owner-standing-rules.md` 授权一节）。这次改范围是 Andy 12-18 在项目聊天里回“要”要求的，不是为某个 PR 过关；卡着的 PR 按新规则重判，该等 Andy 的仍然等。

<a id="facts"></a>

## 事实

1. 12-03 以来评测保护在 36 个 PR 上发过提醒。按条目看，大半是 `scripts/evals/vitest.config.mts`、`vitest.workspace.ts`、`task-tree-live.sh`、`live-harness.ts` 这类跑题文件。
2. 今天卡着的 6 个 PR，在本地用 main 上的检查重跑：1447 只改 `task-tree-live.sh`；1362 改 `task-tree-live.sh` 和 `vitest.config.mts`；1427 改 `test/integration/answer-eval/` 下的 `live-harness.ts` 和一个测试；1448 改了 `gateway-judges.ts` 的裁判结论解析和 `tool-use/judge.ts` 的 `temperature`；1449 改 7 个混写的 `*-live.eval.ts`；1451 改规则集脚本 `github-ruleset.sh`。
3. 1448 不只是管道：裁判结论怎么从回复里取出来、裁判模型的 `temperature`，都会改变判分结果。
4. 从判分文件顺着 `import` 往下找，会走进 `apps/`、`packages/` 的产品代码（混写文件引用了整个运行时，共 94 个产品文件）。所以“判分范围”只能从判分文件算起，并且止步于产品代码。
5. 题集 `answer-graders` 的跑法是把 `test/integration/answer-eval/` 整个目录当测试跑，这些测试本身就是判分规则的核对，也不写逐题成绩。1427 改的正是这个目录。
6. 结果的写法不统一：答案评测（`scripts/answer-eval/eval-result.mjs`）和工具评测按“每次通过的比例”算，任务树和长任务按“每题全过的比例”算；8 个题集已经写逐题的次数和通过次数，后台提示词、记忆类等题集不写逐题成绩。

<a id="decision"></a>

## 决定

1. **三块分开。** 每个题集分成题目、判分、跑题三块。题目是 `questions` 列的文件；判分是 `judges` 列的文件，加上它们在评测代码里（不含 `apps/`、`packages/`）用普通 `import` 引到的文件，由检查每次从代码现算，不手写名单；只为类型的 `import type` 不算。`judges` 明写的产品文件照旧算判分。
2. **成绩由受保护的代码算。** `suite.json` 新增一项 `coverage`，写成绩怎么算（“每次通过的比例”或“每题全过的比例”）。写了这一项的题集，`scripts/evals/eval.mjs` 拿到结果后自己核对：题集里每道题都在，每题次数不少于 `run.trials`，再用逐题的次数和通过次数自己算一遍成绩，和结果里写的对不上就不算过。`eval.mjs`、`suites.mjs` 算检查自己的一部分，改它们要 Andy 同意；去掉或改动 `coverage` 也要同意。
3. **只放行有核对的跑题文件。** `run.command` 里出现的文件，只有当用到它的每个题集都写了 `coverage` 时才算跑题、自动放行；有一个题集没写，就照旧算判分。别的不在题目、判分里的文件照旧放行。
4. **只拦题目、判分和门槛。** 评测保护照旧拦：题目改删、判分文件改删、`suite.json` 的题集、门槛、判分方式、每题次数、预算、`run.command` 字符串、`coverage`、`evals/budget.json`、检查自己（`integrity.mjs`、`eval.mjs`、`suites.mjs`、它的工作流、规则集脚本）。
5. **分不清就算判分。** 判分文件里有解析不了的相对 `import`、`judges` 列的文件找不到、题文件没写题号，都按改了判分或整份题文件处理。
6. **先接 8 个已经写逐题成绩的题集。** `tool-use`、`tool-use-holdout`、`conversation-honesty`、`memory-correction`、`proactive-next-step` 按“每次通过的比例”；`task-tree`、`main-thread-workload`、`long-task` 按“每题全过的比例”，并给它们的题文件写明题号。这几个跑题文件里自己算成绩的那段不再算数，以 `eval.mjs` 算的为准。
7. **再拆开 7 个混写文件。** `background-prompts`、`memory-cascade`、`memory-dream`、`memory-time-scope`、`memory-write`、`owner-intent`、`owner-rule`：题目移到带题号的 JSON 题文件，判分移到 `*-score.mjs`，`*-live.eval.ts` 只留跑题并写逐题成绩，再写上 `coverage`。检查会列出每道题移动前后内容摘要一致，方便核对。`answer-graders` 的测试本身就是判分核对，保持整目录算判分。
8. **用真实 PR 证明正反都对。** 测试按 12-03 以来真实被拦的 PR 的文件形状逐个放进新检查：只改有核对的跑题文件的必须放行；真放宽过评测的（1055 删题集、1059 去掉提示词、1277 去掉裁判、1085 改题、1125 改裁判校准、今天 1448 改裁判解析）必须照旧拦；结果少一道题、少跑一次、成绩写高，都必须判不过。去掉第 1 条的 `import` 追踪或第 2 条的核对，对应用例必须失败。

<a id="delivery-order"></a>

## 上线顺序

1. PR 甲：决定 1～6、8。它改了检查自己，要 Andy 回一次 `/eval-ok`。合入后巡检重判打开的 PR：1447 自动变绿；1362（还改了混写题集也用的 `vitest.config.mts`）、1449 等 PR 乙；1427（`answer-graders` 目录）、1448、1451 仍等 Andy。
2. PR 乙：决定 7，Andy 回一次 `/eval-ok`。合入后 `vitest.config.mts` 和这 7 个题集的跑题文件不再被拦。

<a id="options"></a>

## 放弃的做法

- **只改检查、不加核对。** 第一版就是这样；编码时发现跑题文件自己算成绩，放行它们等于放行判分，所以加了第 2 条。
- **回放判分比结果。** 用录好的答案让新旧判分各判一遍、结论一样就放行。26 个题集要各录一套答案，模型裁判每次结论还会浮动，判一次还要花钱；不做。
- **按函数比对。** 只看判分函数有没有改。TypeScript 里函数会被拆、被内联，判断不可靠，分不清时又得退回整文件拦；不如在文件上分开。
- **给跑题文件开白名单。** 写死几个文件名，新加的跑题文件又会被拦，判分文件也可能被误放进名单；不做。
- **跑题部分能作弊的地方。** 跑题代码理论上能把标准答案塞给被测模型。这不是放宽判分而是伪造答题，不在这道检查的范围；题号和题目内容摘要已记在每轮成绩里，事后可查。
