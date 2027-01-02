---
status: active
document_type: adr
decision_status: accepted
approved_version: "332f8bbb9ec9"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrE5TKqeDKchcTanXTskbBbX"
approved_at: "2026-12-25T05:04:29Z"
approved_choice: "同意，照方案改"
supersedes: ""
superseded_by: ""
amends: "docs/adr/0387-the-main-thread-compacts-while-you-are-away-and-not-while-you-wait.md, docs/adr/0390-say-one-true-sentence-before-the-first-tool.md"
date: "2026-12-25"
covers: "packages/prompt-catalog/src/chat.ts, packages/runtime-pi/src/turn-material.ts, packages/runtime-pi/src/idle-compaction.ts, apps/agent-service/src/production-cache-keepalive.ts, apps/agent-service/src/developer-screens/speed.ts"
verified_at: b94f8f7c8fa74c07e35fcf30b305c8120f07d8d3
---

# ADR 0410：先开口再动手，聊到一半不停下来整理

<a id="ask"></a>

## 要定什么

**同意三处改法，让要用工具的回答也能在 10 秒内开口。**

| 出了什么事 | 现在 | 改成 |
| --- | --- | --- |
| 你让它查东西 | 常常闷头查完才说话 | 先说一句去查什么，再查 |
| 你让它做小游戏 | 把整个游戏想完才开口，等过 107 秒 | 先说一句做成什么样，建好文件夹，再慢慢想 |
| 一口气聊很多轮，对话太长 | 答到一半停下来整理旧对话，停过 23 秒 | 后台整理，你照常聊 |

你自己选的推理强度“低”不变，[ADR 0396](0396-the-main-conversation-keeps-one-model-and-only-self-contained-jobs-pick-their-own.md) 决定 3（“你选了具体的模型，就一直用你选的”）也不用改。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。**

- OpenAI 建议要花时间的任务先给一小段看得见的开场：“GPT-5.5 may spend time reasoning, planning, or preparing tool calls before emitting visible text. For longer or tool-heavy tasks, prompt the model to start with a short preamble.”（<https://developers.openai.com/api/docs/guides/prompt-guidance?model=gpt-5.5>）
- Anthropic 建议写明“Before your first tool call, say one short sentence”（出处见 [ADR 0390](0390-say-one-true-sentence-before-the-first-tool.md)）。
- 整理旧对话，Anthropic 有后台做法：“the compaction request runs while the conversation continues on its full history, and the swap waits until the block arrives”（<https://platform.claude.com/docs/en/build-with-claude/compaction-background>）。

**根因还是表面。** 前两处是根因，在测试里重现过，改了就好。第三处也是根因：整理本身不用省，但不该让人等着。

<a id="facts"></a>

## 事实

生产机 2026-12-18 到 12-25 12:12 JST，逐轮核对（运行 51715094783 和 51712857267，只读）。这七天要用工具又超过 10 秒的有 45 轮，32 轮在 ADR 0390 上线（12-23 20:30 JST）之前。上线后要用工具的 22 轮里，9 轮在 10 秒内开口，慢的 13 轮是：

