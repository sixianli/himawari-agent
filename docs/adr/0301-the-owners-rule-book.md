---
status: active
document_type: adr
decision_status: accepted
supersedes: "https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0163-owner-preferences-as-data-run-by-tested-rule-types.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0209-rule-book-with-cel-expressions-and-judge.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0211-hard-rule-points-back-to-its-rule-memory.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0213-owner-sentence-becomes-a-standing-rule.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0215-decision-record-points-at-the-rule-version.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0244-hard-rules-step4-unified-push-gate.md"
superseded_by: ""
amended_by: "docs/adr/0374-standing-requests-are-memories-and-only-permissions-and-quiet-hours-stay-program-rules.md"
date: "2026-11-26"
covers: "packages/application/src/rules/rule-book.ts, packages/application/src/rules/rule-expression.ts, packages/application/src/rules/rule-judge.ts, packages/application/src/rules/rule-types.ts, packages/application/src/rules/field-catalog.ts, packages/application/src/services/proactive-rules.ts, apps/agent-service/src/production-quiet-hours-control.ts"
verified_at: "2f0f9f248a3a71295db329d8919a2e182c27e8a9"
---

# ADR 0301：程序执行的规则：权限规则和安静时段

<a id="contents"></a>

## 阅读导航

- [背景](#context)
- [决定](#decision)
  - [哪些规则由程序执行](#types)
  - [规则怎样表达和判断](#expression)
  - [推送的统一闸门](#push-gate)
  - [决策记录指向那一版规则](#versions)
- [实现对照](#implementation-map)
- [放弃的做法](#rejected)
- [后果](#consequences)

<a id="context"></a>

## 背景

规则手册指每个 Himawari 实例（用户加 Agent）的一组由程序执行的规则，每条有固定编号、修订号、条件、结果、出处和状态。规则手册怎样存、怎样判断，原来分散在六份 ADR 里（0163、0209、0211、0213、0215、0244），旧文全文在 `supersedes` 列的固定提交链接里。

用户在对话里提的长期要求（“以后……一律……”）不在规则手册里，是一条分类为 `rule` 的记忆，由模型照做，见 [ADR 0374](0374-standing-requests-are-memories-and-only-permissions-and-quiet-hours-stay-program-rules.md)。原来的一句话立规则、邮件规则和规则对记忆的回指，已随它删除。

<a id="decision"></a>

## 决定

每条的细节在下面各小节。

1. **偏好是数据，规则类型才是代码。** 主人的每条偏好是一行数据，由登记过、有测试的规则类型执行；没有测试的类型写入时拒绝。
2. **规则条件用 CEL 写，只允许白名单里的写法。** 每个闸门有固定字段，字段缺失或类型不对直接报错；每条规则有出处、有命中和不命中的例子，例子不对就拦下。
3. **一句话立规则。** 主人明说的直接生效并给回执；模型推断的只作为提议，主人点头才生效；参数拒绝正则。
4. **所有推送发送前过同一个闸门。** 静默时段只推迟、最多 24 小时；审批、服务告警和认不出来源的推送直接放行；闸门出错时推送照发并告警。
5. **规则记着它来自哪条记忆。** 那条记忆变了，规则标成待重审，重审前照常执行。
6. **决策记录指向当时那一版规则。** 按规则编号和修订号查得到那一版的内容和例子。

2026-12-21 起：先读生产上规则的用量，用得少再出简化方案（[ADR 0364](0364-adjust-seven-accepted-decisions-after-the-december-review.md) 决定 6）。

<a id="types"></a>

### 哪些规则由程序执行

- 只有两种：Himawari 自带的权限规则（`packages/application/src/rules/action-rules.ts`，管要不要先问），和用户在设置里定的安静时段（规则类型 `push_quiet_hours`，登记在 `packages/application/src/rules/rule-types.ts`）。这两样必须由程序执行：权限不能看模型当时的发挥，夜里推不推也不该每次问模型。
- 安静时段是一行数据，由测过的规则类型执行；改设置只改数据，旧值留在历史表 `rule_book_history`。编号以 `owner:` 开头，出处是“设置”。通知页的开关和对话里说“夜里别推送”改的是同一个设置，可以按星期分成几段（例如“周末到九点”）。

<a id="expression"></a>

### 规则怎样表达和判断

- 规则条件用 CEL（Google 的受限表达式语言）写，实现用 `@marcbachmann/cel-js`，只允许白名单里的写法。
- 每个闸门有固定的字段目录（例如推送的类别和时刻、动作的类别和风险档位），字段由程序算出，规则只读字段。
- 裁判 `RuleJudge` 输入闸门、字段和规则，输出所有命中的规则。字段缺失或类型不对直接报错，不当成“没命中”放过。
- 门槛：`npm run check:rule-registry` 检查表达式通过类型检查、例子通过，并且例子改错时必须报错；编号用过就冻结，不能改作别用（`test/tooling/rule-ids.frozen.json`）。

<a id="push-gate"></a>

### 推送的统一闸门

- 所有推送在发送那一刻经过闸门 `push_delivery`，同一来源键只判断一次。
- 审批、服务告警和认不出来源的推送由代码直接放行，不交给规则判断，规则写错也拦不住它们。
- 安静时段命中时推送延后（最多延后 24 小时），每次延后写一条决策记录。闸门或规则读取出错时推送照发并告警，不会悄悄吞掉。
- 设置页“发一条测试”不走闸门。

<a id="versions"></a>

### 决策记录指向那一版规则

- 决策记录的 `ruleIds` 写“规则编号@修订号”，读取时按版本去历史表查那一版的内容。历史表里已经没有的规则（2026-12-22 那次清理删掉的旧设置）只显示编号。

[返回目录](#contents)

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `packages/application/test/rule-type-push-quiet-hours.unit.test.ts`「is the only rule type the owner's settings can store, and it defers on the push gate」；`test/integration/memory-page-and-rules.test.ts`「[SAID-5][ADR-0374] turns quiet hours on, moves them and turns them off as one setting that never writes a memory」 | |
| 2 | 已做 | `npm run check:rule-registry`；`packages/application/test/rule-expression.unit.test.ts`「[HR-1] refuses anything outside the whitelist even though CEL itself would run it」；`packages/application/test/rule-type-push-quiet-hours.unit.test.ts`「[HR-1] REVERSE: refuses an example that is wrong and an outcome of another gate」 | |
| 3 | 已做 | 由 [ADR 0374](0374-standing-requests-are-memories-and-only-permissions-and-quiet-hours-stay-program-rules.md) 改成记进记忆：`test/integration/memory-write-tools.test.ts`「takes effect without a question when nothing from outside was read, and every round carries it with its number」；`test/integration/memory-write-tools.test.ts`「never turns someone else's words, a trimmed sentence or a guess into a rule」 | |
| 4 | 已做 | `packages/application/test/web-push-gate.unit.test.ts`「defers across a second consecutive period but caps at 24 hours」；`packages/application/test/rule-type-push-quiet-hours.unit.test.ts`「REVERSE: approvals and proposals are never handed to rules, even by a rule that names them」；`packages/application/test/web-push-gate.unit.test.ts`「REVERSE: a broken rule delivers the push and reports the failure」 | |
| 5 | 已做 | 来源记忆变了就重审这一半由 [ADR 0374](0374-standing-requests-are-memories-and-only-permissions-and-quiet-hours-stay-program-rules.md) 删掉：不再出现「RuleReviewService」；待重审的照常执行：`packages/application/test/rule-type-push-quiet-hours.unit.test.ts`「[HR-1] carries the revision of the rule that hit, keeps running one that waits for review and never a retired one」 | |
| 6 | 已做 | `packages/application/test/rule-version.unit.test.ts`「[P2-7] writes a rule id with its revision and reads both back, and keeps a bare id as the current version」；`test/integration/decision-chain.test.ts`「[P2-7][ADR-0374] shows quiet hours as the version the check used, and only the id of a rule that no longer exists」 | |

<a id="rejected"></a>

## 放弃的做法

- 每条偏好写一份代码和测试：偏好一多代码就失控，改主意还要发版。
- 让模型判断要不要先问、夜里推不推：这两样必须每次一样，不能看模型当时的发挥。
- 把用户说的每条长期要求都译成程序规则：上线一个月一条都没立过，邮件规则最后也只是写给模型看的文字，多了一整套机制却没有多一分把握（[ADR 0374](0374-standing-requests-are-memories-and-only-permissions-and-quiet-hours-stay-program-rules.md)）。

[返回目录](#contents)

<a id="consequences"></a>

## 后果

- 改安静时段不需要发版，每次延后推送都能追到是哪一版规则。
- 新的程序规则要先有代码和测试，不能由对话里的一句话加出来。

[返回目录](#contents)
