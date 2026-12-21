---
status: active
document_type: adr
decision_status: accepted
supersedes: ""
superseded_by: ""
date: "2026-12-02"
implementation: implemented
covers: "apps/agent-service/src/production-owner-rules.ts, packages/prompt-catalog/src/tools.ts, docs/meaning-word-lists.md"
verified_at: "a7473f093f96971944295b4e4e9204dec7fca5d1"
---

# ADR 0316：一条规矩管多久，由模型读整句话判断，程序里的词表删除

<a id="contents"></a>

## 阅读导航

- [背景](#context)
- [决定](#decision)
- [实现对照](#implementation-map)
- [没有做的部分](#not-done)
- [后果](#consequences)

<a id="context"></a>

## 背景

主人说“夜里别提醒我”和“今晚别提醒我”，前者是长期规矩，后者只管一晚。原来的 isStandingQuote 靠五张词表（STANDING_MARKERS、QUIET_REQUEST_MARKERS、RECURRING_TIME_MARKERS、ONE_OFF_MARKERS、STANDING_STARTS）逐个找字样来猜，收不全开放的说法。[ADR 0249](0249-the-model-judges-meaning-where-word-lists-guessed-it.md) 已定：理解用户意思一律交给模型，程序只做校验；词表登记表给这五张词表写的期限是 2026-11-30，到期后 `npm run check:meaning-word-lists` 对每个 PR 都失败。

<a id="decision"></a>

## 决定

1. 删掉 isStandingQuote和五张词表。
2. `rule_create` 工具加必填的布尔参数 `standing`：模型读整句话，没有期限、以后一直有效的要求填 `true`，只管今晚、这一次、这一封的填 `false`。
3. 程序只做校验：`standing` 为 `true`、模型没标 `inferred`、而且 quote 确实是主人最近说过的原话，规则才直接生效；其余情况仍返回 `ask_owner`，由主人点头。外部 agent 经 MCP 提的规则本来就是推断的，不受影响。
4. 从词表登记表删掉这五行。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | 不再出现「isStandingQuote」 | |
| 2 | 已做 | `test/integration/memory-page-and-rules.test.ts`「[P2-3] turns the owner's standing sentence into an enforced rule, asks the owner about inferred ones, enforces one the owner chose, and undoes one from the page」 | |
| 3 | 已做 | `test/integration/memory-page-and-rules.test.ts`「[P2-3] turns the owner's standing sentence into an enforced rule, asks the owner about inferred ones, enforces one the owner chose, and undoes one from the page」；`test/integration/mcp-write.test.ts`「[direct] never turns a proposed rule into a rule without the owner, even on a connection set to direct save」 | |
| 4 | 已做 | `npm run check:meaning-word-lists` | |

<a id="not-done"></a>

## 没有做的部分

未合并分支 `claude/project-thread-rusphi` 上设想过的更大方案（`scope` 带到期时刻、第二个核对模型、规则到点自动失效）没有做：它基于三周前的代码和已经删除的网页端，与现在的 main 有 30 处冲突。限时规则目前的结果是“问主人”，没有自动到期；要做到期是另一件事，需要单独出方案。

<a id="consequences"></a>

## 后果

- `rule_create` 的工具定义变了，已有对话在下一轮重新冻结一次，缓存重建一次（[ADR 0303](0303-what-the-model-is-sent.md)）。
- 判断对不对取决于模型；判错的最坏结果是一条主人可以撤销的规矩，或者多问主人一次。
- 测试用本机回环模型桩跑真实 SQLite 和真实 `rule_create` 调用；用真模型的小批量评测是 `scripts/evals/owner-rule-live.eval.ts`，花钱前按“钱和模型”一节先问。

[↑ 回到阅读导航](#contents)