| 原因 | 轮数 | 现在怎样 |
| --- | --- | --- |
| 没先开口，闷头查 | 7 | 决定 1 |
| 做东西前想太久，第一次调用就写了 3,846、14,148、21,088 个 token（模型计长度的单位） | 3 | 决定 2 |
| 整段对话被重拼成约 48 万 token | 3 | 事故 I-261223-y4bh，[PR 1719](https://github.com/sixianli/himawari-agent/pull/1719) 已修 |

**为什么写了规则还是不先说。** 对话里留着大量以前闷头查的轮次，模型照着学。用生产在用的 DeepSeek V4.1 Flash 低档、自编的题实测，每题 3 次：

| 对话历史 | 写法 | 先开口 | 最慢 |
| --- | --- | --- | --- |
| 以前都只是聊天 | 现在的 | 查东西 18/18 | 3.7 秒 |
| 以前 40 轮闷头查，还做过一次东西 | 现在的 | 查东西和做东西 1/30 | 其余 29 次没说一句就动手 |
| 同上 | 决定 1 加决定 2 | 30/30 | 3.7 秒 |

**为什么做东西前想那么久。** DeepSeek 总是先想完再说话，低档也不限想多久；知道电脑里有什么以后，它会把整份代码在开口前想完。重现时，两次做游戏想了 96 秒和 124 秒，一句话没说。换成决定 2 以后，做游戏和网页 9 次，最慢 2.9 秒；写行程 3 次，有一次仍要 15 秒。

决定 1、2 合起来，直接能答的 12 次全对，没有多余的开场；难题 12 次对 11 次。五次实测共 0.42 美元，走套餐（运行 51718951969、51721511236、51723678544、51725006192、51726249271）。

**聊到一半整理。** 开发者页把 10 轮算成“中途压缩”，其中只有 5 轮的压缩挡在开口前，另外 5 轮是开口以后才压缩。12-23 起中途线提高到 30 万以后，多数撞线是上面那个重拼缺陷造成的；正常聊到 30 万的有 1 次（12-25 11:31 JST，停了 23 秒）。12-25 12:21 JST 起歇 54 分钟就会整理，撞线会更少。但一口气连聊时，对话从 7.6 万长到过 26.6 万（12-23，8 轮），所以还会撞上。

<a id="premises"></a>

## 前提

1. 每轮资料里不重复附同样的话。`.agents/instructions/prompt-prefix.md` 第 2 条：“其余每种资料在这一代（两次压缩之间）里附过、内容没变就不再附”。决定 1 是这条的一个例外，只在需要时附。
2. 改了系统提示，压缩以后才生效。同一份第 6 条：“改了提示词文字只对新对话和压缩之后的第一轮生效”。
3. 现在的规则让模型先想好再写。`packages/prompt-catalog/src/chat.ts` 的 `DOING_LONG_FILES`：“先把资料查齐、想好结构，再用 write 一次写完”。决定 2 不改这句，只在它前面加一小步。
4. [ADR 0387](0387-the-main-thread-compacts-while-you-are-away-and-not-while-you-wait.md) 决定 1 写着“整理途中来了新消息或新事件，立刻放弃这次整理”，决定 2 定了中途线。决定 3 改的是这两处。

<a id="decision"></a>

## 决定

1. **历史里还看得见闷头做的轮次时，在你这条消息旁提醒一句。** 内容是：要先调工具才能答的话，先用一句短话说你去做什么，再调工具；以前有几轮没说，这次要说。有没有这样的轮次由程序看记录（那一轮先调了工具、前面没有字），不猜意思；等这些轮次整理掉了就不再附。
2. **做东西时，第一次回复只做两件小事。** 用一句话说准备做成什么样，再建好放它的文件夹；内容和代码等文件夹建好以后再想、再写。这条写进系统提示，对网页、小游戏、文档、代码都一样。
3. **聊到一半不停下来整理旧对话。** 一轮答完时，对话到了中途线的八成，就在后台写摘要；你开口也不停。写完在两轮之间换上，写摘要期间的新消息一字不改接在后面。只有下一次请求真的装不进模型窗口，才当场整理。后台没写成，对话原样不动，下一轮答完再试。
4. **开发者页只把挡在开口前的整理算成慢的原因。** 开口以后才整理的，不再算进“中途压缩以前的对话”。
5. **上线满 3 天读回。** 要用工具的回答里，九成要在 10 秒内开口；你等着的时候，整理次数要是 0。做不到就接着查，不算做完。

<a id="implementation"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `packages/runtime-pi/test/cache-keepalive.compat.test.ts`「is part of the newest message while a silent round is still in view」 | |
| 2 | 已做 | `apps/agent-service/test/prompt-wording.unit.test.ts`「asks the main thread for one sentence and the folder before any content」；`apps/agent-service/test/prompt-wording.unit.test.ts`「REVERSE: keeps it out of a subthread, which nobody is watching」 | |
| 3 | 已做 | `apps/agent-service/test/production-cache-keepalive.unit.test.ts`「starts when a round ends near the line, lets two messages through meanwhile and keeps their words after the summary」 | |
| 4 | 已做 | `apps/agent-service/test/developer-pages.unit.test.ts`「[I-261225-yftc] 开口以后才压缩的，不算中途压缩拖慢了开口」 | |
| 5 | 已做 | 2027-01-02 读回（[运行 53232414932](https://github.com/sixianli/himawari-agent/actions/runs/53232414932)、[运行 53226781718](https://github.com/sixianli/himawari-agent/actions/runs/53226781718)）：2026-12-31 00:48 JST 起要用工具的 77 轮里 76 轮在 10 秒内开口（12-26 到那时是 109 轮里 79 轮），76 轮先说了一句再动手；12-26 起 21 次整理都不在你等着的时候。同一时刻主对话换了模型，变快大半来自换模型，见 [ADR 0426](0426-answer-in-time-when-thinking-runs-long.md)「读回」。以后由每日核对看着：`test/tooling/prep-time-gate.test.mjs`「第一个字太晚时红，都在上限以内时通过」 | |

编码时定的细节：

- 只有主对话这样做。子线程没人等，照旧到中途线压缩。
- 提醒只看你发来的轮次；邮件这类外来的事闷头处理是对的，不算。
- 工具结果仍在中途线清理，所以一轮里用很多次工具时，对话不会一直涨到窗口满。
- 摘要写好时如果下一条消息已经带着旧对话发出去了，那一轮照常答完，再把同一份摘要换上，不重写、不再花一次钱。
- 上线或重启会丢掉还没换上的摘要，下一轮答完重新写。

<a id="options"></a>

## 放弃的做法

- **关掉思考：** 只快 0.6 到 2.2 秒；难题从 10/12 对降到 8/12；查东西先开口从全部降到 65%。
- **只写“先开口，别把细节想完”：** 做游戏仍要 28 到 43 秒，所以要给它一个小的第一步。
- **另找小模型先应一声：** 它不知道接下来真的会做什么（ADR 0390 决定 3）。
- **把正在想的内容摘成一行显示（ChatGPT、Claude 有）：** 要多调一次模型，还要改界面。先看决定 1、2 能不能达标。

<a id="consequences"></a>

## 后果

- 真正的答案不会更早到。做东西多一步建文件夹，做完会晚几秒。
- 提醒每次约 40 个 token。后台写摘要和现在停下来写的花费一样；换上后的第一轮，摘要后面的部分要重读一遍，按 DeepSeek 的价约 1 美分。
- 实测只用了 DeepSeek，历史约 4 万 token；生产上有 28 万，每次调用约多等 2 秒。Claude 额度恢复后，要单独看它的先开口率。

<a id="acceptance"></a>

## 怎么算做好

- 正向：历史里有闷头查的轮次，问一件要查的事，先看到一句话再查。让它写小游戏，10 秒内看到一句话。
- 反向：历史里没有闷头的轮次，请求里没有这句提醒。直接能答的问题，没有“我去查”这类开场。
- 正向：对话到了中途线的八成，后台写摘要时连发两条消息，两条都照常回答，换上后两条原话都在。
- 反向：没到八成不写摘要；写摘要失败时，对话一字不变。
