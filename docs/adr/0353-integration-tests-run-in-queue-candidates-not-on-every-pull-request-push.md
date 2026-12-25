---
status: active
document_type: adr
decision_status: accepted
approved_version: "dedc5004a66a"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgr8CrJeBHGnEfPe2j1TdmnQa"
approved_at: "2026-12-17T22:34:24Z"
approved_choice: "同意(版本 dedc5004a66a)"
implementation: in_progress
supersedes: ""
superseded_by: ""
verified_at: "527bc36ed04e80cb52d5c45e7b6f5087d4293213"
amends: "docs/adr/0292-how-ci-runs-now.md"
date: "2026-12-18"
covers: ".github/workflows/ci.yml, ci/policy.json, scripts/ci/check-policy.mjs, scripts/ci/aggregate.mjs, scripts/ci/required.mjs, scripts/ci/merge-queue.mjs"
---

# ADR 0353：集成测试只在合并队列的候选上跑，PR 每次推送不再跑

<a id="contents"></a>

## 阅读导航

- [两个问题的回答](#answers)
- [前提](#premises)
- [决定](#decision)
- [实现对照](#implementation-map)
- [放弃的做法](#options)
- [后果](#consequences)

本文的“候选”指合并队列把排队的 PR 和最新 main 合在一起、推到 `mq/` 分支上跑完整 CI 的那个提交；“PR 检查”指 PR 每次推送触发的 `CI` 工作流；“集成测试”指 `tests / integration-1..3` 三个作业（`test/integration/` 下约 245 个测试文件，三片各约 17 到 20 分钟）；“并发作业”指 GitHub 同时给本仓库跑的作业数，免费账号最多 20 个，超出的排队等。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。**

- **Mergify 的“两段式 CI”。** 每次推送只跑快的检查（静态检查、单元测试、编译），集成测试、端到端测试只在 PR 进了合并队列以后跑一次；进队列的条件只看快的检查，合并的条件看完整的检查（[Mergify 文档：Two-step CI](https://docs.mergify.com/merge-queue/two-step)）。
- **GitHub 自带的合并队列。** 必需检查要在 `merge_group` 事件（也就是队列的候选）上跑，合并只看候选上的结果（[GitHub 文档：Managing a merge queue](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue)）。每次推送跑什么由仓库自己定。
- **Chromium 的提交队列（CQ）。** 作者平时可以按需要触发试跑（dry run），真正决定能不能合的是进队列后的那一轮（[Chromium 文档：CQ](https://chromium.googlesource.com/chromium/src/+/HEAD/docs/infra/cq.md)）。
- 用户（做 PR 的线程和 Andy）看到的：PR 推上去以后十几分钟就有静态检查、单元测试和编译的结果；集成测试的结果在候选上出，没过的 PR 被队列踢出并留评论，和现在候选红了一样。

**这是根因还是表面修补。** 根因：同一份集成测试，每个 PR 每次推送跑一遍，进队列后候选上再跑一遍，而合并只认候选那一遍。PR 上那遍占了全部机器时间的约四分之一（前提 4），却极少拦下东西（前提 5），它挤占的正是候选要用的并发作业，让每轮候选多等十几到几十分钟（前提 3）。去掉重复的那一遍，是拿掉重复工作，不是调参数。

<a id="premises"></a>

## 前提

1. PR 每次推送都跑整套 CI，包括三片集成测试：`.github/workflows/ci.yml:3-8`，原文 `pull_request:` / `types:` / `- opened` / `- synchronize` / `- reopened` / `- ready_for_review`；`tests` 作业在 PR 上只有草稿才跳过，`.github/workflows/ci.yml:236`，原文 `if: ${{ github.event_name != 'pull_request' || github.event.pull_request.draft != true }}`。
2. PR 上本来有“只跑相关测试”的规则，但几乎总是退回整套：[test-scope.mjs 第 92 行](https://github.com/sixianli/himawari-agent/blob/2f0f9f248a3a71295db329d8919a2e182c27e8a9/scripts/ci/test-scope.mjs#L92)，原文 `if (changes.full)`，只要改了 `apps/`、`packages/`、`test/` 以外的文件（脚本、配置、JSON 等）就整套；只改源码时用 Vitest 按引用关系挑，核心包被大多数集成测试引用到，挑出来也接近整套。实测 12-17 晚 10 个 PR 的集成测试片每片 15 到 38 分钟，和候选上整套的时长一样（我从 GitHub Actions 接口取的作业时长）。
3. 免费账号最多同时 20 个作业（[GitHub 文档：Actions limits](https://docs.github.com/en/actions/reference/limits)），GitHub 不给排队的作业分优先级，候选的作业和 PR 检查一起排队。实测（同一接口）：12-18 01:25 JST 那轮候选（运行 50100587817）整轮 72 分钟，其中编译等机器 13 分钟、三片集成测试等机器 28 到 33 分钟；它的前一轮（50090270344）整轮 40 分钟，最后的 `ci/required` 等机器 14 分钟；12-17 晚 12:10Z、14:01Z 两轮分别等了 12、10 分钟。那几段时间同时在跑的 15 到 20 个作业，大半是 6 到 7 个线程的 PR 检查。
4. 机器时间的去向（12-17 14:40Z 到 17:40Z 全部工作流的作业时长，共约 2550 机器分钟）：PR 检查 48%，其中 PR 上的三片集成测试 24%，平均同时占 3.5 个作业；PR 的 `Apple` 16%；候选 11%；PR 的 `Deploy rehearsal` 11%；main 合入后的确认 7%（这一块由 PR 1402 修掉重复，另说）。
5. PR 上集成测试很少拦下东西：12-14 以来 136 次跑了集成测试的 PR 检查里，集成测试红的只有 4 次（3%），另有 73 次被同一个 PR 的新推送取消、白跑一部分。
6. 队列进门只看 PR 最新提交上必需检查都过：`scripts/ci/merge-queue.mjs:632`，原文 `const waiting = blockingChecks(await github.requiredStates(head));`；候选红了，单个 PR 的候选直接踢出并留评论，多个的对半拆开重测：同一文件第 578 到 588 行，原文 `await eject(candidate.prs[0].number, \`它和当前 main 合在一起后完整 CI 没过：${run.url}\`)` 和 `splitGroups(numbers, rest)`。候选一次最多 5 个 PR：同一文件第 20 行 `export const batchLimit = 5;`。
7. 候选跑的是整套 CI，包括三片集成测试（`workflow_dispatch` 事件不按改动挑测试：[test-scope.mjs 第 89 行](https://github.com/sixianli/himawari-agent/blob/2f0f9f248a3a71295db329d8919a2e182c27e8a9/scripts/ci/test-scope.mjs#L89)，原文 `if (context.event !== "pull_request") return { related, reason: "full-event" };`），合并只认候选的结果，合并后 main 的树和候选一致（ADR 0292“合并队列”一节）。

<a id="decision"></a>

## 决定

1. `CI` 工作流在 `pull_request` 事件上不起三片集成测试的作业（不占机器，不是起了再跳过）；候选（`mq/` 分支上的 `workflow_dispatch`）和 main 上的整套照跑三片。静态检查、tooling、安全、编译、`tests / others`（单元、契约、端到端、Pi 兼容）在 PR 上不变。
2. PR 上的 `ci/required` 按“PR 该跑的那些检查”判断通过；它的汇总结论标明集成测试留给候选，main 合入后的确认不拿 PR 的结论当整套证据（PR 1402 之后本来就先认候选）。
3. 队列进门条件不变（PR 上必需检查都过）；候选上集成测试红了按现有做法处理：单个 PR 踢出并留评论，多个对半拆开。踢出评论里写明是集成测试没过、日志在哪。
4. 线程想在进队列前先跑一遍集成测试，可以在自己的分支上手动触发 `CI`（`workflow_dispatch`，跑整套），写进交付模式说明；不加新标签、新开关。
5. `scripts/ci/check-policy.mjs` 加检查：拦 PR 事件又起集成测试作业、候选或 main 上漏了集成测试；用这次改动之前的 `ci.yml` 证明它会拦。
6. 验收：上线后连续 20 轮候选里，忙时（同时排队超过 3 个 PR）候选作业等机器的中位数不超过 3 分钟、整轮中位数不超过 30 分钟；同期因集成测试被踢出的 PR 每天不超过 2 个。达不到就回来重新看前提。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/tooling/policy.test.mjs`「PR 推送跑静态检查、编译、安全、工具测试和单元测试；合并队列候选跑集成测试，外加两个 PR 合在一起才会坏的静态检查和单元测试」；`npm run check:ci-policy` | |
| 2 | 已做 | `test/tooling/aggregate.test.mjs`「每种事件只等自己该跑的那几台 [ADR-0353] [ADR-0373]」]；`test/tooling/aggregate.test.mjs`「反向：PR 上冒出集成测试的报告被拒，不当成多跑了一片」 | |
| 3 | 已做 | `test/tooling/merge-queue.test.mjs`「[ADR-0353] 单个 PR 因集成测试没过被移出队列时，留言点名没过的作业和日志，并说明集成测试只在候选上跑」；`test/tooling/merge-queue.test.mjs`「多个 PR 的候选失败后拆成两半分别测；单个 PR 的候选失败才移出队列」 | |
| 4 | 已做 | `test/tooling/policy.test.mjs`「仓库里的 ci.yml 照策略写：PR 上不起集成测试，候选上起齐每一片」 | |
| 5 | 已做 | `test/tooling/policy.test.mjs`「反向：当前分支把集成测试拆漏了，基准再完整也被拒」；`test/tooling/policy.test.mjs`「仓库里的 ci.yml 照策略写：PR 上不起集成测试，候选上起齐每一片」 | |
| 6 | 没做 | 2026-12-22 量过：候选作业等机器的中位数 0.1 分钟、整轮中位数 26 分钟，都达标；因集成测试被移出队列的 PR 12-18 有 3 个、12-19 有 2 个、12-20 有 3 个（JST），超过“每天不超过 2 个”。差：按这条要回来重看前提。还没派线程，协调者排在后面 | 2027-01-05 |

<a id="options"></a>

## 放弃的做法

- **保持现状，只靠 PR 1402 去掉 main 上的重复。** 那一块只占 7%，忙时 PR 上的集成测试仍平均占 3.5 个作业，候选还是要排队。
- **PR 上只跑“相关”的集成测试。** 规则已经有了（前提 2），实测几乎总是整套；把挑选做得更细要维护一套“哪些文件影响哪些测试”的判断，挑漏了就把问题推到候选，收益和本方案差不多，复杂得多。
- **PR 进队列时才跑一次集成测试。** 现在线程标成准备合并的同时就加标签，“准备合并”和“进队列”是同一刻，等于没变；而且候选还会再跑一遍。
- **自建运行机器（例如放在生产机上）给候选专用。** 会在生产机上执行 PR 的代码，安全上不能接受；生产机的内存和 CPU 也要留给服务。
- **花钱买更大的并发或更大的机器。** 项目 GitHub 预算是 0。
- **候选上不跑集成测试、只在 PR 上跑。** 就会回到合并后才发现“两个各自通过的 PR 合在一起才坏”（事故 I-261203-n0ad），合并队列存在的意义就没了。

<a id="consequences"></a>

## 后果

- 机器时间：PR 检查少掉约一半，全部机器时间少约 24%，忙时平均空出约 3.5 个并发作业给候选。加上 PR 1402，候选等机器应从十几到几十分钟降到几分钟（验收见决定 6）。
- PR 检查从约 30 分钟（等最慢的集成测试片）变成约 15 分钟（`tests / others` 和静态检查），线程更快拿到大部分反馈。
- 代价：集成测试没过的 PR 要到候选上才发现。按前提 5 的 3%，大约每天一两个；每次占一轮候选（约 25 到 30 分钟），这段时间后面的 PR 等着。批里有多个 PR 时要拆开重测，多花一两轮。和现在每轮候选多等 10 到 45 分钟比，划算。
- 候选上偶发失败的测试会比以前更显眼：以前 PR 上红了线程会重跑，现在红在候选上直接踢出。偶发失败照事故流程修根因（例如 PR 1397 修的上线入口等锁测试）。
- 实现时 ADR 0292 里“PR 检查跑哪些作业”和 `ci/required` 判断的那几段改成指向本文。

<a id="implementation"></a>

## 实现

和决定一节逐条对应（PR 1403）。2026-12-22 照 [ADR 0373](https://github.com/sixianli/himawari-agent/pull/1521) 又改了四处，下面写的是改后的样子：集成测试从三片改成六片；合进 `main` 后不再重测，所以成员的事件只剩候选那一种；静态检查和 `tests / others` 在 PR 和候选上都跑，编译、工具测试、安全检查只在 PR 上跑；所有检查作业同时开跑，不再等一个 `policy` 作业。

1. `ci/policy.json` 里 `integration-1` 到 `-6` 写 `"events": ["workflow_dispatch"]`（`ci/policy.schema.json` 新增成员字段 `events`，不写就是每种事件都跑）。`.github/workflows/ci.yml` 的 `tests` 矩阵是由策略生成的一条表达式 `fromJSON(github.event_name == 'pull_request' && '<只有 others>' || '<全部七台>')`，PR 上 GitHub 只起 `others` 一台，六片集成测试的作业根本不建，不占机器。
2. `scripts/ci/contracts.mjs` 的 `expectedMembers(policy, event)` 按事件给出该等的成员，`deferredMembers` 给出留给候选的成员；`scripts/ci/aggregate.mjs` 按本次事件判，PR 上冒出集成测试的报告以 `Matrix member does not run on pull_request` 被拒；汇总多一项 `deferred`，`scripts/ci/required.mjs` 在作业摘要里写明哪几片留给了候选。上线只认合并队列候选那一次 CI（`scripts/delivery-mode/tested-commit.mjs`），PR 自己的运行没有集成测试，不算数。
3. `scripts/ci/merge-queue.mjs` 踢出单个 PR 时，留言列出没过的作业和它们的日志链接；没过的里有集成测试时，再说明集成测试只在候选上跑、怎么按需先跑一次。
4. `.agents/instructions/delivery-mode.md` 新增“按需跑集成测试”：在自己分支上手动触发 `ci.yml`，不加标签。
5. `scripts/ci/check-policy.mjs`：`TEST_PROJECT_RUNS_ON_THE_WRONG_EVENT` 核对每个测试项目在 PR 和候选上该跑的都跑、不该跑的都不跑，集成测试出现在 PR 上或候选上漏了都失败；`INTEGRATION_RUNS_IN_QUEUE_CANDIDATES_ONLY` 要求工作流里 `tests` 的矩阵一字不差等于 `eventMatrixInclude` 生成的表达式，矩阵写死的写法会失败，见 `test/tooling/policy.test.mjs` 的 `[ADR-0353]` 和 `[ADR-0373]` 两组。
6. 验收（20 轮候选的等机器时间、整轮用时、每天因集成测试踢出的次数）在合入后量，量完把本文的 `implementation` 改成 `implemented`。
