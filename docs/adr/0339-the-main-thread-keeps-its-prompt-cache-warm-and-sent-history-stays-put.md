---
status: active
document_type: adr
decision_status: accepted
approved_version: "e9773c5dfbd4"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrFLTj9RXSKATDmFnJVUhkMY"
approved_at: "2026-12-16T14:49:52Z"
approved_choice: "同意(版本 e9773c5dfbd4)"
implementation: implemented
supersedes: ""
superseded_by: ""
amends: "docs/adr/0294-building-on-pi.md, docs/adr/0297-how-model-calls-work.md"
date: "2026-12-16"
covers: "packages/runtime-pi/src/configured-model-binding.ts, packages/runtime-pi/src/pi-model-transport.ts, packages/runtime-pi/src/pi-runtime-adapter.ts, packages/runtime-pi/src/tool-result-clearing.ts, packages/runtime-pi/src/compaction-prefix.ts, apps/agent-service/src/production-model-connections.ts, apps/agent-service/src/developer-screens/cache.ts, apps/agent-service/src/developer-screens/context.ts"
verified_at: "1c168149e0efbcf2edca10611c3ae38dd9b01641"
---

# ADR 0339：主对话的缓存由 Himawari 自己留住、自己续，缓存还在的时候不改已经发过的内容

<a id="contents"></a>

## 阅读导航

