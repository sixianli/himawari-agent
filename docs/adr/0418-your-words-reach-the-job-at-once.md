---
status: active
document_type: adr
decision_status: accepted
approved_version: "3363151f8da7"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgr8dkM9GipxwDUTTrLEhRr7V"
approved_at: "2026-12-28T07:27:13Z"
approved_choice: "同意，照原型做"
supersedes: ""
superseded_by: ""
amends: "docs/adr/0395-each-job-stays-under-the-message-that-asked-for-it.md"
date: "2026-12-28"
covers: ""
verified_at: 7fb148a959238813cf0a5a83e344b0e6027d6df9
---

# ADR 0418：你中途说的话，手上那件当场就听

<a id="ask"></a>

## 要你定什么

**它做到一半时你补一句，要不要当场停下手上的“想”和“写”，带着你的新话接着做？** 可点原型：<https://claude.ai/artifact/RBb4fY6dsYxijo8ZhhdqEa>

```mermaid
flowchart LR
  A["它在做，你又说一句"] --> B{"这句是改<br/>手上这件吗"}
  B -->|"是"| C["停下正在想、正在写的，<br/>半成品留着"] --> D["按新话接着做<br/>下面写：已插进，几点"]
  B -->|"另一件事"| E["单独答，<br/>手上的不受打扰"]
  B -->|"拿不准"| F["主模型来定，<br/>和现在一样"]
```

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做，用户看到什么。**

