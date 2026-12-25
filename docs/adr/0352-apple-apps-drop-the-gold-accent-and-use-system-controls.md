---
status: active
document_type: adr
decision_status: accepted
approved_version: "f102453d686f"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgr1XBcGUnUkq458EkLvzf8bG"
approved_at: "2026-12-17T12:49:48Z"
approved_choice: "同意，全部照改"
supersedes: ""
superseded_by: ""
amends: "docs/ui-ux-design-guide.md"
date: "2026-12-17"
covers: "clients/apple/Sources/HimawariShell/**, clients/apple/Sources/HimawariDesign/**, clients/apple/Sources/HimawariManage/**, clients/apple/Sources/HimawariChat/**, clients/apple/Sources/HimawariSenses/**, clients/apple/Sources/HimawariShare/**, clients/apple/Sources/HimawariActions/AlarmActions.swift, clients/apple/Sources/HimawariMacUI/**, clients/apple/Sources/HimawariCore/Haptics.swift, clients/apple/scripts/check-design.mjs, docs/assets/apple-clients/2026-11-25-v4/tokens.json"
verified_at: afe8ac679bf8862d8dc70fc8b2f432a4f91b2777
implementation: implemented
---

# ADR 0352：苹果端去掉金色主题色，按钮、详情页、提示字都改回系统做法

<a id="contents"></a>

## 阅读导航

