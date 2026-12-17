---
status: active
document_type: adr
decision_status: proposed
supersedes: ""
superseded_by: ""
amends: "docs/ui-ux-design-guide.md"
date: "2026-12-17"
covers: "clients/apple/Sources/HimawariShell/RootView.swift, clients/apple/Sources/HimawariDesign/Palette.swift, clients/apple/Sources/HimawariDesign/Components.swift, clients/apple/Sources/HimawariDesign/Generated/DesignTokens.swift, clients/apple/Sources/HimawariManage/MemoryRootView.swift, clients/apple/Sources/HimawariManage/Memory/**, clients/apple/Sources/HimawariManage/DoneActions/**, clients/apple/Sources/HimawariChat/ChatInputBar.swift, clients/apple/Sources/HimawariChat/AnswerLift.swift, clients/apple/Sources/HimawariCore/Haptics.swift, clients/apple/scripts/check-design.mjs, docs/assets/apple-clients/2026-11-25-v4/tokens.json"
verified_at: afe8ac679bf8862d8dc70fc8b2f432a4f91b2777
---

# ADR 0352：苹果端去掉金色主题色，按钮、详情页、提示字都改回系统做法

<a id="contents"></a>

## 阅读导航

- [两个问题的回答](#answers)
- [前提](#premises)
- [根因](#root-cause)
- [决定](#decision)
- [上线顺序](#delivery-order)
- [放弃的做法](#options)
- [后果](#consequences)

本文的“主题色”指 App 里所有控件统一染上的那一种颜色（现在是向日葵金，代码里叫 `hmSun`）。“强调色”是苹果的说法（accent color），意思一样。“系统组件”指苹果 SwiftUI 自带的开关、列表、按钮样式，不是我们自己画的。“详情页”是点一条东西进去看全部内容的那一页。“原型”是可以点的网页模型，用来在写代码前看效果：<https://claude.ai/artifact/W7ZofA9Xsgsc2D8iRD49Pb>（v1）。

<a id="answers"></a>

## 两个问题的回答

**大厂和苹果怎么做、用户看到什么。**

- 苹果 HIG（Human Interface Guidelines，苹果的界面设计规范）的颜色页：“Apply color sparingly to the Liquid Glass material, and to symbols or text on the material”，强调色只用在“status indicators or primary actions”上（<https://developer.apple.com/design/human-interface-guidelines/color>）。按钮页：“a primary button uses an app’s accent color, whereas a destructive button uses the system red color”，删除这类按钮用系统红（<https://developer.apple.com/design/human-interface-guidelines/buttons>）。开关页：“Change the default color of a switch only if necessary. The default green color tends to work well in most cases”（<https://developer.apple.com/design/human-interface-guidelines/toggles>）。
- Claude 和 ChatGPT 的 iOS App：界面基本是黑白灰，品牌色只在标志上；发送钮在回答期间原地变成停止钮，不消失再冒出来。这一条是我平时用这两个 App 的印象，本线程没有用截图逐一核对，所以只作参考，决定以上面 HIG 的原话为准。
- 用户看到的：开关是系统绿，删除是系统红，其余按钮和链接是黑白灰；点进一条记忆能看到全文；长按每次都震；发送后右下角同一个圆钮从“发送”变成“停止”。

**是根因还是表面修补。** 是根因。金色不是哪几处写错了，而是设计规范第 86 条规定了“全 App 只有一种强调色：向日葵金”，代码在最外层 `.tint(Color.hmSun)` 一次染遍全 App，另有约 50 处直接写 `hmSun`；只改截图里那几处，下一个新页面又会是金的。所以这次改规范、删 token、加检查三件一起做。其余几项的根因见[根因](#root-cause)，每项都改到产生问题的那一层。

<a id="premises"></a>

## 前提

| 前提 | 来源 | 原话 |
| --- | --- | --- |
| 设计语言一节规定金色用在开关、链接、选中上 | `docs/ui-ux-design-guide.md:72` | “向日葵金只留给品牌（向日葵标志）和少量强调（开关、链接、选中、要主人点头的事）” |
| 只有 Andy 亲口能改这一节 | `docs/ui-ux-design-guide.md:71` | “只有 Andy 亲口改这一节才算数” |
| Andy 这次亲口要求去掉 | 项目线程 2026-12-17 21:07 JST | “整个 iOS 的 App 里面，可以把那些金色的主题去掉吗？简洁一点，遵守苹果的 UI 设计指南就行” |
| 规范第 86 条把金色定为唯一强调色 | `docs/ui-ux-design-guide.md:142` | “全 App 只有一种强调色：向日葵金……在每个界面的最外层设一次 `.tint(Color.hmSun)`” |
| 最外层染色的位置 | `clients/apple/Sources/HimawariShell/RootView.swift:41` | `.tint(Color.hmSun)` |
| 记忆详情是按内容量高度的弹层 | `clients/apple/Sources/HimawariManage/MemoryRootView.swift:95` | `.presentationDetents(detailHeight > 0 ? [.height(detailHeight)] : [.medium])` |
| 同一种震动 3 秒内只震一次 | `clients/apple/Sources/HimawariCore/Haptics.swift:113`、`:150` | `repeatWindowSeconds: TimeInterval = 3`；`if let last = lastFired[event], now.timeIntervalSince(last) < settings.repeatWindowSeconds { return nil }` |
| 长回答长按用的是“弹层停稳”那种震动 | `clients/apple/Sources/HimawariChat/AnswerLift.swift:51` | `Haptics.shared.report(.sheetSettled)` |
| 停止钮只在“准备中”或“已经有运行”时存在 | `clients/apple/Sources/HimawariChat/ChatView.swift:840-841` | `if store.isPreparing(in: threadId) { ... }`；`guard let stopRun, !stopping, let run = store.workingRun(in: threadId) else { return nil }` |
| App 图标和标志的金色是品牌，另有线程在改 | ADR 0314（PR 1381 已合并）、PR 1382 | 本文不动图标、开屏标志和聊天顶部的 3D 向日葵形象 |

<a id="root-cause"></a>

## 根因

1. **金色到处都是。** 规范第 86 条定了金色是唯一强调色，`RootView` 最外层 `.tint(Color.hmSun)`，于是系统的“完成”钮、开关、链接、所有 `Button` 默认都是金的；另有约 50 处手写 `Color.hmSun`（状态字、对勾、图标、进度点），token 里 `link`、`replyBar`、`codeKeyword`、`streamingDot`、`glyph`、`highlight`、`doneFill` 也都是金或金的变体。删除用的 `danger` 是自定的粉红（深色 `#efa095`），不是系统红。
2. **记忆详情显示不全。** 详情是一个自己量高度的弹层（`.height(detailHeight)`），量出来的高度超过屏幕就被压到屏幕高，里面是不能滚动的 `VStack`，标题字号又是 26 点粗体，系统只好把字截成“…”。规则详情（`RuleDetailSheet`）是同一种写法；“做过的事”详情里改前原文和内容写死了最多 6 行（`DoneActionPage.swift:44`、`:69`）。
3. **按钮一边是字一边是胶囊。** 详情页的按钮是自己画的：“删除”是一段红字，“改一改”是灰底胶囊（`MemoryDetailSheet.swift:61-77`、`RuleDetailSheet.swift:64-71`），两个同级的动作长得不一样，也不是系统按钮样式。
4. **说明字多。** 每个动作下面都配一句解释（“不要的进回收站，7 天内能恢复”“为什么没先问你：……”），这些话该出现在点了之后的确认里或干脆不需要。
5. **长按有时不震。** 长回答长按走我们自己的震动 `.sheetSettled`，它和“弹层停稳”共用一个事件，3 秒内第二次被节流规则吞掉；所以“按一下震了，第二次再按又不震”。短消息走系统长按菜单，震动是系统给的，两条路的手感也不一样。震动生成器每次新建、没提前准备（`prepare()`），第一次有延迟。
6. **发送后停止钮突然冒出来。** 停止钮的来源有两段：发送请求还没回来时算“准备中”，回来后要等到服务器的运行出现才有。两段中间有一个空档，停止钮先出现、消失、再出现；再加上三个各自独立的动画（`hasContent`、`sending`、`stop == nil`），按钮和上面那一行不是同一时刻变，看起来就是跳。

<a id="decision"></a>

## 决定

1. **不再有主题色。** 删掉最外层 `.tint(Color.hmSun)` 和全部手写的 `hmSun`、`hmSunBright`。按钮、链接、选中用文字色（深色模式白、浅色模式黑）；开关用系统默认绿；删除和“不可挽回”的动作用系统红（`Button(role: .destructive)`，颜色用 `Color.red`）；“开着”“连着”这类状态只写字、用灰色，不再上色；进度点、引用条、代码关键字改用灰阶。token 里删掉 `sun`、`sunBright`、`glyph`、`highlight`、`iconTile`、`doneFill`，`link`、`replyBar`、`codeKeyword`、`streamingDot` 改指向灰阶，`danger` 改为系统红。
2. **品牌只留在标志上。** App 图标、开屏标志、聊天顶部的 3D 向日葵形象保持现状，归 ADR 0314 和 ADR 0328 管；气泡颜色设置里的“向日葵金”是主人自己可选的一项，留着，默认仍是暖灰。
3. **详情页一律显示全文。** 记忆详情、规则详情从“量高度的弹层”改成推进去的页面（系统 `List`，可以滚，可以右滑返回），正文用 17 点正文字号显示全文；“做过的事”详情去掉 6 行上限。列表行可以只显示两三行，点进去必须是全文。
4. **按钮用系统样式，同级的长得一样。** 设置和详情页里的动作做成列表里的按钮行，照 iPhone“设置”App：普通动作一行（文字色），删除单独一组、红字；弹层和卡片里的按钮用系统的 `.glass` 和 `.glassProminent`（一屏最多一个突出的），删除用 `role: .destructive`。删掉自己画的胶囊按钮（`Components.swift` 的 `primary`/`secondary` 胶囊和两个详情弹层里的 `pill`）。“完成”用系统导航栏的普通玻璃钮，不再是金底。
5. **说明字能删就删。** 删掉动作下面的解释句；后果要让主人知道的，放进点了之后的系统确认里（例如删除确认写“进回收站，7 天内能恢复”）。保留下来的只有一种：不写就会误会的事实，最多一行，放在分组底部的小号灰字（系统的分组脚注）。逐页删哪些见原型里的问题清单。
6. **长按每次都震，两种消息手感一样。** 长按浮起换成单独的“长按浮起”事件，主人自己触发的事件不走 3 秒节流（节流只管 Himawari 发起的提醒）；震动生成器在手指按下时 `prepare()`，浮起那一刻出震。长回答的浮起和系统长按菜单用同一种震动（系统长按菜单的轻震）。
7. **发送钮原地变停止钮。** 输入条右边只有一个圆钮，按状态换图标：空的时候是麦克风，有字是发送，从点发送那一刻到回答结束一直是停止；图标用同一个动画淡入淡出，圆钮本身不消失、不缩放。“正在回答”用一个状态算（从发送到运行结束），中间不再有空档；还没拿到运行时点停止，等于撤回这条消息。上面那一行状态和按钮在同一个动画里一起变。
8. **加检查，防止回退。** `clients/apple/scripts/check-design.mjs` 加三条规则，报错写明改法：
    - `no-theme-color`：苹果端代码（除了标志和形象的几个文件）不许出现 `hmSun`、`hmSunBright`、`DesignTokens.Colors.sun`，不许在界面最外层设非系统的 `.tint`；用现在的 `RootView.swift:41` 当反例证明会拦。
    - `no-measured-sheet`：不许用 `.presentationDetents([.height(量出来的高度)])` 装可能变长的内容；用现在的 `MemoryRootView.swift:95` 当反例。
    - `no-hand-drawn-button`：`Button` 的标签里不许自己画 `Capsule()` 底；用现在的 `MemoryDetailSheet.swift:76` 当反例。
   另加两条单元测试：两次长按相隔 1 秒都要震（现在第二次不震，测试先失败）；“发送后、运行出现前”右边仍是停止钮（现在中间有空档，测试先失败）。再加一条界面测试：打开一条 400 字的记忆，最后一句在页面上能找到。
9. **改规范。** `docs/ui-ux-design-guide.md` 设计语言一节“克制，中性为主”改成“不设主题色，颜色只用系统的绿、红和黑白灰；向日葵金只在标志里”；第 86 条整条改写为本决定第 1 条；第 55 条、第 67 条里“向日葵金”“浅金底”的说法一并改掉；“不良设计”表补这次的四件事。

<a id="delivery-order"></a>

## 上线顺序

1. PR 1：规范、token、三条检查、去掉全部金色（本决定 1、2、8 的颜色部分、9）。
2. PR 2：详情页全文和按钮（3、4、5），带界面测试。
3. PR 3：长按震动和发送钮（6、7），带两条单元测试。和长按慢的修复（PR 1370，已合并）改的是同一个文件 `AnswerLift.swift`，以 main 为准。
4. 每个 PR 用 GitHub 上的 `apple-screens` 工作流截真实 App 的深浅两色截图做正向验收，反向验收是：没有一处金色（检查报错数为 0）、短记忆的详情页不多出空白。

<a id="options"></a>

## 放弃的做法

- **只把截图里圈出的几处改掉。** 下一个新页面还是金的，Andy 说过不要补丁。
- **改成另一种品牌色（例如蓝或橙）。** Andy 原话是“不用添加那种金色的主题色”，要的是没有主题色，不是换一种。
- **开关也用黑白。** 深色模式下白底开关配白色圆钮看不清开没开，HIG 开关页要求开和关“enough contrast”；系统绿是 HIG 默认，最省心。这和 2026-11-26 Andy 嫌“开关是绿色、和别处不统一”有关：那时别处是金的，绿色显得突兀；这次别处都没有颜色了，绿只出现在开关上，和 iPhone“设置”App 一样。
- **记忆详情继续用弹层，只是让它能滚。** 弹层套在“Himawari 页”这个弹层里，是弹层上叠弹层，规范第 71 条要求“同时只有一个弹层”；推进去的页面能右滑返回，和别的详情页一致。

<a id="consequences"></a>

## 后果

- 金色只剩在标志和形象里，App 其他地方是黑白灰加系统绿、红。
- 以前按“金色是唯一强调色”写的测试和检查（例如 `HimawariDesign` 里删掉绿色状态色的那条）要跟着改。
- Mac App 和分享面板一起去掉金色（它们也在最外层设了 `.tint(Color.hmSun)`）；Apple Watch 暂停中，不动。
