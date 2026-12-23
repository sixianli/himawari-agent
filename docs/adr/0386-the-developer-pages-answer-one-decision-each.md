---
status: active
document_type: adr
decision_status: accepted
approved_version: "b97ba1b52865"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgr6C5aQT9AZdpy3t98r4pmkV"
approved_at: "2026-12-22T06:20:25Z"
approved_choice: "同意，照这版做"
implementation: in_progress
supersedes: ""
superseded_by: ""
amends: "docs/adr/0327-a-developer-entry-in-the-apps-for-the-operator.md"
date: "2026-12-22"
covers: "apps/agent-service/src/developer-screens/home.ts, apps/agent-service/src/developer-screens/money.ts, apps/agent-service/src/developer-screens/proactive.ts, apps/agent-service/src/developer-screens/errands.ts, apps/agent-service/src/developer-screens/jobs.ts, apps/agent-service/src/developer-screens/judge.ts, apps/agent-service/src/developer-screens/run.ts, packages/gateway-contracts/src/developer-screens.ts, packages/persistence-sqlite/src/sqlite-developer-metrics-operations.ts"
verified_at: "aa96d6e6"
---

# ADR 0386：开发者页一页只帮你做一个决定，第一句先说好坏

<a id="contents"></a>

## 阅读导航

