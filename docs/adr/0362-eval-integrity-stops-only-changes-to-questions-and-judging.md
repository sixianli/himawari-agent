---
status: active
document_type: adr
decision_status: proposed
implementation: not_started
supersedes: ""
superseded_by: ""
amends: ""
date: "2026-12-18"
covers: "scripts/evals/integrity.mjs, scripts/evals/suites.mjs, evals/*/suite.json"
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
- **根因还是补丁。** 根因：评测保护（`eval-integrity`，PR 自己删减或放宽评测时要 Andy 回 `/eval-ok` 的检查）按“文件有没有被题集提到”来拦，不看文件是不是判分。跑题命令里出现的脚本、跟判分写在同一个文件里的跑题代码，改一行都算“改了判分”。本方案把判分和跑题在文件上分开、按分开后的范围拦，是根因修法；只给几个文件开白名单是补丁，不做。

<a id="premises"></a>

## 前提

1. 现在跑题命令里出现的文件一律算判分：`scripts/evals/integrity.mjs` 的 `evaluate()` 对 `run.command` 解析出的文件逐个 `add(file, "改了判分脚本")`（`filesForTokens(tokens, base)` 那段）。
2. `judges` 里列的文件改一行就拦：同一函数里 `add(file, head.has(file) ? "改了裁判或判分文件" : "删除了裁判或判分文件")`。
3. 有 7 个题集的 `judges` 和 `questions` 直接写的是 `*-live.eval.ts`，这些文件同时含题目、跑题和判分（`evals/memory-write/suite.json` 等，见[事实](#facts)第 3 条）。
4. 结果记录目前不检查题有没有跑全：`scripts/evals/suites.mjs` 的结果校验只要求 `questions` “至少一项”，没有和题集的题号比。
5. 规则：“评测保护检查 `eval-integrity` 失败时……不为让它通过而改它的范围”（`.claude/rules/owner-standing-rules.md` 授权一节）。这次改范围是 Andy 12-18 在项目聊天里回“要”要求的，不是为某个 PR 过关；卡着的 PR 按新规则重判，该等 Andy 的仍然等。

<a id="facts"></a>

## 事实

1. 12-03 以来评测保护在 36 个 PR 上发过提醒。按条目看，大半是 `scripts/evals/vitest.config.mts`、`vitest.workspace.ts`、`task-tree-live.sh`、`live-harness.ts` 这类跑题文件。
2. 今天卡着的 6 个 PR，在本地用 main 上的检查重跑：1447 只改 `task-tree-live.sh`；1362 改 `task-tree-live.sh` 和 `vitest.config.mts`；1427 改 `live-harness.ts`（被判分文件只以 `import type` 引用）；1448 改了 `gateway-judges.ts` 的裁判结论解析和 `tool-use/judge.ts` 的 `temperature`；1449 改 7 个混写的 `*-live.eval.ts`；1451 改规则集脚本 `github-ruleset.sh`。
3. 1448 不只是管道：裁判结论怎么从回复里取出来、裁判模型的 `temperature`，都会改变判分结果，按本方案仍要 Andy 同意。
4. 从判分文件顺着 `import` 往下找，会走进 `apps/`、`packages/` 的产品代码（混写文件引用了整个运行时，共 94 个产品文件）。所以“判分范围”只能从纯判分文件算起，并且止步于产品代码。

<a id="decision"></a>

## 决定

1. **三块分开。** 每个题集分成题目、判分、跑题三块。题目是 `questions` 列的文件；判分是 `judges` 列的文件，加上它们在评测代码里（不含 `apps/`、`packages/`）用普通 `import` 引到的文件，由检查每次从代码现算，不手写名单；只为类型的 `import type` 不算。`judges` 明写的产品文件照旧算判分。其余都是跑题，包括 `run.command` 里出现的脚本。
2. **只拦题目、判分和门槛。** 评测保护照旧拦：题目改删、判分文件改删、`suite.json` 的题集、门槛、判分方式、每题次数、预算、`run.command` 字符串、`evals/budget.json`、检查自己（`integrity.mjs`、它的工作流、规则集脚本）。不再因为跑题文件改动而拦。
3. **分不清就算判分。** 判分文件里有解析不了的 `import`、`judges` 列的文件找不到、题文件没写题号，都按改了判分或整份题文件处理。
4. **跑题改动不能少跑题。** 结果校验加一条：记成一轮正式成绩的结果，必须含题集里每一道题，每题次数不少于 `run.trials`；跑少了的结果不能记成正式成绩。这条校验属于判分范围，改它要 Andy 同意。这样跑题代码就算被改成只跑一部分，也拿不到正式成绩。
5. **拆开 7 个混写文件。** `background-prompts`、`memory-cascade`、`memory-dream`、`memory-time-scope`、`memory-write`、`owner-intent`、`owner-rule` 的 `*-live.eval.ts`，把题目移到 JSON 题文件（带题号），判分移到 `*-score.mjs`，`*-live.eval.ts` 只留跑题。拆分那个 PR 要 Andy 回一次 `/eval-ok`；检查会列出每道题移动前后内容摘要一致，方便核对。
6. **用真实 PR 证明正反都对。** 测试把 12-03 以来真实被拦的 PR 逐个放进新检查：只改跑题的（1447、1362、1427 等）必须放行；真放宽过评测的（1055 删题集、1059 去掉提示词、1277 去掉裁判、1085 改题、1125 改裁判校准、今天 1448 改裁判解析）必须照旧拦。去掉第 1 条的 `import` 追踪或第 4 条的覆盖校验，对应用例必须失败。

<a id="delivery-order"></a>

## 上线顺序

1. PR 甲：决定 1～4、6。合入后巡检重判打开的 PR：1447、1362、1427 自动变绿；1448、1451 仍等 Andy；1449 等 PR 乙。
2. PR 乙：决定 5，Andy 回一次 `/eval-ok`。合入后 1449 这类只改跑题的改动不再被拦。

<a id="options"></a>

## 放弃的做法

- **回放判分比结果。** 用录好的答案让新旧判分各判一遍、结论一样就放行。26 个题集要各录一套答案，模型裁判每次结论还会浮动，判一次还要花钱；不做。
- **按函数比对。** 只看判分函数有没有改。TypeScript 里函数会被拆、被内联，判断不可靠，分不清时又得退回整文件拦；不如在文件上分开。
- **给跑题文件开白名单。** 写死几个文件名，新加的跑题文件又会被拦，判分文件也可能被误放进名单；不做。
- **跑题部分能作弊的地方。** 跑题代码理论上能把标准答案塞给被测模型。这不是放宽判分而是伪造答题，不在这道检查的范围；题号和题目内容摘要已记在每轮成绩里，事后可查。
