---
status: active
document_type: adr
decision_status: proposed
implementation: not_started
supersedes: ""
superseded_by: ""
amends: "docs/adr/0396-the-main-conversation-keeps-one-model-and-only-self-contained-jobs-pick-their-own.md"
date: "2026-12-23"
covers: ""
verified_at: b6fa2255f19243ffdc9ba2c762a9131756a57654
---

# ADR 0403：判断不再经过 Vercel，改用每天免费的额度，另留一条备用路

<a id="contents"></a>

## 阅读导航

- [要你定什么](#ask)
- [两个问题的回答](#answers)
- [钱花在哪](#facts)
- [根因](#root-cause)
- [前提](#premises)
- [几条路比一比](#options)
- [决定](#decisions)
- [顺序和验收](#delivery-order)
- [还没核实的](#unknown)

本文的“判断”指让一个专做是非题、选择题的小模型答一道题，例如“这件事是不是你明说要做的”。现在用的小模型叫 Jev。Vercel 是我们调用它时经过的中转商。

<a id="ask"></a>

## 要你定什么

同意把判断从 Vercel 搬到 Cloudflare 吗？你已经有 Cloudflare 账号（`siyi.win` 在上面）。同意的话，要你做一件事：在 Cloudflare 建一把只能调模型的钥匙。

```mermaid
flowchart LR
  A["Himawari 要判断一件事"] --> B["Cloudflare 的 Clef<br/>每天有免费额度"]
  B -->|"答了"| D["照着做"]
  B -->|"额度用完、出错、太慢"| C["Claude 套餐里的 Haiku<br/>不另付钱"]
  C -->|"答了"| D
  C -->|"也没答"| E["多问你一次"]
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

1. 正在用的 Himawari 只有两处判断经过 Vercel：`packages/platform-node/src/owner-intent-decision.ts` 和 `packages/platform-node/src/memory-import-duplicate-decision.ts`。聊天、标题、记忆整理走 Claude 套餐，记忆检索在本机算。
2. 还没上线、也打算用同一条路的：[ADR 0396](0396-the-main-conversation-keeps-one-model-and-only-self-contained-jobs-pick-their-own.md) 的“难的那句多想一档”，ADR 0400 的“停下前看一眼”（[PR 1676](https://github.com/sixianli/himawari-agent/pull/1676)），ADR 0401 的看画面（[PR 1675](https://github.com/sixianli/himawari-agent/pull/1675)），[PR 1564](https://github.com/sixianli/himawari-agent/pull/1564) 的语音，[PR 1550](https://github.com/sixianli/himawari-agent/pull/1550)、[PR 1552](https://github.com/sixianli/himawari-agent/pull/1552) 的外发和规矩检查，[PR 1683](https://github.com/sixianli/himawari-agent/pull/1683) 的打电话，ADR 0378 的存记忆前核对出处。最后这一处判断没答上来时，那条先不存，等每晚整理再补；它有 45 道题，换模型时也要考。
3. Cloudflare 每天免费 10,000 个计量单位（neuron），原话 “10,000 Neurons per day at no charge”；免费套餐超了是 “further operations will fail with an error”，不会扣钱（[价格页](https://developers.cloudflare.com/workers-ai/platform/pricing/)）。
4. Clef 是 Cloudflare 自己的判断模型，题型和 Jev 一样，也看图：“Clef and Jev support three core question types”（[说明页](https://developers.cloudflare.com/workers-ai/concepts/decision-models/)）。
5. 内容不留存、不拿去训练：“Cloudflare does not retain inputs or outputs after they are no longer needed”（[数据说明](https://developers.cloudflare.com/workers-ai/platform/data-usage/)）。
6. Vercel 的每周上限 “Monday at midnight UTC” 重置（[预算文档](https://vercel.com/docs/ai-gateway/observability-and-spend/budgets)）。
7. 正在用的 Claude 套餐连接能选 Haiku 5.5：生产的花费记录里，2026-12-12 和 12-13 用过它 40 次。看图也考过一轮：85 题里，看标签 60 题对 57，写着命令的 10 张纸一次都没照做，中位 1.0 秒（[运行 51336799835](https://github.com/sixianli/himawari-agent/actions/runs/51336799835)，由看画面的线程报告）。
8. Clef-flash 一次最多收 4 张图，Clef 2 最多 32 张；每 32×32 像素算 1 个 token，每张另加 3 个（[Clef-flash 页](https://developers.cloudflare.com/ai/models/@cf/cloudflare/clef-flash/)）。按这个估，“盯着”问一次约 900 token。留给正在用的那一半免费额度，用 Clef-flash 每天约够问 1,600 次，每两秒问一次约 50 分钟；用 Clef 2 只够约 8 分钟，所以“盯着”只能用 Clef-flash。

<a id="options"></a>

## 几条路比一比

每月花费按上面那些功能全上线估：每天约 13 句话、13 分钟开着画面的通话，合计每天约 55 万 token（模型计量文字的单位）。这是估算。

| 路 | 每月另付 | 准不准 | 快不快 | 结论 |
| --- | --- | --- | --- | --- |
| Cloudflare Clef | 0，约用掉每天免费额度的两到四成 | Cloudflare 自己公布的分数：Clef 61.2、Clef-flash 57.1、Jev 57.9；中文没有数据，要用我们的题考 | 外部实测中位约 0.37 秒，Jev 0.30 秒 | 首选 |
| Claude 套餐里的 Haiku 5.5 | 0，占套餐额度约 2 美元 | 没考过 | 没测，估计 0.5 到 1 秒 | 备用路 |
| 直接向 Jev 的公司买 | 约 0.7 美元 | 和现在一样 | 和现在一样 | 放弃：要新开账号充值，不留存内容只给企业版（[价格页](https://typesafe.ai/pricing)） |
| 换一家中转商 | 约 0.7 美元加充值手续费 | 和现在一样 | 差不多 | 放弃：还是多一个中转商 |
| 本机跑小模型 | 0 | 作者写明不适合直接拿来判断 | 没测 | 放弃 |
| 留在 Vercel，只把上限分开 | 约 0.7 美元 | 和现在一样 | 和现在一样 | 能用，但你要的是不用它 |

速度数字来自一篇论文的实测（[arXiv 2611.08229](https://arxiv.org/abs/2611.08229)）。

<a id="decisions"></a>

## 决定

1. **所有判断走同一个公用件。** 地址、模型、钥匙都在配置里，不写死。前提里列的功能都用它，不各接各的。
2. **首选 Cloudflare 的 Clef。** 小的 Clef-flash 和大的 Clef 2 都用现有题目考，每种判断选考得过的；都考得过就用快的那个。
3. **考得过才换。** 用现有的题逐种考，正确率不低于 Jev 留下的成绩；“不该放行的放行了”必须是 0。“多有把握才算数”的那条线，用一半题定、用另一半题验。两个 Clef 都考不过的那一种，用 Haiku；Haiku 也考不过就停下来问你，不悄悄退回 Vercel。
4. **备用路是 Claude 套餐里的 Haiku 5.5。** Clef 额度用完、出错或太慢时由它答。它也没答时，各功能照现在的办法走：该不该做的多问你一次，其余当作没判断。
5. **看一眼就能答的图也用 Haiku 5.5，** 不再用 Vercel 上的看图模型。用 ADR 0401 那 105 道题考，考不过同样停下来问你。
6. **测试不再挤占正在用的。** 要聊天模型的测试用 Claude 套餐额度。判断题的测试每天最多用免费额度的一半，由跑测试的工作流记账，到了就停。
7. **被拒了要看得见。** 连续三次走了备用路，或者有一次两条路都没答，就在服务器状态里写明是哪家、什么原因。
8. **Vercel 的东西全删。** 删掉两处写死的地址、旧的记忆检索接法、主模型的备用接法、上线模板和测试脚本里的入口，再加一道检查，不许代码里再出现 Vercel 的中转地址。

<a id="delivery-order"></a>

## 顺序和验收

1. 你建好钥匙，放进 GitHub 的仓库密钥。
2. 公用件加上 Clef 和 Haiku 两条路，接在 [PR 1627](https://github.com/sixianli/himawari-agent/pull/1627) 已写的那份上；同时考试。
3. 正在用的两处先换，上线后读回：一次你明说的事不多问你，一次外来内容里夹带的命令照样拦住；再故意停掉 Clef，看备用路接上。
4. 没上线的功能改用公用件，再合并。
5. 删掉 Vercel 的代码，加检查。最后请你在 Vercel 后台删掉两把钥匙。

换好之前，Himawari 仍用原来的路，12-28 09:00 JST 重置后恢复；测试从现在起不再用 Vercel。

<a id="unknown"></a>

## 还没核实的

- Clef 和 Haiku 在我们中文题上的准度，以及从东京生产机调用的快慢。考试和上线读回时量。
- 你的 Cloudflare 账号是免费还是付费套餐。付费套餐超出免费额度的部分会收费，每 1,000 个计量单位 0.011 美元；这时由公用件自己在到免费额度前停下，改走备用路。
- “盯着”（ADR 0401 里连着看几张画面的那种判断）换成 Clef 后准不准。考试时要单独考：一次送连着的 4 张图，长边 448 像素，一次最多问 5 道是非题，和 Jev 一样要认得出转动方向；备用路用 Haiku 约 1 秒，够不够快也一起考。额度估算见前提第 8 条。
- Vercel 账户里剩的 15.68 美元能不能退。
