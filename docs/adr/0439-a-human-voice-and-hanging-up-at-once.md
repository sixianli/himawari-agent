---
status: active
document_type: adr
decision_status: accepted
approved_version: "05dc8e7cdca6"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrNPUSLpZ6EQ9y7huXF7bxR3"
approved_at: "2026-12-31T02:27:52Z"
approved_choice: "云端 Serena，每月约 0.6 美元"
implementation: in_progress
supersedes: ""
superseded_by: ""
amends: "docs/adr/0428-one-mind-one-voice-for-calls.md"
date: "2026-12-31"
covers: "clients/apple/Sources/HimawariListenEngine/PhoneVoice.swift, packages/application/src/services/sent-away.ts, apps/agent-service/src/production-sent-away.ts"
verified_at: ab012718cbc171bc2c62581ff5ac2ea9362e81e8
---

# ADR 0439：通话的声音像真人，叫它走马上挂

<a id="ask"></a>

## 要定什么

**通话换成像真人的声音，选哪一种由你听了定。同时把“退下”从约 5 秒缩到约 1 秒，去掉“念到一半停下了”那行字。**

先听：<https://claude.ai/artifact/BcCg3d7i2xAkhwKynEis5V>，同一句话四种声音，下面有改前改后的样图。

| 声音 | 自己付的钱 | 像不像真人 | 代价 |
| --- | --- | --- | --- |
| 甲：云端的 Qwen（阿里云新加坡） | 照最近的用量每月约 0.6 美元；每天听满 20 分钟约 4 美元 | 最好 | 要注册阿里云、绑卡；它要念的字会发给阿里云；多一次网络来回，没量过 |
| 乙：在 iPhone 上现做的 Kokoro（公开的小模型） | 0 | 比现在好，比甲平 | App 要多下载一个声音包；通话时多占约 0.7 GB 内存；要先在真 iPhone 上量过 |
| 现在：iPhone 自带的 | 0 | 机器味重 | |

费用怎么算：12-28 到 12-30 每天约 3 通、每通约 5 句，每句约 50 字，一个月约 2.3 万字。阿里云每 1 万字符 0.13 美元，一个汉字算 2 个字符。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户听到什么。**

- **声音：** ChatGPT 是一个模型直接听声音、出声音（<https://openai.com/index/hello-gpt-4o/>）。Claude 的手机 App 用 ElevenLabs 的云端声音，出处是 Simon Willison 摘的 Anthropic 2025 年 5 月的公告（<https://simonwillison.net/2025/May/31/using-voice-mode-on-claude-mobile-apps>）。都不是手机系统自带的声音。
- **叫它走：** 两家的说明里都只写了点按钮。Gemini：“tap End”（<https://support.google.com/gemini/answer/15274899?hl=en>）；Claude 一直开着，直到点 “Stop”（<https://support.claude.com/en/articles/11101966-using-voice-mode>）。用说的挂断是我们多做的，那就要快。
- **被打断：** OpenAI 的做法是把没念的那段字直接去掉：“will cut the audio at a given place and remove the text transcript for the unplayed portion”（<https://developers.openai.com/api/docs/guides/realtime-conversations>）。没有提到要另写一行“停下了”。我们保留整段字，因为没念完的你也许想看。

**根因还是表面。** 根因。

- 声音：不是挑错了声音，是系统给 App 用的中文声音里，没另外下载过的就只有这一档。
- 慢：不是没听懂。“退下”和别的话走同一条路，要等主对话的模型带着整段对话想完。10:43 那通里，它挂断前光等模型就用了 4.5 秒。

<a id="premises"></a>

## 前提

