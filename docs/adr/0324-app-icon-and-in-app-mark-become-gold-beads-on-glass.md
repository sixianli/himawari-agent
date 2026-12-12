---
status: active
document_type: adr
decision_status: accepted
supersedes: ""
superseded_by: ""
amended_by: "docs/adr/0328-the-chat-top-shows-a-3d-himawari-that-moves-with-what-it-is-doing.md"
date: "2026-12-04"
covers: "clients/apple/scripts/make-app-icons.mjs, clients/apple/App/Brand.xcassets/**, clients/apple/App/iOS/Info.plist, clients/apple/Sources/HimawariDesign/Sunflower.swift, clients/apple/Sources/HimawariDesign/SunflowerSeeds.swift, clients/apple/Sources/HimawariDesign/GlassMark.swift, clients/apple/Sources/HimawariChat/ChatPuck.swift, clients/apple/Sources/HimawariManage/HerPage.swift, clients/apple/Sources/HimawariShell/LaunchCover.swift, clients/apple/Sources/HimawariShell/RootView.swift, test/tooling/apple-app-icon.test.mjs"
verified_at: "91676869979f34d2636ac3c43d5da134ab123e2d"
---

# ADR 0324：App 图标和 App 里的标志改成玻璃上的立体金珠

<a id="contents"></a>

## 阅读导航

- [背景](#context)
- [决定](#decision)
- [比较过的方案](#options)
- [后果](#consequences)
- [关联文档](#references)

<a id="context"></a>

## 背景

本 ADR 取代 [ADR 0314](0314-app-icon-and-apple-mark-use-105-seeds-in-one-gold.md) 的第 1 条（App 图标的画法）；0314 的其余几条（105 粒、一色金、小标志分档、浅色主题琥珀色）照旧。

2026-12-04 Andy 提了两件事。第一，图标和 App 里的标志要统一，做成聊天顶部那枚毛玻璃小圆的样子：设置页的大 logo 上滑时平滑变成顶部导航标题，冷启动时从 logo 过渡到聊天顶部的小圆。第二，图标“在众多的 App 图标里面不够显眼”。原型（<https://claude.ai/artifact/XMYFEZYVLe1QCwSzAv5y25>）先后试了白玻璃底、金色玻璃底、深琥珀种子、黑色种子、放大种子和透明毛玻璃底，Andy 都没选。最后他要“既有立体感，看上去又很有质感，没有那种罩着一层雾的感觉”，看过“暗玻璃·立体”后说：“对，就选用这一个作为这个应用的图标”。接着他要求聊天顶部和设置页的花也做成同样的立体感，背景仍是毛玻璃，看过原型后说：“可以，就先这样吧”。

<a id="decision"></a>

## 决定

1. **App 图标是深色抛光玻璃上的 105 颗立体金珠。** 花的大小、位置、颜色和 0314 一样。底板从纯色 `#1e1d1d` 改成由浅到深的深色渐变，顶边有一道很细的亮线。每颗种子画成一颗小珠子：左上角有一个小高光，边缘压深，下面有一道很紧的投影。不在整块图标上盖白色反光层，那一层会让图标发雾。着色外观用同一画法的灰度版。图标由 `node clients/apple/scripts/make-app-icons.mjs` 生成。
2. **App 里的标志也用立体金珠，背景仍是系统毛玻璃。** 聊天顶部小圆、设置页大 logo、空对话的花、开屏的标志都用 `GlassMark` 或 `SunflowerMark(finish: .beads)`。金珠的高光、压深的比例由 `SunflowerSeeds.beadStops` 统一计算，种子颜色按主题取（深色金、浅色琥珀）。聊天头像、灵动岛、手表等小标志仍是平面的点，那里尺寸太小，立体效果看不出来，反而发糊。
3. **设置页大 logo 是 60 点的毛玻璃小圆，上滑时缩小成 24 点、并入顶部标题。** 上滑的距离换算成 0 到 1 的进度：大 logo 随进度缩小，进度过 0.6 之后它淡出，同时导航标题里的小圆和 himawari 字样淡入。系统开了“减弱动态效果”时只淡入淡出，不缩放。
4. **冷启动从开屏标志落到聊天顶部小圆。** 系统开屏页显示页面底色和一枚 160 点的玻璃金珠标志，这张图由同一个生成脚本按设计 token 画出浅色和深色两版。App 启动后，同样位置、同样大小的标志立刻用 0.6 秒缩到聊天顶部小圆的位置和大小，然后淡出，露出下面真正的小圆；不停顿、不等加载（2026-12-07 起，会话页重设计 <https://claude.ai/artifact/7cM6semfyB8SKKjJwaBxnJ>，Andy 同意严格照原型做）。主对话是哪一个记在本机，所以打开时上次的对话和落位动画同时出现，不用等服务器。没登录、对话没准备好或者开了“减弱动态效果”时，只淡出，不移动。这一层不拦点击，也不让读屏读到。

<a id="options"></a>

## 比较过的方案

- **白玻璃底、金色玻璃底、深琥珀或黑色种子、放大种子。** 原型里都给 Andy 看过，他没选。
- **很淡的透明毛玻璃底。** iPhone 的图标文件必须不透明，真要透出壁纸得由系统画玻璃效果，最终透多少由系统决定；Andy 看过后也选了深色不透明的玻璃。
- **整块图标盖一层白色反光。** 第一版立体稿用了，Andy 说像罩了一层雾，去掉了。
- **所有尺寸的标志都用立体金珠。** 38 点以下每颗种子只有一两个点，高光和投影糊成一片，所以小标志保持平面。

<a id="consequences"></a>

## 后果

- 测试：`test/tooling/apple-app-icon.test.mjs` 检查图标的每颗种子都用珠子渐变、底板是渐变、有顶边亮线和投影，并检查开屏页的设置、两版开屏图的像素大小和底色都和设计 token 一致；`clients/apple/Tests/HimawariManageTests/SunflowerSeedsTests.swift` 检查珠子从高光到边缘逐级变暗、中段就是种子本色。设置页的大 logo 头部已在 2026-12-09 删掉（改用系统导航栏标题），相应的滚动缩放测试一并删除。
- 立体金珠每帧要多画一层投影和一个渐变。未测量：真机上聊天小圆忙时长种子的帧率。
- 开屏过渡只在 iPhone 上做；Mac 没有开屏页。
- 苹果端代码在云端线程里编译不了，合并前由 CI 的 iPhone 编译检查。

<a id="references"></a>

## 关联文档

- [ADR 0314：App 图标和苹果端标志改成 105 粒一色金](0314-app-icon-and-apple-mark-use-105-seeds-in-one-gold.md)（本 ADR 取代它的第 1 条）
- [界面设计规范](../ui-ux-design-guide.md) 第 63 条
