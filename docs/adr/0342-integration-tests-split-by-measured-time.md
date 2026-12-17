---
status: active
document_type: adr
decision_status: proposed
implementation: not_started
supersedes: ""
superseded_by: ""
date: "2026-12-17"
covers: "scripts/ci/test.mjs, scripts/ci/run.mjs, ci/policy.json, .github/workflows/ci.yml, scripts/ci/check-policy.mjs"
verified_at: "e03a8ad6751f13ddcfa56348079cc350039604d3"
---

# ADR 0342：集成测试按上次实测用时分成三份，合并队列一轮从约 33 分钟缩到约 20 分钟

<a id="contents"></a>

## 阅读导航

- [两个问题的回答](#answers)
- [前提](#premises)
- [决定](#decision)
- [放弃的做法](#options)
- [后果](#consequences)

本文的“合并队列”指 `scripts/ci/merge-queue.mjs` 这个自己写的队列：它把已经通过自己检查、贴了 `merge-queue` 标签的 PR 和最新 main 合在一起，推到 `mq/` 分支上测，这个合起来的提交叫“候选”，候选的 CI 过了才合进 main。“一轮”指测一个候选的时间。“集成测试”指 `integration` 这个测试项目（`test/integration/` 下 258 个测试文件），CI 里现在分成 `integration-1`、`integration-2` 两台机器各跑一半，这两台机器叫“分片”。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。**

- **GitHub 自己的合并队列** 可以设“同时测几个候选”和“一个候选最少、最多几个 PR”（[GitHub 文档：Managing a merge queue](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue)），但只给组织名下的公开仓库或企业版私有仓库用（[Merging a pull request with a merge queue](https://docs.github.com/en/enterprise-cloud@latest/pull-requests/how-tos/merge-and-close-pull-requests/merging-a-pull-request-with-a-merge-queue)），本仓库在个人账号下用不了，所以我们自己写了队列（ADR 0292）。
- **GitLab 的合并列车** 同时跑多条流水线：第一条测 main+A，第二条测 main+A+B，依次往后，默认最多 20 条并行，前面的过了后面的接着合（[GitLab 文档：Merge trains](https://docs.gitlab.com/ci/pipelines/merge_trains/)）。它解决的是“PR 来得比一轮测试快”的仓库。
- **按实测用时分测试** 是 CI 服务的通行做法：CircleCI 把上一次绿的运行里每个测试文件的用时存下来，下次按用时把文件分给并行的机器，让每台差不多同时跑完；没有用时数据时退回按文件名分（[CircleCI 文档：Test splitting and parallelism](https://circleci.com/docs/guides/optimize/parallelism-faster-jobs/)）。
- 用户（做 PR 的线程和 Andy）看到的：贴了标签的 PR 在自己的检查过了之后，合进 main 的等待更短；排队规则、门槛都不变。

**这是根因还是表面修补。** 今天“排了约 10 个、一次只合一个”有两个原因，都查到了代码和运行记录（前提 4、5）：

1. 队列本来就会一次合最多 5 个，但今天 4 次候选失败里有 3 次是“改动大小检查”把一批 PR 的改动加在一起判超限的误报；失败就拆批，拆出来的小组优先测、别的 PR 不能加进去，所以一直一个一个测，已经准备好的 PR 1377 白等了 2 小时 20 分钟。这是程序错误，已由 [PR 1386](https://github.com/sixianli/himawari-agent/pull/1386) 改成按 PR 分别量（不是本文要同意的内容，改 bug 直接做了）。
2. 一轮本身 27~42 分钟，最长的一段总是两片集成测试里慢的那片：两片现在按文件名轮流分，不看用时，一片常比另一片多跑 6~16 分钟。按实测用时分，是把“分得不均”这个原因拿掉，不是加机器硬顶。

<a id="premises"></a>

## 前提

1. 队列一个候选最多放 5 个 PR：`scripts/ci/merge-queue.mjs:20`，原文 `export const batchLimit = 5;`；同一文件第 669 行 `if (ready.length >= batchLimit) break;`。只有自己的必需检查都过了的 PR 才进候选：第 632 行 `const waiting = blockingChecks(await github.requiredStates(head));`，必需检查列在第 27~35 行（`ci/required`、`apple/iphone`、`eval-integrity`、`deploy-rehearsal`）。
2. 候选失败后拆成两组，之后只测拆出来的组：第 658 行 `order = groups[0];`，这时别的已准备好的 PR 不进这个候选。
3. 集成测试两片按文件名轮流分：`scripts/ci/test.mjs:96`，原文 `? candidates.filter((_filename, index) => index % shard.count === shard.index - 1)`；分片写在 `ci/policy.json:75-90`（`"shard": { "index": 1, "count": 2 }` 和 `index: 2`）。每片都核对自己跑的文件，多跑少跑以 `CI_TEST_FILE_SET_MISMATCH` 失败（`scripts/ci/test.mjs:205`）。
4. 候选的用时（我从 GitHub Actions 接口取 `ci.yml` 的 `workflow_dispatch` 运行统计）：12-14 以来 80 次候选，71 次成功，成功的 p50 33 分钟、p90 42 分钟；两次候选之间的空档大多 1 分钟左右，没有空转。最近 15 次成功候选里，两片集成测试作业各 16~34 分钟，慢的那片 22~34 分钟，两片加起来 39~59 分钟（中位 43）；同时跑的 `static` 8~12 分钟、`others` 9~16 分钟；测试作业在运行开始约 3.5 分钟后才开跑（前面是 `policy` 和 `build`）。例：运行 50037365407 里 `integration-2` 测试那一步 1334 秒、`integration-1` 898 秒。
5. 今天（12-17）的 4 次失败候选：3 次是 `REPO_HYGIENE_CHANGE_TOO_LARGE` 把一批 PR 加在一起超过 5 MiB 的误报，1 次（候选标签 49991482769）是 PR 1365 和当时的 main 合在一起后类型检查真的不过。12-14 以来 main 上 103 次合入来自 81 个候选，其中 67 个只有 1 个 PR：多数时候队列里同时准备好的只有一个，不是队列不肯批量合。PR 1377 09:09Z 检查全过，11:29Z 才进候选；PR 1381（只改文档和一个配置）09:54Z 贴标签，10:33Z 自己的 CI 过（它改了 `scripts/repo-hygiene/config.json`，按 `scripts/ci/test-scope.mjs:8-17` 要跑全套），也一起等到 11:29Z。
6. 带 Mac 检查的 PR 等得久，主要不在队列：12-15 11:00Z 以来合入的 36 个跑过 `apple/iphone` 的 PR，贴标签到合入 p50 344 分钟；其中 21 个贴标签后又推过提交。只跑一次 Mac 就过、贴标签后没再推的 13 个：等 Mac p50 68 分钟（含容量不够被取消后的自动重跑）、Mac 跑 p50 86 分钟、Mac 跑完到合入 p50 40 分钟。
7. main 每次合并后跑 iPhone 全套已经在 12-16 20:52Z 停了，改成每天一次（ADR 0336，`docs/adr/0336-main-reruns-the-iphone-check-once-a-day-not-after-every-merge.md`），按它的测算约省总 Mac 时间的 15%。上面前提 6 的数据大多在这之前。
8. 只改文档的 PR 合在一起也会让 main 坏：`docs/incidents-and-gates.md:239` 的 I-261204-44hf，原文“两个 PR 各自把同一条事故的次数从 1 改成 2，各自 CI 都绿，直接合并后 main 上 INCIDENT_COUNT_BELOW_HISTORY”。只改文档的 PR 本来就不跑 Mac（`scripts/ci/apple-scope.mjs` 判断不到苹果相关文件就跳过，PR 1381 的 `apple/iphone` 是 `skipped`）。
9. GitHub 免费账号同时最多跑 20 个标准 Linux 作业、5 个 Mac 作业（[GitHub 文档：Actions limits](https://docs.github.com/en/actions/reference/limits)）。每台 Linux 标准机器 4 核，集成测试每片开 3 个进程（`scripts/ci/test-concurrency.mjs` 的 `maximum: 3`）。

<a id="decision"></a>

## 决定

1. **集成测试按上次实测用时分成三份**，取代现在的“按文件名轮流分两份”：
   - 每次候选的三片集成测试跑完，把每个测试文件的用时（取 vitest 已经写出的 JSON 报告里每个文件的开始、结束时间）存成一个小文件，作为 Actions 产物上传，保留 7 天。
   - 每次 CI 的 `policy` 作业取最近一次成功候选的这个产物，用“最长的先放、放进当前最空的那片”的办法把文件分成三份，把这次用的产物编号传给三片，三片按同一份分法跑，不会一片用新数据、一片用旧数据。没有用时记录的新文件按中位数算。
   - 取不到产物（比如过期、第一次跑）就退回按文件名轮流分三份，日志打出 `CI_TEST_SHARD_FALLBACK`，不让 CI 失败。
   - 现有的 `CI_TEST_FILE_SET_MISMATCH` 每片核对不变；再加一个单元测试：任意用时数据下，三份合起来恰好是全部集成测试文件、每个只出现一次。
   - `ci/policy.json`、`.github/workflows/ci.yml` 的分片从 2 改成 3，`scripts/ci/check-policy.mjs` 现有的“每个项目在成员之间恰好跑一次”检查照旧管着。
2. **验收**：合入后 20 次成功候选的用时 p50 不超过 22 分钟。达不到就在本文后面写清原因，回到本线程再定。第一步实现时先用真实产物核对“没有哪个文件单独超过 13 分钟”；如果有，这个文件就是一片的下限，先在 PR 里报出来再继续。
3. **队列的规则不改**：一个候选仍最多 5 个 PR，候选仍跑完整的 Linux CI、不跑 Mac，带 Mac 的 PR 仍要等自己的 `apple/iphone` 过。
4. **Mac 那段等待先不动机制**：ADR 0336 刚把 main 上的 iPhone 全套拿掉（前提 7），12-20 我按前提 6 的口径重量一次“等 Mac”和“贴标签到合入”，在本线程报数；那时等 Mac 仍是 p50 一小时以上，再单独出方案。

<a id="options"></a>

## 放弃的做法

- **同时测几个候选（像 GitLab 合并列车）。** 12-14 以来 81 个候选里 67 个只有 1 个 PR（前提 5），说明多数时候队列里同时准备好的就一个，现在一轮最多合 5 个、约 33 分钟，能力约每小时 9 个，实际来的是每天约 29 个。只有今天这种被误报拆批的时候才会堆起来，误报已经修了。并行候选还要处理“前一个失败，后面所有建在它上面的都作废重来”，每多一条就多一套 8 个左右的 Linux 作业，会顶到免费账号 20 个同时作业的上限（前提 9）。不值得。
- **只改文档的 PR 不跑候选 CI、直接合。** I-261204-44hf 就是两个各自绿的改文档 PR 合在一起把 main 弄红（前提 8）；文档还会被代码读（ADR 编号、事故清单、提示词文档都有检查），省下的只是一轮约 33 分钟，换来 main 变红的风险。只改文档的 PR 本来就不跑 Mac，今天 PR 1381 等得久是因为前面的误报拆批，不是因为它跑了不该跑的检查。
- **候选按改动范围只跑相关检查。** 候选正是用来抓“各自通过、合在一起才坏”的：今天 PR 1365 自己的 CI 绿，和当时的 main 合在一起类型检查就不过（前提 5）。PR 上已经按改动范围只跑相关测试（`scripts/ci/test-scope.mjs`），候选再缩范围，两头都缩，这种问题就没人抓了。
- **分成四份。** 按前提 4 的中位数，三份每份约 14~15 分钟，已经和 `others`（9~16 分钟）、`static`（8~12 分钟）差不多；分四份最多再省两三分钟，却每次多占一个作业名额。
- **一片里多开进程。** 每台机器 4 核已经开了 3 个进程，再多就是抢核，不会快。
- **集成测试只在候选上跑、PR 上不跑。** PR 上本来就只跑和改动相关的测试，改动大时才跑全套；全拿掉会让问题都留到候选才发现，失败就拆批，队列更慢。
- **候选和 PR 的 Mac 检查同时开跑，Mac 过了再合。** 候选一次只测一个，候选等 Mac 的那 80 多分钟里 main 被它占着，别的 PR 都得等，整体更慢。

<a id="consequences"></a>

## 后果

- 候选一轮约 33 分钟变成约 20 分钟（估算：3.5 分钟准备 + 最慢一片约 15 分钟 + 收尾），队列每天能合的 PR 多约一半；前提是第 2 条的“没有单个超长文件”在实测里成立。
- PR 自己的 CI 在要跑全套集成测试时同样快 10 分钟左右，不带 Mac 的 PR 贴标签到检查全过（现在 p50 39 分钟）也会短一些。
- 每次 CI 多占一个 Linux 作业名额（免费，不花钱）；几个 PR 同时跑 CI 时更可能碰到 20 个作业的上限，表现是作业排队几十秒到几分钟。实现后看候选里测试作业从“可以开跑”到“真的开跑”的间隔，明显变长就回到本线程。
- 多一份 Actions 产物，每份几十 KB，保留 7 天，占不了免费账号 500 MB 产物空间的零头。
- 实现时 ADR 0292 里“分份办法：把该跑的、已提交的测试文件按路径排序，第 i 个（从 0 数）归第 `i % 2 + 1` 份”那一段，改成指向本文的一句话。
