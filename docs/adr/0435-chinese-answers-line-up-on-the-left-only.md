---
status: active
document_type: adr
decision_status: accepted
approved_version: "93b3c38c521c"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgr766MjRwHEYq3c1u8PZNLL3"
approved_at: "2026-12-30T16:41:10Z"
approved_choice: "同意，左边齐、右边自然"
implementation: implemented
supersedes: ""
superseded_by: ""
amends: "docs/adr/0420-chat-text-has-one-scale-and-nothing-floats-over-readable-words.md"
date: "2026-12-30"
covers: "clients/apple/Sources/HimawariChat/AnswerFlow.swift, clients/apple/Sources/HimawariChat/AnswerLayout.swift"
verified_at: 0162c59cf8149fd73a392ef3adf2530c563012b6
---

# ADR 0435：回答的中文左边齐、右边自然，不再把每行撑开

<a id="ask"></a>

## 要定什么

**聊天回答还要不要两边拉齐。推荐不要：左边齐，右边自然，字距每行一样。** 可点原型：<https://claude.ai/artifact/BW6JHxM7cbtuuMjyd2JNDd>，同一段虚构文字上下对比，深色浅色都有。它取代 [ADR 0420](0420-chat-text-has-one-scale-and-nothing-floats-over-readable-words.md) 决定 4 的第一句。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。** Claude 和 ChatGPT 的 iPhone App 的回答都是左边齐、右边自然。这是使用印象，两家没有公开说明。

**根因还是表面。** 是根因。字距一行松一行紧、逗号后面空一大块，都来自同一步：把每行剩下的宽度摊进字缝。手机一行只有约 19 个字，再长的英文又不能拆，剩下的宽度没有地方藏。调小摊的上限只会让松紧差得少一点，不会消失。

<a id="premises"></a>

## 前提

1. Andy 2026-12-31 对聊天截图的反馈：“文字排版和文字显示不全的问题严重！优化！”
2. ADR 0420 决定 4 原文：“每行剩下的宽度摊进字缝，两边一样齐。”Andy 2026-12-28 同意过，这里请他改。
3. `clients/apple/Sources/HimawariChat/AnswerFlow.swift` 的 `lines(within:justified:lastLineAtLeast:)`：剩下不超过 1.25 个字时，全部平均摊进这一行的字缝。
4. W3C（管网页标准的组织）的无障碍标准 1.4.8：“Text is not justified (aligned to both the left and the right margins).”（<https://www.w3.org/WAI/WCAG21/Understanding/visual-presentation.html>）
5. W3C《中文排版需求》写中文正文通常两端对齐，主要讲书刊（<https://www.w3.org/TR/clreq/>）。这一条和推荐相反；书的一行比手机长得多，摊开以后看不出来。

<a id="decisions"></a>

## 决定

1. **回答里每一行左边齐、右边自然，不往字缝里加空。** 正文、列表、引用都一样。
2. **标点和中英文之间的空照旧：** 标点占一格，两个标点挨着合占一格半，中英文之间留四分之一字；行尾标点的空白一半可以悬在行外。
3. **正文、列表、引用的最后一行至少两个字。** 标题照旧至少三个字。
4. **复制出来的文字不变。**

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `clients/apple/Tests/HimawariChatTests/AnswerLayoutTests.swift`「everyLineStartsAtTheLeftAndNoBlankIsAddedBetweenCharacters」 | |
| 2 | 已做 | `clients/apple/Tests/HimawariChatTests/AnswerLayoutTests.swift`「twoMarksInARowTakeOneAndAHalfCharactersAndEnglishStandsAQuarterFromChinese」 | |
| 3 | 已做 | `clients/apple/Tests/HimawariChatTests/AnswerLayoutTests.swift`「aFinishedParagraphNeverEndsWithOneCharacterAlone」；回答还在写的时候不调整，写完才调，免得字在两行之间来回跳 | |
| 4 | 已做 | `clients/apple/Tests/HimawariChatTests/AnswerLayoutTests.swift`「spacingOnlyChangesHowItLooksNotTheWords」 | |

<a id="options"></a>

## 放弃的做法

- 照旧两边齐、只把摊的上限调小：松紧仍然不一样，右边还会有的齐有的不齐。
- 只在没有英文的段落里两边齐：同一条回答里两种排法，更乱。

代价：右边会参差，一般不超过一个字，长英文换行时会多一些。
