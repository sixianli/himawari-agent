---
status: active
document_type: adr
decision_status: accepted
approved_version: "bbcbeab575d1"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrU25Avxyq8Q8nrw4vhDwRRU"
approved_at: "2026-12-19T00:56:36Z"
approved_choice: "同意，照 v5 做"
implementation: implemented
supersedes: ""
superseded_by: ""
amends: ""
date: "2026-12-18"
covers: "clients/apple/Sources/HimawariDesign/ChatFont.swift, clients/apple/Sources/HimawariDesign/AppearancePreferences.swift, clients/apple/Sources/HimawariManage/HerHubPages.swift, clients/apple/Sources/HimawariManage/Settings/AppearancePages.swift"
verified_at: b204f88de1a1c08f90087cdd1f8c23c0d361d864
---

# ADR 0362：聊天的字体和字号在“个性化”里选，字号在系统字号上加减档

<a id="contents"></a>

## 阅读导航

- [两个问题的回答](#answers)
- [前提](#premises)
- [根因](#root-cause)
- [决定](#decision)
- [实现对照](#implementation-map)
- [放弃的做法](#options)
- [后果](#consequences)

“动态字体”（Dynamic Type）指 iPhone“设置 → 显示与亮度 → 文字大小”里调的系统字号，App 的字跟着它放大缩小。可点原型：<https://claude.ai/artifact/LSVVw38vkhJPGoh3haA88T>（第 5 版，2026-12-19 00:35 JST），Andy 2026-12-19 00:31 JST 看完回“可以，就这样吧。”。

<a id="answers"></a>

## 两个问题的回答

**大厂和苹果怎么做、用户看到什么。**

- Claude App：设置 → 外观里有“Chat font”，三个选项 Default、Match System、Dyslexic Friendly（第三方教程转述的官方帮助，Anthropic 自己的帮助页没找到；<https://www.guideflow.com/tutorial/how-to-change-your-font-style-in-claudeai>）。
- 苹果：系统有现成的字体选择器 UIFontPickerViewController，列出这台设备上的系统字体和用户装的字体（<https://developer.apple.com/documentation/uikit/uifontpickerviewcontroller>）。iOS 15 起可以单独给某个 App 调字号（控制中心“文字大小”或“辅助功能 → 按 App 设置”），这是在系统字号之上按 App 调，不是另起一套（第三方说明 <https://www.idownloadblog.com/2021/07/19/iphone-text-size-ios-15-tutorial/>，苹果没找到一手页面）。
- ChatGPT iOS：未核实，没有找到一手来源。

**根因还是表面。** Andy 要的是“聊天字长成自己喜欢的样子，三种语言都好看”。现在字体写死成一种（`AnswerFont`），字号只能去系统设置改、而且全手机一起变；另外日文字形本来就错（见[根因](#root-cause)）。这份决定把字体变成可选、把日文字形改对、字号做成在系统字号上加减，是从根上改，不是在现有字体上打补丁。

<a id="premises"></a>

## 前提

1. 现在回答正文是衬线：“英文和数字是苹果系统自带的 New York，中文是随 App 打包的思源宋体（Noto Serif SC）”，自己的气泡是“SF Pro 和苹方”。来源：`docs/ui-ux-design-guide.md` 第 56 条（第 83 行）。
2. “所有字都跟系统的‘动态字体’走……iPhone App 不给动态字体封顶”。来源：`docs/ui-ux-design-guide.md` 第 73 条（第 119 行）。
3. 聊天大字号门槛是 `ChatComposerTests.testEveryLineOfTheChatGrowsWithTheTextSize`：系统字号调大后每行字面积要放大 1.5 倍以上。来源：`clients/apple/App/UITests/ChatComposerTests.swift` 第 133 行。
4. `AnswerFont` 只把 New York 和思源宋体简体级联在一起，并把排版语言固定成英文：`static let fullWidthPunctuationTypesetting = "en"`。来源：[当时的 AnswerFont.swift](https://github.com/sixianli/himawari-agent/blob/b204f88de1a1c08f90087cdd1f8c23c0d361d864/clients/apple/Sources/HimawariChat/AnswerFont.swift)（编码后它的内容挪进了 `clients/apple/Sources/HimawariDesign/ChatFont.swift`）。
5. “个性化”页已有“外观”“气泡颜色”两行，存在 `AppearancePreferences`。来源：`clients/apple/Sources/HimawariManage/HerHubPages.swift` 的 `PersonalizationPage`。
6. Andy 2026-12-18 原话：字体“最好是像苹果一样的”；“简体中文，还有日文，还有英语三种……都能优雅好看”；字号滑杆“要带震动，并且要有默认大小的一个指示位”；刻度“也太大了吧”。
7. iPhone 是否预装冬青黑体（Hiragino Sans）、冬青明朝（Hiragino Mincho ProN）：未核实，苹果只找到 macOS 的字体清单。编码时用 UIFont.familyNames 在模拟器上读出来再定。

<a id="root-cause"></a>

## 根因

日文回答现在用的是简体中文的字：思源宋体简体版加上固定的英文排版语言，和中文同形的汉字会画成中文写法（例如“直”“骨”），不在 GB2312 字表里的日文汉字掉到别的字体，一段里混两种字体。这是看代码推断的，还没在真机截图核对；编码线程先截图复现。

<a id="decision"></a>

## 决定

1. **入口。** Himawari 页 → 个性化，在“外观”“气泡颜色”同一组加一行“聊天文字”，右边灰字写“字体 · 字号档”（例如“系统 · 和系统一样”）。点进去，顶部是中、日、英三条示例消息的实时预览，下面是“字体”“字号”两组。
2. **字体三选一，默认系统。**
   - 系统（默认）：英文 SF Pro，简体中文苹方，日文冬青黑体，全部用系统字、按语言自动选字形。
   - 衬线：英文 New York，简体中文思源宋体简体，日文思源宋体日文版（和简体版同一套设计，随 App 打包，按 JIS X 0208 字表裁剪）。
   - 其他字体：打开系统的 UIFontPickerViewController，列表由设备给，不写死；选中的字体管拉丁字母，它没有的中文、日文字按语言用系统字补。
3. **按语言标字形。** 每段按文字判断语言：有假名就是日文；只有汉字时跟前后段，没有前后段时按 iPhone“首选语言”的先后。排版语言跟着这个判断走，不再固定成英文。
4. **字号是相对系统的分档滑杆。** 8 档：比系统小 3 档到大 4 档，默认在“和系统一样”。聊天用系统字号加上这几档后的动态字体大小，最大到系统最大的辅助字号。系统字号改了，聊天照样跟着变，所以前提 3 的门槛不变照样成立。
5. **滑杆样子照 iPhone“文字大小”页。** 两端小 A、大 A；刻度画在轨道上，1 点宽、8 点高的细线；默认那档的刻度颜色深一点，不加长、不在下面另加一排字。每换一档用系统的选档震动轻震一下，回到默认档震得重一点；走项目的震动封装，跟着“震动”设置开关。
6. **范围。** 她的回答、你发的气泡、输入框一起换；设置页等其他界面仍是系统字。选择存在 `AppearancePreferences`，iPhone 和 Mac App 各自存。
7. **规范和检查一起改。** `docs/ui-ux-design-guide.md` 第 56 条改成本决定；`npm run check:apple-design` 的自定义字体放行从 `AnswerFont.swift` 一个文件改成聊天字体这一处。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | 入口是个性化页的“聊天文字”一行（`clients/apple/Sources/HimawariManage/Settings/AppearancePages.swift` 的 `ChatTextPage`）；`clients/apple/App/UITests/SettingsPagesTests.swift`「testEverySettingsPageScrollsToItsLastLineAtTheLargestTextSizePart5」；`clients/apple/Tests/HimawariManageTests/AppearancePreferencesTests.swift`「testChatTextDefaultsToTheSystemFontAtTheSystemSize」 | |
| 2 | 已做 | `clients/apple/Tests/HimawariChatTests/ChatFontTests.swift`「theDefaultIsTheSystemFontInEveryLanguage」；`clients/apple/Tests/HimawariChatTests/ChatFontTests.swift`「serifUsesNewYorkAndTheBundledSerifForEachLanguage」；`clients/apple/Tests/HimawariChatTests/ChatFontTests.swift`「anInstalledFamilyDrawsLatinAndTheSystemFillsInChineseAndJapanese」 | |
| 3 | 已做 | `clients/apple/Tests/HimawariChatTests/ChatFontTests.swift`「theSystemFontDrawsJapaneseKanjiWithAJapaneseFontAndChineseWithAChineseFont」 | |
| 4 | 已做 | `clients/apple/Tests/HimawariManageTests/AppearancePreferencesTests.swift`「testChatTextChoicesPersistAndStepsStayInRange」；`clients/apple/Tests/HimawariManageTests/AppearancePreferencesTests.swift`「testChatTextDefaultsToTheSystemFontAtTheSystemSize」；`clients/apple/App/UITests/ChatComposerTests.swift`「testEveryLineOfTheChatGrowsWithTheTextSize」 | |
| 5 | 已做 | `clients/apple/Tests/HimawariCoreTests/HapticPolicyTests.swift`「theTextSizeSliderTicksOnEachStepAndKnocksHarderOnTheDefault」 | |
| 6 | 已做 | `clients/apple/App/UITests/ChatMessageMenuTests.swift`「testALiftedMessageKeepsTheChatFontAndSizeYouChose」；`clients/apple/Tests/HimawariManageTests/AppearancePreferencesTests.swift`「testChatTextChoicesPersistAndStepsStayInRange」 | |
| 7 | 已做 | `npm run check:apple-design`；`test/tooling/apple-design-check.test.mjs`「lets only the chat font file use the system serif, New York, and still rejects custom fonts there」 | |

<a id="options"></a>

## 放弃的做法

- **另做一套和系统无关的绝对字号。** 系统字号调大时聊天不跟，前提 2 和前提 3 的门槛都会失败，有视力需要的人也得在两处调。
- **只让用户去系统设置里“按 App 调字号”。** 要离开 App、点四五层，Andy 反感多余点击。
- **把设备上全部字体列成平铺清单。** 上百个字体大多没有中文日文字形，交给系统选择器，主列表只放三语都配好的两种。
- **刻度另起一排画在滑杆下面（原型第 3 版）。** Andy：“苹果是这么设计的吗？”苹果把刻度画在轨道上。

<a id="consequences"></a>

## 后果

- 默认字体从衬线换成系统字，改了 2026-11-27 定的“回答用衬线”；衬线留作可选。
- App 多打包一份思源宋体日文版，体积会增加，编码时量出实际大小写进 PR。
- 新增测试：字号偏移后系统字号再变大，聊天每行仍放大（沿用前提 3 的量法）；日文段落用日文字形（截图比对一个中日同形字）；滑杆每档触发一次选档震动、回默认档触发重的那种；反向：在设置页之外的界面字体不变。
