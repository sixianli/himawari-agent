---
status: active
document_type: adr
decision_status: accepted
approved_version: "d6b7eb9efff4"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgr6jGXNuxBc2bV5ouu4UnaJf"
approved_at: "2026-12-29T10:39:38Z"
approved_choice: "照原型做"
implementation: in_progress
supersedes: ""
superseded_by: ""
amends: "docs/adr/0423-a-voice-call-answers-at-once-while-the-graphics-card-starts.md"
date: "2026-12-29"
covers: "clients/apple/Sources/HimawariCore/VoiceOwnerGate.swift, clients/apple/Sources/HimawariCore/VoiceOwnerEar.swift, clients/apple/Sources/HimawariListenEngine/CamPlusSpeakerEmbedder.swift, clients/apple/Sources/HimawariCore/Listening/Voiceprint.swift, clients/apple/Sources/HimawariListenEngine/VoiceCallTranscript.swift, packages/application/src/services/voice-call.ts"
verified_at: a230b32908095f580ff7041fcb1879ba66f87eb7
---

# ADR 0425：通话时用你的声纹，只听你的

<a id="ask"></a>

## 要你定什么

通话时，明显不是你的声音就不理；认不准的照旧当你说的。为此声纹要重录一次，念 3 句话。行不行？

可点的原型：<https://claude.ai/artifact/7BBEgb9NYhMTWnrGY3LwvA>（第 1 版）。

<a id="now"></a>

## 现在为什么会听错人

声纹（从声音里算出的一串数，用来认出是谁在说话）只接在“一直听着”功能上，语音通话没有接。所以旁边的人和电视里的人声都会当成用户说的，还会打断 Himawari。根因是缺了“是谁在说”这一步，不是某个界线没调好。

事故 I-261229-dft1 是另一种情况：噪声被写成了字。PR 1997 加的“是不是人声”挡这一种，它分不出是谁在说。

<a id="others"></a>

## 大厂怎么做

