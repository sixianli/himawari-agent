---
status: active
document_type: adr
decision_status: accepted
approved_version: "e44643241ef1"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrWC4cSoZVw8BoqWXxU745qR"
approved_at: "2027-01-01T03:33:12Z"
approved_choice: "同意，按方案做"
supersedes: ""
superseded_by: ""
amends: "docs/adr/0230-perception-records-and-memories-inferred-from-perception.md"
date: "2027-01-01"
covers: ""
verified_at: 2fd608c4d5f3c7067fc5926a01bfb975b81c082b
---

# ADR 0444：说一声名字就能聊，手不碰手机

<a id="ask"></a>

## 要定什么

**要不要给 Himawari 加一个“待命”：打开一次，以后喊“Himawari，明天几点开会”，一口气说完，它直接接话。**

可点原型：<https://claude.ai/artifact/AbnWWGbGxionoNmi5bxQJD>

**还没验：** 锁着屏、戴着 AirPods、放兜里、放桌上，在真 iPhone 上喊它，一次都没试过。下面凡是这几种的数都是估算或电脑上的小试。

**做不到的：** 苹果不给别家 App 像“Hey Siri”那样的系统唤醒。只有 Himawari 的 App 活着时才喊得应。手机重启、你把 App 划掉、App 更新以后，要再打开一次。待命时屏幕顶上一直有橙色麦克风点，去不掉。

| | 戴耳机 | 在兜里 | 在桌上 |
| --- | --- | --- | --- |
| 喊得醒吗 | 最有把握。电脑小试：近处清楚的 29 次全中 | 最难。小试：闷住的 29 次中 2 次 | 难。小试：旁边有人小声说话时 29 次中 8 次 |
| 怎么补 | 用耳机的麦克风，离嘴近 | 专门训练一个听得懂闷声的小模型 | 同一个小模型，再加远处的声音 |
| 声音从哪出 | 耳机里 | 手机喇叭，短短说 | 手机喇叭 |
| 旁人听得到吗 | 听不到它说的 | 听得到，私事改写进聊天 | 同左 |

小试用的是现成的公开小模型和合成的声音，说明现成的在兜里和桌上不够用，不能说明真手机上是多少。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。**

- **ChatGPT：** 没查到它有自己的唤醒词。要从锁屏小组件、快捷指令或 App 里点开，开着以后锁屏也能接着聊（<https://help.openai.com/en/articles/8400625-voice-mode>）。
- **Gemini：** 在 App 里点开，开着以后锁屏也能接着说（<https://support.google.com/gemini/answer/15274899?hl=en>）。
- **Siri：** 随时能喊，因为是系统自己在听（<https://support.apple.com/en-us/105020>）。
- **Claude、Copilot、Meta：** 没逐家核对官方说明，标“未核实”。

所以“喊一声就醒”在 iPhone 上，查到的这两家都没做。我们多做的这一步，代价是耗电和橙点。

**根因还是表面。** 根因。App 里早有“一直听着”，也认名字，但生产上靠喊名字办成的是 **0 次**。它先把周围每句话都写成字，再在字里找名字；中文听写常把 Himawari 写成“喜马拉雅”，就找不到了。听到了也只是另开一段新对话，念完就完，不能接着聊。改法是直接听这个名字的声音，醒了就接进你和它的主对话。

<a id="first-principles"></a>

## 从头想：叫醒到底是什么

叫醒只在传两件事：“我在跟你说话”，和“线已经通了”。线若本来就通着，就只剩第一件，说名字本身就够了。所以最好的叫醒是**没有单独的叫醒**：名字和要说的事连着说，不等它应声。

| 办法 | 开口前要做什么 | 等多久才能说（估算） | 手 | 会不会打扰旁人、弄错 |
| --- | --- | --- | --- | --- |
| 现在：掏手机、解锁、点电话 | 3 步 | 5 到 10 秒 | 要 | 不会弄错 |
| **名字和事连着说（推荐）** | 0 步 | 0 秒 | 不要 | 只多说一个名字；偶尔会乱醒 |
| 不喊名字，直接说事 | 0 步 | 0 秒 | 不要 | 每句话都得听懂、判断是不是对它说，旁人的话也会被送去判断，乱答最多。**只在聊着的时候用** |
| 先喊 Siri，再叫它 | 1 步 | 2 到 4 秒 | 不要 | 锁着屏能不能直接说，没验。**当后路** |
| 捏耳机、敲手机背面、锁屏按钮 | 1 步 | 1 到 3 秒 | 要碰一下 | 最安静，适合不方便出声时。**当后路** |
| 它先开口，你直接接话 | 0 步 | 0 秒 | 不要 | 它本来有话对你说时才有 |

<a id="decision"></a>
<a id="decisions"></a>

