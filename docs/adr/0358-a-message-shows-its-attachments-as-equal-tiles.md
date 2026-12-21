---
status: active
document_type: adr
decision_status: accepted
implementation: implemented
approved_version: "75f1be858c27"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgr3uakeW79An6217QgJrZwcj"
approved_at: "2026-12-18T01:38:14Z"
approved_choice: "同意，照第 2 版改"
supersedes: ""
superseded_by: ""
amends: ""
date: "2026-12-18"
covers: "clients/apple/Sources/HimawariChat/ChatView.swift, clients/apple/Sources/HimawariChat/AttachmentThumbnail.swift, clients/apple/Sources/HimawariChat/PlaceCard.swift, clients/apple/Sources/HimawariChat/SentFileCard.swift"
verified_at: 629582e79ac5f803956d67a0cb806cbed6e6a83a
---

# ADR 0358：一条消息里的附件排成同样大小的小方块，点开后全屏左右滑看

<a id="contents"></a>

## 阅读导航

- [两个问题的回答](#answers)
- [前提](#premises)
- [根因](#root-cause)
- [决定](#decision)
- [实现对照](#implementation-map)
- [放弃的做法](#options)
- [后果](#consequences)

“附件”指你在聊天里随消息一起发出的照片、位置和文件。“气泡宽度”指你发的文字气泡最多能占的宽度，现在是屏宽的 78%（设计令牌 `bubbleOwnerShare`，设计令牌就是统一存放尺寸和颜色的那组常量）。可点原型：<https://claude.ai/artifact/Uhr6HDnbqMV9bu8qej7agt>（第 2 版，版本见决策卡）。对应事故：[I-261218-b1gu](../incidents/I-261218-b1gu.md)。

<a id="answers"></a>

## 两个问题的回答

**大厂和苹果怎么做、用户看到什么。**

- iMessage：苹果的 iPhone 使用手册写，同时收到的多张照片会自动成组，2～3 张拼成拼贴，4 张及以上叠成一摞，点开后左右滑看每一张（<https://support.apple.com/guide/iphone/send-photos-videos-and-audio-messages-iphb66cfeaad/ios>）。
- 苹果设计规范的集合页：一组图片默认用横排或网格展示，尽量不用自定义排法（<https://developer.apple.com/design/human-interface-guidelines/collections>）。
- Claude iOS、ChatGPT iOS：两家都没有公开的官方说明，网上也查不到。按对这两个 App 的使用印象，它们把你发的附件缩成气泡上方的小方块，点开再看。这一条没有实测，只作参考。
- 用户看到的：一条消息里的照片、位置、文件都是同样大小的小方块，一行 4 个，靠右排，总宽不超过气泡；6 个附件只占两行，约 150 点高。点任意一个方块，从它开始全屏左右滑，看这条消息的每一个附件。

**是根因还是表面修补。** 是根因。出屏的原因不是哪个数字算错了，而是附件排法根本没有“总宽度不超过气泡”这个限制，而且每种附件都按“在聊天里就把内容摊开给你看”来画。第一性原理是：附件在聊天里只负责让你认出“我发了哪些”，看内容是点开之后的事。所以这里把每个附件都定成同样大小的方块，方块大小由气泡宽度算出来，从结构上就不可能超宽；看内容统一交给全屏查看页。这不是给横排外面再套一层滚动。

<a id="premises"></a>

## 前提

1. 你的消息怎么画附件：`clients/apple/Sources/HimawariChat/ChatView.swift:1297-1311`，原文是 `HStack(spacing: DesignTokens.Chat.listMarkerGap) {`，里面每张写的是 `AttachmentThumbnail(attachment: picture, side: pictures.count == 1 ? maxWidth * 0.7 : maxWidth * 0.5 - DesignTokens.Chat.listMarkerGap)`；位置卡宽 `maxWidth * DesignTokens.Chat.placeCardShare`（0.78），文件卡宽 `DesignTokens.ProcessRow.fileCardWidth`（300）。
2. 气泡宽度：`ChatView.swift:748-750`，原文是 `screenWidth > 0 ? screenWidth * DesignTokens.Chat.bubbleOwnerShare : DesignTokens.Size.bubbleMaxWidth`。
3. 一条消息最多带几个附件由服务器下发：`packages/gateway-contracts/src/chat-attachments.ts:3`，原文是 `export const CHAT_ATTACHMENTS_PER_MESSAGE = 10;`，由 `packages/platform-node/src/device-api-routes.ts:744` 的 `perMessage` 字段发给 App。
4. 点开照片只能看一张：`clients/apple/Sources/HimawariChat/AttachmentThumbnail.swift` 里，`fullScreenCover` 打开的 `AttachmentViewer(image: image, name: attachment.name)` 只收一张图。
5. 设计规范对位置的现有写法：`docs/ui-ux-design-guide.md:140`，原文是“对话里画成“信息”App 那样的地图卡片，点开进“地图””。本决定改掉这一条。
6. 苹果端不用金色主题色：[ADR 0352](0352-apple-apps-drop-the-gold-accent-and-use-system-controls.md)（PR 1396 在合并队列里，`PlaceCard.swift` 的 `.tint(Color.hmSun)` 已经在那里去掉）。
7. Andy 2026-12-18 10:25 JST 看了第 1 版原型（照片拼成气泡宽的大块，加大地图卡和文件卡）后的原话：“你这个原型还是很丑，任然是乱糟糟占满整个主会话屏幕”。

<a id="root-cause"></a>

## 根因

照片横排里每张宽“气泡宽 × 0.5”，不看张数：2 张刚好一个气泡宽，4 张就是两个气泡宽。`HStack` 不是滚动视图，它要多宽就把外面那层 `VStack` 撑多宽，整条消息就比屏幕还宽；SwiftUI 把过宽的内容居中摆放，照片左右两边都被切掉。位置卡和文件卡在同一个 `VStack` 里靠右对齐，对齐的是这条过宽消息的右边，所以右半截也跑出了屏幕。Andy 2026-12-18 10:08 的截图正是这样（4 张照片两边出屏，地图卡和 AGENTS.md 卡的右侧被切）。另外，位置卡画成大地图，文件卡第二行“8 KB · 已放进你的电脑，Himawari 能完整读到”太长，折成两行后还被切；就算不出屏，一条消息也会占掉大半屏。

<a id="decision"></a>

## 决定

1. **每个附件都是一样大的小方块。** 方块边长 = （气泡宽度 − 3 × 6 点）÷ 4，在 iPhone 上约 70 点；不写死点数。方块之间隔 6 点，圆角 14 点。方块靠右排，排满 4 个换行，整组宽度不超过气泡宽度。顺序是照片、位置、文件，你写的字放在最下面的气泡里，没写字就不显示气泡。附件数量上限跟服务器下发的 `perMessage` 走。
2. **三种方块。** 照片显示裁成正方形的缩略图。位置显示以坐标为中心的一小块地图（定位针用系统默认颜色），底下一行“我的位置”。文件显示类型图标（沿用 `FileType.swift` 那套线条图标）、文件名（一行，放不下时中间用省略号）和大小；上传时在方块上画进度，放进电脑失败时大小那一行改成“读不到”。
3. **点开全屏左右滑。** 点任意一个方块，全屏打开这条消息的全部附件，从点的那个开始，一页一个，左右滑切换（用系统的分页视图，即 `TabView` 的 `.page` 样式）。顶上写“2 / 6”，底部一排小图可以点着跳转。照片页能双指缩放；位置页显示大地图、完整地址和“在地图中打开”；文件页显示图标、文件名、大小和状态，以及“打开”（沿用现有的文件查看页）。关闭按钮用系统样式。读屏用户每个方块读作“照片，第 2 个，共 6 个”，在全屏页里左右滑动切换。
4. **长按。** 附件方块和文字共用这条消息的同一个长按菜单，菜单由长按菜单统一的那次改动提供，这里不另做一套。
5. **门槛。** 加一条界面测试：用示例场景分别发 2、4、10 个附件（含一个位置、一个文件），断言每个方块的左右边都在屏幕内、整组宽度不超过气泡宽度、所有方块一样大；点第 2 个打开全屏，左滑到最后一个时标题变成“N / N”。用改动前的 `OwnerBubble` 跑这条测试必须失败（事故 [I-261218-b1gu](../incidents/I-261218-b1gu.md)）。
6. **设计规范同步。** 编码 PR 里把 `docs/ui-ux-design-guide.md` 第 135、140 条关于你发的附件的写法，改成本决定的说法。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `clients/apple/App/UITests/ChatAttachmentsTests.swift`「testTenAttachmentsAreEqualTilesInsideTheScreenAndNoWiderThanABubble」；`clients/apple/Tests/HimawariChatTests/SentAttachmentsTests.swift`「fourTilesAndThreeGapsFillExactlyTheBubbleWidth」；`clients/apple/Tests/HimawariChatTests/SentAttachmentsTests.swift`「tilesWrapFourToARowAndTheLastRowKeepsWhatIsLeft」 | |
| 2 | 已做 | `clients/apple/App/UITests/ChatAttachmentsTests.swift`「testFourAttachmentsAreEqualTilesInsideTheScreenAndNoWiderThanABubble」；`clients/apple/Tests/HimawariCoreTests/ChatAttachmentTests.swift`「theBubbleShownBeforeUploadingLaysOutLikeTheSentMessageWithTheLocalPhoto」 | |
| 3 | 已做 | `clients/apple/App/UITests/ChatAttachmentsTests.swift`「testTappingTheSecondTileOpensEveryAttachmentFullScreenSwipingReachesTheLastAndTheFileOpens」 | |
| 4 | 已做 | `clients/apple/App/UITests/ChatMessageMenuTests.swift`「testAShortAnswerYourOwnMessageAndACodeBlockAllLiftIntoTheSameLayerAndMenu」 | |
| 5 | 已做 | `clients/apple/App/UITests/ChatAttachmentsTests.swift`「testTwoAttachmentsAreEqualTilesInsideTheScreenAndNoWiderThanABubble」；`clients/apple/App/UITests/ChatAttachmentsTests.swift`「testTappingTheSecondTileOpensEveryAttachmentFullScreenSwipingReachesTheLastAndTheFileOpens」 | |
| 6 | 已做 | 写在 `docs/ui-ux-design-guide.md` 的“你发的附件”一条；它说的样子由 `clients/apple/App/UITests/ChatAttachmentsTests.swift`「testFourAttachmentsAreEqualTilesInsideTheScreenAndNoWiderThanABubble」 守着 | |

<a id="options"></a>

## 放弃的做法

- **照片拼成和气泡一样宽的大块，下面是大地图卡和文件卡（本 ADR 第 1 版原型）。** 不出屏，但 6 个附件约占 560 点高，Andy 看过后说仍然占满屏幕。
- **横排外面套一层左右滚动。** 改动最小，但聊天本身是上下滑，再嵌一条左右滑的横排，手指一斜就会滑错方向，也会和长按手势抢；而且一眼看不全发了哪些。
- **照搬 iMessage，4 张以上叠成一摞。** 一摞只露出最上面一张，而且只管照片，管不了位置和文件。
- **每种附件各用自己的宽度（现状）。** 宽窄不一正是“乱糟糟”的来源。

<a id="consequences"></a>

## 后果

- 只改 App 端（`ChatView.swift` 的 `OwnerBubble`、`AttachmentThumbnail.swift`、`PlaceCard.swift`、`SentFileCard.swift` 和新加的全屏查看页 `SentAttachmentViewer.swift`），服务器和消息格式不变，旧消息也按新排法画。
- 在聊天里不再直接看到大地图和完整地址，要点开位置方块才看得到；这是有意的取舍，换来的是聊天里每条消息都很矮。
- 代码要等 PR 1396（ADR 0352）合入后再从 main 开分支写，避免和它改的同几个文件冲突。
