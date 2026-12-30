---
status: active
document_type: adr
decision_status: accepted
approved_version: "cb8dcfd668d7"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgr9F4RRYkGGeZYeJ1peBPZ8f"
approved_at: "2026-12-28T06:34:56Z"
approved_choice: "同意，字号 16"
implementation: implemented
supersedes: ""
superseded_by: ""
amends: "docs/adr/0347-the-chat-top-himawari-becomes-a-truer-sunflower-that-shows-its-state-with-light.md"
date: "2026-12-28"
covers: "clients/apple/Sources/HimawariChat/AnswerLayout.swift, clients/apple/Sources/HimawariChat/AnswerText.swift, clients/apple/Sources/HimawariChat/ChatPuck.swift"
verified_at: 7fb148a959238813cf0a5a83e344b0e6027d6df9
---

# ADR 0420：聊天只有一套字号和间距，浮着的东西底下不留能读的字

<a id="ask"></a>

## 要定什么

**聊天换一套字号和间距；头像和“回到底部”按钮底下不再有压着的字；头像平时缩小。** 可点原型第 1 版：<https://claude.ai/artifact/7EyrgKJLejfuk7smBUn3SM>，同一段对话可以在“现在”和“改后”之间切换，具体数值都在页面上。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。** Claude 和 ChatGPT 的 iPhone App 正文占满宽，顶上只有一排小按钮，回到底部是输入框上方居中的小圆钮。这是使用印象，两家没有公开尺寸，也没拿真机量过。有一手来源的是苹果和 W3C（管网页标准的组织）的规则，见前提 5 到 7。

**根因还是表面。** 逐处调数字是表面修补。查到三个根因：浮着的控件和正文没有让位规则；行宽剩下的空白全堆在右边；读回答文字的程序不记列表层级，排版又让标题、段落用同一个间距。

<a id="premises"></a>

## 前提

1. Andy 2026-12-28 的反馈 PDF 第 4 项：“我总觉得这个聊天界面看着不舒服，但又说不清问题在哪里”，要求“字号阶梯、行高约 1.5–1.6”“头像移出正文区或缩小固定，浮动按钮避让正文”。
2. 量他 2026-12-27 的截图：回答气泡左边空 15 点，右边空 29 点；头像直径 87 点，压住四行；“回到底部”按钮宽 57 点，压在右下角的字上。
3. `clients/apple/Sources/HimawariChat/AnswerLayout.swift`：每一级标题都用 `fonts.bold` 和 `fonts.bodyLine`；块与块之间一律 `answerBlockGap`（10 点）；`list` 里条目之间没有间距，每条的文字起点按自己的编号宽度算。
4. `AnswerMarkdown.bullet` 先去掉行首空格再认条目，所以子条目的层级在这里丢掉；列表遇到空行就断成两块，间距从 0 点变成 10 点。
5. 苹果《Human Interface Guidelines》：iPhone 默认字号 17、Callout 16，长文宜用宽松行距（<https://developer.apple.com/design/human-interface-guidelines/typography>）；滚动内容上浮着控件时用边缘淡出，“they exist to ensure controls stay visually distinct”（<https://developer.apple.com/design/human-interface-guidelines/scroll-views>）。
6. W3C《中文排版需求》（<https://www.w3.org/TR/clreq/>）：中文正文通常两端对齐；相邻两个标点从两格减到一格半；中英文之间不超过四分之一字；行间空隙常用字高的 50% 到 100%。
7. 标点固定占一格是 [事故 I-261207-mw8e](../incidents-and-gates.md) 的修法，管的是标点夹在两个汉字之间的宽度。这里只收紧两个标点挨着的情况，那道测试照旧。
8. 灰字对比度按 `tokens.json` 的颜色算是 6.7 比 1，高于 4.5 比 1，所以不改。

<a id="decisions"></a>

## 决定

