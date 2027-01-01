---
status: active
document_type: adr
decision_status: accepted
supersedes: ""
superseded_by: ""
date: "2026-10-21"
covers: "ci/coverage-policy.json, ci/policy.json, ci/test-hygiene-baseline.json, scripts/ci/check-policy.mjs, scripts/ci/run.mjs"
verified_at: "409377c44c6792ea22e4f23ac90e7f4b2ea914ec"
implementation: in_progress
---

# ADR 0063：新增测试先过价值门槛，测试有速度与隔离预算，测试卫生由门禁守住

<a id="contents"></a>

## 阅读导航

- [背景](#context)
- [决定](#decision)
- [实现对照](#implementation-map)
- [比较过的方案](#options)
- [后果](#consequences)
- [关联文档](#references)

<a id="context"></a>

## 背景

2026-10-21 用户让 Claude 通读 Cindy 项目作者整理的测试规则汇编，把亮点整合进本项目，通用部分抽进 `verification-discipline` skill（Claude 的测试与验证纪律 skill，所有项目共用）。对照后发现本项目已经有的：修 bug 先红后绿、分层按批运行（[ADR 0057](https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0057-batch-layers-one-two-for-small-defects.md)）、不放宽时限、不许削弱测试、`registeredTests` 白名单限制 `skip`、`scripts/ci/run.mjs` 把被跳过的测试判为 `CI_TEST_INCOMPLETE`、[审核不采信代理自报](../lessons.md)。本项目缺的：写测试之前的价值门槛、速度与隔离的硬数字、“改了某类代码就必须有某类测试”的要求、测试卫生的自动门禁。2026-10-21 门禁第一次以只报告模式跑全仓库（Hermes，运行 `green-02`）得到的存量：逐用例模块重置 10 处（7 个文件）、100ms 以上真实等待 29 处（12 个文件，多在集成测试）、普通单测读生产源码文本 1 处、固定端口 0 处（本 ADR 第一版用 `git grep` 估的“5 个文件”“2 个文件固定端口”“13 处真实等待”不准：所谓固定端口是测试里 shell 字符串中的端口，语法树检查不把字符串算作监听；修订 2026-10-21）。“测试文件不属于任何项目就报错”本项目已经有：`scripts/ci/check-policy.mjs` 的 `planTestInventory` 要求每个测试文件恰好一个归属（测试项目或 `registeredTests` 登记），任何项目一个文件都没有也报错，`npm run check` 里的 `check:ci-policy` 每次提交前都跑；4 个 `test/fixtures/*-child.test.ts` 子进程夹具已登记为 `child-fixture`（修订 2026-10-21：本 ADR 第一版误写成它们不属于任何项目）。

[↑ 返回阅读导航](#contents)

<a id="decision"></a>

## 决定

1. **测试卫生门禁，基线只降不升。** 门禁在 `scripts/ci/check-policy.mjs` 里（它用 TypeScript 语法树检查每个测试文件，`npm run check` 里的 `check:ci-policy` 每次提交前都跑），识别四类问题：逐用例模块重置（`vi.resetModules`）、100 毫秒以上的真实等待、固定端口、普通单测（`*.unit.test.*`）用 `node:fs` 读 `src/` 下源码文本。存量记在 `ci/test-hygiene-baseline.json`，每个“文件 × 类别”一条计数，和基准提交里的那份比：条目不能新增、计数不能调高、模式只能从 `report`（只打印）收紧到 `enforce`（有偏差就失败）；现状少于基线也判失败并给出建议值。先以 `report` 模式跑一轮核对误报，再把模式改成 `enforce`（[BL-20261021-001](https://github.com/sixianli/himawari-agent/blob/87a1673f1c182c8bc13b2edc067f29786286043b/docs/backlog/BL-20261021-001-测-试-卫-生-门-禁-拦-无.md)）。已知盲区：字符串里的命令、变量延迟、常量端口、`fs.promises` 以外的读法都不认。
2. **测试文件不能悄悄不跑。** 由 `check-policy.mjs` 的 `planTestInventory` 检查每个测试文件都归到 `ci/policy.json` 的 6 个项目之一（`unit`、`contracts`、`integration`、`e2e`、`pi-compat`、`tooling`）。
3. **覆盖率门禁保留，但不为数字补测试。** `ci/coverage-policy.json` 的改动行覆盖阈值照旧；不得为了凑覆盖率新增说不出价值的测试，评审可以要求删除。

下面几条是写测试和评审时照着做的约定，程序不查：

- 测试价值六项问答、速度预算（单测文件单独运行 5 秒内，超过 10 秒写原因）、隔离清单、三态结果、红绿记录、复核不信自述，按 `verification-discipline` 技能执行，本项目不另抄一份。
- 改 SQLite 结构或迁移，必有从旧版数据升级后照常可用的测试（合并前的上线演练另在旧版装好的库上真升级一遍，上线前还在生产数据的副本上试迁移）；改重试、超时、重连，必有多个使用方共用同一资源、一个故障、其余不受影响的测试（[BL-20261021-004](../backlog/BL-20261021-004-gateway-worker-重-连-与-恢-复-多.md)）；改提示词、工具定义、模型映射、用量计量，假模型只证明配置传对，真实效果用评测对真实模型实测并写明指标（题集在 `evals/`）。
- 界面改动看截图；没被任何检查加载的改动文件写“未验证”；不能用自己生成的截图批准自己的视觉改动。

[↑ 返回阅读导航](#contents)

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 没做 | 检查和基线只降不升的规则已有：`test/tooling/policy.test.mjs`「[R2-H1] 工作区基线不得比基准提交多出条目」。差：模式还是 `report`，只打印不拦；2026-12-28 `npm run check:ci-policy` 打印出 142 处，基线里只登记了 11 条，要先改完存量再换成 `enforce`。不影响用法，等 Andy 的额度宽裕时再排 | 2027-01-31 |
| 2 | 已做 | `npm run check:ci-policy` | |
| 3 | 已做 | `test/tooling/coverage.test.mjs`「uses accepted workspace baselines and accepted stricter thresholds over proposed reductions」；`test/tooling/coverage.test.mjs`「applies incremental 80/70 even during initialization and reports exact inapplicable reasons」 | |

<a id="options"></a>

## 比较过的方案

### 方案 A：把 Cindy 的守则整份抄进本项目文档并挂进 CLAUDE.md

- 好处：一次到位。
- 代价：与 skill 重复，每个会话多占上下文；和本项目已有的分层、主机、批次规则有重叠和冲突，要维护两份。

### 方案 B：通用规则进 skill，本项目只记采纳决定、项目专属的必带测试和门禁（采用）

- 好处：规则只有一处；本项目文档只多一份 ADR 和几条 Backlog；门禁是可执行的硬约束，不只是文字。
- 代价：门禁和自检要写脚本（交 opencode，Claude 审），先报告后阻断需要两轮。

[↑ 返回阅读导航](#contents)

<a id="consequences"></a>

## 后果

- 正面：新测试有价值门槛，慢测试和不隔离的测试被门禁拦住，三类高风险改动有固定的测试要求；测试文件不会悄悄不跑这一点已有现成检查守着。
- 负面：接入门禁前要清掉或登记存量问题（见背景里的数字）；每个新测试要多写六项说明。
- 后续：Backlog 只剩 BL-20261021-004（多台设备连着、一台断开的测试）；测试卫生的存量看上面“实现对照”第 1 行；`AGENTS.md` 的测试触发一节加一行指向本 ADR；`docs/lessons.md` 不改（没有新的重复错误）。

[↑ 返回阅读导航](#contents)

<a id="references"></a>

## 关联文档

- 来源：用户 2026-10-21 提供的 Cindy 测试规则汇编（用户本机文件，不入库）；对照记录在 `.ci-output/handoff/2026-10-21-cindy-testing-rules-proposal.md`（本地，不入库）。
- 分层与批次：[ADR 0057](https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0057-batch-layers-one-two-for-small-defects.md)；硬约束：[ADR 0060](https://github.com/sixianli/himawari-agent/blob/baf02ebc4f376a27aa2a8d2871cc4a897a42c7e2/docs/adr/0060-hard-constraint-on-third-repeat.md)；分工：[ADR 0062](https://github.com/sixianli/himawari-agent/blob/baf02ebc4f376a27aa2a8d2871cc4a897a42c7e2/docs/adr/0062-claude-writes-complex-code-opencode-routine.md)。
- 测试主机操作：[测试主机操作 Runbook](https://github.com/sixianli/himawari-agent/blob/7c8521fe5f55e7dd57c5bd52badd16eef647502e/docs/runbooks/test-host-operations-runbook.md)（Hermes 不再当测试机后已删除，见 [测试主机与生产主机](../../.agents/instructions/test-and-production-hosts.md)）。
