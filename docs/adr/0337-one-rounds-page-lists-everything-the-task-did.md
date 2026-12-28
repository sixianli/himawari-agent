---
status: active
document_type: adr
decision_status: accepted
approved_version: "a23b5c76cccb"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgr2AuNJkjEu6iRJhEdJ9R1Ly"
approved_at: "2026-12-16T02:55:42Z"
approved_choice: "同意(版本 a23b5c76cccb)"
supersedes: ""
superseded_by: ""
amends: "docs/adr/0320-subthreads-form-a-task-tree-that-stops-together.md"
date: "2026-12-16"
covers: "clients/apple/Sources/HimawariChat/TasksView.swift, clients/apple/Sources/HimawariChat/BackgroundWorkView.swift, clients/apple/Sources/HimawariChat/ChatStore.swift, apps/agent-service/src/production-subthreads.ts, packages/persistence-sqlite/src/sqlite-subthread-operations.ts, packages/gateway-contracts/src/thread-contracts-v3.ts"
verified_at: "eafc381b766d03b794af2c44c1871a17099d589e"
implementation: in_progress
---

# ADR 0337：一轮任务的页面列出这件事做过的全部过程，子任务的每一步都能点开

<a id="contents"></a>

## 阅读导航

- [两个问题的回答](#answers)
- [前提](#premises)
- [决定](#decision)
- [实现对照](#implementation-map)
- [上线顺序](#delivery-order)
- [放弃的做法](#options)
- [后果](#consequences)

本文的“一轮”指你在主对话里交代一件事（发一条消息或点一个选项）引起的那次运行，App 的“任务”列表一行就是一轮；“子任务”就是 [ADR 0320](0320-subthreads-form-a-task-tree-that-stops-together.md) 里的子线程；“收件箱轮次”指子任务交回结果、报进度、等你同意时，主对话为接这件事自己再跑的一次运行（编号以 `run:inbox:` 开头）。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。** Claude Code 把一次委派显示成对话里的一行工具调用，写着子代理的名字和任务；嵌套的子代理在面板里排成一棵树，每行标出下面还有几个；子代理的完整记录（每一次工具调用）可以从 `/tasks` 打开看（官方文档 <https://code.claude.com/docs/en/sub-agents>，原话“the delegation appears as a tool call row showing the subagent's name followed by a short task description”“shows nested subagents as a tree”“press Enter on the subagent to open its transcript”）。ChatGPT agent 在执行时边做边说，过后可以回看每一步和截图（发布时的报道，非官方文档：<https://www.itpro.com/technology/artificial-intelligence/everything-you-need-to-know-about-openais-new-agent-for-chatgpt-including-how-to-access-it-and-what-it-can-do>）。共同点：派出去的活在原来那件事的过程里有一行，点进去能看到它的每一步。列表上的那一行写的是一句短的任务描述（上面 Claude Code 原话里的“short task description”，由模型写），不是把用户原话整段贴上去；本项目新对话的标题也已经由模型总结（前提 7）。本方案照这些做。

**根因还是表面。** 根因是“一轮”在服务器上只认你发消息那一次运行：子任务交回后主对话接着跑的收件箱轮次、这些轮次里再开的子任务，都没有和这一轮连起来，所以 App 只能列出第一次运行的步骤和它直接开的子任务。本方案在服务器上把这些运行连到同一轮，App 照这个关系一次列全；不是在 App 里按时间猜哪些运行属于哪一轮。

<a id="premises"></a>

## 前提

都在 main `7d846deb` 上核过。

1. 任务列表一行对应一条带运行编号的主人消息，行上没有子任务的信息：`clients/apple/Sources/HimawariChat/TasksView.swift` 第 52 行 `store.messages(in: threadId).filter { $0.role == .owner && $0.runId != nil }`。
2. “每一轮”页的步骤只取这一轮自己那次运行：同文件 `RoundSteps.of(records: store.executions[runId] ...)`；子任务只取这次运行直接开的第一层：`packages/persistence-sqlite/src/sqlite-subthread-operations.ts` 第 1044 行 `WHERE owner_id = ? AND agent_id = ? AND opened_by_run_id = ? AND depth = 1`。
3. 子任务交回结果后，主对话另起一次收件箱运行接着做：`apps/agent-service/src/production-inbox-delivery.ts` 第 201 行 ``const runId = `run:inbox:${key}` ``。生产上 12-07 23:08 UTC 那一轮开了 4 个子任务，之后有 4 次主对话收件箱运行接结果（运维 run-timeline at=2026-12-07T22:00Z，运行 49689723764 的 `OPS_TIMELINE_WINDOW_SUBTHREADS` 和 `OPS_TIMELINE_RUN`），这 4 次在“每一轮”页里看不到。
4. 子任务页的步骤只是图标加标题，不能点开看交给工具的内容和结果：`clients/apple/Sources/HimawariChat/BackgroundWorkView.swift` `runSteps` 里是 `HStack`，没有 `NavigationLink`；而且只展开最新一次运行，更早的要点“更早一次”才展开（同文件第 458 行 `if index == 0 || openedRuns.contains(run.runId)`）。
5. 读子任务失败时 App 当成没有子任务：`clients/apple/Sources/HimawariChat/ChatStore.swift` 第 550 行 `return try? await api.taskTree(runId: runId)`，失败返回空，页面上什么都不显示，和“这一轮没开子任务”分不出来。
6. 任务列表每行的标题直接用你的原话，最多两行：`clients/apple/Sources/HimawariChat/TasksView.swift` `RoundRow` 里 `Text(words)` 加 `.lineLimit(2)`；原话长或乱时只看得到开头半句。
7. 新对话的标题已经有一条用模型总结的路：`apps/agent-service/src/production-thread-titles.ts` 用固定提示词 `thread.title`（`packages/prompt-catalog/src/background.ts` 第 3 行，“概括用户的任务或问题……最多 24 个字”）在后台单独调一次模型，记在预算账户 `thread-title` 上，失败时退回原话开头 24 个字（同文件 `openingWords`）；但它跳过主对话（`readMain(ownerId, agentId)) === threadId` 就返回），所以主对话里的每一轮没有标题。

<a id="decision"></a>

## 决定

1. **服务器把一轮的全部运行连起来。** 收件箱事件记下它涉及的子任务（新增一列，子任务交回、报进度、等同意、超预算、被停时写入）。一轮包括：你发消息那次运行；这轮开的子任务（含下面各层）引起的收件箱运行；这些收件箱运行再开的子任务，依此类推直到没有新的。`thread.task_tree` 的回答在现有子任务行之外加一个按时间排的运行列表，每项写运行编号、开始时间、是你发起的还是子任务交回后接着做的、由哪些子任务引起、这次运行开了哪些子任务；每个子任务行加上开它的运行编号。全部从数据库现读，不写死条数。
2. **“每一轮”页一页列全。** 顺序是：你说的；然后按时间每次运行一段，第一段是 Himawari 先做的每一步，之后每段标题写“收到某某子任务交回的结果后”（子任务名取它的标题），列出那次运行的每一步；哪一步开了子任务，就在那一步下面缩进列出开的子任务，一行写名字、状态、做了几步，点进去是子任务页。树的关系用连线画出：从开子任务的那一步的图标往下一条竖线，分出横线连到每个子任务。每一步左边是 Himawari 给那一步选的图标（现有图标库，和步骤详情页一样）；子任务行用新加的“子任务”图标（Tabler 图标库的 subtask，和现有图标同一套细线风格），在做的是主题金色，其余是正文色；“收到某某子任务交回的结果后”的标题前加现有的“返回”箭头图标（arrow-back-up）。Himawari 思考、想办法的步骤（模型选的 bulb）和对话里“在想”那一行（`ProcessRowView.swift` 里 `ProcessLineLabel(icon: .bulb` ），图标一律换成新加的“思考”图标：一条从里往外绕两圈的螺旋线（Andy 12-16 从 20 个候选里选的 I2，候选页 <https://claude.ai/artifact/J5frLB1SR2r9XooZiCYAYK>，和图标库同一套 1.5 粗细的细线），“在想”时整个图标慢慢旋转（开了“减少动态效果”就不转）；不再用灯泡，也不用大脑。每一步都能点开看交给工具的内容和得到的结果（现有的步骤详情页）。
3. **子任务页列出每一步。** 子任务所有运行的步骤都直接列出，按时间从早到晚，不再只展开最新一次；每一步都能点开看详情；它下面再开的子任务同样缩进、用连线列在开它的那一步下面，点进去是同样的页面，一层层往下。页面顶上用一行小字写它在树里的位置，从“主对话”开始，例如“主对话 › 查第一家 › 核对步行时间”。原有的计划、往来保留。
4. **任务列表标出分了几个子任务。** 一轮开过子任务的，在时间后面写“分了 N 个子任务”，N 从服务器现读；没开过的不写。
5. **读不到就照实说。** 子任务读失败时，在原位置写“暂时读不到这一轮的子任务”和“重试”，不再当成没有。
6. **任务列表的标题由模型总结。** 主对话每一轮你发出消息后，服务器复用上面那条新对话标题的路（同一个提示词、同一个解析、同一个后台预算账户、同样失败时退回原话开头），给这一轮单独生成一个 24 字以内的标题，存进新表（一轮一行，记运行编号和标题），和这一轮的消息一起发给 App。任务列表每行显示这个标题；标题还没生成好时先显示原话开头。点进去，“你说的”仍然是完整原话。已有的各轮上线后补生成一次。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/integration/subthreads.test.ts`「[ADR-0337] lists every main conversation run of one round: the owner's run, the run that took a subthread's result, and the subthread that run opened」 | |
| 2 | 已做 | `clients/apple/App/UITests/EndToEndTests.swift`「testARoundThatSplitOffASubtaskShowsItUnderItsStepAndOpensItsOwnPage」；`clients/apple/Tests/HimawariCoreTests/BackgroundWorkTests.swift`「placesEachSubthreadUnderTheStepThatOpenedItAndNothingElse」；`packages/gateway-contracts/test/process-step.contract.test.ts`「gives subtasks their own icon and never the puzzle or a bare dot」 | |
| 3 | 已做 | `clients/apple/App/UITests/EndToEndTests.swift`「testARoundThatSplitOffASubtaskShowsItUnderItsStepAndOpensItsOwnPage」；`clients/apple/App/UITests/BackgroundWorkTests.swift`「testEverySubthreadInBackgroundWorkOpensAPageYouCanGoBackFrom」 | |
| 4 | 已做 | `clients/apple/Tests/HimawariCoreTests/BackgroundWorkTests.swift`「readsRoundTitlesAndSubthreadCounts」；`test/integration/subthreads.test.ts`「[ADR-0337] titles every main conversation round with the model, earlier rounds included, and counts each round's subthreads」 | |
| 5 | 没做 | 代码已做：读不到子任务时照实说、能重试（`clients/apple/Sources/HimawariChat/ChatStore.swift` 的 `loadTaskTree`）。差：证明它的测试已写好，但苹果测试要占一台 Mac，随下一个改 App 的 PR 一起放进来。2026-12-28 核对：测试还没放进来，没编译过 | 2027-01-31 |
| 6 | 已做 | `test/integration/subthreads.test.ts`「[ADR-0337] titles every main conversation round with the model, earlier rounds included, and counts each round's subthreads」；`test/integration/subthreads.test.ts`「[ADR-0337] REVERSE: a failed model call leaves every round untitled for the next try, an unusable answer falls back to the opening words, and a round started by a subthread's result gets no title」 | |

<a id="delivery-order"></a>

## 上线顺序

1. 服务器：收件箱事件记子任务的迁移、每轮标题的新表和生成（复用 `production-thread-titles.ts`，测试断言主对话的一轮有标题、模型失败时退回原话开头）、`thread.task_tree` 回答加运行列表和开它的运行编号、主对话运行摘要加子任务个数；集成测试用 12-07 那种形状（一轮开 4 个、交回后 4 次收件箱运行、其中一次再开一个）断言全部列出。
2. App：任务列表、“每一轮”页、子任务页照决定 2 到 6 改；iPhone 端到端测试点进一轮、看到收件箱那几段和子任务、点进子任务再点进一步看到详情；反向：没开子任务的一轮列表上不写“分了”、页面上没有子任务和收件箱段。
3. 两步各一个 PR，测试过了按规则合并、上线，截图给 Andy 验收。

<a id="options"></a>

## 放弃的做法

- **App 按时间把这一轮之后、下一条消息之前的运行都算进来**：子任务可能几小时后才交回，中间你已经交代了别的事，按时间会把别的事的运行算进来，或者把晚到的结果漏掉。
- **把子任务的步骤全部摊平进主对话的步骤列表**：几个子任务同时做，步骤交错，分不出哪一步是谁做的；Claude Code 也是一行委派、点进去再看。
- **任务列表在 App 里截原话前几个字**：就是现在的做法，原话长或乱时前几个字说不清是什么事。
- **让主模型回答时顺便起标题**：要改主对话的提示词，冻结的提示词前缀换代、缓存失效，而且每一轮的回答都多出一段输出；单独的后台小调用更便宜，也已有现成的路。
- **只在 App 里把子任务页的步骤改成能点开**：收件箱那几次运行还是看不到，只修了一半。

<a id="consequences"></a>

## 后果

- 加一个迁移（`npm run migration:new` 取号），给收件箱事件加子任务一列；旧事件这一列为空，旧的几轮只能列出第一次运行和它直接开的子任务，生产上受影响的只有 12-05 到 12-08 的几轮。
- 主对话每一轮多一次后台模型调用（输入是你这句话，输出 24 字以内），记在 `thread-title` 账户；上线时给已有的约 255 轮补生成一次。
- 实现时改了一处做法（2026-12-17）：主对话各轮的标题（新轮和补旧轮）不再借触发它的那一轮的执行权和 `thread-title` 账户，而是由服务器上一个单独的后台任务（`ProductionRoundTitles`，按记忆后台同样的方式定时检查、每轮结束和开机时唤醒）生成，记在每个主对话自己的 `round-titles` 预算账户。原因：`thread-title` 账户绑在触发那一轮的执行权上，外来事件轮约 5 秒就结束，之后补旧轮的调用全被拒（“Run execution lease is not held”），12-17 生产读回 267 轮只有 1 轮有标题。模型调用失败时这一轮先不存标题（App 照旧显示原话开头），后台从 1 分钟起翻倍、最长 1 小时后重试；模型回答格式不合格时存原话开头。
- [ADR 0320](0320-subthreads-form-a-task-tree-that-stops-together.md) 决定 8 里“任务列表；点开看子线程和孙线程”由本 ADR 细化，那一句改成指向本 ADR。
- 改动涉及 `ci/core-areas.json` 列出的核心目录，PR 写“安全依据”并点名会跑的测试。
