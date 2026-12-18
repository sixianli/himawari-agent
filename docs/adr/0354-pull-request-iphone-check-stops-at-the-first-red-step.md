---
status: active
document_type: adr
decision_status: accepted
approved_version: "87b1baef4e64"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrStGuRQ8vzESuTeX1k7mwmY"
approved_at: "2026-12-18T00:48:36Z"
approved_choice: "同意(版本 87b1baef4e64)"
implementation: implemented
supersedes: ""
superseded_by: ""
amends: "docs/adr/0292-how-ci-runs-now.md"
date: "2026-12-18"
covers: ".github/workflows/apple.yml, scripts/ci/check-policy.mjs"
verified_at: "527bc36ed04e80cb52d5c45e7b6f5087d4293213"
---

# ADR 0354：PR 上的 iPhone 检查红了一步，后面的重步骤就不跑

<a id="contents"></a>

## 阅读导航

- [两个问题的回答](#answers)
- [前提](#premises)
- [决定](#decision)
- [放弃的做法](#options)
- [后果](#consequences)
- [实现](#implementation)

本文的“iPhone 检查”指 `Apple` 工作流里的 `apple/iphone` 作业：在 GitHub 的 Mac 机器上编 iPhone App，依次跑单元测试、示例场景的界面测试（UI 测试）、PR 无障碍审计（审计：用苹果的工具查对比度、动态字体、读屏名字等）、滚动测速、Mac 编译和真服务器端到端测试。“重步骤”指其中要在模拟器上跑十几到几十分钟的这五步：UI 测试、审计、滚动测速、Mac 编译、端到端，以及它们前面的“等机器安静”。“Mac 分钟”指占用 GitHub Mac 机器的时间，免费账号同时只给 5 台。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。**

- **GitHub Actions 本身的默认做法**：一步失败后，后面的步骤默认不跑；每一步的条件里隐含 `success()`（前面各步都成功才为真），只有显式写了 `always()`、`!cancelled()` 这类函数才会接着跑（[GitHub 文档：Expressions 的 Status check functions](https://docs.github.com/en/actions/reference/workflows-and-actions/expressions#status-check-functions)）。我们的 iPhone 检查是自己在重步骤上加了 `!cancelled()`，才偏离了默认。
- **Buildkite**：提供 “Fail Fast”，构建一被判为失败，带 `cancel_on_build_failing: true` 的作业就停下，“不让机器去跑注定失败的构建剩下的部分”（[Buildkite 更新日志：failing 状态与快速失败](https://buildkite.com/changelog/160-failing-builds-fast)、[Canceling builds](https://buildkite.com/docs/pipelines/configure/canceling-builds)）。
- **Bazel**（Google 开源的构建工具）：默认遇到第一个错误就停，要继续跑完得显式加 `--keep_going`（[Bazel 命令行参考：--keep_going](https://bazel.build/reference/command-line-reference#flag--keep_going)）。
- 用户（做 PR 的线程和 Andy）看到的：PR 照样是红的，红在哪一步不变；作业末尾多一行列出哪几步因为前面已红而没跑。修好推上去以后，新的一次运行本来就会从头把所有步骤再跑一遍。

**这是根因还是表面修补。** 这一条不减少红的次数，减的是每次红多花的 Mac 时间，针对的是一处真实的浪费：PR 上的 iPhone 检查一旦有一步红，这次作业就不可能再变绿，后面重步骤的结果既不能让这次通过，也不会被下一次复用（见前提 2、3），却还要再占一台 Mac 约 40 分钟。数据里后面那些步骤又红的 18 次，16 次是机器本身慢或卡住（超时、整机停住、机器一直静不下来）和已知偶发用例，另 2 次是 main 本来就有、已修掉的审计问题，没有一次是 PR 代码里另一个独立的问题（见前提 5）。红的原因本身另有根因在修：main 上本来就有的审计问题（12-18 PR 1374 已修掉子任务页那一项）、慢机器（ADR 0336 后续和 I-261130-ltnr）。

<a id="premises"></a>

## 前提

1. 重步骤显式要求“前面红了也接着跑”：`.github/workflows/apple.yml:221`（等机器安静）、`:285`（审计）、`:316`（滚动测速）、`:349`（端到端），原文都是 `if: ${{ !cancelled() && steps.build.outcome == 'success' ...`。UI 测试（`:230`）和 Mac 编译（`:339`）的条件里没写状态函数，GitHub 默认补上 `success()`，所以前面红了它们本来就不跑（前提来源同上方 GitHub 文档）。
2. 一次作业里有一步红，整份作业就是红的，重跑也是整份作业重跑：GitHub 的“重跑失败作业”按作业重跑，不按步骤（[GitHub 文档：Re-running workflows and jobs](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs)，原文 “Re-running all the failed jobs in a workflow” 一节）。
3. PR 推新提交后，iPhone 检查只拿“同一个 PR 上次通过的运行”比对改动，红的运行不算：`.github/workflows/apple.yml:104` 步骤名原文“PR 上再和同一个 PR 上次通过的运行测的提交比，之后没再碰就不重跑”。所以红的那次里后面步骤即使绿了，下一次也照样要跑。
4. “前一个失败后面照跑”在 ADR 0292 里定的是**作业**之间，不是一份作业里的步骤：`docs/adr/0292-how-ci-runs-now.md:64` 原文“每次运行的 Mac 作业排成一条队……前一个失败时后面的照跑（`!cancelled()`）”，门槛 `validateAppleMacSlots`（`scripts/ci/check-policy.mjs:1027-1028`，原文 ``APPLE_MAC_SLOTS ${id} is skipped when ${needs[0]} fails; add !cancelled() to its if``）只查作业的 `if`。本方案不动作业，也不动每天定时那次（ADR 0336）。
5. 实测（我用 GitHub Actions 接口取 2026-12-14 以来全部 443 次 PR 触发的 `Apple` 运行、每次尝试的作业和步骤时长，到 2026-12-18 00:00Z）：`apple/iphone` 红了 98 次，共 8762 Mac 分钟；第一步红之后，重步骤又跑了 1899 Mac 分钟（约每天 470 分钟，接近 8 个 Mac 小时）。第一步红在端到端的 50 次、审计 29 次、单元测试 6 次、UI 测试 5 次、滚动测速 5 次、编译 2 次。第一步红之后重步骤又红的有 18 次作业：逐份读日志，其中 6 次是审计或滚动测速跑满 40 分钟超时、端到端跑满时限或 `HOST_NOT_SETTLED`（机器一直静不下来），10 次是端到端里 `IOS_E2E_STALL_HOST_HELD_UP`（整机停住）或已知偶发的接手浏览器、边写边显示回答这几条用例，2 次（作业 154527933147、154288757644）是 UI 测试先红、审计又红在 main 本来就有的子任务页步骤行读屏名字那一项（12-17 20:28Z 已由 PR 1374 修掉，不是这两个 PR 的问题）。没有一次是“PR 代码里另有一个独立问题，靠接着跑才提前发现”。
6. 之前踩过的坑是另一回事：`.github/workflows/apple-red-cancel.yml` 在同一提交的 Linux CI 红了时取消还在跑的 `apple/iphone`，CI 转绿再重跑；Linux 的一次偶发红会把一份本来能通过的 Mac 作业半路扔掉。本方案只在 iPhone 作业**自己**已经红了的时候才不跑后面的步骤，这时这份作业无论如何都过不了，扔掉的只有“顺便知道后面还红不红”这点信息（见前提 5，实际几乎都是机器问题）。

<a id="decision"></a>

## 决定

1. PR 触发（`pull_request`）的 `apple/iphone` 里，等机器安静、审计、滚动测速、端到端这四步的条件去掉 `!cancelled()`，回到 GitHub 默认的“前面都成功才跑”；UI 测试和 Mac 编译本来就是这样，不变。每天定时（`schedule`）和手动触发（`workflow_dispatch`）的运行照旧前面红了也跑完，因为那里要一次看全 main 上的问题去请人认领，也没有“马上推修复再跑一遍”。
2. 保存结果包、打印失败原因这些收尾步骤照旧在失败时跑（`failure()`、`always()`），红在哪一步的证据不少。
3. 作业最后加一步（只在 PR 上、失败时跑）：打印一行“因为前面已红而没跑的步骤”，并写进作业摘要，让做 PR 的线程知道哪些步骤这次没跑、修好后会在下一次跑。
4. 门槛：`scripts/ci/check-policy.mjs` 加一条检查：`apple/iphone` 里这四步的条件，凡是含 `!cancelled()` 或 `always()` 的，必须同时限定在非 PR 事件上；用现在 main 上的 `apple.yml` 证明它会拦。
5. ADR 0292 “PR 上跑哪些测试”一节加一句指向本文。

<a id="options"></a>

## 放弃的做法

- **只在某一步超时（机器慢）时才停**：能挡住“慢机器上一步超时、后面全跟着超时”这一种，但审计很快就红的那些情况（2~6 分钟红，后面又跑 30~40 分钟）照旧浪费；而且前提 2、3 说明后面结果本来就用不上，没理由只挡一部分。
- **把审计、端到端拆成独立作业并行**：每个作业都要重新开模拟器、编 App（约 15~25 分钟），还多占一台 Mac，和 ADR 0292 的“一次运行只占一台 Mac”冲突。
- **在 Linux CI 或别的工作流红了时连带取消**：就是前提 6 的老坑，不做。
- **调换步骤顺序、把最常红的放前面**：端到端红得最多（50 次）但它最依赖“机器已安静”，放前面会更容易撞上开机后的忙碌段（I-261130-ltnr）；可以以后单独评估，不放在本条。

<a id="consequences"></a>

## 后果

- 按前提 5 的数据，每天省下约 8 个 Mac 小时（5 台 Mac 一天最多 120 个 Mac 小时，约 6%），主要让排队的 PR 和每天的 TestFlight 包更早拿到机器。
- 代价：一个 PR 若同时有审计问题和另一个独立的端到端问题，要多跑一轮才看到第二个。过去 4 天的 98 次红里没出现过这种情况（前提 5）；上线后看 20 次 PR 红：若有 2 次以上是“修好第一步后，第二轮又红在另一个独立的代码问题”，就回到本文重新评估。
- 每天定时的 main 全套不受影响，照旧跑完并认领。

<a id="implementation"></a>

## 实现

- `.github/workflows/apple.yml` 的 `apple/iphone`：等机器安静、审计、滚动测速、端到端四步的条件开头换成 `applePrStopsAfterRed` 那条表达式（PR 上是 `success()`，其他事件是 `!cancelled()`）；UI 测试、滚动测速、Mac 编译、端到端加了步骤编号，作业最后一步在 PR 上失败时按“这次本该跑、结果是跳过”列出没跑的步骤，打印 `APPLE_SKIPPED_AFTER_RED` 并写进作业摘要。作业时限因多出的 1 分钟收尾步骤从 358 改成 359 分钟。
- `scripts/ci/check-policy.mjs` 的 `validateApplePrStopsAfterFirstRed`：`apple/iphone` 里调 `xcodebuild`、`scroll-bench.sh`、`e2e.sh`、`wait-host-settled.sh` 的步骤，去掉那条表达式后条件里不许再有 `always()`、`cancelled()`、`failure()`。在合入前 main（527bc36ed）的 `apple.yml` 上运行，报 `APPLE_PR_STOPS_AFTER_FIRST_RED`（第一处就是等机器安静那一步）；改后的工作流通过。
- 测试：`test/tooling/hosted-ci-setup.test.mjs` 一条正向、三条反向（端到端带回 `!cancelled()`、滚动测速用 `always()`、UI 测试用 `failure() ||`），`test/tooling/ios-e2e-host-settle.test.mjs` 改成认新条件。
