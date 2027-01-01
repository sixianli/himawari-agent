---
status: active
document_type: adr
decision_status: accepted
approved_version: "527da5c2ebef"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrS9HZWzwSp48LLyyup13vy7"
approved_at: "2026-12-25T01:46:20Z"
approved_choice: "同意，照方案改"
implementation: implemented
supersedes: ""
superseded_by: ""
amends: "docs/adr/0285-one-main-thread-subthreads-and-one-inbox.md, docs/adr/0339-the-main-thread-keeps-its-prompt-cache-warm-and-sent-history-stays-put.md, docs/adr/0361-each-round-attaches-only-new-or-changed-material-and-old-recalled-conversations-shrink-at-clearing.md"
date: "2026-12-22"
covers: "packages/runtime-pi/src/compaction-prefix.ts, packages/runtime-pi/src/idle-compaction.ts, apps/agent-service/src/production-cache-keepalive.ts, packages/runtime-pi/src/tool-result-clearing.ts, packages/runtime-pi/src/tool-result-segments.ts, packages/runtime-pi/src/runtime-environment-block.ts, packages/runtime-pi/src/turn-material.ts, packages/runtime-pi/src/pi-runtime-adapter.ts"
verified_at: "c5c54404e69aa355b974b18df5ffae7e81add1a3"
---

# ADR 0387：你不在的时候整理旧对话，你等回答的时候不整理

**[ADR 0410](0410-say-first-and-never-stop-to-compact.md)（Andy 2026-12-25 同意）改了决定 1、2 的一处：** 一直在聊、没歇下来时，主对话到中途线的八成就在后台写摘要，你开口也不停，在两轮之间换上；到了中途线不再停下来压缩，只有下一次请求真的装不进模型窗口才当场压缩。歇 54 分钟就整理、两条线怎么算，都不变；子线程照旧到中途线压缩。

<a id="contents"></a>

## 阅读导航

