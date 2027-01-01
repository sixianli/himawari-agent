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
4. 看过 Andy 的截图或原文再写测试、演示文字：先把原文登记成指纹（`node scripts/check-owner-words.mjs --add <附件名> < 原文`），文字换个话题从头写，推送钩子会比对。

在云端线程的容器里跑，绝不在 Andy 的 MacBook 上跑服务器端的构建和测试（[测试主机与生产主机](test-and-production-hosts.md#where-tests-run)）。基本检查看不到的风险（例如数据库迁移）再加跑更大范围的测试，写一行理由。提交说明加一行 `Fast-mode-checks:`，写实际跑过的检查、在哪台机器、哪个版本。改了 `docs/` 的提交另外跑文档校验（[文档治理](document-governance.md)），留下没更新的文档写 `Docs: deferred (fast mode)`。

<a id="merging"></a>
### 合并

- PR 标成准备合并后立刻加 `merge-queue` 标签，不等 CI 变绿：队列自己等 `ci/required`、`apple/iphone`（判定不用跑而跳过算通过）、改到认字代码时的 `picture-words/read`、改到只有真 iPhone 才编得到的代码时的 `real-iphone/build`、改到板子程序时的 `phone-hand/walk` 和 `eval-integrity` 在最新提交上都过了，再在最新 `main` 上重测后合并；不直接合并（事故 I-261207-9kyl）。要等人先看的 PR 加 `hold`、不加 `merge-queue`。改 CI 文件的 PR 也进队列，候选在最新 `main` 上重测，改 `.github/workflows/` 下文件的也一样（队列推候选用 App 的令牌，App 已有 Workflows 读写权限，事故 I-261209-hcoc）。改了合并队列脚本（`scripts/ci/merge-queue.mjs`）、策略和必需检查的定义（`ci/policy.json`、`ci/policy.schema.json`、`scripts/ci/check-policy.mjs`、`scripts/ci/required.mjs`）的 PR 也进队列，但队列只给它单独一个候选（前面的先成批、它自己一个、后面的再成批）。不要直接合并：规则集“main 只许合并队列更新”（2026-12-18 Andy 把原来的“分支必须最新”换成只许队列的 App 改 `main`）会拒绝其他人的合并；队列自己坏了时找 Andy。
- CI 不绿不合并。因本 PR 的改动变红就先查先修；查清与本 PR 无关的（GitHub 故障、别处时好时坏的测试），先找到或推动修复，再重跑到绿。只是 PR 说明或认领类检查红了，用 “Re-run failed jobs”；测试本身红了用 “Re-run all jobs”。
- 被移出队列（`merge-queue-failed`，评论里写了原因）的，修好后重新加标签。`main` 变红时，引起它的 PR 的线程优先修。

<a id="production"></a>
### 上线和生产机

- 合进 `main` 就自动上线（`.github/workflows/deploy-production.yml`）：`main` 最新提交的内容和一个通过 CI 的合并队列候选一模一样时马上开始，没有重复确认和固定等待；对不上就以 `DEPLOY_UNTESTED` 失败，先查它是怎么进 `main` 的。手动上线或指定起点用这个工作流的手动触发。上线程序是 `scripts/deploy/deploy.py`：每个版本一个文件夹，`/opt/himawari/current` 指向现用的那个，检查全过才换（[ADR 0447](../../docs/adr/0447-deploy-is-one-folder-and-one-pointer.md#decisions)）。版本文件夹装好后不手改；要改上线做的事，改这个程序或实例文件。脚本拒绝时照它打印的原因处理。
- Andy 要求退回时在生产机上以 root 运行 `python3 -I /opt/himawari/current/deploy/deploy.py go-back`：回到上一版的文件夹，数据一条不动。
- 登录生产机只为上线、回滚和诊断。破坏性步骤（停服务、改配置、删数据）之前先核对证据、先备份；出故障先恢复服务再调查；系统命令写绝对路径；绝不打印、复制出服务器或提交任何生产机密，绝不以生产账号跑测试，事后告诉 Andy 运行了什么。

<a id="draft-then-ready"></a>
## 草稿和准备合并

两种模式都适用。

1. PR 一律先开成草稿，开发和本地检查都在草稿上做，每个提交照常立即推送；草稿上 CI 不跑，检查全部显示跳过。
2. 改动做完、本地基本检查都过、预计不再推新提交时，才标成准备合并；不为“先看看 CI 怎么说”提前标。
3. 标了之后还要改的，在本地一轮改完、跑过相关检查再一次推送（每推一次，正在跑的整套 CI 都会被取消重来）。
4. 一轮改不完的，先转回草稿，做完再标。
5. 改了用户看得见的东西（`ci/user-visible.json` 列着哪些文件），标准备合并前先当一遍用户：拿和真实对话一样长、一样的样子的内容（字是编的）看真实画面，逐个元素问没有它行不行、看得懂分得清吗、能不能少点一次。看完写进 PR 说明的“## 当一遍用户”，附截图或跑出截图的运行链接；没写，`scripts/check-pr-as-user.mjs` 会拦下合并（Andy 2026-12-30 定）。真实对话的原文和截图不许放进 PR。

<a id="full-ci-on-demand"></a>
## 按需跑集成测试

PR 推送上的 CI 不跑集成测试（`tests / integration-1` 到 `-6`），只有合并队列的候选跑（[ADR 0353](../../docs/adr/0353-integration-tests-run-in-queue-candidates-not-on-every-pull-request-push.md)）。拿不准集成测试能不能过时（例如改了 Agent 循环、会话或数据库），或者 PR 因集成测试被移出队列、修好后想先确认，可以在标成准备合并前，在自己的分支上手动跑一次：

```bash
gh api -X POST repos/sixianli/himawari-agent/actions/workflows/ci.yml/dispatches -f ref=<分支名> -f "inputs[base_sha]=$(git rev-parse origin/main)"
```

它跑候选那几样（静态检查、单元测试、六片集成测试），不顶替 PR 自己的检查。多占八台机器，不要每次推送都跑。

<a id="back-to-full"></a>
<a id="switching-back-to-full-mode"></a>
## 切回完整模式

Andy 要求时把 `full` 提交到 `DELIVERY_MODE`，然后补课：跑文档严格校验并修完，对照代码核每份 Runbook，补上 `Docs: deferred (fast mode)` 留下的文档，在 CI 上对当前版本跑一次全量测试，和 Andy 定好已安装产品路径的测试在哪台机器上跑，最后由 Andy 运行 `scripts/delivery-mode/github-ruleset.sh full`。