- Google 的 [Personal VAD](https://arxiv.org/abs/1908.04284) 把声音分成没人说话、目标用户在说、别人在说三类，只有目标用户的声音才往下送。
- ChatGPT 语音和 Gemini Live 有没有在通话里认人，没有查到官方说明。

<a id="premises"></a>

## 前提

1. 声纹现在只用在“一直听着”：`clients/apple/Sources/HimawariListen/ListeningController.swift` 的 `ownerScore`；通话的听写 `clients/apple/Sources/HimawariListenEngine/VoiceCallTranscript.swift` 不读声纹。
2. 声纹至少要 1 秒声音：`clients/apple/Sources/HimawariListenEngine/CamPlusSpeakerEmbedder.swift` 的 `minimumSeconds` 是 1。
3. 声纹文件只存算出来的数，不存录音：`clients/apple/Sources/HimawariCore/Listening/Voiceprint.swift`。换模型后旧的数不能用，只能重录。
4. 认错率（2026-12-29 实测，20 个人用手机录的公开普通话 [MAGICDATA](https://www.openslr.org/68/)，每人用 3 句录声纹，另取 15 句来考，混进风声和海浪声，声音比噪声大 10 分贝）：

| 模型 | 每句多长 | 界线 | 用户被误挡 | 别人漏进来 |
| --- | --- | --- | --- | --- |
| 现在的 WeSpeaker（英文录音练出来的） | 2 秒 | 0.20 | 1.9%（212 句） | 36.3% |
| 现在的 WeSpeaker | 1 秒 | 0.20 | 5.5%（293 句） | 28.4% |
| CAM++ 中文版 | 2 秒 | 0.30 | 1.4%（212 句） | 4.0% |
| CAM++ 中文版 | 1 秒 | 0.20 | 2.0%（293 句） | 11.4% |

   只有噪声、没有人声时，CAM++ 在 0.20 这条线上放进来 1.6%。
5. CAM++ 有现成的苹果版 [campplus-coreml](https://huggingface.co/FluidInference/campplus-coreml)，页面写明许可证跟上游；[上游](https://huggingface.co/funasr/campplus)标的是 Apache 2.0。App 会比现在大，约十几 MB，是估计。

这组数的局限：同一个人的录音是同一批录的，换天、换手机、换场合会更差；录音里没有电视声，也没有日语；CAM++ 的训练录音里有没有这一批，查不到；考的是另一种格式的同一个模型，不是在 iPhone 上跑的。

<a id="options"></a>

## 几条路比一比

| 做法 | 结果 | 代价 |
| --- | --- | --- |
| **换成 CAM++，只挡明显不像的（推荐）** | 2 秒的话，别人漏进来约 4% | 声纹重录一次，要出新包 |
| 用现在的模型 | 别人漏进来约 36%，三句放一句 | 不用重录 |
| 只认声纹，认不准的也丢 | 漏得最少 | “嗯”“停”不到 1 秒，会被丢掉 |
| 不做 | 旁边的人和电视照样算用户说的 | 无 |

<a id="decisions"></a>

## 决定

1. **先判断是不是人声，再判断是不是用户。** 前一步是 PR 1997。
2. **满 1 秒、明显不像用户的，不理。** 不显示成用户说的，不交给主对话，不记进记忆。
3. **不到 1 秒的，或者拿不准的，当用户说的。** 误挡用户比漏进别人更糟。
4. **不悄悄丢。** 聊天里留一行小字“听到别人说话，没理”，点“是我说的”就照用户说的办。
5. **别人出声时，Himawari 先停住；听出不是用户就接着刚才的往下说。** 用户一开口就停，这一点不变。
6. **声纹模型换成 CAM++ 中文版，声纹重录一次，念 3 句。** “一直听着”也用新的。没录声纹时和现在一样，谁说都听。
7. **声纹和判断都只在手机上。** 传给服务器的只有“不是用户”这个结果。不花钱。
8. **先量再打开。** 换模型后在 iPhone 上重跑这份公开录音，2 秒的话误挡用户不超过 2%、别人漏进来不超过 5% 才打开；不过线就带数据回来，不放宽。上线后看“是我说的”被点了几次。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/integration/speech-ear.test.ts`「只有零点三秒的短话也算人声」；`clients/apple/Tests/HimawariCoreTests/VoiceOwnerGateTests.swift`「steadyNoiseIsNotSomeoneSpeaking」 |  |
| 2 | 已做 | `clients/apple/Tests/HimawariCoreTests/VoiceOwnerGateTests.swift`「soundOfSomeoneElseBecomesSilenceOfTheSameLength」；`clients/apple/Tests/HimawariCoreTests/VoiceOwnerEarTests.swift`「wordsOfSomeoneElseAreNeverSentAndAreShownAsIgnored」 |  |
| 3 | 已做 | `clients/apple/Tests/HimawariCoreTests/VoiceOwnerGateTests.swift`「fewWordsAreTheOwnersWithoutAsking」「doubtIsSettledForTheOwnerWithinTwoSeconds」；`clients/apple/Tests/HimawariCoreTests/VoiceOwnerEarTests.swift`「aShortStopIsSentOnceTheOwnerFallsQuiet」 |  |
| 4 | 已做 | `clients/apple/Tests/HimawariCoreTests/VoiceCaptionsTests.swift`「someoneElsesWordsStandAsOneLineUntilTheOwnerSpeaksAgain」；`clients/apple/App/UITests/VoiceCallTests.swift`「testSomeoneElsesWordsAreOneSmallLineAndClaimingThemTakesItAway」 |  |
| 5 | 已做 | `clients/apple/Tests/HimawariCoreTests/VoiceCallLineTests.swift`「speechStopsForAVoiceNotYetKnownAndGoesOnWhenItIsNotTheOwners」「speechGoesOnByItselfWhenTheServerDoesNotStopIt」 |  |
| 6 | 已做 | `test/tooling/voiceprint-bundled-models.test.mjs`「[I-261129-030c] the voiceprint models ship inside the app with the pinned weights」；旧模型录的声纹不再用，设置里写“要重录” |  |
| 7 | 已做 | 声纹和打分都在 `clients/apple/Sources/HimawariListenEngine/CamPlusSpeakerEmbedder.swift`；`clients/apple/Tests/HimawariCoreTests/VoiceOwnerEarTests.swift`「wordsOfSomeoneElseAreNeverSentAndAreShownAsIgnored」证明别人的话只传静音 |  |
| 8 | 没做 | 先在 Mac 上用同一段代码量（`.github/workflows/voice-front-phone.yml` 选 owner），过线再出包；真 iPhone 上的结果和“是我说的”的次数上线后读回 | 2027-01-31 |

<a id="consequences"></a>

## 代价和验收

代价：每一句多一次计算；和用户声音很像的家人仍可能漏进来；朋友想一起聊时，要先删掉声纹。回滚：删掉声纹就回到谁说都听。

验收：真 App 上，用户说话照常接；反过来，放一段电视人声，不出现用户的气泡，也不排新任务，Himawari 停一下后接着说；用户只说“停”，它要停。
