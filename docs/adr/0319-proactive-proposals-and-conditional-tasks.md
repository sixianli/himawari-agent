---
status: active
document_type: adr
decision_status: accepted
supersedes: ""
superseded_by: ""
date: "2026-12-03"
covers: "apps/agent-service/src/production-proposals.ts, apps/agent-service/src/production-condition-tasks.ts, apps/agent-service/src/production-unneeded-board.ts, apps/agent-service/src/production-subthreads.ts, apps/agent-service/src/production-message-options.ts, apps/agent-service/src/production-spoken-decisions.ts, apps/agent-service/src/production-tell-owner.ts, apps/agent-service/src/production-run-policy.ts, packages/prompt-catalog/src/subthreads.ts, packages/prompt-catalog/src/inbox.ts, packages/prompt-catalog/src/chat.ts, packages/persistence-sqlite/src/migrations/20261203043524_condition_tasks.sql, packages/persistence-sqlite/src/sqlite-subthread-operations.ts, clients/apple/Sources/HimawariManage/Timers/**, evals/proactive/**, scripts/evals/proactive-live.eval.ts"
verified_at: "e9de88c13b08897a5a87521d252d324bf1127946"
---

# ADR 0319：主动提案和条件任务只补信息和一种任务，判断全交给主模型

<a id="contents"></a>

## 阅读导航

