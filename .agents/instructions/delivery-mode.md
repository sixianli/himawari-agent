<a id="delivery-mode"></a>
# 交付模式

仓库根目录的 `DELIVERY_MODE` 写 `fast` 时是快速模式，下面的规则替换它点名的规则；写别的或没有这个文件时是完整模式。只有 Andy 能切换模式，改它要单独一个提交。

<a id="fast-mode"></a>
## 快速模式

<a id="basic-checks"></a>
### 每次提交前

1. 这次改动的定向测试：先用一个测试复现缺陷再修；`python3 scripts/layer0-tests/check-layer0-tests.py derive --staged` 列出的文件都要跑，提交说明里每个写一行 `Layer-0-tests:`（钩子会拦）。
2. `npm run check`。
3. `npm run build`。

在云端线程的容器里跑，绝不在 Andy 的 MacBook 上跑服务器端的构建和测试（[测试主机与生产主机](test-and-production-hosts.md#where-tests-run)）。基本检查看不到的风险（例如数据库迁移）再加跑更大范围的测试，写一行理由。提交说明加一行 `Fast-mode-checks:`，写实际跑过的检查、在哪台机器、哪个版本。改了 `docs/` 的提交另外跑文档校验（[文档治理](document-governance.md)），留下没更新的文档写 `Docs: deferred (fast mode)`。

<a id="merging"></a>
### 合并

- PR 标成准备合并后立刻加 `merge-queue` 标签，不等 CI 变绿：队列自己等 `ci/required`、`apple/iphone`（判定不用跑而跳过算通过）和 `eval-integrity` 在最新提交上都过了，再在最新 `main` 上重测后合并；不直接合并（事故 I-261207-9kyl）。要等人先看的 PR 加 `hold`、不加 `merge-queue`。改 CI 文件的 PR 也进队列，候选在最新 `main` 上跑完整 CI，改 `.github/workflows/` 下文件的也一样（队列推候选用 App 的令牌，App 已有 Workflows 读写权限，事故 I-261209-hcoc）。改了合并队列脚本（`scripts/ci/merge-queue.mjs`）、策略和必需检查的定义（`ci/policy.json`、`ci/policy.schema.json`、`scripts/ci/check-policy.mjs`、`scripts/ci/required.mjs`）的 PR 也进队列，但队列只给它单独一个候选（前面的先成批、它自己一个、后面的再成批）。不要直接合并：规则集要求分支必须是最新的，直接合并要 `main` 在一整轮 CI（约 45 分钟）里不动，队列每 40 到 70 分钟合一批，几乎必败（12-09 一晚连续 4 轮 405）。直接合并只留给队列自己坏了、不再合并的时候（那时 `main` 不动，直接合能成）。
- CI 不绿不合并。因本 PR 的改动变红就先查先修；查清与本 PR 无关的（GitHub 故障、别处时好时坏的测试），先找到或推动修复，再重跑到绿。只是 PR 说明或认领类检查红了，用 “Re-run failed jobs”；测试本身红了用 “Re-run all jobs”。
- 不为 GitHub 的“落后于 main”提醒把 main 合进 PR：候选自己会合上最新 `main`，没冲突的合并只会让 PR 上的检查整套重跑（12-15 到 12-18 PR 上 iPhone 检查的 Mac 时间有 45% 花在这种提交上）。推送钩子 `scripts/check-main-merge-push.mjs` 拦没冲突的 main 合并（`PUSH_NEEDLESS_MAIN_MERGE`）；有冲突时照常合，确实需要时在合并说明里写一行 `Merge-reason: <原因>`。
- 苹果检查被出包让位取消时（运行日志或 TestFlight 运行里有 `TESTFLIGHT_YIELDED run=<编号>`），不手动重跑：出包开跑后 `testflight/hold-mac` 会原样重排，提前重跑只会再被取消。
- 被移出队列（`merge-queue-failed`，评论里写了原因）的，修好后重新加标签。`main` 变红时，引起它的 PR 的线程优先修。

<a id="production"></a>
### 上线和生产机

- 合进 `main` 后 `Main confirmation` 成功就自动上线（`.github/workflows/deploy-production.yml`）；手动上线或指定起点用这个工作流的手动触发。上线包只用 `scripts/delivery-mode/make-packet.py prepare` 生成，不复制、不手改；要改上线做的事，改模板或实例文件。脚本拒绝时照它打印的原因处理。
- Andy 要求退回时运行 `bash scripts/delivery-mode/rollback.sh <同一个上线包目录>`；恢复点之后写入的数据会丢。
- 登录生产机只为上线、回滚和诊断。破坏性步骤（停服务、改配置、删数据）之前先核对证据、先备份；出故障先恢复服务再调查；系统命令写绝对路径；绝不打印、复制出服务器或提交任何生产机密，绝不以生产账号跑测试，事后告诉 Andy 运行了什么。

<a id="draft-then-ready"></a>
## 草稿和准备合并

两种模式都适用。

1. PR 一律先开成草稿，开发和本地检查都在草稿上做，每个提交照常立即推送；草稿上 CI 不跑，`ci/required` 以 `CI_DRAFT_UNVERIFIED` 失败，不用管。
2. 改动做完、本地基本检查都过、预计不再推新提交时，才标成准备合并；不为“先看看 CI 怎么说”提前标。
3. 标了之后还要改的，在本地一轮改完、跑过相关检查再一次推送（每推一次，正在跑的整套 CI 都会被取消重来）。
4. 一轮改不完的，先转回草稿，做完再标。

<a id="full-ci-on-demand"></a>
## 按需跑完整 CI

PR 推送上的 CI 不跑三片集成测试（`tests / integration-1` 到 `-3`），只有合并队列的候选和 `main` 跑（[ADR 0353](../../docs/adr/0353-integration-tests-run-in-queue-candidates-not-on-every-pull-request-push.md)）；PR 上的 `ci/required` 摘要会写明哪几片留给了候选。拿不准集成测试能不能过时（例如改了 Agent 循环、会话或数据库），或者 PR 因集成测试被移出队列、修好后想先确认，可以在标成准备合并前，在自己的分支上手动跑一次完整 CI：

```bash
gh api -X POST repos/sixianli/himawari-agent/actions/workflows/ci.yml/dispatches -f ref=<分支名> -f "inputs[base_sha]=$(git rev-parse origin/main)"
```

这次运行和候选一样跑全部作业，结果挂在分支最新提交上。它多占三台机器约 20 分钟，不要每次推送都跑。

<a id="back-to-full"></a>
<a id="switching-back-to-full-mode"></a>
## 切回完整模式

Andy 要求时把 `full` 提交到 `DELIVERY_MODE`，然后补课：跑文档严格校验并修完，对照代码核每份 Runbook，补上 `Docs: deferred (fast mode)` 留下的文档，在 CI 上对当前版本跑一次全量测试，和 Andy 定好已安装产品路径的测试在哪台机器上跑，最后由 Andy 运行 `scripts/delivery-mode/github-ruleset.sh full`。
