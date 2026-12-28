---
status: active
document_type: adr
decision_status: accepted
supersedes: "https://github.com/sixianli/himawari-agent/blob/1bc2b8886e7af7292d87642d057a78c8788860d7/docs/adr/0308-sunflower-mark-seed-count-follows-its-size-except-the-chat-puck.md, https://github.com/sixianli/himawari-agent/blob/4a55db3d1515b6d98b4bc91eaf781027eb769ad8/docs/adr/0324-app-icon-and-in-app-mark-become-gold-beads-on-glass.md"
superseded_by: ""
amended_by: "docs/adr/0328-the-chat-top-shows-a-3d-himawari-that-moves-with-what-it-is-doing.md"
date: "2026-11-28"
covers: "clients/apple/scripts/make-app-icons.mjs, clients/apple/App/Brand.xcassets/**, clients/apple/App/iOS/Info.plist, clients/apple/Sources/HimawariDesign/SunflowerSeeds.swift, clients/apple/Sources/HimawariDesign/Sunflower.swift, clients/apple/Sources/HimawariDesign/GlassMark.swift, clients/apple/Sources/HimawariChat/ChatPuck.swift, clients/apple/Sources/HimawariShell/LaunchCover.swift, clients/apple/Sources/HimawariShell/RootView.swift, clients/apple/Tests/HimawariManageTests/SunflowerSeedsTests.swift, docs/assets/apple-clients/2026-11-25-v4/tokens.json, test/tooling/apple-app-icon.test.mjs, scripts/render-brand-assets.mjs, assets/brand/himawari/README.md"
verified_at: "021afd1ee6ffbff5e8a5a9c98ec1cb3e0b495d13"
---

# ADR 0314：App 图标和苹果端标志用 105 粒平面一色金

<a id="contents"></a>

## 阅读导航

