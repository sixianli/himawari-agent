---
status: active
document_type: adr
decision_status: proposed
implementation: in_progress
supersedes: ""
superseded_by: ""
amends: ""
date: "2026-12-18"
covers: "scripts/evals/integrity.mjs, scripts/evals/suites.mjs, scripts/evals/eval.mjs, evals/*/suite.json"
verified_at: "0a4dd669ce20f757c073ebc33615c043aa60348a"
---

# ADR 0362：评测分成“答题”和“判分”两步，评测保护只拦判分和题目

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

- **大厂怎么做。** 评测框架都把一套评测拆成题目、答题、判分三块，并且判分在答题结束后单独进行。英国 AI 安全研究所的 Inspect 写明“一个评测至少由数据集、solver（让模型答题的步骤）和 scorer（判分器）组成”，答题产生的记录可以事后用 `inspect score` 单独重新判分（<https://inspect.aisi.org.uk/tasks.html>、<https://inspect.aisi.org.uk/scorers.html>）；EleutherAI 的 lm-evaluation-harness 要求题目或判分一有破坏性改动就把题集版本号加一（<https://github.com/EleutherAI/lm-evaluation-harness/blob/main/docs/new_task_guide.md>）。要审的是题目和判分，答题部分照普通代码改。
- **根因还是补丁。** 根因有两层。一是评测保护（`eval-integrity`，PR 删减或放宽评测时要 Andy 回 `/eval-ok` 的检查）按“文件有没有被题集提到”来拦，不看文件是不是判分。二是我们的答题程序自己判分：判分结论在答题程序里组合出来，和答题跑在同一个进程。只要它们在一起，放行答题文件就等于放行判分；在同一进程里拆函数也挡不住（答题程序能改写网络请求、换掉被引用的模块，让裁判“说”通过）。所以要把判分搬到答完题以后的另一个进程，再放行答题文件。给几个文件开白名单、只核对成绩数字，都是补丁，不做。

<a id="premises"></a>

## 前提

1. 现在跑题命令里出现的文件一律算判分：`scripts/evals/integrity.mjs` 的 `evaluate()` 对 `run.command` 解析出的文件逐个 `add(file, "改了判分脚本")`（main 上 `filesForTokens(tokens, base)` 那段）。
2. 判分结论在答题程序里组合：`scripts/evals/task-tree-live.eval.ts` 里 `const ok = scored.ok && stopSent && judged.length === 0;`，然后把 `ok` 写进结果。
3. 第二版只核对结果里的题号、次数和通过数，挡不住答题程序直接写 `ok = true`：在本分支把上面那行改成 `const ok = true;`，第二版的检查输出 `EVAL_INTEGRITY items=0`（12-18 本地复现）。
4. 规则：“评测保护检查 `eval-integrity` 失败时……不为让它通过而改它的范围”（`.claude/rules/owner-standing-rules.md` 授权一节）。这次改范围是 Andy 12-18 在项目聊天里回“要”要求的，不是为某个 PR 过关；卡着的 PR 按新规则重判，该等 Andy 的仍然等。

<a id="facts"></a>

## 事实

1. 12-03 以来评测保护在 36 个 PR 上发过提醒，大半条目是 `scripts/evals/vitest.config.mts`、`vitest.workspace.ts`、`task-tree-live.sh`、`live-harness.ts` 这类答题文件。
2. 能跑的 24 个题集里，判分的位置分四种（12-18 逐个读过）：
   - 已有独立判分文件、答题程序只组合结论：`task-tree`、`main-thread-workload`、`long-task`、`memory-write`、`memory-cascade`、`memory-dream`。
   - 判分在被引用的模块里、答题程序算通过率：`tool-use`、`tool-use-holdout`，答案评测三个（`conversation-honesty`、`memory-correction`、`proactive-next-step`）。
   - 判分写在答题程序里、按全部题的合计判：`owner-intent-check`、`owner-rule`、`proactive`；后台提示词 7 个题集在适配代码里判、不写结果，退出码几乎总是通过。
   - 不判分：`memory-time-scope` 只做记录。`answer-graders` 是判分规则自己的测试，`memory-retrieval` 已经由固定的门槛文件判。
3. 从判分文件顺着 `import` 往下找，会走进 `apps/`、`packages/` 的产品代码（共 94 个产品文件），所以判分范围从判分文件算起、止步于产品代码。
4. 1448 改了裁判结论怎么从回复里取出来和裁判模型的 `temperature`，确实是判分改动。

<a id="decision"></a>