| 前提 | 来源 |
| --- | --- |
| “好吧退下”这句用挂断工具挂掉了，从确认说完到挂断 4.8 秒 | 生产记录，运维 run-trace 和 voice-calls，12-31 10:43 JST 那通：10:43:23.8 收到，10:43:28.6 挂断；之前还有约 0.5 秒在等停顿 |
| 那三条“念到一半停下了”都是真插话 | 同上：三次都是它还在念时，下一句话已经开始 |
| 判断模型答一题中位 0.5 秒 | [ADR 0428](0428-one-mind-one-voice-for-calls.md)：“实测，1701 次中位” |
| 停顿 0.4 秒先问，0.9 秒才算说完 | 同上，决定 10 |
| 现在通话里不用判断模型猜意思，是同意过的 | 同上，决定 1：“通话里也不再用判断模型猜你的意思” |
| App 自动挑装好的最好那个系统声音 | [PhoneVoice.swift 7 行](https://github.com/sixianli/himawari-agent/blob/c89403e558/clients/apple/Sources/HimawariListenEngine/PhoneVoice.swift#L7) |
| 阿里云的价钱、有 Serena 和 Vivian 两个声音 | <https://www.alibabacloud.com/help/en/model-studio/qwen3-tts-flash-realtime>、<https://www.alibabacloud.com/help/en/model-studio/qwen-tts-voice-list> |
| Kokoro 在 iPhone 16 Pro 上，做 1 秒声音要 0.08 秒，内存 676 MB | <https://github.com/soniqo/speech-swift/blob/main/docs/benchmarks/ios-coreml.md>。那是它的英文版还是中文版没写，你的 iPhone 上没量过 |
| 试听里两条 Qwen 是公开的 1.7B 模型录的，不是云端那一版 | 没有阿里云账号，录不了；声音同名 |

<a id="decisions"></a>

## 决定

1. **通话和聊天里的朗读，换成你在试听页选的声音，从头到尾一个人。** 选甲：云端 Qwen，声音是 Serena 或 Vivian（你在卡上选哪个就是哪个），每月自己付最多 1 美元，到了就从下一通起用回手机自带的，并告诉你。选乙：iPhone 上的 Kokoro，声音是女声一，不花钱。选“先不换”：声音照旧，只做第 2、3 条。不管选哪种，用不了时那一整通用手机自带的，不在中途换人。
2. **叫它走，马上挂。** 你停顿时，同时问一次判断模型，只问一件事：这句是不是叫它离开、结束通话。有把握是，就立刻挂断，不等主对话；没把握、没答上，照旧由主对话定。别的意思仍然一律不让判断模型猜。手上在办的事接着办。
3. **插话以后不再写“念到一半停下了”。** 整段字照样留着。

<a id="acceptance"></a>

## 怎么算做好

- **声音：** 先量再上。从拿到字到出第一声，中位 0.5 秒以内、九成 1 秒以内；同一批 30 句中文，听写核对念错的不多于现在。达不到就停下，带着数字告诉你。甲在服务器上量；乙在手机上由 App 自己量，不用你动手。
- **叫它走：** 判断题里，该挂的（退下、好吧退下、先这样、拜拜，中日英都有，考题另编）认出九成以上；不该挂的（别说了、对旁边人说走、说到别人退下）误挂必须是 0。服务器记下从说完到挂断的时间，中位 1.5 秒以内。
- **那行字：** 真 App 截图里没有它；通话中断、回答失败这类真要告诉你的提示都还在。
- 考试花费估计 0.1 美元以内，走套餐。

<a id="risk"></a>

## 代价和风险

- **误挂：** 比慢几秒更烦人，所以门槛定得比别的判断高，考试里必须是 0。
- **隐私：** 选甲，它要念的每句回答都会经过阿里云；你说的话不发。
- 声音和那行字要装新的 iPhone 包；“马上挂”只改服务器，可以先上。

<a id="options"></a>

## 放弃的做法

- **谷歌 Gemini 的免费声音：** 不花钱，但官方写明免费版的内容会拿去改进它的产品（<https://aistudio.google.com/docs/pricing>）。
- **用 Modal 每月送的 30 美元自己跑 Qwen：** 开显卡要十几秒，每通开头没声音，或者中途换人。
- **放在我们自己的服务器上跑：** 没有显卡，这边用 4 个处理器核心试，做 10 秒声音要 12 秒以上，跟不上。
- **请你去系统设置里下载更好的中文声音：** 免费，App 会自动用上，但仍不如上面两种。
- **用词表认“退下”：** 意思要交给模型判断，“他退下了”这种会误挂。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 没做 | 做了一半：服务器记账和每月 1 美元的上限：`test/integration/device-speech.test.ts`「[ADR-0439-D1] 云端声音每月有上限」。12 月 31 日 14:06 在生产上问，中转答“没有打开 qwen 这一家”，所以多久出第一声还没量到（运维 cloud-voice-probe）；手机上换声音写好了，量到够快才放进包里；Andy 2027-01-01 说语音先搁置，到期日顺延，他重新提起时再做 | 2027-03-31 |
| 2 | 已做 | `test/integration/replayed-call.test.ts`「[ADR-0439-D2] hangs up at once when told to leave, however slow the main conversation is, and says nothing」；`packages/application/test/voice-call.unit.test.ts`「[ADR-0439-D2] 反向：你又开口了，或者判断说的是前一句，都不挂」；考题 `scripts/evals/sent-away-live.eval.ts`；从说完到挂断的时间记在每通电话的 `hungUpAfterMs`，真机上的中位数还没有 | 2027-01-14 |
| 3 | 已做 | `clients/apple/App/UITests/VoiceCallTests.swift`「testCuttingInSaysSoOnlyUnderWordsThatStopThere」：接着往下说的那句下面没有字，真停在半句的那句下面有 | 2027-01-14 |
