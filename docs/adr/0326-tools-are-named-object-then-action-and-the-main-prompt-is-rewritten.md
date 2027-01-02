---
status: active
document_type: adr
decision_status: accepted
supersedes: ""
superseded_by: ""
date: "2026-12-06"
covers: "packages/prompt-catalog/src/chat.ts, packages/prompt-catalog/src/tools.ts, apps/agent-service/src/tool-guidelines.ts, apps/agent-service/src/production-run-policy.ts, apps/agent-service/src/production-runtime-tools.ts, test/integration/production-http-composition-process.test.ts, docs/prompts/**"
verified_at: "83ed6acf0034135ee8120adaf62f5397455be2b0"
---

# ADR 0326：工具按“对象_动作”命名，主对话提示词按大厂结构重写

<a id="contents"></a>

## 阅读导航

- [背景](#context)
- [前提](#premises)
- [决定](#decision)
- [实现对照](#implementation-map)
- [改名对照表](#rename-table)
- [业界怎么做](#industry)
- [放弃的做法](#options)
- [后果](#consequences)

<a id="context"></a>

## 背景

2026-12-06 Andy 要求把 Himawari 发给模型的全部系统提示词（告诉模型它是谁、怎么做事的那段固定文字）找出来一并优化。盘点清单和整份改法在 [系统提示词盘点](https://claude.ai/artifact/7zPKetLUK3GDHU1zbT4Dwy)，Andy 2026-12-06 22:58 JST 在文档评论里同意整份改法，分 4 个 PR 做，每个附改前改后分数。本 ADR 记第 2 个 PR 定下的几件事：主对话系统提示怎么写、工具叫什么名字、提示词里怎么称呼用户、`docs/prompts/` 里主对话那几份成品从哪来。

<a id="premises"></a>

## 前提

1. 工具名集合一变，对话的冻结记录下一轮就换新，不等压缩：`packages/application/src/services/thread-prompt-bundle-service.ts` 第 95 行“`if (!sameNames(record.identity.toolNames, identity.toolNames)) return "tool_set_changed";`”。
2. Pi（Himawari 用的 Agent 运行库）把每个工具的 `promptGuidelines` 去重后拼成系统提示里的“工具用法”一节，只有这一轮给了这个工具才出现：`apps/agent-service/src/tool-guidelines.ts` 按工具名挂上用法；`packages/runtime-pi/src/pi-runtime-adapter.ts` 把 `promptGuidelines` 交给 Pi。
3. 主对话的系统提示在 ADR 0321 之前有三段来源（身份、生产配置的文件安全一行、回答语言），ADR 0321 第 5 条把配置那一行搬进目录成了 `chat.file-safety`：[ADR 0321](0321-prompt-changes-reach-the-main-thread-and-get-evaluated.md#decision) 第 5 条“`systemInstruction` 的内容变成目录包里一条有编号的提示词”。
4. 生产机开了每人一台电脑时，`move_directory` 和 `save_copy` 不能打开：`packages/platform-node/src/strict-configuration.ts` 第 2116 到 2120 行“move_directory and save_copy work on the original host directory, so they cannot be enabled while tools run in each user's computer”；上线包开浏览器时一定写 `userComputers`（[scripts/delivery-mode/make-packet.py](https://github.com/sixianli/himawari-agent/blob/df23db950a/scripts/delivery-mode/make-packet.py) 第 547 行）。

<a id="decision"></a>

## 决定

1. **工具名一律“对象_动作”（Andy 2026-12-06 22:01 JST 定，22:19 确认复述）。**名字前半截是操作的东西，后半截是动作；动作词只用 `create`、`list`、`get`、`update`、`delete`、`cancel`、`search`、`open`、`start`、`stop` 这类常见词，同义的不混用。理由：模型和人都按名字找工具，同一个对象的工具排在一起、同一个动作在各处同名，选错的机会最少。只改模型看到的名字和程序里认名字的地方；能力编号（`capabilityRef`）、数据库里已存的操作名、过程步骤的旧键（`packages/gateway-contracts/src/process-step.ts` 旧键保留，旧记录照样显示）不改，免得旧数据对不上。依据“记忆可靠性”：改名不能让已经存下的记录读不出来。
2. **Pi 自带的工具不改名（Andy 2026-12-06 23:19 JST 在决定卡上选）。**`read`、`write`、`edit`、`bash`、`ls`、`grep`、`find` 是 Pi 和各家编码代理通用的名字，模型在训练里见得最多，保持原名。
3. **暂不改的两类。**一是 `save_copy`、`move_directory`：按前提 4，生产开着每人一台电脑，这两个工具在生产上开不了，模型看不到；它们的名字还写在执行合同和已存的操作记录里，改名要连带迁移，收益为零。2026-12-10 读回生产配置确认开着每人一台电脑后，这两个工具连同工作区副本已整段删除。二是 Himawari 给别的 agent 用的 MCP 接口（`find_memories`、`today_context`、`propose_memory` 等）：调用方的钩子和技能在 Andy 别的机器上按名字调，改名会让它们静默失效，所以保留现名（Andy 2026-12-07 00:55 JST 在决定卡上选“不改，保留现名”）。接进 Himawari 的外部 MCP 工具只加应用名前缀，后半截照原样（Andy 2026-12-06 22:19 JST）。
4. **主对话系统提示按大厂的结构重写。**顺序照 OpenAI 的提示词指南（角色和目标、指令、步骤、输出格式、示例、资料），每节用标题分开；每条要求写出理由，照 Anthropic 的写法。`chat.identity` 现在分七节：你是谁、资料和指令、记忆、安排工作量、做事和批准、主动、回答方式。原来单独的 `chat.file-safety` 和 `chat.answer-language` 并进“做事和批准”和“回答方式”两节，目录里删掉这两条；系统提示从此是身份加本轮能力两段。“安排工作量”一节写明：同一个问题问几个对象时，几次工具调用在同一次回复里一起发；用户交代了几件不同的事，或者要分别查清几样东西再比较，每件开一个子线程（这一条已由 [ADR 0369](0369-long-jobs-move-to-one-background-layer-with-the-whole-conversation.md) 决定第 3 条改成看每件活有多大：几步能做完的自己同时做，互不相干又要查很多步的才分开）；长内容先查齐想好再一次写成文件。这解决主对话把能并行的查询一件件串着做、一份网页反复重写的问题。这一节的写法改过三次，每次都由评测发现退步（见 PR 1059 说明里的评测一节）。
5. **只跟某类工具有关的用法写进那类工具的用法，不写在身份里。**回看以前、存记忆、设提醒、上网这四段用法（`tools.guideline.*`）挂在对应工具上（前提 2），这一轮没有这些工具时整段不出现，模型不会被告知去用不存在的工具。
6. **提示词不绑定某家模型（Andy 2026-12-06 21:09 JST）。**只写做事方式，不写某个模型的脾气和特性；以后换模型不用改提示词，评测跑配置里当时的主模型。
7. **发给模型的指令里称“用户”，不称“主人”，也不用“他”（Andy 2026-12-06 问为什么用“主人”后定）。**大厂提示词写的是 the user；当面称呼用设置里的称呼，由主人概况注入。`apps/agent-service/test/prompt-wording.unit.test.ts` 在发给主模型的几层里禁用“主人”。后台任务的提示词也改了，同一个测试拦着；只有记忆类（编号以 `memory.` 和 `eval.real-memory.` 开头的）有意保留“主人”：2026-12 试改过，记忆整理 9 轮失败从 2 次变成 6 次，级联修改的一道题从 9 次过 7 次掉到过 2 次，原因是题集里的记忆正文写的是“主人”，提示词改称“用户”后两边对不上（[提交 bc7a49908](https://github.com/sixianli/himawari-agent/commit/bc7a49908)；生产里已存的记忆怎么写，那次没有查）。
8. **`docs/prompts/` 里主对话的成品是真实请求的逐字副本（Andy 2026-12-06 要的硬门槛）。**`main-thread-system-prompt.txt`、`main-thread-tools.json` 和它们的 `.coding` 版本，不再由目录拼，而是由 `test/integration/production-http-composition-process.test.ts` 的 `[F9]` 测试装好真服务、经本机回环模型桩记下第一轮实际发出的请求，逐字节和仓库里的文件比对，不一致就失败；`PROMPT_DOCS_WRITE=1` 重跑这条测试重新生成。2026-12-22 起，合并队列的候选里不一致时由队列把该有的内容推回那个 PR 再测（[ADR 0292](0292-how-ci-runs-now.md#merge-queue)），main 上始终一致。这取代 [ADR 0321](0321-prompt-changes-reach-the-main-thread-and-get-evaluated.md#decision) 第 1 条里“按 `production-run-policy.ts` 的顺序拼出主对话系统提示”那半句；其余调用点照旧由目录拼。
9. **生效时间。**按前提 1，工具名集合变了，每个对话在上线后的下一轮换一次新提示词（不等压缩），缓存整段重算一次。这和 ADR 0321 第 2 条“压缩时换”不冲突：那条管只改文字的情况。
10. **子线程有自己的系统提示（第 3 个 PR）。**照 Claude Code 的子 agent 做法（<https://code.claude.com/docs/en/sub-agents>：“Subagents receive this system prompt plus basic environment details like the working directory, not the Claude Code system prompt”，做完“returns only the summary”），子线程不再拿主对话的系统提示：`subthreads.identity` 写它是替主对话在后台办一件事、不直接对用户说话、怎么列计划、交回什么（结论、依据和来源、拿不准的地方，不交中间过程）。“资料和指令”一节，“安排工作量”里同一个问题问几个对象就一次并行发、几个角度的查询一次发出，长内容先想好一次写成，以及批准、编号这几条，和主对话用同一段文字。做事规矩从任务说明（`subthreads.brief`）挪进系统提示，任务说明只留六栏。`production-run-policy.ts` 按这一轮是不是子线程选身份。子线程每次都是新对话，不改任何已发过的请求。
11. **压缩摘要照成熟做法重写（第 3 个 PR）。**`runtime.compaction.summary-instruction` 改成中文，按个人助理要接着办事的需要分节：用户要什么、用户原话逐字照抄且以原话为准（照开源项目 Hermes Agent 的上下文压缩程序）、做完了什么、还没做完的事（含在等的批准、开着的子线程和提醒的编号）、现在正在做什么、下一步、要原样保留的编号和网址（照 Hermes “Never paraphrase an identifier”）；写明不调用工具、只输出摘要（照 Anthropic 的压缩说明“tell the model not to call tools”）；已有摘要时在上面更新。“摘要只供参考、只回应摘要之后最新的消息、工具照常可用”（照 Hermes 的 `SUMMARY_PREFIX` 和 Codex 的 `summary_prefix.md`）写进主对话和子线程共用的“资料和指令”一节，每次都在，不靠模型自己写。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/integration/production-http-composition-process.test.ts`「[F9] docs/prompts holds byte for byte the system prompt and tools the main conversation sends${coding ? " with files and commands" : ""}」；`apps/agent-service/test/process-step-coverage.unit.test.ts`「[ICON-5] every tool Himawari can be offered has its own step name and icon, and no entry outlives its tool」 | |
| 2 | 已做 | `packages/runtime-pi/test/pi-builtin-tool-text.compat.test.ts`「keeps the Pi text that is right and appends the Himawari boundary」 | |
| 3 | 已做 | 不再出现「save_copy、move_directory」；MCP 接口保留现名：`test/integration/mcp-read.test.ts`「find_memories shows a memory saved as sensitive, with its password masked」 | |
| 4 | 已做 | `test/integration/production-http-composition-process.test.ts`「[F9] docs/prompts holds byte for byte the system prompt and tools the main conversation sends${coding ? " with files and commands" : ""}」；`apps/agent-service/test/production-model-composition.unit.test.ts`「keeps only rules in the system prompt and moves every changing value to the runtime environment」 | |
| 5 | 已做 | `packages/runtime-pi/test/pi-runtime-adapter.compat.test.ts`「[ADR-0326] puts a Himawari tool's guidelines into the system prompt next to Pi's tool list, and REVERSE: a tool without guidelines adds none」 | |
| 6 | 已做 | `npm run check:prompt-catalog`；`apps/agent-service/test/prompt-wording.unit.test.ts`「C2: every entry that uses 必须, 一律, 务必, 严格, MUST or CRITICAL has a reason in the manifest」 | |
| 7 | 已做 | 主模型和后台提示词都拦，记忆类有意保留：`apps/agent-service/test/prompt-wording.unit.test.ts`「C1: keeps 主人 out of what the conversation model reads, and Owner, Run, Handle and 筛掉 out of every model-facing layer except listed entries」 | |
| 8 | 已做 | `test/integration/production-http-composition-process.test.ts`「[F9] docs/prompts holds byte for byte the system prompt and tools the main conversation sends${coding ? " with files and commands" : ""}」 | |
| 9 | 已做 | `test/integration/production-http-composition-process.test.ts`「[PR-B] renews the frozen prompt once when web search is turned on and once when the model changes, and web_search, turned on with no use yet, is offered through tool_search [ADR-0360]」 | |
| 10 | 已做 | `apps/agent-service/test/production-model-composition.unit.test.ts`「[S1] gives a subthread run its own system prompt, and REVERSE keeps the main conversation's for every other run」；`apps/agent-service/test/prompt-wording.unit.test.ts`「lets a subthread's identity name only the tools every subthread is offered」 | |
| 11 | 已做 | `packages/runtime-pi/test/prompt-prefix.compat.test.ts`「[COMPACT-2] [ADR-0339-D5] starts the summary request with the last request byte for byte, then its reply and the instruction」；`packages/runtime-pi/test/prompt-prefix.compat.test.ts`「[COMPACT-3] never runs a tool when the shared summary request comes back as a tool call, and reports the failed compaction」 | |

<a id="rename-table"></a>

## 改名对照表

| 旧名 | 新名 |
| --- | --- |
| `recall` | `memory_search` |
| `memory_save` / `memory_forget` | `memory_create` / `memory_delete` |
| `reminder_set` | `reminder_create` |
| `schedule_task` | `scheduled_task_create` |
| `create_condition_task` / `update_condition_task` / `stop_condition_task` | `condition_task_create` / `condition_task_update` / `condition_task_cancel` |
| `execution_task_start` / `_status` / `_output` / `_cancel` | `background_task_start` / `_status` / `_output` / `_cancel` |
| `task_create` / `task_get` / `task_list` / `task_update` | `plan_item_create` / `plan_item_get` / `plan_item_list` / `plan_item_update` |
| `open_subthread` / `send_to_subthread` / `stop_subthread` / `view_subthread` | `subthread_open` / `subthread_send` / `subthread_stop` / `subthread_view` |
| `return_result` | `subthread_return` |
| `record_result` / `view_results` / `wait_result` | `result_board_post` / `result_board_read` / `result_board_wait` |
| `tell_main` / `tell_owner` | `main_thread_notify` / `user_notify` |
| `offer_options` | `reply_options_create` |
| `record_proposal_outcome` | `proposal_outcome_record` |
| `tool_result_recall` | `tool_result_get` |

<a id="industry"></a>

## 业界怎么做

- OpenAI 的 GPT-4.1 提示词指南给出的起步结构是“# Role and Objective”“# Instructions”“# Reasoning Steps”“# Output Format”“# Examples”“# Context”“# Final instructions”，并说可以按需要增删（<https://developers.openai.com/cookbook/examples/gpt4-1_prompting_guide>）。
- Anthropic 的提示词指南：“Providing context or motivation behind your instructions, such as explaining to Claude why such behavior is important, can give Claude more information about your goals”；另有一节 “Optimize parallel tool calling”，建议在提示里写明互不依赖的工具调用同时发（<https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices>）。这两条是写法，不针对某个模型，符合决定第 6 条。

<a id="options"></a>

## 放弃的做法

- 只改“选错过”的工具名：Andy 2026-12-06 22:01 JST 要全部按规则改，名字有一套规律比逐个看评测结果更好维护。
- 把 Pi 自带工具也改名：Andy 选了保留，理由见决定第 2 条。
- 在身份里写“用 X 工具做 Y”：这一轮没有 X 时，模型会去调不存在的工具（前提 2 的做法避免这个）。

<a id="consequences"></a>

## 后果

- 上线后每个对话下一轮重算一次缓存（决定第 9 条），之后照常命中。
- 新增工具时按“对象_动作”起名；`npm run check:new-tools` 照旧要 PR 说明写清为什么不并进现有工具。
- 改名前后的评测分数写在第 2 个 PR 里，题集是主对话的“安排工作量”题集（第 1 个 PR 加）和原有的工具使用题集。
