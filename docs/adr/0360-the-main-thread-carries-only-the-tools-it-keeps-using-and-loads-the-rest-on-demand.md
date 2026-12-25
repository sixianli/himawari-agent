---
status: active
document_type: adr
decision_status: accepted
approved_version: "e6b3e1603540"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrAgY9QQ1vBTh8jCSnGub4Jc"
approved_at: "2026-12-23T15:07:02Z"
approved_choice: "同意，只修根因"
supersedes: ""
superseded_by: ""
amends: "docs/adr/0303-what-the-model-is-sent.md"
date: "2026-12-18"
covers: "packages/runtime-pi/src/pi-runtime-adapter.ts, packages/runtime-pi/src/configured-model-binding.ts, packages/runtime-pi/src/request-parts.ts, packages/prompt-catalog/src/tools.ts, apps/agent-service/src/production-magpie-models.ts, apps/agent-service/src/developer-screens/run.ts, scripts/operations/production-ops.sh"
verified_at: "f1a8d991d1feae32adf5477ecffe0a2297420f92"
implementation: implemented
---

# ADR 0360：主对话只常驻常用的几个工具，其余等要用时再在对话末尾补上

<a id="contents"></a>

## 阅读导航

- [两个问题的回答](#answers)
- [前提](#premises)
- [生产上的事实](#facts)
- [决定](#decision)
- [实现对照](#implementation-map)
- [预计效果](#expected)
- [上线顺序](#delivery-order)
- [放弃的做法](#options)
- [后果](#consequences)

本文的“工具定义”是每个工具的名字、说明和参数格式，每次调用模型都整份发过去，模型靠它知道能调哪些工具。“token”是模型计费和计长度的单位，一个汉字大约 1 个。“缓存”指模型服务方的提示词缓存：一次请求开头和上一次逐字相同的那一段，服务方按大约 5% 的价钱收（Claude Sonnet 5.5），开头一处变了，从那里往后全部按全价重算。“常驻”是这个工具的定义一开始就在请求开头里；“按需加载”是开头里不放，模型用“找工具”搜到它时，把它的定义追加到对话末尾。“一代”指 [ADR 0303](0303-what-the-model-is-sent.md) 里冻结的那份系统提示加工具：新对话或压缩之后才换新的一代。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。** 三家都是“常用的一开始就给，其余按需搜出来再补上，补在末尾不动开头”。Anthropic 的工具搜索（tool search）把不常用的工具标成 `defer_loading: true`，文档原话“Keep your 3–5 most frequently used tools non-deferred”，搜到的工具“appended inline as a `tool_reference` block in the conversation history. The prefix is untouched, so prompt caching is preserved”，还写了“Claude’s ability to pick the right tool degrades once you exceed 30–50 available tools”（<https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-search-tool>、<https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-use-with-prompt-caching>）。Anthropic 工程文章实测：工具定义从约 7.7 万 token 降到约 8,700，Opus 4.5 选对工具从 79.5% 升到 88.1%（<https://www.anthropic.com/engineering/advanced-tool-use>）。Claude Code 默认开着工具搜索，“Only tool names and server instructions load at session start”（<https://code.claude.com/docs/en/mcp> 的 Scale with MCP tool search 一节）。OpenAI 的 Responses API 同样有 `tool_search` 和 `defer_loading`，原话“When new tools are discovered by the model, they are injected at the end of the context window”“tool search is designed to preserve the model's cache”（<https://developers.openai.com/api/docs/guides/tools-tool-search>）。DeepSeek 官方接口也有同样的做法：在 Anthropic 兼容接口上 `deepseek-flash` 支持 `defer_loading`、`tool_reference` 和 `tool_addition`，原话“Loading a tool appends its schema after the existing history rather than rewriting the start of the request”，但 Chat Completions 接口“Not supported”，要换工具只能整份重发 `tools`（<https://api-docs.deepseek.com/guides/tool_calls/>）。用户看到的是：平常回答照常；偶尔要用不常用的工具时，过程里多一步“找工具”，多花一两秒；对话能聊更久才压缩。

**压缩之后怎么办（2026-12-23 补）。** Claude Code 2.1.76 修过同一个毛病，更新记录原话“Fixed deferred tools (loaded via `ToolSearch`) losing their input schemas after conversation compaction, causing array and number parameters to be rejected with type errors”（<https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md>）。OpenAI 自动压缩时把中途加进来的工具一起存下来，原话“The declarations survive repeated automatic compaction”（<https://developers.openai.com/api/docs/guides/compaction>）。用户看到的步骤页不改（2026-12-23 Andy 定）。

**根因还是表面。** 根因。现在每次请求把全部 55 个工具定义整份发出去，不管这一轮用不用；而生产上 12-07 以来 47 种被调过的工具里，一半以上只在 1 轮里用过，55 个里有 25 个一次都没被调过（见[事实](#facts)）。本方案改的是“发哪些定义、什么时候发”，不是删说明、调页面上的数。

<a id="premises"></a>

## 前提

1. 发出去的内容只追加，工具集合按一代冻结。`.agents/instructions/prompt-prefix.md` 第 4 条：“发过的内容（系统提示、工具定义、每一条历史消息）不改、不重排、不删，只在末尾追加。”第 7 条：“工具集合尽量不变：不能用的工具由执行端拒绝，不从列表里删。……要改这个取舍先出方案。”本 ADR 就是第 7 条要的方案：开头的工具列表照旧按一代冻结、一代内不变，新加的定义只追加在末尾。
2. 压缩线 15 万 token。`packages/runtime-pi/src/compaction-prefix.ts` 第 90 行 `COMPACTION_TRIGGER_CAP_TOKENS = 150_000`；[ADR 0285](0285-one-main-thread-subthreads-and-one-inbox.md) 第 8 条“上下文管理照搬 Anthropic 默认值。压缩在 15 万 token 时做”。Anthropic 阈值压缩文档的默认值正是 `{"type": "input_tokens", "value": 150000}`，最小 5 万（<https://platform.claude.com/docs/en/build-with-claude/compaction-threshold>）。Claude Sonnet 5.5 的上下文窗口是 100 万 token（<https://platform.claude.com/docs/en/about-claude/models/overview>）。
3. Pi 1.5.0 已经带了按需加载：`@earendil-works/pi-coding-agent` 的 `dist/extensions/tool-search/tool.js` 提供 `tool_search` 工具（BM25 排序，没有空格的中文先用 `Intl.Segmenter` 切词），搜到后 `setActiveTools` 把工具加进下一次调用，并作为一次工具变化记进对话；`@earendil-works/pi-ai` 的 `dist/api/anthropic-messages.js` 在模型的兼容设置 `supportsMidConvoSystemMessages` 和 `supportsMidConvoToolChanges` 都为真时，把后来加的工具写成对话里的 `tool_addition` 块（`inline-tools-2026-09-15`），请求开头的工具列表保持第一次那份再加一个永远不用的占位工具，注释原话“the cached prefix survives every tool change”。`dist/api/openai-completions.js` 只对支持 `supportsMidConvoToolAdditions` 的模型（注释里是 Kimi）这样做，其余接口工具一变就整份重发。
4. Magpie 转发这些块。`https://raw.githubusercontent.com/yetone/magpie/main/internal/gateway/anthropic.go` 第 544 行起：`case "tool_addition", "tool_removal", "tool_reference":` 注释“to Messages as they came”，并在上游是 Messages 接口时给工具保留 `defer_loading`（第 1819–1821 行）。主模型 `claude-2/claude-sonnet-5-5` 走的就是 `/v1/messages`（[ADR 0339](0339-the-main-thread-keeps-its-prompt-cache-warm-and-sent-history-stays-put.md) 的探测结果）。未核实：Magpie 是否把 `anthropic-beta: inline-tools-2026-09-15` 头转给上游，生产 Magpie 版本 v0.1.4796 是否已有这段代码。上线第 1 步先探测。
5. Himawari 现在会把对话里的工具变化丢掉。`packages/runtime-pi/src/pi-runtime-adapter.ts` 的 `himawariRequestHead` 用冻结的工具重建开头，并 `messages.filter((message) => message.role !== "system")`，Pi 记下的工具变化消息不会发出去；授权句柄带来的临时工具（同文件 [isHandleTool](https://github.com/sixianli/himawari-agent/blob/d983b7394ddbe3b8b34cf5085c9b99776e09d8e5/packages/runtime-pi/src/pi-runtime-adapter.ts)）是直接接在冻结工具列表后面发的，出现或消失时开头就变。
6. 开发者页的各部分大小是估算后按回执等比放大的。`apps/agent-service/src/developer-screens/run.ts` 第 260 行 `const scale = call.inputTokens && weight > 0 ? call.inputTokens / weight : 1;`。估算函数是 `compaction-prefix.ts` 的 `approximateTokens`（英文字符除以 3、其他字符除以 1.2）。
7. OpenCode Go 上的 DeepSeek 只有 Chat 接口，也不支持对话中途加工具。OpenCode Go 模型目录 <https://opencode.ai/inference/go/v1/models>（2026-12-18 06:5x UTC 读）里 `deepseek-v4.1-flash` 的 `api` 只有 `chat-completions`，其中 `capabilities.tools.updates` 是空列表；同一目录里 `kimi-k3` 是 `["add"]`，`claude-haiku-5-5` 的 `messages` 是 `["add","remove","replace"]`。所以“支不支持中途加工具”可以按每个模型从目录读，不用写死。
8. DeepSeek V4.1 Flash 缓存读极便宜。同一目录里它的价格：输入每百万 token 0.15 美元，缓存读 0.003 美元（只有输入的 2%），输出 0.6 美元；DeepSeek 官方价目一样（<https://api-docs.deepseek.com/quick_start/pricing>，非高峰价，高峰翻倍）。官方文档原话：改动不按需的那部分工具“does change the leading prompt, which can stop the previous cached prefix from matching”。

<a id="facts"></a>

## 生产上的事实

来源：运维动作 `tool-context`（PR 1413、1420），运行 50227443947（2026-12-18 04:49 UTC）读生产库；`task-tree` 运行 50207698167。主对话每次请求各部分的大小从 12-16 23:05 UTC 起才有记录（82 次调用），工具调用记录从 12-07 14:04 UTC 起（440 次）。

- 工具定义：最近一次请求 55 个，估算 28,087，按估算和回执之比折成实际约 4.1 万 token；最大的是 `browser` 约 3,300、`rule_create` 约 2,400、`mail_send` 约 1,500。82 次调用里工具定义占的估算中位 28,087、最少 25,277。
- 页面估算偏小：估算 ÷ 回执输入 token 的中位是 71%（10%～90% 分位 68%～73%）。截图里的 4.3 万是放大后的数，和这里一致。
- 工具用量：12-07 起主对话约 262 轮（`task-tree` 每天轮数相加），有工具调用的 100 轮。按用到的轮数：`web_search` 34、`bash` 19、`user_notify` 16、`mail_read` 15、`write` 9、`web_fetch` 8、`tool_result_get` 7、`browser` 6，其余都在 5 轮以下，24 种只在 1 轮里用过。55 个定义里 25 个这期间一次也没被调过（含 `rule_create`、`subthread_open`、`scheduled_task_create`、`condition_task_create`、`settings_change`、`memory_search`）。
- 工具集合在两天里换了三代：53 个（12-16 23:05 起）、50 个（12-17 00:00）、55 个（12-17 16:57 起）。每换一代，整段缓存从头重算。
- 压缩后丢工具（2026-12-23 23:24 JST，运维 run-trace 运行 51357699341）：23:21 那一轮刚用过改记忆、存记忆；下一轮读回对话时出错、整段重拼后超过压缩线，23:23 压缩（读回出错另行修）；23:24 这一轮又叫这两个工具，都得到“还没有加载，所以这一次没有执行”，随后各重叫一次才成。没执行的两次不带记忆正文，说明模型当时没看到参数格式，是猜着叫的。同一份记录里 21:51 到 23:33 的 20 轮只有这一轮这样。
- 以前的对话（截图里 8.1 万）：66 次有历史的调用里，历史估算中位 48,515，其中“以前各轮附的资料”（每轮附在你消息前面的时间、记忆、找回的旧对话、运行环境说明）中位 33,262，约占七成；工具结果中位 3,692、最多 32,300；你说的话中位 3,473；Himawari 回的话中位 1,927。

<a id="decision"></a>

## 决定

1. **常驻哪些工具由生产数据算，不写死。** 每换新一代（新对话、压缩后第一轮、工具名单变了）时，程序用最近 30 天的记录给每个工具算两笔账：常驻的代价 = 定义大小 × 每轮平均调模型次数 × 缓存读价，再加上它占着上下文让压缩提前的那份（定义大小 ÷ 压缩前可用于对话的量 × 一次压缩的实际花费，压缩花费从用途为压缩的调用记录读）；按需的期望代价 = 这个工具在多少比例的轮里被用到 × 加载一次的代价。加载一次的代价按这一代用的接口算：能在末尾追加的接口，是定义按全价写一次加多一次模型调用读整段上下文的缓存价；只能整份重发工具列表的接口（见决定 3），是整段上下文按输入全价重写一次加多一次调用。常驻代价大于按需代价的工具改成按需加载，其余常驻。式子里每个量都从 `model_usage_observations`、`model_request_parts`、`tool_call_observations` 读；价格和接口能力从模型目录读。新工具没有记录，按 0 次计，先按需加载。“找工具”本身永远常驻。
2. **加载走 Pi 自带的那条路，定义追加在末尾。** 用 Pi 的 `tool_search` 扩展搜，搜到后由 Pi 记一次工具变化；在支持的接口上（模型兼容设置 `supportsMidConvoSystemMessages` 和 `supportsMidConvoToolChanges` 为真，按 Magpie 模型目录的 `native_endpoints` 和探测结果给）发成 `tool_addition` 块。改 `himawariRequestHead`：保留工具变化消息，开头仍是冻结的工具列表。授权句柄带来的临时工具也改走同一条路，不再接在开头列表后面。
3. **不能在末尾追加的接口，搜到的工具在这一代里加进工具列表，代价算进决定 1。** 接口能不能在对话中途追加工具，按模型目录读（OpenCode Go 的 `api.<接口>.capabilities.tools.updates`、Magpie 的 `native_endpoints`，再用探测确认），不写死。不能追加的接口（例如现在 OpenCode Go 上 DeepSeek 只有 Chat 接口），走 Pi 在这种接口上本来的做法：`tool_search` 搜到后，从下一次调用起把这个工具并进工具列表，一直用到这一代结束。这一次会让整段缓存重写，所以决定 1 在这种接口上按重写的代价算，常驻名单会比能追加的接口长一些；名单仍然一代内只增不减，不来回换。开发者页工具定义一行写明这一代用的是哪种加载方式、这一代因加载重写过几次。不另造一个“万能调用”工具去绕。
4. **找工具用中文说明搜。** `tool_search` 的说明文字放进提示词目录 `packages/prompt-catalog/src/tools.ts`，用中文写；系统提示里按一代列出按需工具的名字和一句话用途（一代内不变），让模型知道有哪些可搜。搜到后，这个工具在这一代剩下的轮次里一直可用。
   - **压缩后不丢刚用过的。** 压缩后的新一代，常驻名单 = 决定 1 算出来的，加上这个对话在上一段（上一次压缩到这一次压缩之间）里真的叫过的工具。整段都没再叫过的，下一次压缩时放回按需。用过没有从 `tool_call_observations` 读，不写死名单。
   - **叫到还没加载的工具，算“没有执行”，不算失败。** 程序照旧当场把定义加载好、告诉模型下一步再叫一次；不拿模型猜的参数直接执行，因为它还没读过这个工具的说明和规矩。这样的一次不进出错统计。步骤页不动，照旧列出这一步。
5. **开发者页照实显示。** 工具定义一行分成“常驻 N 个”和“可按需加载 M 个（不占上下文）”；本轮或以前各轮加载进来的定义算在它所在的那一部分（以前的对话、这一轮里前几步），点开能看到是哪几个。各部分大小改用每部分自己的估算比例换算到回执，不再整体等比放大（工具定义是英文 JSON，和中文的估算误差不同）。
6. **压缩线不改，仍是 15 万。** 15 万是 Anthropic 阈值压缩的默认值，离 100 万的窗口很远，不是“快撑爆”；它是为了让上下文保持小、回答质量不掉。工具定义省下来的约 3.6 万 token 留给对话，同样的聊天要更晚才压缩。
7. **加门槛。** `check:prompt-prefix`（`packages/runtime-pi/test/prompt-prefix.compat.test.ts`）加用例：一代里中途加载工具、出现授权句柄工具时，每次请求仍以前一次请求开头；反向用例是把加载写进开头列表，检查必须失败。开发者页那一行加接口测试：常驻数、按需数和加载进来的工具要和请求里实际发出的一致。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `packages/runtime-pi/test/tool-residency.unit.test.ts`「keeps the tools used in most turns and loads the rarely used ones on demand where tools can be appended」；`apps/agent-service/test/cache-hit-monitor.unit.test.ts`「[ADR-0360] the monitored store still offers every method of the store it wraps, so tool usage for choosing resident tools is not lost」；2026-12-23 生产读回：主对话每次请求带 10 个工具，改之前是 56 个 | |
| 2 | 已做 | `packages/runtime-pi/test/prompt-prefix.compat.test.ts`「[ADR-0360] on an interface that takes tool changes mid-conversation, tools that come and go are appended at the end and every request starts with the one before it」；`packages/runtime-pi/test/prompt-prefix.compat.test.ts`「[ADR-0360] a rarely used tool is left out of the opening list, found with tool_search and appended at the end, and every request starts with the one before it」 | |
| 3 | 已做 | `packages/runtime-pi/test/prompt-prefix.compat.test.ts`「[ADR-0360] on an interface that cannot take tool changes mid-conversation, a found tool joins the tool list from the next call and stays there」；`packages/runtime-pi/test/prompt-prefix.compat.test.ts`「[ADR-0360] a model that refuses tool changes mid-conversation gets the tool merged into its list on the same request, and is not asked again」；`packages/runtime-pi/test/tool-residency.unit.test.ts`「keeps more tools resident where loading one rewrites the whole context」 | |
| 4 | 已做 | `packages/runtime-pi/test/prompt-prefix.compat.test.ts`「[ADR-0360] a rarely used tool is left out of the opening list, found with tool_search and appended at the end, and every request starts with the one before it」；`packages/runtime-pi/test/prompt-prefix.compat.test.ts`「[I-261223-cpcw] a tool this conversation called before the last compaction starts the new stretch in the opening list and runs on the first call」；`packages/runtime-pi/test/prompt-prefix.compat.test.ts`「[I-261223-cpcw] tools called at once before they were loaded are all told they did not run, and none of them counts as failed」；`packages/persistence-sqlite/test/tool-usage-stats.unit.test.ts`「[I-261223-cpcw] REVERSE: a tool not called again for a whole stretch is let go, and other conversations' tools are never kept」；`npm run check:prompt-catalog` | |
| 5 | 已做 | `apps/agent-service/test/developer-run-screens.unit.test.ts`「[ADR-0360] shows how many tools stay in the list, how many can be loaded and which ones, for a model that takes tools appended at the end」；`apps/agent-service/test/developer-run-screens.unit.test.ts`「[ADR-0360] for a model whose tool list has to be rewritten, the tools this generation loaded are counted apart and leave the loadable list」；`clients/apple/App/UITests/SettingsPagesTests.swift`「testToolDefinitionsShowWhichStayAndWhichCanBeLoaded」 | |
| 6 | 已做 | 这条后来改了：线由 [ADR 0387](0387-the-main-thread-compacts-while-you-are-away-and-not-while-you-wait.md) 放宽到 30 万，`packages/runtime-pi/test/prompt-prefix.compat.test.ts`「[COMPACT-4] caps the compaction trigger at 300K for a large window and leaves a small window on Pi's default」 | |
| 7 | 已做 | `packages/runtime-pi/test/prompt-prefix.compat.test.ts`「[ADR-0360] REVERSE: the check fails when a tool loaded mid-conversation is written into the opening tool list」；`packages/runtime-pi/test/prompt-prefix.compat.test.ts`「[ADR-0360] what is recorded about each call's tools is what the request really carried: opening list, tools left out, tools appended later」 | |

<a id="expected"></a>

## 预计效果

按[事实](#facts)里的数粗算（每轮约 2.2 次模型调用、上下文约 10 万 token、Sonnet 5.5 缓存读 5%、1 小时档写 2 倍）：常驻会剩 7 个（`web_search`、`bash`、`user_notify`、`mail_read`、`write`、`web_fetch`、`tool_result_get`），约 4,900 token；其余 48 个约 3.6 万 token 改成按需。12-07 以来用到这 48 个里任何一个的轮次最多 39 轮（约 15%），这些轮多一次“找工具”。实际名单由决定 1 的程序在换代时算，这里只是用现有数据验算的结果，和 Anthropic“常驻 3–5 个”同一个量级。

换成 OpenCode Go 的 DeepSeek V4.1 Flash（不能追加、缓存读 2%）验算：常驻 3.6 万 token 每次调用只花约 0.0001 美元，钱上几乎不计；重写一次约 10 万 token × 0.15 美元/百万 ≈ 0.015 美元。所以在 DeepSeek 上，决定 1 主要靠“占着上下文让压缩提前”那一项把少用的工具挪出去：压缩一次要把约 15 万 token 读一遍再写总结，工具定义少占 3 万多，同样的聊天压缩次数约少三分之一。按现有数据，用到按需工具的轮次约 15%，这些轮多一次缓存重写，平均每轮多花约 0.002 美元，多等的时间以探测实测为准。确切名单由程序按 DeepSeek 自己的价格和压缩记录算。

<a id="delivery-order"></a>

## 上线顺序

1. 探测：`production-ops` 的 `cache-probe` 加两种请求：带 `tool_addition` 和占位工具的请求、它之后的下一次请求，确认 Magpie 转发、返回 200、下一次读到整段缓存。不通就先修 Magpie 的转发（上游是开源项目），在那之前按决定 3 整份常驻。
2. 改 `himawariRequestHead` 保留工具变化，授权句柄工具改走追加，加决定 7 的门槛测试。
3. 决定 1 的算法和决定 4 的中文说明、系统提示里的按需工具清单。
4. 开发者页决定 5（界面改动先出可点原型给你看，同意后再写）。
5. 评测：用能力题集和长任务题集各跑开、关两遍，对比选对工具和完成率；开跑前报费用和用哪把 key。不降才在生产打开。

<a id="options"></a>

## 放弃的做法

- **只把说明写短。** 能省一些，但 25 个从没用过的工具照样每次发；Anthropic 说的“超过 30–50 个工具选错变多”也解决不了。说明里过长的部分在按需之后只在用到时才付钱。
- **用 Anthropic 服务方的工具搜索（Anthropic 文档里的 BM25 和正则两种服务方搜索工具）。** 少一次往返，但只在 Anthropic 接口上有，搜索在服务方、对中文说明的切词效果没公布，也换不了服务方；Pi 的 `tool_search` 在我们这边跑、各接口一样，结果追加的方式也是 Anthropic 文档认可的。
- **造一个“万能调用”工具，把要用的工具名和参数当参数传。** 所有接口都能用、也不破缓存，但模型调用时失去按参数格式约束输出，没有哪一家这样做；第三方 DeepSeek 插件 dsh-lazy-tools 在 Chat 接口上也是改工具列表、不用万能调用（<https://dsh-plugin.org/plugins/studyzy/dsh-lazy-tools>）。
- **一代内按本轮内容增删开头的工具列表。** 每变一次整段缓存重算，正是现在三代来回换的毛病。决定 3 只在真用到时只增不减，次数和代价由决定 1 管住。
- **DeepSeek 改走 DeepSeek 官方的 Anthropic 兼容接口。** 官方接口支持 `defer_loading`，加载不动开头，是 DeepSeek 上最好的做法；但要另开 DeepSeek 账号按量付费（单价和 OpenCode Go 相同），不再用 OpenCode Go 套餐额度。由你定；同意的话只是在 Magpie 加一条路由，本方案的决定 2 直接适用。
- **把压缩线调高（例如 30 万）。** 窗口够，但 Anthropic 的默认值就是 15 万，理由是上下文越长回答质量越差；先把不该占的地方让出来。

<a id="consequences"></a>

## 后果

- 每次请求少发约 3.6 万 token 的工具定义，开头更短，缓存写入和读取都便宜，压缩来得更晚。
- 约 15% 的轮次会多一次模型调用来找工具，这几轮慢一两秒、多付一次缓存读。
- 一次也没用过的 25 个工具仍然可以被搜到，不删功能；名单随使用变化，每换一代重算。
- “以前的对话”里约七成是以前各轮附的资料（时间、记忆、找回的旧对话），本 ADR 不改它。要不要让每轮少附重复资料，牵涉记忆怎么带进对话，另出方案。
- `.agents/instructions/prompt-prefix.md` 第 7 条要跟着改成：开头的工具列表按一代冻结；一代内新加的工具在能追加的接口上只追加在对话末尾，在不能追加的接口上并进列表、只增不减，代价按决定 1 算。