1. **正文 16 点（系统的 Callout 样式），行高 1.6 倍。** 你自己的话 16 点，行高 1.5 倍。都照旧跟着系统字号和“聊天文字”的设置放大缩小。Andy 在卡上选“字号保持 17”时，正文和你的话用 17 点，下面各条不变。
2. **标题三级：正文加 4、加 2、和正文一样大。** 上空 20 点、下空 6 点，最后一行至少三个字。段落、引用、代码块之间 12 点。
3. **列表条目之间固定 6 点，** 有没有空行都一样。文字起点固定，编号右对齐；子条目保留层级，再缩进 20 点。
4. **每行剩下的宽度摊进字缝，两边一样齐。** 只在剩下不超过一个多字时摊，最后一行、标题和你自己的话不摊。相邻两个标点合占一格半，中英文之间固定留四分之一字。只改显示，复制出来的文字不变。
5. **行内代码用正文的 0.875 倍，** 底色两头圆，断行的地方不圆。代码块同样大小。
6. **浮着的东西底下不留能读的字。** 正文滚到头像和“回到底部”按钮后面之前就完全淡出。按钮改成 44 点、居中。
7. **头像平时 52 点；Himawari 在忙而且聊天停在最新处时 87 点。** 位置仍在正中，点开仍是 Himawari 页。各自随系统字号放大。取代 ADR 0347 决定第 4 条的固定 87 点。系统开了“减弱动态效果”时直接换大小，不播动画。
8. **数值都放 `tokens.json`，** iPhone 和 Mac 共用间距；Mac 的字号仍照 [ADR 0394](0394-the-mac-app-is-laid-out-for-a-mac-and-not-a-phone-page-in-a-window.md)。表格不动。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `clients/apple/Tests/HimawariChatTests/AnswerLayoutTests.swift`「headingsStepDownInThreeSizesWithMoreRoomAboveThanBelow」。字号和行高是 `tokens.json` 的 `type.answer`、`type.bubble` | |
| 2 | 已做 | `clients/apple/Tests/HimawariChatTests/AnswerLayoutTests.swift`「headingsStepDownInThreeSizesWithMoreRoomAboveThanBelow」；`clients/apple/Tests/HimawariChatTests/AnswerLayoutTests.swift`「theLastLineOfAHeadingKeepsAtLeastThreeCharacters」 | |
| 3 | 已做 | `clients/apple/Tests/HimawariChatTests/AnswerLayoutTests.swift`「listItemsKeepOneGapOneTextEdgeAndTheirNumbersLineUpOnTheRight」；`clients/apple/Tests/HimawariCoreTests/AnswerMarkdownTests.swift`「itemsUnderAnItemKeepTheirLevelAndTheNumbersGoOn」 | |
| 4 | 已做 | `clients/apple/Tests/HimawariChatTests/AnswerLayoutTests.swift`「everyFullLineOfAParagraphEndsAtTheSameRightEdgeAndTheLastOneIsLeftAlone」；`clients/apple/Tests/HimawariChatTests/AnswerLayoutTests.swift`「twoMarksInARowTakeOneAndAHalfCharactersAndEnglishStandsAQuarterFromChinese」；`clients/apple/Tests/HimawariChatTests/AnswerLayoutTests.swift`「spacingOnlyChangesHowItLooksNotTheWords」。摊进字缝只在 iPhone：Mac 的回答由系统文字控件排，右边不会一样齐 | |
| 5 | 已做 | `clients/apple/Tests/HimawariChatTests/AnswerLayoutTests.swift`「inlineCodeIsSmallerThanTheWordsAndOnlyItsTwoEndsAreRound」 | |
| 6 | 已做 | `clients/apple/App/UITests/ChatComposerTests.swift`「testHimawariIsLargeAtTheLatestMessageAndMakesRoomForWordsWhileReadingBack」。头像和按钮各带一圈底色，两边的字照常显示（Andy 2026-12-28 16:29 JST 选“两边照旧有字”，没选原型里的整行淡掉；2026-12-30 又说了一次“它周围的都是可以看得到文字的”），所以决定 6 里“滚到头像后面之前就完全淡出”只指头像自己那一圈，不是头像所在的整行；和 2026-12-09 定的“除了 logo 别处都能显示字”（[I-261130-t6s2](../incidents-and-gates.md)）一致 | |
| 7 | 已做 | `clients/apple/App/UITests/ChatComposerTests.swift`「testHimawariIsLargeAtTheLatestMessageAndMakesRoomForWordsWhileReadingBack」。“在忙”这个条件 2026-12-29 由 [ADR 0424](0424-the-chat-himawari-stays-large-at-the-latest-message.md) 去掉：停在最新消息时一直 87 点 | |
| 8 | 已做 | `npm run check:apple-design` 拦下写在界面代码里的数值；数值在 `docs/assets/apple-clients/2026-11-25-v4/tokens.json` 的 `chat.answer`、`chat.edge`、`chat.puck` | |

<a id="options"></a>

## 放弃的做法

- 头像一直 87 点、只加淡出：顶上要让出约 160 点，屏幕五分之一不能看字。
- 头像一直 52 点：忙的时候看不清小蜜蜂叼着什么。
- 按钮留在右下角、正文绕开它：行宽忽长忽短，滑动时会重排。

<a id="consequences"></a>

## 后果

- 只改 App 的显示，不动服务器和发给模型的内容。改坏了退回上一个包就行。
- 排版结果会变，长聊天的滑动要重测；带聊天的截图基线要重新生成。
- 两端对齐在真机字体下的样子还没验证，原型是用网页自己算的行。编码后附模拟器截图：长消息、多段、代码和链接混排、深浅色、最大字号。
