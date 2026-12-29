---
status: active
document_type: adr
decision_status: accepted
approved_version: "723aa57e8b9b"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrNFCsnd7Ai6Nt3k8k8opPoU"
approved_at: "2026-12-28T10:01:14Z"
approved_choice: "照这版做"
implementation: in_progress
supersedes: ""
superseded_by: ""
amends: "docs/adr/0365-talk-with-himawari-in-full-duplex-voice-through-an-open-voice-front.md"
date: "2026-12-28"
covers: "packages/application/src/services/voice-call.ts, packages/platform-node/src/dialed-voice-front.ts, clients/apple/Sources/HimawariListen/VoiceCallAudio.swift"
verified_at: 32fef6001c2b0afac5a0146bd9d27931627a92f7
---

# ADR 0423：语音一点就聊，显卡在后面开

<a id="contents"></a>

## 阅读导航

- [要你定什么](#ask)
- [现在为什么慢](#now)
- [大厂怎么做](#others)
- [前提](#premises)
- [几条路比一比](#options)
- [决定](#decisions)
- [实现对照](#implementation-map)
- [代价和验收](#consequences)

<a id="ask"></a>

## 要你定什么

点语音后先由手机陪你聊，约 1 秒就能说；显卡在后面开，好了再换成更自然的声音。行不行？

<a id="now"></a>

## 现在为什么慢

根因是“显卡开机”挡在“开始聊”前面。显卡按秒租，没人用就关，每一通都要重新开机、读回模型，量过要 12～17 秒。继续压开机时间只能少几秒，做不到一点就聊；把两件事分开才是根上的改法。

```mermaid
flowchart LR
  A[点声波圆钮] --> B[手机听写、手机念<br/>快模型接话]
  A --> C[后面开显卡]
  B --> D{显卡好了<br/>而且没人在说话}
  C --> D
  D --> E[换成更自然的声音]
```

<a id="others"></a>

## 大厂怎么做

- [ChatGPT 语音](https://help.openai.com/en/articles/8400625-voice-mode-faq)：点图标、允许麦克风就开始说，帮助页没有等待开机的步骤。[Claude 语音](https://support.claude.com/en/articles/11101966-use-voice-mode)也是点了就说。它们有很多用户分摊一直开着的机器，这一句是推断。
- [LiveKit](https://docs.livekit.io/agents/multimodality/audio/) 的 instant connect 在连上之前先收音，连上再补送。我们已经这样做，它只解决“先说”，不解决“有人马上应”。

<a id="premises"></a>

## 前提

1. 接通要 12～17 秒：真打一通量到 17.2 秒（运行 52209866016）；14:24 JST 那通按显卡日志约 14 秒。
2. 主模型不能垫场：生产记录 12-24 起没用工具的 83 轮，从收到话到写出第一个字中位 8.0 秒。
3. 快模型能垫场：套餐里的 deepseek-v4.1-flash-fast 第一个字中位 0.48 秒、九成 0.97 秒（ADR 0402 的模拟电话考试，PR 1846）。语音前台的题还没用它考过。
4. 手机已有听写和朗读：`clients/apple/Sources/HimawariListenEngine/SpeechPipeline.swift`、`clients/apple/Sources/HimawariListen/SpokenReplyReader.swift`。
5. 显卡一直开着每天约 48 美元：[ADR 0404](0404-a-second-graphics-card-may-come-from-farther-away.md)。
6. ADR 0365 决定 9 写着“不悄悄换成差的模型”。本方案会先用差一点的声音，所以通话条上必须写出来。

<a id="options"></a>

## 几条路比一比

| 做法 | 点下去到能聊 | 多花的钱 | 代价 |
| --- | --- | --- | --- |
| **手机先陪你聊（推荐）** | 约 1 秒，估计 | 0 美元 | 头十几秒是 iPhone 自带的声音，中途变一次 |
| 显卡一直开着 | 约 1 秒，估计 | 每天约 48 美元 | 一天就超过一个月送的 30 美元 |
| 打开 App 就先开显卡 | 早开了才快 | 吃送的额度 | 多数时候打开 App 不是要打电话，白花 |
| 先不改 | 12～17 秒 | 0 美元 | 只修好卡住接不通 |

<a id="decisions"></a>

## 决定

1. **一点就能聊。** 麦克风一打开就算接通，显示“在听”，不再写“正在接通”。
2. **显卡没好之前由手机垫。** iPhone 听写，套餐里的快模型接话，iPhone 自带的声音念。它和语音前台一样只管听、说、寒暄、转交；要用记忆、查东西、办事的照旧交给主对话，权限和同意不变。
3. **你一开口它就停。** 两段都一样。
4. **显卡好了，等你们都停下来再换。** 前面说过的话一起交给它。通话条上写出现在是哪种声音。
5. **显卡一直没来也不断。** 接着用手机的声音聊，并写明原因。这个月送的额度用完时也这样，不再停用语音。
6. **自己仍付 0 美元。**
7. **先量再上。** 快模型用语音前台现有的题考，该办的一件不漏才用；真 iPhone 上量到：九成 2 秒内能开始说，停下后九成 3 秒内开口。不过线就带数据回来，不放宽。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `packages/application/test/voice-stand-in.unit.test.ts`「一接上就能说，不等显卡」；手机上：`clients/apple/Tests/HimawariCoreTests/VoiceConversationTests.swift`「testItIsListeningAsSoonAsTheMicrophoneIsOpenAndSaysWhichVoiceItUses」，反过来服务器没回应时「testAServerThatNeverAnswersIsSaidToBeOutOfReachInsteadOfListening」 |  |
| 2 | 已做 | `test/integration/device-voice-stand-in.test.ts`「[ADR-0423] answers before any graphics card is up, hands the errand over once, then lets the graphics card take over with what was said」；App 的代码连真服务器代码：`test/integration/device-voice-call-swift-client.test.ts`「[ADR-0423] talks in the phone's own voice when no graphics card comes, and says so」 |  |
| 3 | 已做 | `packages/application/test/voice-stand-in.unit.test.ts`「你一开口它就停，记到哪算哪，没说完的不当成说过」；手机上：`clients/apple/Tests/HimawariCoreTests/VoiceCallLineTests.swift`「cuttingInOnThePhonesVoiceStopsItAndNothingMoreOfThatReplyIsSaid」 |  |
| 4 | 已做 | `packages/application/test/voice-stand-in.unit.test.ts`「显卡好了，趁你们都停下来才换，前面的话一起交过去」和「换过来以后，你没开口它就不自己抢着说；念结果和接你的话照常」；真显卡打一通，14.3 秒时换过去，之后转交、念结果都对（运行 52315922700）；通话条：`clients/apple/App/UITests/VoiceCallTests.swift`「testACallStartsMutesLetsYouTypeAndEndsWithoutLeavingTheChat」 |  |
| 5 | 已做 | `test/integration/device-voice-stand-in.test.ts`「[ADR-0423] keeps talking through the phone when no graphics card comes, and says why」和「[ADR-0423] starts no graphics card once the credit is used up, and still talks」 |  |
| 6 | 没做 | 上线后读 Modal 记账，自付要是 0 | 2027-01-11 |
| 7 | 没做 | 考题 `evals/voice-stand-in/suite.json` 考过：47 句要办的事各考 3 遍，两场 282 次一次没漏（运行 52310620782、52311383286）；第一个字九成在 1.54 秒和 0.62 秒内，两场合起来 0.90 秒。真 iPhone 的两个时间没量 | 2027-01-11 |

<a id="consequences"></a>

## 代价和验收

代价：头十几秒的声音没那么自然，不会边听边应；多一段要维护的接话程序。回滚：配置里关掉，就回到等显卡。

验收：真 iPhone 上点一下，不等显卡就完成一问一答；显卡好了会换，正在说话时不换；反过来，故意不给显卡，通话不断，也不显示“正在接通”。