- [两个问题的回答](#answers)
- [前提](#premises)
- [决定](#decision)
- [实现对照](#implementation-map)
- [预计效果](#expected)
- [上线顺序](#delivery-order)
- [放弃的做法](#options)
- [后果](#consequences)

本文的“缓存”指模型服务方的提示词缓存（prompt cache）：一次请求开头和上一次完全一样的那一段，服务方不重算，只收大约一成的钱；“命中率”是按缓存价收费的输入占全部输入的比例。“token”是模型计费和计长度的单位，一个汉字大约 1 个。“保留时间”是服务方把这段缓存留多久，过了就得按全价重算。“保活”是在缓存过期前补发一个几乎不要回答的请求，让保留时间重新算。“主对话”是你和 Himawari 直接说话的那个对话。Magpie 是装在生产机上的模型路由程序，Pi 是 Himawari 用的 Agent 框架。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。** Claude Code 的主对话在订阅额度内用 1 小时的缓存，别的请求用 5 分钟（官方文档 <https://code.claude.com/docs/en/prompt-caching>，表格原话“Main conversation | One hour”“Everything else | Five minutes”）。它压缩对话时发的总结请求重复整段原请求，所以读得到缓存（同页原话“The request repeats your conversation's system prompt, tools, and the history being summarized. It ends with a summarization instruction. While the cache is warm, that request reads your prefix from the cache.”）。Pi 自带保活：到保留时间的九成补发上一次请求、只要 1 个输出 token（`@earendil-works/pi-coding-agent` 1.5.0 的 `dist/core/cache-warmer.js`）。OpenAI 的做法是把保留时间直接延到 24 小时（请求参数 prompt_cache_retention）。用户看到的都一样：隔一阵再说话，回答照样快，钱照样省。

**根因还是表面。** 根因有两个，都在我们自己这边。一是保留时间没人管：主模型换成 Claude 后，请求经 Magpie 的 Chat 接口发出去，Magpie 替我们加的缓存标记只留 5 分钟，而你两轮之间多数隔了不止 5 分钟。二是 Himawari 在缓存还在的时候自己改已经发过的内容（清理旧的工具结果、压缩），改动点之后全部重算。本方案改这两处，不是调页面上的数。

<a id="premises"></a>

## 前提

代码在 main `1c168149e` 上核过；生产数据来自只读运维查询 developer-numbers（Actions 运行 49798164651），窗口是 2026-12-09 21:34 到 12-16 21:34（日本时间）。“改写的是哪一部分”来自同一查询加了逐次对比之后的那次运行（49820534665，PR 1349）。

1. 页面的数是真的：主对话 216 次模型调用，输入 23,894,303 token，按缓存价读 13,773,807，命中率 57.6%；一点没命中的 70 次。
2. 没命中的输入按原因分（占全部输入）：内容没变但缓存没了 26.5%；发过的历史被改写 10.1%；换了模型、工具或系统提示 4.3%；真正第一次发的新内容 1.4%。
3. 2026-12-13 22:40 起主模型是 Claude Sonnet 5.5（运维查询 diagnose 运行 49798584993 的 OPS_OWNER_MODEL）。之后凡是离上一次调用超过 5 分钟的轮次，缓存读都是 0（最短的一次隔 5.3 分钟），5 分钟内的读到上一次的 99%。
4. Anthropic 的缓存默认留 5 分钟，可以要 1 小时；读一次就重新计时。官方文档 <https://platform.claude.com/docs/en/build-with-claude/prompt-caching> 原话“By default, the cache has a 5-minute lifetime. The cache is refreshed for no additional cost each time the cached content is used.”“Cache write tokens with a 5-minute TTL are 1.25 times the base input tokens price.”“Cache write tokens with a 1-hour TTL are 2 times the base input tokens price.”；读取是输入价的 0.05 到 0.1 倍（Sonnet 5.5 每百万 token：输入 2 美元、读 0.10、5 分钟写 2.50、1 小时写 4）。
5. 缓存只在打了标记的位置写入，查找时最多往回看 20 块。同一文档原话“The lookback can only find entries that earlier requests already wrote.”“The system checks at most 20 positions for each breakpoint”。
6. 我们的请求一律走 Chat 接口：[ADR 0297](0297-how-model-calls-work.md) 原话“请求一律由 Pi 的 `openai-completions` 接口发出”；`packages/runtime-pi/src/configured-model-binding.ts` 第 70 行 `readonly api: "openai-completions"`。整个仓库没有地方设缓存保留时间（`packages/runtime-pi/src` 和 `apps/agent-service/src` 里 `cacheRetention` 只出现在 `compaction-prefix.ts` 的转发里）。
7. Magpie 对 Chat 接口来的请求自己加标记，只加在系统提示末尾和最后一条消息，5 分钟；对 Anthropic 原生接口来的请求，客户端自己写的标记和保留时间原样转发。来源：Magpie 源码 <https://raw.githubusercontent.com/yetone/magpie/main/internal/gateway/anthropic.go> 注释原话“Anthropic caches a prompt only up to a block marked for it, which a request from another API (Codex's, a Chat client's) never has: the conversation so far is marked at its last block … Two marks at most”，和文档 <https://raw.githubusercontent.com/yetone/magpie/main/docs/subsystems/gateway-routing.md> 原话“marks a client placed itself (an Anthropic client's, relayed as sent) are unchanged”。**未核实**：生产机上装的 Magpie 是不是已经包含这段行为（读的是它 main 分支的源码）。
8. 只有两个标记的后果：历史中间任何一处改了，上一次写在末尾的缓存就对不上，只剩工具加系统提示那一段。生产上逐次对比的结果：服务器记成“历史被改写”的 32 次主对话调用全部对上了原因，16 次是清理旧工具结果，16 次是压缩之后历史换成了摘要。其中在 Claude 上的 17 次，14 次只读到 41,250 token 上下（工具定义加系统提示的大小），2 次因为同时隔得太久读到 0，1 次读到改动点之前更早的一处缓存；在 DeepSeek 上同样的改动只丢改动点之后的那段（例如 12-10 09:13:44 那次 116,101 里读到 107,264），因为它按固定间隔处处写缓存。
9. 清理旧工具结果的规则：上下文超过压缩线的三分之二后，只要能清的攒够 5,000 token 就清一次，保留最近 3 个。`packages/runtime-pi/src/tool-result-clearing.ts` 第 19、20 行 `DEFAULT_KEEP_TOOL_USES = 3`、`DEFAULT_CLEAR_AT_LEAST_TOKENS = 5_000`；`packages/runtime-pi/src/compaction-prefix.ts` 第 90、92 行 `COMPACTION_TRIGGER_CAP_TOKENS = 150_000`、`CLEARING_TO_COMPACTION_RATIO = 2 / 3`。生产上逐次对比确认：7 天里 16 次主对话调用是因为旧工具结果被换成约 45 token 的占位说明而改写的，其中 12-10 09:13、12-11 22:25、12-13 08:53 是连续 2 到 4 次调用每次都清掉一个。被清的还包括这一轮自己刚拿到的结果，模型随后用取回工具 `tool_result_get` 把它们要回来（12-13 08:54 那次一口气取回 8 个、约 14,650 token），等于清了又加回来。
10. 压缩时的总结请求只在一种情况下带上原请求的开头，而且只发要总结的那一段历史：`compaction-prefix.ts` 第 20 行 `if (event.preparation.isSplitTurn) return undefined;`。生产 7 天里 13 次大的总结请求共 1,679,671 token，只读到 572,046。总结请求记成用途 `other`（`packages/runtime-pi/src/pi-runtime-adapter.ts` 第 1945 行），不在缓存页里。现在总结请求有两种发法：条件都满足时沿用原请求的工具、系统提示和要总结的那段历史，结尾加我们自己的总结指令（提交 c2c86f0f3 时 `compaction-prefix.ts` 的 [`sharedSummaryContext`](https://github.com/sixianli/himawari-agent/blob/c2c86f0f393ef407522095b884122de857e35f0f/packages/runtime-pi/src/compaction-prefix.ts)）；否则退回 Pi 自带的文字版，把对话抄成一段文字、去掉工具，每个工具结果只留前 2,000 个字符（`@earendil-works/pi-coding-agent` 1.5.0 的 `dist/core/compaction/utils.js` 第 82 行 `TOOL_RESULT_MAX_CHARS = 2000`），用 Pi 的通用英文总结指令。历史被清理改写过、一轮中途切开、或超出上限时都会退回文字版。两种发法的摘要质量没有评测过。逐次对比的结果：21 次大的总结请求里，8 次是文字版（一点缓存都读不到），7 次沿用原请求；沿用原请求的在 Claude 上也只读到开头 41,250（要总结的那段比上一次请求短，对不上写在末尾的缓存），只有 DeepSeek 上那一次整段读到。
11. 单条内容太大会让压缩连着触发。Pi 压缩后原样保留最近约 20,000 token（`@earendil-works/pi-coding-agent` 1.5.0 的 `dist/core/compaction/compaction.js` 第 56 行 `keepRecentTokens: 20000`），比这大的单条内容压不掉。生产上 12-13 22:41 到 22:43，一条 122,105 token 的用户消息让对话 2 分钟内压缩 3 次，每次压完下一次请求仍是 22 万到 24 万 token、只读到 41,250；12-14 11:02 一个 `settings_list` 工具结果有 121,531 token，同样立刻触发压缩。产品工具的结果进上下文前没找到统一的大小上限（搜了 `packages/runtime-pi/src/pi-runtime-adapter.ts` 和 `apps/agent-service/src/production-tool-actions.ts`，没有截断逻辑；没有逐个工具核对）；Pi 自带的读文件、跑命令工具有自己的上限（`dist/core/tools/truncate.js` 第 10、11 行，2000 行、50KB）。Claude Code 的做法：工具结果超过上限就存成文件，对话里只留一句指向文件的话（<https://code.claude.com/docs/en/mcp> 原话“when a successful result with no image content exceeds the token limit, Claude Code saves it to a file and replaces it in the conversation with a message that names the file path, so Claude reads the file when it needs the content.”，默认上限 25,000 token）。用户附件太大的问题由 [ADR 0332](0332-attached-files-go-whole-into-your-computer-and-himawari-reads-them-on-demand.md) 处理。
12. Pi 自带的保活在我们这里一直是关的，而且即使打开也管不了两轮之间：[ADR 0294 的缓存预热一节](0294-building-on-pi.md#warming)原话“注册给 Pi 的模型都不填 `promptCache`，所以从不预热”“要加短缓存的模型之前，先出整套方案”；`pi-runtime-adapter.ts` 第 2231 行每轮结束 `session.dispose()`；Pi 的保活空闲时最多续 30 分钟、总共不超过 60 分钟（`dist/core/cache-warmer.js` 第 4、6 行的两个常量）。12-13 主模型换成 5 分钟缓存的 Claude 时，这套方案没有先出，本文就是它。
13. Pi 的 Anthropic 原生接口已经会写 1 小时标记：`@earendil-works/pi-ai` 1.5.0 的 `dist/api/anthropic-messages.js` 第 38 行，保留时间选长档时标记带 1 小时。
14. Pi 的“长保留时间”是不分服务方的一个开关，由 Pi 按各家接口翻译：Anthropic 原生接口写 1 小时标记（上一条），OpenAI 系接口在服务方支持时加保留参数（`@earendil-works/pi-ai` 1.5.0 的 `dist/api/openai-completions.js` 第 566 行 `prompt_cache_retention: cacheRetention === "long" && compat.supportsLongCacheRetention ? "24h" : undefined`；`dist/providers/compat-schema.js` 第 204 行原话“Whether the provider supports long prompt cache retention (prompt_cache_retention: "24h" or Anthropic-style cache_control.ttl: "1h", depending on format).”）。
15. 不是每家都公布保留时间。DeepSeek 官方文档 <https://api-docs.deepseek.com/guides/kv_cache> 原话“enabled by default for all users”“Once the cache is no longer in use, it will be automatically cleared, usually within a few hours to a few days.”“The cache system works on a "best-effort" basis and does not guarantee a 100% cache hit rate.”，没有可设的参数。但我们经 OpenCode Go 用 DeepSeek V4.1 Flash 的实际情况短得多：同一份运维查询里它的主对话调用，离上一次不到 5 分钟的 161 次里 150 次读到一半以上，5 到 30 分钟的 8 次里 6 次，30 到 60 分钟的 7 次里 1 次，超过 1 小时的 25 次全部没读到（这组数没有把“内容被改写”的调用剔掉，样本也少，只能说明量级）。读一次会不会让它重新计时，未核实。
16. 能接多家模型的 agent 怎么保活（2026-12-16 查）：都只给“保留时间已知”的模型续，不知道的不续，没有一家自己去测。Pi 把保留时间写在模型目录里，自带目录只有 Anthropic 系的模型有（`@earendil-works/pi-ai` 1.5.0 的 `dist/providers/data/anthropic.json` 里是 `"promptCache":{"short":300,"long":3600}`，`deepseek.json`、`opencode-go.json`、`openai.json` 里没有）；`@earendil-works/pi-coding-agent` 的 `docs/models.md` 原话“Choose the conservative end of any published range. A model without a lifetime for the active tier is not eligible for cache warming.”，`docs/settings.md` 原话“Cache warming runs only when the model declares a cache lifetime and Pi estimates at least $0.05 in avoided cache-miss cost.”。OpenClaw（同样是常驻的个人 agent）官方文档 <https://docs.openclaw.ai/reference/prompt-caching> 原话“the Gateway sends one read-only prewarm request shortly before the provider's cache lifetime ends.”“Routes with an unknown lifetime get none.”“Routes whose cache outlives an idle half hour need no prewarm and get none.”，用户发消息、没读到缓存、出错或满 12 小时就停；它还有一个可选的做法是等缓存过期以后才清旧的工具结果（设置 `contextPruning.mode: "cache-ttl"`）。Aider 只有一个手动开关，每 5 分钟续一次、续 N 次（<https://aider.chat/docs/usage/caching.html>）。LiteLLM 和 OpenRouter 这类转发层只帮忙加标记或把请求固定到同一家，不保活（<https://docs.litellm.ai/docs/tutorials/prompt_caching>、<https://openrouter.ai/docs/features/prompt-caching>）。
17. 缓存页有四处和实际对不上（`apps/agent-service/src/developer-screens/cache.ts`、`context.ts`）：“命中了的调用里新加的内容 · 第一次发，本来就没法命中”里大部分其实是被改写后重算的旧内容（`cache.ts` 第 210 行）；“隔了 1 小时以上 · 自然过期”按时间间隔分，不按原因分，上一次调用找不到的也算进去（第 120、209 行）；5 分钟和 1 小时两条界线是写死的常量（`context.ts` 第 17、18 行）；金额只算输入价减读取价，没算写入缓存的加价（`context.ts` 第 131 行起）。

<a id="decision"></a>

## 决定

1. **Claude 走原生接口，标记由 Himawari 写。** Magpie 模型目录里标明能走 Anthropic 原生接口的模型，Himawari 用 Pi 的 Anthropic 原生接口发到 Magpie 的同名入口；其余模型照旧走 Chat 接口。哪些模型走哪条路从 Magpie 的模型目录现读，不写模型名单。
2. **主对话要长档，别的调用用默认档。** 主对话的请求一律向 Pi 要长保留时间，由 Pi 按各家接口翻译：Claude 是标记上写 1 小时，别家有长档开关的照它的开关，没有长档的（例如 DeepSeek 的自动缓存）请求不变。Himawari 自己不按服务方写分支。子任务、后台记忆、起标题这些一次用完的调用不加价。服务方每次回报实际按哪一档写了多少，记进用量表。
3. **两轮之间由 Himawari 续缓存，只续保留时间已知的模型。** 主对话最后一次模型请求之后，到保留时间的九成（至少留 10 秒余量，和 Pi 的规则一样）把那次请求原样补发一遍、只要 1 个输出 token。保留时间用服务方回执里写明的档位（Claude 会写），不写名单；回执里不写、服务方也没公布的模型（例如 OpenCode Go 上的 DeepSeek）不保活，和 Pi、OpenClaw 的做法一样。续不续按钱算：从这轮结束起累计的保活花费还没超过“缓存丢了要多付的那一次重写”就续，超过就停；单价从模型目录现读（按 Sonnet 5.5 现在的价格大约续 39 次、35 小时）。保活请求没读到缓存或者出错，立刻停；上线或换模型之后，下一次真实请求的开头（模型、工具定义、系统提示）已经和存着的那次请求对不上，也立刻停，不为一段再也用不上的缓存花钱。保活请求走和真实请求一样的准入、预算、遮盖，记成单独的用途，不进对话历史；服务重启后照库里记的时间接着续，已经过期的不补（不为保活付一次重写）。
4. **缓存还在的时候不改已经发过的历史（所有模型）。** 清理旧工具结果只在两种时候做：这一轮开头缓存已经过期（离上一次调用超过了保留时间，或者换了模型）并且超过清理线；或者上下文到了压缩线，必须腾地方，这时从最旧的工具结果清起，一次清到回到清理线以下为止（只改写这一次），这一轮自己刚拿到的结果排在最后清，清完还超才压缩。不再“攒够 5,000 token 就清一次”。清了哪些记在对话历史里，之后每次请求照记录重放，不再按当时的大小重算。
5. **压缩的总结请求重复整段原请求（所有模型）。** 只要装得进模型的上限，总结请求就发完整的历史（开头和上一次请求逐字节相同，包括压缩后要原样保留的最近几条），结尾加一句总结指令，让它从缓存里读整段历史；一轮中途切开的情况也这样发。总结指令里写明最后哪几条会原样保留，摘要不用复述它们。装不进上限时（单个工具结果太大、或模型上限小）才退回 Pi 的文字版，缓存页把这种请求照实算进“压缩请求没读到缓存”。摘要质量不许降：合并前用同一批会触发压缩的长对话对比新旧两种发法，压缩之后再问压缩之前的细节（用户的原话要求、没做完的事、等批准的事），新发法答对的不比旧的少才合。
6. **缓存页照实写。** 没命中的钱按原因分五行：缓存过期、发过的内容被改写、换了模型或工具或系统提示、压缩请求没读到、第一次发的新内容；另列保活花了多少。“本该命中却没命中”改成“可以避免的重算”，等于前四行之和。金额 = 重算的 token ×（那次调用实际的写入价 − 读取价）。保留时间用服务方回执里的档位，不写死 5 分钟、1 小时；服务方没公布的模型写“没公布，没有保活”，并照实列出它隔多久还读得到（按间隔分的实际命中次数）。页面改动先出可点原型，你同意后再编码。
7. **门槛。** 每条决定配一道自动检查：请求带 1 小时标记且位置对；保活请求和上一次真实请求逐字节相同（除输出上限）；缓存还在时连续多次工具调用不改历史；到压缩线时这一轮刚拿到的结果最后才清；开头对不上以后不再发保活；总结请求以上一次请求为开头；缓存页五行加起来等于全部没命中的 token；超过上限的工具结果进上下文的只有开头一段，按段取回拼起来和原文逐字节相同。生产上“同一对话内容没变、还在保留时间内却没读到缓存”继续报警。
8. **单个工具结果进上下文有上限（所有模型）。** 工具结果超过上限时，全文照旧存着，上下文里只放开头一段和一句怎么取回的说明；取回工具按段给，每段也不超过上限。上限不另设一个数：取压缩后原样保留的那段的大小（Pi 的 `keepRecentTokens`，现在 20,000 token），因为比它大的单条内容压缩也压不掉，只会让压缩连着触发。截不截在结果第一次进上下文时就定下来，之后不再变（不违反决定 4）。用户发来的大附件不在这里处理，由已同意的 [ADR 0332](0332-attached-files-go-whole-into-your-computer-and-himawari-reads-them-on-demand.md) 处理。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `packages/runtime-pi/test/main-thread-cache.compat.test.ts`「sends a Claude model of the main thread to Magpie's Messages endpoint with one-hour marks on tools, system and the last message, and keeps the one-hour write it is told」；`apps/agent-service/test/production-model-connections.unit.test.ts`「[ADR-0339-D1] sends a model Magpie lists with the Messages endpoint on Pi's Anthropic API, and the rest on Chat Completions」 | |
| 2 | 已做 | `packages/runtime-pi/test/main-thread-cache.compat.test.ts`「sends a Claude model of the main thread to Magpie's Messages endpoint with one-hour marks on tools, system and the last message, and keeps the one-hour write it is told」；`packages/runtime-pi/test/main-thread-cache.compat.test.ts`「REVERSE: a run outside the main thread on the same model marks the default lifetime only」；`packages/persistence-sqlite/test/model-usage-cache-tiers.unit.test.ts`「stores the five-minute and one-hour writes, leaves both empty when the receipt did not split them, and takes keepalive calls」 | |
| 3 | 已做 | `packages/runtime-pi/test/cache-keepalive.compat.test.ts`「replays the stored request byte for byte apart from the output limit, records it as keepalive and charges what was read」；`apps/agent-service/test/production-cache-keepalive.unit.test.ts`「replays the stored request at nine tenths of the retention until the keepalive has cost one rewrite」；`packages/runtime-pi/test/cache-keepalive.compat.test.ts`「REVERSE: a model whose receipt does not say how long the cache is kept is remembered for an hour but not kept warm」 | |
| 4 | 已做 | `packages/runtime-pi/test/tool-result-clearing.unit.test.ts`「keeps every request a continuation of the one before while the cache is alive, even over the clearing line」；`packages/runtime-pi/test/tool-result-clearing.unit.test.ts`「REVERSE: clears the older results at the start of a turn once the one-hour cache has expired」；`packages/runtime-pi/test/tool-result-clearing.unit.test.ts`「at the compaction line clears oldest first down to the clearing line, this turn's results last」 | |
| 5 | 已做 | `packages/runtime-pi/test/prompt-prefix.compat.test.ts`「[COMPACT-2] [ADR-0339-D5] starts the summary request with the last request byte for byte, then its reply and the instruction」；`packages/runtime-pi/test/prompt-prefix.compat.test.ts`「REVERSE: gives up when the system prompt, tools and history do not fit the window」 | |
| 6 | 已做 | `apps/agent-service/test/cache-misses.unit.test.ts`「the five rows add up to all missed input tokens, chat and compaction together」；`apps/agent-service/test/cache-misses.unit.test.ts`「prices recomputed tokens at that call's write price minus read price, an hour write at twice input」；`apps/agent-service/test/cache-misses.unit.test.ts`「reads retention from the tier the provider reported and lists real reads by gap」 | |
| 7 | 已做 | 各条的检查见上面每一行；保活的两条：`packages/runtime-pi/test/cache-keepalive.compat.test.ts`「replays the stored request byte for byte apart from the output limit, records it as keepalive and charges what was read」；`packages/runtime-pi/test/cache-keepalive.compat.test.ts`「stops without sending when the model behind the reference is no longer the one that wrote the cache」；`npm run check:prompt-prefix` | |
| 8 | 已做 | `packages/runtime-pi/test/tool-result-segments.unit.test.ts`「sends only the first segment and a note, and the segments fetched one by one join back byte for byte」；`packages/runtime-pi/test/tool-result-segments.unit.test.ts`「decides once from the content, so the same result looks the same in every later request」 | |

<a id="expected"></a>

## 预计效果

拿换成 Sonnet 5.5 后 70.5 小时的 97 次真实调用回放，只算输入、按标价：

| 做法 | 命中率 | 每天输入花费 |
| --- | --- | --- |
| 现状 | 46% | 约 5.04 美元 |
| 只做决定 2 | 65% | 约 5.31 美元 |
| 决定 2 加决定 3 | 83% | 约 3.04 美元 |
| 再加决定 4、5 | 约 98% | 约 0.9 美元 |

最后一行是推算（把被改写的部分按只读计），上线后用同一条运维查询读回核对。

这张表只回放了 Claude Sonnet 5.5。换成别的模型（例如 OpenCode Go 上的 DeepSeek）没有回放过，不给预计数：决定 4、5 对它同样生效；决定 3 对它不起作用（保留时间没公布），“缓存过期”那一行会照实留着。

<a id="delivery-order"></a>

## 上线顺序

1. 探测：在生产上经 Magpie 的 Anthropic 原生接口发两次很小的请求（带 1 小时标记，花费不到 1 美分），读回服务方是否按 1 小时档写入、第二次是否读到。不通就先升级生产机上的 Magpie，再往下做。
2. 决定 1、2 和用量记录（一个 PR）：模型目录读出走哪条接口、Pi 原生接口接入、用量表加写入档位。测试用真实 Pi 适配器对回环服务，断言请求里的标记和保留时间；反向：子任务和后台调用不带 1 小时。
3. 决定 4、5、8（一个 PR）：清理和压缩的时机、单个工具结果的上限。测试断言缓存还在时连续 10 次工具调用，每次请求都以上一次为开头；反向：这一轮开头已过期时会清。合并前跑决定 5 里说的摘要质量对比（评测用哪个 key 先问你），结果贴在 PR 里。
4. 决定 3（一个 PR）：保活的调度、记账、重启续接。测试断言按价格算出的停止点、过期后不补、保活请求不进历史、没读到缓存就停；反向：保留时间没公布的模型不保活。
5. 决定 6：先出缓存页原型给你看，同意后改服务器算页面的代码，附模拟器截图验收。
6. 每步合并上线后跑 developer-numbers 读回命中率和各原因占比，贴给你。

<a id="options"></a>

## 放弃的做法

- **只把保留时间改成 1 小时**：超过 1 小时的间隔照样全价重算，而且写入贵了，回放下来每天反而多花约 0.27 美元。
- **保留 5 分钟、每 4 分半续一次**：回放要续 915 次，比现状还贵。
- **用 Pi 自带的保活**：它活在 Pi 会话里，我们每轮结束就关会话；空闲最多续 30 分钟是写死的。运行中途也用不上（1 小时档下一次工具调用要超过 54 分钟才触发）。所以两轮之间由 Himawari 自己续，规则照 Pi 的。
- **改走 Responses 接口让 Magpie 自动加 1 小时标记**：标记位置和保留时间仍然由 Magpie 定，Himawari 读不到实际档位，也没法只给主对话加价。
- **停止保活前趁缓存还在先压缩一次**（Claude Code 空闲时会这样做）：按现在的价格要 35 小时没人说话才会停，一年没几次，省不了多少，却会把上下文压成摘要。
- **每次循环里的写入用 5 分钟档、轮末再升到 1 小时**：真正新写的内容只占输入的 1.4%，差价一周不到 1 美元，换来两档混用的规则（1 小时的标记必须排在 5 分钟的前面）。
- **保留时间没公布的模型，按自己的调用记录测出来再保活**（本文第二版写过）：查过的几家没有一家这么做（前提 16）；DeepSeek 自己写明缓存是尽力而为、不保证命中，读一次会不会重新计时也没人说；而且这类模型便宜，10 万 token 全部重算一次约 3 美分，Pi 的规矩是省不到 5 美分就不续。为每天不到 1 美元的钱加一套测量和试错，不值。改成不保活、页面照实显示。
- **给每家服务方各写一套保留时间和保活规则**：换一个模型就要改一次代码，名单还会过时。改成长档开关交给 Pi 翻译、保留时间读回执、价格读模型目录。
- **缩小工具定义和系统提示（现在 41,250 token）**：是另一件事，命中以后这一段只收一成的钱；要做另出方案。

<a id="consequences"></a>

## 后果

- [ADR 0297](0297-how-model-calls-work.md)“请求一律由 Pi 的 `openai-completions` 接口发出”改成按模型目录分两条接口；[ADR 0294 的缓存预热一节](0294-building-on-pi.md#warming)改成指向本文。两处在本文获得同意后、合并前改。
- 用量表加两列（两档各写了多少）和一种用途（保活），要一个迁移（`npm run migration:new` 取号）。
- 多一笔保活花费：每次是一次整段读取加 1 个输出 token，按现在 10 万 token 的上下文约 1 美分一次，一天最多 27 次。
- 清理线不再在 10 万 token 处反复触发，缓存还在时上下文会长到压缩线（15 万）才清；每次调用读取的 token 变多，按读取价算每次最多多付约半美分。
- 超过上限的工具结果，模型要多调一次取回工具才能看到后面的内容；`settings_list` 这类一次返回十几万 token 的工具不再把对话直接顶到压缩线。
- 缓存页判断“发过的内容被改写”不能直接拿现在的分块记录逐块比：这一轮附上的资料到下一轮会并成一块重新记，内容没变也会被当成改了（运维查询 49820534665 里 213 次对比有 98 次是这种，Claude 上这些调用实际读到了 98%）。实现时按“到每条消息为止的累计内容指纹”比。
- 对话中途换模型仍然会让下一轮全价重算（各家的缓存都按模型分，换过去的那一下省不掉），页面会单列这一项。
- 换到任何模型都不用改 Himawari 的代码就生效的：决定 4、5、6，以及回执里写明保留时间的模型的保活。做不到的有三种：保留时间没公布的模型不保活，隔久了照样重算（这类模型便宜，页面照实显示）；服务方根本不做缓存、或不回报读了多少缓存的，命中率只能照实显示；服务方有一种 Pi 还不会翻译的长档开关的，要等 Pi 支持（我们不自己拼请求，[ADR 0294](0294-building-on-pi.md)）。
- 改动涉及模型调用路径，PR 写“安全依据”并点名会跑的测试。
