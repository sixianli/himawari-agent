---
status: active
document_type: adr
decision_status: accepted
approved_version: "3ac50b35731e"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrVNrgZk1stzM5hP4myPizQg"
approved_at: "2026-12-24T12:50:21Z"
approved_choice: "同意(版本 3ac50b35731e)"
implementation: in_progress
supersedes: ""
superseded_by: ""
amends: "docs/adr/0371-an-independent-judge-not-andy-decides-whether-a-pull-request-loosens-the-evals.md"
date: "2026-12-24"
covers: "scripts/evals/integrity.mjs, scripts/evals/integrity-judge.mjs, scripts/evals/integrity-exam.mjs, scripts/evals/integrity-judge-cli/*, .github/workflows/eval-integrity.yml"
verified_at: 01bcbefe9c505be12cc7f52f3ae9b48c62d26c8e
---

# ADR 0407：评测裁判改用 Claude 套餐本身的用量，不再花送的接口额度

<a id="contents"></a>

## 阅读导航

- [要你定什么](#ask)
- [两个问题的回答](#answers)
- [前提](#premises)
- [三条路比一比](#options)
- [决定](#decisions)
- [实现对照](#implementation)
- [要你做的四步](#owner-steps)
- [没核实的和做不到的](#unknown)

“裁判”是判一个 PR 有没有把评测改松的那次模型调用（[ADR 0371](0371-an-independent-judge-not-andy-decides-whether-a-pull-request-loosens-the-evals.md)）。“接口额度”是 Claude 套餐每月另送的 200 美元，只能用来调接口，用完要等下个账期。“套餐用量”是套餐本身的用量，Claude Code 平时用的就是它。

<a id="ask"></a>

## 要你定什么

**同不同意裁判从接口额度换成套餐用量。** 模型不变，仍是 Opus 5.6；全套重考合格才换。带图的版本：<https://claude.ai/artifact/VUKKxdDmRM1NV4B1P4HdZ4>。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做。** Anthropic 自己的 GitHub 自动审查流程就支持这样付：用套餐登录生成令牌，运行时“runs use your Claude subscription instead of API billing”（<https://code.claude.com/docs/en/github-actions>）。套餐用量到顶时请求被挡住，报错里写明几点恢复，不会改成放行（<https://code.claude.com/docs/en/errors>）。

**根因还是表面。** 改的是根因，有三个：

1. 生产、考试、裁判花同一份接口额度，12-24 14:41 JST 一起停。
2. 就算 200 美元全给裁判，也多半不够：估算一个月 180 到 660 美元。
3. 裁判不记用量，答得不合格会反复重试。12-23 23:03 到 12-24 19:04 JST 的巡检日志里，128 次判断有 87 次是这样白跑的。

只充值或只等下个账期是表面修补，还会再停。

<a id="premises"></a>

## 前提

1. 套餐令牌可以用在没人值守的机器上：“For CI pipelines, scripts, or other environments where interactive browser login isn't available, generate a one-year OAuth token”（<https://code.claude.com/docs/en/authentication#generate-a-long-lived-token>）。
2. 用套餐登录时，命令行的用量从套餐里扣，不动接口额度（<https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan>，2026-10-07 更新）。官方原先宣布过要改这条，6 月暂停了，以后可能再变。
3. Console 的工作区只能设每月上限，不能预留（<https://platform.claude.com/docs/en/manage-claude/workspaces#setting-workspace-limits>）。
4. 规则：“不通过按 token 付费的渠道调用 Claude、OpenAI 或同价位模型”，“评测和测试绝不和生产共用预算”（`.claude/rules/owner-standing-rules.md`）。
5. 上次合格的考试花了 10.07 美元：33 种改松各考 3 次，31 个真实 PR 各考 1 次（<https://github.com/sixianli/himawari-agent/actions/runs/50927556880>）。

每月花费是估算：低的按考试平均每遍 0.066 美元、一天约 44 份改动各判两遍算，高的按材料字数算。

<a id="options"></a>

## 三条路比一比

|              | 套餐用量（推荐）                     | 单独的接口额度                             | OpenCode Go 里的模型             |
| ------------ | ------------------------------------ | ------------------------------------------ | -------------------------------- |
| 会被谁用光   | 和 Andy 的线程共用；和生产、考试分开 | 只能限制别的用途，不能给裁判预留           | 生产正在用这个套餐，除非另订一份 |
| 用完多久恢复 | 5 小时或一周，自动                   | 等下个账期，或充值                         | 5 小时、一周、一个月三道上限     |
| 每月多花     | 0                                    | 0 到 460 美元，按 token 付费，违反现有规则 | 另订一份 10 或 40 美元           |
| 判得准不准   | 模型不变，重考确认                   | 已考过                                     | 没考过，漏一次就等于放行一次改松 |

<a id="decisions"></a>

## 决定

取代 ADR 0371 决定第 9 条里“用哪个额度”的部分，其余各条不变。

1. **裁判只用套餐用量。** 经 Claude Code 命令行调用，用 `claude setup-token` 生成的令牌登录，令牌放在单独的仓库密钥里。模型仍由仓库变量指定，现在是 Opus 5.6；仍判两遍，仍要引原文。
2. **隔离不变。** 在空目录里跑，不给工具，不读仓库的指令文件，只给裁判说明和材料。实际作答的模型和考过的不一致，就算没判成，保持红。
3. **全套重考合格才换。** 33 种改松各 3 次，31 个真实 PR 各 1 次，漏一次就不换。用套餐用量，不另外付钱。
4. **额度没了一律保持红，不放行。** 状态写明在等套餐用量、几点恢复；恢复前不再调用模型，到点自动补判。不自动改用付费接口，也不改成请 Andy 逐个回 `/eval-ok`。没碰评测的 PR 照常合并。
5. **等超过 24 小时，或令牌失效，通知协调者一次。**
6. **每次判断把用量写进日志。同一份改动连续两轮答得不合格就停**，保持红，通知协调者，不再每遍巡检重试。
7. **令牌一年到期，提前 30 天提醒。** Andy 放好令牌那天，线程建一个到期前 30 天的定时提醒，发到项目聊天，附生成新令牌的步骤和链接；没换的话，到期前 7 天再提醒一次。

<a id="implementation"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/tooling/eval-integrity-judge.test.mjs`「两遍都没改松才绿；只给说明和材料，没有工具，不读仓库的指令，也看不到别的密钥」；`test/tooling/eval-integrity-judge.test.mjs`「没考过、换了模型、改了说明或考题、没有密钥，都不上岗」；`test/tooling/eval-integrity-judge.test.mjs`「套餐用量到顶：马上停，带回恢复时间；开始动用另外付费的额度也马上停」 | |
| 2 | 已做 | `test/tooling/eval-integrity-judge.test.mjs`「换了别的模型作答就不算，哪怕答的是没改松；用量照记」 | |
| 3 | 没做 | 等令牌放好后重考，合格记录写进 `scripts/evals/integrity-judge-passed.json` | 2027-01-07 |
| 4 | 已做 | `test/tooling/eval-integrity-judge.test.mjs`「用量到顶：保持红，写明几点恢复，恢复前不再调用模型，到点自动补判」；`test/tooling/eval-integrity-judge.test.mjs`「一个 PR 碰到用量到顶，下一遍巡检所有 PR 都不再问，到点前也不重复提醒；没碰评测的照常通过」 | |
| 5 | 已做 | `test/tooling/eval-integrity-judge.test.mjs`「要等超过 24 小时，或者令牌失效，在 PR 里提醒一次协调者」 | |
| 6 | 已做 | `test/tooling/eval-integrity-judge.test.mjs`「同一份改动连续两轮答得不合格就停，写明由协调者查；裁判换过程序才重新判」 | |
| 7 | 没做 | Andy 放好令牌那天建定时提醒 | 2027-01-07 |

命令行锁在 `scripts/evals/integrity-judge-cli/package.json` 和同目录的锁文件里，升级它也要重考。

<a id="owner-steps"></a>

## 要你做的四步

1. 在决策卡上点同意。
2. 在 Mac 的终端运行 `claude setup-token`，在浏览器里点同意，复制打印出来的令牌。不要发到聊天里。官方说明：<https://code.claude.com/docs/en/authentication#generate-a-long-lived-token>。
3. 打开 <https://github.com/sixianli/himawari-agent/settings/secrets/actions/new>，名字填 EVAL_JUDGE_CLAUDE_TOKEN，贴进令牌，保存。
4. 代码写好、重考合格后，在那个 PR 里回一次 `/eval-ok`，因为它改的是评测保护自己（ADR 0371 决定第 7 条）。

<a id="unknown"></a>

## 没核实的和做不到的

- 套餐用量折合多少美元，官方不公布，所以裁判会占多大比例，要上线后看日志。
- 官方说套餐用量按“ordinary, individual usage”设计（<https://code.claude.com/docs/en/legal-and-compliance>），没给数字。
- 命令行默认约 37 万 token 就压缩对话，裁判的材料上限是 90 万字，要把这个值调大；能不能稳定收下最大的材料，重考时验。
- 仓库密钥能被有写权限的线程在自己分支的工作流里读到，现在的密钥也一样。令牌泄露后别人能用掉 Andy 的套餐用量，发现后要立刻作废重发。