## 决定

1. **加“待命”。** 在语音那一页打开一次，就一直等着你喊，直到你关掉。它和“一直听着”是两件事：待命只认名字，不写字、不记事。“一直听着”开着时，认名字也换成这一套，原来在字里找名字的办法删掉。
2. **只在手机里认名字。** 手机上一个几 MB 的小模型只听一个词。喊到之前，声音只在内存里留几秒，不存、不写成字、不离开手机。没人说话时小模型也不跑，省电。
3. **名字后面的话一个字不丢。** 认出名字就轻响一声，不用等这一声。醒了以后就是一通现在的语音通话，在主对话里，规矩照 [ADR 0428](0428-one-mind-one-voice-for-calls.md)；这时你的声音才像现在打电话一样传到我们自己的服务器。
4. **聊着时不用再喊名字。** 一会儿没人说话，或者你说“退下”，响一声低的，回到待命。你听声音就知道它醒了还是停了，不用看屏幕。
5. **绝不再闷声扣下你的话。** 戴着耳机、声音近，直接算你说的。在兜里、桌上，声纹（听声音认人）只当参考：拿不准时照样醒、照样交给主对话，并标明“可能是旁人”。认不准的人问你的私事，它不念出来，写进聊天。花钱、外发、删除照旧要你同意。
6. **没戴耳机时，话短、私事不出声。** 手机喇叭说话旁人也听得到。能不能念由主对话判断，不能念就说一句“发到聊天里了”。
7. **待命断了就告诉你，并有后路。** 电话、别的 App 抢走麦克风，能自己恢复就恢复；恢复不了，发一条通知，点一下重新待命。后路只做一个系统动作“和 Himawari 说话”，Siri、AirPods 长按叫 Siri、敲手机背面、锁屏按钮都用它。
8. **不为它换掉你的音乐。** 耳机在放歌时，如果用耳机的麦克风会让音乐变成电话音质，就改用手机的麦克风，宁可难喊一点。
9. **省电由手机的情况定。** 低电量模式或手机太热时停下并告诉你，不闷声停。
10. **达不到线就不开。** 三种场景分开算。哪种没过[下面的线](#acceptance)，那一页就直说“放兜里还不灵”，不装作能用。
11. **不换模型，不多花钱。** 认名字在手机里做，训练用合成声音和公开的杂音。醒了以后和现在打一通电话一样。

<a id="acceptance"></a>

## 怎么算做好

**先在电脑和模拟器里走完整条路，真 App 连真服务器：** 喂一段“Himawari，明天几点开会”的录音，要看到它醒、整句没少字、在主对话里答、念出来、安静后回到待命。反过来喂“喜马拉雅山”、电视声、别人聊天，它不该醒。

| 看什么 | 过线 | 在哪量 |
| --- | --- | --- |
| 喊了就醒 | 戴耳机 95%；兜里、桌上各 90% | 先用没见过的录音考，再看真手机 |
| 乱醒 | 每 24 小时周围说话声不超过 1 次 | 先用录音考，再看真手机 |
| 喊完到轻响 | 中位 0.3 秒以内 | 真手机 |
| 名字后面的话 | 丢字 0 次 | 模拟器里逐字核对 |
| 耗电 | 待命每小时多用不超过 2% | 真手机 |
| 闷声扣下你的话 | 0 次 | 模拟器和真手机 |

**只有真手机才知道的，App 自己记、自己传回来，不用你试、不用你说：** 每次醒和没醒成的把握分数、十几秒内是不是又喊了一遍（多半是第一遍没听到）、醒了却没人说话（多半是乱醒）、声音从哪个麦克风来、断过几次、每小时掉多少电、后路在锁屏时开没开成麦克风。只传数字，不传声音。数字回来以前，一律写“真机未验”。

<a id="risk"></a>

## 代价和风险

- **答得还是慢。** 轻响不用等模型，但答案要等：上次真手机上 9 句，从说完到听见中位 6.0 秒，最慢 15.2 秒（12 月 30 日和 31 日）。之后改过几处，真手机上还没有新数。不换更快的模型也能做待命，只是每句要等几秒，等的时候耳机里有很轻的声音，你知道它在想。要天天爱用，这一段迟早要解决；换模型的事你说过先搁置，这里不动。
- **耗电。** 你的电池本来就不耐用。没有可信的公开数，只有卖这种技术的公司自己说每小时约 1% 到 2%。所以先量，超过线就不默认开着。
- **锁屏卡片最多挂 8 小时。** 苹果到时会收走它，App 在后台也不能随意再放一张（前提有出处）。所以醒没醒以声音为准，不靠卡片。
- **兜里可能就是不行。** 布料会把声音的高频挡掉。专门训练后还不过线，就如实写，兜里改用耳机或后路。
- **“只听你的声音”扣下你的话，** 已经先改掉并合进 main（提交 93beede4e3），待命照新的做法接。

<a id="options"></a>

## 放弃的做法

- **不做待命，只靠 Siri 转一手。** 每次多说一句、多等几秒，锁着屏还可能要你解锁。
- **继续先写成字再找名字。** 就是现在 0 次成功的做法，费电，还把旁人的话都传上去。
- **不要名字，什么话都听。** 旁人的每句话都要拿去判断，乱答最多。
- **系统的 Vocal Shortcuts**（辅助功能里的自定义口令，由 iPhone 自己听）：可能更省电，App 被划掉也在。但锁屏时能不能用，网上说法相反，官方没写。后路做好后它能直接用上，真机证明锁屏可用，再请你定要不要以它为主。
- **日本专用的侧边按钮：** 苹果从 iOS 26.2 起允许在日本长按侧边按钮开语音 App，但要把 Siri 换下来、人要在日本，还得动手。先不做。

<a id="premises"></a>

## 前提

| 前提 | 来源 |
| --- | --- |
| 你要的是不掏手机、不打字，兜里桌上也要能醒，叫醒这一下要从头想 | Andy 2027-01-01 11:45 到 11:46 JST 的三条语音 |
| 已有的“一直听着”在转出的字里找名字 | 写这份方案时的[名单](https://github.com/sixianli/himawari-agent/blob/2fd608c4d5f3c7067fc5926a01bfb975b81c082b/clients/apple/Sources/HimawariListenEngine/Resources/listen-names.json)和[找名字的代码](https://github.com/sixianli/himawari-agent/blob/2fd608c4d5f3c7067fc5926a01bfb975b81c082b/clients/apple/Sources/HimawariCore/Listening/NameCall.swift)，照本方案已删掉 |
| 听到后另开一段新对话 | [ListeningController.swift 620 行](../../clients/apple/Sources/HimawariListen/ListeningController.swift)：`api.createThread` |
| 喊名字办成 0 次 | 生产只读查询，运行 53078356970：`perception_command_utterances=0`，同时听到过 121 句 |
| 戴 AirPods 喊名字不等声纹，放一旁的手机要声纹 | [ADR 0230](0230-perception-records-and-memories-inferred-from-perception.md) 决定 4。本方案第 5 条改掉后半 |
| 通话时声音传到服务器 | [VoiceOwnerEar.swift 67 行](../../clients/apple/Sources/HimawariCore/VoiceOwnerEar.swift)、[VoiceCall.swift 183 行](../../clients/apple/Sources/HimawariCore/VoiceCall.swift) |
| 不能等到喊了才从后台打开麦克风，要一直开着 | 苹果：“usually occurs when an app starts a mixable recording from the background”（<https://developer.apple.com/documentation/coreaudiotypes/avaudiosession/errorcode/cannotstartrecording>） |
| 系统动作在锁屏时能运行 | `alwaysAllowed`：“at any time, including when the device is locked”（<https://developer.apple.com/documentation/appintents/intentauthenticationpolicy/alwaysallowed>）。能不能同时打开麦克风：**未核实，真机未验** |
| 锁屏卡片 8 小时上限，一般要 App 开在屏幕上才能放 | “A Live Activity can be active for up to eight hours”“In general, your app needs to be in the foreground to start a Live Activity”（<https://developer.apple.com/documentation/activitykit/displaying-live-data-with-live-activities>） |
| 敲手机背面能跑快捷指令 | <https://support.apple.com/en-us/111772>。锁屏时、在兜里：**未核实** |
| Vocal Shortcuts 由 iPhone 自己听 | “Audio is processed on device”（<https://support.apple.com/guide/iphone/use-vocal-shortcuts-iph7f242ea2c/ios>）。中文、锁屏、AirPods：**未核实** |
| 侧边按钮只限日本 | “you must physically be located in Japan”（<https://developer.apple.com/documentation/appintents/launching-your-voice-based-conversational-app-from-the-side-button-of-iphone>） |
| 耳机麦克风会不会影响你的音乐 | 有高音质录音接口（`bluetoothHighQualityRecording`），你的耳机支不支持：**未核实**，由 App 查 |
| 能自己训练只认一个名字的小模型 | 公开做法用合成声音训练（<https://github.com/kahrendt/microWakeWord>）。对 Himawari 能到多少：**没试过** |
| 小试的数 | 本线程自己在电脑上跑：sherpa-onnx 的公开中英小模型，合成声音；中文口音的名字 29 次全中，日文腔 27 次全没中，“喜马拉雅山”等 17 句没误认，23 分钟别的录音乱醒 0 次 |

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `clients/apple/Tests/HimawariCoreTests/StandbyTests.swift`「staysOffUntilTheOwnerTurnsItOn」「turningItOffClosesTheMicrophoneWhateverItWasDoing」；`clients/apple/App/UITests/SettingsPagesTests.swift`「testStandbyIsOffUntilItIsTurnedOnAndEachPlaceSaysHowWellItWorks」。在字里找名字的代码和名单已删 |  |
| 2 | 已做 | `clients/apple/Tests/HimawariCoreTests/StandbyTests.swift`「keepsOnlyTheLastSeconds」；服务器只收数字：`test/integration/standby-facts.test.ts`「[ADR-0444-D2] REVERSE: words or sound cannot be sent along; only the named numbers are taken」 |  |
| 3 | 已做 | `clients/apple/App/UITests/EndToEndTests.swift`「testCallingHimawariByNameStartsTalkingInTheMainConversationAndOtherWordsDoNot」；`clients/apple/Tests/HimawariCoreTests/StandbyTests.swift`「dropsTheNameAndKeepsEveryWordAfterIt」「sendsNothingFromBeforeTheWords」；接通前说的话也送到：`clients/apple/Tests/HimawariCoreTests/VoiceCallLineTests.swift`「whatWasSaidBeforeTheCallConnectedReachesTheServerFirst」。真机未验 |  |
| 4 | 已做 | `packages/application/test/voice-call.unit.test.ts`「[ADR-0444-D4] 说完安静 15 秒就退下；喊了没说话 8 秒就退下」「[ADR-0444-D4] 反向：它还在想、在办时不退下，答案照样念出来；点电话打的那种照旧等 3 分钟」；`clients/apple/Tests/HimawariCoreTests/StandbyTests.swift`「goesBackToWaitingAfterACall」 |  |
| 5 | 已做 | `test/integration/voice-call-hearing.test.ts`「[ADR-0444-D5][ADR-0444-D6] keeps with each sentence whether everyone hears the answer, and asks ahead with the same words」；`clients/apple/Tests/HimawariCoreTests/VoiceCallLineTests.swift`「aCallStartedByTheNameSaysWhoWasHeardAndSaysItAgainAfterALostConnection」；ADR 0230 决定 4 的后半已改 |  |
| 6 | 已做 | `packages/application/test/voice-call.unit.test.ts`「[ADR-0444-D6] 从喇叭念的那一句，写进聊天的几行一个字也不念，边写边念时也不漏」「[ADR-0444-D6] 反向：戴着耳机的那一句，引用的几行照常念」；`clients/apple/Tests/HimawariCoreTests/VoiceCallLineTests.swift`「takingTheHeadphonesOffStopsWhatIsBeingReadSoTheRoomDoesNotHearIt」 |  |
| 7 | 已做 | `clients/apple/Tests/HimawariCoreTests/StandbyTests.swift`「triesAgainBeforeSayingThatItStopped」「plansTheWarningBeforeItCanBeSuspended」；`clients/apple/Tests/HimawariListenUITests/StandbyCommandCenterTests.swift`「askedToTalkBeforeTheAppIsSetUpItWaitsForIt」。锁屏时能不能用系统动作打开麦克风：真机未验 |  |
| 8 | 已做 | `clients/apple/Tests/HimawariCoreTests/StandbyTests.swift`「neverMakesMusicWorse」。真机未验 |  |
| 9 | 已做 | `clients/apple/Tests/HimawariCoreTests/StandbyTests.swift`「lowPowerNeverCutsACallShort」「saysSoWhenItMayNotUseTheMicrophone」；`clients/apple/Tests/HimawariListenUITests/StandbyCommandCenterTests.swift`「everyReasonStandbyStoppedHasItsOwnWords」。耗电真机未验 |  |
| 10 | 已做 | 考试（2027-01-02，电脑上，没拿来训练过的录音）：24.2 小时别人说话，乱醒 0 次；每种场景 800 句合成的喊声，戴耳机 95.0%（过线，打开），桌上 88.8%、兜里 79.3%（没过线，写“还不灵”）；从名字说完到认出来，中位 0.10 秒。成绩写在 `clients/apple/Sources/HimawariListenEngine/Resources/name-ear.json`，没过线就不说灵：`clients/apple/Tests/HimawariCoreTests/StandbyTests.swift`「saysASceneIsNotReliableWhenItFailedTheExam」；真手机上的数字由 App 自己传回：同文件「sendsOnlyNumbersAndForgetsWhatTheServerTook」、`test/integration/standby-facts.test.ts`。真机未验 |  |
| 11 | 已做 | `npm run check:expensive-models`；服务器没有新的模型调用；认名字的小模型在云端容器里用合成声音和公开的杂音训练，没有花钱 |  |
