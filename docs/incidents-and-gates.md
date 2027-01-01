---
status: active
supersedes: ""
superseded_by: ""
date: "2026-10-29"
covers: ""
verified_at: ""
---

# 事故与门槛清单

<a id="contents"></a>
<a id="incidents"></a>

这份清单记两件事：Himawari 出过的事故，以及每个事故落下的“门槛”。这里的事故指生产故障、上线失败或回退、上线前很晚才被拦下的问题，以及 Andy 自己用的时候才发现、本来能被检查发现的缺陷。门槛指一道自动运行、不通过就拦住的检查，例如上线脚本的上线前检查、出包检查（生成上线操作包时在测试机 Hermes 上跑的检查）、测试、`npm run check` 里的一项，或者每次使用都会自检的脚本。只写文档或案例不算门槛。

规则（Andy 2026-10-29 00:56 JST 定，[ADR 0107](https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0107-every-incident-gets-an-automatic-gate.md)）：

- 每个事故都要落成一道门槛，事故才算关闭。
- 同一个错误出现第二次时，必须已经有硬门槛（任何一种测试或可执行的逻辑）挡住第三次（Andy 2026-11-27 从第三次改为第二次）。
- 每个线程开工时运行 `node scripts/check-incident-gates.mjs --open` 看未结条目和“仓库外”的条目，涉及哪条领域再读那一件的文件（“仓库外”的照替代做法办），不通读全部；出错时按关键词搜事故文件判断是不是重复发生；收尾时在交付报告里写明这次的事故落了哪道门槛（文件或命令），或者为什么不需要，并更新那一件的文件。

每个事故一个文件，在 `docs/incidents/` 里，文件名就是编号，里面是一行七列的小表。新事故用 `npm run incident:new -- <现象>` 生成；给旧事故加次数、改状态就改它自己的文件。这样两条线程同时记事故不会改到同一处。这份文件只写规则，往这里加事故行会被检查拦下。

- 看还没结的：`node scripts/check-incident-gates.mjs --open`，一件一行。
- 找同类的：在 `docs/incidents/` 里按领域、文件名或报错关键词 grep。

`npm run check` 会运行 `scripts/check-incident-gates.mjs` 检查每个事故文件：状态必须是下面四种之一；“已落门槛”的条目必须在门槛一栏用反引号写出仓库里真实存在的文件；次数达到 2 的条目只能是“已落门槛”“等 Andy”或“仓库外”，是“已落门槛”时门槛一栏至少要有一个会自动运行的文件（测试文件，或 `package.json`、`scripts/git-hooks/`、`.github/workflows/` 里会调用的脚本）。次数不靠手记：每个提交都要写一行 `Incident: I-<编号>`、`Incident-follow-up: I-<编号>` 或 `Incident: none`，检查从提交记录里数出每个编号被多少个 `Incident:` 提交指向，文件里的次数比它少就失败（写法见 [incident-gates.md](../.claude/rules/incident-gates.md#incident-line-in-every-commit)）。

| 状态 | 意思 |
| --- | --- |
| 已落门槛 | 门槛已在仓库里，并且会在规定的时机自动运行 |
| 缺门槛 | 还没有门槛，这个事故没有关闭 |
| 等 Andy | 门槛准备好了或有明确方案，但只有 Andy 能做的决定或操作还没做 |
| 仓库外 | 原因在仓库管不到的地方（例如 Claude Code 自己的权限检查），写明替代做法 |

- [编码代理反复犯的错误](#agent-mistakes)

<a id="agent-mistakes"></a>

## 编码代理反复犯的错误

编码代理（Claude、Codex、opencode 等替 Andy 写代码、跑测试的程序）自己反复犯的错误，按 [ADR 0060](https://github.com/sixianli/himawari-agent/blob/baf02ebc4f376a27aa2a8d2871cc4a897a42c7e2/docs/adr/0060-hard-constraint-on-third-repeat.md) 记在 [docs/lessons.md](lessons.md)，每条都写了第三次之后加的硬约束和它在哪里运行。那里的约束很多在本机的 `.ci-output/` 或 `agent-skills` 仓库里，不在本仓库，所以不另记事故文件；它们出现新的一次时，在 lessons 对应条目下追加，如果那一次造成了事故，再用 `npm run incident:new` 记一件。

[↑ 回到开头](#contents)
