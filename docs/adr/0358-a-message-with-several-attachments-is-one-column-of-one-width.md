---
status: active
document_type: adr
decision_status: proposed
supersedes: ""
superseded_by: ""
amends: ""
date: "2026-12-18"
covers: "clients/apple/Sources/HimawariChat/ChatView.swift, clients/apple/Sources/HimawariChat/AttachmentThumbnail.swift, clients/apple/Sources/HimawariChat/PlaceCard.swift, clients/apple/Sources/HimawariChat/SentFileCard.swift"
verified_at: 629582e79ac5f803956d67a0cb806cbed6e6a83a
---

# ADR 0358：一条带多个附件的消息排成同宽的一列，照片拼成一块、点开能左右滑

<a id="contents"></a>

## 阅读导航

- [两个问题的回答](#answers)
- [前提](#premises)
- [根因](#root-cause)
- [决定](#decision)
- [放弃的做法](#options)
- [后果](#consequences)

“附件”是你在聊天里随消息一起发的照片、位置和文件。“气泡宽度”是你发的文字气泡最多能占的宽度，现在是屏宽的 78%（设计令牌 `bubbleOwnerShare`）。可点原型：<https://claude.ai/artifact/Uhr6HDnbqMV9bu8qej7agt>（版本见决策卡）。事故 [I-261218-b1gu](../incidents/I-261218-b1gu.md)。

<a id="answers"></a>

## 两个问题的回答

**大厂和苹果怎么做、用户看到什么。**

- iMessage：苹果的 iPhone 使用手册写，同时收到的多张照片自动成组，2～3 张拼成拼贴，4 张及以上叠成一摞，点开后左右滑看每一张（<https://support.apple.com/guide/iphone/send-photos-videos-and-audio-messages-iphb66cfeaad/ios>）。
- 苹果设计规范的集合页：图片集合默认用横排或网格，尽量不用自定义排法（<https://developer.apple.com/design/human-interface-guidelines/collections>）；滚动视图页说上下滚动里可以嵌左右滚动，但不要同方向嵌套（<https://developer.apple.com/design/human-interface-guidelines/scroll-views>）。
- Claude iOS、ChatGPT iOS：没有公开的一手说明，网上也查不到；按对这两个 App 的使用印象，附件放在你的气泡上方、和气泡右对齐，文件是统一的小卡片。这一条没有实测，只作参考。
- 用户看到的：一条消息里的照片拼成和气泡一样宽的一块，下面是同宽的位置卡和文件卡，再下面是你写的字，整组右对齐、不出屏；点任意一张照片，全屏从这张开始左右滑看这条消息的全部照片。

**是根因还是表面修补。** 是根因。出屏不是某个数字算错，而是照片排法本身没有“总宽度不超过气泡”这条约束：每张宽度固定、张数不限、又放在不能滚的横排里。这里把“一条消息是一列、只有一个宽度”定为排版的出发点，照片块的大小只由张数和这个宽度决定，从结构上不可能超宽；不是给横排外面套一层滚动。

<a id="premises"></a>

## 前提

1. 你的消息怎么画附件：`clients/apple/Sources/HimawariChat/ChatView.swift:1297-1311`，原话 `HStack(spacing: DesignTokens.Chat.listMarkerGap) {` 里每张 `AttachmentThumbnail(attachment: picture, side: pictures.count == 1 ? maxWidth * 0.7 : maxWidth * 0.5 - DesignTokens.Chat.listMarkerGap)`；位置卡宽 `maxWidth * DesignTokens.Chat.placeCardShare`（0.78）；文件卡宽 `DesignTokens.ProcessRow.fileCardWidth`（300）。三样宽度各算各的。
2. 气泡宽度：`ChatView.swift:748-750`，原话 `screenWidth > 0 ? screenWidth * DesignTokens.Chat.bubbleOwnerShare : DesignTokens.Size.bubbleMaxWidth`。
3. 一条消息最多带几个附件由服务器下发：`packages/gateway-contracts/src/chat-attachments.ts:3`，原话 `export const CHAT_ATTACHMENTS_PER_MESSAGE = 10;`，经 `packages/platform-node/src/device-api-routes.ts:744` 的 `perMessage` 发给 App。
4. 点开照片只看一张：`clients/apple/Sources/HimawariChat/AttachmentThumbnail.swift`，`fullScreenCover` 里的 `AttachmentViewer(image: image, name: attachment.name)` 只收一张图。
5. 位置卡照“信息”App 画地图卡片：`docs/ui-ux-design-guide.md:140`，原话“对话里画成“信息”App 那样的地图卡片，点开进“地图””。
6. 苹果端无金色主题色：[ADR 0352](0352-apple-apps-drop-the-gold-accent-and-use-system-controls.md)（PR 1396 在合并队列，`PlaceCard.swift` 的 `.tint(Color.hmSun)` 已在那里去掉）。

<a id="root-cause"></a>

## 根因

照片横排每张宽 `气泡宽 × 0.5`，不看张数：2 张刚好一个气泡宽，4 张就是两个气泡宽。`HStack` 不是滚动视图，它的理想宽度直接撑大外面那层 `VStack`，整条消息比屏幕宽；SwiftUI 把过宽的内容居中摆，照片左右两边都被切掉。位置卡和文件卡在同一个 `VStack` 里按右边对齐，对齐的是这条“过宽消息”的右边，所以右半截也跑出屏幕。Andy 2026-12-18 10:08 的截图正是这个样子（4 张照片两边出屏、地图卡和 AGENTS.md 卡右侧被切）。另外文件卡第二行“8 KB · 已放进你的电脑，Himawari 能完整读到”太长，折成两行还被切。

<a id="decision"></a>

## 决定

1. **一条消息是一列，只有一个宽度。** 照片块、位置卡、文件卡和文字气泡都用同一个宽度 W（气泡宽度），右对齐，上下间隔 4 点（`DesignTokens.Chat.listGap`）。顺序不变：照片、位置、文件、你写的字。
2. **照片拼成一块圆角网格，大小只由张数和 W 决定。** 1 张按原图比例（高最多到 W 的 4/3）；2 张左右各一半；3 张左边一大、右边上下两小；4 张 2×2；5 张及以上仍是 2×2，第 4 格盖一层“+N”（N = 总张数 − 3）。格子之间 2 点缝，整块用气泡圆角。张数上限不写死，跟服务器下发的 `perMessage` 走。
3. **点开全屏能左右滑。** 点任意一格，全屏打开这条消息的全部照片，从点的那张开始；左右滑切换（系统分页视图 `TabView` 的 `.page` 样式），导航栏标题写“2 / 4”，底部一排小图可点跳转；关闭按钮用系统样式。读屏用户能用左右滑动切换并听到“第几张，共几张”。
4. **位置卡变矮、和其他附件同宽。** 地图条高度为 W 的 0.38，下面一行“我的位置”、一行地址（放不下用省略号），点开进“地图”。地图上的定位针用系统默认颜色（ADR 0352）。
5. **文件卡一行说清。** 类型图标、文件名、一行状态。放进电脑成功写“8 KB · Himawari 能完整读到”，没放进写“8 KB · 这次读不到内容”；上传中、暂停的文字不变。卡片宽度改成 W，不再是固定 300 点。
6. **长按整组。** 附件和文字共用这条消息的同一个长按菜单，菜单本身由长按菜单统一的那次改动提供，这里不另做。
7. **门槛。** 界面测试用示例场景发 2、4、10 张照片加一个位置加一个文件：断言每个附件元素的左右边都在屏幕内且宽度不超过气泡宽度；点第 2 张打开全屏，左滑到最后一张，标题变成“N / N”。用改前的 `OwnerBubble` 跑必须失败（事故 [I-261218-b1gu](../incidents/I-261218-b1gu.md)）。

<a id="options"></a>

## 放弃的做法

- **横排外面套一层左右滚动。** 改动最小，但聊天本身是上下滑，嵌一条左右滑的横排，手指一斜就滑错方向，也会和长按、回复手势抢；而且你一眼看不全发了哪些。
- **照抄 iMessage 4 张以上叠成一摞。** 一摞只露出最上面一张，要看别的必须点开；2×2 加“+N”能一眼看到 4 张，其余点开滑。
- **每样附件各一个宽度（现状）。** 宽窄不一正是“乱糟糟”的来源。

<a id="consequences"></a>

## 后果

- 改动只在 App 端（`OwnerBubble`、`AttachmentThumbnail`、`PlaceCard`、`SentFileCard` 和全屏查看页），服务器和消息格式不变，旧消息按新排法画。
- 代码改动要等 PR 1396（ADR 0352）合入后再从 main 开分支，避免和它改的同几个文件冲突。
- 设计规范第 135、140 条的附件描述在编码 PR 里一并改成本决定的说法。
