---
status: active
document_type: adr
decision_status: accepted
approved_version: "070be765ac2b"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrDxEmzsggTRw4XoT7JGbzET"
approved_at: "2026-12-21T22:33:46Z"
approved_choice: "同意(版本 070be765ac2b)；Andy 用文字回的：只要能加快速度，我都按照你的建议来做"
implementation: in_progress
supersedes: "https://github.com/sixianli/himawari-agent/blob/2f0f9f248a3a71295db329d8919a2e182c27e8a9/docs/adr/0336-main-reruns-the-iphone-check-once-a-day-not-after-every-merge.md, https://github.com/sixianli/himawari-agent/blob/2f0f9f248a3a71295db329d8919a2e182c27e8a9/docs/adr/0354-pull-request-iphone-check-stops-at-the-first-red-step.md"
superseded_by: ""
amends: "docs/adr/0292-how-ci-runs-now.md, docs/adr/0353-integration-tests-run-in-queue-candidates-not-on-every-pull-request-push.md"
date: "2026-12-22"
covers: ".github/workflows/apple.yml, .github/workflows/testflight.yml, .github/workflows/ci.yml, .github/workflows/main.yml, .github/workflows/deploy-production.yml, scripts/ci/merge-queue.mjs"
verified_at: f84bec09d
---

# ADR 0373：整套 iPhone 测试放到合并后跑，出包不再等它

<a id="contents"></a>

## 阅读导航