- [两个问题的回答](#answers)
- [前提](#premises)
- [根因](#root-cause)
- [决定](#decision)
- [实现对照](#implementation-map)
- [上线顺序](#delivery-order)
- [放弃的做法](#options)
- [后果](#consequences)

本文的“主题色”指 App 里所有控件统一染上的那一种颜色（现在是向日葵金，代码里叫 `hmSun`）。“强调色”是苹果的说法（accent color），意思一样。“系统组件”指苹果 SwiftUI 自带的开关、列表、按钮样式，不是我们自己画的。“详情页”是点一条东西进去看全部内容的那一页。“原型”是可以点的网页模型，用来在写代码前看效果：<https://claude.ai/artifact/W7ZofA9Xsgsc2D8iRD49Pb>（v2）。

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
| 长回答长按用的是“弹层停稳”那种震动 | [改之前的 AnswerLift.swift 第 51 行](https://github.com/sixianli/himawari-agent/blob/afe8ac679bf8862d8dc70fc8b2f432a4f91b2777/clients/apple/Sources/HimawariChat/AnswerLift.swift#L51)（已并进 `MessageLift.swift`） | `Haptics.shared.report(.sheetSettled)` |
| 停止钮只在“准备中”或“已经有运行”时存在 | `clients/apple/Sources/HimawariChat/ChatView.swift:840-841` | `if store.isPreparing(in: threadId) { ... }`；`guard let stopRun, !stopping, let run = store.workingRun(in: threadId) else { return nil }` |
| App 图标和标志的金色是品牌，另有线程在改 | ADR 0314（PR 1381 已合并）、PR 1382 | 本文不动图标、开屏标志和聊天顶部的 3D 向日葵形象 |

<a id="root-cause"></a>

## 根因

1. **金色到处都是。** 规范第 86 条定了金色是唯一强调色，`RootView` 最外层 `.tint(Color.hmSun)`，于是系统的“完成”钮、开关、链接、所有 `Button` 默认都是金的；另有约 50 处手写 `Color.hmSun`（状态字、对勾、图标、进度点），token 里 `link`、`replyBar`、`codeKeyword`、`streamingDot`、`glyph`、`highlight`、`doneFill` 也都是金或金的变体。删除用的 `danger` 是自定的粉红（深色 `#efa095`），不是系统红。
2. **记忆详情显示不全。** 详情是一个自己量高度的弹层（`.height(detailHeight)`），量出来的高度超过屏幕就被压到屏幕高，里面是不能滚动的 `VStack`，标题字号又是 26 点粗体，系统只好把字截成“…”。规则详情（改之前的 [RuleDetailSheet.swift](https://github.com/sixianli/himawari-agent/blob/afe8ac679bf8862d8dc70fc8b2f432a4f91b2777/clients/apple/Sources/HimawariManage/Memory/RuleDetailSheet.swift)，已删）是同一种写法；“做过的事”详情里改前原文和内容写死了最多 6 行（`DoneActionPage.swift:44`、`:69`）。
3. **按钮一边是字一边是胶囊。** 详情页的按钮是自己画的：“删除”是一段红字，“改一改”是灰底胶囊（改之前的 [MemoryDetailSheet.swift 第 61–77 行](https://github.com/sixianli/himawari-agent/blob/afe8ac679bf8862d8dc70fc8b2f432a4f91b2777/clients/apple/Sources/HimawariManage/Memory/MemoryDetailSheet.swift#L61-L77)、[RuleDetailSheet.swift 第 64–71 行](https://github.com/sixianli/himawari-agent/blob/afe8ac679bf8862d8dc70fc8b2f432a4f91b2777/clients/apple/Sources/HimawariManage/Memory/RuleDetailSheet.swift#L64-L71)，这两个文件已删），两个同级的动作长得不一样，也不是系统按钮样式。
4. **说明字多。** 每个动作下面都配一句解释（“不要的进回收站，7 天内能恢复”“为什么没先问你：……”），这些话该出现在点了之后的确认里或干脆不需要。
5. **长按有时不震。** 长回答长按走我们自己的震动 `.sheetSettled`，它和“弹层停稳”共用一个事件，3 秒内第二次被节流规则吞掉；所以“按一下震了，第二次再按又不震”。短消息走系统长按菜单，震动是系统给的，两条路的手感也不一样。震动生成器每次新建、没提前准备（`prepare()`），第一次有延迟。
6. **发送后停止钮突然冒出来。** 停止钮的来源有两段：发送请求还没回来时算“准备中”，回来后要等到服务器的运行出现才有。两段中间有一个空档，停止钮先出现、消失、再出现；再加上三个各自独立的动画（`hasContent`、`sending`、`stop == nil`），按钮和上面那一行不是同一时刻变，看起来就是跳。

<a id="decision"></a>

## 决定

1. **不再有主题色。** 删掉最外层 `.tint(Color.hmSun)` 和全部手写的 `hmSun`、`hmSunBright`。按钮、链接、选中用文字色（深色模式白、浅色模式黑）；开关用系统默认绿；删除和“不可挽回”的动作用系统红（`Button(role: .destructive)`，颜色用 `Color.red`）；“开着”“连着”这类状态只写字、用灰色，不再上色；进度点、引用条、代码关键字改用灰阶。token 里删掉 `sun`、`sunBright`、`glyph`、`highlight`、`iconTile`、`doneFill`，`link`、`replyBar`、`codeKeyword`、`streamingDot` 改指向灰阶，`danger` 改为系统红。
2. **品牌只留在标志上。** App 图标、开屏标志、聊天顶部的 3D 向日葵形象保持现状，归 ADR 0314 和 ADR 0328 管；气泡颜色设置里的“向日葵金”是主人自己可选的一项，留着，默认仍是暖灰。
3. **详情页一律显示全文。** 记忆详情、规则详情从“量高度的弹层”改成推进去的页面（系统 `List`，可以滚，可以右滑返回），正文用 17 点正文字号显示全文；“做过的事”详情去掉 6 行上限。列表行可以只显示两三行，点进去必须是全文。
4. **按钮用系统样式，同级的长得一样。** 设置和详情页里的动作做成列表里的按钮行，照 iPhone“设置”App：普通动作一行（文字色），删除单独一组、红字；弹层和卡片里的按钮用系统的 `.glass` 和 `.glassProminent`（一屏最多一个突出的），删除用 `role: .destructive`。删掉自己画的胶囊按钮（`Components.swift` 的 `primary`/`secondary` 胶囊和两个详情弹层里的 `pill`）。“完成”用系统导航栏的普通玻璃钮，不再是金底。
5. **说明字能删就删。** 删掉动作下面的解释句；后果要让主人知道的，放进点了之后的系统确认里（例如删除确认写“进回收站，7 天内能恢复”）。保留下来的只有一种：不写就会误会的事实，最多一行，放在分组底部的小号灰字（系统的分组脚注）。逐页删哪些见第 10 条 C 组。
6. **长按每次都震，两种消息手感一样。** 长按浮起换成单独的“长按浮起”事件，主人自己触发的事件不走 3 秒节流（节流只管 Himawari 发起的提醒）；震动生成器在手指按下时 `prepare()`，浮起那一刻出震。长回答的浮起和系统长按菜单用同一种震动（系统长按菜单的轻震）。
7. **发送钮原地变停止钮。** 输入条右边只有一个圆钮，按状态换图标：空的时候是麦克风，有字是发送，从点发送那一刻到回答结束一直是停止；图标用同一个动画淡入淡出，圆钮本身不消失、不缩放。“正在回答”用一个状态算（从发送到运行结束），中间不再有空档；还没拿到运行时点停止，等于撤回这条消息。上面那一行状态和按钮在同一个动画里一起变。
8. **加检查，防止回退。** `clients/apple/scripts/check-design.mjs` 加三条规则，报错写明改法：
    - `no-theme-color`：苹果端代码（除了标志和形象的几个文件）不许出现 `hmSun`、`hmSunBright`、`DesignTokens.Colors.sun`，不许在界面最外层设非系统的 `.tint`；用现在的 `RootView.swift:41` 当反例证明会拦。
    - `no-measured-sheet`：不许用 `.presentationDetents([.height(量出来的高度)])` 装可能变长的内容；用现在的 `MemoryRootView.swift:95` 当反例。
    - `no-hand-drawn-button`：`Button` 的标签里不许自己画 `Capsule()` 底；用现在的 `MemoryDetailSheet.swift:76` 当反例。
   另加两条单元测试：两次长按相隔 1 秒都要震（现在第二次不震，测试先失败）；“发送后、运行出现前”右边仍是停止钮（现在中间有空档，测试先失败）。再加一条界面测试：打开一条 400 字的记忆，最后一句在页面上能找到。
9. **改规范。** `docs/ui-ux-design-guide.md` 设计语言一节“克制，中性为主”改成“不设主题色，颜色只用系统的绿、红和黑白灰；向日葵金只在标志里”；第 86 条整条改写为本决定第 1 条；第 55 条、第 67 条里“向日葵金”“浅金底”的说法一并改掉；“不良设计”表补这次的四件事。

10. **全 App 逐页清单，同意后每一项都改。** 按代码把 iPhone 每一页过了一遍（截图核对见[上线顺序](#delivery-order)第 4 条），共 33 项：

    | 编号 | 在哪 | 现在 | 根因 | 改成 |
    | --- | --- | --- | --- | --- |
    | A1 | 全 App 最外层 | 系统的按钮、开关、链接全被染成金色 | RootView、登录页、分享面板、Mac 都在最外层设了 .tint(Color.hmSun)；规范第 86 条规定金色是唯一强调色 | 删掉最外层染色和第 86 条；按钮和链接用文字色，开关用系统绿 |
    | A2 | Himawari 页、个性化、导入记忆的“完成”（5 处） | 金底胶囊 | 自绘的“完成”按钮样式，底色 doneFill 是金 | 系统导航栏的普通玻璃钮，删掉这个自绘样式 |
    | A3 | 记忆页、各设置页、设备动作、位置卡、记忆编辑的开关（6 处） | 金色开关 | 每处单独 .tint(Color.hmSun) | 系统默认开关（绿） |
    | A4 | 设备、感知、健康、Himawari 的设备页的“开着”“连着” | 金字 | 状态字手写 hmSun（AccessState 等 6 处） | 状态只写字、用灰色，不上色 |
    | A5 | 密码页、分享面板、Safari 扩展的对勾 | 金色对勾 | 手写 hmSun | 文字色对勾 |
    | A6 | 聊天顶部“后台在办”胶囊、任务页“在做”、后台弹层的超预算圆点 | 金色图标、圆点、字 | 手写 hmSun（BackgroundWorkView 5 处、TasksView 1 处） | 图标和字用文字色；超预算用系统橙色小点（这是要你注意的状态，HIG 允许状态色） |
    | A7 | 聊天：发送失败的“重发”“不发了”、过程行“等你同意”、链接、引用条、代码关键字、写回答时的小点 | 金色 | 手写 hmSun；token 里 link、replyBar、codeKeyword、streamingDot 指向金 | 按钮和链接用文字色（链接加下划线），引用条和小点用灰 |
    | A8 | 附件面板、浏览器实时画面、闹钟提醒、“全部撤回” | 金色圆、金点、金字 | 手写 hmSun 或跟着最外层染色 | 文字色或系统默认 |
    | A9 | 所有“删除”“暂停规则”和出错提示 | 自定的粉红色（深色 #efa095） | token danger 是自调的颜色，不是系统红 | 系统红（Button role: .destructive） |
    | B1 | 记忆详情 | 长记忆截成省略号，没有展开 | 按内容量高度的弹层被压到屏幕高，里面不能滚 | 推进去的页面，全文，能滚 |
    | B2 | 规则详情 | 长规则同样会被截 | 同一种不能滚的弹层写法 | 同 B1 |
    | B3 | 做过的事详情：改之前、内容 | 最多 6 行，没有入口 | 写死 lineLimit(6) | 去掉上限，显示全文 |
    | B4 | 表格文件预览的格子 | 每格最多 3 行，没有入口 | 写死 lineLimit(3) | 点格子弹出全文（照 Numbers 的做法） |
    | C1 | 记忆详情 | “不要的进回收站，7 天内能恢复” | 把后果写在按钮旁 | 挪进删除确认 |
    | C2 | 做过的事详情 | “为什么没先问你：……这类事默认直接做。” | 同上 | 缩成一行“能撤回的事 Himawari 直接做，不先问。” |
    | C3 | 任务页顶部 | “你交代的每一件事一行，最新的在上面。点进去看……” | 解释页面怎么用 | 删 |
    | C4 | 后台在办弹层 | “……左滑可以停下一件事……有话在主对话里说……” | 教手势，规范第 89 条本来就不许 | 删 |
    | C5 | 定时提醒页 | “所有提醒、周期任务……点进去能暂停、能撤销”和“在主对话里说‘取消交房租的提醒’也行” | 解释页面怎么用 | 两句都删 |
    | C6 | 做过的事列表底部 | “发信和连接应用的写操作先等这么久再做……0 秒就是马上做。” | 解释设置项 | 删，设置项名字改成“发出前等几秒”自己说清 |
    | C7 | 外观页 | “‘跟随系统’会随……自动切换”“只改你发的消息的气泡颜色……” | 解释系统常识 | 删 |
    | C8 | 感知页 | “每一项都能单独关。关掉后不再记新的……” | 解释开关 | 删 |
    | C9 | 分享面板和 Safari 入口页 | 三句说明 | 解释入口 | 留“你不点，Himawari 一页也读不到”，其余删 |
    | C10 | 服务器状态页 | “这台设备最后一次读到服务器各部件都正常的时间” | 解释一行数字 | 删，行名改成“上次全部正常” |
    | C11 | 登录页 | “设置码由服务器上的管理命令生成……”“只在换服务器时改……” | 给开发者看的话 | 删两句 |
    | C12 | 删除感知记录 | “服务器和这台 iPhone 上的一起删掉。” | 后果写在页面上 | 挪进删除确认 |
    | D1 | 记忆详情 | 左边红字“删除”，右边灰胶囊“改一改” | 自己画的按钮 | 列表按钮行：“改一改”一行，“删除”单独一组红字 |
    | D2 | 规则详情 | 红字“暂停”+ 灰胶囊“再确认”“改一改” | 同上 | 同 D1 |
    | D3 | Himawari 自己想到的事下面的选项 | 白底细边、浅金底带发送图标、灰字“不用了”三种样子 | 规范第 67 条按类型各画一种 | 都用系统玻璃按钮，带动作的那个加发送图标，不加颜色 |
    | D4 | 等你同意卡、允许页、密码页、浏览器登录 | 红字和胶囊混用 | 自绘胶囊样式（RowPillButtonStyle、CapsuleButton） | 一屏里最主要的那个（同意）用系统突出按钮，其余用系统普通按钮，删除用系统红；删掉两套自绘胶囊样式 |
    | D5 | 全 App 118 处按钮 | 按下只是变淡 | 自绘 .pressable 样式 | 能用系统按钮样式的全换成系统的（有系统按下效果、无障碍形状），换不了的写原因 |
    | E1 | Himawari 页里的详情和编辑 | 弹层上再叠弹层 | Himawari 页本身是弹层，里面的详情又用 .sheet | 里面的详情都改成推进去的页面（规范第 71 条：同时只有一个弹层） |
    | E2 | 长按消息 | 紧接着再按不震 | 同一种震动 3 秒内只放一次 | 你自己按的不节流，按下时预热 |
    | E3 | 发送后 | 停止钮出现、消失、再出现，上面一行跟着跳 | “发出中”和“开始回答”之间有空档，三个动画各管各的 | 同一个圆钮原地从发送变停止，一个动画 |

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/tooling/apple-design-check.test.mjs`「rejects the gold theme color and an app-wide tint at the root, with the lines that painted the app gold (ADR 0352)」；`test/tooling/apple-design-check.test.mjs`「generates the app accent color from the text token, so buttons and links are black or white」 | |
| 2 | 已做 | `test/tooling/apple-design-check.test.mjs`「rejects the gold theme color and an app-wide tint at the root, with the lines that painted the app gold (ADR 0352)」；`test/tooling/apple-design-check.test.mjs`「emits bubble color presets and checks their text contrast in both appearances」 | |
| 3 | 已做 | `clients/apple/App/UITests/SettingsPagesTests.swift`「testALongMemoryShowsItsWholeTextAndTheButtonsBelowItAtEveryTextSize」；`test/tooling/apple-design-check.test.mjs`「rejects a sheet sized to its measured content, which cut a long memory off (I-261217-vcpz)」 | |
| 4 | 已做 | `test/tooling/apple-design-check.test.mjs`「rejects a capsule drawn behind a button, and accepts system button styles」；`test/tooling/apple-design-check.test.mjs`「sends every prominent button through prominentButton(), so its label never falls back to white on the near-white dark accent」 | |
| 5 | 已做 | `clients/apple/App/UITests/SettingsPagesTests.swift`「testALongMemoryShowsItsWholeTextAndTheButtonsBelowItAtEveryTextSize」。C 组逐条在 main 上搜过原句，都已删掉或挪进删除确认（PR 1396） | |
| 6 | 已做 | `clients/apple/Tests/HimawariCoreTests/HapticPolicyTests.swift`「twoLongPressesOneSecondApartBothBuzz」；`clients/apple/Tests/HimawariCoreTests/HapticPolicyTests.swift`「himawarisRepeatsWithinTheWindowBuzzOnce」 | |
| 7 | 已做 | `clients/apple/Tests/HimawariChatTests/ComposerButtonsTests.swift`「theMicrophoneIsThereOnlyWhileThereIsNothingToSend」；`clients/apple/Tests/HimawariChatTests/ComposerButtonsTests.swift`「stopIsThereForAsLongAsItWorksWhateverIsTyped」；`clients/apple/Tests/HimawariChatTests/ComposerAnsweringTests.swift`「theRightButtonStaysStopFromSendUntilTheRunAppears」。有字时停止和发送并排，是 [ADR 0384](0384-the-chat-input-is-one-thin-bar-whose-buttons-appear-only-when-they-can-act.md) 后来改的 | |
| 8 | 已做 | `npm run check:apple-design`；`test/tooling/apple-design-check.test.mjs`「rejects a sheet sized to its measured content, which cut a long memory off (I-261217-vcpz)」；`test/tooling/apple-design-check.test.mjs`「rejects a capsule drawn behind a button, and accepts system button styles」 | |
| 9 | 已做 | 规范第 86 条和“不良设计”表已改，由 `npm run check:apple-design` 照着拦 | |
| 10 | 已做 | `test/tooling/apple-design-check.test.mjs`「rejects the home-made pressable style on new buttons, so list rows and text buttons keep the system press feedback (ADR 0352)」；换不了系统样式的按钮连同原因登记在 `clients/apple/scripts/design-baseline.json`。33 项随 PR 1396、1467 合并 | |

<a id="delivery-order"></a>

## 上线顺序

1. PR 1：规范、token、三条检查、去掉全部金色（本决定 1、2、8、9，清单 A 组）。
2. PR 2：详情页全文、按钮、提示字、弹层叠弹层（3、4、5，清单 B、C、D 组和 E1），带界面测试。
3. PR 3：长按震动和发送钮（6、7，清单 E2、E3），带两条单元测试。和长按慢的修复（PR 1370，已合并）改的是同一个长按浮起文件（现在是 `clients/apple/Sources/HimawariChat/MessageLift.swift`），以 main 为准。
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
- Mac App 和分享面板一起去掉金色（它们也在最外层设了 `.tint(Color.hmSun)`）；Apple Watch App 以后做界面时照同一条。
- 第 7 条里“右边只有一个圆钮，空的时候是麦克风，有字是发送”已由 [ADR 0384](0384-the-chat-input-is-one-thin-bar-whose-buttons-appear-only-when-they-can-act.md) 改掉：麦克风只画线条，单独在圆钮左边，有东西可发时才出现发送；“发送原地变停止、不闪不跳”不变。
