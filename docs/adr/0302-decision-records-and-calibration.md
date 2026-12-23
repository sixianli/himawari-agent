---
status: active
document_type: adr
decision_status: accepted
supersedes: "https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0162-receive-muse-data-through-a-service-token-and-an-app-secret.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0102-record-push-notification-feedback.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0143-decision-ledger-for-model-gate-decisions.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0147-keep-model-prompt-and-answer-of-each-gmail-check-with-the-ledger.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0154-weekly-calibration-report-and-muse-mail-pairing.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0155-decision-record-observation-and-weekly-report-page.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0182-record-proactive-implicit-signals.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0187-weekly-gap-lines-and-cases-against-muse.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0195-show-the-whole-chain-of-one-decision-record.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0197-one-page-for-one-email-decision.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0214-record-profile-truncation-and-keep-pinned-memories.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0237-model-pre-rates-waiting-decisions.md"
superseded_by: ""
date: "2026-11-26"
covers: "packages/calibration/src/thresholds.ts, packages/calibration/src/index.ts, packages/application/src/services/proactive-overview.ts, apps/agent-service/src/production-decision-email.ts"
verified_at: "d983b7394ddbe3b8b34cf5085c9b99776e09d8e5"
---

# ADR 0302：决策记录和校准

<a id="contents"></a>

## 阅读导航

