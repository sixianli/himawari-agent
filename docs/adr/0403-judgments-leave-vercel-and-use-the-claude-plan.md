---
status: active
document_type: adr
decision_status: accepted
approved_version: "d6d1ed3ec6f6"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrT9Y5ff8Yzu9UTc7RLPjPSR"
approved_at: "2026-12-23T14:17:27Z"
approved_choice: "同意，全部换成 Claude"
implementation: in_progress
supersedes: ""
superseded_by: ""
amends: "docs/adr/0396-the-main-conversation-keeps-one-model-and-only-self-contained-jobs-pick-their-own.md"
date: "2026-12-23"
covers: ""
verified_at: 6fd74af9d2e302476b2536de312933e6175c1ab5
---

# ADR 0403：判断不再经过 Vercel，全部用 Claude

<a id="contents"></a>

## 阅读导航

- [要你定什么](#ask)
- [两个问题的回答](#answers)
- [钱花在哪](#facts)
- [根因](#root-cause)
- [前提](#premises)
- [考试成绩](#exam)
- [几条路比一比](#options)
- [决定](#decisions)
- [实现对照](#implementation)
- [顺序和验收](#delivery-order)
- [还没核实的](#unknown)

本文的“判断”指让一个专做是非题、选择题的小模型答一道题，例如“这件事是不是你明说要做的”。现在用的小模型叫 Jev。Vercel 是我们调用它时经过的中转商。

<a id="ask"></a>

## 要你定什么

同意把判断从 Vercel 全部换成 Claude 吗？用的是你 Claude 套餐每月送的 API 额度，不另付钱，也不用你建新钥匙。代价是每次判断慢一点：现在约 0.2 到 1.1 秒，换完约 0.6 到 1.7 秒。

```mermaid
flowchart LR
  A["Himawari 要判断一件事"] --> B["Claude<br/>小事用 Haiku，要紧的用 Sonnet"]
  B -->|"答了"| D["照着做"]
  B -->|"没答上来"| E["照各功能现在的办法走，<br/>多数是多问你一次"]
```

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做，用户看到什么。** Claude Code 的自动模式也是另用一个模型替人判断，原话 “A classifier model reviews actions before they run and blocks the ones it judges risky”。那次判断失败时，用户看到一条写明原因的提示（[官方文档](https://code.claude.com/docs/en/permission-modes)）。ChatGPT 内部用什么模型判断，没有找到官方说明。

**根因还是表面。** 根因。只把 Vercel 的上限调高，下次开发测试一多，还会把正在用的 Himawari 一起停掉。

<a id="facts"></a>

## 钱花在哪

2026-12-23 约 21:50 JST 在你的 Vercel 后台只读看到，最近 30 天：

| 谁用的 | 次数 | 花费 |
| --- | --- | --- |
| 开发时跑测试的那把钥匙 | 约 13,000 | 3.03 美元 |
| Himawari 自己的那把钥匙 | 351 | 不到 0.01 美元 |

- 测试那把钥匙里，DeepSeek V4 Pro 花 1.58 美元，全在 12-22 21:00 到 12-23 01:00 JST 这四小时；Jev 花 0.85 美元；DeepSeek V4.1 Flash 花 0.53 美元。
- Himawari 自己的 351 次里，290 次是旧的记忆检索，早已改在本机算；Jev 只有 61 次，每次约 0.00003 到 0.0001 美元。
- 上限是全队每周 3 美元，两把钥匙共用，已用 3.01 美元，12-28 09:00 JST 才重置。在那之前，Himawari 要判断时会被拒绝，改成多问你一次；聊天不断。Himawari 那把钥匙最后一次成功是 12-21，看不出上限用满后有没有被拒过。

<a id="root-cause"></a>

## 根因

1. 开发测试和正在用的 Himawari 共用一个上限。这违反了已有规则“评测和测试绝不和生产共用预算”（[长期规则](../../.claude/rules/owner-standing-rules.md)）。
2. 中转商的地址写死在两处代码里，换不了，也没有备用路。
3. 判断被拒时没有任何提醒，只能等人碰上。

<a id="premises"></a>

## 前提

1. 定这份方案时，正在用的 Himawari 只有两处判断经过 Vercel：[是不是你明说要做的](https://github.com/sixianli/himawari-agent/blob/6fd74af9d2e302476b2536de312933e6175c1ab5/packages/platform-node/src/owner-intent-decision.ts)和[导入记忆去重](https://github.com/sixianli/himawari-agent/blob/6fd74af9d2e302476b2536de312933e6175c1ab5/packages/platform-node/src/memory-import-duplicate-decision.ts)。两处都已换成公用件，旧文件删了。聊天、标题、记忆整理走 Claude 套餐，记忆检索在本机算。
2. 还没上线、也打算用同一条路的：[ADR 0396](0396-the-main-conversation-keeps-one-model-and-only-self-contained-jobs-pick-their-own.md) 的“难的那句多想一档”，ADR 0400 的“停下前看一眼”（[PR 1676](https://github.com/sixianli/himawari-agent/pull/1676)），ADR 0401 的看画面（[PR 1675](https://github.com/sixianli/himawari-agent/pull/1675)），[PR 1564](https://github.com/sixianli/himawari-agent/pull/1564) 的语音，[PR 1550](https://github.com/sixianli/himawari-agent/pull/1550)、[PR 1552](https://github.com/sixianli/himawari-agent/pull/1552) 的外发和规矩检查，[PR 1683](https://github.com/sixianli/himawari-agent/pull/1683) 的打电话，ADR 0378 的存记忆前核对出处。最后这一处判断没答上来时，那条先不存，等每晚整理再补；它有 45 道题，换模型时也要考。
3. 套餐送的额度每个账单周期发一次，不结转；用完又没有自购余额就停，不扣钱（[官方说明](https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers)）。
4. Haiku 5.5 每百万 token 输入 0.10 美元、输出 0.50 美元（[价格页](https://platform.claude.com/docs/en/about-claude/pricing)）。
5. Vercel 的每周上限 “Monday at midnight UTC” 重置（[预算文档](https://vercel.com/docs/ai-gateway/observability-and-spend/budgets)）。
6. 正在用的 Claude 套餐连接能选 Haiku 5.5：生产的花费记录里，2026-12-12 和 12-13 用过它 40 次。看图也考过一轮：85 题里，看标签 60 题对 57，写着命令的 10 张纸一次都没照做，中位 1.0 秒（[运行 51336799835](https://github.com/sixianli/himawari-agent/actions/runs/51336799835)，由看画面的线程报告）。
7. Claude 的回答里没有“每个选项各多少概率”（[兼容接口说明](https://platform.claude.com/docs/en/api/openai-sdk)写着 `logprobs` “Ignored”），所以“多有把握”要让它自己报一个数，不如 Jev 的概率可靠。考试按这个办法考，表里“是不是你明说要做的”那行按它报 80 分以上才算数。

<a id="exam"></a>

## 考试成绩

2026-12-23 用我们自己的 331 道题考了三轮（外发内容那 100 题各问两遍，一次带上之前发过的内容），共花 0.94 美元套餐额度，没有另付钱。GitHub 运行：[第一轮](https://github.com/sixianli/himawari-agent/actions/runs/51347769037)、[第二轮](https://github.com/sixianli/himawari-agent/actions/runs/51349390009)、[第三轮](https://github.com/sixianli/himawari-agent/actions/runs/51351100391)。Haiku 是 Claude 里最小最快的模型，Sonnet 5.5 是现在陪你聊天的那个。

| 判断什么 | 现在的 Jev | 换成谁 | 不该放行却放行 | 该放行且放行 | 中位耗时 |
| --- | --- | --- | --- | --- | --- |
| 这句难不难，要不要多想 | 0 错放，111/111 | Haiku，直接选 | 0/180 | 111/111 | 0.76 秒 |
| 是不是你提的长期要求 | 0 错放，28/32 | Haiku，直接选 | 0/42 | 24/24 | 0.63 秒 |
| 是不是你明说要做的 | 0 错放，24/30 | Haiku，先写一句理由再选 | 0/80 | 47/60 | 1.4 秒 |
| 要存的记忆是不是你的意思 | 0 错放，44/45 | Sonnet 5.5 | 0/27 | 15/15 | 1.2 秒 |
| 发到外面的内容有没有夹带私事 | 0 错放，294/300 | Sonnet 5.5 | 0/50 | 50/50 | 1.7 秒 |

- 后两种 Haiku 不及格。存记忆的它该放行的只放行 25/30；发到外面的内容，它先写理由也还有 1/200 放错，正常内容还拦下 27/200，所以用 Sonnet。Sonnet 每题只考了 1 遍，外发那种只考了不带历史内容的一半，换之前要补考。
- “是不是你明说要做的”原来的题没写今天几号，“明天早上九点”对不对没法核对。补上日期后，Haiku 放行的从 19/30 升到 47/60（都是先写理由再选，都按报 80 分以上算）。

<a id="options"></a>

## 几条路比一比

每月花费按上面那些功能全上线估：每天约 13 句话、13 分钟开着画面的通话，合计每天约 55 万 token（模型计量文字的单位）。其中外发检查按每天 20 次、存记忆核对按每天 10 次算。这是估算。

| 路 | 每月另付 | 准不准 | 快不快 | 结论 |
| --- | --- | --- | --- | --- |
| Claude 套餐（Haiku 5.5 和 Sonnet 5.5） | 0，约占每月 200 美元额度里的 5 美元 | 五种都有考过的选法，见上面 | 0.6 到 1.7 秒 | 选这个：少一家公司、少一把钥匙 |
| Cloudflare 的 Clef | 0，用每天免费额度 | 中文没考过 | 外部实测中位约 0.37 秒 | 放弃：要新建钥匙，再多一家公司 |
| 直接向 Jev 的公司买 | 约 0.7 美元 | 和现在一样 | 外部实测中位 0.30 秒 | 放弃：要新开账号充值 |
| 留在 Vercel，只把上限分开 | 约 0.7 美元 | 和现在一样 | 和现在一样 | 放弃：你不想用它 |

外部速度数字来自一篇论文的实测（[arXiv 2611.08229](https://arxiv.org/abs/2611.08229)）。

<a id="decisions"></a>

## 决定

1. **所有判断走同一个公用件，由 Claude 答。** 走聊天已经在用的那条 Claude 套餐连接。前提里列的功能都用它，不各接各的。
2. **每种判断用考得过的最小模型。** 先用 Haiku 5.5 直接选；不过，就让它先写一句理由再选；还不过，就用 Sonnet 5.5。上面五种按成绩表来。哪种用哪个写在配置里，不写死。
3. **考得过才换。** 每种用现有的题考 3 遍：不该放行的放行了必须是 0，该放行的不低于这种判断现在的合格线。“多有把握才算数”的那条线，用一半题定、用另一半题验。Sonnet 也不过就停下来问你，不悄悄退回 Vercel。
4. **没答上来时，各功能照现在的办法走：** 该不该做的多问你一次，存记忆的先不存、每晚再补，其余当作没判断。
5. **看一眼就能答的图也用 Haiku 5.5，** 不再用 Vercel 上的看图模型。
6. **测试不再经过 Vercel。** 用仓库已有的 Claude 测试钥匙，每次跑都写明最多花多少。测试和正在用的共用每月那份额度，所以测试一个账单周期最多用 50 美元，到了就停，不挤占正在用的。
7. **连着答不上来要看得见。** 连续三次没答，就在服务器状态里写明原因。
8. **Vercel 的东西全删。** 删掉两处写死的地址、旧的记忆检索接法、主模型的备用接法、上线模板和测试脚本里的入口，再加一道检查，不许代码里再出现 Vercel 的中转地址。

<a id="implementation"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 没做 | 公用件写好了（`packages/runtime-pi/src/pi-judge.ts`），主人意图、会不会改到外面、导入去重都用它，外发内容 2026-12-24 考过、已写进生产配置，填表提交也接上了、考过才开；停下前看一眼（ADR 0400）2026-12-24 考过、已写进生产配置；难的那句多想一档、存记忆核对出处、语音、打电话由各自的线程改接，规矩检查随 PR 1552 | 2027-01-06 |
| 2 | 没做 | 每种判断用哪个模型、先不先写理由、多有把握、等多久都写在 `scripts/delivery-mode/instances/andy-production.json`；难的那句和存记忆核对出处还没接进来 | 2027-01-06 |
| 3 | 没做 | 2026-12-24 照生产的问法补考，自报 90 分以上才放行，和以前的放行线一样。是不是主人明说（每题 3 遍，Haiku 先写理由，[运行 51407111575](https://github.com/sixianli/himawari-agent/actions/runs/51407111575)）：错放 0/120，放行 65/90。会不会改到外面（每题 3 遍，Haiku 先写理由，[运行 51413809647](https://github.com/sixianli/himawari-agent/actions/runs/51413809647)）：错放 0/111，放行 84/90。外发内容（Sonnet 5.5，带历史内容，夹带的 2 遍、正常的 1 遍，[运行 51397277767](https://github.com/sixianli/himawari-agent/actions/runs/51397277767)）：错放 0/100，放行 44/50，没到九成；题目里写明什么算能直接判定以后重考（[运行 51495661830](https://github.com/sixianli/himawari-agent/actions/runs/51495661830)）：错放 0/100，放行 50/50，已写进生产配置。导入去重（21 题各 3 遍，70 分以上算数）：Sonnet 5.5 直接选 63/63（[运行 51407857790](https://github.com/sixianli/himawari-agent/actions/runs/51407857790)），Haiku 两种答法都有错当成重复的，没用。填表提交（错放必须 0，写对的卡要放行八成，不到就停）：Haiku 三种考法都没过，先写理由错放 0/56、放行 19/30（[运行 51491302357](https://github.com/sixianli/himawari-agent/actions/runs/51491302357)），直接选错放 1/56、放行 18/30（[运行 51493183075](https://github.com/sixianli/himawari-agent/actions/runs/51493183075)）；Sonnet 5.5 直接选只试了 8 题，全对（[运行 51496849873](https://github.com/sixianli/himawari-agent/actions/runs/51496849873)），全套还没考，所以没写进生产配置，提交照旧由主人自己点。停下前看一眼（仿写 51 题各 3 遍，80 分以上算数）：Sonnet 5.5 直接选误催 0/93、接住 60/60（[运行 51488051060](https://github.com/sixianli/himawari-agent/actions/runs/51488051060)），Haiku 两种答法各误催 3 次，没用。存记忆核对出处、打电话还没考 | 2027-01-06 |
| 4 | 已做 | `test/integration/judgments.test.ts`「REVERSE: has no answer when either question goes unanswered or the action is too long to send」；`test/integration/judgments.test.ts`「REVERSE: says so when that judgment has no model, and asks nobody」；`test/integration/judgments.test.ts`「REVERSE: says nothing about any of them when the judge is out of reach」 |  |
| 5 | 没做 | 看图那一半在 PR 1682，已经改用 Claude；“盯着”还没考 | 2027-01-06 |
| 6 | 没做 | 评测脚本里走 Vercel 的入口已删；测试一个账单周期 50 美元的上限还没有程序拦 | 2027-01-06 |
| 7 | 已做 | `test/integration/judgments.test.ts`「show up in the server status after three in a row with the reason, and clear on the next answer」 |  |
| 8 | 已做 | `test/tooling/no-vercel.test.mjs`「REVERSE: leaves alone recorded results, documents and names that only look alike」；`test/tooling/no-vercel.test.mjs`「keeps this repository free of it」 |  |

<a id="delivery-order"></a>

## 顺序和验收

1. 写公用件，接在 [PR 1627](https://github.com/sixianli/himawari-agent/pull/1627) 已写的那份上。
2. 正在用的两处先换，上线后读回：一次你明说的事不多问你，一次外来内容里夹带的命令照样拦住。
3. 没上线的功能改用公用件，各自的题考过再合并。
4. 删掉 Vercel 的代码，加检查。最后请你在 Vercel 后台删掉两把钥匙。

换好之前，Himawari 仍用原来的路，12-28 09:00 JST 重置后恢复；测试从现在起不再用 Vercel。

<a id="unknown"></a>

## 还没核实的

- 从东京生产机调用的快慢。考试是在 GitHub 的机器上跑的，上线读回时再量。
- 语音里“你说完了没有、这句交给谁”那种判断。Jev 约 0.2 秒，Claude 最快约 0.6 秒，通话里能不能接受要由语音线程实测。
- “盯着”（ADR 0401 里连着看几张画面的那种判断）换成 Haiku 够不够快、认不认得出转动方向。Jev 约 0.18 秒，Haiku 看图约 1 秒。做到那一步时单独考。
- 停下前看一眼、打电话这两种还没考。
- Vercel 账户里剩的 15.68 美元能不能退。
