---
status: active
supersedes: ""
superseded_by: ""
date: "2026-10-29"
covers: "AGENTS.md, clients/apple/scripts/check-design.mjs, clients/apple/scripts/design-baseline.json, clients/apple/App/UITests/AccessibilityAuditTests.swift, clients/apple/App/UITests/accessibility-baseline.json, .github/workflows/apple.yml, assets/brand/himawari/v3/logo-sunflower-disc.svg, scripts/check-brand-assets.mjs, scripts/check-design-sources.mjs"
verified_at: "aa96d6e6381865341c04149b711415e566fedc9a"
---

# Himawari 苹果客户端设计规范

<a id="contents"></a>

这份文档管 iPhone、Apple Watch、Mac 三个 App 的界面和交互，记四样东西，供协调者和以后每个做界面设计的线程参考：

- **好的设计规范**：从下面两类例子里总结出的规则，改界面时照着做。
- **优秀设计**：Andy 批准过、而且明确说喜欢的设计。
- **不良设计**：做出来后被 Andy 指出、或被检查拦下的问题，写清原因和改法。
- **自动检查**：规范里已经变成程序检查的部分，每项写明用哪条命令或哪个作业来查，拦下什么问题；还要靠人看的部分也列在那里。

规则没写到的情况，照苹果当前版本的《Human Interface Guidelines》（苹果官方的界面设计规范，<https://developer.apple.com/design/human-interface-guidelines>）和下面的[总原则](#attention-first)判断（[Andy 定的长期规则](../.claude/rules/owner-standing-rules.md#apple-clients-follow-the-hig)）。网页已决定删除（[ADR 0309](adr/0309-apps-sign-in-with-passkeys-and-the-web-is-removed.md)），网页的设计和规则不是 App 设计的依据，也不拿来对照；它们的历史只在 git 里。`npm run check:design-sources` 拦下设计文档和规则里又把网页当依据的写法。

文档由 Andy 在 2026-10-29 提出：“任何我们遇到的 UI 和 UX 的问题，都记入到本项目的 UI UX 设计的‘不良设计’中，而把我们确定下来的、我很喜欢的设计记入本项目的‘优秀设计’中，并维护一个适合本项目的《好的设计规范》”。规则编号沿用原来的编号，网页那部分删掉后留下空号，别的文件按编号引用的仍然有效（例如“第 70 条”）。

