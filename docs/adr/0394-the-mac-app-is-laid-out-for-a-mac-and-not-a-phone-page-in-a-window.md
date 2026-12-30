---
status: active
document_type: adr
decision_status: accepted
approved_version: "9e5135b30144"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrN43sGVD3as8NsKdn9PjU9Z"
approved_at: "2026-12-23T06:22:10Z"
approved_choice: "同意,扩展先用拖的"
supersedes: ""
superseded_by: ""
amends: "docs/adr/0258-each-apple-device-plays-to-its-strength.md"
date: "2026-12-23"
covers: "clients/apple/Sources/HimawariMacUI/MacMainView.swift, clients/apple/Sources/HimawariMacUI/MacMainModel.swift, clients/apple/Sources/HimawariMacUI/MacScenes.swift, clients/apple/Sources/HimawariMacUI/MacSettingsWindow.swift, clients/apple/Sources/HimawariMacUI/MacAccessSettingsPage.swift, clients/apple/Sources/HimawariMacUI/MacChromeGuide.swift, clients/apple/Sources/HimawariMacUI/MacColumns.swift, clients/apple/Sources/HimawariMacUI/MacChromeExtension.swift, clients/apple/Sources/HimawariMacUI/InputBarView.swift, clients/apple/Sources/HimawariShell/SidebarPanes.swift, clients/apple/scripts/mac-ui-review.sh"
verified_at: 540d6298
---

# ADR 0394：Mac App 按 Mac 排版，不再把手机页面放进窗口

<a id="contents"></a>

## 阅读导航

