---
status: active
document_type: adr
decision_status: accepted
approved_version: "6039d08a7442"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgr2AXaK1H5A9XceTNYqd8xKZ"
approved_at: "2026-12-21T20:23:08Z"
approved_choice: "同意,到期 14 天"
implementation: in_progress
supersedes: ""
superseded_by: ""
amends: ""
date: "2026-12-17"
covers: "scripts/adr-approval.mjs, docs/adr/**"
verified_at: 2e9a8efe5
---

# ADR 0349：已同意的 ADR 每条决定都要对上代码，没做的写明去向和到期日，程序检查

<a id="contents"></a>

## 阅读导航

- [两个问题的回答](#answers)
- [前提](#premises)
- [根因](#root-cause)
- [决定](#decision)
- [实现对照](#implementation-map)
- [上线顺序](#delivery-order)
- [放弃的做法](#options)
- [后果](#consequences)

本文的“ADR”是仓库 `docs/adr/` 下记录一个重要决定的文档（Architecture Decision Record，架构决定记录），Andy 在卡上同意后才算数。“决定”一节是 ADR 里编了号的那几条决定。“同意版本号”是 `npm run adr:version` 对“决定”一节算出的摘要，卡上写的就是它。`implementation` 是 ADR 开头的一个字段，写这份 ADR 做到哪了（没开工、实施中、做完）。“门槛”指会自己运行、失败就拦下的程序检查。

<a id="answers"></a>

## 两个问题的回答

**别人怎么做。**

- Rust 语言的设计提案（RFC）：每份通过的提案都开一个跟踪实现的问题单（原话“Every accepted RFC has an associated issue tracking its implementation”，<https://github.com/rust-lang/rfcs/blob/master/README.md>），也明说通过不等于会被实现。用户看到的是问题单上每一项做没做。
- Kubernetes 的设计提案（KEP）：提案里的测试计划要写出覆盖它的测试，进入 Beta、正式版要“document that tests have been written, have been executed regularly, and have been stable”（<https://github.com/kubernetes/enhancements/blob/master/keps/NNNN-kep-template/README.md>）；提案状态从“可实施”变“已实施”。
- 两家都把“哪条做了、靠哪个测试证明”和设计放在一起，并把状态当成要维护的数据。区别是他们靠人看问题单，我们只有 Andy 一个人，要让程序替他看。

**根因还是表面。** 根因。“方案定了、实施只做一半、没人发现”有两层原因（见[根因](#root-cause)）：每条决定和代码之间没有任何记录；做不完的部分只写在提交说明里，提交说明合并后没人再看。本方案给每条决定一条可检查的记录，并让“没做”的部分必须写进 ADR、带到期日。它管不了的一点：程序只能核对引用的测试存在，判断不了这个测试是不是真的证明了这条决定，这一点仍靠写测试的线程和复核（见[后果](#consequences)）。

<a id="premises"></a>

## 前提

1. ADR 0285 第 3 条原文：“Andy 的消息、同意卡片的回答、邮件、提醒、子线程消息、感知、新记忆都写进收件箱”（`docs/adr/0285-one-main-thread-subthreads-and-one-inbox.md` 第 40 行，main 2e9a8efe5）。
2. 第 2 步的提交 eb6f9d59c（2026-11-25）说明原文：“跑到一半补话（steer）和收件箱改成主人消息的入口在后续 PR 做。”补话后来做了（40bc8eead），主人消息的入口一直没做：main 上往收件箱写事件的来源有同意卡片回答、邮件、提醒、子线程、感知、新记忆、时区、试着撤回，没有主人消息；`thread.message.submit` 经 `admitOwnerMessage` 直接写 triggers 和 runs（`apps/agent-service/src/production-*-inbox.ts`、`packages/application/src/services/proactive-mail-check-service.ts`，2026-12-17 grep 结果）。
3. 同一类错误今天是第二次：main 上 ADR 0335、0337、0338、0339、0341 的 `implementation` 写着 `not_started`，但提交记录里分别有 4、12、13、5、4 个提到它们的提交，0337 第 2、3 步，0338 第 1、2 步，0339 决定 1、2 已经合并上线（`git log --grep "ADR 0337"` 等，2026-12-17）。
4. 同意版本号是“决定”一节的摘要：`scripts/adr-approval.mjs` 第 20 行认 `## 决定` 标题，第 56–59 行对这一节算 sha256。所以对照记录不能写进“决定”一节，否则一改记录同意就失效。
5. 仓库规则：“同一个错误出现两次……继续做这件事之前先上硬门槛……文档、记忆和提醒都不算门槛”（`.claude/rules/incident-gates.md`）；门槛要用真实那次错误证明会拦（项目记忆 11-27 Andy 硬规则，原话在 `.claude/rules/incident-gates.md` 的“关闭一条事故要有证据：门槛在复现上失败、去掉原因后通过”）。
6. 现在 `implementation` 字段没有任何程序核对，文档规则只说“规格做完……去掉对应 ADR 的 `implementation: in_progress`”（`.agents/instructions/document-governance.md` 第 18 行）。
7. 已有“只拦相关改动”的先例：main 上没认领的失败只拦改到那个工作流的 PR，别的 PR 只看到提醒（`scripts/check-incident-runs.mjs` 的 `INCIDENT_RUNS_UNCLAIMED_ELSEWHERE`）。
8. 规模（main 2e9a8efe5）：已同意的 ADR 70 份、编号决定 460 条；其中 19 份标着 `in_progress` 或 `not_started`，共 189 条决定。

<a id="root-cause"></a>

## 根因

- 一条决定从“定了”到“做了”之间没有记录。ADR 只有一个笼统的 `implementation` 字段，写错了也没人知道（前提 3、6）。
- 做不完的部分只写在提交说明里（前提 2），合并后不会出现在任何人要看的地方，也没有期限。
- 所以每次都要等 Andy 自己撞上才发现：0285 第 3 条拖了三周，今天画架构图才查出来。

<a id="decision"></a>

## 决定

1. **每份已同意的 ADR 加“实现对照”一节。** 放在“决定”一节后面（不进同意版本号，前提 4），一张表，每条决定一行，状态只有两种：
   - **已做**：写一个能证明它的测试，格式是测试文件路径加完整测试名；决定是“删掉某样东西”的，写“不再出现「名字、名字」”。
   - **没做**：写还差什么、交给了谁（线程或 PR 链接），和到期日。只做了一部分的也算没做，写清差的那部分。
2. **新检查 `check:adr-implementation`，进 `npm run check` 和 CI。** 以下任何一条都报红：
   - 已同意的 ADR 没有这张表，或者少了某条决定的行；
   - 已做的行引用的测试文件或测试名找不到（测试被删、改名也算）；
   - 写着“不再出现”的名字又在 `apps/*/src`、`packages/*/src` 里出现；
   - 没做的行没写到期日，或者已过到期日；
   - `implementation` 字段和表对不上：全部已做应是 `implemented`，全部没做应是 `not_started`，其余是 `in_progress`。
3. **到期日。** 新 ADR 同意时整张表都是“没做”，到期日默认是同意那天加 14 天。线程认为来不及的，在到期前改日期，并写明为什么。
4. **过期只拦相关的改动。** 过了到期日的行，拦改到这份 ADR `covers` 范围内文件的 PR，以及 main 每天的定时检查；别的 PR 只看到提醒（照前提 7 的先例）。这样一条过期不会拖住所有 PR，但 main 每天会红，红了按事故规则有人认领。
5. **交付时更新表。** 实现某条决定的 PR 在同一个提交里把那一行改成已做，写上证明它的测试。只做了一部分的 PR，必须把剩下的部分写进那一行（没做，加到期日），不能只写在提交说明里。
6. **一次补齐，先急后缓。** 第一步补 19 份标着实施中或没开工的 ADR（189 条），逐条对照 main 的代码；第二步补其余 51 份（271 条）。补的时候查出没做、做偏的，各写去向，交协调者派线程。第二步做完以前，检查只对已补的 ADR 生效。
7. **0285 第 3 条按原方案补完。** 方案 Andy 早已同意，不再发卡：协调者开编码线程，把 Andy 的消息改为写进收件箱，并做到第 2 步承诺的“你说话时，她同时看得到刚到的邮件等新事情”。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/tooling/check-adr-implementation.test.mjs`「[ADR-0349] counts only the top-level numbered decisions and reads each table row」 | |
| 2 | 已做 | `npm run check:adr-implementation`；`test/tooling/check-adr-implementation.test.mjs`「[ADR-0349] reports a done row whose test file or test name is gone, and one with no proof at all」；`test/tooling/check-adr-implementation.test.mjs`「[ADR-0349] reports a removed name that came back in apps or packages source」 | |
| 3 | 已做 | `test/tooling/check-adr-implementation.test.mjs`「[ADR-0349] reports a not-done row with no owner or no due date」；`test/tooling/check-adr-implementation.test.mjs`「[ADR-0349] leaves an old ADR without a table alone, but wants one on a newly added ADR and refuses to drop one」 | |
| 4 | 已做 | `test/tooling/check-adr-implementation.test.mjs`「[ADR-0349] blocks an overdue row only for a change inside the ADR's covers, the daily main check, and nothing else」；每天的检查是 `.github/workflows/adr-implementation.yml` | |
| 5 | 已做 | `test/tooling/check-adr-implementation.test.mjs`「[ADR-0349] wants the field to say what the table says」 | |
| 6 | 没做 | 两步合计已补 104 份，查出的缺口已交协调者派线程。还没补的 6 份都有 PR 正在改：0365（[PR 1564](https://github.com/sixianli/himawari-agent/pull/1564)）和 0379（[PR 1586](https://github.com/sixianli/himawari-agent/pull/1586)）的表已经在 PR 里；0369（[PR 1659](https://github.com/sixianli/himawari-agent/pull/1659)，决定整份换新）和 0298（[PR 1520](https://github.com/sixianli/himawari-agent/pull/1520)）等 PR 合并后由那两个线程补；0254 由 [PR 1520](https://github.com/sixianli/himawari-agent/pull/1520) 连文件一起删，0295 只讲已删的网页，由 ADR 收尾线程等 [PR 1552](https://github.com/sixianli/himawari-agent/pull/1552) 合并后删掉 | 2027-01-04 |
| 7 | 已做 | 2026-12-17 PR 1379 合入：`test/integration/owner-messages-inbox.test.ts`「[ADR-0285] answers three messages sent in a row in one run and completes the others」 | |

<a id="delivery-order"></a>

## 上线顺序

1. 检查脚本和它的测试；0285 和其余 18 份实施中、没开工的 ADR 补表；`implementation` 字段按表改正。用今天的真实情况证明会拦（见下）。
2. 其余 51 份已同意的 ADR 补表；检查扩到全部。
3. 每个查出的缺口由对应线程补完，补完把那一行改成已做。

**用真实情况证明会拦（原型脚本 `/mnt/project-files/adr-implementation-gate/check.mjs`，对 main 2e9a8efe5 跑过）：**

- 0285 照实补表，第 3 条写“没做，到期 2026-12-09”（第 2 步合并后 14 天）：12-17 跑报 `ADR_IMPL_OVERDUE 0285.md 决定 3`；把日期换成 12-01 跑则通过，说明 12-09 那天起就会红。
- 第 3 条谎报“已做”，引用一个不存在的测试：报 `ADR_IMPL_PROOF_GONE` 和 `ADR_IMPL_STATUS_MISMATCH`。
- `implementation` 写成 `implemented` 而第 3 条没做：报 `ADR_IMPL_STATUS_MISMATCH 写的 implemented，按对照表应是 in_progress（7/8 条已做）`。
- 第 6 条引用推送测试“sends her words by web push……”：对 main 通过，对删网页推送的 PR 1375 分支报 `ADR_IMPL_PROOF_GONE`，那个 PR 就得改引用 iPhone 推送的测试。
- 写着“不再出现”的名字放一个仍在用的（`admitOwnerMessage`）：报 `ADR_IMPL_REMOVED_CAME_BACK` 和所在文件。

<a id="options"></a>

## 放弃的做法

| 做法 | 好处 | 为什么不选 |
| --- | --- | --- |
| 只看 `implementation` 字段，实施中超过多少天就报红 | 改动最小 | 说不出哪条没做；0337 这种“写着没开工、其实做了一半”也拦不住 |
| 对照记录放进单独的登记文件（如 `ci/` 下一个 JSON） | 不碰 ADR 正文 | 读 ADR 的人看不到哪条做了没做，两边容易对不上 |
| 照 Rust 在 GitHub 上为每份 ADR 开问题单 | 业界常见 | 问题单不在仓库里，程序没法拿它对照代码；多一套要维护的东西 |
| 定期让模型通读 ADR 和代码找差距 | 不用补表 | 不是门槛，漏了也不会红；结果每次不同 |
| 对照写进“决定”一节 | 一处看全 | 一改对照同意版本号就变，Andy 得反复重新同意（前提 4） |

<a id="consequences"></a>

## 后果

- 补表要逐条读代码：第一步 189 条，第二步 271 条，按条目多少分几个 PR。
- 程序只能核对引用的测试存在，判断不了它是否真的证明了那条决定。谎报“已做”而引用一个真实但不相干的测试，检查会通过。补表和交付的 PR 里，复核要对照决定原文看一遍引用的测试。
- 一条决定没法用测试证明的（例如“改了上线流程”），用对应的检查命令或脚本测试作证明；都没有，说明这条决定写得不可验证，应改写决定、重新同意。
- 写到期日的是线程，不是 Andy；拖延要在 ADR 里写理由，main 每天的检查会把过期的摆出来。
