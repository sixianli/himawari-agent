---
status: active
document_type: adr
decision_status: accepted
approved_version: "0fc69dee1e9f"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrRfmXk1oFXSQd113RcvxSyF"
approved_at: "2026-12-29T02:45:32Z"
approved_choice: "停在最新时大，往上翻才缩"
implementation: implemented
supersedes: ""
superseded_by: ""
amends: "docs/adr/0420-chat-text-has-one-scale-and-nothing-floats-over-readable-words.md"
date: "2026-12-29"
covers: "clients/apple/Sources/HimawariChat/ChatPuck.swift"
verified_at: 791e02803e9ba52489e752669ac6f213b5756c58
---

# ADR 0424：聊天顶上的 Himawari 停在最新消息时一直大，往上翻才让位

**通话时有两处不同**（Andy 2027-01-01 13:28 JST 选“照原型改”，[原型第 1 版](https://claude.ai/artifact/C7EhQkhxmwjycnuPLFNDuR)）：镜头画面开着时，形象用 52 点那档，画面放在它下面；通话中顶上的淡出盖到形象下沿，镜头开着时盖到画面下沿，字不从下面透出来。不在通话时照下面的决定。

<a id="ask"></a>

## 要定什么

通话时不照这份：形象搬进通话条，见 [ADR 0428](0428-one-mind-one-voice-for-calls.md) 决定 9。

**聊天顶上的 Himawari 什么时候大、什么时候小。** 可点原型：<https://claude.ai/artifact/Q5orsKHRmcbEii97HzXZBp>，三种规则可以切换，能滑、能让它忙一会儿、能换深浅色。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。** Claude 和 ChatGPT 的 iPhone App 顶上只有小按钮，没有一直在场的形象，没有可以照搬的大小。能照的是苹果的规则：滚动内容上浮着的控件，要让人看得清控件，也看得清内容（前提 4）。苹果自己的大标题也是停在顶上时大、滑动内容时变小（前提 5）。

**根因还是表面。** 根因是 ADR 0420 拿错了依据：它按“Himawari 忙不忙”决定大小，可是要不要给字让位，看的是人有没有在翻旧内容。所以人没在翻、不需要让位的时候，形象也一直是小的。这里换掉依据，不是把 52 调大一点。

<a id="premises"></a>

## 前提

1. Andy 2026-12-29 11:31 JST：“为什么要把 Kimawa 里的那个拟人形象搞得那么小？之前不是是大的吗？怎么现在缩小了？”
2. [ADR 0420](0420-chat-text-has-one-scale-and-nothing-floats-over-readable-words.md) 决定 7：“头像平时 52 点；Himawari 在忙而且聊天停在最新处时 87 点。”在那之前固定 87 点。
3. `clients/apple/Sources/HimawariChat/TranscriptState.swift` 当时让它变大的条件是“停在最新处，而且在忙”。`docs/assets/apple-clients/2026-11-25-v4/tokens.json` 的 `chat.puck`：大 87、小 52、0.3 秒；`chat.edge` 里写着离最新处不超过 60 点算停在最新消息。
4. 苹果《Human Interface Guidelines》的滚动一节，边缘淡出是为了 “ensure controls stay visually distinct”（ADR 0420 前提 5 引过，<https://developer.apple.com/design/human-interface-guidelines/scroll-views>）。
5. 同一份规范的 Toolbars 一节：“By default, a large title transitions to a standard title as people begin scrolling the content, and transitions back to large when people scroll to the top”（<https://developer.apple.com/design/human-interface-guidelines/toolbars>）。
6. 原型里同一段长回答、同一个滑动位置，中心落在圆圈里的字：87 点时 10 个，52 点时 3 个。这是网页排的字，不是真机。

<a id="decisions"></a>

## 决定

1. **聊天停在最新消息时一直 87 点，忙不忙都一样；往上翻旧内容时缩到 52 点，回到最新再长大。** Andy 在卡上选“一直 87 点”时，任何时候都是 87 点；选“照现在这样”时，规则不变，本文作废。
2. **其余照旧：** 位置、0.3 秒的缩放、跟着系统字号放大、“减弱动态效果”时直接换大小、形象四周那圈底色、右上角的“任务”按钮，都不改。取代 ADR 0420 决定 7 里“在忙”这个条件。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `clients/apple/App/UITests/ChatComposerTests.swift`「testHimawariIsLargeAtTheLatestMessageAndMakesRoomForWordsWhileReadingBack」；`clients/apple/Tests/HimawariChatTests/AvatarTests.swift`「himawariIsLargeAtTheLatestMessageAndSmallWhileReadingBack」 | |
| 2 | 已做 | `clients/apple/App/UITests/ChatComposerTests.swift`「testNoWordsShowRightBesideHimawariOrTheJumpButtonAtTheLargestTextSize」；顶上淡出的高度仍到形象中线，跟着大小走；启动画面和连接中的形象也落在 87 点 | |

<a id="options"></a>

## 放弃的做法

- 一直 87 点：翻旧内容时盖住的字最多，正是反馈 PDF 第 4 项说看着不舒服的地方。
- 照现在这样：停着不动时形象也小，就是 Andy 这次问的事。
- 取个中间大小：两头都不讨好，翻旧内容仍盖字，停着时仍不够大。

<a id="consequences"></a>

## 后果

- 回答很长、一屏放不下时，停在最新消息也会有几个字在形象底下，往上一翻就让开。
- 只改 App 的显示，规则写进[界面设计规范](../ui-ux-design-guide.md)第 63 条。