- [背景](#context)
- [决定](#decision)
- [实现对照](#implementation-map)
- [比较过的方案](#options)
- [后果](#consequences)
- [关联文档](#references)

<a id="context"></a>

## 背景

本 ADR 取代 [ADR 0308](https://github.com/sixianli/himawari-agent/blob/1bc2b8886e7af7292d87642d057a78c8788860d7/docs/adr/0308-sunflower-mark-seed-count-follows-its-size-except-the-chat-puck.md)。2026-11-28 Andy 要 App 图标“使用更多的点”，或者重新出一批图标给他选。候选页（<https://claude.ai/artifact/BnX7DRAxGSgwZjbaE69D6d>）里有 89、105、120、144、233 粒五档，以及近看花盘、初升、点成花瓣、金底、一色金五种新构图。Andy 选了“105 粒，用 H（一色金）这一套风格”，看过图标和动效的预览（<https://claude.ai/artifact/J28tajuzhQMRPQKrDej8DD>）后说：“这一套我很喜欢，就这么做，就要这个”。

原来的配色是种子从花心的深褐经琥珀过渡到外圈的金色。一色金去掉这段过渡，所有种子同一种金色，只靠大小区分里外，花心最新的几粒仍用浅色，表示“刚长出来”。

2026-12-04 到 12-17 之间，图标和 App 里的大标志一度改成“深色玻璃上的立体金珠”（[ADR 0324](https://github.com/sixianli/himawari-agent/blob/4a55db3d1515b6d98b4bc91eaf781027eb769ad8/docs/adr/0324-app-icon-and-in-app-mark-become-gold-beads-on-glass.md)，本 ADR 取代它）。2026-12-17 Andy 在 ADR 评估文档的评论里说：“这个 App 的图标我想改回扁平化的，不要拟物的那种”“icon 和 logo 改成平面的”。他看过平面版原型（<https://claude.ai/artifact/EKkxBaZ71tdthVysoj466N>：改前改后对比、各尺寸和外观的图标、App 里的标志和动效）后说“同意”。所以图标和所有标志回到本 ADR 的平面画法；0324 里仍在用的开屏落位动效搬进本 ADR 第 8 条。

105 不是斐波那契数。种子按黄金角一粒粒往外排，螺旋的形状只取决于黄金角，和总数无关；总数只决定最外圈在哪里收口。在图标大小下，105 粒和 89、144 粒的外圈看不出差别。

[↑ 返回阅读导航](#contents)

<a id="decision"></a>

## 决定

1. **App 图标是纯色深底上的 105 粒平面一色金。** 底板是一整块 `#1e1d1d`，不加渐变、顶边亮线和反光层；每粒种子是一个实心圆，不画高光、压边和投影。所有种子用向日葵金 `#f5b230`，最新的 6% 用浅金 `#ffecaa`。花盘在 iPhone 图标里占 0.8，在 Mac 图标里占 0.64，Mac 图标放在苹果规定留边的圆角方块里。iPhone 的默认和深色外观用同一张；着色外观给灰度版，由系统染色；透明外观由系统从默认图生成，不另画。iOS 26 起系统自己给图标加玻璃高光和折射，图里不再自己画光影（[Apple HIG：App icons](https://developer.apple.com/design/human-interface-guidelines/app-icons)：图标要简洁，前景形状边缘清楚、不用柔边）。
2. **生成脚本搬出网页端。** 图标和开屏图由 `node clients/apple/scripts/make-app-icons.mjs` 生成（需要 Chromium，可用环境变量 `CHROMIUM_PATH` 指定），种子数学写在这个脚本自己里，不从网页端代码导入。网页已于 2026-12-03 删除，`scripts/render-brand-assets.mjs` 只剩生成 `v4` 历史标志的 SVG。
3. **App 里的标志一律平面一色金。** 空白对话页中间的花、开屏标志、登录页、灵动岛、锁屏实时活动、Mac 侧边徽章都用同一种画法：每粒种子一个实心圆，不画高光和投影。深色主题种子用 `#f5b230`、最新几粒用 `#ffecaa`；浅色主题种子用琥珀色 `#d27c12`、最新几粒用深金 `#9a6200`。向日葵金放在浅色背景 `#fcfcfb` 上对比只有 1.9:1，看不清；`#d27c12` 是 3.08:1，达到 WCAG 2.1 对图形的 3:1 最低要求（[WCAG 1.4.11 非文字对比度](https://www.w3.org/WAI/WCAG21/Understanding/non-text-contrast.html)）。
4. **大标志用 105 粒，小标志的分档不变。** 显示直径 28pt 及以下 21 粒、29 到 46pt 34 粒、47 到 56pt 55 粒，更大一律 105 粒；小尺寸下点太多会挤成一片。
5. **开屏标志用 105 粒。** 粒数写在设计 token `chat.puck.seeds`。聊天顶部小圆里是 3D 形象（[ADR 0328](0328-the-chat-top-shows-a-3d-himawari-that-moves-with-what-it-is-doing.md)），不用这枚标志。
6. **种子大小和生长照旧：** 点多时每粒按 `√(55/粒数)` 变小、花盘大小不变；长满一盘约 16 秒；平时以十分之一速度慢慢长；系统打开“减弱动态效果”时一律静止；`SunflowerMark` 按实际边长自动选粒数。
7. **空白对话页的花从无到有长满。** 打开一个还没有消息的对话时，中间的花从第一粒开始一粒粒长出来，长满后停住；下面是 himawari 字样。
8. **冷启动从开屏标志落到聊天顶部小圆。** 系统开屏页显示页面底色和一枚 160 点的毛玻璃小圆，里面是平面一色金的花；这张图由同一个生成脚本按设计 token 画出浅色和深色两版。App 启动后，同样位置、同样大小的标志立刻用 0.6 秒缩到聊天顶部小圆的位置和大小，再用 0.25 秒淡出，露出下面的 3D 形象；不停顿、不等加载。主对话是哪一个记在本机，所以上次的对话和落位动画同时出现。没登录、对话没准备好或者开了“减弱动态效果”时，只淡出，不移动。这一层不拦点击，也不让读屏读到。只在 iPhone 上做，Mac 没有开屏页。

[↑ 返回阅读导航](#contents)

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/tooling/apple-app-icon.test.mjs`「[UI-2] draws the home-screen icon from 105 seeds in one gold, with a generator that does not depend on the web app」；`test/tooling/apple-app-icon.test.mjs`「[UI-2] paints the icon flat: solid #1e1d1d board and plain gold seeds, with no gradient, light line or shadow」 | |
| 2 | 已做 | `test/tooling/apple-app-icon.test.mjs`「[UI-2] draws the home-screen icon from 105 seeds in one gold, with a generator that does not depend on the web app」 | |
| 3 | 已做 | `clients/apple/Tests/HimawariManageTests/SunflowerSeedsTests.swift`「testEverySeedButTheNewestIsOneGoldOnDarkAndOneAmberOnLight」；`clients/apple/Tests/HimawariManageTests/SunflowerSeedsTests.swift`「testTheNewestSeedsStandOutOnTheLightBackgroundAndStayPaleOnTheDarkOne」 | |
| 4 | 已做 | `clients/apple/Tests/HimawariManageTests/SunflowerSeedsTests.swift`「testSmallMarksUseFewerSeedsAndLargeMarksUseMore」；`clients/apple/Tests/HimawariManageTests/SunflowerSeedsTests.swift`「testEveryTierDrawsExactlyItsSeedCountAtRest」 | |
| 5 | 已做 | `test/tooling/apple-app-icon.test.mjs`「[UI-2] opens on the glass mark the chat puck lands from, sized from the design tokens, in light and dark」 | |
| 6 | 已做 | `clients/apple/Tests/HimawariManageTests/SunflowerSeedsTests.swift`「testMoreSeedsAreSmallerSoTheDiscKeepsTheSameSize」；`clients/apple/Tests/HimawariManageTests/SunflowerSeedsTests.swift`「testAFullGrowthCycleTakesTheSameTimeAtEverySize」；`clients/apple/Tests/HimawariManageTests/SunflowerSeedsTests.swift`「testAnIdleMarkKeepsGrowingNewSeedsMoreSlowlyThanAnAnsweringOne」 | |
| 7 | 已做 | `clients/apple/Tests/HimawariManageTests/SunflowerSeedsTests.swift`「testTheEmptyChatFlowerGrowsOnceAndStaysWhole」 | |
| 8 | 已做 | `test/tooling/apple-app-icon.test.mjs`「[UI-2] opens on the glass mark the chat puck lands from, sized from the design tokens, in light and dark」；`clients/apple/Tests/HimawariManageTests/MainThreadLookupTests.swift`「theMainChatShowsAtOnceFromTheLastLaunchWhileTheServerIsDown」 | |

<a id="options"></a>

## 比较过的方案

- **只加点、保留褐到金的过渡（89、144、233 粒）。** Andy 看过后选了一色金。233 粒在 11 月 15 日已被否过，缩小后看不出是向日葵。
- **新构图：近看花盘、初升、点成花瓣、金底。** 都放进了候选页，Andy 没选。
- **浅色主题也用向日葵金。** 对比度只有 1.9:1，花在白底上发虚，不用。
- **小标志也一律 105 粒。** 38pt 的聊天头像里每粒只有约 1.5pt，挤成一片；保留小尺寸分档。

- **保留立体金珠（ADR 0324）。** 2026-12-17 Andy 要改回平面。立体效果是我们自己画进图里的高光和投影，iOS 26 又会给图标再加一层系统玻璃，两层叠在一起；苹果也要求图标简洁、边缘清楚。
- **改平的同时换新造型。** 标志在 11 月做过多批新造型都被否，这次只把现有这朵花改平。

[↑ 返回阅读导航](#contents)

<a id="consequences"></a>

## 后果

- 测试：`test/tooling/apple-app-icon.test.mjs` 检查生成脚本不引用网页端代码、图标是 105 粒、只有金和浅金两种颜色、底板是一种纯色、没有渐变和投影，检查三端图标文件的尺寸和不透明，以及开屏图的大小和底色和设计 token 一致；`clients/apple/Tests/HimawariManageTests/SunflowerSeedsTests.swift` 检查分档、两个主题下除最新几粒外只有一种颜色，以及浅色种子对背景至少 3:1。
- 立体金珠的画法（玻璃底板、金珠渐变和投影）从生成脚本和 `SunflowerMark` 里删掉，图标和开屏图重新生成。到 2026-12-17 为止代码里还是立体金珠，由单独的编码改动照本 ADR 改完后去掉 `implementation: in_progress`。
- Safari 扩展的图标由 `clients/apple/scripts/make-sunflower-svg` 调 `SunflowerSeeds` 生成，本来就是平面。
- 苹果端代码在云端线程里编译不了，合并前由 CI 的 iPhone 编译检查。

[↑ 返回阅读导航](#contents)

<a id="references"></a>

## 关联文档

- [ADR 0308：标志按显示大小取种子数，主对话顶部小圆例外用 89 粒](https://github.com/sixianli/himawari-agent/blob/1bc2b8886e7af7292d87642d057a78c8788860d7/docs/adr/0308-sunflower-mark-seed-count-follows-its-size-except-the-chat-puck.md)（本 ADR 取代它）
- [ADR 0309：App 用通行密钥直接登录，网页整体删除](0309-apps-sign-in-with-passkeys-and-the-web-is-removed.md)
- [ADR 0324：App 图标和 App 里的标志改成玻璃上的立体金珠](https://github.com/sixianli/himawari-agent/blob/4a55db3d1515b6d98b4bc91eaf781027eb769ad8/docs/adr/0324-app-icon-and-in-app-mark-become-gold-beads-on-glass.md)（本 ADR 取代它）
- [ADR 0328：聊天顶部的小圆里换成会随状态动的 3D Himawari](0328-the-chat-top-shows-a-3d-himawari-that-moves-with-what-it-is-doing.md)
- [界面设计规范](../ui-ux-design-guide.md)
- [标志资源说明](../../assets/brand/himawari/README.md)

[↑ 返回阅读导航](#contents)
