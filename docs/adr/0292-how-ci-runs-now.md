---
status: active
document_type: adr
decision_status: accepted
supersedes: "https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0157-gitleaks-allowlist-for-evidence-digests.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0177-gitleaks-exact-value-allowlist.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0189-drop-node-floor-and-fold-test-into-coverage.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0241-draft-prs-skip-ci-and-merge-waits-for-green.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0243-ci-uses-no-github-artifacts.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0267-ci-tests-without-coverage-on-prs.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0268-merge-queue-and-related-tests-on-prs.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0275-tests-job-runs-on-three-runners.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0287-ci-runs-on-github-hosted-runners.md"
superseded_by: ""
date: "2026-11-26"
covers: ".github/workflows/ci.yml, .github/workflows/main-iphone.yml, .github/workflows/ci-targets.yml, scripts/ci/ci-targets.mjs, scripts/ci/job-budgets.mjs, ci/speed-budgets.json, .github/workflows/ci-cache.yml, scripts/memory-retrieval-eval/ensure-model.sh, .github/workflows/mac-release.yml, .github/workflows/merge-queue.yml, .github/workflows/apple.yml, ci/policy.json, scripts/ci/check-policy.mjs, scripts/ci/run.mjs, scripts/run-all-checks.mjs, scripts/ci/test-shards.mjs, scripts/ci/aggregate.mjs, scripts/ci/install-gate-dependencies.mjs, scripts/ci/required.mjs, scripts/ci/member-report.mjs, scripts/ci/draft-rounds.mjs, scripts/ci/ci-summary.mjs, .github/workflows/deploy-production.yml, scripts/delivery-mode/tested-commit.mjs, scripts/ci/merge-queue.mjs, scripts/ci/prepare-hosted.sh, scripts/ci/apple-scope.mjs, .github/workflows/real-sites.yml, scripts/ci/main-claim.mjs, scripts/ci/main-green.mjs, scripts/ci/generated-files.mjs, ci/generated-files.json, scripts/ci/test-concurrency.mjs, scripts/ci/vitest-migration-budget.mjs, scripts/ci/vitest-sqlite-worker.mjs"
verified_at: "409377c44c6792ea22e4f23ac90e7f4b2ea914ec"
implementation: in_progress
---

# ADR 0292：CI 的现行做法

<a id="contents"></a>

## 阅读导航