- [两个问题的回答](#answers)
- [前提](#premises)
- [根因：上一轮为什么还是难用](#root-cause)
- [决定](#decision)
- [每一页](#pages)
- [那三页原来的每个数去哪了](#old-numbers)
- [2026-12-09 定的，哪些照旧](#kept)
- [实现对照](#implementation)
- [放弃的做法](#options)
- [后果](#consequences)

“开发者页”指 App 里只给运营者看的那一组页面（ADR 0327）。“一轮”指 Himawari 处理一件事的全过程：你说一句话是一轮，它自己处理一封新邮件也是一轮。可点原型：<https://claude.ai/artifact/2bfEjUubvHmTmBCSjxB5gX>。

<a id="answers"></a>

## 两个问题的回答

**大厂遇到同样情况怎么做、用户看到什么。** Langfuse（一个看模型应用运行情况的开源工具）给的现成图按花费、快慢、用量分，不按产品的功能模块分（[Custom Dashboards](https://langfuse.com/docs/metrics/features/custom-dashboards)）；点开一轮，最突出的是选中那一步的输入和输出，原话“Focus on the input, output, and metadata of the observation you are debugging”（[2026-11-20 更新](https://langfuse.com/changelog/2026-11-20-redesigned-trace-view)）。LangSmith（同类产品）的现成看板分成轮次、模型调用、花费、工具、评分几块（[Dashboards](https://docs.langchain.com/langsmith/dashboards)）。苹果在 WWDC22 讲图表时，做法是图旁边用一句话说出图的内容，上层放小图，点开才是大图（[Design app experiences with charts](https://developer.apple.com/videos/play/wwdc2022/110342/)）。这几家的页面都不替人下“好还是坏”的结论，这一句是我们自己加的，因为看这些页的只有一个人，他要的就是结论。

**这是根因还是表面。** 根因。这次改的是按什么分页、一个数凭什么留下、0 该怎么读，不是把现有的页换个样子。

<a id="premises"></a>

## 前提

1. Andy 2026-12-22 语音原话：“主动这个页面感觉没啥屌用，然后接应用办事这这个页面也没有能帮到我的数据。然后长期记忆这里，……能帮到我吧，但是不多。然后花费这里搞那么多文字，看起来非常累。为什么不搞搞那种统计图形呢？”“你这些 UI 的设计也很 low”。
2. Andy 同日语音原话：“每一轮发给模型的模型的上下文，我都要能看到”“我要在 APP 的哪里看到呢？”这份内容现在已经有，但排在一轮详情页的最底下：`apps/agent-service/src/developer-screens/run.ts` 的 `runScreen` 和 `contextBlock`。
3. Andy 同日看过上一稿（写的是删掉主动、接应用办事、拆任务三页）后的原话：“你认真评估一下那三项是不是一定要删掉？现在是因为没有数据，不是说它没有用”。
4. `.claude/rules/owner-standing-rules.md`“界面上的数字和验收”一节：“界面给 Andy 看的每个数字和判断词都要有可验证的定义和门槛，没有就不显示。”
5. 写这份方案时，页面清单是 `packages/gateway-contracts/src/developer-screens.ts` 第 16 行的 `DEVELOPER_SCREENS`，共 26 项；功能模块页在[当时的 `features.ts`](https://github.com/sixianli/himawari-agent/blob/aa96d6e6/apps/agent-service/src/developer-screens/features.ts)，编码时已删。
6. 服务器按页算好内容，App 只按块显示；判断好坏的程序因此只写在服务器一处。来源：`apps/agent-service/src/production-developer-control.ts` 第 105 行起的页面表。
7. **“主动”页数错了东西。** 它只数编号以 `proposal:p-` 开头的记录（带选项按钮的提案）和条件触发的任务，来源 `packages/persistence-sqlite/src/sqlite-developer-metrics-operations.ts` 第 412 行。每件事处理完说没说话，记在 `inbox_events` 表的 `outcome`；自己定的回顾记在 `main_thread_reviews` 表；这两处它都没读。生产上 12 月 15 日到 21 日它看了 75 件事，开口 13 次，页面显示 0。
8. **“接应用办事”页也数错了东西。** “你拒绝的批准”读 `approval_requests` 表（同上第 378 行），表里混着系统按已有规则自动放行的记录（`owner-policy-authorization.ts` 写入）；“工具调用失败率”把搜网页、跑命令也算进去。真正替人做过的事记在 `action_ledger` 表，每件有做成没有、凭什么做的（`basis`，`approved` 是当面问过并同意的）。生产上 12 月 4 日到 21 日做成 21 件，当面问过 5 次、都同意，页面显示“0/110”。另有 2 次撤回没撤成。
9. **“拆任务”页数的是对的，确实没有。** 生产上一共拆过 11 件，12 月 8 日以后没有。ADR 0369 决定 1 定了以后语音交代的事、浏览器办事、做项目、技能试跑、到点自己做的事都走这一套，所以这页以后会是所有长活的去处。
10. 花费的数用的是 `coalesce(actual_cost_micros, estimated_cost_micros)`：有实际花费用实际的，没有就用事先估的上限。来源：`packages/persistence-sqlite/src/sqlite-developer-metrics-operations.ts` 第 573 行，查询不分调用状态。生产数据里，模型连不上那两天的大量失败调用因此按上限算成了花掉的钱。模型商到底收没收，未核实。
11. 生产数据（读到 2026-12-22 早上）：之前 7 天里，不用工具的轮次 94% 在 10 秒内开口，用工具的只有 27%；最贵的 7 轮全都在中途压缩了以前的对话。只看同一个模型，用工具的轮次 10 秒内开口的，12 月 14 日到 17 日是 24 轮里 13 轮，18 日到 21 日是 30 轮里 5 轮。变慢的主要是每次等模型开口（约 1.7 秒变成约 3.6 秒），对不上任何一次上线；慢在模型商那边是推断。
12. 评测（固定考题）现有 27 套，在生产机上有成绩的只有 2 套。来源：`evals/` 目录和生产机的成绩记录。
13. 共用的页面样式已由 ADR 0385（PR 1569）定下，Andy 2026-12-22 同意，底色、行高和间距只由共用的页面组件给。

<a id="root-cause"></a>

## 根因：上一轮为什么还是难用

1. **先看系统有哪些模块能数什么，没先问打开这页要定什么。** 所以数错了也没人发现：主动页的 0 其实是 13 次，办事页的 110 次“批准”里当面问过的只有 5 次。
2. **数字没有结论，0 尤其没有。** “通过”“5%”“0/110”都没说是好是坏。同样是 0，有的是没事发生，有的是断了，页面不区分。
3. **先列字，后看图。** 花费页把每个模型、每类轮次写成一行行字，最该看的“钱去哪了”反而要自己拼。
4. **最常查的东西埋得最深。** 发给模型的全文在一轮详情页的最底下。

<a id="decision"></a>

## 决定

**一页一个决定**

1. **每一页写明打开它要定什么。** 一个数对不上任何决定就删掉；一页现在没有数据，不是删它的理由。留下十一种页：首页、主动、接应用办事、后台的活、花费、快不快、出错、记忆找得对不对、每一轮、改动有没有让它变差、重算以前的内容（缓存）。App、服务器、模型服务三样保留现有的图，合成首页的一行。
2. **“主动”用来定它太吵还是太闷。** 列每天看了几件事、开口几次；开口是因为什么（来了邮件、你定的事到点、条件满足、自己回顾、撤回说明）；开口后 1 小时内你接着说了话的有几次，只写时间上的先后，不写成“采纳”；自己回顾几次、下一次定在什么时候；没处理成的事。带选项的提案另有采纳、没理、拒绝，在那一次开口里看。
3. **“接应用办事”用来定哪类事老办不成要修、哪类事每次问都同意可以不问。** 一类事一行：做成几件、没做成几件、当面问过几次和同意几次、撤回几次和没撤成几次。系统自动放行的不算“问过你”，搜网页和跑命令不算“替你办事”。另有一行写接着的应用是否正常。页面只摆事实，不写“建议以后不问”。
4. **“拆任务”改名“后台的活”，用来定哪件要你接手、花的时间和钱值不值。** 一件一行：什么活、做完没有、停在哪、用了多久、花了多少。所有走 ADR 0369 那一套的长活都在这里。
5. **0 分三种写法，页面自己说清是哪一种：**
   - 没有事，正常：写“7 天没有，这是正常的”，加上凭什么说正常（没有卡住的、接着的应用都在）和上一次是什么时候。
   - 该有却没有：写成坏或“要看一眼”，并上首页。哪些算，见第 15 条。
   - 数据太少：写“还看不出来”，不给好坏。
6. **“长期记忆”只留考题里哪些没找对。** 三类题分开写，点进去是没答对的那几道原题。撤回的记忆改动、整理时跳过的消息，有了才在首页出现。
7. **评测只列在生产上有成绩的。** 用日常用语的标题，不显示内部代号；检查评分程序自己的那套和已经删掉的 Jarvis Test 不列；连着几次成绩一样的合成一行。没有标题的评测不显示代号，由检查拦下来补标题。

**先说好坏，再给证据**

8. **每一页第一块是一句结论**，加一行依据。这句话由服务器按第 15 条的门槛从真数算出来，三种样子：好、坏、说不准。它改动 2026-12-09 定的“页面里不放说明文字”：结论放，说明照旧不放。首页第一块是“几件要看”，把各页标坏和“要看一眼”的列出来，没有就写都正常。
9. **花费改成图：** 每天的柱子分成回你的话、自己跑的、整理记忆三段，点一天，下面跟着换成那天；另一档是本月累计、月底预计和上限。下面是最贵的几轮，点进去就是那一轮。token 数和按模型的长列表不放在这一页。
10. **没有收到用量回执的花费单独一行，写“没确认花没花”，不算进已花的钱。** 查询按调用状态分开，不再把估的上限当实际花费。预算闸门仍按原来的上限算，不变松。
11. **改动页只说从哪天起变了、慢在哪一段，不猜是哪次改动。** 分段是等模型、中途整理以前的对话、用工具三样，前后各写多少秒。那天上线了哪些改动列在下面；对不上任何一次上线时直接这么写。

**每一轮**

12. **标题写这一轮在处理什么**（已在 I-261222-j1sd 修好）。回你的话用气泡图标，自己跑的用闪电图标，可以只看其中一种，也可以只看你叫停或拒绝的。
13. **发给模型的内容放到两处看得见的地方：** 首页单独一行，打开最近一轮；每一轮的最上面，和“过程”并排。里面按工具定义、系统提示、以前对话的摘要、以前的对话、这一轮附的资料、这一轮的事分块，每块点开是那一次真正发出去的原文。原文留 30 天，密码和密钥照旧不出现。
14. **时间范围收成右上角一个按钮**，五个选项都在：1 小时、24 小时、7 天、30 天、自定义。选了以后所有页一起换。接应用办事默认看 30 天，因为一周常常只有几件。

**好坏怎么判**

15. 门槛都放在服务器的运行配置里，不写死在 App：
   - **数据够不够：** 少于 20 轮写“还看不出来”。20 轮时一轮就占 5 个百分点，再少，多一轮少一轮就会翻。满 20 轮，但把偶然的上下浮动算进去（95% 的范围）仍跨着目标，也写“还看不出来”。
   - **快：** 目标是你的话里 90% 在 10 秒内开口（2026-12-09 定）。95% 的范围整个低于目标才标坏。
   - **变了没有：** 和前一段比，差得大到偶然碰上的可能不足 5%，才说变好或变差，否则写“看不出变化”。找“从哪天起”时，把试过的天数也算进去（每天各比一次，门槛除以天数）。
   - **主动，标坏：** 有事没处理成；没有定下一次回顾（它每次回顾完要自己定下一次，断了就再也不看）；它自己承认漏说了。
   - **主动，“要看一眼”：** 整整一天没有一件事叫它看。12 月 6 日以来 17 天没有一天是空的，更早的 3 日和 5 日空过，原因没查，所以不直接标坏。
   - **主动，“要看一眼”：** 连着 5 次回顾一次没开口。不说也可能是对的，所以不标坏；假如次次都有该说的、它说出一半，连着 5 次不说的可能只有 3%。
   - **接应用办事，标坏：** 应用要重新授权；同一类事 7 天里 2 次没办成或没撤成。两次算重复，和 `scripts/check-incident-gates.mjs` 的 `REPEAT_LIMIT` 同一条线。
   - **后台的活，标坏：** 有活停在半路；有一轮因为时间太长被掐断。ADR 0369 的转后台上线后再加一条：超过它配置的时间却没转后台，读同一个配置值。
   - **出错：** 有一轮失败就标坏；工具没办成只列出来。
   - **花费：** 预计月底超过每天预算乘以当月天数，标坏。预计按最近 7 天的平均算，不满 7 天不预计。和前一段比只写多了少了多少，不评好坏。
   - **记忆：** 同一套题里有新答错的，标坏；没有新答错但有没答对的，标说不准。
   - **缓存：** 命中不到 85%，或本该命中的没命中，标坏（2026-12-09 定）。

**门槛（检查）**

16. 每一页的服务器测试都检查第一块是不是结论，并各有三个输入：该标坏的标坏，不该标坏的不标，数据不够的写“还看不出来”。主动、接应用办事、后台的活三页再各加一对 0：正常的 0 不标坏，断了的 0 标坏并上首页。另有一条检查拦下显示内部代号的标题，和点得动却只会打开空列表的行。
17. 主动和接应用办事两页编码后，先拿生产上 12 月 15 日到 21 日核对：看了 75 件、开口 13 次、当面问过的次数和 `action_ledger` 一致。对不上先查原因，不上线。

<a id="pages"></a>

## 每一页

| 哪一页 | 打开它是为了定 | 从现在哪几页来 |
| --- | --- | --- |
| 首页 | 有没有事要我管 | 开发者首页 |
| 主动 | 它太吵还是太闷，要不要管 | 主动 |
| 接应用办事 | 哪类事老办不成要修，哪类可以不再问 | 接应用办事 |
| 后台的活 | 哪件要我接手，花的时间和钱值不值 | 拆任务 |
| 花费 | 钱去哪了，要不要关掉什么 | 花费 |
| 快不快 | 先修哪一段 | 首字时间 |
| 出错 | 坏的是哪个，是不是同一个原因 | 失败、工具、你叫停或拒绝 |
| 记忆找得对不对 | 哪类问题它会漏 | 长期记忆、评测 |
| 每一轮 | 这一轮怎么了，发给模型的是什么 | 所有轮次、这一轮、发给模型的内容 |
| 改动有没有让它变差 | 哪天上线后变差了，要不要退回 | 版本、上线记录 |
| 重算以前的内容 | 白花的钱从哪来 | 缓存 |

入口不变：总页的“开发者”，紧挨着“设置”（ADR 0385 决定 4）。十一种页都从首页一下点到，只有“重算以前的内容”从首页的提示或花费页进去。

<a id="old-numbers"></a>

## 那三页原来的每个数去哪了

| 原来的数 | 怎么处理 |
| --- | --- |
| 主动：发出的提案 | 并进“开口几次”，带不带选项都算 |
| 主动：采纳、没理、拒绝 | 只有带选项的提案才有，在那一次开口里看；汇总换成“1 小时内你接着说了话” |
| 主动：条件满足、触发了的任务 | 并进“开口是因为什么” |
| 接应用办事：工具调用失败率 | 搬到“出错”，按工具和哪一轮列 |
| 接应用办事：你拒绝的批准 | 留下，只算当面问过的，写在每类事下面 |
| 接应用办事：做完又撤回 | 留下，多分出“没撤成” |
| 接应用办事：要重新授权的连接 | 留下，一出现就上首页 |
| 拆任务：拆了子任务的轮次 | 换成一件件列出来 |
| 拆任务：失败、卡住 | 合成“停在半路”，留在“后台的活”，上首页 |
| 拆任务：你停掉的 | 留下，写在那一件上 |
| 三页各自的评测 | 照决定 7，在生产上有成绩才显示 |

<a id="kept"></a>

## 2026-12-09 定的，哪些照旧

照旧：红色只标问题；一件事只在一个地方；每一行点进去就是那几次本身；比例不用柱子画；不写凭空想的建议；缓存两条红线都留；发给模型的内容照 Claude Code 的样子列；本月花费画累计、预计和上限。

改掉：第一块加一句结论（决定 5）；每页一整行的时间范围收成一个按钮（决定 11）。

<a id="implementation"></a>

## 实现对照

服务器和 App 一起合（[PR 1606](https://github.com/sixianli/himawari-agent/pull/1606)）；上线并在生产上读回后，本文状态改成已完成。

| 决定 | 代码 | 测试 |
| --- | --- | --- |
| 1、8：十一种页，第一块是结论 | `apps/agent-service/src/production-developer-control.ts` 的页面表、`apps/agent-service/src/developer-screens/say.ts` | `apps/agent-service/test/developer-pages.unit.test.ts` |
| 2、5：主动，三种 0 | `apps/agent-service/src/developer-screens/proactive.ts`、`apps/agent-service/src/developer-screens/wakes.ts` | `apps/agent-service/test/developer-pages.unit.test.ts`、`apps/agent-service/test/developer-screens-gate.unit.test.ts` |
| 3：接应用办事 | `apps/agent-service/src/developer-screens/errands.ts` | `apps/agent-service/test/developer-pages.unit.test.ts` |
| 4：后台的活 | `apps/agent-service/src/developer-screens/jobs.ts` | `apps/agent-service/test/developer-pages.unit.test.ts` |
| 6、7：记忆和评测 | `apps/agent-service/src/developer-screens/evals.ts`、`scripts/memory-retrieval-eval/result.mjs` | `apps/agent-service/test/developer-pages.unit.test.ts`、`test/tooling/memory-retrieval-result.test.mjs` |
| 9、10：花费，没确认的单独一行 | `apps/agent-service/src/developer-screens/money.ts`、`packages/persistence-sqlite/src/sqlite-developer-metrics-operations.ts` | `packages/persistence-sqlite/test/developer-metrics.unit.test.ts` |
| 11：从哪天起变了 | `apps/agent-service/src/developer-screens/changes.ts`、`apps/agent-service/src/developer-screens/judge.ts` | `apps/agent-service/test/developer-judge.unit.test.ts` |
| 12、13：每一轮和发给模型的内容 | `apps/agent-service/src/developer-screens/run.ts`、`apps/agent-service/src/developer-screens/run-titles.ts` | `apps/agent-service/test/developer-run-screens.unit.test.ts`、`apps/agent-service/test/developer-run-titles.unit.test.ts` |
| “出错”页：工具没办成按工具、按错误码列，动手后出错和没动手就被拦下分开数 | `apps/agent-service/src/developer-screens/failed.ts`、`apps/agent-service/src/developer-screens/tool-errors.ts` | `apps/agent-service/test/developer-pages.unit.test.ts`、`apps/agent-service/test/developer-cost-screens.unit.test.ts` |
| App 怎么画：结论、小图、能点的柱子、右上角的时间按钮 | `clients/apple/Sources/HimawariManage/Developer/DeveloperPage.swift`、`clients/apple/Sources/HimawariManage/Developer/DeveloperSummaries.swift` | `clients/apple/Tests/HimawariManageTests/DeveloperStoreTests.swift`、`clients/apple/App/UITests/SettingsPagesTests.swift`、`test/tooling/developer-demo-contract.test.ts` |
| 15：门槛在运行配置里 | `packages/application/src/ports/configuration.ts`、`packages/platform-node/src/strict-configuration.ts` | `packages/platform-node/test/startup-configuration.unit.test.ts` |

决定 15 里“有一轮因为时间太长被掐断”，页面写成“一步卡住被打断”：[ADR 0369](0369-long-jobs-move-to-one-background-layer-with-the-whole-conversation.md) 决定 5 上线后，一轮不再因为总时间长被停，同一个错误码只在某一步超过时限、又没有任何动静时才出现。标坏的条件没变。

决定 17 的核对做于 2026-12-23，用生产 12 月 15 日到 21 日的原始记录（运维命令 `developer-facts`，[运行 51105590981](https://github.com/sixianli/himawari-agent/actions/runs/51105590981)）。开口 13 次、当面问过 5 次、做成 21 件、撤回没撤成 2 次都一致。“看了”页面算出 74 件，不是 75：12 月 17 日有一个定时任务在后台子对话里自己跑，方案把它那一轮和结果交回主对话的那一轮各数了一次，页面只数主对话看的那一次。

<a id="options"></a>

## 放弃的做法

- **删掉主动、接应用办事、拆任务三页（上一稿的写法）。** 理由曾是“平时全是 0”。查下来前两页的 0 是数错了东西，后一页是还没用上；删掉以后，它太闷、撤回没撤成、长活停在半路都没有地方看。
- **原样保留，只换成图。** 数还是错的，0 还是不知道该怎么读。
- **让模型写那句结论。** 每次打开都要花钱，同样的数可能说出两种话，也没法用测试核对。
- **自动指出是哪次改动让它变慢。** 一天常有十几次上线，数据只够说到哪一天；猜错会让人退回无辜的改动。
- **给每种后台事件另存一份标题。** 要加列、补旧数据，还会和原消息对不上。

<a id="consequences"></a>

## 后果

- “漏说了”只有它自己承认的才记得到，会少记，所以“漏说 0 次”不显示成好消息。
- 后台的活在 ADR 0369 上线前多半是空的，页面照决定 5 写“这是正常的”。
- 花费页的本月总数会变：没确认的钱单独列，会变小；2026-12-17 起记账把留 1 小时的缓存写入按便宜的价算（I-261222-6aim，修复还没合并），修好后以后的数会变大。原型里的金额是修复前的，偏低。
- 编码分四步，等 ADR 0385 的共用页面组件合进 main 再接：先服务器的结论、门槛和花费分开；再首页、主动、接应用办事、后台的活；再花费、快不快、出错；再每一轮、记忆、改动。每步附模拟器截图做正向和反向验收。
- PR 1511 把“工具定义”分成常驻和按需加载两部分，它的分法照用，放进“发给模型的内容”那一页。
- 不花钱：全部用已经记下的数据，不调模型。