- [背景](#context)
- [前提](#premises)
- [决定](#decision)
- [实现对照](#implementation-map)
- [没有选的做法](#options)
- [后果](#consequences)
- [实现结果](#outcome)

<a id="context"></a>

## 背景

[PRD 的“主动”一节](../prd-v0.4.md#proactive)要求两件新事：主动提案（Himawari 根据对主人的了解，提出它能长期替主人做的事，主人点头后变成任务），和条件触发的任务（“某人回信了告诉我”）。Andy 2026-12-02 定：主动提案“是一件很灵活的事情”，不设数量和时间限制；拒绝过的提案由程序记下、每次都放进上下文，是不是同一件事由模型判断。2026-12-03 Andy 看完方案后同意（原话：“要我掉头的事情都按照你的建议来”）。方案全文见[方案文档](https://claude.ai/artifact/2ULbPQKyDEEcZDzvZHMand)。

这些决定动到主对话的工具、发给模型的上下文和数据结构，改回去代价大，所以记成 ADR。

<a id="premises"></a>

## 前提

都在 main `d7f08f89` 上核过。

- 定时任务已有：`scheduled_task_create` 支持一次、每天几点、每隔几分钟，能记“主人同意了的”提议和出自哪几句原话，主人在 App 的定时清单里能暂停、撤销（`packages/prompt-catalog/src/subthreads.ts` 的 `TOOL_SCHEDULE_TASK`）。
- 消息下的选项已有（`reply_options_create`，`apps/agent-service/src/production-message-options.ts`），但没选的选项只标成 `stale`，拒绝没有记录。
- 主动开口和推不推由主模型定（`user_notify`，原话“推不推由你判断，先少推”）。
- 主人能给主动说的话打“做对了 / 不该做”（`decision.spoken.rate`，`apps/agent-service/src/production-spoken-decisions.ts`），但没找到把打分放进主对话上下文的代码。
- 没有条件触发的任务；新邮件已经进[收件箱](0285-one-main-thread-subthreads-and-one-inbox.md)叫醒主对话。
- 每轮会变的内容只放在最后一条用户消息里（`.agents/instructions/prompt-prefix.md` 第 2 条）。

<a id="decision"></a>

## 决定

分工照 Andy 2026-11-24 定的原则：要看情况判断的给主模型，规则固定的给程序。

1. **回顾时刻由 Himawari 自己定。** 原来的“不加新的定时器去想提案”已由 [ADR 0364](0364-adjust-seven-accepted-decisions-after-the-december-review.md) 决定 5 改成：照 [ADR 0341](0341-himawari-reviews-your-whole-situation-on-times-she-sets-herself.md)，Himawari 自己定回顾时刻，回顾时看全局。
2. **提案的样子。** 在主对话说一句话，带依据（引用哪几条消息或记忆），下面用 `reply_options_create` 给“好”“换个时间”“不要”。只提这次真实可用的工具和已接应用做得到的事；缺数据就先提“接上某个应用”，说清接了能做什么。推不推由主模型定。
3. **程序记下每个提案。** 新加一张提案记录表：一句话、依据、结果（同意、拒绝、没回）。没有专门的拒绝按钮（[ADR 0421](0421-a-message-offers-at-most-three-choices-and-one-way-to-decline.md)）；主人用文字拒绝，由主模型调一个记录工具标上，程序不猜意思（[ADR 0249](0249-the-model-judges-meaning-where-word-lists-guessed-it.md)）。没点也没回的当作这次不要，也记下。
4. **拒绝过和没回的提案每次都放进上下文**，放在最后一条用户消息里。新提案和旧的是不是同一件事、隔多久能再提，由主模型判断，不写死天数。
5. **条件任务。** 一句话建一条“某件事发生了就做 X”，程序存条件原话、发生后做什么、一次还是每次、什么时候过期（主模型从主人的话里填，没说就问）。
   - 推过来的事（进收件箱的新邮件等）：主对话被这类事叫醒时，程序把还在等的条件任务放进最后一条用户消息，由主模型判断满不满足。不用关键词或发件人匹配。
   - 要去查的事（机票价格、网页变化）：底下建一个按间隔去查的定时子线程，间隔由主模型按急不急定；满足就告诉主人，一次性的自动停。
6. **条件任务和定时任务放在同一张任务清单里**，都看得见、能改、能停，显示原话、上次检查时间和触发次数。
7. **宁可闭嘴。** 按后果轻重的门槛写进主对话提示：健康、安全、钱、截止期限宁可多说，其他没把握就不说。程序把主人最近打过“不该做”的那几条（原话和当时的理由）放进最后一条用户消息。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/integration/inbox-main-thread.test.ts`「[ADR-0341] wakes her in the main conversation when a review she set comes due, with what to look at, why and the owner's rules, as a run the owner did not start」 | |
| 2 | 已做 | `test/integration/message-options.test.ts`「[PROPOSAL-1] records a proposal, shows it as unanswered and keeps an offer without a proposal out of the record」；`test/integration/message-options.test.ts`「[PROPOSAL-2] refuses a proposal with no basis and keeps the offer and the record empty」；`test/integration/message-options.test.ts`「[OPTIONS-LAUNCH-1] shows a connect-Gmail button that is not a tool action and not an owner sentence」 | |
| 3 | 已做 | `test/integration/message-options.test.ts`「[PROPOSAL-3] counts a proposal the owner passed over as not wanted this time, without asking again」；`test/integration/message-options.test.ts`「[PROPOSAL-5] lets the model record a rejection from the owner's words, but not overrule a button」 | |
| 4 | 已做 | `test/integration/message-options.test.ts`「[PROPOSAL-1] records a proposal, shows it as unanswered and keeps an offer without a proposal out of the record」；`test/integration/message-options.test.ts`「[PROPOSAL-4] drops an accepted proposal from the record and keeps one whose plain option has no verdict」 | |
| 5 | 已做 | `test/integration/subthreads.test.ts`「[ADR-0319] keeps a pushed condition task on the main conversation's board until it is met once, then ends it」；`test/integration/subthreads.test.ts`「[ADR-0319] checks a looked-up condition with a timer subthread and stops the timer once the one-shot task is met」 | |
| 6 | 已做 | `test/integration/subthreads.test.ts`「[ADR-0319] lists condition tasks with the timed ones for the App, without the timer that checks them, and lets the owner stop one」 | |
| 7 | 已做 | `test/integration/spoken-decisions.test.ts`「shows the main conversation what the owner called unneeded, with her words and reason, and nothing otherwise」 | |

<a id="options"></a>

## 没有选的做法

- 照 [Meta 的做法](https://techcrunch.com/2025/07/03/meta-has-found-another-way-to-keep-you-engaged-chatbots-that-message-you-first/)写死门槛（14 天内发过 5 条才追问一次、不回就不再发）：Andy 明确不要数量和时间上限。
- 照 [Gemini](https://support.google.com/gemini/answer/16316416?hl=en) 和 [ChatGPT 定时任务](https://help.openai.com/en/articles/10291617-scheduled-tasks-in-chatgpt)限制任务个数（10 个，或按套餐 3 到 15 个）：同上。
- 条件任务只认几种固定应用和事件（ChatGPT 只认 Gmail、Slack、GitHub）：Himawari 接什么应用由主人定，条件也该是任意一句话。
- 在主模型前面加小模型筛选“值不值得想”：Andy 2026-11-24 已删掉这类设计，要主模型看全上下文自己判断。

<a id="consequences"></a>

## 后果

- 新加两三个工具（记录拒绝、建 / 改 / 停条件任务）会让工具定义变一次。工具按对话冻结，只在上线后新开或第一轮变一次；编码前读 `.agents/instructions/prompt-prefix.md` 全文核对。
- 新增一张提案记录表和一张条件任务表，迁移号用 `npm run migration:new` 生成。
- 编码前要先核实：定时子线程在条件满足后能不能自己停掉定时（`apps/agent-service/src/production-subthreads.ts` 有 `cancelTimer`，没核实子线程能否调到）。
- 验收照 PRD 第 3 节：条件任务正反（他的回信触发，别人的不触发）、提案正反（有依据才提、拒绝过的不再提、做不到的不提）。“拒绝过又提”和“不该提醒却提醒了”两个比例交给评测量。

<a id="outcome"></a>

## 实现结果

代码已经全部合进 main：主动提案是 [PR 967](https://github.com/sixianli/himawari-agent/pull/967)，打分放进上下文、条件任务、任务清单和评测是 [PR 981](https://github.com/sixianli/himawari-agent/pull/981)。和上面写法不同的有三处：

- 提案记录没有新建表，存在每位主人自己的状态记录里（`apps/agent-service/src/production-proposals.ts`），记录工具叫 `proposal_outcome_record`。提案除了挂在选项上（`reply_options_create` 的 `proposal`），被外来的事叫醒时用 `user_notify` 直接说的提议也填 `proposal`，记进同一套记录。
- 条件任务的工具是 `condition_task_create`、`condition_task_update`、`condition_task_cancel`，表由迁移 `packages/persistence-sqlite/src/migrations/20261203043524_condition_tasks.sql` 建。等待清单不只在被推过来的事叫醒时附上，而是每轮都附，内容没变就不重发，因为主人自己说的话也可能让条件满足；“上次检查”只在被事件叫醒的那一轮记。
- 子线程满足条件后由程序停掉背后的定时，不靠子线程自己调。

评测题集在 `evals/proactive/suite.json`，跑法见 `scripts/evals/proactive-live.eval.ts`。