- [背景](#context)
- [决定](#decision)
  - [跑在哪些机器上](#runners)
  - [有哪些作业](#jobs)
  - [草稿 PR 和触发](#drafts)
  - [PR 上跑哪些测试](#scope)
  - [作业之间传文件、结果放哪里](#results)
  - [合并，以及合进 main 后马上上线](#merging)
  - [合并队列](#merge-queue)
  - [密钥扫描的误报怎样放行](#gitleaks)
- [实现对照](#implementation-map)
- [还没做到的](#not-yet)
- [放弃的做法](#rejected)
- [后果](#consequences)

<a id="context"></a>

## 背景

CI（持续集成，每次推送和开 PR 时自动跑检查和测试的那套流程）的规矩原来分散在七份 ADR 里，后面的又一条条改前面的：ADR 0189 去掉最低版本 Node 的检查，ADR 0241 定草稿 PR 不跑 CI、合并等 CI 变绿，ADR 0243 定不用 GitHub 产物，ADR 0267 定 PR 上不统计覆盖率，ADR 0268 定 PR 上只跑相关测试和合并队列，ADR 0275 把测试拆到三台机器，ADR 0287 把 CI 从自托管机器搬到 GitHub 免费的托管机器。要知道现在怎么跑，得把七份叠在一起读。这份 ADR 把它们合成一份，只写现在为真的做法；七份旧文的全文在 `supersedes` 列的固定提交链接里。

<a id="decision"></a>

## 决定

九条决定的编号和要点如下，细节、起因和日期在下面对应的小节：

1. **只用 GitHub 免费的三种托管机器。** 不占付费机器和自建机器。
2. **苹果检查按改动决定占不占 Mac、跑哪些。** 每一步有自己的时限；容量不够被取消时自动重跑，Linux 检查红了就停掉同一提交的 Mac 运行。
3. **审计、滚动测速、Mac 安装包和 TestFlight 不在 PR 上跑，每天定时跑一次。**
4. **PR 上只跑改动牵动的测试，草稿 PR 不跑。** 集成测试只在合并队列的候选上跑（[ADR 0353](0353-integration-tests-run-in-queue-candidates-not-on-every-pull-request-push.md)）。
5. **不用 GitHub 产物。** 作业之间用本次运行的缓存传文件，结论和诊断写进日志。
6. **合并只看 `ci/required`、`apple/iphone` 和 `eval-integrity`，main 上再确认一次。** 失败要有人认领。
7. **一律走合并队列。** 以当前 main 为底合成候选，跑完整 CI 后逐个合并。
8. **密钥扫描的误报逐条放行，每块白名单都有测试。**
9. **每天夜里在 main 上统计一次覆盖率。**

<a id="runners"></a>

### 跑在哪些机器上

- 只用 GitHub 免费的三种托管机器：`ubuntu-24.04`（x64）、`ubuntu-24.04-arm`（ARM）、`macos-26`。`npm run check:ci-policy` 读 `.github/workflows/` 下全部工作流，`runs-on` 不是这三种之一（包括更大的付费机器、`self-hosted`、浮动标签和算出来的表达式）就以 `HOSTED_RUNNER_REQUIRED` 失败。仓库是公开的，这三种机器不花钱。
- 只有离不开 x64 的作业留在 x64：`static`、`build`、`tests`。`tooling`、`security`、汇总作业 `ci/required`、合并队列、“关闭 PR 时取消 CI”、上线（包在生产机上做，这个作业只用 git、ssh 和 node 发命令），以及只读几个文件、调一下 GitHub 接口的小作业都跑在 ARM（2026-12-22）。两种机器各排各的队，x64 忙时要多等很多：12-22 14:00～15:00 JST 开始排队的作业里，x64 中位等 8.9 分、九成在 27 分以内，ARM 中位 1.9 分、九成在 10 分以内；一个 PR 从准备合并到上线，光汇总和合并队列这几个几十秒的小作业就要排四五次队。`static` 必须在 x64：`npm run check` 里的 `check:delivery-dependencies` 会真的运行只认 linux-x64 的依赖收集脚本，在 ARM 上会失败。
- iPhone 和 Mac App 的检查在 `macos-26` 上分三处跑（2026-12-22，[ADR 0373](0373-the-full-iphone-suite-runs-after-merge-and-packages-no-longer-wait-for-it.md)）：合并前只跑又快又稳的，在 `Apple` 工作流（`.github/workflows/apple.yml`）的 `apple/iphone`；整套测试在合并后的 `main` 上循环跑，见下面 `main-iphone.yml` 那一条；无障碍审计和滚动测速的定时那次每晚跑。起因：之前三天半里 `apple/iphone` 在 PR 上绿 31 次、红 48 次，红的 48 次里 35 次和那个 PR 无关，要占 Mac 的 PR 从标成准备合并到合入中位要 831 分钟。
- 合并前的 `apple/iphone` 只开一台 Mac，时限 30 分钟，依次做：编译原生 Mac App，用同一次编译跑 `clients/apple/Package.swift` 里全部单元测试（`clients/apple/scripts/mac-app-and-unit-tests.sh`；每个测试目标都要列进 `HimawariMac` scheme，少一个就有测试失败；它用 `clients/apple/App/HimawariMac.xcworkspace` 编译，这个工作区把工程和 `Package.swift` 并排放在最上层，因为 Xcode 只编最上层那个包的测试，包只是工程引用的依赖时一条测试都不编，也不报错）；编译 iPhone App 和它的 UI 测试（`clients/apple/scripts/suite-build.sh`，和合并后用的是同一个脚本，只编这台机器的架构、用本机临时签名）；确认成品检查认得出虚拟通行密钥、崩溃符号表对得上；最后才让模拟器开机（和编译挤在一起，编 Mac App 会从 5 分钟拖到 12 分钟），只跑这个 PR 新增或改动的界面测试和端到端测试。哪些测试算改动由 `scripts/ci/apple-ui-tests.mjs` 从改动的行算到测试函数，改到测试共用的辅助代码时算到调用它的每条测试；按 `main` 上量到的每条用时（分支 `main-iphone-state`）装进 8 分钟，装不下的、轮到时作业已经没时间的，打印 `UI_TEST_LEFT_FOR_MAIN`、留给合并后的整套测试，不算红。前面有一步红了后面就不跑，修好推上去会从头再跑。`scripts/ci/check-policy.mjs` 的 `validateApplePullRequestPath` 拦下把整套界面测试、端到端、审计或测速放回合并前的改动，也拦下合并后没有工作流跑整套测试的改动，不会两头都没人测。
- 改到的页面在同一台 Mac 上顺手截图（2026-12-23，ADR 0373）：上面那些测试跑完以后，`apple/iphone` 用刚编好的 App 和已经开着的模拟器给这个 PR 改到的页面截浅色、深色各一张，存成产物 `apple-screens`（保留 7 天）。起因：另开一次 `Apple screens` 要 17 到 22 分钟，其中编译 8 到 9 分钟、开机和等安静 6 到 9 分钟，真正截图只有约 3 分钟，12-23 那天单独截图占了 Mac 时间的 12%。截哪几页由 `apple/changes` 里的 `scripts/ci/apple-screens.mjs` 按改到的界面文件算：新加的示例场景排最前，再从每个改到的文件找离它最近的场景（打开的就是那一页最近，其次是场景直接用到的，再往外一层层数），很多页共用的零件只加一张，最多 8 个；没截的场景名写在作业提示里。截图只是给人看的证据：最多花 6 分钟，到作业收尾时间就停，剩下不到 2 分钟就不截，挑不出来、截不出来、传不上去都不让检查变红；前面测试红了就不截。模拟器是跑测试的那一台，宽度不是 390 点，所以只看样子，不拿去更新快照。
- 占不占 Mac 先由 `apple/changes`（`ubuntu-24.04-arm`，几秒钟）判断：`scripts/ci/apple-scope.mjs` 看这个 PR 有没有改 App 的编译输入（Xcode 工程目录、`Package.swift`、`Package.resolved`、`Sources/`、`Tests/`、工程里自定义的 `path:`，或者被 `apple.yml`、这些输入文件按路径引用到的文件），没改就跳过 Mac 作业，说不清改了什么时照跑；这个作业自己失败时 `apple/iphone` 也照跑，不会因为被跳过而算通过。“这个 PR 改了什么”取自 GitHub 的 PR 文件接口，不拿 `pull_request.base.sha` 和测试合并提交直接 diff：PR 开着期间 main 往前走，会把 main 的新改动算成 PR 的（2026-12-07 PR 1087）。`apple/changes` 用注解记下这次实际测过的合并提交（`APPLE_TESTED <提交>`），同一个 PR 上一次通过之后没再碰这些文件就不重跑。只重跑失败的作业时，GitHub 复制出来的那份 `apple/changes` 不带注解，所以从这个运行的所有尝试里找（事故 [I-261224-shy8](../incidents/I-261224-shy8.md)）。只改服务器的 PR 不占 Mac，它对 App 的影响由合并后的整套测试看。`test/tooling/apple-mac-routing.test.mjs` 照 `apple.yml` 里真正的启动条件，用真实 PR 的改动固定“占不占 Mac”的期望。
- 端到端测试用 `clients/apple/scripts/e2e.sh` 在同一台机器上起只供测试的后端（真的设备接口和 Pi 运行，模型换成 Pi 官方的 faux 替身；它写回答时每秒约 14 个字，好让手机上看得到边收边显示，调用工具时整个一次给出：12-24 前工具参数也按这个速度写，填一张订位表要白等 18 秒，`test/integration/ios-e2e-backend.test.ts` 因此跑到 499 秒，改后本机 496 秒降到 123 秒），在模拟器上用编好的 App 跑 `clients/apple/App/UITests/EndToEndTests.swift`，真的登录、发消息。登录走设置码加 Debug 版才编进去的虚拟通行密钥验证器（`clients/apple/Sources/HimawariCore/VirtualPasskeys.swift`，只有启动环境变量 `HIMAWARI_VIRTUAL_PASSKEY_ORIGIN` 设了才用，模拟器上没法点系统的通行密钥弹窗），服务器端照常验签；这是 WebAuthn 测试常用的做法（[W3C WebAuthn 的虚拟验证器接口](https://www.w3.org/TR/webauthn-3/#sctn-automation)）。`npm run check:virtual-passkeys` 拦下 `#if DEBUG` 以外对它的引用，`TestFlight` 和 Mac 安装包出包时 `clients/apple/scripts/check-no-virtual-passkeys.sh` 再查一遍成品里有没有它，`apple/iphone` 用调试版证明这道成品检查认得出它。合并后改动碰不碰得到端到端由程序算，不列目录（[I-261203-k8v7](../incidents-and-gates.md#incidents)）：只改文档（`docs/`、`.md`、`.agents/evidence/`）不跑；根目录的文件（依赖和编译配置）、`test/ios-e2e/` 下的文件、工作区（根 `package.json` 的 `workspaces`）里的非代码文件一律跑；其余的代码文件交给 Vitest 的引用分析（`vitest/node` 的 `getRelevantTestSpecifications`，配上 `related`），看 `test/ios-e2e/serve.e2e.ts` 一路引用到的文件里有没有它们；引用链里没有时，再用同一个脚本的 `findPathReaders`（`git grep` 找按路径写着它的代码文件）看有没有在引用链上的代码按路径用到它，有就照跑（2026-12-19，端到端后台按路径起浏览器程序 `himawari-browser.mjs`、不 import 它，PR 1464 改它却没跑端到端，[I-261219-2bn6](../incidents/I-261219-2bn6.md)）；算不出就照跑。
- 合并要求 PR 最新提交上的 `ci/required` 和 `apple/iphone` 都通过（2026-11-30，Andy 同意；2026-12-03 Andy 选“GitHub 直接卡两项”）：两种交付模式的规则集（`scripts/delivery-mode/github-ruleset.sh`）都把这两个检查设为必需，`apple/changes` 判定不用跑而跳过的 `apple/iphone`，GitHub 按通过算（[GitHub 文档](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/collaborating-on-repositories-with-code-quality-features/troubleshooting-required-status-checks)）。两项各自出结果，`ci/required` 不等 Mac；`apple/iphone` 重跑变绿后不用再重跑 `ci/required`。`test/tooling/apple-mac-routing.test.mjs` 核对规则集里的检查名和两个作业名一致。
- Mac 作业没分到机器被取消时自动重跑（2026-12-07）。起因：12-07 约 7 小时里 `apple/iphone` 取消了 23 次，其中 11 次是日志里写 `The job was not acquired by Runner of type hosted even after multiple attempts` 的容量取消（排 15 到 84 分钟后被取消），约 10 次是被同一个 PR 的新推送顶掉，只有 2 次跑成功；容量取消以前要人去 Actions 页面手动重跑，main 上的 `Apple` 和 `TestFlight` 被取消更没人重跑（TestFlight 460 就是这样）。`.github/workflows/capacity-retry.yml` 在每个要用 Mac 的工作流跑完时和每 20 分钟定时各看一遍（12-23 起名单加上 `Main iPhone suite` 要和工作流文件里用 Mac 的那些完全一致，有测试核对；`Main iPhone suite` 不用重跑，它把没分到机器的那份放回去再领；之前只登记了 `Apple`、`Main iPhone suite`、`TestFlight` 三个，漏了每晚出的 Mac 安装包和按需截图，I-261209-l9v2 第 4 次）（`scripts/ci/capacity-retry.mjs`）：最近 24 小时里被取消、并且所有没成功的作业都是容量取消（判定复用 `scripts/check-incident-runs.mjs` 的 `isCapacityCancel`，和事故认领口径一致）的运行，只要它还是最新的一轮（PR 上提交没变、没关、不是草稿；main 上没有更新的一轮，`Mac release` 里只查公证的那些不算）就重跑失败的作业，手动触发的也一样，但分支已经有了新提交或已经删掉的不重跑（2026-12-23：两次截图放回来拍的都是旧提交，和 PR 检查抢 Mac）；每个运行最多跑到第 13 次（`MAX_ATTEMPTS`）。被新推送顶掉、被人取消、被 Linux 红了取消的不重跑。扫一遍先用两份列表（每个工作流最近 100 次运行、所有打开的 PR）筛掉已经被顶掉、PR 关了、是草稿、提交变了的运行，剩下的才逐个问 GitHub，日志最后一行写这一遍问了几次、这一小时已用多少、什么时候恢复（2026-12-23：以前对每个被取消的运行都逐个问，一遍 129 次，改后 26 次；仓库里的工作流用 `GITHUB_TOKEN` 问 GitHub，每小时有次数上限，用完时自动上线、评测保护都会失败，I-261223-tg08）。这只省掉人工重跑，不增加机器：免费账号同时只有 5 台 Mac，需求超过供给的根本办法仍是少占 Mac（按改动范围跑、PR 上已通过就不重跑）。
- 整套测试里每台机器的时限按实测定（2026-12-15 起）：实测记在 `test/tooling/fixtures/apple-e2e-step-minutes.json`，`check-policy` 的 `validateAppleE2eBudget` 用“一份的用时（`scripts/ci/iphone-suite.mjs` 的 `PIECE_MINUTES`）× 实测里最慢那台机器比平常慢的倍数 + 固定 2 分钟”算一份最坏用时，必须不超过 `main-iphone.yml` 里 `iphone-suite.mjs --minutes` 的 85%；把一份切大或把时限改小到放不下最慢那台，PR 上就被拦。用例多了只会多切几份，不会把哪一份撑大（2026-12-23 起；之前端到端是一整份，按当前用例数算）。起因：2026-12-14 当天 31 次尝试里 3 次被 35 分钟时限截断（运行 49235042153、49309108914、49399527189），机器快慢（每个用例 55 到 100 秒）比用例数影响大。收日志时 `log show` 只取卡顿自检要的几行，三份日志并行，宽的错误日志只在测试失败时才收（事故 [I-261215-lg8l](../incidents/I-261215-lg8l.md)）。
- 2026-12-16 补充：模拟器开机完成后、在模拟器上开测（UI 测试、滚动测速、端到端）之前多一步“等机器安静”（`clients/apple/scripts/wait-host-settled.sh`，在跑进程不超过 8 个且 CPU 空闲不低于 40% 连续 5 次才放行，最多 900 秒，到点不拦）。真实 Mac 探针（运行 49661172291）显示模拟器开机后机器要先忙 13 到 21 分钟，跳过 UI 测试的运行里端到端正好撞上；PR 1322 自己的运行 49690153716 跳过 UI 测试、编完就跑滚动测速，空闲时主线程 CPU 量出 34.6 毫秒/秒（上限 30，同代码在安静机器上 9.7 和 14.3），所以挪到所有模拟器测试之前。主线程卡顿检查（`clients/apple/scripts/main-thread-stalls.mjs`）扣掉同一时段机器心跳和金丝雀（`clients/apple/scripts/host-canary.py`，端到端期间每 2 秒量一次 CPU、内存读取、写盘的小程序）都停住的秒数，剩下仍不少于 20 秒才判红（Andy 2026-12-16 定）。
- 2026-12-16 再补充：每台要开模拟器的机器在开机之前（`clients/apple/scripts/ready-simulator.sh`）先用 `clients/apple/scripts/spotlight-off.sh` 关掉 Spotlight（苹果的文件搜索索引，后台进程叫 mds、mds_stores）对所有卷的索引，打印关之前和之后的状态（`IOS_SPOTLIGHT_OFF`）；PR 1322 的几次运行里“等机器安静”每次要等 605 到 721 秒，旧代码验证运行 49677836184 等满 900 秒时最占 CPU 的进程里有 mds（17%）。等安静期间每约一分钟打印一次最占 CPU 的 5 个进程（`IOS_E2E_HOST_WAITING`），用每次运行的 `waited_seconds` 对比关掉前后的效果。
- 2026-12-16 第三次补充：PR 1323 的运行 49762720126 在等安静 842 秒之后的端到端中途，整台 Mac 又停了 50 秒（心跳和金丝雀一起停，金丝雀平时 0.15 秒的计算用了 14 秒），当时压缩内存约 3 GB、空闲内存只有 82 到 150 MB、内核态 CPU 占 41% 到 53%；每次卡顿现场里都有 xcodebuild（约 700 MB）、端到端后端 node（约 440 MB）、模拟器里的系统 App，以及卡顿诊断自己起的 `sample`（每个约 360 MB，31 次里 29 次没取到线程）。所以模拟器开测前和端到端开测前都先用 `clients/apple/scripts/stop-idle-build-services.sh` 停掉编译完闲着的 Xcode 编译服务（SWBBuildService、XCBBuildService、ibtoold、SourceKitService），打印停掉了多少内存（`IOS_IDLE_BUILD_SERVICES_STOPPED`）；现场记录和每 30 秒的时间线改用 `clients/apple/scripts/memory-by-process.sh` 按实际占用（含被压缩的部分）列进程，原来按常驻内存（RSS）排看不到被压缩的内存。
- 补充（2026-12-08）：GitHub 同一种容量取消，整轮结论有时记成 `cancelled`、有时记成 `failure`（运行 48092072748），自动重跑改成两种结论都按作业判断：没成功的作业全是容量取消才重跑，有真失败的不动，重跑上限 12 次。合并队列在等的必需检查是失败时，会在 PR 上按提交说一次该怎么办（`scripts/ci/merge-queue.mjs`），不再只写日志。
- 改上线流程的 PR 合并前要过“旧版本→新版本”上线演练（2026-12-13，Andy 12-12 在卡上同意[演练门槛方案 v1](https://claude.ai/artifact/P8FGP1rHYhzseKCWfdfiXv)）。路径表是 `ci/deploy-rehearsal-paths.json`。合并队列开候选时，候选的改动命中 `rehearse`（上线包、装机和运维脚本、服务启动、命令行、电脑服务、迁移引擎、构建脚本）就同时触发 `.github/workflows/deploy-rehearsal.yml`，在 `ubuntu-24.04-arm` 上跑 `deploy-rehearsal/old-to-new`：装 main、用候选的上线包经 `ci-deploy.sh` 切过去、再退回；候选的 CI 和演练都过才合并，任何一边没过就停掉另一边、按候选没过处理（`scripts/ci/merge-queue.mjs` 的 `candidateRounds`）。PR 自己不跑演练（2026-12-23 改）：原来每个 PR 每推一次就跑一场 15～20 分钟的演练，12-21 晚起的一天半里跑了 163 场、48 个机器小时，只红过 1 次，把 GitHub 给的几台 arm 机器大半占住，上线、必需检查都排在后面。例外是改了演练本身（`replay`）的 PR：先重放 `replay.json` 里的真实失败、再演练，这两样在 PR 上跑。想在排队前先看一眼，就在分支上手动触发 `Deploy rehearsal`。main 上每天 04:40 JST 再跑一次。演练机装旧版本时，同时在旁边造电脑镜像，并备好上一次上线留下的依赖（生产机每次上线后也是这样），不再从零装第二遍（2026-12-24）。上线打包（`scripts/delivery-mode/hermes/build-candidate.sh`）一边编译一边收依赖，压缩用最快的一档：量到同一份安装包 22 秒对 6 秒，大两成；每段用时写成 `PACKET_BUILD_STEP` 一行。每个 PR 仍有几秒钟的 `deploy-rehearsal/scope`，合并队列把 `deploy-rehearsal/old-to-new` 列为必需检查（`requiredContexts`），跳过算通过；一个提交上连 `deploy-rehearsal/scope` 都没跑过（门槛上线前推的提交）不卡，scope 跑过而演练还没出结果算等待。没并进 `ci/required`，因为 `ci/required` 只汇总 `ci/policy.json` 定义的作业。`test/tooling/deploy-rehearsal-scope.test.mjs` 扫上线包和装机脚本里写到的仓库文件，没进路径表就失败。
- 审计、测速和 Release 归档移出 PR（2026-11-27，Andy 在“缩短 CI 合并门槛和排队”任务说明里的原话：“苹果客户端的无障碍审计移出 PR，只在 main 上跑”“这两项不需要再找 Andy 确认，按决定执行”）。起因：2026-11-24 10:30 到 11-27 10:30（UTC）PR 上的 Mac 机器时间共 138.8 小时，其中审计 70.2、`TestFlight` 工作流的 Release 归档 17.4、测速 11.6，`apple/iphone` 只占 39.4；审计在 PR 上 412 次被取消、92 次失败、87 次成功，大多没跑完就被下一次推送取消，却把 5 台 Mac 占满（数字来自 `node scripts/ci/actions-stats.mjs`）。2026-12-08 到 12-21 又在 PR 上审这个 PR 碰到的页面场景，2026-12-22 起撤掉（ADR 0373），多出来的问题由每晚那次自动指给改了那一页的 PR。`TestFlight` 工作流因此不再在 PR 上跑，只在 `main` 上跑 `testflight/upload`：有上传密钥时照旧归档、核对权限再上传；没有密钥时也打 Release 归档并核对权限（`clients/apple/scripts/testflight.sh archive`），只是不上传。
- 合并后的 `main` 跑整套 iPhone 测试，用 PR 和出包没在用的 Mac（2026-12-22 起；2026-12-23 按 Andy 同意的 [ADR 0373](0373-the-full-iphone-suite-runs-after-merge-and-packages-no-longer-wait-for-it.md) 新版改成一小份一小份跑）：工作流 `Main iPhone suite`（`.github/workflows/main-iphone.yml`），程序在 `scripts/ci/main-iphone-turns.mjs`（谁来领、领不领）、`scripts/ci/main-iphone-round.mjs`（一轮里有哪些份、下一份是什么）和 `scripts/ci/mac-queue.mjs`（谁在等 Mac）。
  - 一轮测一个提交，拆成几份：编译一次（`clients/apple/scripts/suite-build.sh`）；测试按上几轮记下的每条用时切，每份约 17 分钟，连上开机准备约 25 分钟，要后端的端到端单独切（`scripts/ci/iphone-suite.mjs` 的 `splitUnits`）；红的重跑；找是哪次合并弄坏的；最后收尾。哪份跑过、结果是什么，记在分支 `main-iphone-state` 的 `state.json`（`current`），所以停在哪都能接着跑，不从头来。
  - 一次工作流运行只领一份、最多占一台 Mac，同时最多两台。`main-iphone/pick`（普通机器，几十秒）领之前先看所有还没跑完的运行：有 PR 检查、截图或出包在等 Mac（刚开始、还没判断完要不要 Mac 的也算），就不领，这次运行就此结束，不占着机器等。跑完由 `main-iphone/record` 记下结果，再触发下一份；让掉的那几份，由别的 Mac 工作跑完时的 `capacity-retry.yml` 和每次合并来接着领。几次运行同时领时，谁先把进度推上分支谁领到，另一个重新读一遍再领，不会领重。
  - 每晚 00:30（东京时间）生产机带 `nightly` 触发一次：从头测一整轮最新的 `main`，开始后 5 小时内只让出包、不让 PR 检查。白天每次合并触发一次：正在测的那轮没完就接着测它，完了再测最新的；上次有结论以来只改了文档、上次全绿以来没碰 App 和端到端会用的代码、或者上一轮红的都已经知道是谁弄坏的而之后又没有相关改动，就不跑。改了这套测试自己的程序，正在测的那轮作废重来。
  - GitHub 没分到 Mac 就取消的那份放回去，等下一次再领，多少次都行；机器自己坏了的，同一份两次后不再试，这一轮记成“没有结论”。时间用完没跑到的测试不算红，下一台接着跑。
  - 每份跑完再等 1 分钟，看系统有没有写下 App 的崩溃报告（`clients/apple/scripts/app-crashes.mjs`）：有就按崩溃的时刻找到当时在跑的那条，记成红，哪怕它自己报通过（I-261222-m73d）。绿了也把用例拍的截图存 7 天，产物名 `screenshots-<份名>`，给界面验收当证据。
  - 红的在新机器上最多重跑两次：过了记为时好时坏，同一条 7 天内第二次就自动开事故；三次都红才从上次全绿的提交起对半重编重跑，找出弄坏它的合并，并回头确认它的前一个提交是好的（`scripts/ci/main-iphone-locate.mjs`）。找的时候每测完一个提交也看一眼有没有人在等 Mac，有就停下，下一台接着找，测过的提交不重测。同一台机器上换一个提交再测之前先把模拟器抹掉重开（`clients/apple/scripts/empty-simulator.sh`）：测试服务器每次都是新开的，不抹掉的话 App 还登录着上一个，要等回答的测试全红。上次全绿的提交现在也红，说明不是哪次合并弄坏的，开事故。一轮里要开事故的不管几条，合成一条事故、一个 PR（2026-12-23 起；那天一轮开了 24 个 PR，占满全部机器）。
  - 红的原因已经有人查清时，不再花 Mac 重跑和定位（2026-12-23）：要重跑或定位之前，`scripts/ci/main-iphone-claim.mjs` 先看开着的 PR 和合进 `main` 的提交里有没有 `Incident-run: <这一轮里任何一次运行> <事故编号>`；有就直接收尾，小结写明是谁认领的。GitHub 读不到时当作没人认领。所以只在确实查出原因时才认领这个工作流的运行。
  - 收尾（`scripts/ci/main-iphone-settle.mjs`）：只改了 `clients/apple/`、`test/ios-e2e/`、`test/tooling/` 和文档的合并自动开撤回 PR（代码和说明它的文档一起退回合并前，只有事故记录留着：文档写着新代码、代码却是旧的，撤回 PR 自己会过不了检查）、加 `merge-queue` 标签并在原 PR 留言；连着服务器或产品愿景改的、后来又被改过同样文件的不撤，只留言。这次运行的红绿就是这一轮的结论，前面各份的红不算没人认领的失败（`scripts/check-incident-runs.mjs` 读同一份记录），也不挡任何 PR；程序自己没跑完的那次仍要认领。
  - 在别的分支上演练：手动触发时 `only` 填测试名里的一个词，只跑带这个词的；进度记在 `main-iphone-rehearsal` 分支，只占一台 Mac，撤回和留言只打印不真做。
  - 放弃的做法：一轮占住两台 Mac 从头跑到尾（2026-12-22 上线，一天半里占了全部 Mac 时间的 32%，PR 等 Mac 中位 37 分钟，中途没分到机器整轮等着）；用普通机器守着等 Mac 空出来（占着的普通作业会让 GitHub 少给 Mac）；GitHub 自带的“排队只留最新”（没分到 Mac 的一轮会被后来的合并顶掉，一直没有结论，I-261209-l9v2 第 3 次）。
- 合并前每个作业有时间上限（2026-12-22，[ADR 0373](0373-the-full-iphone-suite-runs-after-merge-and-packages-no-longer-wait-for-it.md) 决定 6）：Linux 12 分钟、Mac 30 分钟，写在 `ci/speed-budgets.json` 的 `preMergeMinutes`。上限就是作业自己的 `timeout-minutes`，跑超了 GitHub 直接取消，这个 PR 就红。`npm run check:ci-policy`（`scripts/ci/job-budgets.mjs`）看每个在 PR 上触发的工作流，作业没写 `timeout-minutes` 或写得比上限大，就以 `PRE_MERGE_JOB_OVER_BUDGET` 失败；只在定时、手动或贴标签时跑的不管。作业里写了愿意等 GitHub 恢复读取次数的（`GITHUB_LIMIT_WAIT_MINUTES`），等的分钟数加在上限外面。上线演练的两个作业另外登记了更长的上限和实测依据，用不着了这项检查会要求删掉。
- 每周自动重算提速的验收数字（2026-12-22，ADR 0373 决定 6）：`.github/workflows/ci-targets.yml` 每天收一次数据（GitHub 上的运行只留几天，不收就没了），存在分支 `ci-targets-state`；每满 7 天用 `scripts/ci/ci-targets.mjs` 算一遍 `ci/speed-budgets.json` 的 `weekly`。数字的定义：准备合并从 PR 第一次标成准备合并算起，贴过 `hold` 标签（等 Andy 过目）的不算；上线是第一次真的上线且包含它的那次；出包从拿到 Mac 算到手机能装，失败的只记失败；iPhone 变红以后 PR 没再改过 App 代码就合进去了，算和 PR 无关。取最近 7 天的，不够 ADR 要求的个数就往前找最近的，最多 28 天，还不够就不下结论。超标就自动开一个 PR 登记事故，那个事故没关之前同一项不重复登记。
- 审计的几份不各自编译：`apple/iphone-accessibility-build` 编译一次（`suite-build.sh`），打包成本次运行的产物（保留 1 天，名字带编译作业自己的重跑轮次，只重跑审计时也找得到），每份审计下载后用 `test-without-building` 跑。这里用 GitHub 产物而不用运行内缓存，是因为编译结果有几百 MB，放进缓存会挤掉依赖缓存（缓存总共 10 GB）。`main-iphone.yml` 也是编译一次、每份下载后再跑，只是跨几次运行取同一份产物（保留 1 天，每晚那轮重新编译）。
- 苹果无障碍审计改成每天凌晨跑一次（2026-11-28，Andy 原话：“改吧，这个审计太耗时间了，改成每晚跑一次就行了。时间定在每天凌晨 3 点跑一次。如果 main 分支没有新的代码推送，就不用跑；有新代码才跑”）。`Apple` 工作流加了定时触发 `cron: "0 18 * * *"`，也就是每天 03:00 JST。2026-12-23 起改由生产机准点触发：GitHub 的定时每天晚 3 到 6 小时（12-21 06:21、12-22 09:18、12-23 07:53 才开始），审计加测速要连续占一台 Mac 约 5 小时，正好压在白天和 PR 抢机器（[I-261205-eiit](../incidents-and-gates.md#incidents) 第 3 次）。现在 `scripts/operations/testflight-daily/` 的 `nightly` 定时器每天 00:30 JST 带 `nightly` 触发 `main-iphone.yml`、带 `mode=nightly` 触发 `mac-release.yml`，`audit` 定时器每天 02:45 JST 带 `nightly` 触发 `apple.yml`，这几种运行的名字都叫“每晚准点触发”（`NIGHTLY_RUN_TITLE`，`scripts/ci/main-green.mjs`），脚本靠它和手动运行分开；两个时间错开，是为了 0 点半到 3 点的 Mac 先给整套 iPhone 测试和 Mac 安装包用，不和审计抢（2026-12-23）。审计夜里用两台 Mac，白天仍只用一台：2026-12-23 实测每份 31～38 分钟，6 份两台一起跑约两小时，加上编译，5 点前后跑完，赶在 05:30 出 TestFlight 包之前；万一只拿到一台 Mac、跑到了 7 点多，出包也只要等手头那一份跑完（最多 60 分钟），拿到 Mac 后约 17 分钟传完，苹果处理最长见过 33 分钟，仍在 08:30 之前。GitHub 的定时留着兜底：20 小时内准点触发过就直接跳过（`apple-scope.mjs`）。`test/tooling/testflight-daily.test.mjs` 要求每个用 `schedule` 又占 Mac 的工作流都在这张准点触发的名单里。定时运行跑编译、几份审计和滚动测速；份数由 `node scripts/ci/apple-audit-scenes.mjs --nightly-shards` 按场景数算（每个场景按 80 秒、每份不超过 45 分钟；2026-12-18 之前写死三份，每晚都有一两份跑满 60 分钟被取消，一条结果都没有）。`apple/changes` 用 `scripts/ci/apple-scope.mjs --since-audit`：从上一次真的跑过审计的定时运行的提交算起，这之后 `main` 没改苹果客户端就跳过，上次审计失败也一样，查不到上一次时照跑。手动触发可选 `only=audit`（加 `scenes` 只审指定场景）或 `only=scroll`。它只报告，不挡任何 PR：`apple/claim` 把每份审计列出的、超出登记表的场景合在一起，用页面引用关系找出上次通过以来改了那一页的 PR，在它们下面留言请认领；指不到具体 PR 时留给这期间改了苹果客户端的全部 PR。`main-claim.mjs` 和 `main-green.mjs` 按作业全名比对，矩阵作业名后面带的“ 0/3”这类后缀也认。
- 滚动测速挪到凌晨、Mac 安装包改成每天凌晨出一次（2026-11-28，Andy 原话：“上面要我定的两件事情，都按照你推荐的”，指的是这两项：滚动检查挪到凌晨和审计一起跑；Mac 安装包每天凌晨出一次，急用时手动出；`TestFlight` 照旧每次合并都出）。起因是 11-27 19:00 到 11-28 01:20（UTC）的实测：`main` 上每次推送，测速约 28 分钟，Mac 安装包约 22 分钟，分别占全部 Mac 时间的 9% 和 17%；`TestFlight` 只占 2%，所以不动。`Mac release` 工作流不再由推送触发，改成定时 `cron: "0 18 * * *"`（03:00 JST；2026-12-23 起由生产机 00:30 准点触发，这个定时只兜底）。`mac-release/changes`（`ubuntu-24.04`）用 `scripts/ci/apple-scope.mjs --since-release` 判断：从上一次凌晨成功出包的提交算起，改了苹果客户端才出包，上次出包失败的不算；查不到时照出。手动触发（`workflow_dispatch`，选 `build`）随时出包。每半小时一次查公证的定时运行照旧，用 `github.event.schedule` 区分两种定时。`validateMacReleaseNightly`（`scripts/ci/check-policy.mjs`）拒绝推送触发、去掉凌晨定时、客户端没改也出包、不按 `--since-release` 判断改动。代价是新版本第二天才自动推到 Mac 上。
- `TestFlight` 改成每天 07:00 JST 定时出一次（2026-12-10，Andy 原话：“那就第二种，除非我主动让你打破这个规则单独出”，第二种指“每天出一个内部包，再加上需要时手动出”）。起因：每次合并都出包时包号乱跳，每次出包又占 GitHub 的 Mac 一个多小时，和 PR 的 `apple/iphone` 抢机器。`TestFlight` 工作流不再由推送触发，改成每天一次加手动触发（2026-12-13 更正：不再用 GitHub 的 `schedule`，它在本仓库实测晚 13 小时以上，[I-261205-eiit](../incidents-and-gates.md#incidents)；改由生产机 systemd 定时器每天 05:30 JST 带 `daily` 触发 `workflow_dispatch`、07:50 JST 自查没触发、没跑完或失败就重新触发并留下告警，见 `scripts/operations/testflight-daily/`，Andy 要求每天 08:30 起床时 TestFlight 已有最新版）；`testflight/changes`（`ubuntu-24.04`）用 `scripts/ci/package-commit.mjs` 先选这次出哪个提交：带 `daily` 的取最近 24 小时内整套 iPhone 测试全绿、而且不比上一个包旧的那次；最近一轮红了而且每条都找到了是哪次合并弄坏的，就取最早那次合并之前的版本，它比上一个包旧时今天不出新包；说不清是谁弄坏的、24 小时内又没有全绿过，才取最新的 `main`；不带 `daily` 的（Andy 随时要的）总是取最新的 `main`。选定的提交记在这个作业的提示 `testflight-commit` 里，下次出包从那里读上一个包是哪个提交。从上一个包到选定的提交之间改了 App 的文件（`testflight-notes.mjs` 的 `appPaths`）才出包，找不到上一个包时照出；带 `daily` 的触发才按这个判断，不带的手动触发总是出包。上传成功后就在那台 Mac 上用 `clients/apple/scripts/asc-build-state.mjs` 等苹果处理完，读回这个 build 能不能装（处理完、没过期、出口合规齐），省掉再排一台机器；Mac 上最多等 8 分钟，没等到才由 `testflight/installable`（`ubuntu-24.04`）接着等，40 分钟内不能装就判失败；能装后把上一个包以来改了 App 的 PR 标题写进这个 build 的“测试内容”（起因：12-09 Andy 点更新 473 报装不上，又问 477 里“新特性一个也没有”，而出包流程从来不读回处理状态、不写测试内容）。2026-12-22 起出包不再先跑端到端：`testflight/upload` 只归档、上传，时限 30 分钟（Andy 同意 [ADR 0373](https://github.com/sixianli/himawari-agent/pull/1521)；那之前最近 5 次出包红了 3 次，全红在端到端这一步，没有一次证实是 App 的错）。整套 iPhone 测试在这个提交上过没过由 `scripts/ci/full-suite-status.mjs` 从合并后那一轮存下的结果读出来，写在测试内容第一行，读不到或没跑过就照实写；合并后那一轮每次有了结论，`main-iphone/notes` 用 `scripts/ci/refresh-package-notes.mjs` 把最近几个包的这一行改成现在的结果，写着“正在跑”的包不用人去改。
- `Apple` 工作流每次运行同时只占一台 Mac（2026-11-28）。免费账号同时最多给 5 台 Mac（[GitHub Actions 限制](https://docs.github.com/en/actions/reference/limits)），GitHub 又不能给作业排优先级，所以只能限制 `main` 一次拿几台：11-28 之前 `main` 推送一次会同时占 4 台，PR 的 `apple/iphone` 就分不到机器。每晚那次的 Mac 作业排成一条队：审计编译、几份审计逐个跑（`max-parallel: 1`）、测速。前一个失败时后面的照跑（`!cancelled()`），只有审计在编译失败时跳过，因为没有可用的 App。`scripts/ci/check-policy.mjs` 里有两道检查：`validateAppleMacSlots` 拒绝 PR 上开第二台 Mac、一次运行里同时开两个以上 Mac 作业、矩阵并行、前一个失败就跳过后面的；`validateAppleAuditSchedule` 拒绝去掉凌晨定时、在推送或 PR 上跑审计、不按 `--since-audit` 跳过、凌晨审计失败没人认领。
- 手动触发的 Mac 运行，同一分支新的一次取消旧的（2026-11-28）。11-27 19:00 到 11-28 01:20（UTC），线程在自己的分支上手动触发的 `Apple` 全套和 `Apple screens` 截图占了全部 Mac 时间的 27%，比 `main` 上的审计还多，而且同一分支连着触发时旧的那次照样跑完。GitHub 的做法是用并发组取消被取代的运行（[Control the concurrency of workflows and jobs](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency)）。现在 `Apple` 在分支上手动触发时，取消同一分支还在跑的上一次，`main` 上的不取消。`Apple screens` 和 `Send bench` 在自己的分支上只留最新一次；`main` 是各个线程共用的，2026-12-24 起在 `main` 上每次运行各跑各的，不互相取消（[I-261224-u4be](../incidents/I-261224-u4be.md)），所以要截几个场景就一次写进 `scenes`，用逗号隔开；2026-12-23 起 PR 改到的页面在 `apple/iphone` 里顺手截了，只有要最大字号、390 点宽、或者还没有 PR 时才手动开它。`validateManualMacRunsSupersede`（`scripts/ci/check-policy.mjs`）检查每个能手动触发、又会在分支上占 Mac 的工作流，并发组必须按 `github.ref` 分，在分支上要取消旧运行，在 `main` 上不许取消别人的。只在 `main` 上出包的 `Mac release` 不受这条限制。
- `main` 上苹果检查失败要有人认领：`Apple` 工作流的审计编译、审计或测速失败，或 `TestFlight` 工作流的 `testflight/upload` 失败时，同一次运行里的 `apple/claim`、`testflight/claim`（`ubuntu-24.04`，只有这一步能在 PR 上写留言）运行 `scripts/ci/main-claim.mjs`：往回找这些作业上一次在 `main` 上全部通过的提交，列出从那以后合进 `main`、改了苹果客户端的 PR，在每个 PR 上留言（带失败的作业名、运行链接和上次通过的提交），请做这个 PR 的线程认领并修；找不到上一次通过时，只留在这次提交所属的 PR 上。同一次运行不在同一个 PR 上留两次言。审计因页面改动多出问题时修页面，不调高登记表的数（[I-121](../incidents-and-gates.md#incidents)）。
- 沙箱测试要的 bubblewrap、socat、ripgrep 和 Ubuntu 24.04 的 AppArmor 放宽，由 `scripts/ci/prepare-hosted.sh` 在每个作业开头装好；它也装 restic，供集成测试跑真实的机外备份和恢复演练。系统包的 `apt-get update` 和 `apt-get install` 各自限时 5 分钟、失败后隔一会儿重试（update 最多 4 次，install 最多 3 次），Ubuntu 镜像慢一次不会让整个作业失败。这些包每周由 `ci-cache.yml` 在 `main` 上存一份（约 30 MB 的包和软件源索引），作业先用存好的那份断网安装（`scripts/ci/saved-packages.sh`），没有、不全或者新的 Playwright 多要一个库时才走网络（2026-12-23）。起因：12-22 晚上镜像掉到每秒 65～160 KB，4 个作业光装这些包就花了 5 到 15 分钟，平时约 25 秒。

<a id="jobs"></a>

### 有哪些作业

- `ci.yml` 有 `static`、`build`、`tests`、`tooling`、`security` 五个检查作业，加汇总作业 `ci/required`。合并只看 `ci/required`。
- 每套服务器测试只跑一次，分在两个地方（2026-12-22，[ADR 0373](https://github.com/sixianli/himawari-agent/pull/1521)）：

  | 作业 | PR 推送 | 合并队列候选 |
  | --- | --- | --- |
  | `static`（`npm run check`，含类型检查和 CI 规则检查） | 跑 | 再跑一次 |
  | `tests / others`（单元、契约、Pi 兼容） | 跑 | 再跑一次 |
  | `build`、`tooling`、`security` | 跑 | 不跑 |
  | `tests / integration-1` 到 `-6` | 不跑 | 跑 |

  `static` 和 `others` 在候选上再跑一次，是为了拦“两个 PR 各自没错、合在一起坏”：撞号的 ADR 和迁移、同一张清单两边各改一行、一边改了接口另一边还在用旧的，都只有合在一起才看得出来（真实例子是事故 I-261203-n0ad）。ADR 0373 原文只写了“类型检查”，实现时换成包含它的整个 `static`，因为撞号这类检查不在类型检查里，而它和集成测试同时跑，不让候选变慢。哪个作业在哪种事件上跑写在 `ci/policy.json` 成员的 `events` 里（不写就是两种都跑），`ci.yml` 里每个作业的 `if` 由它算出来（`check-policy.mjs` 的 `jobCondition`），对不上就失败；`validateProjectRuns` 核对每个测试项目在 PR 和候选上合起来恰好按上表跑，漏跑和多跑都失败。
- 网页专用的浏览器检查已去掉。Andy 2026-11-27 定，出处是他给 CI 提速线程的任务说明，原话：“网页端已决定全部删除，CI 不再需要跑网页相关的浏览器检查。”原来的 `browser` 作业在 Chromium、Firefox、WebKit 三个浏览器里各打开一遍网页，现在没有了，`ci/required` 也不再等它；`npm run check` 去掉了只查网页的三步：`check:layout`（用真浏览器检查网页排版）、`check:phone-layout`（手机网页的输入框字号和弹窗安全区）、`check:locale`（网页里日期和数字的格式化带不带界面语言）。这三个脚本和 `package.json` 里的命令名暂时留着，等[ADR 0309](0309-apps-sign-in-with-passkeys-and-the-web-is-removed.md#order)最后一步删网页代码时一起删，需要时仍可手动跑。
- 仍要装浏览器的地方：`build` 装 Chromium（`check:core-change-tests` 会挑到浏览器测试来跑），`tests` 装 Chromium，integration 里 Himawari 自己的浏览器工具（`test/integration/browser-tool.test.ts`）要用它，另有一批打开网页的浏览器测试随网页代码一起删；`tooling` 装 Chromium，`test/tooling/safari-panel.test.ts` 要用它打开 Safari 扩展的面板页，这和网页无关；`prepare-hosted.sh` 只装 Chromium 需要的系统库；手动触发的 `quality.yml` 的 `brands` 检查用 Chrome 和 Edge 打开网页，也随网页代码一起删。
- `tests` 跑 unit、contracts、integration、pi-compat 四个测试项目，拆成七个成员：`integration-1` 到 `integration-6` 各跑 integration 的六分之一，`others` 跑其余三个。分份办法（`scripts/ci/test-shards.mjs`）：每片集成测试跑完，把 vitest JUnit 报告里每个测试文件的用时打成一行 `CI_TEST_DURATIONS_JSON` 日志；下一次运行的每一片读“本次运行开始前已经成功跑完的最新 `mq/` 候选”的分片日志，把该跑的文件按“用时最长的先放、放进当前最轻的那片”分，没有记录的新文件按中位数算。各片取的是同一个候选，所以分法一致；取不到任何用时时各片都退回“按路径排序、第 i 个归第 `i % 6 + 1` 份”，日志打 `CI_TEST_SHARD_FALLBACK`；GitHub 接口重试 3 次仍失败就让这一步失败，不让一片单独退回而漏跑文件。CI 不用 Actions 产物，所以用时走作业日志，读日志要工作流的 `actions: read`。每份把文件名明确交给 vitest；多跑或少跑一个文件都以 `CI_TEST_FILE_SET_MISMATCH` 失败。每片集成测试在自己的机器上编译一份构建包来测（约 1 分钟），不等 `build` 作业。`validatePolicy` 要求分片成员只跑一个项目、各片合起来恰好是整套。改三片的起因：2026-12-17 合并队列一轮 27~42 分钟，最长的总是按文件名轮流分的两片里慢的那片（22~34 分钟，另一片常早 6~16 分钟跑完）；改六片的起因：12-19 到 12-22 的 55 个候选里，三片每片中位 17 分钟，是整轮里最长的一段。
- 每台机器的 4 个核都用上（2026-12-22，[ADR 0373](https://github.com/sixianli/himawari-agent/pull/1521) 的提速）。以前单元测试、契约测试和端到端测试一次只跑一个文件，`tooling` 写死两个，`static` 里 `npm run check` 的 79 步一步接一步，4 个核大半闲着（运行 50908442363：`static` 634 秒、`tooling` 492 秒、`tests` 的 others 1007 秒）。现在 `scripts/run-all-checks.mjs` 同时跑几步、`scripts/ci/test-concurrency.mjs` 同时跑几个测试文件，都按机器的核数和内存现算（每步留 3 GB、每个测试文件留 2 GB），不写死；`static` 每步里的测试进程数也按这一步分到的核和内存算（`VITEST_MAX_WORKERS`），几步加起来不超过机器的核数，不然每条测试都慢几倍、碰到 5 秒的时限就误红（I-261223-t3ba）；几步一起跑时，日志每行前面带步骤名，失败仍按清单顺序在末尾汇总，最后一行 `CHECK_SLOWEST` 写最慢的 10 步各用多久，作业绿了也打印，快到时限时知道该动哪一步。
- `check:core-change-tests`（逐个撤回改到的核心文件，看这个 PR 的测试会不会红）在 CI 里由 `ci.yml` 的 `build` 作业打完安装包后跑，`static` 用 `npm run check -- --except check:core-change-tests` 略过它（2026-12-24，ADR 0373 决定 6 的“拆开或挪走”）。改 21 个核心文件的 PR 1470 光这一步就要 12 分 29 秒，超过每个作业 12 分钟的上限；`build` 只用 2.5 分钟、同样只在 PR 上跑，挪过去不多占一个作业名额。它要靠 `ci.yml` 明写的 `--core-change-tests run` 才跑：生产机出包（`scripts/delivery-mode/hermes/build-candidate.sh`）、每晚的发布验收和任务树评测用的是同一个 `--check build`，它们只要安装包，不写就只编译打包（PR 1747 起先没分开，合入后上线 51535958192 出包 13 分钟后失败）。候选上本来就跳过这一步，因为它要和 PR 的起点比。本机 `npm run check` 仍然跑全部步骤。撤回一个文件后测试工具自己起不来时，只看最可能的那一个测试文件就下结论，不再把整批测试跑一遍基线。撤回后先只跑旧测试文件里这个 PR 加的、改的那几条用例，再跑这个 PR 新加的测试文件，都没红才跑整份旧文件，所以结论不变，只是大文件不用每次从头跑。每个作业的日志里 `CI_COMMAND_SECONDS` 写每条命令用了多久。
- 用例不再各自从头跑一遍全部迁移（2026-12-22）：187 个迁移在 CI 机器上每次约 2.3 秒，几千条用例里反复跑，占了测试时间的大头，机器忙时还会撞上单条用例 5 秒的时限。现在 `packages/persistence-sqlite/test/support/migrated-database.ts` 在每台机器上用真实的迁移代码做一份迁移好的库，按迁移内容、迁移代码和 SQLite 版本取名，用例拷贝它再打开；打开时仍用真实的迁移代码核对一遍账本，对不上就失败，不会在旧结构上测。要停在中途版本或先放好数据的库，用同一目录的 `database-built-once.ts`：每个文件在 `beforeAll` 里建一次，每条用例复制一份。单条用例时限是 5 秒的项目（集成测试和 `tooling` 以外的都是），每个测试文件跑完时，`scripts/ci/vitest-migration-budget.mjs` 数它的用例实际执行了多少条迁移，超过全部迁移跑 3 遍就让这个文件失败（测迁移本身的文件也一样）；`scripts/ci/check-policy.mjs` 不许这些项目不带它。集成测试的时限是 30 秒，由 `test/tooling/migrated-database-use.test.mjs` 拦从头跑的写法。
- 测试里打开产品库时，三个数据库工作线程加载预先合成的一个文件（2026-12-22）。它们原来各自从源码加载并转译 130 多个文件，本机每次打开约 1.05 秒，机器忙时这一段也会把用例推过 5 秒。现在每次跑测试先由 `scripts/ci/vitest-sqlite-worker.mjs` 把工作线程的源码合成一个临时文件（约 0.2 秒），`scripts/ci/ts-load-hook.mjs` 只在加载这个工作线程时换成它，地址不变，所以按相对路径找迁移脚本照旧；每次重新合成，不会用到旧的；打开一次降到约 0.4 秒。2026-12-24 起写、检查点、读三个线程一起启动，不再一个等一个（生产也一样），打开一次约 0.2 秒；最慢的测试文件 `test/integration/sqlite-sandbox-execution-v2.test.ts` 在本机从 547 秒降到 362 秒。生产用的是编译好的包，不经过这一段。
- 所有检查作业同时开跑，谁也不等谁，只有 `ci/required` 等它们全部（2026-12-22，ADR 0373）。以前有一个 `policy` 作业排在最前面，先核对策略和工作流的形状再放行别的作业，别的作业要等它跑完才开始排队：运行 50928595220 里它只跑了 1 分钟，可它结束后又过了 31 分钟才有第一个作业分到机器。当初留它做前置，是怕把机器标签改成收费机器的 PR 在被拦下之前就开跑花钱。这个风险不存在：GitHub 的大机器只给组织和企业名下的 Team、Enterprise Cloud 套餐用（[文档](https://docs.github.com/en/actions/reference/runners/larger-runners)），本仓库在个人账号下，写了也分不到机器。它的检查一条没少，都在 `static` 里跑（`check-policy.mjs --base`，加上核对锁定工具的 `install-tools.mjs`），失败照样让 `ci/required` 失败；机器标签只许三种免费机器的规则（`validateHostedRunners`）不变。`check-policy.mjs` 用 `CHECKS_START_AT_ONCE` 拦下又让某个检查作业等别的作业的写法。
- 单元、契约、端到端、Pi 兼容和 `tooling` 同时跑几个测试文件，按机器的核数和内存现算（留一个核给主进程和数据库工作线程，每个测试文件留 2 GB，`scripts/ci/test-concurrency.mjs`），GitHub 的 4 核机器上是 3 个（2026-12-23）。以前一次只跑一个文件，4 个核平均只用到 1.3 个。4 个核跑 4 个也试过（作业 158466341502）：平均每个核排着 1.5 个活，4 条从头升级数据库的用例超过了单条 5 秒的时限。每个测试项目跑完，日志用 `CI_TEST_SLOWEST` 打出最慢的 5 条各用多久，离时限还有多远看得到。
- tooling 测试超时和 integration 一样是 30 秒（`vitest.workspace.ts`），因为这些测试会起子进程、建临时 git 仓库，在 4 核机器上会超过 5 秒。
- PR 上不统计覆盖率。`scripts/ci/run.mjs` 只有传 `--coverage measure` 或仓库还没有覆盖率基线时才统计，统计时不分片，在一台机器上跑全部项目。
- 支持的 Node 版本是 `package.json` 里 `engines.node` 写的 `>=22.22.3`，等于生产实际用的版本，不再有检查最低版本 Node 的作业。
- 本地入口：`npm test` 运行 `scripts/ci/local.mjs --check tests`（在本机依次跑七个成员），`npm run test:tooling` 运行 `--check tooling`。
- 下载缓存（2026-11-27，CI 优化任务 7）：工具下载放在机器账号目录 `~/.cache/himawari-ci/downloads`，npm 下载的包放在 `~/.cache/himawari-ci/npm`（`install-dependencies.mjs --cache runner`），测试用的 Chromium 放在 `.ci-output/browsers`。这三样都是下载缓存，不缓存装好的 `node_modules`；取回后照样逐个核对：工具按 `ci/toolchain-lock.json` 里的 SHA-256 核对，对不上就删掉重下（`verified-download.mjs`），npm 按 `package-lock.json` 里的完整性摘要核对每个包。
  - 编译好的 `better-sqlite3`（2026-11-28 补）：实测装依赖的 80 多秒里约 65 秒是从源码编译 SQLite（一个很大的 C 文件，开并行编译也不快），`npm ci` 本身约 10 秒。所以 `--cache runner` 时，`install-dependencies.mjs` 把编译出的 `build/Release/better_sqlite3.node` 存进 `~/.cache/himawari-ci/native/<键>/`，同时记下它的 SHA-256；下次键相同就核对摘要后取回，不再编译，摘要对不上就删掉重编。键由包名、版本、锁文件里的完整性摘要、平台、Node 版本和 ABI（原生模块和 Node 之间的二进制接口版本）、工具锁摘要算出，换了其中任何一样都会重新编译。取回之后照样跑 SQLite 探针，确认模块能加载、能读写。这个目录跟依赖缓存一起只由 main 写；依赖缓存的键里加了 `scripts/ci/install-dependencies.mjs` 的摘要，安装脚本一改就存新的一份。不用 better-sqlite3 官方发布的预编译包，因为那要在锁文件之外再从 GitHub 下载一份没审阅过的二进制；这里用的仍是本仓库审阅过的源码在 main 上编译出的结果。
  - 只有 main 写缓存：`.github/workflows/ci-cache.yml` 在每次推送到 main 和手动触发时运行（作业限定 `refs/heads/main`），在 x64 和 ARM 各一台机器上下载一遍，用 `actions/cache/save` 存成两份：`ci-tools-v1-<系统>-<架构>-<工具锁摘要>-<周号>` 和 `ci-deps-v1-<系统>-<架构>-<依赖锁和工具锁摘要>-<周号>`。同一个键已经存过就不再下载。键里带周号（`date -u +%G-%V`），是因为 `install-dependencies.mjs` 会清掉超过 7 天的 npm 缓存，每周存一份新的才不会被它清掉。
  - PR 上的作业只读：`ci.yml` 里每个装工具的作业先用 `actions/cache/restore` 取工具缓存，装依赖的五个作业（`static`、`build`、`tests`、`tooling`、`security`）再取依赖缓存；精确的键取不到时，按 `restore-keys` 取同一系统和架构下最新的一份，换了锁文件也能用上大部分旧包。PR 上没有任何作业写这两类缓存。PR 分支写的缓存本来也只有这个分支自己能取到（<https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching#restrictions-for-accessing-a-cache>），只让 main 写，是为了让所有 PR 共用同一份、不在缓存里各存一份。
  - 记忆评测用的本机向量模型（2026-12-02 补）：`test/tooling/memory-retrieval-gate.test.ts` 是记忆检索的回归门槛（每个 PR 都跑），要用生产的 jina int8 本机模型（约 600 MB）。它放在 `tooling` 里跑，因为 `tooling` 在 ARM 机器上，和生产机（Oracle 东京 A1，ARM）同一种架构：这个模型用 U8S8 动态量化，在没有 VNNI 指令的 x64 机器上（GitHub 的 x64 标准机器是 AMD EPYC 7763）会发生 ONNX Runtime 文档写的饱和问题，同一份模型的命中从 36/40 掉到 4/40，测不出生产的真实成绩；所以在这种机器上（包括手动跑 `npm run eval:memory-gate`）门槛直接报 `MEMORY_GATE_CPU_SATURATES`，不给出误导的分数。`ci-cache.yml` 只在 ARM 那台机器上用 `scripts/memory-retrieval-eval/ensure-model.sh` 做一份，存成 `embedding-model-v1-<系统>-<架构>-<build-artifact.py 的摘要>`，不带周号，模型来源不变就一直用同一份。`tooling` 取这份缓存放到 `.ci-output/embedding-state`；取不到时当场用同一个脚本做一份，只在本次作业里用，不写缓存。
  - 10 GB 上限：GitHub 每个仓库的缓存总共 10 GB，超了就先删最久没用的（同一份文档的 Usage limits and eviction policy 一节）。本次运行内部不再用缓存传任何东西（见下文“作业之间传文件”）。下载缓存每周每种架构各两份，被每个 PR 读到，所以不会先被删；被删了也只是那次作业回到全部重新下载，不会出错。超过 10 GB 的部分只有在仓库设置里把上限调高后才收费；上限保持默认，GitHub 只会删旧缓存，不收钱（同一节原文：“Increasing the limit beyond the default 10 GB will incur additional costs, if that storage is used.”）。会被别的运行用到的缓存（工具、依赖、向量模型）只在没取到时才存，而且 PR 上不存：PR 存的缓存只有这个 PR 自己看得见，上线演练曾经每个 PR 各存一份 491 MB 的向量模型，把别的 PR 还没汇总的报告挤掉，六个检查全过、`ci/required` 却变红（2026-12-22，I-261222-lc80）；`check-policy.mjs`（`scripts/ci/cache-saves.mjs`）拦下不满足的写法。

<a id="drafts"></a>

### 草稿 PR 和触发

- 草稿 PR 不跑任何检查：PR 和候选都跑的作业（`static`、`tests`）带 `github.event_name != 'pull_request' || github.event.pull_request.draft != true`，只在 PR 上跑的作业（`build`、`tooling`、`security`）带 `github.event_name == 'pull_request' && github.event.pull_request.draft != true`。
- 汇总作业带 `!cancelled()`：前面的作业失败或跳过时照样跑，PR 推了新提交、旧那一轮被取消时立刻停（2026-12-23）。原来写 `always()`，被取消的一轮还要排一台机器才能结束，同一个 PR 的新一轮排在它后面干等；上线演练同样的写法，旧提交的演练会整场跑完。`scripts/ci/draft-rounds.mjs` 拦下这种写法（`REPLACED_ROUND_KEEPS_RUNNING`，事故 I-261223-lysa）。草稿那一轮连汇总作业也跳过（2026-12-23）：原来它要排一台机器，几秒钟后报 `CI_DRAFT_UNVERIFIED` 失败，一天半里 309 次。第一步是一段不依赖任何安装的 bash：任何上游作业被取消时打印 `CI_UPSTREAM_CANCELLED` 并失败；草稿 PR 万一跑到这里只打印 `CI_DRAFT_SKIPPED`、后面的步骤全部跳过，不红（没有任何问题的改动，全程不该有红，ADR 0373 的反向验收）。汇总作业的名字写死成 `ci/required`，草稿那一轮也不例外（2026-12-24，`check-policy.mjs` 的 `REQUIRED_NAME` 核对）：GitHub 对同一个提交、同一个工作流只看最晚建的那一轮（[Troubleshooting required status checks](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/troubleshooting-required-status-checks) 原文 “required status checks only evaluate the latest check suite for each workflow”），推送后马上标成准备合并时，草稿那一轮可能反而建得更晚。12-22 起草稿那一轮改叫 `ci/draft`、12-23 起整轮跳过（名字是一段表达式，跳过的作业 GitHub 不去算它），结果都一样：最晚那一轮里没有 `ci/required`，候选全过了 GitHub 也拒绝合并，白占一趟（I-261211-8fk6 第 4、5 次，PR 1681）。名字写死以后，晚到的草稿那一轮在 GitHub 眼里是“跳过，算通过”，和 `apple/iphone` 一直以来的样子相同。这不会让没测过的改动合进来：main 只有合并队列的 App 能更新（`github-ruleset.sh`），而队列自己只认真正那一轮的 `ci/required` 成功，草稿那一轮跳过的不算（`merge-queue.mjs` 的 `requiredStates`）。改名之前推的提交已经被盖住的，队列照 GitHub 的看法认出来，不放进候选，在 PR 上写明要换一个提交；在原提交上重跑或手动触发都没有用，GitHub 不把 `workflow_dispatch` 的检查算进 PR（同一份文档）。
- `pull_request` 只在 `opened`、`synchronize`、`reopened`、`ready_for_review` 时触发；只改 PR 标题或正文不跑 CI。改了 PR 的目标分支后，要推一个新提交才会重跑。
- 草稿那一轮不算数，也不许顶掉准备合并那一轮（2026-12-22）：刚推送就标成准备合并时，GitHub 可能先发“准备合并”、后发还带着草稿标记的推送。所以凡是在草稿上跳过检查的工作流（`ci.yml`、`apple.yml`、`pr-paperwork.yml`、`deploy-rehearsal.yml`），并发组末尾都分开 `draft` 和 `ready`，`scripts/ci/draft-rounds.mjs` 拦下不分的写法（`DRAFT_ROUND_CANCELS_READY`）；合并队列看到一轮里 `tooling` 被跳过，就知道那是草稿那一轮（或者在分支上手动触发的一轮，它不跑 `tooling`，不能顶替 PR 自己的检查），整轮不看。上线演练从此也不在草稿上跑。起因是 I-261205-2tn3 第 3 次。
- `check-policy.mjs` 把前三条写成硬规则，`test/tooling/policy.test.mjs` 有反向用例，`test/tooling/ci-optimization.test.mjs` 实际执行入口那段 bash。

<a id="scope"></a>

### PR 上跑哪些测试

- 服务器这边：`static`、`build`、`tooling`、`security` 和 `tests / others`，每一项都跑全量，不按改动挑测试。以前 e2e、pi-compat、tooling 在 PR 上只跑 `vitest list --changed` 选出来的（`scope: related`），12-22 起去掉：挑出来的几乎总是接近全量，挑漏的只能等候选补，而候选现在不再跑 `tooling`；测试改成同时用满几个核以后，全量也只要几分钟。
- integration 在 PR 上不跑，六片只在合并队列候选上跑（[ADR 0353](0353-integration-tests-run-in-queue-candidates-not-on-every-pull-request-push.md)）：`ci/policy.json` 里它们的成员写着 `"events": ["workflow_dispatch"]`，`ci.yml` 的 `tests` 矩阵按 `github.event_name` 选成员，PR 上只起 `others` 一台。`ci/required` 只等本次事件该跑的成员，汇总的 `deferred` 和作业摘要写明哪几项留给了另一边；PR 自己的这次运行不能当上线的依据。`check-policy.mjs` 用 `INTEGRATION_RUNS_IN_QUEUE_CANDIDATES_ONLY` 拦矩阵不是由策略生成的那条按事件选择的表达式（`eventMatrixInclude`）。想在合并前确认集成测试，在自己分支上手动触发一次 `ci.yml`（[交付模式](../../.agents/instructions/delivery-mode.md#full-ci-on-demand)）。
- 访问真实外网的测试不进合并门槛（2026-11-27 协调者在本线程定“真联网的移到 main 上跑”，依据见 Andy 的 CI 优化任务说明第 8 项“找出重跑才通过的测试并按项目测试规则修”）：外网慢或改版时它们会让和本 PR 无关的合并失败，而测试本身没有错。这类文件从 `integration` 排除、在 `ci/policy.json` 登记成单独的 `qualification-*` 项目，由 `.github/workflows/real-sites.yml` 在 main 每次推送后跑（也可手动触发），不重试；PR 改到这些测试、它们的夹具或者夹具直接用到的产品文件时，合并前也在这个 PR 上跑一遍（草稿不跑），改坏了当场就看得到，和它们无关的 PR 不受外网影响（2026-12-24，[I-261224-48d6](../incidents/I-261224-48d6.md)；要看哪些文件由 `test/tooling/real-sites-workflow.test.mjs` 从测试的引用里算出来，少列一个就红）；失败时同一次运行里的 `real-sites/claim` 用 `scripts/ci/main-claim.mjs` 在上次通过以来合进 `main` 的每个 PR 上留言请它的线程认领（苹果检查用同一个脚本，只找改了苹果客户端的 PR）；合并队列的候选不跑它们，所以必须单独跑。现在有 `test/integration/browser-tool-real-sites.test.ts`（打开 `en.wikipedia.org` 搜索、在 `example.com` 点到没放行的网站）和 `test/integration/browser-vault.test.ts`（用保险箱在 `the-internet.herokuapp.com` 上登录、填验证码）；不碰外网的浏览器工具测试留在 `test/integration/browser-tool.test.ts`，照常进门槛。
- 要算“这个 PR 改了什么”的检查，都拿这次被测的合并提交的第一个父提交（合并那一刻的 main）来比，脚本里统一走 `scripts/pull-request-base.mjs`（2026-12-23）。GitHub 事件里的 `pull_request.base.sha` 停在 PR 上次更新时，拿它比会把后来别人合进 main 的改动也算进来：PR 1606 自己改了 5 个核心文件，“核心改动的测试抓不抓得到”那一步（`check:core-change-tests`）却查了 22 个，`static` 两次跑满一小时被取消。`test/tooling/pr-diff-base.test.mjs` 不许别的脚本和工作流直接读那个值。
- 同一步把每个核心文件撤回去、看这个 PR 的测试会不会红，原来在仓库原地一个一个来，而且从最小的测试试起；改了 17 个核心文件的 PR 要半个多小时。现在按机器的核数和内存开几份仓库副本同时查，先试名字最像、已经抓到过别的文件的测试，并等 `npm run check` 的其他步骤都跑完再独占机器。日志用 `CORE_CHANGE_TESTS_RAN` 逐条打出每次跑了哪些测试、用了多久。

<a id="results"></a>

### 作业之间传文件、结果放哪里

- `CI` 工作流（`ci.yml`）不用 GitHub 产物：`check-policy.mjs` 拒绝其中任何作业用 `actions/upload-artifact` 或 `actions/download-artifact`。
- 检查结果作为作业输出交给汇总作业（2026-12-22）：每个检查作业跑完，用 `scripts/ci/member-report.mjs` 把自己的 `result.json` 压缩成一行写进作业输出，`ci/required` 从 `needs` 里原样取回再校验。作业输出由 GitHub 随这次运行一起保存，不占缓存的 10 GB，汇总作业排几个小时的队也取得到；只重跑失败的作业时，没重跑的作业仍带着上一轮的输出，结果里的 attempt 不大于本轮就认，其余身份字段（运行、提交、作业）仍须完全一致（`identityDiffers`）。每份压缩后不超过 8 KB，超了那个作业就以 `CI_REPORT_TOO_LARGE` 失败：全部成员的结果合成一个环境变量，Linux 单个环境变量最多 128 KB。交上来的只有结果本身，测试明细留在各作业自己的摘要和日志里。
- 作业之间不再传构建包（2026-12-22）：`build` 作业只证明能编译、能打包，集成测试的每一片在自己机器上编译一份再测。以前构建包走本次运行内部的缓存，逼着 `tests` 等 `build`，还占着全仓库共用的 10 GB。`check-policy.mjs` 不许任何作业往缓存里存东西给别的作业取（`REPORTS_NEVER_TRAVEL_THROUGH_THE_CACHE`）。依赖、工具和浏览器的下载另有一份只由 main 写的缓存，见上文“下载缓存”。
- `ci/required` 把每个检查的结果和失败原因写成一张表放进作业摘要（`required.mjs`），像密钥的内容先遮盖。
- 每个检查作业用 `scripts/ci/ci-summary.mjs` 把诊断写进作业摘要，并同样打印到作业日志（云端线程只读得到日志）：截图、trace 只列名字和大小；检查失败时再加失败的用例（文件、名字、报错前 20 行，最多 30 条）和命令日志末尾。全部先遮盖，每段总量不超过 64 KiB，日志里每行前加 `| `，免得被当成工作流命令。
- 日志和运行记录在仓库设置里保留 3 天。

<a id="merging"></a>

### 合并，以及合进 main 后马上上线

- 合并前 PR 最新提交上的 `ci/required` 和 `apple/iphone` 必须都是成功（跳过算通过）。CI 本身坏了（GitHub 故障，并已确认失败和这个 PR 无关）时，只有 Andy 明确说这次不等 CI，才能在没变绿时合并，线程把他的原话和失败原因写进 PR 描述。什么时候由线程自己合并，见[交付模式](../../.agents/instructions/delivery-mode.md#fast-mode)。
- 合进 `main` 后不再重测，马上上线（ADR 0373，PR 1521）。`deploy-production.yml` 由 `main` 的推送触发，`scripts/delivery-mode/tested-commit.mjs` 拿 `main` 最新提交的源代码树（git 里一个提交全部文件内容的指纹）去找一次通过的候选 CI：必须是本仓库 `mq/` 分支上手动触发的 `ci.yml`，测的提交源代码树一模一样。找到就上线这个提交。合并队列一批几个 PR 是隔几秒一个个合进来的，中间那几个提交没有单独测过，所以第一次对不上时等 60 秒、重新取 `main` 再看一次；还对不上就以 `DEPLOY_UNTESTED` 失败，不上线。这次核对和“上一次上线失败没有”的核对都用合并队列 App 的令牌去读 GitHub：Actions 自带的令牌每个仓库每小时只能读 1000 次，所有工作流共用，别的巡检用完了，上线就会被拒（12-23 连续 3 次）；App 的令牌有自己单独的一份。App 的令牌拿不到或也用完时改用自带的那份，两份都用完就等到 GitHub 写明的恢复时刻再问，最多等 61 分钟（`scripts/github-reader.mjs`）。`ci/required` 和候选里分片的集成测试只有自带的那份，用完时也这样等，所以这两种作业的时限是 12 分钟加上等的 61 分钟，测试本身仍由 `scripts/ci/run.mjs` 按 12 分钟掐断；分片不能读不到就换一种分法，几片分得不一样会漏跑测试。量过：12-19 到 12-22 每一批候选合进来的最后一个提交都能对上，一批里第一个和最后一个最多隔 13 秒。原来的 `Main confirmation`（重新核对、再构建一遍）和它之后固定的 10 分钟等待一起删掉。同一时间只排一个待上线的运行，所以连续合并时，正在上线的那次结束后只再上线一次最新的。

<a id="merge-queue"></a>

### 合并队列

- 2026-12-03 恢复（Andy 选“恢复合并队列”和“给队列建一个 GitHub App”）。起因是事故 I-261203-n0ad：PR 975 在旧的 `main` 上测绿后合并，和期间合进来的 PR 叠在一起，让 `main` 的 `check:prompt-catalog` 变红。
- `.github/workflows/merge-queue.yml` 靠事件推进，定时只是兜底（2026-12-04）：`CI`、`Apple`、`PR paperwork` 三个工作流跑完时（`workflow_run`；`PR paperwork` 在加标签时也会跑，所以加 `merge-queue` 标签马上会推进一次）、`main` 上有推送时（队列合并一个 PR 后马上推进下一个）、手动触发时，另外每 10 分钟（`schedule`）兜底。起因：GitHub 的定时触发在高负载时会延迟甚至整段丢掉，12-04 全天 144 次里只跑了 1 次，20:24 到 22:59（UTC）队列停了两个半小时；而 `apple/iphone` 通常在 `CI` 跑完几小时后才变绿，那之后没有任何事件叫醒队列，全靠定时。做 PR 的线程在 PR 标成准备合并后立刻给 PR 加 `merge-queue` 标签，不直接合并（2026-12-07 改，见下一条）。
- 它的做法：从带 `merge-queue` 标签、PR 头上 `ci/required` 成功的 PR 里取最多 5 个，以当前 main 为底逐个合起来（和 GitHub 用同一种算法：两边有几个共同起点时只从 `git merge-base` 给出的那一个算，不用本机 `git merge` 把几个都算上的办法，否则候选全绿、GitHub 却说有冲突，I-261223-g608；和 main 有冲突的不等检查跑完就移出，写明是哪些文件），推到 `mq/<运行号>-<尝试次数>` 分支，用 `workflow_dispatch` 跑 CI 工作流；过了就逐个合并并核对 main 的树和候选一致，失败就对半拆开重测，最终把出错的那个 PR 移出队列。候选里有几个 PR 时，一有作业没过就停掉这个候选剩下的作业、马上拆（12-23：候选 51184045316 的 integration-2 07:38 JST 就没过，等其余作业和汇总排机器到 08:08 才拆，白等 30 分钟、占着机器）；只有一个 PR 时照旧等全部跑完，好一次把没过的作业说全、把过期的自动生成文件收齐。候选还在跑时，`main` 动了，或者里面有个 PR 推了新提交、被摘了标签、转回草稿、关掉，测完也合不了，队列每次推进都核对，变了就停掉剩下的作业，用其余的 PR 重开（2026-12-23：候选 51245854637 里的 #1564 中途推了新提交，原来要等全部跑完、合并前那一步才发现）。队列状态存在 `merge-queue-state` 分支的 `state.json`。它只检出 main、只运行 main 上的脚本，不执行 PR 的代码；改了队列脚本、策略和必需检查的定义（`merge-queue.mjs` 里的 `queueGateFiles`）的 PR 也进队列但单独成一个候选（候选的 CI 用 PR 自己的脚本和测试跑，队列运行本身用 main 上的旧脚本，PR 影响不了自己这次的合并；规则集要求分支最新，直接合并要 main 一整轮 CI 不动，所以只在队列坏了不再合并时才直接合），交付模式、工作流文件和别的 CI 文件和普通 PR 一样（队列推候选分支用的是检出时存下的凭据，必须是队列 App 的令牌（`merge-queue.yml` 里 checkout 的 `token`），App 要有 Workflows 读写权限（12-10 Andy 已加）；默认的 GITHUB_TOKEN 永远没有这个权限，候选里合出了和 main 都改过的工作流文件时会被拒，事故 I-261209-hcoc；万一权限被撤，GitHub 拒绝推候选分支时队列只踢出改了工作流文件的那个 PR 并留评论，不让整个运行退出）（12-09 Andy 同意放宽：此前所有改 `.github`、`ci`、`scripts/ci` 的 PR 都要手动追最新 main，main 一小时前进几十个提交，追不上）；只在 `DELIVERY_MODE` 为 `fast` 时工作。
- 自动生成的文件由队列重新生成（2026-12-22，[ADR 0373](0373-the-full-iphone-suite-runs-after-merge-and-packages-no-longer-wait-for-it.md) 决定 5）。这样的文件有两处：`docs/prompts/`（发给模型的原文副本）和 App 的 `ClientCapabilities.swift`，登记在 `ci/generated-files.json`。它们由测试（公用一段 `packages/testing/src/generated-files.mjs`）算出该有的内容再和仓库里的比，两个 PR 各自生成过、合在一起又会过期，以前候选因此失败、PR 被移出队列，要人重新生成再排一次。现在：
  - PR 上过期不算失败，日志写一行 `GENERATED_FILES_LEFT_TO_QUEUE`；本机照旧报错，用原来的命令重新生成。
  - 候选上过期仍算失败，测试把该有的内容交出来，由作业的最后一步压缩后打进日志（CI 不用 GitHub 的 artifacts，见“作业之间传文件、结果放哪里”一节）。候选里只有一个 PR 时，队列把最新 main 合进这个 PR、换成日志里的内容，推回它的分支，并在 PR 里说一句；标签不摘，它的检查重新通过后自动再排。做的就是以前要人做的那几步。候选里有几个 PR 时先照旧拆开，单独那个还过期才换。
  - 队列不直接往 main 推东西：main 的保护规则要求每个提交先有 `ci/required`、`apple/iphone`、`eval-integrity` 三项结果，队列的身份也不能绕过，临时做出来的提交一定被拒。
  - 队列不运行 PR 里的代码，只收内容；路径不在登记范围内、读不出来、或两个作业交来的内容不一样，就不换，照平常的失败处理。同一个 PR 最多换 3 次（`regenerationLimit`），再过期就移出队列让人查。
  - 改提示词要写原因的那份清单（`PROMPT_MANIFEST_WRITE`）不在其中，它要人写，不能自动补。
- 标签是声明，队列自己等全绿（2026-12-07，事故 [I-261207-9kyl](../incidents-and-gates.md#incidents)）：原来的约定是 CI 变绿后线程再加标签，PR 1065 因为这一步没人做，`apple/iphone` 变绿后白等了 3 小时 51 分。现在线程在 PR 标成准备合并后马上加标签，队列在 PR 最新提交上等 `ci/required`、`apple/iphone`（按改动跳过算过）、`eval-integrity`（提交状态）三项都过了才造候选，名单和 GitHub 规则集（`scripts/delivery-mode/github-ruleset.sh`）里设为必需的是同一份，有测试核对；没过的只等、不摘标签，草稿也只跳过，候选建好后合并前再核对一遍。候选的 CI 失败、PR 冲突、来自 fork 或目标不是 `main`、改了 CI 文件的，照旧移出队列。三项都过了却既没有 `merge-queue` 也没有 `hold` 标签的 PR，队列在 PR 里提醒一次；要等人先看的 PR 加 `hold`。没有改用 GitHub 自带的合并队列和 auto-merge：前者只给组织名下的仓库（[文档](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue)），本仓库在个人账号下；后者只在必需检查过了就合，不在最新 `main` 上重测（[文档](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/automatically-merging-a-pull-request)），正是事故 I-261203-n0ad 的起因。
- 队列看一项检查时，先看它所属工作流在这个提交上最新的一轮（2026-12-22）：那一轮还没跑完、而同名检查手上只有更早一轮（多半是草稿那轮）或重跑前的结果，就当成还在跑，不留言说失败，也不放行。起因是 I-261205-2tn3 第 2 次。
- 候选只跑 Linux 的 CI。`Apple` 工作流不在 `mq/` 分支上触发，iPhone 检查沿用 PR 上的结果，不在候选上再占 Mac；几个 PR 合在一起才坏的 iPhone 问题由合并后的整套测试抓、自动定位和撤回。
- 队列用专用 GitHub App 的令牌调用接口（`actions/create-github-app-token`，仓库变量 `MERGE_QUEUE_APP_CLIENT_ID`、密钥 `MERGE_QUEUE_APP_PRIVATE_KEY`）。GitHub 规定 `GITHUB_TOKEN` 做的推送和合并不会触发新的工作流（<https://docs.github.com/en/actions/concepts/security/github_token>），用它合并的话 `Apple` 和自动上线都不会跑；用 App 身份合并和人手动合并一样会触发。没配好 App 时，第一步以 `MQ_APP_MISSING` 写进运行摘要，队列不推进。

<a id="gitleaks"></a>

### 密钥扫描的误报怎样放行

Gitleaks 是 CI 里扫描仓库有没有误提交密钥的工具。它把不是密钥的东西认成密钥时：

- 先按逐条例外登记进 `ci/security-exceptions.json`。
- 例外清单收不下（命中在测试目录之外，或那一行不能登记）时，才在 `ci/rules/gitleaks.toml` 加白名单。每块白名单只对一条规则生效（`targetRules`）、`condition = "AND"`、路径锚定到具体文件或那一个目录，并且只认一种固定形状：资格证据里“路径加 64 位十六进制摘要”的整行，或用 `^…$` 锚定的那一个精确值。不得按整个目录或整条规则放行，不得写成字符类。
- 每块白名单都要有测试（`test/tooling/gitleaks-config.test.mjs`、`test/tooling/gitleaks-allowlist.test.mjs`），用锁定版本的真实 Gitleaks 核对误报不报、真格式的密钥照报、改一个字符就不放行。
- 只放行已经核实不是密钥的值；真密钥误入仓库时轮换，不加白名单。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `npm run check:ci-policy`；`test/tooling/policy.test.mjs`「矩阵里有一个成员不在白名单就被拒」 | |
| 2 | 已做 | `test/tooling/apple-scope.test.mjs`「改了 iPhone 客户端、Apple 工作流或这个判断脚本时要跑」；`test/tooling/apple-ui-tests.test.mjs`「合并前只跑这个 PR 新增或改动的界面测试（ADR 0373）」；`test/tooling/apple-step-budget.test.mjs`「有一步没写时限，或者时限和作业一样长，就拦下」；`test/tooling/capacity-retry.test.mjs`「只要还有别的作业是真失败，就不重跑」 | |
| 3 | 已做 | `test/tooling/apple-scope.test.mjs`「凌晨审计从上次审计过的定时运行算起；查询出错时返回空，照跑」；`test/tooling/apple-scope.test.mjs`「Mac 安装包从上次凌晨成功出包算起，失败的那次不算」；`test/tooling/testflight-daily.test.mjs`「TestFlight 工作流没有 schedule，只能手动或由生产机定时器触发；每日触发时没改 App 就不出」 | |
| 4 | 已做 | `test/tooling/ci-optimization.test.mjs`「草稿和被取消的运行不占 runner」；`test/tooling/policy.test.mjs`「PR 推送跑静态检查、编译、安全、工具测试和单元测试；合并队列候选跑集成测试，外加两个 PR 合在一起才会坏的静态检查和单元测试」；`test/tooling/real-sites-workflow.test.mjs`「不进 PR 的合并门槛：从 integration 排除，单独登记成自己的项目」 | |
| 5 | 已做 | `test/tooling/policy.test.mjs`「rejects artifact steps even when the actions are locked, and the repository no longer locks them」；`test/tooling/ci-optimization.test.mjs`「[I-261222-lc80] 结果作为作业输出交给汇总作业，不经过会被清掉的缓存」；`test/tooling/ci-summary.test.mjs`「按路径排序，文本只留最后几行并先遮盖密钥，二进制只列名字和大小」 | |
| 6 | 已做 | `test/tooling/merge-queue.test.mjs`「PR 上三项必需检查（ci/required、apple/iphone、eval-integrity）没全过时不进候选，也不摘标签，失败的也一样；之后过了才进候选」；`test/tooling/main-claim.test.mjs`「只把失败或超时的被看作业列为失败，取消和其他工作流的作业不算」；`test/tooling/main-iphone.test.mjs`「全过是全绿，用时记下来给下一轮分份用」 | |
| 7 | 已做 | `test/tooling/merge-queue.test.mjs`「把就绪的 PR 按加标签顺序合成候选，推到唯一的 mq 分支并以当前 main 为基线触发 CI」；`test/tooling/merge-queue.test.mjs`「多个 PR 的候选失败后拆成两半分别测；单个 PR 的候选失败才移出队列」；`test/tooling/merge-queue.test.mjs`「候选的 CI 通过后逐个合并，每次合并后核对 main 的树和候选一致，去掉标签并删掉候选分支」 | |
| 8 | 已做 | `test/tooling/gitleaks-allowlist.test.mjs`「其余每条白名单都同时限定规则、文件路径和值的形状」；`test/tooling/gitleaks-allowlist.test.mjs`「反向：路径限定的白名单不覆盖别的文件，值的形状限定也不放过真实形状的密钥」；`npm run check:gitleaks` | |
| 9 | 没做 | 差：没有工作流按时间跑覆盖率，`.github/workflows/quality.yml` 的定时触发没开。要不要还做，由 CI 提速线程一起定，还没派线程，协调者排在后面 | 2027-01-05 |

<a id="not-yet"></a>

## 还没做到的

- 每天夜里在 main 上统计一次覆盖率（ADR 0267 定的第 2 步）没有排上：没有工作流按时间跑它，`quality.yml` 的定时触发也还没开。

<a id="rejected"></a>

## 放弃的做法

- 自托管机器（先是 Hermes，后来是 CI VPS 和 Oracle ARM）：要人维护，还要一台机器常开；仓库公开后托管机器免费，就全删了。
- 用 GitHub 产物在作业之间传报告：产物要占存储、要管保留期，账号额度用完时曾让全部 PR 变红（I-95）。
- 在 PR 上按引用关系只跑相关测试（2026-11-26 到 12-22 这样做）：挑出来的几乎总是接近全量，还要维护一套“哪些文件影响哪些测试”的判断；看不见用 `readFileSync` 读的文档，漏过一次（[I-261128-26h3](../incidents-and-gates.md#incidents)）。
- 让一个 `policy` 作业排在最前面放行别的作业（到 12-22 为止）：它挡的风险不存在，却让每个 PR 多排一次队，见“有哪些作业”。
- 用本次运行的缓存在作业之间传报告（2026-12-04 到 12-22 这样做）：缓存全仓库共用 10 GB，满了先删最久没用的，汇总作业排队一久报告就没了，六个检查全过也变红，一天里发生两次（I-261222-lc80）。
- PR 上统计覆盖率：拖慢每个 PR，覆盖率变化也不该挡合并。
- 只改 `edited` 事件里目标分支时才跑：只改标题的那一轮会把 `ci/required` 跳过，GitHub 在同一个提交上记一个“成功”，盖掉真实结果。
- 合并不等 CI：快速模式早期为了快这样做过，2026-11-14 起作废，合并一律等 `ci/required` 变绿。

<a id="consequences"></a>

## 后果

- CI 不花钱，也没有要维护的机器；代价是每个作业都从新机器开始，依赖每次都要重新下载。
- PR 绿了不等于整套都绿：集成测试在合并队列的候选上才跑，没过的 PR 会被移出队列并留言。每次合并前，整套服务器测试都已经在“PR 加候选”里各跑过一次。
