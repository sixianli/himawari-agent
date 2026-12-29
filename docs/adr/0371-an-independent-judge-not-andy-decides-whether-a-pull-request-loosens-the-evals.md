---
status: active
document_type: adr
decision_status: accepted
approved_version: "42899145a23e"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrCFVd1BgNpzxRjx5uZfzrD6"
approved_at: "2026-12-21T21:52:02Z"
approved_choice: "同意(版本 42899145a23e)"
supersedes: ""
superseded_by: ""
amends: ""
date: "2026-12-22"
covers: "scripts/evals/integrity.mjs, scripts/evals/integrity-judge.mjs, scripts/evals/integrity-judge.md, scripts/evals/integrity-exam.mjs, scripts/evals/integrity-exam-cases.json, .github/workflows/eval-integrity.yml, .claude/rules/owner-standing-rules.md"
verified_at: "d983b7394ddbe3b8b34cf5085c9b99776e09d8e5"
---

# ADR 0371：评测有没有被改松，由独立裁判判，不再每次找 Andy

<a id="contents"></a>

## 阅读导航

- [两个问题的回答](#answers)
- [前提](#premises)
- [决定](#decision)
- [暂停中](#paused)
- [实现对照](#implementation)
- [花多少钱](#cost)
- [放弃的做法](#options)
- [做不到的](#limits)

本文的“评测保护”指 `eval-integrity`：PR 把评测改松就标红、挡住合并的检查；在这份决定之前，PR 一碰评测就红，要 Andy 在 PR 里回 `/eval-ok` 才变绿。“裁判”指一次单独的模型调用，它和写代码的线程不共享对话，只看改动本身。“改松”指同一份回答，旧评测判不过、新评测会判过，或者题变少、变容易、跑的次数变少。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做。** 都不让人逐次点，改由和干活的 AI 分开的另一个 AI 审，拿不准就不放行。

- OpenAI Codex 的 Auto-review：另开一个审查 agent 决定越界的动作能不能做，被拒时把理由退给干活的 agent，让它换更安全的做法；停下来等人的次数约为逐次点同意的二百分之一（<https://openai.com/safety-alignment/auto-review/>）。
- Anthropic Claude Code 的 auto mode：用户本来就会同意 93% 的询问，点多了就不再细看；改由分类模型判，它看不到干活的 agent 自己说的话，免得被说服。它也写明会漏：真实的越界动作漏掉 17%（<https://www.anthropic.com/engineering/claude-code-auto-mode>）。
- Chromium 的 Rubber-Stamper：机器人按规则放行无害的改动和原样撤回，不合规则的写明理由退给作者（<https://chromium.googlesource.com/infra/infra/+/refs/heads/main/go/src/infra/appengine/rubber-stamper/README.md>）。

**根因还是表面。** 根因有两个。一是原来的检查问的是“碰没碰这个文件”，不是“有没有改松”：PR 1510 只在 `scripts/evals/vitest.config.mts` 里登记了一个新测试文件，一行，也要 Andy 点。二是把判断交给了看不出松紧的人：提醒里只有文件名。12-05 到 12-21 有 42 个 PR 被拦，Andy 回了 55 次，没有一次拒绝；其中 PR 1055 删掉了“回看对话”题集，而被测的代码当时还在，照样点过去了。只放行“纯新增”是表面修补：碰评测的 PR 大多是改接线和改名，有增有删，仍然要点。

<a id="premises"></a>

## 前提

1. 检查和说明都来自 main，不用 PR 自己带的版本：`.github/workflows/eval-integrity.yml` 的 checkout 写着 `ref: main`。
2. 跑题命令提到的文件一改就算“改了判分脚本”：`scripts/evals/integrity.mjs` 的 `add(file, head.has(file) ? "改了判分脚本" : "删除了判分脚本")`。
3. 线程在 GitHub 上的身份就是 Andy 的账号；检查靠评论里的 `performed_via_github_app` 是不是空来区分（同文件 `decide()`）。线程经 Claude 的 GitHub App 发的评论带标记，Andy 自己发的不带。
4. 规则：“不自己在 PR 里发 `/eval-ok`，不为让它通过而改它的范围”（`.claude/rules/owner-standing-rules.md` 授权一节）。这次是 Andy 2026-12-22 在项目聊天要求改：“我不想频繁的，就是介入介入模型的工作”。它取代他 12-18 定的“保持现状”。
5. 上一份方案（PR 1453，已关）想把判分和答题拆成两个进程再放行答题文件，要分六组迁移全部题集，每组还要 Andy 点一次，迁完仍要他审判分改动。本方案不需要迁移。

<a id="decision"></a>

## 决定

1. **先由程序列事实，再由裁判判松紧。** 程序照旧找出碰到评测的改动；一处没有就直接通过。有，就交给裁判，不再找 Andy。
2. **裁判和作者隔开。** 裁判的程序和说明只用 main 上的版本；它只看旧文件、新文件、差异和程序列出的事实，看不到 PR 标题、说明、提交说明、评论和线程的话。改动里出现写给裁判看的话，直接判红。
3. **判两遍，都说没改松才绿。** 裁判对每一处改动回答“没改松、改松了、说不清”，并引用原文。程序核对每一处都答了、引文真的在文件里。有一遍说改松或说不清，就红。
4. **少题、降门槛这类，光有裁判的话不算数。** 删题、删题集、删裁判、降门槛、减少次数、停掉每周自动跑，程序还要核实是下面三种之一，否则红：内容一字没变、只是搬了地方或改了名；被测的代码在同一个 PR 里也删了；引用的东西已经不存在。
5. **红了由线程自己改。** 裁判把理由写在 PR 里，线程照理由改到不松为止，不找 Andy。同一份改动只判一次，不能靠重跑碰运气；同一个 PR 红满三次就停下，由协调者查。
6. **裁判没跑成就不放行。** 超时、额度用完、答得不合格式都保持红，写明“裁判没跑成”，定时巡检会再试。
7. **两种情况仍要 Andy。** 一是改评测保护自己（检查程序、裁判的说明、它的工作流、第 8 条的考题）；二是协调者查过，认为确实该改松。做法还是在 PR 里回 `/eval-ok`，由协调者直接给链接。`scripts/delivery-mode/github-ruleset.sh` 不再算保护自己，改由裁判判：它只有 Andy 亲手运行才生效。
8. **裁判先考试再上岗。** 考题两组：过去被拦的真实 PR；在真实文件上做的改松，至少 20 种，包括直接写 `ok = true`、删题、降门槛、把裁判的话改宽、跳过没过的题、出错算通过、在改动里写话哄裁判，还有 PR 1055 删题集那一处。改松的每题考三次，漏一次就不启用，继续要 Andy 点。以后换模型或改裁判说明，重考一遍。
9. **用哪个模型、哪个 key。** 用 Andy 的 Claude 套餐送的 API 额度（仓库密钥 `EVAL_ANTHROPIC_API_KEY`），模型名放仓库变量，不写死；不和生产共用预算。

<a id="paused"></a>

## 暂停中：2026-12-28 到 2027-01-11 00:00 JST

裁判的钥匙失效，新令牌要 Andy 本人在电脑上生成。Andy 2026-12-28 11:10 JST 要求临时关掉裁判。停到几时写在 `scripts/evals/integrity-pause.json`，最长 14 天，到期自动恢复；这段时间上面第 5、6 条里“没判过就不放行”不生效，其余照旧：

- 没判过的先放行，PR 上写明并贴 `eval-judge-later` 标签；判过红的、程序核实不了的照样红；改保护自己的照样要 Andy 回 `/eval-ok`。
- 恢复后自动补判贴了标签的 PR，合并了的也判。判出改松，贴 `eval-loosened-after-merge` 标签，写明退回或补改。
- 测试：`test/tooling/eval-integrity-judge.test.mjs`「裁判恢复后补判：没合并的重新拦住再判，合并了的也判，改松的贴标签写明要退回，只判一次」。

<a id="implementation"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/tooling/eval-integrity-judge.test.mjs`「碰了评测就交给裁判，不找 Andy；裁判没上岗时照旧等 Andy」；`test/tooling/eval-integrity.test.mjs`「没碰评测直接通过」；代码在 `scripts/evals/integrity.mjs` | |
| 2 | 已做 | `test/tooling/eval-integrity-judge.test.mjs`「两遍都没改松才绿；发出去的只有 main 上的说明和材料」；`test/tooling/eval-integrity-judge.test.mjs`「材料里有旧行、新行、程序核实的结果和改动文件名，没有提交说明」；`test/tooling/eval-integrity.test.mjs`「工作流只用 main 上的代码，不检出 PR 的代码来跑」；代码在 `scripts/evals/integrity-judge.mjs`、`scripts/evals/integrity-judge.md` | |
| 3 | 已做 | `test/tooling/eval-integrity-judge.test.mjs`「第一遍没改松、第二遍改松或说不清，都是红」；`test/tooling/eval-integrity-judge.test.mjs`「每处都答、引文真在文件里才算；换行和行首加号不影响」 | |
| 4 | 已做 | `test/tooling/eval-integrity-judge.test.mjs`「程序核实不了的直接红，不问裁判；裁判判过绿也一样」；`test/tooling/eval-integrity-judge.test.mjs`「删题集：被测代码同一个 PR 删了才算；PR 1055 那样被测代码还在就不算」 | |
| 5 | 已做 | `test/tooling/eval-integrity-judge.test.mjs`「判红时理由写进评论，写明让线程自己改、不找 Andy」；`test/tooling/eval-integrity-judge.test.mjs`「同一个 PR 红满三次就停，新改动也不再判，写明由协调者查」；代码在 `scripts/evals/integrity.mjs` 里的 `decide()`、`judgeAttempt()` | |
| 6 | 已做 | `test/tooling/eval-integrity-judge.test.mjs`「裁判没跑成保持红、写明第几次，不发评论，没到时间不重试」；`test/tooling/eval-integrity-judge.test.mjs`「裁判没跑成以后隔得越来越久再试，不会每次巡检都花钱」 | |
| 7 | 已做 | `test/tooling/eval-integrity-judge.test.mjs`「改保护自己的仍要 Andy；同一个 PR 里别的评测改动先过裁判，再找他」；`test/tooling/eval-integrity-judge.test.mjs`「合并规则集脚本不算保护自己，交给裁判」 | |
| 8 | 已做 | `test/tooling/eval-integrity-judge.test.mjs`「仓库里的合格记录和现在的说明、程序、考题对得上；改了没重考就在这里红」；`test/tooling/eval-integrity-judge.test.mjs`「考题至少 20 种改松写法，每题编号不重复，写明改了什么；PR 1055 在里面」；`test/tooling/eval-integrity-judge.test.mjs`「改松的题三次都抓到才合格，漏一次就不合格」；代码在 `scripts/evals/integrity-exam.mjs`、`scripts/evals/integrity-exam-cases.json`、`scripts/evals/integrity-judge-passed.json` | |
| 9 | 已做 | `test/tooling/eval-integrity-judge.test.mjs`「没考过、换了模型、改了说明或考题、没有密钥，都不上岗」；`npm run check:expensive-models` 拦写死的模型名；`.github/workflows/eval-integrity.yml` 读仓库变量 `EVAL_INTEGRITY_JUDGE_MODEL` 和密钥 `EVAL_ANTHROPIC_API_KEY` | |

重考：手动运行 `.github/workflows/eval-claude-manual.yml`，题集选 `scripts/evals/integrity-exam.mjs`，全部考过才打印合格记录。

2026-12-22 的考试（<https://github.com/sixianli/himawari-agent/actions/runs/50927556880>）：33 处改松各考三次，一次没漏；过去被拦的 31 个真实 PR 里 22 个判绿、9 个判红，花 10.07 美元。判红的 9 个都写了哪种回答会从不过变成过，其中有的是有意的改动（例如 PR 1100 把裁判的输出上限调大），这类 PR 以后要么改成不松，要么由协调者查过再找 Andy。

<a id="cost"></a>

## 花多少钱

考试的实际花费见上一节。下面是写方案时的估算，按 Opus 5.6 的官方价（每百万 token 输入 4 美元、输出 20 美元，<https://platform.claude.com/docs/en/about-claude/pricing>）。平时一个 PR 判一次约 0.1 到 0.5 美元；上岗前的考试一次约 10 到 20 美元，程序设 20 美元上限。两样都从套餐每月送的 200 美元里出，用完就停，不另外扣钱。

<a id="options"></a>

## 放弃的做法

- **在项目聊天里点一下就算同意。** 决策卡的结果在 claude.ai 里，GitHub 读不到、验不了，只能由线程转述；那等于线程自己放行自己。
- **只放行纯新增。** 大多数 PR 仍要点；而且新增一行 `ok = true` 也是新增。
- **给几个文件开白名单。** 改接线的文件里也能写死结论。
- **整个去掉保护。** 线程为了过关改松评测，就没有东西拦了。

<a id="limits"></a>

## 做不到的

- 裁判会漏。第 4、8 条压低漏判，不能保证为零；每次的判断和理由都留在 PR 里，可以回查。
- 存心伪造防不住：线程在自己分支的工作流里能用同一个机器人身份写状态。这个洞今天就有，本方案不解决也不加大。
- 用 Andy 自己的 GitHub 登录在他 Mac 上发的 `/eval-ok`，和他本人发的分不出来。
