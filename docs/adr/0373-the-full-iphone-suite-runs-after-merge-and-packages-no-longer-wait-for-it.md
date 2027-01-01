---
status: active
document_type: adr
decision_status: accepted
approved_version: "5489233c2964"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgr2GNiTRB8x5KbCxbxt2Piq7"
approved_at: "2026-12-23T07:31:47Z"
approved_choice: "同意（版本 5489233c2964）"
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

- [Andy 定了什么](#ask)
- [两个问题的回答](#answers)
- [前提](#premises)
- [决定](#decision)
- [实现对照](#implementation-map)
- [夜里几件事的钟点](#night)
- [会漏什么](#cost)
- [每道检查怎么处理](#checks)
- [放弃的做法](#options)
- [验收](#acceptance)

本文的 CI 指每次改代码后自动跑的检查和测试；PR 指一次等待合并的改动；main 指大家合并进去的主线代码；TestFlight 是苹果给内测用户装 App 的渠道，“出包”指把 App 传上去到手机能装。“端到端测试”指开着真服务器、在模拟器（电脑上的虚拟 iPhone）里真点真发消息的测试；“合并队列”是排队合并 PR 的自动程序，它把几个 PR 和最新 main 合在一起先测一遍，这份合在一起的代码叫“候选”。“普通机器”指 GitHub 的 Linux 机器，“名额”指同一时刻最多能跑几个作业。时间窗口是 2026-12-18 15:23 到 2026-12-22 07:10（JST）；写明“12-23”的数字取自 2026-12-23 00:00 到 16:12。

<a id="ask"></a>

## Andy 定了什么

**白天整套 iPhone 测试给改动和出包让出 Mac，只用没人等的 Mac；每晚 00:30 固定跑完一整轮。** Andy 2026-12-23 16:31 JST 同意。不花钱。代价是：像 12-23 这么忙的白天，有人弄坏别处界面，要几个小时才发现，最晚当晚；以前写的是 1 到 2 小时。早上的包不受影响。

Andy 2026-12-21 同意过[上一版](https://github.com/sixianli/himawari-agent/blob/b7dffbeefac7eef8dad1bf19f7e62009c82077e6/docs/adr/0373-the-full-iphone-suite-runs-after-merge-and-packages-no-longer-wait-for-it.md)（版本 `070be765ac2b`），2026-12-23 又定了不花钱租 Mac（原话：“不同意，因为我不想额外花钱”）。这一版改决定 1、2、4、5，加决定 7，决定 3 和 6 一字没动。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。** Google 的规矩是合并前只跑又快又稳的测试，漏掉的由合并后的测试抓，抓到就撤回；出包取“全绿的那个版本”，不取最新版本。Firefox 的 iPhone App 用单元测试和一小组冒烟测试（只试最主要几条路的测试）挡合并，完整界面测试每天跑。Uber 让时好时坏的测试只报告、不挡合并。机器不够时，Google 也是把合并后的测试攒成一批，机器腾得出来就跑一批，先保证开发者手上的改动能测。用户那边看到的是包按时有、改动当天能用上。

**这是根因还是表面修补。** 是根因。慢的第一个原因是把“跑一次两小时、跑完的有六成会红、红了又大多和这个改动无关”的整套 iPhone 测试，放在每个 PR 合并前和每次出包前。之前的优化（关 Spotlight、红了就停、出包先拿 Mac）都没动这个摆法。它还会一直变长：两个月里 `npm run check` 从 8 步长到 79 步，界面测试从 0 长到 131 条，因为规则要求每个事故都加一道门槛，却没有规定门槛最多能占多久。第二个原因 12-23 才量清楚：Mac 和普通机器共用 20 个名额，普通作业一多，GitHub 就不给 Mac；拿到的 Mac 又有一半多不是在测 PR。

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
8. 免费账号同时最多 20 个作业，其中 Mac 最多 5 个，而且用 Mac 的人多时会更慢（[GitHub 文档](https://docs.github.com/en/actions/reference/limits)，原文 “During periods of high demand, jobs that run on macOS runners may take longer to start”）。上一版按“稳定有 3 台 Mac”模拟，得出“不缺机器”，这个前提是错的。12-23 实测：Mac 平均每刻只有 1.9 台在跑；有作业在等 Mac 时，普通作业在跑 15 台以内，GitHub 平均给 2.5 台 Mac，16 到 17 台给 1.8 台，18 台以上只给 0.7 台。
9. Google：“which tests should be run on presubmit? Our general rule of thumb is: only fast, reliable ones. You can accept some loss of coverage on presubmit, but that means you need to catch any issues that slip by on post-submit, and accept some number of rollbacks.”和 “At Google, most teams cut these at green, as opposed to true, head.”（[Software Engineering at Google 第 23 章](https://abseil.io/resources/swe-book/html/ch23.html)）。机器不够时的做法见 [Taming Google-Scale Continuous Testing](https://web.eecs.umich.edu/~xwangsd/courses/w23/readings/googletest.pdf)：“bundle a number of consecutive code commits together, and run (or cut) a milestone as frequently as possible given the available compute resources”。
10. Firefox iOS：单元测试和冒烟测试挡合并，完整功能测试每天跑（[测试分类说明](https://github.com/mozilla-mobile/firefox-ios/wiki/Firefox-iOS-Test-Types)）。Uber：“Other flaky tests, such as integration tests, are run in non-blocking mode as FYI only”（[Uber 工程博客](https://www.uber.com/blog/flaky-tests-overhaul)）。苹果的 `xcodebuild`（命令行编译和测试工具）自带失败重试，用来分辨时好时坏的测试（[WWDC21 10296](https://developer.apple.com/videos/play/wwdc2021/10296/)）。
11. 端到端抓到过真问题，不能删：“接手浏览器”在忙的机器上会早于第一帧画面，PR 1415 自己是绿的，合并后别的 PR 才连红 6 次，由提交 56b2f684c 修好。它挡住的都是别人的 PR，本来就该在合并后的 main 上抓。
12. 事故规则只要求加门槛：`.claude/rules/incident-gates.md:4`，原文“每个事故都以一道自动检查结束”。没有一条写门槛最多占多久、什么时候可以撤。
13. 12-23 的 31.3 小时 Mac 花在：PR 检查 45%，合并后的整套测试 32%，为看界面单独开的截图 12%，审计和滚动测速 11%（本该夜里跑，GitHub 的定时晚了 6 小时，跑到了白天），出包 2%。PR 检查拿到 Mac 前等了中位 26 分钟、九成 94 分钟，77 次请求里只有 34 次拿到。
14. 整套测试分两份、每份占一台 Mac 约 84 分钟，中途不让；其中开机、下载、等机器安静 9 到 11 分钟。

<a id="decision"></a>

## 决定

1. **合并前只跑又快又稳的检查，每个作业 10 分钟内跑完。**
   - 服务器这边一条测试都不少，因为合并后会自动上生产。每套只跑一次：PR 推送时跑静态检查、单元测试、工具测试、安全和编译；候选跑集成测试，外加类型检查和单元测试（防止两个 PR 各自没错、合在一起坏）。慢的作业拆开并行。
   - 只有改到 App 代码、App 测试或工程文件的 PR 才占 Mac。Mac 上只做三件事：编译 iPhone 和 Mac App、跑单元测试、跑这个 PR 自己新增或改动的界面测试。目标 24 分钟。
   - 界面改动要看的截图，在同一台 Mac 上编译完顺手截，截哪几页按改到的文件自动算，不再为截图另占一台 Mac。
2. **整套 iPhone 测试在合并后的 main 上跑，白天只用没人等的 Mac，每晚固定跑完一轮。** 红了不挡任何别的 PR。
   - 白天：App 或端到端用到的服务器代码有新合并，就测最新的 main。编译一次，切成每份约 25 分钟的小份，每份在一台干净的机器上跑，最多同时占 2 台 Mac。每份开跑前先看有没有 PR 检查或出包在等 Mac，有就先让，它们都拿到以后再接着跑剩下的份。
   - 夜里：每晚 00:30 从头跑一轮最新的 main，只给出包让路，不给别的让，目标是 05:30 出包之前跑完。main 从上次全绿以来没改到 App 就不跑。
3. **红了由程序处理，不等人。** 先在新机器上只重跑红的那几条，最多两次。重跑过了，记为时好时坏，当天报告；同一条一周内第二次出现就自动开事故去修。重跑仍红，就是真坏：程序在上次全绿以来的合并里找出是哪一次弄坏的；只改了 App 的，自动撤回并通知那个线程修好再合；连着服务器一起改的不自动撤，通知那个线程马上修。
4. **出包和测试分开。** 出包只做归档、上传、等苹果处理完。每天早上的包取最近一次整套全绿的 main，正常就是夜里那一轮。夜里那轮红了，就取弄坏它的那次合并之前的版本；查不出是哪次、24 小时内又没有全绿的，才出最新的 main。Andy 随时要包，立刻出最新的 main。两种包的测试说明都自动写明“整套测试：已通过 / 正在跑 / 哪几条没过”，跑完自动更新。
5. **去掉重复和白等。** 候选测过的代码和合并后的 main 一模一样就直接上线，不再跑 `Main confirmation`；去掉上线前固定的 10 分钟等待；无障碍审计只在每晚跑一次、只报告，排在整套测试后面，对比度这类能算出来的留在静态检查里；自动生成的文件由合并队列重新生成，不再因为没更新而变红；`apple-red-cancel` 工作流失去用处，删掉。
6. **门槛要有时间预算，防止再长回来。** 合并前任何作业超过 12 分钟（Mac 作业 30 分钟）就直接失败，逼着拆开或挪走。`.claude/rules/incident-gates.md` 加一条：新门槛先放在 Linux 检查或合并后的测试里，要放进合并前的 Mac 作业，得证明只有那里拦得住。每周自动重算下面“验收”里的数字，超标就自动开事故。
7. **普通作业少占名额，GitHub 才肯给 Mac。** 草稿不跑整套检查，被新推送取代的一轮马上停，上线演练只在候选跑一次，单元测试拆到 6 分钟以内。目标是有作业在等 Mac 时，九成的时间里普通作业不超过 15 台，也就是 20 个名额减去 Mac 的 5 个；每周和验收数字一起重算，超标就自动开事故。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 没做 | 反复出过事的界面例外：改到 `clients/apple/ui-test-map.json` 的 `beforeMerge` 登记的文件，合并前也跑看着它的那几条（[I-261130-t6s2](../incidents-and-gates.md) 第 6 次）。整套界面测试不在合并前跑、改到的页面在同一台 Mac 上顺手截图、单元测试压到约 5 到 7 分钟都已经做了（`test/tooling/apple-ui-tests.test.mjs`、`test/tooling/apple-screens.test.mjs`、`test/tooling/run-all-checks.test.mjs`）。差：每个作业 10 分钟内还没做到，12-24 量到集成测试最慢的一份 12.7 分钟、静态检查偶尔 11.3 分钟；接着压由做 ADR 0373 的线程做；Andy 2026-12-28 起按清单挑着做，这件还没挑到 | 2027-01-31 |
| 2 | 已做 | `test/tooling/main-iphone-turns.test.mjs`「白天：PR 检查在等，下一份不开跑；它拿到以后接着跑剩下的，不从头来」；`test/tooling/main-iphone-turns.test.mjs`「先编译一次，再一份一份领，最多同时两台 Mac；全过就下结论」；`test/tooling/main-iphone-turns.test.mjs`「夜里那轮不让 PR 检查，只让出包；过了出包的点就和白天一样」；`test/tooling/main-iphone-turns.test.mjs`「上次有结论以来只改了文档，就不开；没有要跑的测试时直接记全绿，不占 Mac」 | |
| 3 | 已做 | `test/tooling/main-iphone.test.mjs`「只改了 App 的自动撤回并留言；连着服务器改的不撤，只留言让它马上修」；`test/tooling/main-iphone.test.mjs`「重跑就过的算时好时坏，整轮仍算绿」；`test/tooling/main-iphone.test.mjs`「同一条一周内第二次时好时坏才开事故，开过的不重复开」；`test/tooling/main-iphone.test.mjs`「两条测试被两次不同的合并弄坏，各找各的」 | |
| 4 | 已做 | `test/tooling/hosted-ci-setup.test.mjs`「出包只归档和上传：不跑测试、不装依赖，只占一台 Mac，30 分钟内必须结束（ADR 0373）」；`test/tooling/package-commit.test.mjs`「每天的包：最新的 main 没全绿时，取 24 小时内最近一次全绿的，不带上弄坏的那次」；`test/tooling/package-commit.test.mjs`「Andy 随时要的包总是最新的 main」；`test/tooling/package-commit.test.mjs`「正在跑改成已通过或哪几条没过，下面的改动原样留着」 | |
| 5 | 已做 | `test/tooling/deploy-production-workflow.test.mjs`「main 一有推送就触发，不等合并后的重复确认，也没有固定等待」；`test/tooling/merge-queue.test.mjs`「[ADR-0373] 自动生成的文件由队列重新生成」；`test/tooling/main-iphone-audit.test.mjs`「只有页面有问题：只找改到那一页的，没碰的不打扰；测速也红了，改了客户端的都说一声」 | |
| 6 | 已做 | `test/tooling/job-budgets.test.mjs`「把哪个作业改到上限以上都拦下，不只看汇总里的那几个」；`test/tooling/job-budgets.test.mjs`「没写上限的也拦；刚好等于上限、只在定时或手动时跑、贴标签才跑的放行」；`test/tooling/ci-targets.test.mjs`「超标就登记一个事故，写明哪几项；事故没关之前不重复登记，新超标的那一项另记」；`test/tooling/ci-targets.test.mjs`「[I-261225-ci0o] PR 上最慢的作业每天都看，只看最近 20 轮：1 月 1 日那样一直 11 分多当天就登记，不等满一周；修好以后旧的慢不再算」；`test/tooling/ci-targets.test.mjs`「从开始收数据满一周才第一次重算，之后每周一次，定时晚到或早到几小时都不会漏一周」；新门槛先放哪写在 `.claude/rules/incident-gates.md`；`npm run check:ci-policy` | |
| 7 | 没做 | 草稿不跑整套检查、演练只在候选跑（`test/tooling/draft-rounds.test.mjs`「合并队列靠第一个作业认出草稿那一轮：它在草稿上跳过，必需的检查都排在它后面」）、每周重算“普通作业不超过 15 台”（`test/tooling/ci-targets.test.mjs`「普通作业占满的比例按分钟合起来算，不是每天的比例取平均」）都做了。差：单元测试稳定在 6 分钟以内，12-24 量到 5.3 到 7 分钟，接着压由做 ADR 0373 的线程做；Andy 2026-12-28 起按清单挑着做，这件还没挑到 | 2027-01-31 |

<a id="night"></a>

## 夜里几件事的钟点

钟点是实现细节，量了新数据可以直接改，不用再问 Andy。都由生产机的定时器准点触发，GitHub 自己的定时每天晚 3 到 6 小时，只兜底。

| 时间（JST） | 做什么 | 为什么在这时 |
| --- | --- | --- |
| 00:30 | 整套 iPhone 测试固定一轮；Mac 安装包 | 白天的改动基本停了；两台 Mac 大约两个多小时跑完 |
| 02:45 | 无障碍审计和滚动测速 | 等整套测试基本跑完再开，不抢 Mac；审计 6 份、每份实测 31 到 38 分钟，两台一起跑约两小时，5 点前后跑完；2026-12-25 起没分到 Mac 的份放回去接着领，到了白天给 PR 检查和出包让路 |
| 05:30 | 早上的 TestFlight 包 | 只占一台 Mac 约 17 分钟，苹果处理最长见过 33 分钟。就算审计只拿到一台 Mac、还没跑完，出包最多等手头那一份（60 分钟上限），仍赶得上 08:30 |

<a id="cost"></a>

## 会漏什么

| 会发生的事 | 多久发现 | 怎么兜住 |
| --- | --- | --- |
| 一个 PR 弄坏了别处的界面，先进了 main | 不忙时 1 到 2 小时，像 12-23 这么忙时几个小时，最晚当晚 | 自动找出是哪次合并、撤回；每天早上的包不取坏的版本 |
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
| 单独开的截图 | 不挡合并；12-23 跑了 12 次，红 5 次 | 并进 PR 的 Mac 检查；整个 App 的截图仍可手动开 |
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
- **按本文改完再租 Mac。** 每月约 2,100 美元。Andy 2026-12-23 不同意额外花钱。
- **整套测试白天完全不跑。** 同样重放，PR 等 Mac 的中位还能从 8 分钟降到 2，九成从 33 降到 21；但不管忙不忙，都要等到夜里才知道白天弄坏了什么，空着的 Mac 也白白不用。
- **合并队列限制“同时最多几件 App 改动占 Mac”。** 用 12-23 的真实作业重放：限 3 件，等 Mac 的中位从 8 分钟变 11，九成从 33 变 27；限 2 件变 15 和 35。它只改谁先谁后，不会多出 Mac，不值得多一套规则。积压期间由人工排先后就够。
- **用 Xcode Cloud（苹果自己的云端编译）。** 会员每月送 25 小时（[苹果](https://developer.apple.com/xcode-cloud/get-started/)），一天只有 50 分钟，不到现在用量的 2%。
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
| PR 检查等 Mac 的时间 | 中位 26 分钟，九成 94 分钟（12-23） | 中位 10 分钟以内，九成 35 分钟以内 |
| 合并候选里最慢的那个作业（决定 1 的“10 分钟内跑完”，不算上线演练） | 中位 10.9 分钟，九成 12.3 分钟（12-24，35 趟） | 九成在 10 分钟以内 |
| PR 检查里最慢的那个普通作业（同一条，`build`、`tooling`、`security` 只在 PR 上跑） | 九成 11.9 分钟（2027-01-02，40 轮工具测试） | 最近 20 轮的九成在 10 分钟以内，每天看 |
| 有作业在等 Mac 时，普通作业超过 15 台的时间 | 44%（12-23） | 10% 以内 |

反向验收，每一条都要真的试一遍：放一个弄坏界面的改动进 main，合并后的测试要变红、找对是哪次合并、自动撤回；放一个服务器错误，合并前就要拦住；放一个没有任何问题的改动，全程不许有红；白天有 PR 在等 Mac 时，整套测试的下一份不许开跑；夜里那轮红了，早上的包不许带着弄坏它的那次合并。

“要达到”那一列是用窗口内 284 个真实合入 PR 的到达时间模拟出来的（App 改动合入中位数 45 分钟，其他改动合入 33 分钟、上线 42 分钟），不是实测。那次模拟按 3 台 Mac 算，像 12-23 这样 16 小时推 77 次 App 改动的日子做不到 45 分钟。等 Mac 那一行是用 12-23 全部真实作业、按实际给的 Mac 数重放出来的：今天的做法是中位 37、九成 136，全部改完是 8 和 33。GitHub 自己没有 Mac 可分的情况不受本文影响：窗口内发生过 3 次，最长等了 3 个半小时。
