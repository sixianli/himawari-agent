---
status: active
document_type: adr
decision_status: accepted
approved_version: "53c26a7aff39"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrPTcmAKTt8UfSaXErNqMWyy"
approved_at: "2026-12-18T04:52:35Z"
approved_choice: "同意，照 ADR 和原型做"
supersedes: ""
superseded_by: ""
amends: ""
date: "2026-12-18"
covers: "clients/apple/Sources/HimawariDesign/FileViewer.swift, clients/apple/Sources/HimawariDesign/SystemShare.swift, clients/apple/Sources/HimawariDesign/DocumentPDF.swift, clients/apple/Sources/HimawariDesign/DocumentShare.swift, clients/apple/Sources/HimawariDesign/LocalPageNavigation.swift, clients/apple/Sources/HimawariManage/HerWork/FilesPage.swift, clients/apple/Sources/HimawariCore/FileViewKind.swift"
verified_at: d983b7394ddbe3b8b34cf5085c9b99776e09d8e5
implementation: implemented
---

# ADR 0359：Himawari 写的 Markdown 和网页分享出去时可以选 PDF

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
- [实现说明](#implementation-notes)

可点原型：<https://claude.ai/artifact/YQ4zXJGR4pqaHYbuuTQJom>（页面顶部写着本文“决定”一节的版本号）。

<a id="answers"></a>

## 两个问题的回答

**大厂和苹果怎么做、用户看到什么。** ChatGPT 的 Canvas 从 2025-06 起可以把文稿下载成 PDF、Word 或 Markdown，代码按语言存成对应后缀（OpenAI 在 X 上的公告，转述见 <https://blog.tmcnet.com/blog/rich-tehrani/ai/openai-adds-pdf-word-markdown-export-to-canvas.html>，本文没找到 OpenAI 自己的发布说明页）。苹果 Pages 分享文稿时先选导出成 PDF 还是 Word，再交给别的 App。用户看到的：点分享，先选“PDF”或“原文件”，再出系统分享面板；对方收到 PDF 直接能看。

**是根因还是表面修补。** 是根因。Andy 说分享出去“没法用”，对方手里的 .md、.html 在多数聊天 App 和手机上打不开，问题在于发出去的格式只适合 Himawari 自己看。把“发给人看”的格式变成谁都能打开的 PDF，是从接收方能不能用出发改的；分享面板呈现方式的毛病已由 PR 1421 单独修。

<a id="premises"></a>

## 前提

| 前提 | 来源 | 原话 |
| --- | --- | --- |
| Andy 报分享出去没法用 | 项目线程 2026-12-18 09:49 JST | “himawari 的产出文件进行对外分享给别的 all 时候也没法用，体验极度垃圾！” |
| 打开文件后右上角的分享直接给原文件 | `clients/apple/Sources/HimawariDesign/FileViewer.swift:125` | `ShareLink(item: currentURL) {` |
| App 已能分辨 Markdown 和网页 | `clients/apple/Sources/HimawariCore/FileViewKind.swift:23` | `public var hasSourceToggle: Bool { self == .markdown \|\| self == .html }` |
| 文件页的分享已改成系统呈现 | PR 1421（<https://github.com/sixianli/himawari-agent/pull/1421>） | `SystemShare.present([$0])` |
| 苹果给网页排版打印成分页 PDF 的接口 | <https://developer.apple.com/documentation/uikit/uiprintpagerenderer> | 苹果的 UIPrintPageRenderer（打印分页接口）配合视图的打印排版器按纸张分页 |

<a id="root-cause"></a>

## 根因

Himawari 产出的文稿多是 .md 和 .html，是给 App 自己渲染的源文件。分享时原样交出，接收方的 App 没有渲染器，看到的是打不开的文件或带符号的源码。App 里没有任何“转成别人能看的格式”这一步。

<a id="decision"></a>

## 决定

1. **Markdown 和网页分享前先选格式。** `FileViewKind` 是 `.markdown` 或 `.html` 的文件，打开后右上角的分享和文件页长按、左滑的分享，都先出一个系统菜单（SwiftUI `Menu`）：“PDF（谁收到都能直接打开）”和“原文件（.md / .html）”，选完再出系统分享面板。其他种类（图片、PDF、Word、表格、纯文字、代码）照旧直接分享原文件，不多一步。哪些种类出菜单由 `FileViewKind` 决定，不按后缀名写死名单。
2. **PDF 在手机上生成，和 App 里看到的一样。** 用 App 现在显示这份文件的渲染结果（Markdown 先转成和查看页同样的 HTML，网页直接用），经 苹果的 UIPrintPageRenderer（打印分页接口） 和 视图的打印排版器 按 A4 分页生成 PDF，文件名用原名换成 .pdf，写进临时目录再交给分享面板。生成期间分享钮原地转圈；生成失败在原处说“没能生成 PDF”，并保留“原文件”可选。
3. **Mac 一样。** Mac App 的分享菜单给同样两项，PDF 用 WebKit 的生成 PDF 接口 按页生成。
4. **门槛。** iPhone UI 测试：打开示例 .md 点分享出现“PDF”“原文件”两项，选 PDF 后系统分享面板的标题是 .pdf 文件名；反向：打开示例图片点分享直接出系统分享面板，没有格式菜单。单元测试：示例 Markdown 生成的 PDF 至少 1 页、能被 PDFKit 读出正文里的一句话。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `clients/apple/App/UITests/SettingsPagesTests.swift`「testSharingAMarkdownFileAsksPdfOrOriginalAndPdfReachesTheShareSheet」；`clients/apple/App/UITests/SettingsPagesTests.swift`「testLongPressingAMarkdownRowOffersPdfOrOriginalAndOriginalReachesTheShareSheet」；`clients/apple/Tests/HimawariCoreTests/FileViewKindTests.swift`「onlyMarkdownAndWebPagesAskWhetherToShareAsPdf」 | |
| 2 | 已做 | `clients/apple/Tests/HimawariDesignTests/DocumentPDFTests.swift`「aMarkdownFileBecomesAPdfWhoseTextCanBeRead」；`clients/apple/Tests/HimawariDesignTests/DocumentPDFTests.swift`「markdownTurnsIntoTheSameBlocksTheAppShows」；`clients/apple/Tests/HimawariDesignTests/DocumentPDFTests.swift`「thePdfKeepsTheFileNameWithAPdfExtension」 | |
| 3 | 已做 | 两端共用一份代码，Mac 走 WebKit 的打印接口（`clients/apple/Sources/HimawariDesign/DocumentPDF.swift`）：`clients/apple/Tests/HimawariDesignTests/DocumentPDFTests.swift`「aMarkdownFileBecomesAPdfWhoseTextCanBeRead」；`clients/apple/Tests/HimawariDesignTests/DocumentPDFTests.swift`「choosingTheOriginalOrSharingAnotherKindKeepsTheFile」 | |
| 4 | 已做 | `clients/apple/App/UITests/SettingsPagesTests.swift`「testSharingAMarkdownFileAsksPdfOrOriginalAndPdfReachesTheShareSheet」；`clients/apple/App/UITests/SettingsPagesTests.swift`「testSharingAnImageGoesStraightToTheShareSheetWithoutAskingForPdf」；`clients/apple/Tests/HimawariDesignTests/DocumentPDFTests.swift`「aMarkdownFileBecomesAPdfWhoseTextCanBeRead」 | |

<a id="delivery-order"></a>

## 上线顺序

1. 等 PR 1421 合并（分享面板改成系统呈现）。
2. 一个 PR：格式菜单、PDF 生成、门槛测试，附模拟器正反截图；随每日 TestFlight 出包。不改服务器，不需要迁移。

<a id="options"></a>

## 放弃的做法

- **分享时默认就发 PDF、不问。** 有时要把原文件交给别的工具继续改，少了“原文件”就做不到。
- **同时导出 Word。** 手机上生成 Word 要再带一套排版库；“对方打开看”PDF 已经覆盖。
- **服务器转格式。** 要多一次上传下载，离线时不能用；手机本地已经有渲染结果。
- **分享成链接。** 要把服务器对外开放给不认识的人，涉及权限，另议。

<a id="consequences"></a>

## 后果

- 分享 .md、.html 多一次点选；其他文件不变。
- PDF 排版跟 App 查看页一致，查看页的样式以后改了，PDF 跟着变。

<a id="implementation-notes"></a>

## 实现说明

- 决定第 2 条说“Markdown 先转成和查看页同样的 HTML”，但查看页并不经过 HTML：它用 SwiftUI 直接画 Markdown（`FileViewerPages.swift` 的 `markdownPage` 交给 `FileMarkdownBody`，再交给 `AnswerText`）。所以实现改为用查看页同一个 `AnswerMarkdown` 解析器把 Markdown 转成 HTML，再按 A4 分页打印成 PDF。意图不变：PDF 的内容和结构跟 App 里看到的一致。这条差异在编码时（PR 1424，<https://github.com/sixianli/himawari-agent/pull/1424>）发现，决定一节保持 Andy 同意时的原文。
