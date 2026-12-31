---
status: active
document_type: adr
decision_status: accepted
approved_version: "cc1d430c241e"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrGXVEFvkGUpSF1EyvZmfdNB"
approved_at: "2026-12-22T05:40:37Z"
approved_choice: "甲，全部照这套做"
implementation: in_progress
supersedes: ""
superseded_by: ""
amends: ""
date: "2026-12-22"
covers: "clients/apple/Sources/HimawariManage/HerPage.swift, clients/apple/Sources/HimawariManage/HerEntry.swift, clients/apple/Sources/HimawariManage/HerHubPages.swift, clients/apple/Sources/HimawariManage/HerAllowancesPage.swift, clients/apple/Sources/HimawariManage/HerWork/FilesPage.swift, clients/apple/Sources/HimawariSenses/SenseDetailView.swift, clients/apple/Sources/HimawariChat/StepPage.swift, clients/apple/information-architecture.json, clients/apple/scripts/check-design.mjs"
verified_at: aa96d6e6
---

# ADR 0385：总页先看见 Himawari，全部二级页共用一个骨架

<a id="contents"></a>

## 阅读导航

- [两个问题的回答](#answers)
- [前提](#premises)
- [根因：上一轮为什么没解决](#root-cause)
- [决定](#decision)
- [实现对照](#implementation-map)
- [全部页面](#pages)
- [新写的文字](#new-text)
- [放弃的做法](#options)
- [后果](#consequences)

“总页”指点聊天顶部的形象进去的那一页（`HerPage`）；“二级页”指从总页和聊天里点进去的每一页。“骨架”指一个共用的页面组件，底色、行高、间距、分组标题和分隔线只由它给。可点原型：<https://claude.ai/artifact/U2c14uWAMpcq3aZHAWRuB1>。开发者下面的页面由另一个线程出原型，共用这里的骨架。

<a id="answers"></a>

## 两个问题的回答

**大厂遇到同样情况怎么做、用户看到什么。**

- 列表页：苹果要求文字短、只列标题、细节放进下一层，原话“Keep item text succinct”“list item titles only, letting people choose an item to reveal its content in a detail view”（[Lists and tables](https://developer.apple.com/design/human-interface-guidelines/lists-and-tables)）。分组列表要用系统的分组底色，原话“use the grouped background colors … when you have a grouped table view”（[Color](https://developer.apple.com/design/human-interface-guidelines/color)）。间距用系统的，原话“Prefer to use standard spacing metrics instead of overriding them”（[Adopting Liquid Glass](https://developer.apple.com/documentation/technologyoverviews/adopting-liquid-glass)）。
- 设置要少：原话“Minimize the number of settings”（[Settings](https://developer.apple.com/design/human-interface-guidelines/settings)）。
- 去过的地方：苹果地图的“去过的地点”能纠正错的地点、删一处、清全部、选留多久（[使用手册](https://support.apple.com/guide/iphone/view-and-manage-visited-places-iph0c2597c4f/ios)）；Google 地图时间线按天看、能改能删（[帮助](https://support.google.com/maps/answer/6258979)）。
- 文件：ChatGPT 的 Library 按来源（上传的、生成的）和文件类型筛选（[帮助](https://help.openai.com/en/articles/20001052-using-library-to-manage-files-in-chatgpt)）。
- JSON：抓包工具 Proxyman 同一份内容给树状和原始两种看法（<https://docs.proxyman.com/>，只看过文档，没装来试）。

**根因还是表面。** 上一轮逐条改颜色、按钮和箭头，页面仍是四种拼法，所以仍然不齐。这次把拼法减到一种，并让检查拦住新写的第二种，是从根上改，见[根因](#root-cause)。

<a id="premises"></a>

## 前提

1. Andy 2026-12-22 原话：“所有的二级页好丑！不符合苹果的设计”；看位置页和数据和应用页：“这是最佳实践吗？”；看照片和文件：“可读性不佳！学人家的最佳实践！”；“app 中的所有可能会展示 json 数据的地方都必须支持 json pretty”；14:26 JST 语音说点形象进去的设置页“UI 设计不够优雅”“不够好看”。
2. 设计语言定稿只有 Andy 能改：“这是定稿，以后不再改”。来源：`docs/ui-ux-design-guide.md` 第 69 行。其中带图标的行“至少 60 点高”、图标“和正文同色”在第 73、74 行。
3. 总页现在是一个 `List`，五组共 14 个入口，加上有事时的“等你同意”，没有分组标题，也没有形象。来源：`clients/apple/Sources/HimawariManage/HerPage.swift` 的 `body`、`clients/apple/Sources/HimawariManage/HerEntry.swift`。
4. 2026-11-28 Andy 选过“Himawari 页只放 Himawari 自己的东西，设置单独一页”。来源：`docs/ui-ux-design-guide.md` 第 88 条。2026-11-29 的提交 6479b754c 又把入口重排进一页，规范没有跟着改，所以现在文档和代码不一致。
5. “记忆”现在在“个性化”里面。来源：`clients/apple/Sources/HimawariManage/HerHubPages.swift` 的 `PersonalizationPage`。
6. 别的 agent 已经能通过 `/api/mcp/v1` 读写记忆，但 App 里没有写怎么接。来源：`docs/adr/` 里的 ADR 0307，和 `clients/apple/Sources/HimawariManage/Agents/AgentsPage.swift`。
7. 网页工具把结果整个转成 JSON 字符串交出来，里面有给模型看的提醒和分页字段。来源：`apps/agent-service/src/web-tool-run.ts` 第 47～94 行；步骤页原样显示：`clients/apple/Sources/HimawariChat/StepPage.swift`。
8. MCP 协议允许服务器自带图标，所以外面账号的标志可以动态取。来源：MCP 2025-11-25 规范的 `Icons`（<https://modelcontextprotocol.io/specification/2025-11-25/schema>）。
9. 未核实：苹果地图在中国大陆的坐标会不会偏，要真机看；网页文件能不能用系统的缩略图服务画出预览，要编码时试。

<a id="root-cause"></a>

## 根因：上一轮为什么没解决

ADR 0352 和 2026-12-18 的审查各改了几十处，都是一处一处的规则，没有碰下面四件事。

1. **没有共用的骨架。** 系统的分组列表、手工拼的滚动页加自画卡片（`SenseDetailView`）、无分组的平铺列表（`FilesPage`）、表单和单独拼的页同时存在，间距、标题和底色各写各的。
2. **底色和卡片几乎同色。** 真机截图的底色是 (252, 252, 251)，卡片是 (255, 255, 255)。Andy 2026-12-05 认可的原型底色是 (244, 244, 242)，代码没有做到；苹果的分组底色是 (242, 242, 247)。所以“照 Claude”和“照苹果”在这里不冲突，是代码两边都没做到。
3. **行高写死，首组没标题时上面空一截。** 每行比系统的高，一屏能看的少。
4. **总页没有主次。** 15 行长得一样：Himawari 的东西、常看的和几个月碰一次的设置混在一起；点形象进来却看不到形象。

<a id="decision"></a>

## 决定

**总页**

1. **形象和名字在最上面，用聊天顶部同一个形象组件**，不另画一个。有事等你同意时，下面第一行就是它，没有就不显示。
2. **第一组是 Himawari 的东西：** 记忆、照片和文件、任务、做过的事、定时提醒。记忆从“个性化”挪到这里第一行。“照片和文件”下面直接放最近三样的预览，点了就打开。已同意的“项目”和“技能”入口也进这一组，仍然有内容才显示。
3. **行右边只在有事时写字：** 任务写“正在做几件”（数的是此刻在跑的轮次，0 件不写），定时提醒写下一次的时间，没有就不写。不写总数。
4. **设置怎么放，按 Andy 在决策卡上选的那一种，选项原文就是记录：**
   - 甲（推荐）：收成一行“设置”，点进去是个性化、通知、语音、数据和应用，再是“安全和隐私”（密码、不用再问、你的数据、设备），最后是关于。“开发者”留在总页，紧挨着“设置”。总页一屏看完。
   - 乙：这些组接在第一组下面，全在一页，要往下滑。

**全部二级页**

5. **一个骨架，四种页。** 设置页、清单页、详情页、看内容页。详情页的顺序固定：内容、事实、动作，会删东西的动作单独一组放最后。底色、行高、间距、分组标题、分隔线只由骨架给，页面不能自己写。
6. **改设计语言定稿的三处**（Andy 在卡上同意才算数）：
   - 底色和卡片用苹果分组列表的系统色，浅色深色都由系统给。
   - 行高和间距用系统默认，去掉 60 点和 44 点两个写死的值；点击区域不小于 44 点。
   - 外面的账号和应用用它自己的标志：标志由服务器从应用的登记信息动态取，取不到用现在的细线图标。Himawari 自己的图标不变。
   其余照旧：中性色、细线图标、大圆角卡片、不设主题色。
7. **不用再问。** 按管多久分组，点进详情才有“以后先问我”。“发出前等几秒”从“做过的事”底部挪来，和“‘几天内都行’按几天算”放一组。
8. **位置。** 当天是一张苹果地图加路线，下面按时间列地方；同一个地方连着的几条合成一行；跨时区分段写当地时间；写几个地方就列几个；点进去能改名，以后都用这个名字；删除收进详情。“始终允许”不再做成开关，点了去系统设置改。
9. **数据和应用。** 每行右边写能看、能改还是关着，不写“开着”。“分享给 Himawari”和“Safari 里的这一页”是用法，挪到“关于”。“其他 agent”加一行“接入一个 agent”，三步写清怎么接。
10. **照片和文件。** 分照片、文件、过程文件三段，加搜索。标题用文件自己的标题，没有才由模型起名；是成品还是过程文件由模型判断，不用词表；每个文件一定能在其中一段找到。点一下直接看内容，文件名、版本、来源在“文件信息”。
11. **所有可能出现 JSON 的地方用同一个组件，两档：** “看得懂的”列出内容和中文字段名，给模型看的提醒和分页字段不出现；“原始数据”是能折叠的树，字符串里套的 JSON 自动拆开，能整份复制。字段的中文名和“只给模型看”的标记由服务端跟着工具登记，不进发给模型的内容；MCP 应用用它自己给的标题。用在步骤页、子任务、开发者的步骤、同意卡明细、做过的事、聊天里的代码框、文件查看器和文件改动页。
12. **已经同意的方案不重画，只换骨架：** ADR 0356、0357、0362、0363、0366、0368、0370、0375、0378、0380、0382。

**门槛**

13. `check-design.mjs` 加一条规则 `page-skeleton`：二级页文件里自己写列表样式、滚动容器、自画卡片或最小行高就报错，用改前的 `FilesPage` 和 `SenseDetailView` 做反例。工具输出改用单独的类型，直接当普通文字显示时编译不过。每页留一张截图测试，总页在默认字号下量“不用滑就看全”（只对甲）。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `clients/apple/App/UITests/SettingsPagesTests.swift`「testTheHimawariPageShowsItsEntriesAndNoOldOnes」 | |
| 2 | 已做 | 后来照 [ADR 0419](0419-tasks-get-their-own-door.md) 改：事放到任务页，头像页只留它是谁和收着什么，三个预览去掉。`clients/apple/App/UITests/SettingsPagesTests.swift`「testTheHimawariPageShowsItsEntriesAndNoOldOnes」 |  |
| 3 | 已做 | 后来照 [ADR 0419](0419-tasks-get-their-own-door.md) 改：这几行都在任务页。`clients/apple/App/UITests/JobsUnderTheirQuestionTests.swift`「testTheTasksPageListsMattersInTheOrderTheyHappenAndEachKindLooksItsOwnWay」 |  |
| 4 | 已做 | 后来照 [ADR 0419](0419-tasks-get-their-own-door.md) 改：“开发者”放设置最后一行。`clients/apple/App/UITests/SettingsPagesTests.swift`「testTheSettingsPageHoldsTheRarelyChangedEntries」 |  |
| 5 | 已做 | `test/tooling/apple-design-check.test.mjs`「rejects a page that brings its own list, scrolling container, card or row height」 | |
| 6 | 已做 | 应用的标志从应用自己的登记信息读。`test/integration/app-connections-added.test.ts`「shows the app's own logo and whether it can change anything, read from the app itself, and forgets both with the app」 | |
| 7 | 已做 | `clients/apple/App/UITests/SettingsPagesTests.swift`「testAllowancesAreGroupedByHowLongTheyLastAndTakenBackFromTheirOwnPage」 | |
| 8 | 已做 | `clients/apple/Tests/HimawariCoreTests/DayPlacesTests.swift`「aStayIsOnlyKnownWhenBothEndsWereRecorded」；`clients/apple/Tests/HimawariCoreTests/DayPlacesTests.swift`「aDayAcrossZonesIsSplitWhereTheClockChangesAndNamesEveryZone」 | |
| 9 | 已做 | `clients/apple/App/UITests/SettingsPagesTests.swift`「testDataAndAppsSaysOnEveryRowWhatHimawariMayDoWithIt」；`clients/apple/App/UITests/SettingsPagesTests.swift`「testConnectingAnAgentShowsTheAddressAndSaysWhenItWasCopied」 | |
| 10 | 已做 | `test/integration/file-labels.test.ts`「[ADR-0385] puts every file in exactly one part and names it by its own title first」；`clients/apple/App/UITests/SettingsPagesTests.swift`「testSearchingFilesLooksInEverySectionAndSaysHowManyWereFound」；`clients/apple/App/UITests/SettingsPagesTests.swift`「testFileInfoHoldsTheFileNameTheVersionAndTheWayBackToTheConversation」 | |
| 11 | 已做 | `clients/apple/Tests/HimawariCoreTests/JSONNodeTests.swift`「theReadableRowsUseTheGivenNamesInTheirOrderAndLeaveOutWhatOnlyTheModelNeeds」；`clients/apple/Tests/HimawariCoreTests/JSONNodeTests.swift`「jsonPackedInsideAStringOpensUp」；`apps/agent-service/test/process-step-coverage.unit.test.ts`「[ADR-0385] has a name for every field of every tool the main thread is offered」 | |
| 12 | 没做 | 其余页面都换了骨架。差：ADR 0366 的 `ProjectChangesPage` 和 `ProjectOutputPage` 还自己写滚动，登记在 `clients/apple/scripts/design-baseline.json`，看内容的骨架 `ReadingPage` 已经在 main，换上就行；要占一台 Mac，随下一个改项目页的 PR 做 | 2027-01-31 |
| 13 | 没做 | 规则 `page-skeleton` 在拦（`test/tooling/apple-design-check.test.mjs`「rejects a page that brings its own list, scrolling container, card or row height」），总页不用滑就看全也有测试（`clients/apple/App/UITests/SettingsPagesTests.swift`「testTheHimawariPageShowsItsEntriesAndNoOldOnes」）。差：工具输出单独的类型在代码里没找到，也没有检查保证每一页都有截图；要占一台 Mac，随下一个改二级页的 PR 做 | 2027-01-31 |

<a id="pages"></a>

## 全部页面

| 哪一页 | 打开它是为了 | 改了什么 |
| --- | --- | --- |
| Himawari 总页、设置 | 看它有没有事找你，去它的东西，改设置 | 它放到最上面；记忆提到第一行；最近的文件直接看得见；不常改的收进“设置” |
| 照片和文件 | 找回发过的照片、做好的文件 | 分成照片、文件、过程文件；标题用文件自己的标题；能搜 |
| 看文件、版本、改动 | 看内容，或看哪里改过 | 点一下直接是内容；文件名和版本收进“文件信息” |
| 任务、这一轮、子任务 | 看 Himawari 替你做了哪些步骤 | 一件事一行，时间只写一次 |
| 每一步 | 看用了什么工具、得到什么 | JSON 先给看得懂的，再给原始数据；去掉重复的标题 |
| 做过的事 | 看替你做了什么，撤回 | 每行不再重复“可以撤回”；等几秒的设置挪走 |
| 定时提醒 | 看以后要做的事，暂停或撤销 | 先列接下来的，暂停的排后面；动作都放在详情页底部 |
| 等你同意、要你同意 | 决定做不做 | 内容照 ADR 0370，只换成同一种页面 |
| 个性化、称呼、模型、外观、气泡颜色 | 让 Himawari 更合你的意 | 右边写着现在选的；选项用系统的单选列表；记忆挪到总页 |
| 记忆、规矩、最近的整理、回收站 | 看和改 Himawari 记住的 | 内容照 ADR 0357、0378；大按钮改成普通的行 |
| 通知 | 管什么时候响 | 只换成同一种页面 |
| 语音、声纹 | 开着听、录或删声纹 | 只换成同一种页面 |
| 数据和应用 | 管 Himawari 能碰什么 | 写清能看还是能改；外面的账号用自己的标志；多一行“接入一个 agent” |
| 日历、提醒事项、通讯录、照片、剪贴板 | 开关这一样，选能做什么 | 首屏先是开关；每样能力三选一；删除收到最后 |
| 位置、以前的日子、一个地方 | 看去过哪，改错的，删掉 | 加地图和路线；同一个地方合一行；当地时间；能改名 |
| 健康 | 看读到的身体数据 | 内容照 ADR 0380，只共用同一种页面 |
| Gmail、GitHub、添加应用、连上的 agent | 连上、断开 | 大按钮改成普通的行；断开写明后果 |
| 接入一个 agent | 让别的 agent 读写你的记忆 | 新页面，三步写清怎么接 |
| 密码、一项密码、加一项、换钥匙 | 看存了哪些，换或删 | 先列你存的，长说明只留一句 |
| 不用再问 | 收回点过的“都行” | 按管多久分组；点进去再收回；两个“等不等你”的设置放一起 |
| 你的数据、导出、导入、删掉记录 | 带走、搬进来、删掉 | 分成两组；内容照 ADR 0375 |
| 设备、一台设备 | 看谁登录着，移除 | 移除收进详情，写明后果 |
| 关于、更新内容 | 看版本；怎么把东西交给 Himawari | 分享和 Safari 挪到这里 |
| 开发者下面的页面 | 看服务跑得怎么样 | 另一个线程单独出原型，和这里共用一套样式 |

<a id="new-text"></a>

## 新写的文字

原型里的字都用检查脚本对过 `aa96d6e6` 的代码。下面这些代码里没有，是这份方案新写的：安全和隐私、正在做几件、过程文件、文件信息、谁做的、第几版、能看能改、能看和能发、接入一个 agent 和它的三步、动手前等不等你、“几天内都行”按几天算、不用问你就能、以后先问我、看得懂的和原始数据下的字段名、今天几个地方、日本时间和中国时间、停了几分钟、几点离开没记到、以前的日子、路线留多久、改名字、在“地图”里打开、删掉这一次、删掉全部位置记录、带走和搬进来、把东西交给 Himawari。编码时三种语言一起写。

<a id="options"></a>

## 放弃的做法

- **总页用两列方块。** 提醒事项 App 有先例，但苹果写“Consider using a table instead of a collection for text”（[Collections](https://developer.apple.com/design/human-interface-guidelines/collections)）；这里除了文件都是文字，方块只会更占地方。
- **每行右边写总数。** 记忆几条、文件几个对 Andy 做决定没有用，又多一个要维护的数。
- **只把现有页面的数值调好。** 下一页新写时又会各写各的，前两轮就是这样。
- **行尾保留红色“撤销”。** 列表里直接露出动作容易误碰，而且每行重复。

<a id="consequences"></a>

## 后果

- 甲会让称呼、通知、密码、不用再问这些多点一下，换来总页一屏看完。
- 编码分步：先骨架、系统色和检查；再总页；再五个点名的页；最后其余页面。每步附模拟器截图做正向和反向验收，合入后再等 Andy 真机看。
- 规范要跟着改：定稿一节的底色、行高、图标三处，和第 88 条。这些在 Andy 同意后由编码的 PR 改。
- 位置合并、改名和文件标题要改服务端，老数据照样能看。
- 不花钱：文件标题和分类走现有套餐里的模型，沿用给每一轮起名字的那条路（ADR 0337），实际多用多少在编码时量出来写进 PR。