- [背景](#context)
- [决定](#decision)
  - [全系统一本决策记录](#ledger)
  - [依据链](#chain)
  - [推送送达记录](#signals)
  - [主人的打分](#calibration)
  - [模型预评](#prereview)
- [实现对照](#implementation-map)
- [放弃的做法](#rejected)
- [后果](#consequences)

<a id="context"></a>

## 背景

Himawari 每做一个判断（提醒不提醒、记不记、整理时改不改、截掉哪些记忆），都要能事后查到依据、给主人打分、算出命中率。这些做法原来分散在十一份 ADR 里（0102、0143、0147、0154、0155、0162、0182、0187、0195、0197、0214、0237）。这份 ADR 只写现在为真的做法。规则怎样参与判断见 [ADR 0301](0301-the-owners-rule-book.md)。旧文全文在 `supersedes` 列的固定提交链接里。

<a id="decision"></a>

## 决定

<a id="ledger"></a>

1. **全系统一本决策记录**

   - 所有判断写进同一张表 `decision_ledger`，每行有种类 `kind`（主动检查、记忆候选、整理、上下文截断、检索降级、外部读取、规则重审、记忆重审、推送延后等）、结果、原因码、对象和输入。
   - 输入只放编号（记忆编号、规则编号、邮件编号），不放正文；正文只存加密引用。
   - 决策记录和它对应的改动写在同一个数据库事务里：记录写不进，改动也不生效。
   - 上下文截断（包括档案块放不下）和检索降级只在真正发生时写；同一组被挤掉的记忆只记一次（`appendIfChanged`）。主人打开“每次对话都带上”的记忆不会因为字数被挤掉。
   - Gmail 检查每次调用模型的提示词和回答的加密引用记在 `decision_ledger_payloads`，和决策同一事务写入；其他不需要回看的模型调用，结束就删掉留下的加密内容。
   - 决策记录的种类和结果登记在两张参照表 `decision_ledger_kinds`、`decision_ledger_outcomes` 里，新加种类用迁移往参照表插一行，不重建决策记录表（[ADR 0265](0265-migrations-get-unique-ids-and-merge-in-any-order.md)）。写法约定见[决策记录写入约定](../decision-record-write-convention.md)。

<a id="chain"></a>

2. **依据链**

   - 只读查询 `decision.chain.read` 给一条决策读出完整依据链：判断、规则（按版本）、邮件计数、记忆。记忆显示现在的内容，并标明决策之后改过没有；有体量上限，超出时标明被截断。
   - `decision.email.read` 读出一封邮件的判断和依据链。
   - 决策记录留作调试数据。网页删除后（[ADR 0309](0309-apps-sign-in-with-passkeys-and-the-web-is-removed.md#decision)），这两个查询暂时没有 App 页面调用；要给人看时放进开发者页或过程页，不另做一页。

<a id="signals"></a>

3. **推送送达记录**

   - 每条至少送达一台设备的推送写一行 `web_push_feedback`：发了什么、什么时候第一次送到、送到几台。不存推送正文。发送队列过期清掉以后，这一行是唯一留下的送达证据。
   - 不记主人点没点开、划没划掉、撤没撤销、回没回邮件。2026-12-22 以前记下的 `decision_signals` 旧行留在表里，数据导出照样带上，不再新增。

<a id="calibration"></a>

4. **主人的打分**

   - 每条决策可以由主人打“做对了 / 不该做 / 该做没做”。主动提醒的“恰当”和“多余”只按主人的打分算，没打分的两边都不算。网页删除后，邮件提醒和每天打分的入口还没有接到 App 上，现在只有 Himawari 主动说的话能打分。
   - 打分的用处有两个：真记忆自测（[ADR 0239](0239-real-memory-eval-sets.md)）按决策种类算对了多少，`npm run report:thresholds` 在算门槛建议时当标签。样本少于 5 条时写“样本不足”，不出百分比，绝不写 0%。
   - 每天打分时，主动检查一组按配置的比例混入“沉默”的决策（没提醒的），让漏报也能被评到。

<a id="prereview"></a>

5. **模型预评**

   - 模型先给待打分的决策预评，存在单独的表 `decision_prereviews`，不带主人已打的分。有花费上限和失败退避。
   - 预评和主人打分的一致率够高时，才可以少让主人打一些“模型有把握认为做对了”的条目；这个自动减少默认关闭。模型认为做错的仍然给主人看。

[返回目录](#contents)

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/integration/decision-ledger.test.ts`「writes and reads back every decision kind, filtered by kind」；`test/integration/decision-ledger.test.ts`「writes the ledger row and the memory change in one transaction」；`test/integration/decision-ledger.test.ts`「[P2-5] records an overlong profile once per set of dropped memories and never drops a pinned one」 | |
| 2 | 已做 | `test/integration/decision-chain.test.ts`「[P1-3] reads the whole chain of a Gmail decision: rule, memory with original words and source, basis chain, rating」；`test/integration/decision-email.test.ts`「resolves a Gmail mail id to its judgment, rules and memories」 | |
| 3 | 已做 | `test/integration/push-channels.test.ts`「[SAID-1] puts her own words on the iPhone lock screen and records the push as sent in both push tables」；`test/integration/decision-signals.test.ts`「[negative] undoing a pushed reminder reopens it without writing a signal」；不再出现「ProductionObservation、LedgerObservationPort、recordDecisionSignal、WebPushReaction、buildReport」 | |
| 4 | 已做 | `test/integration/decision-ledger.test.ts`「accepts the three ratings, lets the owner clear one, and refuses anything else」；`packages/application/test/proactive-overview.unit.test.ts`「[negative] leaves a delivered reminder the owner never rated out of both counts」；`npm run report:thresholds`。App 上的打分入口没接，决定里已写明 | |
| 5 | 已做 | `test/integration/review-prereview-production.test.ts`「[P4-8] pre-rates waiting decisions into their own table and never sends or changes the owner's rating」；`test/integration/review-prereview-production.test.ts`「[P4-8][reverse] with reduction on but too few rated pairs, hides nothing」 | |

[返回目录](#contents)

<a id="rejected"></a>

## 放弃的做法

- 每类判断各记一张表：查依据要翻好几处，也没法放在一起算对错。
- 在决策记录里存正文：会把敏感内容复制一份到另一张表。
- 用推送信号自动调门槛：信号含义不清（没点开不等于不该提醒）。
- 记点开、划掉、撤销、回复但不用：Andy 2026-12-22 定删。没有任何功能读它们，iPhone 和 Mac App 也从来没上报过点开和划掉，按“24 小时没点开就算多余”统计只会把每条提醒都算成多余。
- 校准周报，以及为它每 15 分钟写心跳、每天检查决策记录的观察期：Andy 2026-12-22 定删。周报的网页随网页一起没了，App 没有这一页，没有人看；要看一类判断准不准时，用决策记录和打分现查。
- 拿 Muse（Meta 出的一个个人助手 App）的提醒做对照基准：Andy 2026-11-26 定不再对标 Muse，接收接口、存这些数据的表、周报里的对照和网页 Muse 页都已删除（[ADR 0309](0309-apps-sign-in-with-passkeys-and-the-web-is-removed.md#decision) 第 10 条）。

[返回目录](#contents)

<a id="consequences"></a>

## 后果

- 每个判断都能查到依据和当时用的那一版规则。
- 打分和命中率有固定定义，样本少时不出数字。

[返回目录](#contents)