- [两个问题的回答](#answers)
- [前提](#premises)
- [根因](#root-cause)
- [决定](#decision)
- [实现对照](#implementation-map)
- [入口放在哪](#entries)
- [新写的文字](#new-text)
- [放弃的做法](#options)
- [后果](#consequences)

可点原型，现在和新的并排：<https://claude.ai/artifact/5fJ1E7UJcmfiCrnrkXsnNQ>。每一屏的样子以原型为准，这里只写原型上看不出来的规则。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。** 下面几张真实界面图都看过，图在原型里。

| 学谁 | 用户看到什么 | 我们学什么 |
| --- | --- | --- |
| [Things](https://culturedcode.com/things/) | 左边一列选，右边看，字小、留白多 | 每种清单都用同一种排法 |
| [Bear](https://bear.app) | 侧栏、清单、内容三栏 | 记忆、文件、任务、做过的事、提醒都用三栏 |
| [苹果的“邮件”](https://www.apple.com/os/macos/) | 按钮收在窗口顶上一条 | 形象、状态和按钮进工具栏，不浮在内容上 |
| [Raycast](https://manual.raycast.com/ai) | 一条输入框，答案就在下面，底边写着能按什么键 | 快捷输入的底边 |
| [ChatGPT 的小窗口](https://help.openai.com/en/articles/9703738-macos-app) | 跟在手上的事旁边，字和按钮是 Mac 的大小 | 字号和按钮大小 |

Claude 的桌面 App 把几块内容并排放在一个窗口里，原话“Every pane is drag-and-drop”（[2026 年重做的说明](https://claude.com/blog/claude-code-desktop-redesign)）。我们学“旁边打开，不盖住对话”，不学自由拖动，因为只有一个主对话。Claude 主窗口的官方截图没有找到，所以没有拿它的样子当依据。

**根因还是表面。** 根因。改的是排版的依据（按 Mac 的字号和分栏，不按手机），补上没接通的功能，并加截图检查，不是在现在的页上换颜色。

<a id="premises"></a>

## 前提

1. Andy 2026-12-23 原话：“mac app也太丑了吧！整个ui”“就不能学学人家好的mac os app案例吗？现在这个版本完全不想用”；装 Chrome 扩展时问“扩展目录在哪里？”。
2. Mac 要做完整的原生 App，“界面照苹果界面规范的 Mac 写法做（侧栏加内容的窗口、菜单栏、快捷键、设置窗口）”。来源：`docs/adr/0309-apps-sign-in-with-passkeys-and-the-web-is-removed.md` 决定第 13 条。Andy 2026-12-17 又说 Mac 必须有完整的聊天窗口（来自项目记忆，原话没有重新找）。
3. 2026-11-26 已同意一份 Mac 设计，写了正文 13 点、右键菜单、“没有顶部毛玻璃小圆”、工具栏里的“后台在办”、拖文件和粘贴图片。原稿在项目文件夹 `ios-scope/mac-app-2026-11-26.md`，不在仓库里。
4. 苹果规定 macOS 正文 13 点、最小 10 点（[Typography](https://developer.apple.com/design/human-interface-guidelines/typography)）；大屏要“present more content in fewer nested levels and with less need for modality”（[Designing for macOS](https://developer.apple.com/design/human-interface-guidelines/designing-for-macos)）；侧栏最多两层，可以在侧栏和内容之间加一列清单（[Sidebars](https://developer.apple.com/design/human-interface-guidelines/sidebars)）。
5. 现在的代码：Mac 和 iPhone 用同一套正文 17 点、输入框高 62 点、形象 87 点（`clients/apple/Sources/HimawariDesign/Generated/DesignTokens.swift` 第 587、89、469 行）。
6. 现在的代码里点了没用的：`clients/apple/Sources/HimawariChat/ChatView.swift` 第 388 行起，复制只在 iPhone 上写进剪贴板，Mac 上照样提示“已复制”；第 366 行，看步骤的页只有 iPhone 有；第 456 行，Mac 上不能带附件。
7. Mac 侧栏只有六项（`clients/apple/Sources/HimawariMacUI/MacMainModel.swift` 第 12 行），照片和文件、任务、做过的事、数据和应用、你的数据、设备进不去。
8. 自动截图只有快捷输入、清单和设置，没有主窗口（`clients/apple/Sources/HimawariMacUI/MacDemoScenes.swift` 第 8 行起）。
9. Chrome 扩展放在“资源库”里，访达默认不显示这个文件夹（`clients/apple/Sources/HimawariMacUI/MacChromeExtension.swift` 的 `installedFolder`）。Chrome 的扩展页打开开发者模式后，接受把整个文件夹拖进来：[Chromium 源码](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/chrome/browser/resources/extensions/drag_and_drop_handler.ts)里收到文件夹就按“加载未打包的扩展”处理（handleDirectoryDrop_）。
10. 上架 Chrome 商店后，Mac App 能替你装好，你只在 Chrome 里点一次启用；macOS 上只认商店里的扩展，原话“the update_URL must point to the Chrome Web Store”（[Alternative installation](https://developer.chrome.com/docs/extensions/how-to/distribute/install-extensions)）。注册费 5 美元，来源是 [2020 年的官方博客](https://blog.chromium.org/2020/03/new-developer-dashboard-and.html)，现在的金额未核实。
11. 二级页的内容、分组和名字照 ADR 0385，聊天输入框的按钮规则照 ADR 0384，开发者页照 ADR 0386，都已同意，这里不重定。
12. 未核实：从自己的窗口拖文件夹进 Chrome，在真机上收不收，编码第一步先试；“现在”那一半是照代码画的，当时没有拍到主窗口的真截图。

<a id="root-cause"></a>

## 根因

1. **排版的依据是手机。** 主窗口左边套了系统侧栏，右边直接放 iPhone 的页面，字、气泡、输入框、弹出的页都是手机的大小和做法。
2. **同意过的 Mac 设计没有做完，也没有人发现。** 设计稿不在仓库里，没有一项检查对着它。
3. **主窗口从来没有截图。** 所以没有人在合并前看过它。

<a id="decision"></a>

## 决定

**窗口**

1. **侧栏放 Himawari 的东西，设置都在设置窗口。** 和 ADR 0385 总页的分法一样：侧栏是对话、等你同意（没有就不出现）、记忆、照片和文件、任务、做过的事、定时提醒，最后是开发者。个性化、通知、密码这些全部移进设置窗口。
2. **默认窗口放得下三栏，之后记住你拉的大小。** 窗口变窄时先收右边栏，再收侧栏。
3. **字和间距按 Mac。** 界面字用系统的 macOS 字号，聊天正文比界面字大一号，⌘+、⌘− 能调。Mac 有自己的一组尺寸，不再用手机的。

**聊天**

4. **形象收进工具栏左边，旁边写此刻在做什么，没事不写。** 右边是“后台在办”，有事才出现。形象不再浮在字上面。
5. **旁边打开，不盖住对话。** 步骤、文件、后台在办都在右边栏打开，不用手机那种从底下升起的页。
6. **鼠标和键盘的做法都要有。** 指着一条消息出现复制和回复，右键出完整菜单；回车发送，⇧回车换行；附件能点加号、拖进窗口、粘贴图片。
7. **点了没用的全部接通：** 复制真的进剪贴板，查看步骤打开右边栏，附件能发。聊天页只用 `MainChatPane` 这一处拼装，不另抄一份；同意卡由正在做的“两端共用一个聊天页”改动补上。

**其他页**

8. **一种三栏：侧栏、清单、详情。** 等你同意、记忆、文件、任务、做过的事、定时提醒都用同一个组件，不再点进去又点回来。内容照 ADR 0385。
9. **设置是一个系统设置窗口，七页：** 通用、个性化、通知、数据和应用、安全、这台 Mac、关于，全部用系统分组表单，不自己画行。
10. **菜单栏的菜单和侧栏是同一份清单。** “前往”里的每一项、⌘1 起的快捷键都从侧栏的清单生成。没接通的不出现在侧栏、菜单和设置里；Mac 上还没有语音，所以没有语音页。
11. **快捷输入保留现在在原地看回答的做法，** 去掉左边的形象，底边写能按的键。

**装 Chrome 扩展**

12. **两步，不用找文件夹。** 点“装到 Chrome…”，打开 Chrome 的扩展页，旁边浮一个小窗口：一，打开“开发者模式”；二，把小窗口里的“Himawari 扩展”拖过去。连上后小窗口自己变成“装好了”。拖不过去时，“在访达里显示”直接打开并选中那个文件夹。
13. **要不要上架 Chrome 商店，照 Andy 在卡上选的做：** 先只用拖的（推荐），或者同时上架。上架后 Mac App 替你装，只在 Chrome 里点一次启用。

**门槛**

14. **主窗口的每一页都要有截图。** `mac-ui-review.sh` 拍主窗口每一页、每个设置页，浅色深色各一张，从侧栏和设置的清单取页名，少一张就失败；改了 Mac 界面的 PR 必须跑，图交给做这个 PR 的线程看过再合。
15. **点了没用会被测出来。** Mac 上加三条界面测试：复制后剪贴板里是那段字；点步骤，右边栏出现；拖进一个文件，输入框里出现附件。设计检查加一条：Mac 的页面用了手机尺寸或手机弹页就报错。三条测试和这条检查都要先在现在的代码上失败。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `clients/apple/Tests/HimawariMacUITests/MacMainTests.swift`「theSidebarFollowsTheThreeQuestionsAndKeepsTheOperatingPageLast」；`clients/apple/Tests/HimawariMacUITests/MacMainTests.swift`「approvalsAreInTheSidebarOnlyWhileSomethingWaits」 |  |
| 2 | 已做 | `clients/apple/Tests/HimawariMacUITests/MacColumnsTests.swift`「theUsualWindowHasRoomForAllThree」；`clients/apple/Tests/HimawariMacUITests/MacColumnsTests.swift`「aNarrowingWindowPutsTheInspectorAwayFirstAndTheSidebarAfterIt」；窗口大小由系统的 `Window` 场景记住 |  |
| 3 | 已做 | `test/tooling/apple-design-check.test.mjs`「refuses an iPhone text size that has no Mac size, and a Mac name nothing uses」；`clients/apple/Tests/HimawariChatTests/ComposerButtonsTests.swift`「onTheMacTheUsualRowIsTheHeightOfAMacTextFieldAndThePicturesKeepTheirSize」 |  |
| 4 | 已做 | `clients/apple/Tests/HimawariMacUITests/MacChatUseTests.swift`「theToolbarSaysWhatIsHappeningAndNothingOnceItIsDone」 |  |
| 5 | 已做 | `clients/apple/Tests/HimawariMacUITests/MacChatUseTests.swift`「clickingTheStepsOfAnAnswerOpensThemBesideTheChat」；`test/tooling/apple-design-check.test.mjs`「rejects the iPhone composer and the page that rises from below, as the first Mac chat had them」 |  |
| 6 | 已做 | `clients/apple/Tests/HimawariMacUITests/MacChatUseTests.swift`「pressingCopyOnAnAnswerPutsThatAnswerOnThePasteboard」；`clients/apple/Tests/HimawariMacUITests/MacChatUseTests.swift`「aFileDroppedOnTheChatBecomesAnAttachmentOfTheDraft」；`clients/apple/Tests/HimawariMacUITests/MacChatUseTests.swift`「aPastedPictureOrFileIsAttachedAndPastedWordsStayWords」 |  |
| 7 | 已做 | `clients/apple/Tests/HimawariMacUITests/MacChatUseTests.swift`「aCopyOnTheMacReachesTheSystemPasteboard」；`clients/apple/Tests/HimawariMacUITests/MacChatUseTests.swift`「clickingTheStepsOfAnAnswerOpensThemBesideTheChat」；`clients/apple/Tests/HimawariMacUITests/MacChatApprovalTests.swift`「aStepWaitingForTheOwnerCanBeApprovedRightInTheMacChat」 |  |
| 8 | 已做 | `clients/apple/Tests/HimawariMacUITests/MacColumnsTests.swift`「aListWithItsDetailHidesTheSidebarInTheNarrowestWindowUntilTheOwnerAsksForIt」；六页都用 `ListAndDetail` |  |
| 9 | 已做 | `clients/apple/Tests/HimawariMacUITests/MacMainTests.swift`「everySettingsPageHasItsOwnTab」 |  |
| 10 | 已做 | `clients/apple/Tests/HimawariMacUITests/MacMainTests.swift`「theMenuShowsTheGlobalShortcutOnTalk」；`clients/apple/Tests/HimawariMacUITests/MacMainTests.swift`「withoutASignedInChatThereIsNothingToGoTo」；`test/tooling/information-architecture-check.test.mjs`「fails on the first Mac sidebar, which had no files, tasks or done actions and said nothing about it」 |  |
| 11 | 已做 | `clients/apple/Tests/HimawariChatTests/ChatExchangeTests.swift`「anAnswerToAnEarlierQuestionIsNotMistakenForThisOne」；`clients/apple/Tests/HimawariChatTests/ChatExchangeTests.swift`「theAnswerBeingWrittenShowsWhileItIsWritten」 |  |
| 12 | 已做 | `clients/apple/Tests/HimawariMacUITests/FolderDragSourceTests.swift`「theDraggedFolderIsTheInstalledOneAndNotACopy」；2026-12-24 在真的 Chrome 上从 App 的窗口拖进扩展页装上过 |  |
| 13 | 已做 | 只用拖的，不上架商店：`clients/apple/Tests/HimawariMacUITests/FolderDragSourceTests.swift`「theDraggedFolderIsTheInstalledOneAndNotACopy」 |  |
| 14 | 已做 | `test/tooling/hosted-ci-setup.test.mjs`「改了 Mac 界面才截 Mac 窗口，用同一次编译的 App，截图留得下来（ADR 0394 决定 14）」 |  |
| 15 | 已做 | `clients/apple/Tests/HimawariMacUITests/MacChatUseTests.swift`「pressingCopyOnAnAnswerPutsThatAnswerOnThePasteboard」；`clients/apple/Tests/HimawariMacUITests/MacChatUseTests.swift`「clickingTheStepsOfAnAnswerOpensThemBesideTheChat」；`clients/apple/Tests/HimawariMacUITests/MacChatUseTests.swift`「aFileDroppedOnTheChatBecomesAnAttachmentOfTheDraft」；`test/tooling/apple-design-check.test.mjs`「rejects the iPhone composer and the page that rises from below, as the first Mac chat had them」 |  |

<a id="entries"></a>

## 入口放在哪

| 什么 | 从哪 | 到哪，为什么 |
| --- | --- | --- |
| 记忆 | 个性化里面 | 侧栏，和 iPhone 总页第一行一致 |
| 技能（你教的做法和自带的做法） | 个性化里面 | 侧栏，记忆下面，和 iPhone 总页一致；一样技能都没有时不出现 |
| 照片和文件、任务、做过的事 | Mac 上没有 | 侧栏，常看的东西点一次就到 |
| 个性化、通知、密码、不用再问 | 侧栏 | 设置窗口；Mac 的惯例是 ⌘, 打开设置 |
| 数据和应用、你的数据、设备 | Mac 上没有 | 设置窗口 |
| 开发者 | 设置窗口里的一页 | 侧栏最后，只有运营者看得到；它是一组带图的页，不是设置 |
| 叫 Himawari 的快捷键 | 这台 Mac 最底下 | 通用 |

编码时同一个改动更新 `clients/apple/information-architecture.json`。

<a id="new-text"></a>

## 新写的文字

原型里有、代码里还没有的字：Himawari 的东西、安全、装到 Chrome 两步和它的说明、Himawari 扩展、拖不过去、在访达里显示、装好了和它的说明、存到、这句话也在对话里。三种语言一起写。

<a id="options"></a>

## 放弃的做法

- **在现在的页上改颜色、缩小字号。** 弹页、层级和点了没用的按钮都还在，过一阵又会长回手机的样子。
- **把 iPhone App 直接放到 Mac 上跑。** Andy 在 ADR 0309 里否过。
- **只上架 Chrome 商店，不做拖的。** 扩展要能控制网页，商店审核多久、过不过都不由我们定，每次更新还要再等；现在只有 Andy 一个人用。

<a id="consequences"></a>

## 后果

- 手机和 Mac 共用数据、接口和页面内容，排版分开写。以后改一页的内容两边都变，改样子要各看一次截图。
- 每个改 Mac 界面的 PR 多一次 Mac 机器上的截图。
- 编码分三步，每步能单独合：先接通点了没用的并加截图和测试；再换窗口、聊天和三栏；最后是设置窗口、Chrome 扩展和快捷输入。第一步的截图工具已写好，补丁在项目文件夹 `mac-app-redesign-2026-12-23/` 里。