- [要 Andy 定什么](#ask)
- [两个问题的回答](#answers)
- [前提](#premises)
- [决定](#decision)
- [会漏什么](#cost)
- [每道检查怎么处理](#checks)
- [放弃的做法](#options)
- [验收](#acceptance)

本文的 CI 指每次改代码后自动跑的检查和测试；PR 指一次等待合并的改动；main 指大家合并进去的主线代码；TestFlight 是苹果给内测用户装 App 的渠道，“出包”指把 App 传上去到手机能装。“端到端测试”指开着真服务器、在模拟器（电脑上的虚拟 iPhone）里真点真发消息的测试；“合并队列”是排队合并 PR 的自动程序，它把几个 PR 和最新 main 合在一起先测一遍，这份合在一起的代码叫“候选”。时间窗口是 2026-12-18 15:23 到 2026-12-22 07:10（JST）。

<a id="ask"></a>

## 要 Andy 定什么

同不同意把整套 iPhone 界面测试从“每个 PR 合并前、每次出包前”挪到“合并后”跑。这会改掉两条现有规则：真服务器端到端测试挡客户端和接口改动的合并（Andy 同意过，[PR 902](https://github.com/sixianli/himawari-agent/pull/902)），无障碍审计（用苹果的工具查颜色对比度、字号、读屏名字）挡 PR 合并（[PR 1111](https://github.com/sixianli/himawari-agent/pull/1111)）。不花钱。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。** Google 的规矩是合并前只跑又快又稳的测试，漏掉的由合并后的测试抓，抓到就撤回；出包取“全绿的那个版本”，不取最新版本。Firefox 的 iPhone App 用单元测试和一小组冒烟测试（只试最主要几条路的测试）挡合并，完整界面测试每天跑。Uber 让时好时坏的测试只报告、不挡合并。用户那边看到的是包按时有、改动当天能用上。

**这是根因还是表面修补。** 是根因。慢的原因不是机器少，而是把“跑一次两小时、跑完的有六成会红、红了又大多和这个改动无关”的整套 iPhone 测试，放在每个 PR 合并前和每次出包前。之前的优化（关 Spotlight、红了就停、出包先拿 Mac）都没动这个摆法。它还会一直变长：两个月里 `npm run check` 从 8 步长到 79 步，界面测试从 0 长到 131 条，因为规则要求每个事故都加一道门槛，却没有规定门槛最多能占多久。

<a id="premises"></a>

## 前提

数字都来自 GitHub Actions 接口：上述窗口内全部 4,813 次运行、它们的作业和步骤时长、335 个 PR 的事件。GitHub 上更早的运行已经删掉，取不到。

1. iPhone 检查是一个串行的大作业：`.github/workflows/apple.yml:128-129`，原文 `runs-on: macos-26`、`timeout-minutes: 359`。绿一次的中位数是 115 分钟，其中界面测试约 56、端到端 33、审计 32、滚动测速 16、单元测试 9、编译 9（各步取各自的中位数，不是每次都全跑，加起来不等于总数）。
2. 它在 PR 上占到 Mac 跑了 113 次：绿 31 次、红 48 次、中途取消 34 次，跑完的里面红占 61%。逐个看这 48 次红以后线程实际改了什么：35 次（73%）和这个 PR 无关（main 上本来就有的问题、机器太慢、审计误报、机器故障），5 次是 PR 自己新写的测试有错，2 次没有定论，6 次是这个 PR 的 App 代码真有问题（4 个颜色对比度或读屏名字、1 个日期计算、1 个按钮标识被盖住）。
3. 要占 Mac 的 PR，从标成准备合并到合进 main 中位数 831 分钟（27 个），不占 Mac 的 98 分钟（16 个）；到上线分别是 1122 和 162 分钟。占 Mac 的 PR 里，花在“红了、改、再推”上的时间中位数是 723 分钟。
4. 出包在同一个作业里先跑整套端到端再上传：`.github/workflows/testflight.yml:65-66`，原文“上传前先在模拟器上跑端到端测试，不过就不上传”。最近 5 次出包，端到端每次 52 到 67 分钟，3 次红都红在这一步，到现在没有一次证实是 App 的错；其余步骤合计 8.5 到 9.8 分钟，苹果处理 2.0 到 2.4 分钟。
5. 单元测试那 9 分钟里，781 条测试真正跑只用了 27 秒（作业 156388351117 的日志），其余是把代码又编译了一遍。
6. 上线前固定等 10 分钟：`.github/workflows/deploy-production.yml:50`，原文 `DEPLOY_DEBOUNCE_SECONDS: ${{ github.event_name == 'workflow_run' && '600' || '0' }}`。真正上线中位数 8.2 分钟。
7. 合并后 `Main confirmation`（合进 main 后再确认一遍的工作流，`.github/workflows/main.yml`）跑了 47 次，没有红过一次；其中 12 次把整套 CI 又跑了一遍，而合并队列刚测过这些代码。
8. 免费账号同时最多 20 个作业，其中 Mac 最多 5 个（[GitHub 文档](https://docs.github.com/en/actions/reference/limits)）。用窗口内 135 次真实的 App 改动推送做模拟：每次占 Mac 约 24 分钟、只用 3 台时，从推送到出结果中位数 29 分钟，九成在 49 分钟内。所以不缺机器。
9. Google：“which tests should be run on presubmit? Our general rule of thumb is: only fast, reliable ones. You can accept some loss of coverage on presubmit, but that means you need to catch any issues that slip by on post-submit, and accept some number of rollbacks.”和 “At Google, most teams cut these at green, as opposed to true, head.”（[Software Engineering at Google 第 23 章](https://abseil.io/resources/swe-book/html/ch23.html)）。
10. Firefox iOS：单元测试和冒烟测试挡合并，完整功能测试每天跑（[测试分类说明](https://github.com/mozilla-mobile/firefox-ios/wiki/Firefox-iOS-Test-Types)）。Uber：“Other flaky tests, such as integration tests, are run in non-blocking mode as FYI only”（[Uber 工程博客](https://www.uber.com/blog/flaky-tests-overhaul)）。苹果的 `xcodebuild`（命令行编译和测试工具）自带失败重试，用来分辨时好时坏的测试（[WWDC21 10296](https://developer.apple.com/videos/play/wwdc2021/10296/)）。
11. 端到端抓到过真问题，不能删：“接手浏览器”在忙的机器上会早于第一帧画面，PR 1415 自己是绿的，合并后别的 PR 才连红 6 次，由提交 56b2f684c 修好。它挡住的都是别人的 PR，本来就该在合并后的 main 上抓。
12. 事故规则只要求加门槛：`.claude/rules/incident-gates.md:4`，原文“每个事故都以一道自动检查结束”。没有一条写门槛最多占多久、什么时候可以撤。

<a id="decision"></a>

## 决定

1. **合并前只跑又快又稳的检查，每个作业 10 分钟内跑完。**
   - 服务器这边一条测试都不少，因为合并后会自动上生产。每套只跑一次：PR 推送时跑静态检查、单元测试、工具测试、安全和编译；候选跑集成测试，外加类型检查和单元测试（防止两个 PR 各自没错、合在一起坏）。慢的作业拆开并行。
   - 只有改到 App 代码、App 测试或工程文件的 PR 才占 Mac。Mac 上只做三件事：编译 iPhone 和 Mac App、跑单元测试、跑这个 PR 自己新增或改动的界面测试。目标 24 分钟。
2. **整套 iPhone 测试改在合并后的 main 上循环跑。** App 或端到端用到的服务器代码有新合并就测最新的 main：编译一次，界面、端到端、滚动测速分到几台干净的机器上跑，最多同时占 2 台 Mac，一轮目标 80 分钟。红了不挡任何别的 PR。
3. **红了由程序处理，不等人。** 先在新机器上只重跑红的那几条，最多两次。重跑过了，记为时好时坏，当天报告；同一条一周内第二次出现就自动开事故去修。重跑仍红，就是真坏：程序在上次全绿以来的合并里找出是哪一次弄坏的；只改了 App 的，自动撤回并通知那个线程修好再合；连着服务器一起改的不自动撤，通知那个线程马上修。
4. **出包和测试分开。** 出包只做归档、上传、等苹果处理完。每天早上的包取最近一次整套全绿的 main；24 小时内没有全绿的，就出最新的 main。Andy 随时要包，立刻出最新的 main。两种包的测试说明都自动写明“整套测试：已通过 / 正在跑 / 哪几条没过”，跑完自动更新。
5. **去掉重复和白等。** 候选测过的代码和合并后的 main 一模一样就直接上线，不再跑 `Main confirmation`；去掉上线前固定的 10 分钟等待；无障碍审计只在每晚跑一次、只报告，对比度这类能算出来的留在静态检查里；自动生成的文件由合并队列重新生成，不再因为没更新而变红；`apple-red-cancel` 工作流失去用处，删掉。
6. **门槛要有时间预算，防止再长回来。** 合并前任何作业超过 12 分钟（Mac 作业 30 分钟）就直接失败，逼着拆开或挪走。`.claude/rules/incident-gates.md` 加一条：新门槛先放在 Linux 检查或合并后的测试里，要放进合并前的 Mac 作业，得证明只有那里拦得住。每周自动重算下面“验收”里的数字，超标就自动开事故。

<a id="cost"></a>

## 会漏什么

| 会发生的事 | 多久发现 | 怎么兜住 |
| --- | --- | --- |
| 一个 PR 弄坏了别处的界面，先进了 main | 约 1 到 2 小时，以前是合并前 | 自动找出是哪次合并、撤回；每天早上的包不取坏的版本 |
| Andy 临时要的包里带着还没测完的改动 | 装的当时就看得见 | 测试说明写明整套测试跑没跑完、哪几条没过 |
| 对比度、读屏名字这类问题 | 当晚的审计 | 审计报告自动开给改动那一页的线程；能算的对比度在静态检查里当场拦 |

按前提 2，三天半里会晚发现的是 5 个问题（4 个对比度或读屏名字、1 个按钮标识），另外 1 个日期计算错误由单元测试照样在合并前拦住。

<a id="checks"></a>

## 每道检查怎么处理

“窗口”指上面那三天半。

| 检查 | 窗口内拦到的真错误 | 处理 |
| --- | --- | --- |
| 静态检查 79 步 | 13 次，集中在 7 步 | 留在合并前，改成并行 |
| 单元、合同、工具测试 | 9 次 | 留在合并前，拆成两份 |
| 集成测试 | 2 到 3 次 | 留在候选，从 3 份拆成 6 份 |
| 安全、密钥扫描 | 0 次，漏一次代价大、只要 3 分钟 | 留在合并前 |
| 上线演练 | 11 次 | 只在改到上线相关文件时跑；2026-12-23 起从 PR 挪到合并候选、只跑一次，原因见 [ADR 0292](0292-how-ci-runs-now.md) |
| iPhone 编译和单元测试 | 1 次（日期计算） | 留在合并前，只编译一次 |
| iPhone 界面测试 | 1 次（按钮标识被盖住） | 合并前只跑本 PR 改到的，整套挪到合并后 |
| iPhone 端到端 | 0 次（合并后暴露过 1 个真问题） | 挪到合并后；出包前不再跑 |
| 滚动测速 | 0 次 | 挪到合并后 |
| 无障碍审计 | 4 次，另外 19 次红不是该 PR 的 App 代码问题 | 挪到每晚，只报告 |
| `Main confirmation` | 0 次（47 次运行） | 删 |
| 上线前等 10 分钟 | 不是检查 | 删 |
| `apple-red-cancel` | 不是检查 | 删 |
| 评测保护 `eval-integrity` | 不在本文判断 | 由 [ADR 0371 的 PR 1516](https://github.com/sixianli/himawari-agent/pull/1516) 处理，合成一次全量扫描 |

<a id="options"></a>

## 放弃的做法

- **只花钱换更快的 Mac。** 按现在的用法每月约 83,000 Mac 分钟，按 [WarpBuild](https://www.warpbuild.com/runners/macos) 6 核每分钟 0.08 美元算约 6,600 美元；机器快一倍也要约 3,300 美元。红的 73% 和改动无关，照样要重来。
- **按本文改完再租 Mac。** 只把合并前那一步放上去，每月约 2,100 美元，App 改动大约再快 10 分钟。可以以后再加，不影响本文。
- **自己买一台 Mac mini。** 仓库是公开的，GitHub 的建议是只在私有仓库用自己的机器（[文档](https://docs.github.com/en/actions/how-tos/manage-runners/self-hosted-runners/add-runners)，原文 “We recommend that you only use self-hosted runners with private repositories”），别人提的 PR 可能在它上面跑代码。
- **只拆出包，合并前不动。** 出包会快，但带界面的改动仍要半天左右才能合并，包里装不到新东西。
- **整套界面测试直接删掉。** 最快，但“接手浏览器”那类问题就要由 Andy 发现，等于让他当测试员。
- **用模型预测该跑哪些测试**（Meta 的做法）。要大量历史结果才准，我们的量太小。

<a id="acceptance"></a>

## 验收

全部做完后，用同一个统计脚本重算连续 20 个要占 Mac 的 PR、20 个其他 PR 和 10 次出包：

| 看什么 | 现在 | 要达到 |
| --- | --- | --- |
| 要占 Mac 的改动，准备合并到合入，中位数 | 831 分钟 | 45 分钟以内，九成在 75 分钟内 |
| 其他改动，准备合并到合入，中位数 | 98 分钟 | 35 分钟以内 |
| 其他改动，准备合并到上线，中位数 | 162 分钟 | 45 分钟以内 |
| 出包，拿到 Mac 到手机能装 | 60 到 69 分钟，5 次成功 2 次 | 15 分钟以内，10 次成功 9 次以上 |
| iPhone 检查因为和 PR 无关的原因变红 | 跑完 79 次，其中 35 次 | 20 次里最多 1 次 |

反向验收，每一条都要真的试一遍：放一个弄坏界面的改动进 main，合并后的测试要变红、找对是哪次合并、自动撤回；放一个服务器错误，合并前就要拦住；放一个没有任何问题的改动，全程不许有红。

“要达到”那一列是用窗口内 284 个真实合入 PR 的到达时间模拟出来的（App 改动合入中位数 45 分钟，其他改动合入 33 分钟、上线 42 分钟），不是实测。GitHub 自己没有 Mac 可分的情况不受本文影响：窗口内发生过 3 次，最长等了 3 个半小时。