- ChatGPT：长时间的回答做到一半，点侧栏的 “Update” 补充要求，不重来、不丢进度（2025-11-05 上线，[TechRadar 的报道](https://www.techradar.com/ai-platforms-assistants/chatgpt/you-can-now-interrupt-chatgpt-as-it-learns-to-take-feedback-on-the-fly)；OpenAI 的原帖没有读到）。
- Claude Code：默认等手上的工具做完就读，没读到的话显示成灰色。要它马上听，按“现在就发”：能放到旁边的活 “moves to the background and keeps running, and Claude reads your messages in the same turn”；只是在写回答时，“Claude Code interrupts the turn and sends your messages next”（[官方文档](https://code.claude.com/docs/en/interactive-mode)）。
- Claude 和 ChatGPT 的手机 App 怎么显示“已经听到”，没有找到官方说明。

我们照“现在就发”的做法，但不让你多按一个键：是不是改手上这件，由模型判断。

**根因还是表面。** 根因。现在它只有做完一步才听得到新话，而“想”和“写”也算一步，一步可以有两分多钟。

<a id="facts"></a>

## 发生了什么

2026-12-27 做小游戏那次，JST（运维工具 run-timeline 的 GitHub 运行 52237013454，只有时间，没有内容）：

| 时间 | 发生的事 |
| --- | --- |
| 12:26:38 | 你让它做 |
| 12:26:39 到 12:28:58 | 它在想、在写，一口气 139 秒 |
| 12:28:12 | 你补了一句 |
| 12:28:15 | 等满 3 秒，另开一轮来看这句话 |
| 12:28:28 | 另开的那轮把话带给做游戏的那件 |
| 12:28:59 | 做游戏的那件才读到，离你说完 47 秒 |

最近四天，“它在做，你又说一句”而另开一轮的还有三次，旧的那件离下一次能听到新话分别要 96、83、9 秒（运行 52237207028、52237214486、52237222104）。日志不含内容，所以不知道这三次你是不是在改旧的那件。

所以“非要等上一条做完”这个诊断是**部分证实**：不用等整件做完，但要等完手上这一步，而且屏幕上没有任何一处告诉你听没听到。

<a id="root-cause"></a>

## 根因

1. **只有两步之间才听。** 模型一旦开始一次回答，就看不到后来的话；程序只在那一次结束时才把话递进去。
2. **先让路，再判断。** 现在先等 3 秒，另开一轮，由那一轮决定要不要带话，12-27 花了 16 秒。
3. **服务器没有告诉 App 这句话去了哪。** “接进同一轮”和“带给后台那件”都只记在库里。

<a id="premises"></a>

## 前提

| 编号 | 前提 | 来源 |
| --- | --- | --- |
| 1 | 只在一次回答结束时递话 | `packages/runtime-pi/src/pi-runtime-adapter.ts` 第 3383 行，只在 `turn_end` 之后执行：`for (const note of await stepEnds.take()) steerNote(note);` |
| 2 | 等满 3 秒就让路 | `apps/agent-service/src/production-owner-messages.ts` 第 168 行：`if (waitedLongEnough() && !steering?.finishingAnswer(head) && offered.withdraw())` |
| 3 | 带话由另开那轮的模型决定 | `packages/prompt-catalog/src/runtime.ts` 的 `BACKGROUND_JOBS_HEADER`：“最新这句话是在改、在补充其中一件时，用 background_job_tell 把话带过去” |
| 4 | App 收到的进度里没有“这句话被接进哪件、几点” | `packages/gateway-contracts/src/thread-contracts-v3.ts` 的 `threadRoundProgressSchema`，七个字段里没有 |
| 5 | Pi（我们用的 agent 运行库）会把中途停下的那次回答整个丢掉，不带进下一次 | `@earendil-works/pi-ai` 1.11.0 的 transform-messages.js 第 172 行：“Skip errored/aborted assistant messages entirely.” 所以半成品要我们自己带 |
| 6 | 长命令已经能放到旁边接着跑 | `apps/agent-service/src/production-background-commands.ts` |
| 7 | 意思交给模型判断，不用词表 | [长期规则](../../.claude/rules/owner-standing-rules.md#meaning-goes-to-the-model)：“判断用户一句话的意图、时效、是否明说、两句话是不是同一件事，一律交给模型” |
| 8 | 判断模型答一题的中位用时是 0.08 到 0.29 秒 | [ADR 0403](0403-judgments-leave-vercel-and-use-the-claude-plan.md) 的考试成绩，从 GitHub 的机器量的 |

<a id="decision"></a>

## 决定

1. **你一说话就判断，不先等 3 秒。** 判断模型看你这句、前面几句，和当时真正在做的每一件（现查，不写死），答“改哪一件”或“另一件事”。没把握、没答上来，就照现在的办法由主模型定；它定了带话，也走第 2 条。
2. **是改手上这件的，当场听。** 正在想、正在写的立刻停；已经想到的、写到一半的作为草稿一起带进去，接着做，不从头来。正在写给你的回答停在那里，已写的留着。后台的、子任务都一样。
3. **正在动手的步骤，看能不能停。** 电脑里的命令转到旁边接着跑，由它读完你的话再定留用还是停掉。搜索、读网页停掉，要用再看一次。已经在往外做的（发信、付款、提交、删外部的东西）不打断，做完这一步马上听。等你同意的卡，内容因此变了就收回，改好再问。
4. **做好的留着，两句打架时后说的算。** 接着改、从头来、还是不做了，由它照你的话定，动手前先说一句改什么、留什么。被后一句取代的要求，做完时明说；已经发出去撤不回的也明说。
5. **你那句话下面有一行回执，由服务器给。** 四种：“已插进「哪件」· 几点”，“这一步停不下来，做完就改”，“那件刚做完，正在照这句改”，“另一件事，单独答”。“已插进”只在带着这句话的请求真的发给模型时才写，几点就是那一刻。
6. **判错了一下就能改。** 点回执，看插进了哪件、从哪一步起、之前做好了什么；里面能改成“不是改这件”或“其实是改这件”。
7. **一条都不丢。** 先存下来再送。连发几句，各有各的回执。断线、重启、重复提交后照样送到，只送一次。那件已经做完的，自动开一轮，在成品上照你的话改。
8. **看得住、关得掉。** 从你说完到那件真的读到，超过 5 秒自动记成事故，往外做的那一步除外；5 秒读配置。配置里有一个开关，关掉就回到现在的做法，不用重新出包。

<a id="implementation-map"></a>

## 实现对照

决定 5 里回执写什么、决定 6 里从哪里改判，由 [ADR 0430](0430-answers-stay-with-the-question-they-answer.md) 决定 6 和 7 取代：读到了写“听到了”，单独答的不写，改判在长按菜单里。

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/integration/owner-messages-inbox.test.ts`「goes into the job at once, without the three-second wait or a round of its own, and says when it was heard」；`test/integration/owner-messages-inbox.test.ts`「REVERSE: when the judge is not sure, or gives no answer, the old way decides」 |  |
| 2 | 已做 | `packages/runtime-pi/test/cut-in.compat.test.ts`「[ADR-0418] [I-261228-tr1q] stops thinking at once when the owner changes the job, and takes the thought along」；`packages/runtime-pi/test/cut-in.compat.test.ts`「[ADR-0418] keeps the words already shown, and goes on after them」；`test/integration/project-pi-remote.test.ts`「[ADR-0418] [I-261228-tr1q] 写到一半说要改：当场停下，带着写了的接着做，只收尾一次，读到才记」 |  |
| 3 | 已做 | `apps/agent-service/test/production-background-commands.unit.test.ts`「[ADR-0418] the owner speaking sends the command on in the background at once; REVERSE: another command's owner words do not」；`apps/agent-service/test/production-runtime-tools.unit.test.ts`「stops a step that only looks something up, and tells the model why」；`apps/agent-service/test/production-runtime-tools.unit.test.ts`「REVERSE: a step that changes something is finished first, and the words are marked as waiting for it」；正等你同意的那件由主模型带话并决定收不收回旧卡，`test/integration/owner-messages-inbox.test.ts`「a job waiting for the owner's yes is left to the main model, at once」；项目电脑里自己跑的命令不能转到旁边，回执写“这一步停不下来”，`test/integration/project-pi-remote.test.ts`「[ADR-0418] 正在跑命令时说要改：不掐断命令，写明在等它，做完马上读到」 |  |
| 4 | 已做 | `test/integration/owner-messages-inbox.test.ts`「hears three in a row, two of them at odds, each once, in order, each with its own receipt」；要它先说改什么留什么、做完说明被取代的，写在提示词 `OWNER_WORDS_CUT_IN` 里 |  |
| 5 | 已做 | `packages/application/test/round-receipt.unit.test.ts`「says joined only once the job's own request carried the sentence」；`packages/application/test/round-receipt.unit.test.ts`「REVERSE: claims nothing for an ordinary message, an undecided one, or a job that gave up unheard」；App 上的样子由 `clients/apple/App/UITests/WordsReceiptTests.swift` 查 |  |
| 6 | 已做 | `test/integration/owner-messages-inbox.test.ts`「the owner says it was not about the job: the job is told to undo it, and it is answered on its own」；`test/integration/owner-messages-inbox.test.ts`「the owner says it was about the job after all: its own answer stops and the job hears it once」 |  |
| 7 | 已做 | `test/integration/owner-messages-inbox.test.ts`「words that arrive just as the job ends are answered in a new round on what it made」；`test/integration/owner-messages-inbox.test.ts`「sending the same change twice after a lost connection is heard once and keeps one receipt」；`test/integration/owner-messages-inbox.test.ts`「words already in the job's prompt after a restart count as heard with its first request」；`test/integration/project-pi-remote.test.ts`「[ADR-0418] 换版本前后带过来的话只送一次」 |  |
| 8 | 已做 | `test/tooling/prep-time-gate.test.mjs`「12 月 27 日那句 47 秒才读到会红，5 秒内读到就过」；`test/integration/owner-messages-inbox.test.ts`「REVERSE: with the switch off the change waits for the whole thought, as it did on 2026-12-27」 |  |

<a id="cost-and-risk"></a>

## 代价和风险

- **动了运行时。** 停下模型、带草稿接着做，在核心的 Agent 循环里。出问题就关第 8 条的开关。
- **多花的钱。** 每句话多一次判断，约 0.0001 美元（估算）；停掉的那一次已经写出来的字照样计费。都走套餐。
- **缓存不受影响。** 草稿和新话都接在最后，前面一字不改。

<a id="acceptance"></a>

## 怎么算做成

1. 先考两样，都用套餐，合计不超过 1 美元。判断：自编中、日、英各类插话，每题三遍，把“另一件事”当成改手上这件的必须是 0，该当场听的认出九成以上，认不出的走第 1 条的退路。带草稿：同一个做游戏的题，和“等这一步做完再读”比，看新要求有没有做到、总共用多久；带草稿更慢或做不到，就回来重新定第 2 条。
2. 自动测试照 12-27 的真实顺序放一遍，旧代码必须失败；再测断线、重启、重复提交、连发三句、两句打架、说完时刚好做完。
3. 真 App 上正向和反向各走一遍：改颜色，成品是新颜色，回执写着几点；问一句天气，做的那件不停，也不出现“已插进”。
4. 上线后读回真实的插话，从说完到读到都在 5 秒内。

<a id="options"></a>

## 放弃的做法

- **等手上这一步做完再听（现在的做法）。** 一步有过 139 秒。
- **每句话都打断。** 你只是问一句邮件，也会把手上的活停掉。
- **发之前让你选“改这件还是另开”。** 每句话多点一次，而你的话里已经说清楚了。

<a id="exam"></a>

## 考试成绩（2026-12-28，都走套餐，合计 0.61 美元）

- **判断（运行 52248880003）。** 把另一件事当成改手上这件 0/171，该当场听的认出 174/174，中位 0.09 秒。
- **带草稿（运行 52251301882、52253003563，DeepSeek）。** 从说完到做好的秒数，“等”是等这一步做完再读：

| 题 | 在这一步的哪里说 | 等 | 带草稿 |
| --- | --- | --- | --- |
| 网页 | 三成处 | 169 | 121 |
| 网页 | 七成处 | 116 | 71 |
| 长回答 | 三成处 | 125 | 109 |
| 长回答 | 七成处 | 104 | 60 |
| 小游戏，四遍 | 三成处 | 292、197、213、没做完 | 没做完、220、247、没做完 |
| 小游戏，四遍 | 七成处 | 228、139、156、没做完 | 259、133、147、142 |

“没做完”是 8 步以内没有收尾，两种做法都有。小游戏在三成处说时，带草稿两遍都慢约 30 秒，因为没写完的整份文件要重写。照“怎么算做成”第 1 条，这一点再问过 Andy，2026-12-28 18:08 JST 他选“照旧，当场停下”。写到一半的文件存进电脑再改，试过一次比带草稿文字慢，没有采用。
