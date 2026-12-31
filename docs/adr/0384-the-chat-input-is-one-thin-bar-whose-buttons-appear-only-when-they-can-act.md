---
status: active
document_type: adr
decision_status: accepted
approved_version: "45f88cdc36f0"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrSYj9rtkdHhrffTo7b1ZB3a"
approved_at: "2026-12-22T05:27:42Z"
approved_choice: "同意，照第 1 版改"
supersedes: ""
superseded_by: ""
amends: ""
date: "2026-12-22"
covers: "clients/apple/Sources/HimawariChat/ChatInputBar.swift, clients/apple/Sources/HimawariChat/ReplyQuote.swift, clients/apple/Sources/HimawariChat/Attach/AttachSheet.swift, clients/apple/Sources/HimawariChat/ChatVoice.swift"
verified_at: aa96d6e6381865341c04149b711415e566fedc9a
---

# ADR 0384：聊天输入框改成一条细的输入框，按钮只在用得上时出现

<a id="contents"></a>

## 阅读导航

- [要 Andy 定什么](#ask)
- [两个问题的回答](#answers)
- [前提](#premises)
- [根因](#root-cause)
- [决定](#decision)
- [实现对照](#implementation-map)
- [放弃的做法](#options)
- [后果](#consequences)

“点”是苹果界面的长度单位，iPhone 屏宽约 393 点。“听写”指点麦克风，把说的话变成输入框里的字。可点原型：<https://claude.ai/artifact/NmkXa3ZF7um1Cg9fgv5jwd>（第 1 版，顶部写着“决定”一节的版本号）。

<a id="ask"></a>

## 要 Andy 定什么

Andy 2026-12-22 14:27 JST 已在语音里同意（原话：“输入框那个设计原型我同意”），照原型第 1 版改。连带同意的取舍有两处：写了字以后不再有麦克风；听写和回答同时进行时，先看不到停止回答的按钮。

<a id="answers"></a>

## 两个问题的回答

**别家怎么做、用户看到什么。**

- Claude 手机 App：麦克风在输入框右侧，听写时点“X”取消，点箭头发送（<https://support.claude.com/en/articles/10065434-using-dictation-on-the-claude-mobile-apps>）；语音通话的声波图标挨着麦克风（<https://support.claude.com/en/articles/11101966-using-voice-mode>）。
- ChatGPT：听写的麦克风和语音通话的图标挨着，听写出来的字发送前可以改（<https://help.openai.com/en/articles/12168547-voice-dictation-faq>）。
- 苹果：系统听写时键盘不收，可以边说边打（<https://support.apple.com/guide/iphone/dictate-text-iph2c0651d2/ios>）；“信息”里录音从加号进（<https://support.apple.com/guide/iphone/send-and-receive-audio-messages-iph2e42d3117/ios>）。
- 三家输入框的具体高度、打字后哪些图标消失，官方没有写，本线程也没有拿真机核对，所以不拿来当依据。

**是根因还是表面修补。** 是根因。不是把圆钮缩小几点，而是改掉“每个功能常驻一个大圆钮”的画法：看得见的大小和能点的大小分开，按钮只在用得上时出现，要发的东西都装进同一个框。

<a id="premises"></a>

## 前提

1. 三个按钮用的是同一种系统大号圆钮：`clients/apple/Sources/HimawariChat/ChatInputBar.swift` 第 141 行，原文是 `button.buttonStyle(.bordered).foregroundStyle(Color.hmText)`，第 135 行是 `.controlSize(.large)`。
2. 写了字以后麦克风还在：同一文件第 60 行，原文是 `if voice, trailing != .stopAndSend`。
3. 输入框下面固定留 30 点，键盘弹出时也留：`clients/apple/Sources/HimawariDesign/Generated/DesignTokens.swift` 第 86 行，原文是 `composerBottom: CGFloat = 30`。
4. 改之前，引用条和附件各自是输入框上面单独的一块玻璃：`ReplyQuote.swift` 里的引用条和 `AttachSheet.swift` 里的附件条。
5. 按 Andy 2026-12-22 12:41 JST 的截图量：输入框高 68 点，圆钮直径 52 点，下面空 30 点，一共占 98 点；能放字的宽度约 173 点，17 点的字一行约 10 个。
6. 苹果规范：按钮能点的范围至少 44×44 点，突出的按钮一屏一两个（<https://developer.apple.com/design/human-interface-guidelines/buttons>）。
7. [ADR 0352](0352-apple-apps-drop-the-gold-accent-and-use-system-controls.md) 决定第 7 条：“输入条右边只有一个圆钮，按状态换图标：空的时候是麦克风，有字是发送”。后来为了打字时不丢停止钮，回答期间改成停止和发送并排，这一点保留。
8. [ADR 0365](0365-talk-with-himawari-in-full-duplex-voice-through-an-open-voice-front.md) 决定第 3 条：“输入条没打字时，右边是声波圆钮，点一下就开始说”。

<a id="root-cause"></a>

## 根因

在这里要做的事按次数排是：写一句话、发出去、用嘴说、带东西、让它停。其中只有“写”需要宽度，“发”和“停”需要顺手，其余偶尔用。现在的画法把五件事画成一样大、一样抢眼的圆钮常驻，结果最常用的“写”只分到不到一半的宽度。圆钮画得大是为了好点，但好点靠的是能点的范围，不是画出来的那块灰底。

<a id="decision"></a>

## 决定

1. **一条细的输入框。** 默认字号下高 44 点，左右各离屏幕 16 点，和气泡对齐；键盘弹出时离键盘 8 点，键盘收起时离屏幕底部的距离不变。仍是一整块玻璃，里面不再叠灰底圆。
2. **看着小，好点。** 加号、麦克风只画线条图标，没有底色，按下时才出圆底；发送和停止是直径 32 点的深色圆。每个按钮能点的范围仍不小于 44×44 点，点输入框任何空处都弹出键盘。
3. **右边的按钮只看三件事。** 没有要发的东西，才有麦克风；有字或有附件，才有发送，固定在最右边；Himawari 在忙，就一直有停止。空着时停止占最右边的深色圆，麦克风在它左边；写了字，发送回到最右边，停止变成浅色圆，让到发送左边。发送原地变停止、不闪不跳，照 ADR 0352。
4. **要发的东西装在同一个框里。** 引用的那句、附件、正在写的字从上到下排在同一块玻璃里。附件用和发出去以后一样的小方块（[ADR 0358](0358-a-message-shows-its-attachments-as-equal-tiles.md)），放不下时横向滑；每块右上角有 ✕。“几秒后发出、现在还能撤回”的那一条不是正在写的东西，仍单独在输入框上面。
5. **字多了往上长。** 最多六行，再多在框里滚；按钮留在最下面一行。
6. **听写。** 加号的位置换成 ✕，点了丢掉这次说的，恢复原来的字；说的字实时出现在框里，声波跟在最后一个字后面，高低按麦克风真实音量走，拿不到音量就不动；✓ 停止听写、留着字改；发送直接发，不用先点 ✓。停顿不自动结束。听写期间不显示停止回答的按钮，听写一结束就回来。
7. **没网。** 沿用现在的话“没连上，写的话连上后发”，写和发都照常。平时框里的提示从“打字，或点麦克风说话”改成“发消息”。
8. **大字号。** 字和按钮跟着系统字号和聊天字号（[ADR 0362](0362-the-chat-font-and-text-size-are-chosen-in-personalization-on-top-of-the-system-text-size.md)）一起变大，圆钮最大 48 点。到了系统的辅助功能字号，字单独占上面整行，按钮排在下面一行。
9. **给语音通话留的位置。** 接通以后，空着时最右边是声波圆钮，麦克风往左让一格；接通之前 App 里不出现，也不留空位。
10. **门槛。** 界面测试：写一个字后麦克风消失、发送出现，删掉后反过来；空着时没有发送钮；回答时写字，停止和发送都在；默认字号下空输入框不高于 44 点，每个按钮能点的范围不小于 44×44 点；带附件、引用时，它们都在输入框的范围以内。现有的点任意处弹键盘、长按空框出“粘贴”、连点两次发送只发一条这三条测试照旧要过。

<a id="implementation-map"></a>

## 实现对照

决定 1 的宽度由 [ADR 0434](0434-tasks-page-by-what-happens.md) 改了：没打字时输入框左边放“任务”按钮，输入框窄 54 点；一打字按钮收起，宽度还回来。

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `clients/apple/Tests/HimawariChatTests/ComposerButtonsTests.swift`「largerTextGrowsTheButtonsUpToTheirLimitAndTheyNeverShrinkBelowTheTouchSize」；`clients/apple/App/UITests/ChatInputLayoutTests.swift`「testAnEmptyInputIsOneLineTallAndEveryButtonCanBeTouched」 | |
| 2 | 已做 | `clients/apple/Tests/HimawariChatTests/ComposerButtonsTests.swift`「largerTextGrowsTheButtonsUpToTheirLimitAndTheyNeverShrinkBelowTheTouchSize」；`clients/apple/App/UITests/ChatComposerTests.swift`「testTappingAnywhereOnTheInputBarBringsUpTheKeyboard」 | |
| 3 | 已做 | `clients/apple/Tests/HimawariChatTests/ComposerButtonsTests.swift`「theMicrophoneIsThereOnlyWhileThereIsNothingToSend」；`clients/apple/Tests/HimawariChatTests/ComposerButtonsTests.swift`「stopIsThereForAsLongAsItWorksWhateverIsTyped」；`clients/apple/App/UITests/ChatComposerTests.swift`「testTypingWhileItWorksKeepsStopBesideSend」 | |
| 4 | 已做 | `clients/apple/App/UITests/ChatInputLayoutTests.swift`「testTheQuoteAndTheAttachmentsSitInsideTheInputBar」；`clients/apple/App/UITests/ChatOptionsTests.swift`「testWaitingMailsShowACountdownAboveTheComposerAndCanBeTakenBackInPartOrOneTap」 | |
| 5 | 已做 | `clients/apple/App/UITests/ChatInputLayoutTests.swift`「testTheInputGrowsWithItsLinesAndStopsAtSix」 | |
| 6 | 已做 | `clients/apple/App/UITests/ChatInputLayoutTests.swift`「testDictationCanBeDiscardedOrStoppedToEdit」；`clients/apple/Tests/HimawariChatTests/ComposerButtonsTests.swift`「dictatingOffersDiscardFinishAndSendAndHidesTheRest」；`clients/apple/Tests/HimawariCoreTests/DictationDraftTests.swift`「discardingBringsBackWhatWasTypedBeforeAndDropsLateWords」 | |
| 7 | 已做 | `clients/apple/App/UITests/ChatComposerTests.swift`「testTheOfflineChatSaysItIsNotConnectedAndTheOnlineChatDoesNot」；`clients/apple/App/UITests/EndToEndTests.swift`「testAMessageWrittenOfflineIsSentOnceTheServerIsBack」 | |
| 8 | 已做 | `clients/apple/Tests/HimawariChatTests/ComposerButtonsTests.swift`「largerTextGrowsTheButtonsUpToTheirLimitAndTheyNeverShrinkBelowTheTouchSize」；`clients/apple/App/UITests/ChatInputLayoutTests.swift`「testAtTheLargestTextSizeTheWordsSitAboveTheButtons」 | |
| 9 | 已做 | `clients/apple/App/UITests/VoiceCallTests.swift`「testTheWaveIsOnlyThereWhenTheServerOffersCallsAndSendTakesItsPlaceOnceSomethingIsWritten」 | |
| 10 | 已做 | `clients/apple/App/UITests/ChatInputLayoutTests.swift`「testTheQuoteAndTheAttachmentsSitInsideTheInputBar」；`clients/apple/App/UITests/ChatComposerTests.swift`「testTypingBringsUpTheSendButton」；`clients/apple/Tests/HimawariChatTests/ComposerButtonsTests.swift`「theMicrophoneIsThereOnlyWhileThereIsNothingToSend」 | |

<a id="options"></a>

## 放弃的做法

- **只把三个圆钮缩小。** 省下几点高度，灰底和麦克风还在，写字的地方仍然窄。
- **两行：上面写字，下面一排按钮。** 写字最宽，但空着时也有两行高，正好违背“太大了”。只在辅助功能字号下这样排。
- **写了字也留着麦克风。** 能接着口述，但右边又变成两个按钮，回答时就是三个。
- **按住说话。** 以前试过，挡住了长按出“粘贴”（事故 I-261128-wlez）。

<a id="consequences"></a>

## 后果

- 写到一半想改用嘴说，要用键盘自带的听写；第三方键盘有没有、在哪，由那个键盘决定。
- 声波要按真实音量动，`ChatVoiceInput` 多给了一个音量读数。输入框仍是系统的 `TextField`；听写时上面盖一层只读的字，四根竖条画在最后一个字后面（`clients/apple/Sources/HimawariChat/DictationWords.swift`）。
- 编码时一起改 ADR 0352 第 7 条、[界面设计规范](../ui-ux-design-guide.md)里输入条的说法和 `tokens.json` 的尺寸；字体改动 PR 1456 也碰输入框，编码前先看它合没合。
- Mac 菜单栏的快速输入条和 Mac 主窗口的聊天输入框都不在这次范围里，样子不变；提示语和 iPhone 共用一句，会跟着变成“发消息”。
