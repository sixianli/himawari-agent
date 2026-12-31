---
status: active
document_type: adr
decision_status: accepted
approved_version: "4bc9331bb797"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgr7Y2T1E9g8N3HxVUnN2Da15"
approved_at: "2026-12-23T08:13:51Z"
approved_choice: "同意，考完再换"
implementation: in_progress
supersedes: ""
superseded_by: ""
amends: ""
date: "2026-12-23"
covers: "apps/agent-service/src/production-run-composition.ts, apps/agent-service/src/production-model-composition.ts, apps/agent-service/src/production-model-connections.ts, packages/runtime-pi/src/configured-model-binding.ts, clients/apple/Sources/HimawariManage/Settings/PersonalPages.swift"
verified_at: "776cecbc"
---

# ADR 0396：主对话固定用考得最好的模型，只拿一份材料就能做的活才按活选模型

决定 5 里做判断的 Jev（专做选择题的小模型）不再经过 Vercel，改用 OpenCode Go 套餐里的 1.16 版，见 [ADR 0403](0403-judgments-leave-vercel-and-use-the-claude-plan.md)（2026-12-24 Andy 同意）。

<a id="contents"></a>

## 阅读导航

- [一句话和一张图](#ask)
- [两个问题的回答](#answers)
- [前提](#premises)
- [根因](#root-cause)
- [算账](#money)
- [决定](#decision)
- [实现对照](#implementation-map)
- [怎么算做成](#acceptance)
- [放弃的做法](#options)
- [后果](#consequences)

<a id="ask"></a>

## 一句话和一张图

要你定的：同不同意这样分，并在套餐送的额度里先花最多 25 美元考一次，考完才换模型。

```mermaid
flowchart TD
  A["来了一件活"] --> B{"要不要接着主对话的历史做"}
  B -->|"要：回你的话、后台自己跑的事、整理旧对话"| C["同一个模型，中途不换<br/>用考得最好、额度也够的那个"]
  C --> D["难的那句自动多想一档<br/>不丢缓存，不用多等"]
  B -->|"不要：起标题、整理记忆、验收、分头查资料"| E["按活选模型<br/>先比成绩，再比快慢，最后比花费"]
  E --> F{"程序检查交回来的东西"}
  F -->|"合格"| G["收下"]
  F -->|"不合格"| H["换主对话的模型重做一次"]
```

图解和可点原型：<https://claude.ai/artifact/TecLJbn2GEeui2xfTQNrtC>。

“缓存”指模型商替我们暂存已经读过的历史，再读一遍只收很少的钱。“想多深”指模型开口前思考的档位，从低到高有几档。“考试”指仓库里的固定评测题。token 是模型计费的字数单位。

<a id="answers"></a>

## 两个问题的回答

**大厂遇到同样情况怎么做、用户看到什么。**

- ChatGPT：自动变的是想多深，用户在输入框里仍看得到、改得了。2026-09-14 它给付费用户停掉过自动切换，2026-12-14 又放回来，原话“For more complex tasks, ChatGPT can automatically switch from Instant to higher reasoning”（[更新记录](https://help.openai.com/en/articles/6825453-chatgpt-release-notes)）。
- Claude Code：主对话用一个模型，不按每句话换；读网页这种活另交给小模型 Haiku，原话“a separate model call reads the page and returns an answer”（[工具说明](https://code.claude.com/docs/en/tools-reference)）。
- Anthropic 给开发者的建议：量大又检查得了的活先试 Haiku；质量不够先把想多深调回去，还不够再换高一级的模型（[选模型指南](https://platform.claude.com/docs/en/about-claude/models/optimizing-for-cost-and-intelligence)）。

**这是根因还是表面。** 根因。现在没有任何地方按活选模型，这次补上的是“每种活要什么、凭成绩挑谁”这一层，不是把某几处的模型名换掉。

<a id="premises"></a>

## 前提

1. 你 2026-12-23 的原话：“一些简单的工作用便宜的性价比高的模型，主会话这种需要规划能力或者需要很高智能的地方就用比较聪明的模型”。
2. [产品愿景](../product-vision.md)“无所不能”一节：“更好的模型出来，当天换上”。
3. 起标题、整理记忆现在都跟着主对话用同一个模型：`apps/agent-service/src/production-run-composition.ts` 第 941 行的 `memoryBackgroundContext`，有最近一轮就用那一轮的模型，没有才用你选的模型。
4. 缓存按模型分开，换模型要把历史全部重读一遍；逐条消息改想多深则不用，原话“so the cached prefix still matches”（[逐条改想多深](https://platform.claude.com/docs/en/build-with-claude/effort-per-message)）。我们现在没打开这一项：`packages/runtime-pi/src/configured-model-binding.ts` 第 311 行起设了三项能力，没有它。Pi（我们用的 Agent 运行库）1.5.0 的模型目录里已标明 5.5 三款都支持。经 Magpie（生产上的模型网关）是否原样送到，未实测。
5. 价格，每百万 token 依次是输入、写缓存（留 1 小时）、读缓存、输出：Opus 5.6 是 4、8、0.20、20 美元；Sonnet 5.6 是 2、4、0.10、10 美元；Haiku 5.5 是 0.10、0.20、0.01、0.50 美元，一次超过 10 万 token 整次贵 5 倍（[价格页](https://platform.claude.com/docs/en/about-claude/pricing)）。5.5 的 Opus 和 Sonnet 同价。
6. Opus 5.6 和 Sonnet 5.6 于 2026-12-21 发布，思考关不掉（[迁移指南](https://platform.claude.com/docs/en/about-claude/models/migration-guide)）。我们的起标题和整理记忆写死了关思考（`apps/agent-service/src/production-model-composition.ts` 第 673 行、`apps/agent-service/src/service-main.ts` 第 4275 行），官方接口收到会拒绝。5.5 的 Sonnet 也不收这种写法，但经 Magpie 实测能通过，应是网关替我们改写了；5.6 上会不会改写，未实测。Pi 从 1.11.0 起才有这两款，我们用的是 1.5.0。生产上 Magpie 的目录里现在也只有 5.5 的 Haiku、Sonnet、Opus，没有 5.6（[2026-12-23 的探测](https://github.com/sixianli/himawari-agent/actions/runs/51282003732)），准备阶段要先让它认得。
7. 生产用量（只读查询，[2026-12-23 的运行](https://github.com/sixianli/himawari-agent/actions/runs/51228741906)）：近 7 天主对话 300 次调用，每次输入的中位数约 11.5 万 token；起标题 338 次、写情景摘要 25 次、合并记忆 13 次，单次最多 1.4 万 token。
8. 官方测过“一个模型干活、难了去问更强的”：唯一常去问的那一组（Opus 5.5 问更强的 Fable 5.1）只多 1.7 分，在误差边上，花费约 2.1 倍；另一套 198 题里，Sonnet 5.5 一次都没去问 Opus 5.5（同选模型指南）。
9. 现有的长任务题分不出高下：DeepSeek Flash 这种低价模型也拿了满分（`test/fixtures/long-task-eval/questions.json`，12 次全过）。
10. 模型页现在已有一行“自动”，但它只是网关里固定的一组（`apps/agent-service/src/production-model-connections.ts` 第 274 行，凡是名字以 `group/` 开头的默认模型都这么标），不比较谁好，也不告诉你实际用的是谁。
11. 用不了的模型自动换默认模型并照实说，已由 [ADR 0363](0363-models-the-provider-refuses-are-greyed-out-with-the-reason-and-checked-again.md) 定下。决定 1 里的“分身”（带着整段聊天另开的 sub agent）不做了：[ADR 0369](0369-long-jobs-move-to-one-background-layer-with-the-whole-conversation.md) 12-23 比过以后，改成长活由主对话自己做，有别的事来时让到后台的还是原来那一轮，照决定 1 用同一个模型。

<a id="root-cause"></a>

## 根因

1. 系统只有“你选的那个模型”一个概念，所有活都跟着它，没有地方写一种活需要什么。
2. 没有能分出高下的主对话考题，所以换 Opus 值不值、想深一档值不值，现在谁也答不出来。
3. 换模型的代价取决于这件活带不带主对话的历史，不取决于这句话难不难。按难易来回换，每换一次都要把十多万 token 重读一遍。

<a id="money"></a>

## 算账

套餐每月送 200 美元额度，生产和评测共用，不滚到下月，用完 Himawari 就停答。下面按标价推算，评测按每月 50 美元算。

| 主对话用谁 | 现在的用法（续缓存修好后） | 工具改成用到才加载以后（ADR 0360） |
| --- | --- | --- |
| Sonnet | 105 加评测 50，共 155 美元，够 | 62 加评测 50，共 112 美元，够 |
| Opus | 210 加评测 50，共 260 美元，约第 23 天用完 | 124 加评测 50，共 174 美元，够，剩 26 美元 |

- 主对话多想一档：只算多写的字，每月约多 4 美元；会不会还多走几步，要考了才知道。
- 小活全换成 Haiku，每月只省约 3 美元；全换成 Opus，每月只多约 3 美元。所以小活先看谁做得好，不为省钱选。

<a id="decision"></a>

## 决定

**哪些活用同一个模型**

1. **接着主对话历史做的活全用同一个模型，中途不换。** 包括回你的话、后台自己跑的事、分身、歇下来整理旧对话、续缓存。写项目照 ADR 0366 跟主对话一样。
2. **只拿一份材料就能做的活按活选模型。** 包括起标题、摘记忆、合并记忆、写情景摘要、验收、分头查资料。放行动作前的安全复核照旧，不为快慢或花费换。“是不是”“选哪个”这类小判断照旧先用 Jev（专做选择题的小模型）。

**主对话**

3. **把模型页的“自动”做成真的，并默认选中它。** 它用考试成绩最好、额度也够的那个；成绩分不出高下就用更快的。额度够不够，用过去 7 天的真实用量乘目录里的价格推到月底，和花费页的上限比。你选了具体的模型，就一直用你选的。
4. **自动换只在本来就要重读历史的时候换：** 歇下来整理旧对话时，或缓存已经过期时。你手动选的立刻换。
5. **难的那句自动多想一档。** 你的话一到，Jev 就判断这件要不要多想，和找记忆同时进行，不多等；要，就这一轮升一档，下一轮回到原来的档。Jev 没按时答，就用原来的档。这一条要过考试才上线：难题做得更好，简单的话不变慢。过不了就不做自动升档，固定用考得最好的那一档。

**按活选模型**

6. **每种活只登记它要什么，不写模型名：** 要不要用工具、材料多长、用哪套题考、有没有人在等。程序从目录里挑用得了、考过的，先比成绩，分不出再比快慢，最后比花费。还没考过的活，用主对话的模型。
7. **交回来的东西由程序检查：** 格式对不对、引用的原话在材料里找不找得到。不合格就换主对话的模型重做一次。同一种活一周内两次不合格，先退回主对话的模型，等重新考过再换。

**出了新模型**

8. **每天看一次模型目录，出了新款自动考。** 小活和主对话的题都考，花费算在每周评测预算里；考得更好才换，排不下就下周接着考。价格、长度上限、能力都从目录现读。
9. **看得见凭什么。** “自动”那一行写现在用的是谁；点进“哪种活用哪个模型”，每种活写用谁、答对几道、从哪天起。没考过就写“还没考”，不放估计的数。

**先后**

10. **先准备。** 升级 Pi；小活关不关思考按模型的能力定；打开逐条改想多深，并在生产网关上实测缓存没有丢；出 12 道难题，每道几十步、资料互相矛盾、要自己发现问题。
11. **再考，上限 25 美元，用下一个账单周期送的额度。** 主对话考五种：现在的 Sonnet 5.5 中档，Sonnet 5.6 中档和高档，Opus 5.6 低档和中档。先各考 6 道，最好的两种再考另外 6 道，约 17 美元；小活三款各考一遍，约 6 美元。到 25 美元就停，没考完的不换。
12. **最后按成绩上线，** 把成绩单给你看。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `apps/agent-service/test/production-model-composition.unit.test.ts`「[ADR-0396-D1] every run that goes on from a conversation uses one model: answers, scheduled work, outside events, subthreads and projects; REVERSE all of them follow the model the owner chose」；`apps/agent-service/test/production-cache-keepalive.unit.test.ts`「[ADR-0396-D1] shortens and warms the conversation on the model that answered in it」 | |
| 2 | 没做 | 挑法已在 main（[PR 1815](https://github.com/sixianli/himawari-agent/pull/1815)），没考过的活用主对话的模型，所以眼下没有一种活真的换了模型；差：考过再换 | 2027-01-31 |
| 3 | 已做 | `apps/agent-service/test/production-model-composition.unit.test.ts`「[ADR-0396-D3] runs “自动” on the examined model, REVERSE never touches a model the owner chose, and keeps the effort the owner set」 | |
| 4 | 已做 | `apps/agent-service/test/production-cache-keepalive.unit.test.ts`「[ADR-0396-D4] says the history is cached while a turn runs or the last request is still kept, and not after」；`apps/agent-service/test/production-cache-keepalive.unit.test.ts`「[ADR-0396-D4] when the automatic model changes after compacting, the old model's cache is not paid for again」 | |
| 5 | 没做 | “难的那句”认得准（[运行 51711921709](https://github.com/sixianli/himawari-agent/actions/runs/51711921709)：简单误判 0/180，难的认出 111/111），写在 [PR 1842](https://github.com/sixianli/himawari-agent/pull/1842)；多想一档的那句不受 ADR 0426“想满 20 秒就收住”限制（`packages/runtime-pi/test/answers-in-time.compat.test.ts`）；差：12 道难题证明多想一档真的做得更好，证明之前生产不打开 | 2027-01-31 |
| 6 | 没做 | 每种活要什么已登记，没考过的用主对话的模型（[PR 1815](https://github.com/sixianli/himawari-agent/pull/1815)）；差：真考过一次才走得到这条路，现在一种活都没有成绩 | 2027-01-31 |
| 7 | 没做 | 挑模型时照成绩退回主对话的模型已写（[PR 1815](https://github.com/sixianli/himawari-agent/pull/1815)）；差：真考过一次才走得到这条路，现在一种活都没有成绩 | 2027-01-31 |
| 8 | 没做 | 每天看目录、列出能考的新款已写（[PR 1815](https://github.com/sixianli/himawari-agent/pull/1815)）；差：真考过一次才走得到这条路，现在一种活都没有成绩。每天排考试的 `.github/workflows/model-exam-daily.yml` 和 `scripts/evals/exam-plan.mjs` 写好了，考的是套餐里生产在用的型号；套餐额度用到一半就不考 | 2027-01-31 |
| 9 | 已做 | `clients/apple/App/UITests/SettingsPagesTests.swift`「testAutomaticNamesTheModelInUseAndOnlyExaminedJobsShowAScore」；`test/integration/device-chat-models.test.ts`「写出“自动”现在真正用的是谁，考过的活带成绩，没考过的不带成绩和模型名」 | |
| 10 | 没做 | 模型运行库升好了，关不掉思考的模型用最低一档也做了（`packages/runtime-pi/test/picture-glance.compat.test.ts`「[ADR-0396] gives an eye that cannot stop thinking its least effort, and room to think before the answer」；`apps/agent-service/test/production-projects-thinking.unit.test.ts`「starts a project at the lowest level the model has when nobody chose one」）。差：逐条换想多深在 [PR 1842](https://github.com/sixianli/himawari-agent/pull/1842)；12 道难题在 `evals/hard-task/suite.json`，还没考 | 2027-01-31 |
| 11 | 没做 | 没考：Claude 送的额度 2026-12-24 用完，改考套餐里的型号；套餐每月额度 2026-12-29 用到 67%，要等 2027-01-24 重算 | 2027-01-31 |
| 12 | 没做 | 没考：Claude 送的额度 2026-12-24 用完，改考套餐里的型号；套餐每月额度 2026-12-29 用到 67%，要等 2027-01-24 重算 | 2027-01-31 |

<a id="acceptance"></a>

## 怎么算做成

- 该发生的：考题里的难题升了档；新模型考得更好时，歇下来以后换过去，页面写出从哪天起。
- 不该发生的：问时间、打招呼不升档；聊到一半不换模型；没考过的活不显示成绩；推算会超上限时不选 Opus。
- 上线后连续 3 天看：缓存命中比例不下降，简单问题第一个字的时间不变慢。变差就退回。

<a id="options"></a>

## 放弃的做法

- **按每句话的难易换模型。** 每换一次，历史按没有缓存的价重读；Sonnet 读 11.5 万 token 要 0.012 美元，换成 Opus 从头写一遍缓存要 0.92 美元，还要多等。
- **主对话用 Sonnet，难了去问 Opus。** 官方自己测的提升在误差边上，花费翻倍，还常常不去问（前提 8）。真需要更强的脑子，就让它一直在主对话里。
- **不考就直接换 Opus。** 今天的用法下约第 23 天用完额度，Himawari 会停答；换来多少提升也说不清。
- **长网页先让小模型读一遍再给主对话。** 近 30 天只有 16 轮读过网页，旧的工具结果本来就会清掉；多一次等待，还可能漏掉要紧的内容。
- **小活一律用最便宜的。** 每月只省约 3 美元，记忆记错的后果却大得多。

<a id="consequences"></a>

## 后果

- 出 12 道难题要花工夫，但以后每出一款新模型都用得上。12 道分不出很小的差别；分不出时留用更快的那个。
- 模型页的“自动”写出实际用的是谁，多一页“哪种活用哪个模型”，页面样式照 ADR 0385。
- Opus 5.6 要求模型商保留数据 30 天。Andy 的账号允不允许，未核实，准备阶段先查；不允许就不参加考试。
