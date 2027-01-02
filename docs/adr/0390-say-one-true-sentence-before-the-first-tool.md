---
status: active
document_type: adr
decision_status: accepted
approved_version: "66f5a49329b3"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrENAeqLgcEi349ukZ9ZxfCw"
approved_at: "2027-01-01T00:08:31Z"
approved_choice: "同意，按这个改"
supersedes: ""
superseded_by: ""
amends: ""
date: "2026-12-22"
covers: "packages/prompt-catalog/src/chat.ts, scripts/operations/production-ops.sh"
verified_at: "aa96d6e6381865341c04149b711415e566fedc9a"
---

# ADR 0390：要先查东西时，动手前先说一句真话

**上线后只有 9/22 的工具轮在 10 秒内开口，补救见 [ADR 0410](0410-say-first-and-never-stop-to-compact.md)（Andy 2026-12-25 同意）：** 旧对话里还有闷头做的轮次时每轮提醒一句；做东西时第一次回复只说一句、建好文件夹。本文的决定不变。

<a id="contents"></a>

## 阅读导航

- [两个问题的回答](#answers)
- [前提](#premises)
- [事实](#facts)
- [决定](#decision)
- [实现对照](#implementation)
- [目标](#target)
- [另外几条路](#options)
- [后果](#consequences)

“工具”指模型在回答途中能调用的动作，例如上网搜索、读邮件、看位置。给 Andy 看的示例页：<https://claude.ai/artifact/PUZaCr98vW79vBJXGpCYU1>。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。** Anthropic 给 Sonnet 5.6 的写法说明：“If your assistant uses tools, the model might say nothing until its tool calls finish. To show users something sooner, add this line to your system prompt: Before your first tool call, say one short sentence so that the user knows what you're looking for.”（<https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-6#show-text-before-tool-calls>）。给我们在用的 Sonnet 5.5 的说明也写着可以要求它在第一次调工具前说一句要做什么，“The model follows instructions like this”（<https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-5#ask-for-updates-at-set-points>）。OpenAI 的说明也建议这类任务先给一句简短的可见说明（<https://developers.openai.com/api/docs/guides/prompt-guidance?model=gpt-5.5>）。ChatGPT、Claude 两个 App 多久出第一个字，官方没有公布，查不到。

**根因还是表面。** 对“久久看不到字”是根因：模型不开口，是因为我们的提示词叫它不要开口。它不缩短真正答案到来的时间，那部分靠[另外几条路](#options)。

<a id="premises"></a>

## 前提

1. 写这份方案时，提示词只要求多步的事先说一句。[当时的 `packages/prompt-catalog/src/chat.ts`](https://github.com/sixianli/himawari-agent/blob/8150e3492711fd629fda3bf36c89d6e19a5c5cad/packages/prompt-catalog/src/chat.ts) 写着：“一两次查询就能答的事直接查，不加这句”。
2. 调工具前说的字已经会当场流到手机，并和后面的答案合成同一条回答。`packages/runtime-pi/src/pi-runtime-adapter.ts` 第 2331 行的 `onAssistantText` 和第 2480 行的 `answeredTexts.join("\n\n")`。所以不用改 App。
3. Sonnet 5.5 只有一两句以内的短话才是普通文字，更长的会变成默认为空的思考块：“Notes longer than a sentence or two come back as progress-update `thinking` blocks. Shorter remarks stay `text`.”（上面 Sonnet 5.5 那一页）。所以这句必须短。

<a id="facts"></a>

## 事实

生产机 2026-12-14 到 12-22，Andy 发的消息里有首字记录的 76 轮（运维动作 `run-timeline`，运行 50906770810 和 50979528161）：

| 这一轮 | 轮数 | 第一个字，中位 | 最慢一成 |
| --- | --- | --- | --- |
| 不用工具 | 31 | 3.7 秒 | 8.4 秒以上 |
| 用工具，先说了一句 | 3 | 3.4 秒 | 样本太少 |
| 用工具，闷头查完才开口 | 42 | 14.7 秒 | 74.3 秒以上 |

闷头查的 42 轮里，32 轮在开口前只调了一次模型，所以“把几个查询并到一次发”最多帮到另外 10 轮。能看到过程记录的 22 轮里，第一次动手的时刻中位是 5.5 秒；那句话写在动手之前，会比它更早。

<a id="decision"></a>

## 决定

1. 主对话里回 Andy 的话时，只要得先调工具才能答，就在第一次调工具的那次回复里先说一句短话，再发出工具调用。一两次查询的事也一样，删掉“不加这句”。
2. 这句话说这一次具体要做什么，例如“我看下你今天下午的日程和路况”。不说“稍等”“正在思考”这类空话，不说还没发生的结果，不说工具名。只说一句，后面每一步不再报告。
3. 这句话只由正在回答的那个模型写。程序不塞固定文字，也不另找小模型先应一声，因为它们不知道接下来真的会做什么。
4. 三种情况不加：能直接回答的；答完以后才顺手存记忆、挂选项的；被外来的事叫醒、不一定要开口的。
5. 每天的自动检查分开记两个数：第一句话出现的时刻，和真正的答案开始的时刻。答案变慢也要红，不能拿第一句话充数。
6. 动手前说的话，过期了就从气泡里收掉，写完的消息里也不留，分两次判断：
   - 正式的回答开始写时，判断模型只看那句话。只是“我先去查”就当场收掉。
   - 剩下的等回答写完再判一次，这次把写完的回答一起给判断模型看。那句话说的事回答里已经有了，或者只是半路的进度（例如“这个查到了，那个我再核对一下”），就收掉。回答里没有、收掉以后用户会少知道一件事的，留着，例如提醒、道歉、纠正、答应以后的事、问你的话。
   - 拿不准、判断没回来、后面没有别的话、正在通话，都原样留着。模型自己的记录和步骤页里那句话不删。

<a id="implementation"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `apps/agent-service/test/prompt-wording.unit.test.ts`「asks the main thread to say what it is about to do before its first tool call」；`apps/agent-service/test/prompt-wording.unit.test.ts`「REVERSE: no longer tells it to stay quiet for one or two lookups」 |  |
| 2 | 已做 | `apps/agent-service/test/prompt-wording.unit.test.ts`「asks the main thread to say what it is about to do before its first tool call」 |  |
| 3 | 已做 | `apps/agent-service/test/prompt-wording.unit.test.ts`「asks the main thread to say what it is about to do before its first tool call」：这句话只靠提示词，由回答的模型自己写，程序没有加固定文字 |  |
| 4 | 已做 | `apps/agent-service/test/prompt-wording.unit.test.ts`「keeps it out of rounds that need no sentence」；`apps/agent-service/test/prompt-wording.unit.test.ts`「keeps it out of a subthread, which does not talk to the user」 |  |
| 5 | 已做 | 两个时刻分开记、分开判：真正的答案开始，中位超过 16 秒或最慢一成超过 45 秒就红。上限取自生产：2026-12-31 00:48 JST 起 77 轮，中位 11.7 秒、最慢一成 30.9 秒起（[运行 53232414932](https://github.com/sixianli/himawari-agent/actions/runs/53232414932)）。`test/tooling/prep-time-gate.test.mjs`「[ADR-0390] 第一句话及时、真正的答案却太晚时也红；轮数不够时不判」 | |
| 6 | 已做 | 第一次判断：`packages/runtime-pi/test/opening-words.compat.test.ts`「[ADR-0390] takes the expired opening back as the answer starts, and keeps it out of the finished message」；后面每一步动手前又说的话也这样收：`packages/runtime-pi/test/opening-words.compat.test.ts`「[ADR-0390] takes back every expired sentence said between steps, and only those」；`packages/runtime-pi/test/opening-words.compat.test.ts`「[ADR-0390] REVERSE: keeps the opening when it still matters, when nobody could judge it, and when there is no judge」；`packages/application/test/thread-execution-watch.unit.test.ts`「[ADR-0390] an opening taken back does not return when the conversation is opened again while the answer is being written」；写完后连回答再判一次：`packages/runtime-pi/test/opening-words.compat.test.ts`「[ADR-0390] once the answer is written, takes back what it already says, judged against that answer」；`packages/runtime-pi/test/opening-words.compat.test.ts`「[ADR-0390] REVERSE: keeps what the answer leaves out, and what could not be compared with it」 |  |

<a id="target"></a>

## 目标

Andy 发出消息后，一半的回答在 5 秒内、九成在 8 秒内见到第一个字，用不用工具都一样算。上线后先看 3 天；要用工具的回答里先开口的不到九成，就算没做到，回来改。

<a id="options"></a>

## 另外几条路

| 做法 | 能省多少 | 花钱 | 现在怎么办 |
| --- | --- | --- | --- |
| 歇下来时才整理旧对话（ADR 0387） | 30 轮里有 4 轮，每轮少等 43 到 83 秒 | 见那份方案 | Andy 已同意，在做 |
| 工具按需加载，少带内容（PR 1492） | 没量过 | 不另花钱 | 上线后用同一口径比一次 |
| 几个查询一次发完 | 最多帮到 42 轮里的 10 轮 | 不花钱 | 提示词已经要求，不另做 |
| 调低思考强度 | 约四分之一的轮次开口前先想，会少等几秒 | 要付费评测 | 答案可能变差，先不做 |
| 更快的服务档 | 第一个字不会提前 | 更贵 | 不做：官方写明只快在写字速度，“not time to first token (TTFT)”，也不支持 Sonnet 5.5（<https://platform.claude.com/docs/en/build-with-claude/fast-mode>）；优先档已停售（<https://platform.claude.com/docs/en/api/service-tiers>） |

<a id="consequences"></a>

## 后果

- 语音通话里先说的那句会被念出来，所以通话里只在真的去办事时说，写法照 [ADR 0428](0428-one-mind-one-voice-for-calls.md) 的通话规矩。
- 每个要用工具的回答多一句话，多写约二三十个字。
- 真正的答案不会更早到。
- 系统提示词变一次，上线后的第一轮要重新读一遍整段内容，会慢一次。
- 可能说了要查却没查。上线后逐轮核对：说了第一句的回答，后面必须真的调过工具。
- 决定 2 的“后面每一步不再报告”有一个例外：下一步要停下来等用户点头、接手或登录时，先把已经有的结果说出来（[ADR 0397](0397-tell-what-is-done-before-stopping-for-the-owner.md)）。
- 不做付费评测：先跑现有的免费检查，再用生产记录核对。