**怎么用。** 改界面之前先读完[好的设计规范](#rules)。交付时，把这次遇到的新问题补进[不良设计](#bad)，把 Andy 新批准的设计补进[优秀设计](#good)；新问题如果能归纳成一条新规则，也补进规范，编号接着最大的往下排。批准的原型和截图在 `docs/assets/apple-clients/` 下。

目录：

1. [好的设计规范](#rules)
2. [优秀设计](#good)
3. [不良设计](#bad)
4. [自动检查](#gates)

<a id="rules"></a>

## 好的设计规范

每条规则后面括号里是它的出处：Andy 的原话、事故编号（见[事故与门槛清单](incidents-and-gates.md)）或 ADR（架构决策记录，记下一个长期决定和理由的文档）。

<a id="attention-first"></a>

### 总原则：主人的注意力最宝贵


**只在合适的地方，展示合适的、有必要的信息。** 主人的注意力很宝贵，页面上每多一样东西，都会从真正重要的信息那里分走一点注意力。判断一样东西要不要放上页面，不看它“对不对、有没有用”，只看“站在主人的角度，他此刻是不是足够需要它”。下面所有规则都从这一条来；规则没写到的情况，按这一条判断（2026-11-03，Andy：“设计 UI/UX 里面的设计原则就是：只在合适的地方，展示合适的、有必要的信息……用户的注意力是很宝贵的，不要用一些无关的信息去抢占用户的注意力”）。

做设计和交付原型前，对页面上的每一样东西过一遍：

- **他此刻要不要？** 不是主人下一步要用的，不放。
- **放在这里对不对？** 该在别处出现的，挪到它作用的地方旁边。
- **已经出现过了吗？** 同一个信息、同一句话、同一个日期只出现一次。
- **是说明还是内容？** 说明文字收进点开才看到的一层，默认不显示。
- **他能直接看懂吗？** 名字自己说清是关于什么的，不要他自己翻译。
- **他会被打扰吗？** 不抢眼的信息不用醒目的颜色、动画或常驻提示。
- **轻重和他要不要管一致吗？** 要他定的最显眼，对他说的话其次，过程（内部怎么商量、怎么修、第几步、第几版）默认不出现，收进点开才看到的那一层。面积也算轻重：不用他管的东西，不能比对他说的话占得多。

[↑ 返回目录](#contents)


<a id="apple-clients"></a>

### 苹果客户端

这一节管 iPhone、Apple Watch、Mac 上的 App。批准的原型和截图在 `docs/assets/apple-clients/` 下，说明在[详细设计的“界面照哪一版做”](execution/specs/2026-11-11-apple-device-body-design.md#ui-baseline)。

<a id="design-language"></a>

#### 设计语言（定稿，不再改）

**三个 App 照 Claude iOS App 的设计风格和设计语言做，这是定稿，以后不再改。** Andy 2026-12-05 原话：“请你固定住这个风格，我的意思是 Claude 的这个设计风格，还有它的设计语言，以后不要再改了……还要把这个设计风格和语言写到 UI 的 iOS App 开发规范里面去，指导后面的 iOS 开发。不要再改着改着又改回去了”。起因是设置页图标先后做成“按外形缩放的 SF Symbols”和“金底白线的实心方块”，都被否；Andy 发来 Claude iOS App 的设置、连接、功能几页截图，要求“无论是图标还是整个设置页，都完全去抄它的这个风格”。他认可的原型是 `docs/assets/apple-clients/2026-12-05-claude-style/settings-prototype.png`。

- **以后怎么用。** 每个线程设计或修改 iPhone、Apple Watch、Mac 的界面，先对照这一节；不得提出偏离它的方案，也不得把已经按它做好的地方改回别的样子。只有 Andy 亲口改这一节才算数。本文件其他条和这一节冲突时，以这一节为准，并顺手把那一条改成一致。学的是视觉和组件，不动功能和页面结构（第 59 条）。
- **不设主题色，颜色只用系统的绿、红和黑白灰；向日葵金只在标志里。** 页面大面积是中性的底色和卡片；按钮、链接、选中用文字色（深色模式白、浅色模式黑），开关用系统默认的绿，删除和不可挽回的动作用系统红，其余状态只写字、用灰色。向日葵金只出现在 App 图标、开屏标志和聊天顶部的 Himawari 形象里，以及主人自己可选的气泡颜色“向日葵金”。不描边，不加装饰的阴影和渐变。Andy 2026-12-17 原话：“整个 iOS 的 App 里面，可以把那些金色的主题去掉吗？简洁一点，遵守苹果的 UI 设计指南就行”（[ADR 0352](adr/0352-apple-apps-drop-the-gold-accent-and-use-system-controls.md)）。
- **图标是一套细线图标。** 用 Tabler Icons 线条款（MIT 许可的开源图标），全部画在同一个 24×24 的网格上，线宽 1.5（60 点以上的大图标 1.3），不填色，不加底色块。列表行的图标和正文同色（`rowIcon` 取 `text`），同一列表里每个图标同样大小（`RowIcon`，`IconSize.listRow`），所以看起来一样大靠的是同一套网格，不靠逐个缩放。只有系统控件里的小符号（箭头、关闭、发送、暂停、停止）仍用 SF Symbols，名单是 `IconName.systemGlyphs`。服务器状态这类本身表示状态的图标可以用状态色（`RowIcon(_:statusColor:)`）。
- **列表和设置页。** 总页和点进去的每一页用同一个骨架 `GroupedPage`（`clients/apple/Sources/HimawariDesign/GroupedPage.swift`）：系统的 `List` 加 `.insetGrouped`，分组是大圆角卡片，卡片之间留白。底色用苹果的分组底色（`systemGroupedBackground`），卡片用 `secondarySystemGroupedBackground`，浅色、深色和弹层里各用哪个值由系统给；行高和间距也由系统给，不写死最小行高，能点的地方不小于 44 点。页面自己不写列表样式、滚动容器、卡片和行高。左边线条图标、17 点正文标题，右边灰色的值和 ›；分隔线从文字处开始；分组标题是系统的小号灰字。Andy 2026-12-22 说“所有的二级页好丑！不符合苹果的设计”，看过原型后选“甲，全部照这套做”，同意把原来的底色（和白卡片几乎同色）和写死的 60 点、44 点行高改成这样（[ADR 0385](adr/0385-the-himawari-page-shows-himawari-first-and-every-second-level-page-uses-one-skeleton.md)）。
- **外面的账号和应用用它自己的标志。** 标志由服务器从那个应用的登记信息里取，取不到就用上面那套细线图标；Himawari 自己的图标不变（同一次同意，[ADR 0385](adr/0385-the-himawari-page-shows-himawari-first-and-every-second-level-page-uses-one-skeleton.md)）。
- **导航。** 系统导航栏，返回和“完成”是系统的玻璃圆钮，标题居中；推进去的页面可右滑返回（第 70 条）。
- **字。** 界面用系统字；聊天的字体和字号由主人选，默认系统字（第 56 条）。一行只说一件事，没接通的不放（第 70 条）。
- **门槛。** `test/tooling/apple-icon-consistency.test.mjs` 拦下：设置和它下面各页不经 `RowIcon` 画的图标、`RowIcon` 里画 SF Symbols 或加底色块（用 2026-12-04 被否的金底版本做反例）、把系统小符号当行图标、图标图片不在 24 网格上或线宽不对；`clients/apple/Tests/HimawariManageTests/RowIconSizeTests.swift` 查“照片和文件”的每种文件和设置页每个入口用的都是这套线条图标。

35. **动画只在表达状态时才动，并尊重系统“减弱动态效果”。** iPhone 聊天页顶部的小圆里是 3D 的 Himawari 形象，一直在动，动作和表情跟着它在做的事变（空闲、在听你、在准备、在想、在办事、在写回答、等你同意、做完了、出错了、你点了停下、连不上十一种；在办事时每种步骤还各有自己的动效，步骤一换就跟着换，见 [ADR 0413](adr/0413-every-step-has-its-own-motion-and-the-sunflower-gets-a-new-face.md)、[ADR 0328](adr/0328-the-chat-top-shows-a-3d-himawari-that-moves-with-what-it-is-doing.md)、[ADR 0347](adr/0347-the-chat-top-himawari-becomes-a-truer-sunflower-that-shows-its-state-with-light.md)），任何状态都不整体变灰，不在屏幕上就停；其余地方的标志一律静止；系统开启“减弱动态效果”时，所有位置变化的动画都不启动（[ADR 0126](https://github.com/sixianli/himawari-agent/blob/baf02ebc4f376a27aa2a8d2871cc4a897a42c7e2/docs/adr/0126-sunflower-mark-grows-233-seeds.md)、[ADR 0308](https://github.com/sixianli/himawari-agent/blob/1bc2b8886e7af7292d87642d057a78c8788860d7/docs/adr/0308-sunflower-mark-seed-count-follows-its-size-except-the-chat-puck.md)）。
53. **App 的每一页都用原生界面做，按手机的用法重新设计，不把网页嵌进来，也不照搬网页的布局**（Andy 2026-11-12：“你不会要跟我说你是直接把网页迁移到 ios app 吧？”；[ADR 0247](adr/0247-apple-clients-are-fully-native-with-a-capability-table.md)）。
54. **iPhone、Apple Watch、Mac 三个 App 的图标一律是同一套细线图标，不填色，不加底色块，见[设计语言（定稿）](#design-language)。** 2026-11-26 Andy 曾逐个圈选 SF Symbols 和 Tabler（原话：“我用红框框出来的都是我想要的……不要往里面填充颜色。我不喜欢视觉不一致的地方”）；两套混用让设置页图标看起来大小不一，他前后指出三次（I-261202-03cg），2026-12-04 改成金底白线的实心方块又被否（“好丑啊，这个金底实心啊”）。2026-12-05 起除系统控件里的小符号（`IconName.systemGlyphs`）外，全部改用 Tabler 线条款，线宽 1.5，画在同一个 24 网格上。输入条右下角深色圆钮里的停止和暂停、小圆点用实心；输入条右下角的实心圆钮（发送、停止）和主按钮一样用文字色（`text`）做底、`onText` 做图标（2026-11-28 在 GitHub 上跑出的真机模拟器截图里，深色下原来的近黑圆钮压在深色输入栏上几乎看不见）。对话里的过程行、输入条、附件面板，图标颜色跟旁边的字走。设置和它下面每一页的列表行，图标一律用 `RowIcon` 画：和正文同色，同一大小。大小随动态字体放大（`@ScaledMetric`，最多放到 xxxLarge，免得撑破固定大小的圆钮）。服务端发来的过程行图标名（`activityIcon`）不变，由 App 换成对应图标。Himawari 没挑图标、或者挑了“其他”（`puzzle`）时，服务端用这个工具自己登记的名字和图标（写文件是带笔的文件，搜网页是地球放大镜，派子任务是分叉图标并写出子任务标题，见 `packages/gateway-contracts/src/process-step.ts`）。每个能给模型用的工具都必须登记，`apps/agent-service/test/process-step-coverage.unit.test.ts` 对照工具动作登记表，漏一个就失败；不再有“使用工具”加小圆点的通用兜底（2026-12-08 Andy 截图：开子任务四步全是“使用工具”和黑圆点）。过程行不出现拼图（2026-12-07 Andy：“icon 完全和这个动作做的动作不匹配”）。哪个名字对应哪个 SF Symbol 仍写在 `clients/apple/Sources/HimawariDesign/Icon.swift` 的 `IconName.symbol`（系统小符号和无障碍用），Tabler 的图片由 `clients/apple/scripts/make-icons.mjs` 按 `clients/apple/scripts/icons.json` 生成。
55. **导航和按钮是浮在内容上的一层玻璃，颜色用得少。** 顶上她的头像、返回钮、输入条都浮在内容上面，内容从下面滚过去；卡片不描边，靠浅灰底和柔和阴影分层，阴影只投在卡片的底形上，不投在卡片里的字和图标上（SwiftUI 的 `.shadow` 加在整张卡片上时会给里面每个字都描一圈影子，字发虚、无障碍审计判对比度不够；代码里用 `hmRaised`，`check-design.mjs` 的 `content-shadow` 规则拦下别的写法）；按钮用系统样式（玻璃 `.glass`、一屏最多一个突出的 `.glassProminent`，列表里的动作是一行按钮），同级的动作长得一样，不自己画胶囊底；不设主题色（第 86 条）（Andy 2026-11-12 要求按苹果现行的 iOS 设计规范做，“简洁、优雅、有设计感”；批准“可以，就按照最新版原型做”）。
56. **聊天的字体和字号由主人在“Himawari 页 → 个性化 → 聊天文字”里选，默认是苹果系统字，跟着系统字号走（ADR 0362）。** 范围是她的回答、自己发的气泡和输入框，设置页等其他界面一律是系统字。字体三选一：“系统”（默认）英文 SF Pro、中文苹方、日文冬青黑体，中文和日文字从系统按语言给的后备字体清单里取（苹果 Core Text 按语言列出后备字体的接口），不写死字体名；“衬线”英文 New York，中文是随 App 打包的思源宋体简体版（Noto Serif SC，只留 GB2312 的 7445 个字），日文是随 App 打包的思源宋体日文版（Noto Serif JP，只留 JIS X 0208 加假名和标点共 7292 个字），每种两个字重，打包的字里没有的字再由系统字补上；“其他字体”用苹果自带的字体选择器 `UIFontPickerViewController`，列表由设备给，选中的字体只管英文字母，中文和日文字按语言用系统字补。一段话里有假名就按日文选字形，否则按中文；排版语言仍固定为英文，这样中文全角标点在任何手机语言下都占一个字宽。字号是相对系统字号的 8 档（小 3 档到大 4 档，默认“和系统一样”），在系统“动态字体”（Dynamic Type，设置 → 显示与亮度 → 文字大小）的档位上加减，最大到系统最大的辅助字号；系统字号变了聊天照样跟着变。滑杆用 iOS 26 系统滑杆的分档刻度，填色从默认那一档起算（`neutralValue`），每换一档用选档震动，回到默认震得重一点，走项目的震动封装、跟着“震动”设置。代码块和行内代码仍是等宽系统字。`npm run check:apple-design` 会拦下自定义字体（`.custom(…size:)`、`UIFont(name:)`）和衬线字（`design: .serif`），只放行聊天字体文件 `ChatFont.swift` 里的系统衬线。“她的页面”顶上的 himawari 字样是标志图片，不是文字，不受这条约束。依据：Apple《Human Interface Guidelines》的 [Typography](https://developer.apple.com/design/human-interface-guidelines/typography)；思源宋体的许可是 SIL Open Font License 1.1，许可全文随字体放在 App 里，“关于”页列出了它。2026-11-27 起回答曾固定用衬线（Andy 照 Claude App 截图要求），2026-12-19 Andy 同意原型第 5 版后改为默认系统字、衬线留作可选。
57. **对话里“它正在做什么”只占一行，紧跟在引起它的那句话下面。** 每句话下面只有自己那一行，服务器说是哪句话的就画在哪句话下，App 不猜；新问题问出去以后，旧任务那一行留在原处，不搬到最底下。一行只有六种样子：在排队（写明在等哪一件）、在做、在等你同意、没做成（写明原因）、停了、做完了；只有“在做”有时间，算的是手上这一步，换一步从头算；答案接在自己那句问话下面，这一行原地变成答案，不带引用；只有后面的问题已经先答了，才作为新消息带着你当时那句话的引用出现在最下面，原处只留小字“答在下面”，点了跳过去；放在哪由服务器在正式答案开始写时定下来，以后不挪；答案写好时不在屏幕里，输入框上面出一个小按钮“「哪个问题」答好了”，看见答案就没了，正在看的字不跳（Andy 2026-12-30 同意，原型 <https://claude.ai/artifact/WAeJfCWXWGN7Bjb3caeEkT>，[ADR 0430](adr/0430-answers-stay-with-the-question-they-answer.md)）。不是你说的话引起的活不在聊天里画进度（Andy 2026-12-23 同意，原型 <https://claude.ai/artifact/C53UFCyeuhqTMRTQChGGjQ>，[ADR 0395](adr/0395-each-job-stays-under-the-message-that-asked-for-it.md)）。它做到一半时你又说的话，只在需要时有一行回执：“这一步停不下来，做完就改”、“那件刚做完，正在照这句改”，或读到以后写“听到了”（同时有两件以上在办时写是哪件），那件写出新的字以后“听到了”就收掉；单独答的话下面什么都不写；由服务器说是哪一种，App 不猜；长按这句话，选“这是另一件事”或“其实是改「哪件」”改判断，“这句话去了哪”里看从哪一步起改、之前做好了什么（Andy 2026-12-28 同意，原型 <https://claude.ai/artifact/RBb4fY6dsYxijo8ZhhdqEa>，[ADR 0418](adr/0418-your-words-reach-the-job-at-once.md)；回执少写、改在长按里，见 [ADR 0430](adr/0430-answers-stay-with-the-question-they-answer.md)）。这句话由 Himawari 自己写，说的是事（“正在查周五早上的新干线”），不是工具名；图标由 Himawari 从固定的 40 个动作图标里挑，没有合适的用“别的工具”那一个。换了一件事就在原地换，不往下堆。整行用系统脚注字（默认 13 点，跟着系统字号变），灰色，只有“在等你同意”用文字色；图标跟着字一起变大变小，左边和气泡里的字对齐；改了文件、停了、没做成、断网都用这同一个组件 `ProcessLineLabel`。没有一件真事可说时只有三个轻轻闪的点，不写“在准备”“在想”，读屏念“正在回答”；一步做完、等模型接着想时，那行字留在原处，不带用时，有了下一件真事才换；调工具前的那一句开场白写在这一行，不进气泡；5 秒没有任何动静才写原因（服务器慢、模型没回应、换了一条路）。进行中是图标轻轻变淡再回来，字不动（Andy 2026-12-30 说“这里这么大的字体，不美观！不优雅！”，看过原型 <https://claude.ai/artifact/PP5ReyRMCFSND7NnZwvu2K> 后同意，[ADR 0429](adr/0429-the-line-before-the-answer-says-one-true-thing-or-nothing.md)）；手上这一步过了 10 秒，它的用时接在这句话后面，和它是同一段文字，放不下就像一句话那样换行，字号多大都不把话挤窄；在你 Mac 的 Chrome 里做的一步，只在话后面接“· 在你 Mac 上”（Himawari 没写话、又是打开网页时写“在你 Mac 上打开 smart-ex.jp”），步骤页也这样写，不加说明、不出画面卡片、不自己铺满屏幕（Andy 2026-12-23 同意，原型 <https://claude.ai/artifact/TKom3oE3meQMRuPKrp7twP>）；没成功时用平常的话说出来并接着做下一步，不用红色；要主人同意时，原处换成一张同意卡片（第 67 条），卡在，这一行就不写，网页小图下面也不再写“在等你”：同一件事只说一遍（Andy 2026-12-30 同意原型第 2 版 <https://claude.ai/artifact/PQxXRdgdA2oU3EsxHRr1cH>）；做完后这一行就不留在对话里（Andy 2026-11-26 试 build 145：“做完的事还显示‘✓ 做了 1 件事’”“去掉时间”）；对话里不放看步骤的入口，对话界面保持和微信、Telegram、LINE 一样干净：长按一条回答选“查看步骤”，直接打开这一轮的页面（你说的话、每一步、这一轮分出的子任务，下一层缩进，点进去看子任务的每一步）；没有步骤的回答，长按菜单里没有这一项；聊天右上角“任务”里的“全部任务”按轮列出你交代过的每件事，标题用你的原话，最新的在上，点进去是同一个页面（Andy 2026-12-03：“我其实是想保持整个对话界面简洁，符合用户的交互直觉”“如果我长按某一条，点了‘查看步骤’之后，那就直接去到这一条相关的那个步骤页”）；没做成收成一行“没做成”，主人按了停收成一行“停了”，都不写用时，点开看每一步。系统开启“减少动态效果”时图标和三个点都不动（Andy 2026-11-12：“这四十个图标我很喜欢，设计风格我很喜欢”“同意图标由 himawari 自己从这 40 个里面挑”；图在 `docs/assets/apple-clients/2026-11-12-process-row/`）。
58. **要主人本人在场的操作（改规则、删记忆、改设置、导出、移除设备这些），点下去直接出面容识别，不另弹一个要再点一次的确认框。** 对话里的日常操作（发消息、改名、置顶、归档等）和“往少的方向”的操作（关掉或暂停感知、暂停记忆、暂停提醒、让正在跑的一轮停下）不用面容；哪个操作算哪一种，以详细设计的客户端能力表为准（随 2026-11-12 批准的原型定，[ADR 0247](adr/0247-apple-clients-are-fully-native-with-a-capability-table.md)）。
59. **Andy 说“学某个 App 的设计”，学的是视觉和组件（按钮、输入条、列表、设置页、字体），不动功能和页面结构，除非他明说**（Andy 2026-11-12：“学组件和 ui，不是说功能”）。
60. **图标、配色这类看眼缘的事，拿不准就一次并排给几套让 Andy 选，不一版一版地试**（Andy 2026-11-12：“多做几套出来给我选”）。
61. **触感每一下都有固定的含义，而且看场合。** 主人的手引起的事和 Himawari 的事分开；回答逐字出来时不震；录音和收听时不震；主人正看着时只有“等你点头”震；手表戴着就只在手表上震；设置里能调三档。页面不直接调震动，只报发生了什么事，由共用的一处决定震不震、怎么震（Andy 2026-11-12：“触感要做的智能、体贴一些”；事件表见[详细设计的“触感”](execution/specs/2026-11-11-apple-device-body-design.md#haptics)）。
62. **每一端只做它最擅长的事，不把别的端的页面搬过来。** iPhone 管提醒、随时对话、刷脸点头和各种感官；手表只有一眼看完、一两下做完的事；Mac 有完整的聊天窗口和自己的排版，再加上主人眼前的东西和这台 Mac 上的文件（[ADR 0394](adr/0394-the-mac-app-is-laid-out-for-a-mac-and-not-a-phone-page-in-a-window.md)）；要看完内容才能定的事，手表上只给“在 iPhone 上看”。一件事只在一处响，哪一端定了，其他端一起收走（Andy 2026-11-12：“每一端都有各自的优势，那就把这个优势做到最好，其他不必要的功能就可以直接拿掉”；[ADR 0258](adr/0258-each-apple-device-plays-to-its-strength.md)）。2026-12-17 起三端都做。
63. **打开就是一个主对话，不放问好、日期这类装点的字。** 灵动岛正下方居中浮着一个毛玻璃小圆（默认字号下聊天停在最新消息时直径 87 点，往上翻旧内容时缩到 52 点让出字，跟着系统字号变大、最大分别是 130 点和 78 点（`DesignTokens.Chat.puckSize`、`puckLargestSize`、`puckRestSize`、`puckRestLargestSize`，见 [ADR 0424](adr/0424-the-chat-himawari-stays-large-at-the-latest-message.md)），否则系统的无障碍检查会把它报成不支持动态字体，系统 `.ultraThinMaterial`，里面是撑满小圆的 3D Himawari 形象：黄色圆脸、蓝眼睛、粗眉毛、19 片长短和朝向各不相同的厚花瓣、粗茎和两片大叶，平时头微微转向左边，眼睛、嘴、眉毛和表情跟着状态一直在动，Andy 2026-12-25 同意原型，见 [ADR 0413](adr/0413-every-step-has-its-own-motion-and-the-sunflower-gets-a-new-face.md)；放大 30%、用光和白色小图标表达状态见 [ADR 0347](adr/0347-the-chat-top-himawari-becomes-a-truer-sunflower-that-shows-its-state-with-light.md)；以前是 55 点的向日葵标志，见 [ADR 0314](adr/0314-app-icon-and-apple-mark-use-105-seeds-in-one-gold.md)），小圆浮在对话上面，对话顶部留出它的高度（不用系统的顶部安全区栏位：用它的两版在 iPhone 作业里，长对话点“跳到最新”后 App 都卡住 30 秒以上，三次运行都复现），消息从它后面滚过去时由系统的柔和边缘效果（`scrollEdgeEffectStyle(.soft)`）淡出，和 iOS 26“信息”App 顶部一样，不另画遮罩；没有顶栏的底、himawari 字样和深色圆底（Andy 2026-11-30 看了自绘的不透明渐隐：“改回苹果规范的 UI 设计”）。点小圆打开她的页面，记忆和设置都从那一页进；没有底部页签栏、“今天”页、对话列表和“新对话”。形象的动作跟着状态变（第 35 条）；小圆本身没有暖光底色，只有忙的时候形象身后才有随状态变的光和花粉，右上角有会动的白色小图标（[ADR 0347](adr/0347-the-chat-top-himawari-becomes-a-truer-sunflower-that-shows-its-state-with-light.md)；在办事时没有图标，是一只小蜜蜂叼着这一步在碰的东西回来，花照这一步的动作做，见 [ADR 0413](adr/0413-every-step-has-its-own-motion-and-the-sunflower-gets-a-new-face.md#motion-table)），空闲时都没有；系统开了“减弱动态效果”时停在该状态的静止样子。页面上的每个数字都要说得出数的是什么（Andy 2026-11-12：“像日期、问好这些完全没有必要”；2026-11-24 20:06：“打开就是一个主对话，没有新建线程这个入口，只有一个主对话”；2026-11-25 00:06 在六种头像样式里选了这一种：“我选这一个”；2026-11-26 02:00 看了毛玻璃小圆的原型后定稿：“可以，就按照这版来做吧”，01:48：“不要背后的一团暖光”）。
64. **一屏只有一个实心的主按钮。** 要主人定的事给两个等宽的按钮，肯定的在右、实心（会删东西的除外，见第 80 条），上面写的是会发生的事（“改到 9:40”“发出去”），不写“好”“确定”“同意”。否定的按钮写不做的那件事（“不发”“不订”）。例外是同意卡片：要做的事已经写在卡片正中，按钮管的是上面选的那个范围，所以写“不要”和“同意”。她那条话下面的选项不算按钮：带动作的选项本身就写会发生的事（“回复 田中：周四 15:00 可以”），不给只表示拒绝的选项：不想要就不点。同一屏有几件事时，只有最要紧的那一件用实心按钮，其余的用浅底按钮。
65. **要再多看一点就在原地展开，不另弹一页把同一句话和同一对按钮再显示一遍。** 展开和收起用朝下、朝上的箭头；› 只用在进下一层（Andy 2026-11-12 看到底部弹层里四个一样的按钮：“好丑啊……好没有设计感”）。
66. **界面不按事情的种类写死。** 主对话的选项、同意卡片和通知上，一件事都按“一句话、明细、肯定按钮、否定按钮、来源、要不要本人在场”这一个样子画；没见过的种类照这个样子显示。服务器多一种事，界面不用跟着改（Andy 2026-11-12：“而不是一套固定死的工作流”；[ADR 0258](adr/0258-each-apple-device-plays-to-its-strength.md)）。
67. **Himawari 自己想到的事就是主对话里她的一句话。** 有可点的下一步时，下面给最多 3 个选项，彼此意思不重叠，横着排、放不下才换行，每个至少 44 点高（[ADR 0421](adr/0421-a-message-offers-at-most-three-choices-and-one-way-to-decline.md)）：都是一圈淡虚线框、没有底色、同一个样子（滚动的内容里不用玻璃，见第 72 条），按下去整块变灰，系统开了“增强对比度”时线变深；带具体动作的左边多一个发送图标，按钮字由服务器按真实收件人和内容生成，点一次就执行；没有只表示拒绝的，不想要就不点，接着说话就收起；点过的变成主人的一条话，上面一行小字“选了”；有了更新的消息，旧的选项变灰。要主人同意的是一张同意卡片：“要你同意”和来源、程序写的真实动作和明细、四个范围（只这一次、办完前都行、几天内、以后都行，每个最多五个字才放得下；花钱这类没得选的不写范围）、“不要”和“同意”。不再有“提议”和“告诉你一声”两种样子（ADR 0285 决定第 5 条；名字见[词表](glossary.md#terms)第 23 到 26 行）。
68. **深色只换颜色，版式、字号、间距和浅色一样。** 颜色只用 `tokens.json` 里批准过的那一套，不为某一屏新造颜色；默认跟系统的外观走；设置里有“外观”（浅色、深色、跟随系统，Andy 2026-12-09 定），在 `RootView` 里统一应用。
69. **画新的一屏之前，先打开已认可的那几屏和 `tokens.json` 对一遍。** 同一个位置的东西（顶上头像、输入条和右下角声波圆钮、按钮高度）在每一屏都一样；补画的屏在基线的说明里标明“设计线程补画”，和 Andy 逐屏看过的分开。
70. **能用系统组件就用系统组件；自绘的组件，点击区域、按下的反馈和无障碍都要和系统组件一样好。**
    - 系统有现成的就用系统的：分段切换用 `Picker` 的 `.segmented` 样式，列表用 `List`，开关用 `Toggle`，菜单用 `Menu` 和 `.contextMenu`，弹层用 `.sheet`，左滑操作用 `.swipeActions`，搜索用 `.searchable`。只能换系统允许换的颜色和字体，不另画一个外观相似的组件。
    - 只有系统组件做不出已经定稿的设计时才自绘，并且在说明里写清楚原因。
    - 聊天输入框里的圆钮和附件右上角的 ✕ 是自绘的（`clients/apple/Sources/HimawariDesign/DotButtonStyle.swift`）：定稿要求画出来 32 点、能点的范围 44×44 点，系统按钮的大小和能点的范围是同一块，做不到。加号和麦克风只画线条、按下才出圆底，发送和停止是深色圆，按钮只在用得上时出现，见 [ADR 0384](adr/0384-the-chat-input-is-one-thin-bar-whose-buttons-appear-only-when-they-can-act.md)；门槛是 `ChatInputLayoutTests`。别处的按钮不用这个样式。
    - 字体只用系统字，见第 56 条。
    - “她的页面”往下推进去的每一页都用系统导航栏：系统返回钮、标题、边缘右滑返回；有搜索的页（记忆、照片和文件）把系统搜索栏一直放在标题下面，用 `pageSearch`，和 ADR 0385 的原型一样。不再用自己画的玻璃返回钮加隐藏导航栏，因为隐藏导航栏后边缘右滑返回会失效。
    - 自绘组件要达到下面四条：
      1. 整块都能点，点中区域至少 44×44 点。字小时，把点击区域放大到整块（`contentShape`），不只是文字那一块。代码里按钮用系统样式：列表里的一行按钮不设样式，系统给整行可点和按下高亮；独立的按钮用 `.glass`，一屏最可能点的那个用 `.prominentButton()`（系统 `.glassProminent` 加上 `Color.hmOnText` 字色：深色下强调色接近白，系统默认的白字在上面读不出来；`prominent-button` 规则拦下直接写 `.glassProminent` 或 `.borderedProminent`）；突出按钮下面的次要动作用 `.prominentButton(.secondary)`（浅灰 `hmFill` 底、`hmText` 字），不用只有字的按钮，也不用 `.glass`（2026-12-18 无障碍审计判感知页“先不开”、收听页“先不用”这两种写法对比度都不够，PR 1419 改成浅灰底后审计通过）；别处只有字的动作按钮不设样式。`npm run check:apple-design` 会拦下 `.plain` 和 `.borderless` 这两种只有字能点的样式（`plain-button`），也拦下新写的自制按下样式 `.pressable`（`pressable-button`，卡片、缩略图、一行里有好几个控件这类系统样式给不了的地方记在登记表里，各写了原因；ADR 0352 决定 5）。
      2. 选中和没选中，不只靠颜色深浅区分，要一眼就能看出来：系统分段切换那样浮起一块的底，或者字重、颜色一起变；浅色和深色下都要看得清。
      3. 按下时有反馈：按下时变暗或缩一点，松手才触发；手指移开就取消。
      4. 无障碍：VoiceOver 读得出名字和状态（例如“记住的事，已选中，第 1 项，共 2 项”）；跟着动态字体放大，字放大后点击区域也跟着变大；“减弱动态效果”打开时不播动画。
    - 没接通、没做完或只是摆设的按钮和入口不放出来，做好了再放。
    - 每份规划稿写明每个能点的东西用哪个系统组件；自绘的写明原因。每次验收在正反向之外再加三条：点边缘、不点在字上也能触发；选中项在浅色和深色截图里都一眼认得出；VoiceOver 读出的名字和状态对。
    - 依据：Apple《Human Interface Guidelines》的 [Buttons](https://developer.apple.com/design/human-interface-guidelines/buttons)（点击区域至少 44×44 点）、[Segmented controls](https://developer.apple.com/design/human-interface-guidelines/segmented-controls)、[Accessibility](https://developer.apple.com/design/human-interface-guidelines/accessibility)。起因是 Andy 2026-11-26 9:32 看了记忆页的切换后说：“这里的写个选中的 tab 按钮不够明显，而且，只有准确的点击在文字上的时候才会触发切换，你必须按照 ios app 的 ui ux 开发最佳实践来开发各种组件 ui 给我极致的 ux 体验”；9:34 看了记忆页右上角的搜索钮：“这里这个按钮有必要存在吗？如果有就做到可用，好用，再放出来给我用！”

<a id="apple-hig"></a>

#### 照苹果最新 HIG 做的通用要求

下面几条是把苹果《Human Interface Guidelines》（HIG，苹果官方的界面设计规范）现行版本落到本项目的写法，2026-11-26 按 Andy 的要求整理（原话：“iOS watchOS macOS 的 app 的 ui 和 ux 必须遵守和践行 apple 最新的开发规范，包括不限于各种组件的设计，页面的设计，各用户的交互方式等等”）。每条标明出处：**【官方】**是 HIG 或苹果开发者文档、WWDC（苹果每年的开发者大会）原文写的；**【社区】**是开发者社区公认的做法，不是苹果的规定，附来源。核对 HIG 时用的是各页 2026-11-26 的线上版本，各页最近一次改版日期写在括号里。和上面第 53 到 70 条冲突时以这里为准；能机器检查的，写明是哪道门槛（见[自动检查](#gates)的苹果客户端几行），不能的进[苹果客户端验收清单](#apple-acceptance)。

71. **页面怎么进出照系统的走。** 推进去的一层用系统导航栏：标题、系统返回钮、边缘右滑返回都由系统给，不隐藏导航栏再自己画返回钮。带右箭头（chevron）的行一律 push 进同一个 `NavigationStack`，不弹 sheet；弹 sheet 的行是动作或独立任务（新建、编辑、选值、确认），不放右箭头。门槛：`npm run check:apple-design` 里的 `check-chevron-rows.mjs`（设置页范围）。弹层用 `.sheet`，能往下滑关掉；一次只开一个弹层，关掉一个再开下一个；只看不改的弹层用系统的关闭钮，要保存改动的才用“完成”，并且和“取消”配对；“取消”“完成”“返回”三个不同时出现。【官方】[Sheets](https://developer.apple.com/design/human-interface-guidelines/sheets)（2026-03-24）、[Toolbars](https://developer.apple.com/design/human-interface-guidelines/toolbars)。门槛：`hidden-navigation-bar`。
72. **玻璃（Liquid Glass，iOS 26 起系统控件用的半透明材质）只用在浮在内容上的那一层。** 导航栏、工具条、输入条、顶上的小圆这类控件层可以用；滚动的内容（消息、卡片、列表行）里不用；不在玻璃上再叠一层玻璃。系统组件自带玻璃，不另加底色；自绘控件要玻璃时用系统的 `.glassEffect`，不自己调半透明颜色冒充，而且少用。玻璃上的字和图标用单色，颜色只留给真正要强调的（例如“要你同意”）。【官方】[Materials](https://developer.apple.com/design/human-interface-guidelines/materials)（2025-09-09）、[Color](https://developer.apple.com/design/human-interface-guidelines/color)（2025-12-16）、[Adopting Liquid Glass](https://developer.apple.com/documentation/technologyoverviews/adopting-liquid-glass)。门槛：无，进验收清单。
73. **所有字都跟系统的“动态字体”（Dynamic Type，用户在系统设置里调的字号）走。** 字号一律用 `.hmType(...)`（底下是系统文本样式，见第 56 条），不写 `.font(.system(size:))`；和字号一起变大才看得清的尺寸（图标、行高）用 `@ScaledMetric`。字放到最大的辅助字号时，重要的字不截断，横排挤不下就改竖排（`ViewThatFits`）。两个回答按钮（例如“同意”和“不要”）用 `ButtonPair`：平常左右并排，辅助字号下上下排、各占一整行，主要的那个在上。正文默认 17 点，最小 11 点；不用 Ultralight、Thin、Light 这几档细字重。【官方】[Typography](https://developer.apple.com/design/human-interface-guidelines/typography)（2025-12-16）、[Accessibility](https://developer.apple.com/design/human-interface-guidelines/accessibility)（2025-06-09）。门槛：`fixed-font`、`custom-font`、`pill-height-ignores-text-size`（胶囊写死高度）、`squeezed-buttons`（两个占满宽度的按钮写死成左右并排）、无障碍审计的 `dynamicType` 和 `textClipped`。iPhone App 不给动态字体封顶，最大的辅助字号也照样放大。
74. **字和底色的对比度，浅色、深色都要够。** 17 点及以下的字至少 4.5:1，18 点以上或粗体至少 3:1；状态不能只靠颜色区分，还要有形状、图标或字重的变化；打开系统的“增强对比度”“降低透明度”时也要看得清。【官方】[Accessibility](https://developer.apple.com/design/human-interface-guidelines/accessibility)、[Dark Mode](https://developer.apple.com/design/human-interface-guidelines/dark-mode)。门槛：`text-contrast`（`tokens.json` 里正文用的字色对 `bg`、`surface` 达到 4.5:1）、`system-secondary-text`（页面代码里不用系统的次要字色 `.secondary`、`.tertiary`，它在 App 自己的底色上对比度只差一点不够，灰字一律用 `Color.hmMuted`；分区的标题和底注也要显式写上颜色，一般是 `Color.hmMuted`）、`section-caption-color`（列表分区的 `header:`、`footer:` 里有字却没写颜色就报错，2026-12-10 开发者页分区标题又一次没上色后加的；空页面 `ContentUnavailableView` 的 `description:` 也一样查）、`system-secondary-description`（`description: Text(…)` 写在一行里却没写颜色就报错，2026-12-22 加）、`system-secondary-section-title`（`Section("标题")` 这种写法由系统上浅灰，浅色实测 3.29:1，改用 `header:` 并写颜色，2026-12-22 加）、无障碍审计的 `contrast`（真屏幕上量）。
75. **点击区域至少 44×44 点，控件之间留够空。** 苹果 Buttons 页写的是按钮的点击区域至少 44×44 点；Accessibility 页的表把 iOS 控件写成默认 44×44、最小 28×28，本项目按 44 执行。有边框的控件之间留约 12 点，没边框的约 24 点。【官方】[Buttons](https://developer.apple.com/design/human-interface-guidelines/buttons)（2025-12-16）、[Accessibility](https://developer.apple.com/design/human-interface-guidelines/accessibility)。门槛：`plain-button`、无障碍审计的 `hitRegion`。
76. **VoiceOver（读屏）和语音控制能用到每一个功能。** 只有图标的按钮必须有 `accessibilityLabel`；选中、开关这类状态由系统控件自带的特征读出来，自绘的用 `.accessibilityAddTraits` 补上；纯装饰的图 `accessibilityHidden(true)`；一行里的几段字合成一个元素（`accessibilityElement(children: .combine)`）。手势（点按、长按、滑动）做的事，屏幕上必须另有按钮，或者加 `accessibilityAction`。能点的东西用 `Button`，不用 `.onTapGesture`（点按手势不会告诉读屏“这是按钮”）。开关不放进展开组（`DisclosureGroup`）的标题里：那样整行只读成一个按钮，开关没有名字；左边放展开的按钮、右边放 `Toggle(…).labelsHidden()`（`switch-inside-disclosure`）。【官方】[Accessibility](https://developer.apple.com/design/human-interface-guidelines/accessibility)（“Offer alternatives to gestures”）、[VoiceOver](https://developer.apple.com/design/human-interface-guidelines/voiceover)；“用 Button 不用点按手势”是【社区】做法，见 SwiftLint 的 [accessibility_trait_for_button](https://realm.github.io/SwiftLint/accessibility_trait_for_button.html) 规则。门槛：`gesture-without-button`、无障碍审计的 `sufficientElementDescription`、`trait`、`elementDetection`。
77. **外观默认跟系统走；设置里的“外观”只有浅色、深色、跟随系统三项，且只在 `RootView` 应用一次。** 第 68 条已写；同时检查深色加“增强对比度”“降低透明度”下的样子。【官方】[Dark Mode](https://developer.apple.com/design/human-interface-guidelines/dark-mode)。门槛：`app-color-scheme`（`design-baseline.json` 只放行 `RootView`）、无障碍审计在深色下再跑一遍。
78. **动效有目的、短、能打断。** 常用操作不加多余动画；不让人等动画播完才能继续；系统开了“减弱动态效果”时，自动播放和重复的动画（缩放、位移、景深变化、模糊进出）换成淡入淡出或不动。【官方】[Motion](https://developer.apple.com/design/human-interface-guidelines/motion)（2025-09-09）、[Accessibility](https://developer.apple.com/design/human-interface-guidelines/accessibility)。门槛：无，进验收清单。
79. **触感按系统定的含义用，能关。** 系统控件（开关、选择器）自带的触感不再重复加；自己加的只配合离散的事件，不长时间震；页面只经 `Haptics.shared.report` 报事件（第 61 条）。【官方】[Playing haptics](https://developer.apple.com/design/human-interface-guidelines/playing-haptics)。门槛：`direct-haptics`。
80. **按钮有按下的样子，会删东西的不当主按钮。** 按钮用系统样式，按下反馈由系统给；登记表里留下的自绘按钮一定有按下状态（`.pressable`）；一屏里最可能点的那个用突出样式；删除这类不可挽回的操作用 `role: .destructive`（系统红），即使它最常被点也不做成实心主按钮，这一点优先于第 64 条“肯定的在右、实心”。主按钮还不能点的时候，系统会把底换成浅灰，字跟着换成灰字（token `color.muted`），照样看得清。【官方】[Buttons](https://developer.apple.com/design/human-interface-guidelines/buttons)。门槛：`plain-button`、`pressable-button`、`label-ignores-disabled`（主按钮写死字色、不看能不能点）、`disabled-label-contrast`（停用时的字在系统灰底上不到 4.5:1）；删除不做主按钮进验收清单。
81. **常用组件照 HIG 对应页的细则。** 分段切换在 iPhone 上不超过约 5 段，段名用名词，同一个控件里全用字或全用图标；开关的开和关一眼能分；菜单项用动词开头，点了还要再填东西的末尾加“…”；搜索边打字边出结果，占位字说明能搜什么；列表点一行要有选中反馈。【官方】[Segmented controls](https://developer.apple.com/design/human-interface-guidelines/segmented-controls)、[Toggles](https://developer.apple.com/design/human-interface-guidelines/toggles)、[Menus](https://developer.apple.com/design/human-interface-guidelines/menus)（2026-06-08）、[Search fields](https://developer.apple.com/design/human-interface-guidelines/search-fields)（2026-06-08）、[Lists and tables](https://developer.apple.com/design/human-interface-guidelines/lists-and-tables)。门槛：无，进验收清单。
82. **不用到时自己消失的界面传达要紧的事。** 提示条、气泡这类定时消失的东西，只用来说“已复制”这种不看也不要紧的话；要主人知道或决定的事，留在原处等他自己关。【官方】[Accessibility](https://developer.apple.com/design/human-interface-guidelines/accessibility)（“Minimize use of time-boxed interface elements”）。门槛：无，进验收清单。
83. **系统控件的位置用系统的图标。** 返回、关闭、分享、搜索、更多这类系统控件，用系统按钮自带的 SF Symbols（苹果的系统图标库），不换成别的图标；第 54 条按 Andy 圈定换的图标只用在 Himawari 自己的内容上（过程行的 40 个动作图标、“她的页面”列表行、输入条）。【官方】[Toolbars](https://developer.apple.com/design/human-interface-guidelines/toolbars)（“Prefer system-provided symbols”）、[Dark Mode](https://developer.apple.com/design/human-interface-guidelines/dark-mode)（“Use SF Symbols wherever possible”）。门槛：无，进验收清单。
84. **门槛要能挡住后来者，已有的问题单独记账。** 新规则上线时已经存在的违规，记在登记表里并写明原因，新代码不许再增加；修好一处就把登记的数量减下来：代码检查不减就失败；无障碍审计在真模拟器上跑，同一场景每次数出的问题会差一两个，所以不减只在 CI 上给出警告（`A11Y_AUDIT_STALE`），由看到警告的线程把数字改小。审计超时会自动重跑一次，两次都超时记为 `auditDidNotFinish`。这是 SwiftLint 0.55 起的 `--baseline` 用法（【社区】，[SwiftLint 0.55.0 发布说明](https://github.com/realm/SwiftLint/releases/tag/0.55.0)）。本项目的两张登记表：`clients/apple/scripts/design-baseline.json`（代码检查）和 `clients/apple/App/UITests/accessibility-baseline.json`（无障碍审计）。
85. **主对话：她的每条回答整条放在一个气泡里，你的话是右边低调的圆角气泡；其余风格照 Claude iOS App。** 取代 2026-12-09 的“她的回答不放气泡、占满宽”，那一条又取代过 2026-11-26 的“两边都是 IM 气泡”。Andy 2026-12-10 原话：“把回复的消息放到气泡里面，并且只有一个气泡……不是把一次回复拆成好几段、每段一个气泡”。起因是长回答按段落拆成多个格子后，长按只浮起其中一段，浮起的预览还是透明的。现在一条回答就是列表里的一个格子：文字排版在后台线程提前算好并缓存（`clients/apple/Sources/HimawariChat/AnswerLayout.swift`，iMessage、Telegram 也是这样做的），滑动时主线程只把排好的字贴上去，不按段拆格子。门槛：滚动测试里 `answerLayoutsBuiltWhileShowing`（滑动时临时现排的回答数）和掉帧率。
    - 她的气泡底色是 token `color.bubble`（浅色 #efefec、深色 #2c2c2b），内边距 `chat.bubblePaddingX`、`chat.bubblePaddingY`，离屏幕两边各 16 点；代码框在气泡里横向滚动，表格不横滑。你的气泡靠右，暖灰底（token `color.bubbleOwner`，浅色 #ece9e2、深色 #33302d），字用 `color.onBubbleOwner`（对比度约 5:1 以上），最宽是屏幕宽的 78%；以前的向日葵金底取消。
    - 顶部不放不透明的栏，消息一直滚到顶，标志两边照常显示文字；标志和居中的“回到底部”按钮各带一圈淡出的底色（`CircleHalo`），字不会贴着它们露出来。门槛：`ChatComposerTests.testMessagesScrolledUnderTheTopStillShowBesideHimawari`、`testHimawariIsLargeAtTheLatestMessageAndMakesRoomForWordsWhileReadingBack`。
    - 回答的字号、标题三级、段落和列表间距、行内代码、两端对齐都照 [ADR 0420](adr/0420-chat-text-has-one-scale-and-nothing-floats-over-readable-words.md)，数值在 `tokens.json` 的 `chat.answer`。
    - “为什么说这个”从长按菜单打开，用系统底部弹层（中、大两档），不在回答下面常驻。
    - 回答下面的文件统一成一种卡片：左边是文件类型图标（按系统的文件类型对应，`clients/apple/Sources/HimawariDesign/FileType.swift`，PDF、纯文本、代码、网页、表格、演示、压缩包、音频、视频各一个，认不出的用普通文件图标）或缩略图，右边是文件名和“类型 · 大小”；照片仍按图片显示。“照片和文件”列表用同一套图标。
    - 圆角 20，连续圆角，不带尾巴（Andy 2026-11-28 定：“把这个消息的小尾巴去掉”）。距离只有三种，按是不是同一件事分，不按谁说的分：同一件事里挨着的隔 8 点，问话和它的答案隔 16 点，换一件事隔 28 点（时间那行之前也是），Mac 和正在写的答案一样，字号变大时一起变大，最多 1.5 倍（[ADR 0430](adr/0430-answers-stay-with-the-question-they-answer.md)）。两条话隔 15 分钟以上，中间插一行居中的 12 点灰字时间。时间紧贴在后一条话的头上：进度和同意卡跟着上面那句问话，不许被时间隔开，离下一句问话也不比离自己那句近。分组和时间在 `BubbleLayout` 里先算好，不在每一行的 `body` 里算。尺寸都在 `tokens.json` 的 `chat.bubble`。
    - 过程行、她话下面的选项、同意卡片都在气泡外面：选项和卡片和气泡左对齐，过程行和气泡里的字左对齐。回答里有列表、表格、代码框、引用或标题时，气泡撑到最宽；代码框在气泡里横向滚动，不撑破气泡。
    - 表格在气泡宽度里一眼看全，从不左右滑：列宽按内容和屏幕宽度算，不写死，词不拆开、写不下就在词之间换行；有格子折行后比宽还高，或者一个词放不下时，自动改成一行一段：第一列当标题，下面每个值前面带列名，空格子不写，列名放在旁边会让值折得比宽还高、或者放不下一个词时（例如最大字号），放到值的上面。Mac 上整张表一行一行放得下时，列宽由系统自己量，右边还有空位就不折行。iPhone 和 Mac 用同一套算法（`clients/apple/Sources/HimawariCore/TableFit.swift`）。左滑聊天看发送时间照旧，但手指落在表格或代码框上时消息不动。起因：Andy 2026-12-25：“现在不方便查看，还要左右滑动，且一滑动整个消息气泡就跟着动”；同日同意的原型 https://claude.ai/artifact/VBFmY7F4vEHbAc7mmGqciv（版本 1798203475-c335）。门槛：`TableFitTests`、Mac 上的 `AnswerTableOnMacTests`、`AnswerLayoutTests` 的 `everyWordOfATableIsInsideTheBubbleAtEveryWidthAndTextSize`、`ChatMessageMenuTests` 的 `testPullingATableOrACodeBlockSidewaysLeavesTheMessagesWhereTheyAre`。
    - 长按任何一条消息（她的回答、你的话）的任何地方，浮起的都是整个气泡，原大、不透明；长按代码框只浮起代码框，出代码自己的菜单。手指落在消息左右两边的空白处不算按在消息上，不浮起、不出菜单，只能滚动（系统会把气泡外面一小圈也算成按中，2026-12-23 在模拟器上按在气泡外 8 点处就弹出了菜单；门槛是 `ChatMessageMenuTests` 的 `testADragThatStartsAsLateAsALongPressScrollsFromTheBlankSideWithoutOpeningAMenu`）。所有消息和代码框只用一个浮起层（`clients/apple/Sources/HimawariChat/MessageLift.swift`）：放得下时消息留在原位、菜单在下面；放不下时菜单固定在下方、消息在上面能上下滑，一开始停在按下的那一段。菜单照 iOS 26 系统长按菜单的样子画（灰色时间小标题、图标在左、44 点行高、玻璃底，尺寸在 `tokens.json` 的 `chat.lift`），手指按下马上开始往里缩，按满 0.35 秒震动并浮起；消息、模糊层、菜单一起动，从消息原来的位置开始，不许瞬间跳出来；弹出和收起都不许让后面的聊天列表重算（Andy 2026-12-22：“震动，然后弹出那个二级菜单，响应有点慢”“弹得不够丝滑和快速”，门槛是 `ChatMessageMenuTests` 的 `testOpeningTheLongPressMenuNeverRebuildsTheChatBehindIt`），不再一部分用系统菜单、一部分用自己的。起因：Andy 2026-12-18 看到短消息和长回答的菜单长得不一样：“同样的二级弹窗，风格和颜色完全不一致”“为什么 meta muse 就可以滑动，且不管是短消息和长消息人家一样体验极好”；系统长按菜单的预览不能滑，所以只能全用自己的这一层；2026-12-19 同意的原型 https://claude.ai/artifact/UhH35pGxgc1NwPVSudr62S（版本 1797555646-1276）。【官方】[Context menus](https://developer.apple.com/design/human-interface-guidelines/context-menus)：“Support context menus consistently throughout your app”。门槛：`ChatMessageMenuTests` 里短回答、你的话、代码框长按出的是同一个 `chat.lift.menu`，点一下不出。她的回答还没出第一个字时不放空气泡；气泡外的过程行只放三个闪点或正在做的那件事（第 57 条）。
    - 双击任何一条消息的文字就开始选字，选中手指下的那个词，连点三下选整段，出系统的编辑菜单，多一项“引用提问”，只引用选中的那几个字；手指按住消息往右滑过 60 点松手，引用整条并弹出键盘（`tokens.json` 的 `swipeReplyNeed`）。代码框、表格上往右滑不算，正在选字的那条和还没写完的回答也不算；长按菜单里的“回复”“选择文字”照留。选中的字只存在原消息里的起止位置（`clients/apple/Sources/HimawariCore/PickedWords.swift`），不把 Himawari 的话抄进你的消息。Andy 2026-12-29：“让我可以在消息上双击就能开始选取文本进行复制或者进行进一步的引用提问”“消息气泡向右滑动直接可以回复”；同日同意的原型 <https://claude.ai/artifact/6aJqXbh7BpCzVFbTXEjrbQ>。
    - 滚到最上面时，第一条从小圆下方开始：系统顶部栏位的高度（安全区加 6 加小圆直径，有等你同意的或在后台做的事时再加一行小胶囊的实际高度，字号大时胶囊会变高；胶囊写“1 件等你同意”，没有要你同意的就写在办的件数，点开是任务页）由系统自动让出，再加 12（`tokens.json` 里 `chat` 下 `puck` 的 top、size、contentGap）。消息比屏幕高时打开停在最新处，前面的内容从小圆后面过，往下拉到顶就全部露出来；最大字号也一样，门槛：`ChatAttachmentsTests.testAtTheLargestTextSizeScrollingToTheTopBringsEveryAttachmentOutFromUnderHimawari`。
    - 你发的附件（照片、位置、文件）在你的消息上方排成同样大小的小方块：边长 =（气泡宽度 − 3 × 6 点）÷ 4，一行 4 个、靠右，整组不比气泡宽，圆角 14（token `chat.sentTileColumns`、`sentTileGap`、`sentTileRadius`）；顺序是照片、位置、文件，你写的字在最下面的气泡里。照片是裁成正方形的缩略图；位置是以坐标为中心的一小块地图，底下一行“我的位置”；文件是类型图标、文件名（放不下中间省略）和大小，上传时画进度，没能放进电脑时写“读不到”。系统字号调到辅助功能那几档时，位置和文件改成各占一整行，图标或小地图旁边写字，写不下就换到下面、名字能折行；照片上没有字，仍是小方块。输入框里还没发出的也一样：位置和文件变成三个小方块那么宽，名字最多两行，几样东西仍排成一行、横着滑。点任意一个方块，全屏从它开始一页一个左右滑看这条消息的全部附件，顶上写“2 / 6”，底下一排小图可点着跳；照片能双指缩放，位置页有完整地址和“在‘地图’中打开”，文件页有“打开”（取回你发出时服务器留下的原件，设备接口 `GET files/sent/{ref}`，只认本人签名的设备）。读屏把每个方块读成“照片，第 2 个，共 6 个”。Andy 2026-12-18 定，取代“位置画成‘信息’App 那样的地图卡片”（[ADR 0358](adr/0358-a-message-shows-its-attachments-as-equal-tiles.md)）。门槛：`ChatAttachmentsTests`（2、4、10 个附件都不出屏、不比气泡宽、一样大，全屏能滑到最后，最大字号下位置和文件各占一行）。
    - 你发的位置不是文件：发出去的是一行 `<place …/>`（坐标、精度、地址）；不上传、不进“照片和文件”。

86. **不设主题色，开关用系统绿、删除用系统红，其余黑白灰。** 按钮、链接、选中、对勾用文字色（token `color.text`）；App 的强调色由 `clients/apple/App/Brand.xcassets/AccentColor.colorset` 给，`make-design-tokens.mjs` 按 `color.text` 生成，每个 App 的工程设置都要指向它（`app-without-accent` 会查），所以系统按钮和“完成”是黑白的；开关不设颜色，用系统默认的绿；删除、暂停规则这类不可挽回的动作用 `Button(role: .destructive)`，字色是苹果系统红的高对比度版本（token `color.danger`，浅色 #d70015、深色 #ff6961，都过 4.5:1），写成 `.foregroundStyle(Color.hmDanger)`，因为不写就是系统红，浅色只有 3.57:1；确认框、左滑和长按菜单由系统上色，不用写；“开着”“连着”这类状态只写字、用灰色；要你注意的状态（例如子任务超预算）用系统橙色小点，HIG 允许状态色。同意卡上“会顺带发生什么”那一行（例如提交后会注册成会员）用橙色字（token `color.caution`），照 Andy 2026-12-22 同意的[原型](https://claude.ai/artifact/DRUACXxMuxEiJrdCnL4ZAZ)（[ADR 0383](adr/0383-the-browser-asks-only-before-steps-with-consequences-and-shows-one-full-card.md)）。Mac App 也用这个强调色；主人在系统设置里另选了一种颜色时，macOS 会改用主人选的。页面代码不在界面最外层设 `.tint`。Andy 2026-12-17 要求去掉金色主题，取代 2026-11-26 的“全 App 统一金色”（[ADR 0352](adr/0352-apple-apps-drop-the-gold-accent-and-use-system-controls.md)）。【官方】[Color](https://developer.apple.com/design/human-interface-guidelines/color)：“Apply color sparingly”；[Toggles](https://developer.apple.com/design/human-interface-guidelines/toggles)：“The default green color tends to work well in most cases”。门槛：`clients/apple/scripts/check-design.mjs` 的 `no-theme-color`（不许出现 `hmSun`、`Colors.sun`，不许在界面最外层设文字色以外的 `.tint`，用改之前 `RootView.swift` 的 `.tint(Color.hmSun)` 做反例）、`no-measured-sheet`（不许用量出来的高度做弹层装可能变长的内容）、`no-hand-drawn-button`（按钮和按钮大小的图标、文字不许自己画胶囊或圆形底，`static func` 里画的也算）、`system-destructive-red`（页面上的 `role: .destructive` 按钮没写 `Color.hmDanger` 就报错，2026-12-22 加，事故 I-121）、`drill-in-button`（管理页里点了推下一页的行必须是 `NavigationLink(value:)`，系统画右侧箭头，不许用 `Button` 调 `open…`）；固定字号、写死颜色、自画按钮、主题色只有演示场景和开发者工具能登记进基准（写 `"only": "demo"` 或 `"developer-tool"`）；强调色文件过期时报 `tokens-stale`。
87. **你立的规矩只在记忆页一处看。** 规矩是用户说过的“以后……一律……”，说一次就生效，存成一条记忆，每一轮都带给模型照做（[ADR 0374](adr/0374-standing-requests-are-memories-and-only-permissions-and-quiet-hours-stay-program-rules.md)）。它靠模型照做，不是程序执行，所以界面和文案不写“必定执行”“每次都照做”，也不显示“在执行”“停用中”这类状态。用户要的是“我让它一直怎么做，在哪看、在哪改”，所以不另开一页：记忆页最上面是“规矩”一组，每条照普通记忆显示，点进去能改、能撤。没有规矩时不出这一组，不放空页和说明字；加规矩在对话里说一句。安静时段和“要不要先问我”是设置，由程序执行，只在各自的设置页里显示。做法对照 ChatGPT 和 Claude：两家都没有单独的规则列表，“给助手的指示”和“记忆”放在同一处设置下（ChatGPT 在 Settings → Personalization，见 [Custom instructions](https://help.openai.com/en/articles/8096356-chat-preferences-for-chatgpt)、[Memory FAQ](https://help.openai.com/en/articles/8590148-memory-faq)；Claude 在 Settings → Your Claude，见 [chat search and memory](https://support.claude.com/en/articles/11817273-use-claude-s-chat-search-and-memory-to-build-on-previous-context)）。起因：Andy 2026-11-26 试 build 145 时说记忆页里放“规则”不对（反馈第 26、30 条），当时拆成单独的规则页；2026-12-18 他看到规则页永远是空的，问“这个页面有必要吗”，改成现在这样（[ADR 0357](adr/0357-your-standing-rules-live-in-the-memory-page-not-a-separate-rules-page.md)）。
88. **三样东西三个门：事在“任务”，它是谁和收着什么在头像，不常改的在“设置”。** 聊天页右上角是系统的圆形玻璃“任务”按钮（点击区域不小于 44 点），有事等你同意时带红色数字，数的是此刻等你点头的件数，0 件不显示；头像下的小条已经写了“几件等你同意”时，按钮不再重复。任务页照一件事的先后排：等你同意、正在做、接下来（今天和明天到点的定时提醒，都没有就列最近一个）、今天做完的、做过的事；没有内容的那段不出现，全空时写“现在没有事”，“全部定时提醒”和“全部任务”一直在；小条点开也到这一页。点头像进 Himawari 页：最上面是聊天顶部同一个 3D 形象和名字，跟着它此刻在做的事动；下面三组是记忆和技能，照片和文件、项目（有才显示）和 Himawari 的邮箱，设置。“设置”里是个性化、通知、语音、数据和应用，再是“安全和隐私”（密码、不用再问、你的数据、设备），关于，最后一行是“开发者”（只给运营者看）。每样东西只有一个入口；行一直都在，内容读到了再填。Mac 不加这个按钮，侧栏按同样三类排。门槛：`npm run check:information-architecture` 核对 `clients/apple/information-architecture.json` 里每组和每个入口回答的是不是同一个问题；`JobsUnderTheirQuestionTests.testTheTasksButtonOpensWhatIsUnderWayNextAndDone` 量从聊天点几下能到，`SettingsPagesTests.testTheHimawariPageShowsItsEntriesAndNoOldOnes` 量头像页不用滑就看全。Andy 2026-12-28 看过原型 <https://claude.ai/artifact/6Q6im5ENbADW9M9yax8W9c> 后选“同意，照原型做”（[ADR 0419](adr/0419-tasks-get-their-own-door.md)），它改掉 2026-12-22 [ADR 0385](adr/0385-the-himawari-page-shows-himawari-first-and-every-second-level-page-uses-one-skeleton.md) 里“全放在头像页一组”的排法。

89. **每个动作在屏幕上都有看得见的按钮；左滑和长按菜单只是给熟手的快捷方式，两样一起给。** 列表行上能做的事（恢复、撤回、删除、停掉），点进这一行的详情页里一定有对应的按钮；行上的左滑（`.swipeActions`）和长按菜单（`.contextMenu`）放同样的动作，不能只有其中一样。界面上不写“左滑可以恢复”这类教操作的字：要靠说明才找得到的手势，说明它被当成了唯一的路。起因：2026-12-16“做过的事”原型第 2 版里恢复单条记忆只能左滑，页面上还写了一行“左滑一条可以单独恢复”，Andy 问：“你这个原型符合苹果的交互设计规范吗？”【官方】[Accessibility](https://developer.apple.com/design/human-interface-guidelines/accessibility)（2025-06-09）：“Offer alternatives to gestures … if you use a swipe gesture to dismiss a view, also make a button available so people can tap or use an assistive device”；[Context menus](https://developer.apple.com/design/human-interface-guidelines/context-menus)：“it’s hidden by default, so people might not know it’s there”“Always make context menu items available in the main interface, too”“Support context menus consistently throughout your app”。门槛：`swipe-without-menu`（`check-design.mjs`：页面文件用了 `.swipeActions` 却没有 `.contextMenu` 就报错，已有的 4 个文件记在登记表里）；详情页有没有按钮进验收清单。
90. **一次交代办的一批事，在列表里只占一行，细节放进下一层。** 行标题写结果和数量（“作废了 8 条记忆”），第二行是时间和主人当时的原话；每一条具体是什么、改前改后，点进去再看，每一条还能再点进它自己的详情页。同一个状态（“可以撤回”“作废记忆”）不在每一行重复，不给状态上色。起因：同一份原型第 1 版每行都是“作废记忆 · 11:44 · 可以撤回”，8 行一模一样、满屏金色，Andy：“你不觉得这个原型乱糟糟的吗？”依据：[总原则](#attention-first)“已经出现过了吗？”；【官方】[Lists and tables](https://developer.apple.com/design/human-interface-guidelines/lists-and-tables)：“list item titles only, letting people choose an item to reveal its content in a detail view”。门槛：无，进验收清单。
91. **原型里不编内容：代码和生产数据里查不到的字，画成灰条。** 原型上每一行字，要么对得上 `origin/main` 的页面代码或生产里真实存在的数据，要么是方案里明写要新做的；记忆原文、改前的内容这类画原型时拿不到的，用灰条代替，不编一个“像样的例子”。起因：Andy 2026-11-28：“你不要乱编，你不要瞎编，你不要想当然地去做！”；2026-12-16 原型第 1 版又编了一条“拿不准”的记忆和改前原文。门槛：无（原型不在仓库里），照下面的[做原型的步骤](#prototype-steps)自查。
92. **界面只说真的，点了马上有反应。** 没读完、没成功、真的没有，是三种不同的画面：没读过就转圈，失败就写明原因并给“再试一次”，读完确实没有才说没有；以前读到的内容不因为一次刷新失败就消失。做成了才关页，没做成留在原页写明原因、能再点。开关先显示点的那个值，没办成再退回去。读文件、缩照片这类重活不占界面。只有真的变了的那一块重画，打字、开面板不让整段聊天重算。起因：2026-12-22 全面审核 iPhone App 时查出 20 处卡、没反应、丢东西或说假话的地方，Andy：“那就把这些问题从根本上解决、优化掉啊。”【官方】[Feedback](https://developer.apple.com/design/human-interface-guidelines/feedback)、[Loading](https://developer.apple.com/design/human-interface-guidelines/loading)、[Improving app responsiveness](https://developer.apple.com/documentation/xcode/improving-app-responsiveness)。门槛：`check-design.mjs` 的 `empty-before-loaded`、`closes-on-failure`、`switch-forgets-tap`、`silent-copy`、`cut-short-timer`、`main-thread-read`、`chat-list-rebuilt`、`blind-pop`。
93. **服务出问题时，说清哪一项、影响什么，不只写“有问题”。** “关于”里的“服务”只有四种写法：没有问题写“正常”；聊天还能用但有几项不对，写“能用，几处不正常”，下面一句写是哪项、影响什么；聊天真的用不了，才写“现在不能回答”和原因；读不到就写读不到的原因。处理器忙一阵不算有问题，内存或磁盘剩不到 10% 才算。整行点开是服务器状态页，每个主人都能看，“开发者”里的那一行照旧；它改掉 [ADR 0327](adr/0327-a-developer-entry-in-the-apps-for-the-operator.md) 决定 6 里“关于”只留一行的写法。Andy 2026-12-29 09:42 JST 看过[原型](https://claude.ai/artifact/4rwGoZxX9kZDYp6xPn7568)第 1 版后选“照原型改”。对标 [Claude 的状态页](https://status.claude.com)：逐项列出功能，写明哪个受影响。

<a id="prototype-steps"></a>

#### 做界面原型的步骤

任何界面改动先出可点原型、Andy 同意后才写代码。下面是 2026-12-16“做过的事”原型第 3 版（Andy：“这一版原型可以。”）的做法，以后照着做：

1. **先查真实发生了什么，再画。** 用生产只读查询（`production-ops` 工作流的 `action-ledger`、`eval-chats`）看这批数据在生产里长什么样，用 `git show origin/main:<页面文件>` 读现有页面的真实行、按钮和分组；每个问题先找到数据或代码里的根因（例如“只写作废一条记忆”是因为记忆编号是整数、被只收字符串的函数丢了）。原型只画真实存在的数据形状。
2. **对标大厂和 HIG。** 同类功能大厂怎么给用户看（这次是 ChatGPT 的 [Memory updated 和 Manage memories](https://help.openai.com/en/articles/8590148-memory-faq)），再读 HIG 对应的页（列表、长按菜单、无障碍、手势），引原话写进方案，不凭印象。
3. **只用系统组件画。** 分组列表、系统导航栏的大标题和返回钮、系统长按菜单（聊天消息除外，用第 85 条的浮起层）、左滑操作、红色的“会删东西”按钮；颜色、字号、间距照 `tokens.json` 和[设计语言（定稿）](#design-language)。每一层都能点进去，返回钮是真的按钮。
4. **交出去前自查两遍。** 第一遍对页面上每一样东西过一遍[总原则](#attention-first)的六问；第二遍逐条对本节规则，尤其第 89、90、91 条和[验收清单](#apple-acceptance)。
5. **每版带版本号发决策卡。** 原型链接写上版本号；改一版就撤旧卡、发新卡（[文档治理](../.agents/instructions/document-governance.md#when-to-use-it)）。Andy 指出的问题当场记进[不良设计](#bad)，能归纳成规则的补进本节，能用程序查的写进 `clients/apple/scripts/check-design.mjs`。

<a id="apple-acceptance"></a>

#### 苹果客户端验收清单

机器查不了的条目，由 iOS 规划线程在每次验收时逐条看，并把结果写进验收记录；每条都要在浅色和深色、默认字号和最大辅助字号下各看一次。

- [ ] 每个能点的东西用的是哪个系统组件，规划稿里写了；自绘的写了原因（第 70 条）。
- [ ] 点能点的东西的边缘、不点在字上也能触发；选中项在浅色和深色截图里一眼认得出（第 70 条）。
- [ ] 打开 VoiceOver，每个能点的东西读出的名字和状态对；手势能做的事，屏幕上另有按钮或在读屏的“操作”里（第 76 条）。
- [ ] 推进去的页能边缘右滑返回；弹层能往下滑关掉，同时只有一个弹层（第 71 条）。
- [ ] 玻璃只出现在控件层，滚动内容里没有玻璃，玻璃上没有再叠玻璃（第 72 条）。
- [ ] 最大辅助字号下，重要的字没被截断，布局没有叠在一起（第 73 条）。
- [ ] 打开“减弱动态效果”后，自动和重复的动画不再缩放、位移（第 78 条）。
- [ ] 打开“增强对比度”和“降低透明度”后字都看得清（第 74、77 条）。
- [ ] 会删东西的按钮是红色、不是实心主按钮（第 80 条）。
- [ ] 分段、开关、菜单、搜索、列表符合第 81 条；要紧的事没有用定时消失的提示（第 82 条）。
- [ ] 返回、关闭、分享、搜索这些位置用的是系统图标（第 83 条）。
- [ ] 左滑、长按能做的事，点进去的详情页里都有看得见的按钮；页面上没有教手势的说明字（第 89 条）。
- [ ] 一次交代办的一批事在列表里只占一行，同一个状态没在每行重复（第 90 条）。

[↑ 返回目录](#contents)

<a id="good"></a>

## 优秀设计

Andy 批准并明确表示喜欢的设计。每行的原型链接是当时批注的可点原型，截图基线在 `docs/assets/apple-clients/` 下对应版本。


| 日期 | 设计 | 出处 | 好在哪里 |
| --- | --- | --- | --- |
| 2026-11-15 | 标志减到 55 颗种子，所有尺寸同一个点数，种子按比例放大；iPhone、Mac、手表的桌面图标也是这个花盘 | Andy 在五档点数对比里选“55 粒”，[ADR 0283](https://github.com/sixianli/himawari-agent/blob/383003adb908eda96f097796905caaa5a4b705dd/docs/adr/0283-sunflower-mark-keeps-55-seeds-and-apps-get-icons.md) | 16px 下也能看出一粒粒种子，螺旋仍在 |
| 2026-11-25 | 标志按显示大小取种子数：28pt 及以下 21 粒、29 到 46pt 34 粒、47 到 56pt 55 粒、57 到 72pt 89 粒、更大 144 粒；点多时每粒变小，长满一盘总是约 16 秒 | Andy：“放大的情况下使用点多一点的 logo，缩小的情况下使用点少一点的 logo”，[ADR 0308](https://github.com/sixianli/himawari-agent/blob/1bc2b8886e7af7292d87642d057a78c8788860d7/docs/adr/0308-sunflower-mark-seed-count-follows-its-size-except-the-chat-puck.md) | 不同大小的标志里每粒点看起来一样大，像字体的光学尺寸。例外：主对话顶部毛玻璃小圆里的 46pt 标志用 89 粒，粒数写在 `chat.puck` 的 `seeds`，忙时在 62 到 89 粒之间来回（Andy 11-26 原话：“把这里的 logo 换成点多的”） |
| 2026-11-12 | iPhone App 原型：底部浮动玻璃页签栏（今天、对话、记忆），右下角单独一个向日葵圆钮随时说话，搜索和设置在右上角；“今天”页从问候、等点头的事、提醒到时间线；Himawari 说的话用衬线字（2026-11-26 起改用系统字，见第 56 条）；浅色深色两套 | Andy：“可以，就按照最新版原型做”；原型 <https://claude.ai/artifact/LXSrxAKtr41z2Yz6eJ1Dme>，基线 `docs/assets/apple-clients/2026-11-12-v2/` （2026-11-24 起改成一个主对话，见最后一行） | 按手机的用法重新设计，没有照搬网页；颜色少，层次靠玻璃和阴影 |
| 2026-11-12 | App 图标用 Tabler Icons 线条款：单色、线宽 1.6、不加底（2026-11-26 起大多数改用 SF Symbols，Andy 圈中的几个仍用 Tabler，见第 54 条） | Andy 在四套线条图标里“选择 D” | 简洁，和苹果系统图标是一路；不靠颜色抢眼 |
| 2026-11-12 | 对话里的过程行：40 个动作图标分七组（想和记、日程和消息、出门、上网和文件、动手做、设备和感知、结果），一次一行，进行中字上扫过一道光，等点头是唯一的向日葵金 | Andy：“这四十个图标我很喜欢，设计风格我很喜欢”；图 `docs/assets/apple-clients/2026-11-12-process-row/` | 主人长时间看的就是这一行：一眼知道它在做哪类事，又不吵 |
| 2026-11-12 | “今天”页：左上角一朵细画的向日葵加衬线斜体的 himawari 字样，没有问好和日期；最要紧的一件最大（一句话、来源、两个等宽按钮），其余的事收在一张分组卡片里，再往下是“接下来”和一行感知状态；右下角圆钮是麦克风 | Andy：“可以，我看了，就先这样吧。这一版原型先这样”（在线原型第 32 版）；基线 `docs/assets/apple-clients/2026-11-12-v3/`（2026-11-24 起“今天”页拿掉，见下一行） | 打开就知道哪件事要他定；一个装点的字都没有，品牌只靠左上角那一处 |
| 2026-11-25 | iPhone 打开就是一个主对话：灵动岛下方一个毛玻璃小圆里是她的向日葵（2026-11-26 取代原来的深色圆底、himawari 字样和暖光），点小圆进她的页面；她忙时标志从中间伸出小点；输入条右下角声波是和她说话；她的话下面竖排可点的选项，要同意的事是主对话里的同意卡片；没有页签栏、“今天”页、对话列表和“新对话” | Andy 2026-11-24 22:29：“按推荐”（去掉今天页等三项）；23:44 嫌箭头入口“没有设计感”后改成头像；2026-11-25 00:06 在六种头像样式里“我选这一个”；原型 <https://claude.ai/artifact/LXSrxAKtr41z2Yz6eJ1Dme>，基线 `docs/assets/apple-clients/2026-11-25-v4/`，[ADR 0258](adr/0258-each-apple-device-plays-to-its-strength.md)、ADR 0285 | 主人只看一个地方；入口就是她本人，不占一条底栏；忙不忙看头像就知道 |
| 2026-12-05 | 照 Claude iOS App 的设计语言：中性为主、细线图标和正文同色、不加底、设置页是大圆角卡片分组、每行 60 点（2026-12-22 起行高和底色交给系统，见 [ADR 0385](adr/0385-the-himawari-page-shows-himawari-first-and-every-second-level-page-uses-one-skeleton.md)）、右边灰字和 ›，定稿不再改 | Andy 看过原型 `docs/assets/apple-clients/2026-12-05-claude-style/settings-prototype.png` 后说“请你固定住这个风格……以后不要再改了” | 简洁、大方、高级；一套网格的线条图标自然一样大，不用逐个调；见[设计语言（定稿）](#design-language) |
| 2026-11-25 | （2026-12-05 起不再用，见上一行）列表行（她的页面和它下面各页）的图标放进浅金圆角方块，对话里的图标仍不加底 | 原型从第 53 版起列表行就是方块底，Andy 2026-11-24 看过说“按推荐”；和 11-12 的“不加底”对不上，由设计线程按原型定 | 像 iPhone 设置 App，一眼分出每一行是什么；对话里不加，免得抢她说的话 |
| 2026-11-28 | 浅色主题下标志最新长出来的几粒种子用主题深金 `#9a6200`（对白底 4.96:1），其余种子和深色主题不变；标志放在深色圆底上时（Himawari 页头像、聊天头像）仍按深色取色 | Andy 在 build 145 设计稿<https://claude.ai/artifact/9fNkQNTLzZMYBostVkA3HN>里选推荐方案 A | 原来的浅黄 `#ffecaa` 对白底只有 1.15:1，“慢慢长出来”的那几粒看不见；用主题色不另造新颜色 |
| 2026-11-28 | App 图标和苹果端标志改成 105 粒、一色金：所有种子同一种金色，只靠大小区分里外，最新几粒浅金；浅色主题种子用琥珀 `#d27c12`。大标志（57pt 以上）和主对话顶部小圆用 105 粒，小标志仍是 21、34、55 粒 | Andy 在图标候选页选“105 粒，用 H 这一套风格”，看过动效后说“这一套我很喜欢，就这么做”，[ADR 0314](adr/0314-app-icon-and-apple-mark-use-105-seeds-in-one-gold.md) | 金色白底只有 1.9:1，琥珀色 3.08:1 才看得清；小尺寸点太多会挤 |
| 2026-11-28 | iPhone 和 Mac 的桌面图标一律深底金花：深色底上一朵向日葵花盘，不加字、不加渐变，浅色和深色外观同一张 | Andy 在同一份设计稿里选推荐方案 A | 和 App 深色主题、灵动岛一致，在什么壁纸上都显眼 |
| 2026-12-04 | （2026-12-17 起不再用，见下一行）App 图标改成深色抛光玻璃上的 105 颗立体金珠，App 里的大标志也用立体金珠 | Andy 在原型 <https://claude.ai/artifact/XMYFEZYVLe1QCwSzAv5y25> 里选“暗玻璃·立体”，[ADR 0324](https://github.com/sixianli/himawari-agent/blob/4a55db3d1515b6d98b4bc91eaf781027eb769ad8/docs/adr/0324-app-icon-and-in-app-mark-become-gold-beads-on-glass.md) | 当时觉得纯黑底图标在一屏图标里不显眼 |
| 2026-12-17 | App 图标和 App 里所有标志改回平面：纯色深底 `#1e1d1d` 上 105 粒一色金实心圆，不画高光、渐变和投影；开屏落位和空对话长花的动效不变 | Andy：“icon 和 logo 改成平面的”，看过原型 <https://claude.ai/artifact/EKkxBaZ71tdthVysoj466N> 后说“同意”，[ADR 0314](adr/0314-app-icon-and-apple-mark-use-105-seeds-in-one-gold.md) | iOS 26 系统自己给图标加玻璃光影，图里再画一层会叠在一起；苹果要求图标简洁、边缘清楚 |
| 2026-12-07 | 打开 App 时直接显示上次的主对话（记住主对话是哪一个，不等服务器回答），开屏标志同时落到顶部小圆，不再额外停顿、不等加载；连不上服务器时不再整页写“连不上 Himawari，点这里再试”，改成顶部小圆下方一枚“正在重连…”小胶囊，连上后自己消失；第一次打开、本机还没记住主对话时，小圆下方是“正在连接 Himawari”，同样自己恢复 | Andy 同意会话页重设计方案并要求严格照原型做（“同意，严格按照原型去实现”），方案 <https://claude.ai/artifact/7cM6semfyB8SKKjJwaBxnJ>，原型 <https://claude.ai/artifact/7646FBCoxLtx3MeqbK81oG> | 打开 App 的人要的是马上看到对话、能打字；服务器停几分钟（上线）不该把整页换成错误，旧对话本机已有 |
| 2026-12-07 | Himawari 写文件时，进行中那一行原地换成一张文件卡片：带笔的文件图标在呼吸、文件名、“正在写 · 已写 N KB · 用时”（用时仍是过了 10 秒才出现），底下一条不确定进度的细线；点卡片打开查看页，看到已经写出来的部分一直在长，网页只显示文字不露标签；写完卡片消失，回答和文件照常出现在回答下面 | Andy 同意会话页重设计方案并要求严格照原型做（“同意，严格按照原型去实现”），方案 <https://claude.ai/artifact/7cM6semfyB8SKKjJwaBxnJ>，原型 <https://claude.ai/artifact/7646FBCoxLtx3MeqbK81oG> | 东西本身就是最好的进度；对标 Claude 的 Artifact 卡片、ChatGPT Canvas 写的过程中就能看 |
| 2026-12-28 | 事放到聊天页右上角的“任务”，头像页只留它是谁和收着什么，开发者收进设置最后一行 | Andy 看过原型 <https://claude.ai/artifact/6Q6im5ENbADW9M9yax8W9c> 后选“同意，照原型做”，[ADR 0419](adr/0419-tasks-get-their-own-door.md) | 每天看的事一下就到；同一件事不再分在四个入口 |
| 2026-12-22 | （入口的排法 2026-12-28 起照上一行）Himawari 页先放形象和名字，下面是它的东西（记忆、照片和文件带最近三样预览、任务、做过的事、定时提醒），设置收成一行；全部二级页用同一个骨架，底色、行高、间距交给系统 | Andy 看过原型 <https://claude.ai/artifact/U2c14uWAMpcq3aZHAWRuB1> 后选“甲，全部照这套做”，[ADR 0385](adr/0385-the-himawari-page-shows-himawari-first-and-every-second-level-page-uses-one-skeleton.md) | 点它的脸进来先看见它；一屏看完；每一页长得一样，不用重新认 |
| 2026-11-28 | （2026-12-22 起不再用，见上一行）Himawari 页方案 B：只放 Himawari 自己的东西，分“Himawari 知道的”（记忆、规则、文件、评测）和“Himawari 能替你做的”（定时、连接、允许的事、保险箱）两组，通知、隐私、设备、称呼、模型等收进最下面一行“设置” | Andy 在同一份设计稿里选方案 B | 一页一个主题，设置不和 Himawari 的东西混在一起 |
| 2026-12-16 | “做过的事”按一次交代分组：一行写结果和数量加主人的原话，点进去是这批的每一条（作废的记忆、改前和改后），每一条还能点进自己的详情页，里面有“恢复这条记忆”按钮；左滑和长按菜单只是快捷方式；回答下面的记忆提示合成一行，点开看是哪几条 | Andy：“这一版原型可以。”原型 <https://claude.ai/artifact/LC3dpNfyPYWNDZGNk6r7nB>（第 3 版，版本 1797428463-d691） | 一屏看清每次交代做了什么；动作都有看得见的按钮；拿不到的内容画成灰条，没有编；做法见[做原型的步骤](#prototype-steps) |
| 2026-12-29 | 回答下面的选项从系统玻璃按钮改成一圈淡虚线框、没有底色，点了才变成一条实心的话 | Andy 问“选项框可以用虚线描边吗？”，看原型 <https://claude.ai/artifact/Nfs5WLvs15JgwdLpnHEKHz> 后要“再淡一点”“再密一点”，对第 3 版选“照这版做”，[ADR 0421](adr/0421-a-message-offers-at-most-three-choices-and-one-way-to-decline.md) 决定 7 | 线退到背景里先看到字；没点的是空框、点了才是实心气泡，和已经说出口的话分得清；浅色下没有叠在一起的阴影 |

[↑ 返回目录](#contents)

<a id="bad"></a>

## 不良设计

做出来后被 Andy 指出、或被检查拦下的问题。“对应规则”指向上面的[好的设计规范](#rules)。

| 日期 | 问题 | 原因 | 改法 | 对应规则 |
| --- | --- | --- | --- | --- |
| 2026-11-15 | 233 颗种子的标志缩到 24px 以下只剩一团点，看不出是向日葵；苹果端 App 在桌面上没有图标 | 点数是按大图选的，没在小尺寸下看过；苹果工程里没有 App 图标资源集和图标名设置 | 减到 55 颗、每颗放大；新建 `Brand.xcassets` 并由测试检查三端都设了图标（[ADR 0283](https://github.com/sixianli/himawari-agent/blob/383003adb908eda96f097796905caaa5a4b705dd/docs/adr/0283-sunflower-mark-keeps-55-seeds-and-apps-get-icons.md)） | 35 |
| 2026-12-04 | 设置页图标大小不一，先按外形把 SF Symbols 缩放到一样大，再改成金底白线的实心方块，两次都被否（“好丑啊，这个金底实心啊”） | SF Symbols 和 Tabler 两套图标混用，外形不一，越补越偏；没先找一个 Andy 喜欢的现成 App 对标 | 全部换成同一套 24 网格的 Tabler 细线图标，和正文同色、不加底，照 Claude iOS App；定稿写进[设计语言（定稿）](#design-language)，由 `test/tooling/apple-icon-consistency.test.mjs` 拦回退 | 54 |
| 2026-11-12 | App 设计里把不常用的页面做成嵌网页 | 为省开发量；App 里要另外登录一次、打开慢、离线看不了 | 全部原生 | 53 |
| 2026-11-12 | App 设置页的图标连换三版都被否：手画的双色细线、暖色底上的实心图标、从网页搬来的圆润图标 | 自己手画、上色加底显得浮夸；把网页的造型直接搬到 App；一次只给一版 | 换成现成的线条图标库，四套并排给 Andy 选 | 54、60 |
| 2026-11-12 | Andy 让“学习 Claude iOS App 的设计”，结果把页签栏去掉、改了页面结构 | 把“学设计”理解成学功能和结构 | 恢复三个页签和“今天”页，只重做组件 | 59 |
| 2026-11-12 | “今天”页顶上放了问好和日期，占掉最上面的一大块 | 照一般 App 首页的习惯加的，没有问“这行字帮他定什么” | 去掉，左上角只留向日葵和字样 | 63 |
| 2026-11-12 | 点“看明细”弹出一张底部面板，里面把同一句话和同一对按钮又显示一遍，一屏四个一样的按钮 | 把“多看一点”做成了另开一层 | 就地展开，用上下箭头 | 65 |
| 2026-11-12 | Mac 端第一版是把 iPhone 的页面放大再做一遍，外加收听和定时截屏 | 没有先问“这一端比别的端强在哪” | 重新设计成常驻菜单栏的六样事（2026-11-26 起改做完整的原生 Mac App，[ADR 0309](adr/0309-apps-sign-in-with-passkeys-and-the-web-is-removed.md) 第 13 条） | 62 |
| 2026-11-12 | 后补的几块画板和已认可的首页不一致：今天页又带了问好，深色另配了一套颜色，右下角圆钮有的画成向日葵 | 画新屏时没有打开已认可的屏和 `tokens.json` 对照 | 把首页版式抽成各画板共用的一份，深色改回批准的数值，圆钮统一成麦克风（在线原型第 42 版） | 68、69 |
| 2026-12-16 | “做过的事”原型第 1 版：8 行一模一样的“作废记忆 · 11:44 · 可以撤回”，满屏金色，分组说明两行长，还编了一条“拿不准”的记忆和改前原文 | 照数据库一条记录画一行，没问主人要看的是“这次交代做了什么”；把自己的说明写进了页面；拿不到的内容想当然地编 | 一次交代一行，细节放下一层；去掉说明字；拿不到的画灰条 | 90、91 |
| 2026-12-16 | 同一份原型第 2 版：恢复单条记忆只能左滑，页面上写“左滑一条可以单独恢复” | 把手势当成唯一的路，再用说明字补 | 每一条能点进详情页，里面有“恢复这条记忆”按钮；左滑和长按菜单放同样的动作；删掉说明字 | 89 |
| 2026-12-17 | 全 App 都是金色：开关、“完成”、链接、对勾、状态字；删除是自调的粉红 | 规范第 86 条定了金色是唯一强调色，`RootView` 最外层 `.tint(Color.hmSun)` 一次染遍，另有约 50 处手写 `hmSun` | 不设主题色，开关系统绿、删除系统红、其余黑白灰；`no-theme-color` 拦回退（[ADR 0352](adr/0352-apple-apps-drop-the-gold-accent-and-use-system-controls.md)） | 86 |
| 2026-12-17 | 点进一条长记忆，详情页把字截成省略号，没有展开入口 | 详情是按内容量高度的弹层，超过屏幕就被压扁，里面不能滚 | 详情一律是推进去、能滚、显示全文的页面；`no-measured-sheet` 拦回退 | 86 |
| 2026-12-17 | 记忆详情一边是红字“删除”，一边是灰胶囊“改一改” | 自己画的按钮，同级动作长得不一样 | 系统按钮样式，同级的一样；`no-hand-drawn-button` 拦回退 | 55 |
| 2026-12-18 | 定时提醒页的行能点进去却没有箭头，标题截成一行 | 行用普通按钮推下一页，系统只给 `NavigationLink` 画箭头 | 能推下一页的行一律 `NavigationLink(value:)`；`drill-in-button` 拦回退（I-261218-5vnf） | 86 |
| 2026-12-22 | 没连上、没读完、没送出去的时候，页面显示“没有”、直接关掉，或者点了没反应 | 只写了成功那条路，出错被悄悄丢掉 | 三种情况三种画面，没做成留在原页写明原因；`empty-before-loaded`、`closes-on-failure` 拦回退（I-261222-1jk6、I-261222-rf7j） | 92 |
| 2026-12-23 | 刚问的新问题下面挂着旧任务的步骤，时间写着 1:36:38，新问题还要等旧任务让路（Andy：“能从根本上解决问题吗？而不是一直在打补丁！”） | App 以为没做完的事就该在聊天最底下，不看它属于哪句话；时间从整轮开头算 | 进度是那句话的一部分，由服务器说是哪句话、什么样子；`TranscriptLayout` 里没有“最底下的进度”；`JobsUnderTheirQuestionTests`、`ChatRowsTests` 拦回退（I-261223-ow8q） | 57 |
| 2026-12-22 | 聊得越久，打字、开面板越卡 | 聊天记录写在整页里，任何小变化都从第一条消息重算 | 聊天记录单独成一块，只在消息真的变了时更新；`chat-list-rebuilt` 拦回退（I-261222-16ni） | 92 |
| 2026-12-23 | Himawari 用你 Mac 的 Chrome 办事时，“正在做什么”那一行右边挤着四行灰色小字，说为什么没有画面、去哪看、怎么停；最大字号下用时把那句话挤成窄条（Andy：“这里也太丑了吧？为什么要放在这里”） | 右边那一格是给云端浏览器的小画面留的，没有画面就塞一段解释顶位子；用时单独占一列 | 整段删掉，在哪台电脑写进那一句；用时接在话后面一起换行。`clients/apple/App/UITests/StepOnYourMacTests.swift` 的 `testAStepOnYourMacSaysSoOnItsOwnLineWithNoPageAndAnOrdinaryStepDoesNot` 看着 | 57 |
| 2026-12-26 | “一个统筹管整个项目”原型里，每件任务的页面把状态、步骤、和别的件说的话、代码入口、你的话五块叠在一页，你说的话落在代码入口下面；等你定的那件反而没有可点的按钮（Andy：“每个任务的线程的内容排布怎么感觉乱糟糟的”） | 拿设置页的分组卡片去装一段对话，每加一样就多一块，不按先后；没拿它和主对话对一遍 | 改成一段对话：顶上一行写做到哪，中间按先后排，步骤和代码点那一行才看到（[ADR 0414](adr/0414-one-coordinator-runs-a-whole-project-until-the-final-check.md) 决定 12） | 57、65、69 |
| 2026-12-28 | 同一份原型里“你不在的时候”那张卡：替你定的、合好了的、自己修好的三栏挤在一起，字号轻重一样，“改”孤零零在右边看不出能点（Andy：“这里设计的不够直观，信息很乱，不够优雅”） | 照系统里的记录分类列，没先想你回来第一眼要知道什么；对话里又用了卡片分栏 | 像同事说话：先说现在能用什么，再说替你先定了什么，下面一个写明会发生什么的按钮；你不用管的不说。同一原型里“总清单改了”“总验没过”两张分栏卡也改成几句话（[ADR 0414](adr/0414-one-coordinator-runs-a-whole-project-until-the-final-check.md) 决定 15） | 57、65、90 |
| 2026-12-28 | 说完“做个项目管理网站”，先弹一张单子列分段、清单、上限、代码放哪，要点“开工”才动（Andy：“这里为什么还需要我……我来批准这个步骤呢？”） | 把“先给你看一眼”当成稳妥，没问这一步猜错了能不能改回来 | 能改回来的自己定、马上做，回一两句说先做什么；只有改不回来的（发布、花钱、动别人的东西）才出卡（[ADR 0414](adr/0414-one-coordinator-runs-a-whole-project-until-the-final-check.md) 决定 4） | — |
| 2026-12-28 | 同一份原型里“导入旧数据”那页：和“周报”商量时间怎么存的过程，展开后是整屏最大的一块，三条分隔线，还写着约定第几版、代码第几行（Andy：“这个 UI 设计抢了过多我的注意力了”） | 把“你能看到”做成了“摆在你眼前”，过程和对你说的话用同样的底色、同样的字号 | 每一页按“你要不要管”重分轻重：过程移出对话，收进“细节”；标题下面那条改成小灰字；计划页只留要用的，花费和其余任务放到最后（[ADR 0414](adr/0414-one-coordinator-runs-a-whole-project-until-the-final-check.md) 决定 12） | 57、65 |
| 2026-12-17 | 每个动作下面都配一句解释，页面乱糟糟 | 把后果和用法写在页面上 | 删掉；要知道的后果放进点了之后的系统确认里 | 89 |

[↑ 返回目录](#contents)

<a id="gates"></a>

## 自动检查

规范里能自动检查的部分，已经变成程序检查。规则写进本文不算完成，能检查的要落成检查（[ADR 0107](https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0107-every-incident-gets-an-automatic-gate.md)）。

| 检查 | 命令 | 拦什么 |
| --- | --- | --- |
| 设计依据不用网页 | `npm run check:design-sources`（`scripts/check-design-sources.mjs`，用例在 `test/tooling/design-sources-check.test.mjs`） | 本文、`docs/assets/apple-clients/` 下的说明、`AGENTS.md`、`.claude/rules/` 和 `.agents/instructions/` 里又把网页的代码、原型或规范当依据 |
| 标志资源 | `npm run check:brand`（`scripts/check-brand-assets.mjs`） | `assets/brand/himawari/v3/logo-sunflower-disc.svg` 和代码里画种子的数学（`brand-seeds.ts`）不一致 |
| 苹果客户端页面代码 | `npm run check:apple-design`（`clients/apple/scripts/check-design.mjs`，用例在 `test/tooling/apple-design-check.test.mjs`） | iPhone、手表、Mac 的页面代码里：写死的颜色和尺寸、直接调震动、`.plain` 和 `.borderless` 这种只有字能点的按钮（第 70 条）、点按和长按手势没有读屏能用的替代（`gesture-without-button`，第 76 条）、用了左滑操作却没有长按菜单（`swipe-without-menu`，第 89 条）、隐藏系统导航栏（第 71 条）、App 自己定浅色深色（第 77 条）、不跟动态字体放大的字号（`fixed-font`，第 73 条）、系统字以外的字体（`custom-font`，第 56 条）；用 `.containerRelativeFrame(.vertical)` 把页面内容锁成一屏高、长页面滑不到底（`screen-height-lock`，事故 I-123）；`tokens.json` 里正文字色在浅色、深色下对 App 底色或系统分组底色不到 4.5:1（`text-contrast`，第 74 条）、用系统次要字色（`system-secondary-text`，第 74 条，事故 I-121）；总页下面的页面自己写列表、滚动容器、卡片或最小行高，不用共用骨架 `GroupedPage`（`page-skeleton`，[ADR 0385](adr/0385-the-himawari-page-shows-himawari-first-and-every-second-level-page-uses-one-skeleton.md)，用改前的“照片和文件”页和感知详情页做反例）；滑到底会接着读的列表下面还放了别的内容（`clients/apple/scripts/check-endless-lists.mjs`，事故 I-261225-xap2）；返回时关掉的不是发起操作的那一页（`blind-pop`）、没读完就说没有（`empty-before-loaded`）、没办成也关页（`closes-on-failure`）、在主线程读整份文件或缩图（`main-thread-read`）、开关等服务器答复才变（`switch-forgets-tap`）、复制后不说（`silent-copy`）、聊天页一变就重建整段聊天（`chat-list-rebuilt`）（以上第 92 条）；两个占满宽度的按钮自己写成左右并排，最大字号下字被挤成一字一行，不用会改成上下排的 `ButtonPair`（`squeezed-buttons`，第 73 条）；iPhone 和 Mac 各拼一份聊天页，后加的东西漏掉一边（`chat-assembled-elsewhere`）、复制只在一个平台真的写进剪贴板（`copies-by-hand`）（事故 I-261130-verc）；生成的令牌文件过期。已有的违规记在 `clients/apple/scripts/design-baseline.json`，超出数量、修好后不减数量、没写原因都失败（第 84 条） |
| 苹果功能 UI 测试 | 合并前 CI 的 `apple/iphone` 作业跑这个 PR 新增或改动的几条，合并后 `Main iPhone suite` 工作流在 `main` 上循环跑全部，红了自动定位到哪次合并、只改 App 的自动撤回（[ADR 0373](adr/0373-the-full-iphone-suite-runs-after-merge-and-packages-no-longer-wait-for-it.md)）（`clients/apple/App/UITests/ChatComposerTests.swift`、`SettingsPagesTests.swift`、`SensesPageTests.swift`、`PerceptionDeletionTests.swift`、`BackgroundWorkTests.swift`、`ShareToHimawariTests.swift`、`ChatMessageMenuTests.swift`、`ChatOptionsTests.swift`、`AttachSheetTests.swift`、`ApprovalsTests.swift`）；哪个功能由哪条测试操作，记在 `clients/apple/ui-test-map.json`，`npm run check:ui-test-map` 检查 | 在示例场景里真打字、真点、真滑：打字出现发送钮、只有空格不出现；没连上的聊天提示没连上，连上的不提示；Himawari 页每一行点开都有页面、能回来（先试左边缘右滑，再试返回钮或下滑）；每个设置页用系统最大字号打开都能滑到最后一行；感知页每一行点开都有页面、能回来；位置“一直允许”开关能点、系统没给时不会自己变成开；删感知记录先问再删、取消不删；后台在办的胶囊有事才出现、子线程能点开能回来、往来记录能展开收起；分享入口开关能关能开；长按回答能回复、复制、选择文字；点了消息里的一个选项，其他选项就点不了；附件面板能关能再打开；等你同意的列表能在“等你同意”和“处理过的”之间切，点开一条能看到为什么问你 |
| 苹果分享面板测试 | 和上一行一样，合并前跑改动的几条、合并后跑全部（`clients/apple/App/UITests/ShareToHimawariTests.swift`、`EndToEndTests.swift`） | 分享面板打开就显示截图、键盘自己弹出、不写字也能发送；点发送面板就收起，图在后台传；选太多时说清上限、发送钮不能点；文字跟 App 的语言走；在这个网站说过的话点一下填进输入框，第一次分享的网站没有这一排；真发进主对话、点取消就不发，由 `EndToEndTests.testASharedScreenshotLandsInTheMainChatWithOrWithoutWordsAndACancelledOneDoesNot` 覆盖 |
| 苹果无障碍审计 | 每晚由 `main-iphone.yml` 的 `main-iphone/audit` 作业一份一份跑，手动时由 `apple.yml` 的 `apple/iphone-accessibility` 作业跑（`clients/apple/App/UITests/AccessibilityAuditTests.swift`），不在 `npm run check` 里，需要 Mac 上的 Xcode 和 iPhone 模拟器；不在 PR 上跑，也不挡合并（2026-12-22，ADR 0373），全部场景每天 02:45 JST 由生产机的定时器触发跑一次（GitHub 自己的定时每天晚 3～6 小时，只当兜底），只在上次审计以后 `main` 改了苹果客户端、或者上次有没测到的份时才跑（由 `scripts/ci/main-iphone-audit.mjs` 判断，说不清时照跑），没分到 Mac 的份放回去接着领，也可以在 GitHub 的 Actions 页面对任一分支手动运行 `Apple` 工作流；每晚那轮有新问题时，同一个程序在改了出问题那一页的 PR 上留言请它的线程认领（[ADR 0292](adr/0292-how-ci-runs-now.md#runners)） | 从 `DemoScenes.swift` 读出全部静态示例场景，场景按顺序分成几份（份数由 `scripts/ci/apple-audit-scenes.mjs --nightly-shards` 按场景数算，每份审计不超过 45 分钟；每份跑完由 `scripts/ci/apple-audit-chunks.mjs --report` 检查，有场景超过 300 秒或没审完就失败并点名），半夜两份同时跑，赶在早上出 TestFlight 包前跑完；手动跑的一份接一份，同时只占一台 Mac（[ADR 0292](adr/0292-how-ci-runs-now.md#runners)）。每个场景用苹果的 `performAccessibilityAudit`（[WWDC23 Perform accessibility audits for your app](https://developer.apple.com/videos/play/wwdc2023/10035/)）在浅色下跑全部审计项，再切到深色只跑对比度（两遍各截一张图算平均亮度，浅色那一遍本身偏亮而深色那一遍不比它暗就失败，防止深色审计其实在浅色画面上跑，见事故清单 I-121）：对比度不够、点击区域太小、没有名字的元素、读屏特征不对、字不跟动态字体变、字被截断。没有在最大辅助字号下再跑一遍：试过一次，审计在大字号下超时跑不完。审计一次只看屏幕上的元素，放大字号会把下半屏的元素挤出屏幕、浮动搜索条会盖住下半屏的字，苹果的审计就把它们当成问题（2026-12-09 实测：定时提醒页 8 项动态字体全在屏幕 y≥481、记忆页 5 项对比度全在被搜索条盖住的 y≥750，上半屏同类元素没报）；所以首屏报了问题的元素会再往下滚、滚到屏幕里后重审，滚动后不再报的算误报去掉，仍报的才算（只复核已报的元素，不新增）。动态字体这一项滚动重审解决不了（苹果在放大字号时比对元素大小，而首屏外的行在大字号下根本进不了屏幕，2026-12-09 实测：定时提醒页滚到底再审，同样的行仍被报），所以报了动态字体或文字被截断的元素还要在最大辅助字号下重开场景，从上到下滚一遍，每停一屏把还没量到的一起量（原来每个元素各滚一遍，文件改动页一页要 11 分钟，事故 I-261218-y8qj）：报“不跟动态字体变”的，高度长到原来的 1.3 倍或面积长到 1.5 倍才算误报去掉；报“被截断”的文字，要按放大后占的面积算出放得下全部字才去掉，因为截成“…”的字高度也会变大（规则在 `clients/apple/App/UITests/TextGrowth.swift`，2026-12-23，事故 I-121）；没长大或找不到的仍算问题。苹果没指出是哪个元素的这两种问题，要首屏每段字都这样量过、都通过才去掉，有没通过的就保留并打印 `A11Y_AUDIT_UNPLACED_TEXT`。聊天场景在审计前先等画面静止（聊天里每行字的内容和位置连续 3 秒不变才算静止：演示里陆续到达的消息每 2 秒来一条；头像一直在动，不看整屏截图），再把被顶部头像压住半截的最上一行字挪到头像下面：半截压在头像和顶部渐隐下的字，苹果会报成没有元素的“可能有读不到的字”或对比度问题，而位置随启动时机变，逐页登记治不了（2026-12-14 实测：同一屏把最上一行挪出后这一项消失；事故 I-121）；挪完仍有字压在头像下，作业失败。聊天被别的页（例如从头像打开的她的页面）盖住时不挪：这时拖动的是上面那一页，会把那一页滚到别的位置（2026-12-16 `19-senses-10-health-used` 因此多报一项对比度，拦下改全局文件的 PR）。已知问题按“场景、浅色或深色、审计项”计数，记在 `clients/apple/App/UITests/accessibility-baseline.json` 并写原因；某一格的问题比登记的多，作业失败；比登记的少，作业给出警告，提醒把数字改小 |
| 苹果截图比对 | Mac 上 `clients/apple/scripts/ui-review.sh --check`，不在 CI 里 | 每个示例场景浅色、深色截图和 `clients/apple/Tests/Snapshots/iPhone-390/` 逐像素比，差异超过 0.05% 失败。没放进 CI：快照是在 Andy 的 Mac 上拍的，GitHub 机器的 Xcode 和模拟器版本不同，字的渲染会有细微差别，放进去会常常误报；字跟不跟动态字体变、字有没有被截断，由上面的无障碍审计查；最大辅助字号下的样子按验收清单人工看 |

机器查不了的条目，见[苹果客户端验收清单](#apple-acceptance)。

[↑ 返回目录](#contents)
