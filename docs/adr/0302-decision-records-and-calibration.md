---
status: active
document_type: adr
decision_status: accepted
supersedes: "https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0162-receive-muse-data-through-a-service-token-and-an-app-secret.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0102-record-push-notification-feedback.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0143-decision-ledger-for-model-gate-decisions.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0147-keep-model-prompt-and-answer-of-each-gmail-check-with-the-ledger.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0154-weekly-calibration-report-and-muse-mail-pairing.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0155-decision-record-observation-and-weekly-report-page.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0182-record-proactive-implicit-signals.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0187-weekly-gap-lines-and-cases-against-muse.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0195-show-the-whole-chain-of-one-decision-record.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0197-one-page-for-one-email-decision.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0214-record-profile-truncation-and-keep-pinned-memories.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0237-model-pre-rates-waiting-decisions.md"
superseded_by: ""
date: "2026-11-26"
covers: "packages/calibration/src/thresholds.ts, apps/agent-service/src/production-observation.ts, packages/application/src/services/ledger-observation.ts"
verified_at: "25bf70417f1e982afea4a04437b43ca13dbf8d11"
---

# ADR 0302：决策记录和校准

<a id="contents"></a>

## 阅读导航

- [背景](#context)
- [决定](#decision)
  - [全系统一本决策记录](#ledger)
  - [依据链](#chain)
  - [推送和主人的反应](#signals)
  - [观察期和校准周报](#calibration)
  - [模型预评](#prereview)
- [放弃的做法](#rejected)
- [后果](#consequences)

<a id="context"></a>

## 背景

Himawari 每做一个判断（提醒不提醒、记不记、整理时改不改、截掉哪些记忆），都要能事后查到依据、给主人打分、算出命中率。这些做法原来分散在十一份 ADR 里（0102、0143、0147、0154、0155、0162、0182、0187、0195、0197、0214、0237）。这份 ADR 只写现在为真的做法。规则怎样参与判断见 [ADR 0301](0301-the-owners-rule-book.md)。旧文全文在 `supersedes` 列的固定提交链接里。

<a id="decision"></a>

## 决定

2026-12-21 起：校准周报和“只记不用”的推送反馈信号按 [ADR 0364](0364-adjust-seven-accepted-decisions-after-the-december-review.md) 决定 4 删除，决策记录保留作调试数据；代码删掉之前，下面的[推送和主人的反应](#signals)、[观察期和校准周报](#calibration)两节仍是现状。

<a id="ledger"></a>

### 全系统一本决策记录

- 所有判断写进同一张表 `decision_ledger`，每行有种类 `kind`（主动检查、记忆候选、整理、上下文截断、检索降级、外部读取、规则重审、记忆重审、推送延后等）、结果、原因码、对象和输入。
- 输入只放编号（记忆编号、规则编号、邮件编号），不放正文；正文只存加密引用。
- 决策记录和它对应的改动写在同一个数据库事务里：记录写不进，改动也不生效。
- 上下文截断（包括档案块放不下）和检索降级只在真正发生时写；同一组被挤掉的记忆只记一次（`appendIfChanged`）。主人打开“每次对话都带上”的记忆不会因为字数被挤掉。
- Gmail 检查每次调用模型的提示词和回答的加密引用记在 `decision_ledger_payloads`，和决策同一事务写入；其他不需要回看的模型调用，结束就删掉留下的加密内容。
- 决策记录的种类和每种允许的结果写在参照表 `decision_ledger_kinds`、`decision_ledger_outcomes` 里，新加一种只要一个往参照表加几行的迁移，不再重建 `decision_ledger`（[ADR 0265](0265-migrations-get-unique-ids-and-merge-in-any-order.md) 第六节）。写法约定见[决策记录写入约定](../decision-record-write-convention.md)。

<a id="chain"></a>

### 依据链

- 只读查询 `decision.chain.read` 给一条决策读出完整依据链：判断、规则（按版本）、邮件计数、记忆。记忆显示现在的内容，并标明决策之后改过没有；有体量上限，超出时标明被截断。
- `decision.email.read` 读出一封邮件的判断和依据链。
- 原来控制中心（网页）在提醒检查记录每一行有“依据”按钮；网页已删（[ADR 0309](0309-apps-sign-in-with-passkeys-and-the-web-is-removed.md)），App 里还没有这个入口，`decision.chain.read` 和 `decision.email.read` 登记在 `ci/operations-pending.json` 里等定。

<a id="signals"></a>

### 推送和主人的反应

- 每条至少送达一台设备的推送写一行 `web_push_feedback`（发了什么、发到几台、主人是否点开或划掉），不存推送正文。
- 点开、撤销、回复三种信号写进 `decision_signals`，和原动作同一事务。信号只记不用：不拿它改门槛、规则或推送行为。

<a id="calibration"></a>

### 观察期和校准周报

- 服务每 15 分钟写心跳，并对过去的每一天做检查（服务一直在运行、Gmail 检查按时写了记录、记忆没有暂停、整理和决策记录对得上、已检查过的日子没有少记录等），结果只追加（`apps/agent-service/src/production-observation.ts`）。
- 校准周报（`npm run report:calibration`；原来的网页周报随网页删除）按决策种类算命中率、多余提醒率、已审漏报率，三个数同一个分母，只代表主人评过的样本。样本少于 5 条时写“样本不足”，不出百分比，绝不写 0%。
- 每天打分时，主动检查一组按配置的比例混入“沉默”的决策（没提醒的），让漏报也能被评到。

<a id="prereview"></a>

### 模型预评

- 模型先给待打分的决策预评，存在单独的表 `decision_prereviews`，不带主人已打的分。有花费上限和失败退避。
- 预评和主人打分的一致率够高时，才可以少让主人打一些“模型有把握认为做对了”的条目；这个自动减少默认关闭。模型认为做错的仍然给主人看。

[返回目录](#contents)

<a id="rejected"></a>

## 放弃的做法

- 每类判断各记一张表：查依据要翻好几处，周报也算不到一起。
- 在决策记录里存正文：会把敏感内容复制一份到另一张表。
- 用推送信号自动调门槛：信号含义不清（没点开不等于不该提醒），只当观察。
- 拿 Muse（Meta 出的一个个人助手 App）的提醒做对照基准：Andy 2026-11-26 定不再对标 Muse，接收接口、存这些数据的表、周报里的对照和网页 Muse 页都已删除（[ADR 0309](0309-apps-sign-in-with-passkeys-and-the-web-is-removed.md#decision) 第 10 条）。

[返回目录](#contents)

<a id="consequences"></a>

## 后果

- 每个判断都能查到依据和当时用的那一版规则。
- 打分和命中率有固定定义，样本少时不出数字。

[返回目录](#contents)
