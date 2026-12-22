<a id="incidents-get-automatic-gates"></a>
# 每个事故都要有自动门槛

每个事故都以一道自动检查结束；同一个错误出现两次（次数界限是 `scripts/check-incident-gates.mjs` 的 `REPEAT_LIMIT`），继续做这件事之前先上硬门槛：会自己运行、失败就拦下的测试、`npm run check` 的一步、钩子或 CI 检查。文档、记忆和提醒都不算门槛。提交说明里的事故行、`Premise:`、`Incident-run:` 认领、PR 的“## 复盘”和“## 安全依据”、核心目录的测试要求，都由提交钩子和 CI 检查，报错信息写了怎么补。

<a id="where-a-new-gate-goes"></a>
## 新门槛放哪里

先放在 Linux 检查或合并后的测试里；要放进合并前的 Mac 作业，在提交说明里证明只有那里拦得住。合并前每个作业最多跑多久由 `npm run check:ci-policy` 按 `ci/speed-budgets.json` 拦，超了就拆开或挪走，不调大（ADR 0373）。

<a id="when-a-thread-starts"></a>
## 开工时

运行 `node scripts/check-incident-gates.mjs --open`。这次工作碰到其中某条的领域时，按编号在 [事故清单](../../docs/incidents-and-gates.md) 里 grep 那一行，不通读全表。

<a id="what-counts"></a>
## 什么算事故

生产故障、失败或回滚的发布、上线包生成后期才拦下的问题、用户发现而本可由检查发现的缺陷，以及 main 上没人认领的失败运行。只要改动起因于这些，提交说明就不写 `Incident: none`。

- 关闭一条事故要有证据：门槛在复现上失败、去掉原因后通过，写进提交说明。
- 只有 Andy 能做的门槛，把改法准备好问他一次，状态写 `等 Andy`。

<a id="incident-line-in-every-commit"></a>
<a id="keeping-the-list"></a>
## 记清单

- 新事故用 `npm run incident:new -- <一句话现象>` 取号，它在 `docs/incidents/` 生成一个文件，不往清单表里追加，所以不会和别的 PR 冲突。取号前按领域、文件名或报错关键词 grep 整份清单（含已关闭的行，以及 `docs/incidents/` 下一事故一个的文件）：同一类就记到原来那一行，次数加一；已关闭的又出现，说明它的门槛漏了。
- main 上没认领的失败，先找已有的同类行；确实没有，新行用只改清单的小 PR 先合进 main，别的 PR 都指向它。同一个运行编号只认领一次，认领前先查有没有人认领过。
- 修第二次及以后出现的提交，`Premise:` 写当初哪个想法错了，不只修眼前这一处。

<a id="delivery-reports"></a>
## 交付报告

写明处理了哪个事故、加了哪道门槛（文件或命令），或者为什么不需要。
