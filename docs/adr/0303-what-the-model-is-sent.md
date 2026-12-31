---
status: active
document_type: adr
decision_status: accepted
supersedes: "https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0084-himawari-identity-system-prompt.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0149-append-only-model-requests.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0161-keep-every-model-prompt-in-one-catalog-package.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0164-move-changing-values-out-of-the-request-head.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0165-freeze-the-request-head-per-conversation.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0166-prompt-wording-batch-1-system-and-tools.md"
superseded_by: ""
date: "2026-11-26"
covers: "apps/agent-service/src/production-run-policy.ts, packages/runtime-pi/src/pi-runtime-adapter.ts, packages/runtime-pi/src/runtime-environment-block.ts, packages/runtime-pi/src/pi-builtin-tool-text.ts, packages/prompt-catalog/prompt-manifest.json, apps/agent-service/src/cache-hit-monitor.ts"
verified_at: "7c8521fe5f55e7dd57c5bd52badd16eef647502e"
---

# ADR 0303：发给模型的内容怎样组织

<a id="contents"></a>

## 阅读导航

- [背景](#context)
- [决定](#decision)
  - [系统提示以 Himawari 的身份开头](#identity)
  - [只追加，会变的放最后](#append-only)
  - [按对话冻结系统提示和工具](#freeze)
  - [提示词都在一个目录包里](#catalog)
  - [提示词只写真话](#truthful)
- [实现对照](#implementation-map)
- [放弃的做法](#rejected)
- [后果](#consequences)

<a id="context"></a>

## 背景

发给模型的系统提示、工具定义、历史和资料怎样排列，原来分散在六份 ADR 里（0084、0149、0161、0164、0165、0166）。做法的理由和一手来源在 [模型请求的 KV 缓存规范](../kv-cache-guide.md)，每个会话必须遵守的规则在 [.agents/instructions/prompt-prefix.md](../../.agents/instructions/prompt-prefix.md)。这份 ADR 只记现在为真的决定。旧文全文在 `supersedes` 列的固定提交链接里。

KV 缓存指模型服务方对重复出现的请求开头做的缓存：开头一字不差的部分不用重算，更快也更便宜。

<a id="decision"></a>

## 决定

每条的细节在下面各小节。

1. **系统提示最前面是产品固定的身份说明。** 不用 Pi 默认的开头，不写主人的名字。
2. **发给模型的内容只追加，会变的放最后。** 系统提示和工具定义里没有会变的值；有阻断检查，生产上命中率低时写日志。
3. **每个对话冻结自己的系统提示和工具。** 只改文字的，老对话到下一次压缩之后才换；按需加载的工具由模型调出来时只在后面追加，不改冻结的开头（[ADR 0360](0360-the-main-thread-carries-only-the-tools-it-keeps-using-and-loads-the-rest-on-demand.md)）。
4. **所有提示词放在一个目录包里，改文字必须同时改清单。**
5. **提示词只写和代码对得上的话。** 产品拦下工具调用时，给模型一句看得懂的原因。

<a id="identity"></a>

### 系统提示以 Himawari 的身份开头

- 每轮系统提示最前面是产品代码固定的身份说明（`apps/agent-service/src/production-run-policy.ts`），之后是提示词目录包里的固定段（原来配置里的系统指令已按 [ADR 0321](0321-prompt-changes-reach-the-main-thread-and-get-evaluated.md) 第 5 条搬进目录包），不用 Pi 默认的“编程助手”开头。Pi 适配层用 `systemPromptOverride` 传入，自己带上工具简介和用法。
- 身份说明里不写主人的名字，对模型统一称“用户”（[ADR 0326](0326-tools-are-named-object-then-action-and-the-main-prompt-is-rewritten.md)）；名字来自记忆。

<a id="append-only"></a>

### 只追加，会变的放最后

- 已发给模型的内容不得改动、重排、删除，只能在末尾追加。原生历史存实际发出去的那条用户消息，资料块照留。
- 唯一会在存之前拿掉的是通话画面（[ADR 0401](0401-himawari-sees-what-you-show-it-during-a-voice-call.md) 决定 12）：跟着用户的话或 `view_look` 的结果进来的那张图，和紧挨在它前面、手机从图里认出的字（`<picture-words>`），永远排在那条消息的最后；这一轮的历史、办到一半的存档和保温用的请求存下来之前，由 `packages/runtime-pi/src/live-picture.ts` 拿掉，同一条里写着“带着一张画面，没有留下”的那句照留。所以图前面的每个字下一轮都一样，要重读的只有图后面那句答话。
- 系统提示和工具定义里没有会变的值。本轮时间、记忆、工作目录、可用命令等全部放在最后一条用户消息的 `<himawari-context>` 里；运行环境说明（`runtime-environment` 块）在对话第一轮和压缩后第一次整份发，之后只发有变化的小节（ADR 0387 决定 5）。
- 告诉模型新情况用追加消息，例如工具循环停止时追加一条固定的 `himawari.tool-loop.stopped` 消息。
- 阻断检查 `npm run check:prompt-prefix` 用真实 Pi 适配器和真实出口遮盖跑多轮对话，核对每轮请求的开头不变。生产上后续轮次缓存命中率低于 50% 时写日志 `cache.follow_up_low_hit`。

<a id="freeze"></a>

### 按对话冻结系统提示和工具

- 一个对话第一次组好的完整系统提示和工具数组按原样字节存进 `thread_prompt_bundles`，以后不再从字段重新拼。
- 只有工具名列表、模型、推理强度、回答语言之一变了，或同名工具的参数结构变了，才换新一代并留记录；能逐条消息带推理强度的模型（Pi 的模型目录标着 `supportsMidConvoEffort`）换推理强度不换代，因为开头没变（[ADR 0396](0396-the-main-conversation-keeps-one-model-and-only-self-contained-jobs-pick-their-own.md)）；只改提示词文字或参数说明，新对话用新文字，老对话在下一次压缩之后的第一轮换用新文字（[ADR 0321](0321-prompt-changes-reach-the-main-thread-and-get-evaluated.md)）：冻结记录写着冻结时的目录包版本和压缩位置，压缩位置变了就换新一代。
- 授权句柄带来的临时工具不进冻结记录。

<a id="catalog"></a>

### 提示词都在一个目录包里

- 所有发给模型的提示词放在叶子包 `packages/prompt-catalog`，每条有稳定编号、用途、所在层。中间夹运行时值的按段存，由 `renderPrompt` 填空，空位缺了或多了都报错。
- `packages/prompt-catalog/prompt-manifest.json` 记每条的哈希和改动原因；`npm run check:prompt-catalog` 核对改了文字必须同时更新清单。

<a id="truthful"></a>

### 提示词只写真话

- 系统提示和工具描述里每句描述系统行为的话都要对得上代码；Pi 内置工具里和 Himawari 实际行为不符的说明（`packages/runtime-pi/src/pi-builtin-tool-text.ts`）换成目录里的条目。
- 产品策略拦下工具调用时，模型看到一句看得懂的话：哪个能力不可用、不要重试、怎样告诉主人。

[返回目录](#contents)

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `apps/agent-service/test/prompt-rendering-golden.unit.test.ts`「keeps the conversation system prompt pieces」；`apps/agent-service/test/production-model-composition.unit.test.ts`「keeps only rules in the system prompt and moves every changing value to the runtime environment」 | |
| 2 | 已做 | `npm run check:prompt-prefix`；`apps/agent-service/test/prompt-catalog.unit.test.ts`「allows only listed slots and no dates, times or hashes in system prompts and tool definitions」；`apps/agent-service/test/cache-hit-monitor.unit.test.ts`「[I-66] reports a follow-up turn request whose hit rate is below the floor, and still records it」 | |
| 3 | 已做 | `test/integration/thread-prompt-bundles.test.ts`「[ADR-0321] keeps the frozen text across a catalog change and swaps it in at the first Run after a compaction」；`test/integration/thread-prompt-bundles.test.ts`「creates generation 1 for a new conversation and keeps its bytes when only the prompt text changes」 | |
| 4 | 已做 | `npm run check:prompt-catalog`；`apps/agent-service/test/prompt-catalog.unit.test.ts`「finds no prompt-like literal outside the catalog」 | |
| 5 | 已做 | `packages/runtime-pi/test/runtime-event-contract.unit.test.ts`「tells the model in plain words why %s blocked the call and not to retry」；`packages/runtime-pi/test/pi-builtin-tool-text.compat.test.ts`「C6 REVERSE: the Pi originals contradict Himawari and are reported」 | |

<a id="rejected"></a>

## 放弃的做法

- 每轮重新拼系统提示：任何一个字段变化都会让整段缓存失效。
- 存历史时把资料块换回主人原话：会改掉模型已经见过的开头，缓存从那一轮起全部失效（[I-66](../incidents-and-gates.md#incidents)）。
- 把提示词散在各个函数里：改了文字没人知道，也没法锁住。

[返回目录](#contents)

<a id="consequences"></a>

## 后果

- 同一对话的后续请求开头稳定，缓存命中率高。
- 改提示词文字对新对话立刻生效，老对话在它下一次压缩之后的第一轮用上；要立刻用上就手动换新。

[返回目录](#contents)