## 决定

1. **答题和判分分两步、两个进程。** `suite.json` 新增 `score: {"command": …, "metric": "trial-pass-rate" | "question-pass-rate"}`。`scripts/evals/eval.mjs` 先跑 `run.command`，它只把每题每次的原始记录（模型回答、调用的工具、状态等）写到 `EVAL_OBSERVATIONS` 指定的文件，不判分；再另起进程跑 `score.command`，它只读这份记录和题文件，调裁判、判每次、每题和合计，写成绩，退出码就是这套题过没过。
2. **`eval.mjs` 最后核对。** 成绩里每道题都在、没有多出的题、每题次数不少于 `run.trials`、通过与否和次数一致、按 `metric` 重算的成绩和写的一致；答题退出码 0、判分退出码 0、核对都过、门槛都过，才算这套题过。原始记录的摘要写进成绩，事后可查。
3. **判分范围由检查现算。** 判分 = `judges` 列的文件 + `score.command` 里的文件 + 它们在评测代码里（不含 `apps/`、`packages/`）用普通 `import` 引到的文件；只为类型的 `import type` 不算。判分代码引用的文件如果这个 PR 新加或删掉，也算判分改动。
4. **只放行有判分步骤的答题文件。** `run.command` 里的文件，只有用到它的每个题集（按 main 上的 `suite.json`）都写了 `score` 时才算答题、自动放行；有一个没写就照旧算判分。别的不在题目、判分里的文件照旧放行。
5. **照旧拦，分不清就算判分。** 题目改删、判分改删、`suite.json` 的题集、门槛、`score`、每题次数、预算、`run.command` 字符串、`evals/budget.json`、检查自己（`integrity.mjs`、`eval.mjs`、`suites.mjs`、它的工作流、规则集脚本）都要 Andy 同意。判分文件里解析不了的相对 `import`、`judges` 列的文件找不到、题文件没写题号，都按改了判分处理。
6. **所有能跑的题集都迁过去，判分规则原样搬、严格程度不变。** 题文件写明题号；按合计判的题集（`owner-intent-check`、`owner-rule`、`proactive`）把合计条件原样搬进判分程序；`memory-time-scope` 的判分只核对记录齐全；`answer-graders` 用只跑它自己判分测试的专用配置；`memory-retrieval` 保持不变。每个迁移 PR 列出每道题迁移前后的内容摘要相同，并真跑一轮，证明每题结论和迁移前一样。
7. **用真实形状证明正反都对。** 测试按 12-03 以来真实被拦的 PR 的文件形状放进新检查：只改答题文件的必须放行；真放宽过评测的（1055 删题集、1059 去掉提示词、1277 去掉裁判、1085 改题、1125 改裁判校准、1448 改裁判解析）必须照旧拦；答题程序写假结论、改写网络请求假冒裁判、只跑部分题、少跑一次、成绩写高，都必须判不过。去掉第 2 条的核对或第 3 条的 `import` 追踪，对应用例必须失败。

<a id="delivery-order"></a>

## 上线顺序

1. PR 甲（PR 1453 重写）：机制本身，加 `task-tree`、`main-thread-workload`、`long-task`、`tool-use`、`tool-use-holdout` 五个题集。它改了检查自己，要 Andy 回一次 `/eval-ok`。合入后巡检重判打开的 PR：只改这五个题集答题文件的（例如 1447）自动变绿。
2. 之后每组一个 PR，各要 Andy 回一次 `/eval-ok`：答案评测三个和 `answer-graders`；记忆三个（`memory-write`、`memory-cascade`、`memory-dream`）；后台提示词 7 个；`owner-intent-check`、`owner-rule`、`proactive`；`memory-time-scope`。全部合入后 `vitest.config.mts` 这类公用答题文件不再被拦。

<a id="options"></a>

## 放弃的做法

- **只核对成绩数字（第二版）。** 答题程序能直接写 `ok = true`，核对数字挡不住（前提 3）。
- **同一进程里把判分拆成函数。** 答题程序能改写网络请求或换掉被引用的模块，判分函数没改也判错；只有分进程能挡。
- **回放判分比结果。** 24 个题集要各录一套答案，模型裁判每次结论还会浮动，判一次还要花钱。
- **按函数比对、给答题文件开白名单。** 函数会被拆、被内联，名单要写死且会漏判分文件。
- **答题程序伪造模型回答。** 这是伪造答题，不是放宽判分，不在这道检查的范围；原始记录的摘要留在成绩里，事后可查。
