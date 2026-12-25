---
status: active
document_type: adr
decision_status: accepted
supersedes: ""
superseded_by: ""
amends: "docs/adr/0314-app-icon-and-apple-mark-use-105-seeds-in-one-gold.md"
date: "2026-12-11"
covers: "clients/apple/Sources/HimawariDesign/Avatar/**, clients/apple/Sources/HimawariDesign/GlassMark.swift, clients/apple/Sources/HimawariChat/ChatPuck.swift"
verified_at: 5ac1c5c5c1182c3b6183e9fd261b0fdd12b566d4
---

# ADR 0328：聊天顶部的小圆里换成会随状态动的 3D Himawari

<a id="contents"></a>

## 阅读导航

- [背景](#context)
- [决定](#decision)
- [实现对照](#implementation-map)
- [放弃的做法](#options)
- [后果](#consequences)

<a id="context"></a>

## 背景

本 ADR 修改当时的 [ADR 0324](https://github.com/sixianli/himawari-agent/blob/4a55db3d1515b6d98b4bc91eaf781027eb769ad8/docs/adr/0324-app-icon-and-in-app-mark-become-gold-beads-on-glass.md) 第 2 条里“聊天顶部小圆用立体金珠标志”这一处，聊天顶部改放 3D 形象。0324 已被 [ADR 0314](0314-app-icon-and-apple-mark-use-105-seeds-in-one-gold.md) 取代：App 图标、开屏和空对话的花在 2026-12-17 改回平面一色金，聊天顶部仍按本 ADR。

2026-12-10 Andy 要聊天顶部有一个可爱、有设计感的 Himawari 形象，动作跟着它在做的事变（原话：“要求动作随 Himawari 状态变”），看过原型画布（<https://claude.ai/artifact/XRyj87vgJkYkBz5kgrkE7G>）后提了四条硬要求：任何状态都不许整体变灰（“像人死了”）；配小符号表达意思（睡觉带 Zzz，疑问带问号）；嘴要大到小圆里看得见动；要做成立体 3D。之后又要嘴更灵动、3D“做出最好的效果给我”。2026-12-11 00:30 JST 他同意原型：“脸的颜色选用 A 奶油，然后用 3D 版的最新版，就是嘴和表情一直在动的这一版”。

<a id="decision"></a>

## 决定

1. **聊天顶部 67 点的毛玻璃小圆里放实时渲染的 3D 向日葵形象**（`GlassAvatar`），奶油色釉面圆脸、两圈金色釉面花瓣、立体眼珠，脸上的嘴、腮红、眉毛和弯眼睛画成贴图，五官动到看得出差别（每项按 1/24 取整）才重画，画过的脸缓存起来复用。几何、材质、灯光、口型和动作照原型的引擎（`/mnt/project-files/chat-redesign/avatar-3d-engine.js`）一一移过来。小圆的大小（默认 87 点）和花瓣、花盘、眼睛、鼻子、眉毛和嘴的样子后来按 [ADR 0347](0347-the-chat-top-himawari-becomes-a-truer-sunflower-that-shows-its-state-with-light.md#decision) 改。
2. **十种状态**：空闲、在听你（正在打字）、在准备、在想、在办事、在写回答、等你同意、做完了、出错了、连不上。状态由聊天页按最新一轮的过程行、连接状态、输入框和待同意数算出（`AvatarMood.chat`）。“做完了”和“出错了”只在刚发生时演 4 秒和 6 秒，之后回到空闲。
3. **一直在动但不吵**：空闲时会眨眼、四处看、偶尔笑一下或哼一声；写回答时嘴按随机口型一直开合。各状态的小符号改成白色、会动、贴合状态意思的小图标，“做完了”不再放星星、改放阳光，身后再加光和花粉（[ADR 0347](0347-the-chat-top-himawari-becomes-a-truer-sunflower-that-shows-its-state-with-light.md#decision)），“在办事”没有图标，是一只小蜜蜂叼东西回来（[同一份 ADR](0347-the-chat-top-himawari-becomes-a-truer-sunflower-that-shows-its-state-with-light.md#working-is-a-bee)），动作也按 0347 改成不回弹；任何状态都不变灰。
4. **省电**：小圆不在屏幕上就停（`SCNView` 不在窗口里时不播放）；系统开了“减弱动态效果”时停在该状态的静止样子。
5. **用 SceneKit 渲染**。原型用 three.js 的物理材质（带清漆层的釉面、柔和阴影、环境反射），SceneKit 的 `physicallyBased` 材质有同样的清漆层（`clearCoat`）、软阴影和环境光，透明背景能直接叠在系统毛玻璃上。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `clients/apple/App/UITests/ChatComposerTests.swift`「testTheAvatarAtTheTopShowsWhatHimawariIsDoing」；`clients/apple/Tests/HimawariChatTests/AvatarTests.swift`「theFaceIsRepaintedOnlyWhenItVisiblyChanges」 | |
| 2 | 已做 | `clients/apple/Tests/HimawariChatTests/AvatarTests.swift`「theChatPicksTheMoodFromWhatIsHappening」 | |
| 3 | 已做 | `clients/apple/Tests/HimawariChatTests/AvatarTests.swift`「idleIsNeverFrozenYetStaysDarkAndNearTheGround」；`clients/apple/Tests/HimawariChatTests/AvatarTests.swift`「theMouthKeepsMovingWhileWritingAnAnswer」；`clients/apple/Tests/HimawariChatTests/AvatarTests.swift`「iconsUseOnlyWhiteAndTheirDarkOutline」 | |
| 4 | 已做 | `clients/apple/Tests/HimawariChatTests/AvatarTests.swift`「onScreenTheFlowerStopsWhenCoveredOrScrolledAndMovesAgainAfterwards」；`clients/apple/Tests/HimawariChatTests/AvatarTests.swift`「drawingStopsOnlyAfterTheStillFrameIsOnScreen」 | |
| 5 | 已做 | `clients/apple/Tests/HimawariChatTests/AvatarTests.swift`「theSameSeedMovesTheSameWay」 | |

<a id="options"></a>

## 放弃的做法

- **RealityKit**：苹果 WWDC25 起推荐新项目用 RealityKit，SceneKit 进入只修严重问题的维护状态（<https://developer.apple.com/videos/play/wwdc2025/288/>）。但 iOS 上 RealityKit 视图的非 AR 模式没有公开的透明背景做法（查了苹果文档和论坛，没有找到），叠不到毛玻璃上；形象只是一个小圆里的几十个节点，SceneKit 的效果和 RealityKit 没有差别。以后 RealityKit 支持透明背景时可以换，换的只有 `AvatarScene` 和 `AvatarView` 两个文件。
- **继续用平面的 SVG 或 SwiftUI 画**：Andy 明确要 3D。

<a id="consequences"></a>

## 后果

- 小圆每秒渲染 30 帧，脸贴图最大 256×256、只在五官变了时重画，小符号每秒最多重画 15 次，阴影贴图按显示像素取 256 到 512。第一版每帧重画 512×512 的脸、60 帧、1024 阴影贴图，CI 模拟器上主线程一次被饿住 2 到 9 秒，端到端测试因此失败（PR 1194 运行 48790554882）。未测量：真机上的帧率和耗电，进 TestFlight 后看。
- 测试：`clients/apple/Tests/HimawariChatTests/AvatarTests.swift`（写回答时 3 秒内嘴开合至少 12 次、空闲 20 秒里有小动作和眨眼、睡觉闭眼并带 Zzz、状态怎么从聊天算出来）；`clients/apple/App/UITests/ChatComposerTests.swift` 的 `testTheAvatarAtTheTopShowsWhatHimawariIsDoing`（安静的聊天是空闲、查路线时是在办事、没连上是睡觉，反过来不出现）。