- [要定什么](#ask)
- [两个问题的回答](#answers)
- [前提](#premises)
- [生产上的事实](#facts)
- [决定](#decision)
- [实现对照](#implementation-map)
- [几种做法比一比](#options)
- [上线顺序和验收](#delivery-order)
- [后果](#consequences)

“压缩”指对话太长时，让模型把较早的内容写成一份摘要，之后带摘要和最近的原文，不再带全文；聊天记录本身不删。“缓存”指模型服务方存下请求开头，下次开头逐字相同就便宜地读出来（每百万 token 0.1 美元），不用重写（4 美元）。“token”是模型计长度和计费的单位，一个汉字大约 1 个。

<a id="ask"></a>

## 要定什么

**换到 DeepSeek 以后，也在你歇下来约 54 分钟时整理旧对话。** 现在只有回执里写明缓存保留时间的模型（Claude）才整理，DeepSeek 不写，所以 12-24 17:16 JST 换模型以后，歇下来时一次都没整理，旧对话从约 18.6 万长到了 27.2 万；过了 30 万，就会在你等回答的时候压缩。

其余不变：聊天中途的线 30 万，歇时线 15 万，你一说话就放弃整理、先回答。这些 Andy 2026-12-22 14:48 JST 已经同意，并在 12-23 06:40 JST 上线。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。** Claude Code 有三道，都是默认打开的（<https://code.claude.com/docs/en/settings-reference>、<https://code.claude.com/docs/en/model-config>）：

- 歇下来时整理（起因见更新日志：“a 200K+ token conversation left idle for about 54 minutes is compacted before its one-hour prompt cache expires”，<https://code.claude.com/docs/en/changelog>）：“Idle compaction compacts a long conversation that you've stepped away from. Your next message then sends a summary instead of the whole conversation.” 条件是用 1 小时缓存、大小到 20 万（最低可设 10 万）、离上次请求约一小时，提示语是“Compacted while idle, before the prompt cache expired”。走别家网关时，也要开着 1 小时缓存才做（“on Bedrock, Vertex, Foundry and LLM gateways once the one-hour prompt cache is on”）。
- 提前在后台写好摘要：“so that you wait less when automatic compaction runs”。
- 聊天中途的线：100 万窗口的模型（含 Sonnet 5 以后）默认“compacts near 400K tokens”，说明是“tunes per model for the best cost and performance”。

**这里和 Claude Code 不一样，是有意的。** 它遇到不知道保留时间的模型也不整理，因为它整理是为了省下重读的钱，而且一段编程对话用完就可以另开一段。Himawari 的主对话只有一段，一直用下去；整理首先是为了不让你等、每次少带旧内容，这两条和用哪个模型无关。

ChatGPT 没有公开 App 里什么时候整理。OpenAI 接口只有到线才压缩这一种（“if the context size crosses the threshold”，<https://developers.openai.com/api/docs/guides/compaction>），没有歇下来时整理。

Claude App 付费版在接近上限时总结较早的消息，完整记录仍留着（<https://support.claude.com/en/articles/8606394>）。Anthropic 接口自带的压缩默认 15 万触发（<https://platform.claude.com/docs/en/build-with-claude/compaction-threshold>）；OpenAI 的示例写 20 万，没有给推荐值（<https://developers.openai.com/api/docs/guides/compaction>）。窗口大不等于该装满，Anthropic 原话：“As token count grows, accuracy and recall degrade”（<https://platform.claude.com/docs/en/build-with-claude/context-windows>）。

用户看到的是：回答照常，不再有突然多等一分钟的那几轮；聊天记录一字不少。

**根因还是表面。** 根因有两层。压缩伤人，是因为它发生在你等回答的时候，不是因为线低；只抬高线，次数变少，但每次还是让你等。旧对话大，主要是同一份说明反复附，不是聊得多。本方案改的是整理的时机和附什么。DeepSeek 上不整理的根因，是“该不该整理”借用了“缓存还剩多久”这个信号：信号没有了，整理就跟着没了。所以改的是这个依赖，不是给 DeepSeek 加一条特例。

<a id="premises"></a>

## 前提

1. 发过的内容只追加，例外只有换新、压缩和成批清理。`.agents/instructions/prompt-prefix.md` 第 4 条：“发过的内容（系统提示、工具定义、每一条历史消息）不改、不重排、不删，只在末尾追加。例外只有 ADR 0303 写明的换新、压缩和成批清理旧工具结果。”第 11 条：“必须缩短历史时集中做、少做，并在 ADR 里写明”。
2. 现在的线：`packages/runtime-pi/src/compaction-prefix.ts` 写着 `COMPACTION_TRIGGER_CAP_TOKENS = 150_000`，清理线是它的三分之二。
3. 续缓存的时间点已经定了。[ADR 0339](0339-the-main-thread-keeps-its-prompt-cache-warm-and-sent-history-stays-put.md) 决定 3：“到保留时间的九成……把那次请求原样补发一遍”，只对保留时间已知的模型做。它的实现是 PR 1458，写这份时还没合并，12-22 15:14 JST 已合并。
4. 到压缩线先清工具结果，“这一轮自己刚拿到的结果排在最后清，清完还超才压缩”（同一份，决定 4）。
5. Pi 判断要不要压缩时，量的是会话里存的原文：`agent-session.js` 的 `_exceedsCompactionThreshold` 用 `estimateProjectedContextTokens(projection, …)`；Himawari 给单个工具结果设的上限在 `packages/runtime-pi/src/tool-result-segments.ts` 的 `capToolResults` 里，发请求前才生效，Pi 看不到。
6. Pi 的会话对象有 `compact()`，不在一轮里也能调用（`agent-session.js`，锁定版本 1.5.0）。

7. 改之前，保留时间只从回执认：`packages/runtime-pi/src/cache-keepalive.ts` 的 `cacheRetentionFromReceipt` 第一行是 `if (typeof usage.cacheWrite1h !== "number") return undefined;`。认不出时 `packages/runtime-pi/src/pi-runtime-adapter.ts` 不记下这次请求，歇时整理和续缓存都没有起点；`packages/runtime-pi/src/tool-result-clearing.ts` 的 `cacheExpired` 也永远不成立，过期后本该顺手清掉的旧工具结果同样不清。
8. DeepSeek 官方说缓存“usually within a few hours to a few days”才清，并且“does not guarantee a 100% cache hit rate”（<https://api-docs.deepseek.com/guides/kv_cache>）。经 OpenCode Go 用到的实际情况要短得多，见下面的事实。

<a id="facts"></a>

## 生产上的事实

来源：运维运行 50927338797（逐次调用）、50980199373 和 50932106874（各部分大小）、50906770810 和 50979528161（每轮耗时）、50923991185（聊天原文，只在本机比对）。时间段 12-18 17:33 UTC 到 12-21 23:00 UTC，主对话 131 次调用、72 轮。

**旧对话里装的是什么**（12-22 05:06 UTC 那次请求，共 10.6 万；分项按估算比例换算）

| 部分 | 占整个请求 |
| --- | --- |
| 工具定义和系统提示（固定） | 约 45% |
| 上次压缩的摘要 | 约 8% |
| 以前的对话 | 约 46% |
| 其中：反复附的资料 | 约 28% |
| 其中：你说的话、邮件和到点提醒这类外来事件 | 约 9% |
| 其中：Himawari 的回答 | 约 5% |
| 其中：工具结果和调用 | 约 3% |

- 最大的浪费是运行环境说明：这一代能读到的 16 轮里整份附了 8 次，每次约 1,900，只因为里面【排着的回顾】一行变了。除最新一份外都没用，约占整个请求的 12%。
- PR 1539 换掉旧的找回对话，在这一代里轮到清理时约省 7,800，占整个请求约 7%；它不管运行环境说明，所以不够。

**压缩 7 次，数字核对无误。** 相邻两次之间隔的主对话轮数是 3、17、2、18、7、12（调用 4、25、3、30、15、22 次）；最密的一段是 12-19 的四小时里压了 4 次。

| UTC 时间 | 因为什么 | 这一轮多久才看到第一个字 |
| --- | --- | --- |
| 12-19 07:35 | 越过 15 万 | 先说了一句，整轮 75 秒 |
| 12-19 09:35 | 搜新闻一次带回 3 万多 | 先说了一句，整轮 139 秒 |
| 12-19 09:52 | 越过 15 万 | 87 秒 |
| 12-19 11:46 | **误触发**：真实只有 12.1 万 | 111 秒 |
| 12-20 01:16 | 越过 15 万 | 85 秒 |
| 12-20 23:01 | 越过 15 万（自己的回顾，没人在等） | 78 秒 |
| 12-21 02:24 | 读 7 个网页带回 5 万多 | 119 秒 |

- 7 次里 6 次你在等回答。写摘要本身占 54～83 秒；没碰上压缩的 64 轮，第一个字中位 8.8 秒。
- 频繁的原因是压完降得不够：固定部分约 4.5 万，加摘要和留下的原文，压完还有 6.4 万～11.5 万，离 15 万只剩几万。
- **有没有丢你的话：抽查没有。** 12-20 01:16 那份摘要是接连压过好几次之后的，12-17 09:06 到 12-20 10:14（JST）你打的 48 句文字全在里面，只有一条位置分享没写进去。12-21 02:24 压缩后你紧接着问“第一个意味着什么”，回答接得上。只抽了这两处。
- **真正伤回答的是清理，不是压缩。** 12-20 01:18 你问推特新闻，两次搜索带回的内容还没给模型看就被清掉，取回来又被清（请求只从 128,282 涨到 128,312，再到 128,705），于是答“没能拿到”。用差不多大小的输入在清理程序上复现：两次搜索和两次取回全部被清。131 次调用里看到 1 次。

**换到 DeepSeek 以后（12-24 17:16 到 12-25 06:44 JST）。** 来源：运维运行 51690545316。

- 歇时整理 0 次、续缓存 0 次。换之前的 12-23、12-24 两天，歇时整理 4 次，每次都读满缓存；其中量到整理后大小的 3 次是 8.7 万、9.2 万、9.6 万。
- 主对话 12-24 18:04 是 23.0 万，到 12-25 06:44 是 27.2 万，7 轮长了 4.2 万，每轮约 6,000。照这样再有 5 轮左右就过 30 万。
- 缓存实际能留多久：隔 9 分钟和 15 分钟的两轮读到了；隔 44、71、98 分钟的三轮，提示一字没改，全都读不到。所以 54 分钟时多半已经过期。
- 过期也划得来。整理时把旧对话全价重读一遍，约 0.04 美元（每百万 token 0.15 美元，从 OpenCode Go 套餐扣）；不整理，下一轮同样要全价重读这一份。整理以后每次少带十几万，隔久了再来的第二轮就回本，和单价高低无关。上面这段时间里，隔了 44 分钟以上才来的轮有 6 次。

**你隔多久回来。** 来源：同一次运行里 11-25 到 12-24 你发起的 388 轮，算相邻两轮之间你没说话的时间。

| 你已经没说话多久 | 接下来 30 分钟里又回来的 |
| --- | --- |
| 5 分钟 | 33% |
| 15 分钟 | 20% |
| 30 分钟 | 18% |
| 54 分钟 | 13% |
| 90 分钟 | 10% |

<a id="decision"></a>

## 决定

1. **歇下来时在后台整理，用哪个模型都一样。** 主对话的大小到了歇时线，离它上一次请求又歇够了，就在后台压缩一次。歇多久看那次请求的回执：写明了缓存保留时间的，取保留时间的九成（1 小时档 54 分钟），这时缓存还在，读旧对话按缓存价，而且代替这一次续缓存；没写明的（例如 DeepSeek），照 1 小时档算，也是 54 分钟。整理途中来了新消息或新事件，立刻放弃这次整理，按原样回答，下次歇下来再做。整理完以后，写明保留时间的模型照常续缓存；没写明的不续。
2. **两条线都按模型窗口算。** 聊天中途的线取 30 万和“窗口减去留给回答的余量”里小的那个；歇时线是它的一半。窗口 100 万的模型就是 30 万和 15 万。缓存已经过期时清旧工具结果的线仍是歇时线的三分之二（10 万），不变；回执没写明保留时间的模型，离上一次请求超过 1 小时就按已过期算。
3. **模型还没读过的工具结果不清。** 清理只动模型至少看过一次的结果；清完仍超过中途的线就压缩。取代 ADR 0339 决定 4 里“这一轮自己刚拿到的结果排在最后清”那半句。
4. **按模型真正收到的大小判断要不要压缩。** 截短过、清掉过的工具结果按截短、清掉之后的大小算，不按原文算。
5. **运行环境说明按小节附。** 每个【小节】各自和这一代最近附上的那份比，只附变了的小节；小节没了就附一句“没有了”。系统提示里的说明同步写明“每个小节以最近附上的为准”。压缩后的第一轮整份附一次。
6. **上线后读回，不达标就退。** 看连续 3 天：你等着的那些轮里压缩次数、压缩后读到缓存的比例、第一个字的中位时间、摘要里漏掉的你的原话。第一个字的中位比上线前慢 0.5 秒以上，就把中途的线降回 20 万再看；漏掉你的要求，按事故处理。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `apps/agent-service/test/production-cache-keepalive.unit.test.ts`「compacts instead of the first warm-up, saves the shorter history and keeps that one warm」；`apps/agent-service/test/production-cache-keepalive.unit.test.ts`「compacts after 54 quiet minutes, saves the shorter history and pays for nothing else」；`apps/agent-service/test/production-cache-keepalive.unit.test.ts`「gives up the moment a new turn starts and leaves the history as it was」；`packages/runtime-pi/test/cache-keepalive.compat.test.ts`「compacts for a model that never says how long it keeps its cache」；`test/integration/sqlite-context-snapshot.test.ts`「[ADR-0387-D1] a history shortened after its run finished is what the next run reads, also after a restart」 | |
| 2 | 已做 | `packages/runtime-pi/test/prompt-prefix.compat.test.ts`「[COMPACT-4] caps the compaction trigger at 300K for a large window and leaves a small window on Pi's default」；`packages/runtime-pi/test/prompt-prefix.compat.test.ts`「[CLEAR-1] [ADR-0339-D4] at the compaction line replaces the oldest results with a placeholder down to the clearing line, and only appends afterwards」；`packages/runtime-pi/test/tool-result-clearing.unit.test.ts`「[ADR-0387-D2] treats a cache whose lifetime the model never states as gone after an hour, not before」 | |
| 3 | 已做 | `packages/runtime-pi/test/prompt-prefix.compat.test.ts`「[CLEAR-9] REVERSE: a search result that crosses the compaction line reaches the model before anything clears it」 | |
| 4 | 已做 | `packages/runtime-pi/test/prompt-prefix.compat.test.ts`「[CLEAR-10] REVERSE: a tool result cut to its cap does not trigger a summary by its full length」；`packages/runtime-pi/test/prompt-prefix.compat.test.ts`「[CLEAR-11] REVERSE: after a summary, the sizes kept messages recorded before it neither clear their results nor move the point the conversation is kept since」 | |
| 5 | 已做 | `packages/runtime-pi/test/prompt-prefix.compat.test.ts`「[ADR-0387] a change in one section of the runtime environment does not send the rest again」；`packages/runtime-pi/test/runtime-environment-block.unit.test.ts`「[ADR-0387] after the whole note, only the sections that changed are sent」 | |
| 6 | 已做 | 决定 1 到 5 都已上线。读回 2026-12-28 11:31 JST（[运行 52210217465](https://github.com/sixianli/himawari-agent/actions/runs/52210217465)）：12-25 17:20 以后主对话整理 11 次，一轮中途停下整理 0 次；6 次在歇约 54 分钟后，其中 2 次没读到缓存；5 次在一轮答完约 1 分钟内。12-25 18:00 量的首字中位：10～20 万 token 3.2 秒、20 万以上 3.6 秒，差 0.4 秒，没到要退的 0.5 秒。摘要有没有漏话用编的对话考（[1](https://github.com/sixianli/himawari-agent/actions/runs/51584309353)、[2](https://github.com/sixianli/himawari-agent/actions/runs/51589604219)、[3](https://github.com/sixianli/himawari-agent/actions/runs/51592475596)）：没回答的话，新写法 20 次一次没丢，旧写法 21 次丢了 2 次；真实对话的摘要仍看不到（那一段被当机密扣住）。[PR 1793](https://github.com/sixianli/himawari-agent/pull/1793) 12-28 21:52 JST 上线后，到 12-30 09:32 JST 又整理 4 次（[运行 52646339164](https://github.com/sixianli/himawari-agent/actions/runs/52646339164)），一轮中途停下整理 0 次，整理后的几轮答的都是新来的话；其中没有一次是轮首才整理。门槛是 `packages/runtime-pi/test/prompt-prefix.compat.test.ts`「[COMPACT-6] [I-261224-vdw1] a summary written when a new message arrives repeats the conversation, asks in our own words, and the new message follows a note that it comes first」 | |

<a id="options"></a>

## 几种做法比一比

用上面 131 次真实调用重放，约 3 天；压完的大小取实测的 8.5 万。价格按 Sonnet 5.5 标价（每百万 token：读缓存 0.1、写 1 小时缓存 4、输出 10 美元），用来比高低，不是账单。现状一行重放出 8 次、每天 5.1 美元，真实是 7 次、5.7 美元，差得不多。

| 做法 | 你等着时压缩几次 | 每天（续缓存上线后） | 每天（没有续缓存） | 每次带多少（中位） | 命中（续缓存后） |
| --- | --- | --- | --- | --- | --- |
| 更早压缩（10 万） | 27 | 4.0 | 6.1 | 8.9 万 | 89% |
| 现状（15 万） | 8 | 2.5 | 5.1 | 11.4 万 | 94% |
| 只抬到 20 万 | 5 | 2.5 | 6.0 | 14.0 万 | 96% |
| 只抬到 30 万 | 2 | 2.5 | 6.9 | 21.4 万 | 97% |
| 只抬到 50 万 | 1 | 2.8 | 7.9 | 25.1 万 | 98% |
| 只抬到 90 万 | 0 | 4.0 | 14.6 | 45.2 万 | 99% |
| **本方案（歇时 15 万，中途 30 万）** | **0**（另有 5 次在后台） | **2.4** | **4.4** | 14.7 万 | 96% |

- **线高了，隔一小时丢缓存更贵**，这点说对了：没有续缓存时，抬到 50 万每天多花约 2.9 美元。续缓存上线后 15 万到 50 万差不到 0.4 美元，所以钱不再决定线的高低，你等不等、答得好不好才是。
- **第一个字**：实测 5 万～10 万且命中的 14 轮中位 1.4 秒，10 万～15 万命中的 41 轮中位 3.0 秒。混着不同日子，不能证明是大小造成的；15 万以上几乎没有样本。所以不选每次都带二十多万的做法，并把它写进决定 6 的退回条件。
- **只留最近几轮原文、更早的用摘要加按需找回**：现在压缩后就是这个样子（摘要、最近约 2 万的原文、能搜能打开以前的对话）。如果改成每轮都往前丢一轮，请求开头每轮都变，固定部分以后每轮重算，粗估每天 4～5 美元，而且摘要要不停重写，更容易漏。不选。
- **在聊天中途提前写好摘要备用**（Claude Code 也有）：重放里中途一次都没压缩，先不做；读回里中途压缩超过一次再加。12-25 已定要做，见 ADR 0410 决定 3。

**回执没写明保留时间的模型，歇多久整理：**

| 做法 | 好处 | 为什么不选 |
| --- | --- | --- |
| 不整理（现状） | 不用改 | 旧对话只涨不减，最后在你等回答时压缩 |
| 歇 15 分钟 | 缓存多半还在，每次省约 0.04 美元 | 那时你还有 20% 在半小时内回来，刚聊的细节已经换成摘要，为几分钱不值 |
| 按你最近的间隔现算 | 会跟着你的习惯变 | 过了 30 分钟，再等也只从 18% 降到 10%，算出来差别很小，却多一套要维护的程序 |
| **歇 54 分钟** | 和 Claude 时同一个数，也是 Claude Code 公开的数；那时你半小时内会回来的只有 13% | 选它 |

没有做、也不需要花钱的评测：总结用的指令和发法不变，它的质量 12-18 对比过（新发法 20/20）。重放里最大到 25.5 万，低于 Claude Code 给同款模型的默认线。换到 DeepSeek 后用的还是同一份总结指令，它写的摘要 12-24 在修“压缩后第一轮”那次（PR 1793）考过：新写法 20 次都接着办了新消息，没有丢掉还没回答的话。

<a id="delivery-order"></a>

## 上线顺序和验收

1. 决定 3、4：两处缺陷，先写会失败的测试（12-20 01:18 和 12-19 11:46 的真实大小），按事故取号。
2. 决定 5：运行环境说明按小节附，反向用例是一行不变时什么都不附。
3. PR 1458（续缓存）合并后做决定 1、2。验收正向：歇 54 分钟且超过歇时线，后台压缩一次，下一轮不等；反向：没到歇时线不压缩、整理途中来消息时照常回答且历史一字不变。
4. 上线后按决定 6 读回，结果写回这份文档。第一个字的时间看每次模型调用“请求发出到收到第一个字”这一段，按输入大小分档和上线前比：ADR 0389、0390 同时上线会把整轮的第一个字提前，看总数会盖住中途线调高的影响。

5. 决定 1、2 里“回执没写明保留时间”的部分：先写会失败的测试再改。正向：DeepSeek 那种回执，歇 54 分钟且超过歇时线，后台压缩一次，之后不续缓存；隔 1 小时以上再来，超过清理线就清旧工具结果。反向：没到歇时线不压缩；第 53 分钟来了消息就重新计时；整理途中来消息照常回答，历史一字不变；Claude 那种回执的行为不变。上线后读回 3 天，看 DeepSeek 上歇时整理几次、你等着时压缩几次。

编码时查清的一件：7 次压缩里有 3 次，压缩后的下一轮又只读到固定的 4.4 万缓存。根因是存盘的摘要读回来变成一条普通用户消息，清理旧工具结果时认不出它，又清了一遍刚发过的内容（事故 I-261222-cso8，已修）。

<a id="consequences"></a>

## 后果

- 你歇一小时再回来，Himawari 手里是摘要加最近的原文，更早的细节要靠找回。和现在压缩后一样，只是发生在你看不见的时候。
- DeepSeek 上每次整理要把旧对话全价重读一遍，约 0.04 美元，从套餐扣；之后每一轮都少带十几万。
- 你在歇下来 54 分钟以后马上接着聊，拿到的是摘要加最近的原文，和用 Claude 时一样。
- 连着聊很久时，每次带的内容会比现在多，最多到 30 万。
- 开发者页上压缩仍记在那次调用里，不改界面。
