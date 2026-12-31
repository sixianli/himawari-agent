---
status: active
document_type: adr
decision_status: accepted
approved_version: "3bac16026280"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrLsZZsbboRFNLmBuSyij7te"
approved_at: "2026-12-31T00:55:41Z"
approved_choice: "同意，照方案改"
implementation: implemented
supersedes: ""
superseded_by: ""
amends: "docs/adr/0418-your-words-reach-the-job-at-once.md, docs/adr/0428-one-mind-one-voice-for-calls.md"
date: "2026-12-31"
covers: "packages/application/src/services/voice-call.ts, packages/application/src/services/said-while-working.ts"
verified_at: fd38b8cc1bb3bb6deca78fea994ba9013ffc8135
---

# ADR 0437：催一句、重复一句，算在同一件事里

<a id="ask"></a>

## 要定什么

**查东西时你催它，结果一出来就直接听到结果，不再先听一两遍“还在查”。**

例子（考试里编的一通，时间是量到的，运行 52825408887 的 p2 第 2 遍）：

| 从开头算 | 现在 | 改后 |
| --- | --- | --- |
| 0.4 秒 | 你：帮我看一下福冈周五的天气 | 一样 |
| 2.8 秒 | 你：福冈周五 | 一样 |
| 4.3 秒 | 你：就是天气怎么样 | 一样 |
| 8.8 秒 | 天气查到了 | 天气查到了 |
| 9.6 秒 | 它：还在查福冈周五的天气，查到马上告诉你 | 它写好就念：多云转雷阵雨，最高 17 度 |
| 12.6 秒 | 它：我正在查福冈周五的天气，查到了马上告诉你 | |
| 16.0 秒 | 它：多云转雷阵雨，最高 17 度 | |

照这一遍推算，结果早听到约 5 秒，没有量过。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户听到什么。** Google 的 Gemini Live 默认边查边聊：“function calling runs asynchronously (`NON_BLOCKING`) by default”；结果到了怎么处理由开发者选，其中一种是马上打断手上的话来说结果：“Interrupt what it's doing and tell you about the response it got right away”（<https://aistudio.google.com/docs/live-api/tools>）。OpenAI 也让模型边等边聊：“the model can continue a fluid conversation while waiting on results”（<https://openai.com/index/introducing-gpt-realtime/>）。两家都没写“用户只是催一句”时该怎么办。

**根因还是表面。** 根因。不是话说得不好，是两条已有的规矩碰在一起：

1. 判断只有两种答案：“改手上这件”和“另一件事”。催、重复、问做到哪了，都写明算“另一件事”，所以每句各开一轮单独答。
2. 通话里，做完的结果要等后面问的那几句先答完才念。

合起来就是：催得越多，结果来得越晚，而那几句“还在查”写的时候是真话，念的时候已经不是了。

<a id="premises"></a>

## 前提

| 前提 | 来源 |
| --- | --- |
| 催和问进度算“另一件事” | [runtime.ts 238 行](https://github.com/sixianli/himawari-agent/blob/fd38b8cc1bb3bb6deca78fea994ba9013ffc8135/packages/prompt-catalog/src/runtime.ts#L238)：“选 separate：……问做到哪了、还要多久” |
| 结果要等后问的先答 | [voice-call.ts 的 #readOn](https://github.com/sixianli/himawari-agent/blob/fd38b8cc1bb3bb6deca78fea994ba9013ffc8135/packages/application/src/services/voice-call.ts#L542)：排在后面、已经开始、还欠第一句的那几轮，都要先说 |
| 这条是同意过的 | [ADR 0428](0428-one-mind-one-voice-for-calls.md) 第 12 条的测试：“长活做完了，等刚问的那句先答，再念结果” |
| 判断把催的话判成“另一件事”，每句各开一轮 | 本机用固定答话的模型重现：判成“另一件事”时，两句各得一个“还在查”，结果第三个念。真模型那场的记录里也是三个不同的回答编号；它当时判了什么没有记下来，是推断 |

<a id="decisions"></a>

## 决定

1. **判断多一种答案：“还是这件事”。** 催、问做到哪了、把同一个要求再说一遍，都算这种。加了要求、改了要求，照旧当场听；真的另一件事，照旧单独答。分不清，照旧当另一件事。
2. **照旧马上答，结果先到就不答。** 你催的那句还是立刻去写“还在查”，久的事不会没人应。可只要那件的结果先到，还没开口的这句就停掉，直接说结果。已经开口的说完，不掐断。
3. **连催几句，只答最后一句。** 前面几句还没开口的停掉。
4. **打字也一样。** 结果先写出来了，就不再补一句“还在查”。停掉的那句在聊天里不留半截，你说的话都还在。

<a id="acceptance"></a>

## 怎么算做好

- 照上面那通的先后放一遍：旧代码失败，新代码只说一次结果。
- 判断题加催、重复、问进度各几类，中、日、英都有，每题三遍。原来的线不动：把另一件事当成改手上这件必须是 0，该当场听的认出九成以上。新加：把另一件事当成“还是这件事”必须是 0，因为那会让一个真问题没人答。
- 整通考试加一条线：结果到了以后，一句“还在查”都不许有。
- 反向：查得久时，催一句仍然马上有回应；边查边问“一打鸡蛋是几个”，两个答案都要听到。
- 考试花费估计 0.2 美元以内，走套餐。

<a id="risk"></a>

## 代价和风险

- 要动判断和通话排队两处，都有开关可退：判断不给新答案时，就是现在的样子。
- 判错的后果：把真问题当成催，那句会没有答案。所以分不清时一律照旧单独答，考试里这种错必须是 0。
- 不用装新包，只改服务器。

<a id="options"></a>

## 放弃的做法

- **只在规矩里写“别重复说还在查”：** 每句是分开写的，写的时候都不知道另一句，也不知道结果会先到。
- **催的话一律不答：** 查得久时，你会以为它没听见。
- **当成改要求，插进手上那件：** 要等手上这一步做完才读得到，久的事同样没人应。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/integration/owner-messages-inbox.test.ts`「[ADR-0437-D1] REVERSE: another matter is never taken back when the job answers」、`packages/application/test/voice-call.unit.test.ts`「[ADR-0437-D1] 反向：边查边问的另一件事，两个答案都念」 |  |
| 2 | 已做 | `test/integration/replayed-call.test.ts`「[ADR-0437-D2] says the result alone when the look-up is over before either urging was answered aloud」，换回原来的判断就失败；反向见同一文件「[ADR-0437-D2] REVERSE: a long job still gets its urging answered at once, then its result」 |  |
| 3 | 已做 | `packages/application/test/voice-call.unit.test.ts`「[ADR-0437-D3] 连催两句，前一句还没开口就只答后一句」、`test/integration/owner-messages-inbox.test.ts`「[ADR-0437-D3] of three in a row only the last is left to answer」 |  |
| 4 | 已做 | `test/integration/owner-messages-inbox.test.ts`「[ADR-0437-D4] typed urging is answered on its own, and is taken back without a trace once the job has answered first」 |  |
