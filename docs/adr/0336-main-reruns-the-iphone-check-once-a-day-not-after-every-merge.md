---
status: active
document_type: adr
decision_status: accepted
approved_version: "3e88902c2fab"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrHDTnfzYbNiHd6KQTsSCWXA"
approved_at: "2026-12-16T02:20:07Z"
approved_choice: "同意(版本 3e88902c2fab)"
implementation: implemented
supersedes: ""
superseded_by: ""
date: "2026-12-16"
covers: ".github/workflows/apple.yml, scripts/ci/apple-scope.mjs, scripts/ci/main-claim.mjs, scripts/ci/check-policy.mjs"
verified_at: "409377c44c6792ea22e4f23ac90e7f4b2ea914ec"
---

# ADR 0336：合并后 main 上的 iPhone 全套检查改成每天跑一次

<a id="contents"></a>

## 阅读导航

- [两个问题的回答](#answers)
- [前提](#premises)
- [决定](#decision)
- [放弃的做法](#options)
- [后果](#consequences)

本文的“iPhone 全套检查”指 `Apple` 工作流里的 `apple/iphone` 作业：在 GitHub 的 Mac 机器上编 iPhone App，跑单元测试、示例场景的界面测试和真服务器端到端测试，一次 64 到 140 分钟。“候选”指合并队列把排队的 PR 和最新 main 合在一起、推到 `mq/` 分支上测的那个提交。“Mac 分钟”指占用 GitHub Mac 机器的时间，免费账号同时只给 5 台。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。**

- **GitHub 自己的合并队列。** 只给组织名下的公开仓库或企业版私有仓库用（[GitHub 文档：Merging a pull request with a merge queue](https://docs.github.com/en/enterprise-cloud@latest/pull-requests/how-tos/merge-and-close-pull-requests/merging-a-pull-request-with-a-merge-queue)），本仓库在个人账号下用不了，所以我们自己写了队列（ADR 0292）。它在候选上跑必需的检查，合并后不再重跑。
- **Chromium。** 合并前的检查（CQ，提交队列）和合并后的检查（CI 构建机）分开：慢的、贵的测试默认只在合并后跑，作者想提前跑可以手动要（[Chromium 文档：CQ](https://chromium.googlesource.com/chromium/src/+/HEAD/docs/infra/cq.md)、[新建构建机](https://chromium.googlesource.com/chromium/src/+/2ea4cd09beb47ca62bb96133aeb66494de766db2/docs/infra/new_builder.md)）。
- **Google 的 TAP。** 合并后的测试不是每个提交都跑，而是“在算力允许时，定期把上次以来受影响的测试一起跑一次”，把很多个提交攒成一批来摊成本（[Taming Google-Scale Continuous Testing, ICSE-SEIP 2017](https://research.google/pubs/taming-google-scale-continuous-testing/)，批处理的说法见其后续论文 [ICST 2025](https://hackthology.com/pdfs/icst-2025.pdf)）。
- 用户（这里是做 PR 的线程和 Andy）看到的：合并前的门槛不变；main 上的 iPhone 结果每天有一次，红了有人认领。

**这是根因还是表面修补。** 根因：每个 PR 合并前已经在“PR + 当时的 main”上跑过一次 iPhone 全套，合并后 main 上每次推送又跑一次，第二次只为抓“两个各自通过的 PR 合在一起才坏”这一种情况。12-01 以来这一种情况在 iPhone 检查上一次也没出现（见前提 5），却花了全部 Mac 时间的约 17%。去掉重复、保留每天一次兜底，是直接拿掉重复的那份工作，不是调参数。

<a id="premises"></a>

## 前提

1. main 每次推送都触发 iPhone 全套：`.github/workflows/apple.yml:9-10`，原文 `push:` / `branches: [main]`；范围从上次全绿算起，`.github/workflows/apple.yml:108`，原文 `github.event_name == 'push' && '--since-green'`。
2. 每天定时那次不跑 `apple/iphone`：`.github/workflows/apple.yml:121`，原文 `if: ${{ github.event_name != 'schedule' && ...`；定时写的是 `.github/workflows/apple.yml:12` 的 `cron: "0 18 * * *"`（03:00 JST），但 GitHub 的定时在本仓库实测晚 10 小时以上：`scripts/ci/schedule-register.json` 原文“GitHub 的定时触发在本仓库实测会晚 10 个小时以上甚至整段不跑（I-261205-eiit……）。只有晚几个小时也无所谓的工作才能用 schedule，并在这里登记”；最近三次定时运行的创建时间是 12-13 07:27Z、12-14 07:36Z、12-15 13:48Z，都落在 JST 白天到晚上。
3. 候选现在只跑 Linux：`docs/adr/0292-how-ci-runs-now.md:132`，原文“候选只跑 Linux 的 CI。`Apple` 工作流不在 `mq/` 分支上触发……所以 iPhone 检查沿用 PR 上的结果，不在候选上再占 Mac。”队列一次只测一个候选，候选测试期间 main 一动就作废：`scripts/ci/merge-queue.mjs` 的 `advance`，原文 `if (main !== candidate.base) { await github.cancel(run.id); return drop("main-moved"); }`；候选最长等 3 小时：同一文件第 22 行 `candidateTimeoutMs = 3 * 3600_000`。
4. Mac 用量（我从 GitHub Actions 接口取 2026-12-12 21:00Z 到 12-16 01:00Z 的全部 Apple 运行和作业时长统计）：总共 19816 Mac 分钟，main 推送的 iPhone 全套约 3400 分钟（约 17%），这期间实际跑完的 main 推送约 35 次；PR 上的 iPhone 作业等机器 p50 1 分钟、p90 45 分钟、最长 189 分钟。
5. main 上 iPhone 全套失败过的推送运行，接口能查到的 2026-12-01 以来共 9 次，全部已认领，原因都是偶发或已知问题（主线程卡顿门槛 I-261130-ltnr、测试登录站漏接 ECONNRESET I-261215-8glg、“等你同意”列表偶发 I-261215-1rjf、长对话跟随 I-261213-zgzl、无障碍登记 I-121），没有一次是两个 PR 合在一起才坏；事故清单里“两个 PR 合在一起才坏”的几条（I-261204-44hf、I-261203-n0ad）都在 Linux 检查上，候选已经会测。更早一次 I-261213-llxh（更新日志片段变多把说明挤出首屏）属于这一类，同期的 PR 运行也会碰到。
6. 每个 PR 的 iPhone 运行测的是“PR + 触发时的 main”（`pull_request` 事件检出的合并提交，`scripts/ci/apple-scope.mjs` 用注解 `APPLE_TESTED <提交>` 记下实际测过的提交）。过去 76 小时 78 次合入，平均每小时一次多，所以 main 上坏了，下一个 PR 的运行通常一两个小时内就会碰到。
7. 苹果无障碍审计 2026-11-28 已经由 Andy 定成每天凌晨跑一次（`docs/adr/0292-how-ci-runs-now.md:58`，原文“改吧，这个审计太耗时间了，改成每晚跑一次就行了”），夜里的定时运行、失败认领（`scripts/ci/main-claim.mjs` 的定时分支）都已经有了。
8. TestFlight 每天出包由生产机定时器在 05:30 JST 准点触发（提交 205ee49e7，起因就是 GitHub 定时不准），出包前在 main 上跑同一套端到端测试，不过就不上传：`.github/workflows/testflight.yml` 原文“上传前先在模拟器上跑端到端测试，不过就不上传”；当天没改 App 就不出（同一文件“看上一个成功出包以后有没有改 App，没改就不出包”）。今天 12-16 那次 20:30Z 触发后等 Mac 等到 01:08Z 才开跑（4.6 小时），端到端里 4 条“接手浏览器”用例没过，没出包；同一提交 9f7ae0bb5 在 main 推送的 iPhone 全套（运行 49631651427）里这 4 条是过的。

<a id="decision"></a>

## 决定

1. `Apple` 工作流去掉 `push: main` 触发，main 推送不再跑 iPhone 全套。
2. 每天的定时运行加上 `apple/iphone`，范围从上一次定时 iPhone 全绿的提交算起（和现在 `--since-green` 同一个判断，只是比的是定时运行），这之后 main 没改到苹果客户端或端到端测试碰得到的文件就跳过。它挂在已有的定时上，和审计、测速排在同一条 Mac 队里；GitHub 定时不准（前提 2），实际几点跑不固定，这项检查只用来发现 main 上合并造成的问题，晚几小时只是报告晚到，在 `scripts/ci/schedule-register.json` 的 `apple.yml` 说明里补上这一项。准点的那道（出包前的端到端）仍由 TestFlight 每天 05:30 JST 那次负责，不变。
3. 定时这次失败，沿用 `apple/claim`：列出上次全绿以来合进 main、改到相关文件的 PR 请它们认领；我（CI 稳定线程）兜底，读日志按事故流程认领。
4. 合并门槛不变：PR 上 `apple/iphone` 仍是必需检查，候选仍只跑 Linux。
5. `scripts/ci/check-policy.mjs` 加一道检查，拦“main 推送又跑 iPhone 全套”和“定时运行不跑 iPhone 全套”，用这次改动之前的 `apple.yml` 证明它会拦。

<a id="options"></a>

## 放弃的做法

- **候选上跑 iPhone 全套，main 不再跑（2026-12-16 Andy 在卡上先选的这个）。** 我发卡时说它“省下约 17% 的 Mac 时间”，这句错了，没先算就写上了。按过去 76 小时的真实合入模拟：78 次合入里 54 次的候选要跑 iPhone（PR 测过之后 main 又改了苹果或端到端相关文件，所以候选的内容和 PR 测过的不一样，不能沿用）。队列一次只测一个候选，每个候选从 30 分钟变成 80 到 140 分钟，等的 PR 会攒成更大的批，iPhone 全套一共要跑 29 到 39 次、3100 到 4100 Mac 分钟，和现在 main 上差不多甚至更多；同时 PR 在队列里的等待 p50 从约 35 分钟变成 1.5 到 3 小时。还没算偶发红：候选一红就要拆批重测，无辜的 PR 被踢出队列，又多占 Mac。它唯一的好处是 main 上永远不会有 iPhone 红，但见前提 5，12-01 以来 main 上的 iPhone 红一次都不是合并造成的。
- **候选上只在“内容和 PR 测过的不一样”时跑。** 同一份模拟里只能省掉 57 次里的 3 次，和上一条几乎一样。
- **并进 TestFlight 每天那次，出包前跑 iPhone 全套。** 时间准（05:30 JST），但 TestFlight 只在当天改了 App 时才跑，只改服务器、端到端碰得到的那些天就没人在 main 上测；出包前多跑约 47 分钟界面测试，加上前提 8 那样的等 Mac，早上 08:30 前装得上的要求更难保证；界面测试偶发红还会让当天不出包。
- **生产机定时器准点触发这项检查。** 能做到准点，但它只用来发现问题，不卡任何事，准点换不来什么，还要多给生产机上的令牌一个工作流的触发权限，不值得。
- **保持现状。** 每天约 1000 Mac 分钟花在没抓到过问题的重复检查上，PR 等 Mac 的 p90 45 分钟有一部分就是它挤出来的。

<a id="consequences"></a>

## 后果

- Mac 时间：main 上从约 35 次/76 小时变成每天最多一次，约省 3000 Mac 分钟/76 小时（总量的约 15%）。TestFlight 出包那次会和它各跑一遍端到端，两天都改了 App 时每天多约 25 分钟，比现在少得多。
- 合并速度不变，队列仍按 Linux CI 的 30 分钟左右一批。
- 两个 PR 合在一起才坏的情况，最晚一天内由定时那次抓到；在那之前，之后的 PR 运行测的就是“新 PR + 坏了的 main”，会先红，TestFlight 出包前的端到端也会拦下坏的包。那时的 PR 线程要先看同一条用例在 main 上近期别的 PR 运行里是不是也红，再决定修自己的还是认领 main。
- TestFlight 每天出包不依赖 main 上的 iPhone 结果，这次不变；少了 main 推送占的 Mac，05:30 JST 那次等机器会短一些（前提 8 那次等了 4.6 小时）。
- 实现时 ADR 0292 里“推送到 `main` 时只跑 `apple/iphone`”和 `main` 上苹果检查只给最新提交跑全套那两段，改成指向本文的一句话。
