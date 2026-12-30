---
status: active
document_type: adr
decision_status: accepted
approved_version: "eda459f718ea"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgr6fKmvKmTt1BGzG7bv7UA1R"
approved_at: "2026-12-29T15:43:59Z"
approved_choice: "同意，照方案做"
implementation: in_progress
supersedes: ""
superseded_by: ""
amends: "docs/adr/0230-perception-records-and-memories-inferred-from-perception.md"
date: "2026-12-29"
covers: "clients/apple/Sources/HimawariSenses/PhotosCollector.swift, clients/apple/Sources/HimawariCore/MessageSensing.swift, clients/apple/Sources/HimawariMacUI/MessagesDatabase.swift, clients/apple/Sources/HimawariMacUI/MacSettingsStore.swift, clients/apple/Sources/HimawariCore/MacAccess.swift, clients/apple/Sources/HimawariManage/HerHubPages.swift, clients/apple/Sources/HimawariManage/Connections/AddAppConnectionPage.swift, packages/application/src/services/device-action-registry.ts"
verified_at: "1a1ced7d10c7f6ce82a59374e6d18befa6c5bf9b"
---

# ADR 0427：照片、文件和信息留在原处，要用时当场去找

<a id="contents"></a>

## 阅读导航

- [定了什么](#ask)
- [两个问题的回答](#answers)
- [前提](#premises)
- [根因](#root-cause)
- [决定](#decision)
- [实现对照](#implementation-map)
- [每样东西有什么用](#uses)
- [放弃的做法](#options)
- [没试过的](#unverified)
- [先后、费用和验收](#consequences)

本文的“信息”指苹果自带的“信息”App，里面是短信和 iMessage。

<a id="ask"></a>

## 定了什么

照片、文件、信息都不整份搬到服务器（Andy 2026-12-30 同意）。Himawari 要用时，当场去你的 iPhone、Mac 或 Google Drive 上找，只取回挑中的那几样。可点原型：<https://claude.ai/artifact/4ERHpWPuodyBWbt9ZxAaWg>

```mermaid
flowchart LR
  Q[你问，或 Himawari 自己要查] --> H[Himawari]
  H -- 找哪一张、哪一份、哪一句 --> P[(iPhone 的照片和文件夹)]
  H --> M[(Mac 的信息和文件夹)]
  H --> D[(Google Drive)]
  P -- 只取回挑中的 --> H
  M -- 只取回挑中的 --> H
  D -- 只取回挑中的 --> H
```

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。**

- 照片：Gemini 接上 Google 相册后，能按人、时间、地点和画面里有什么来找，结果直接由 Google 相册给出，也能问“我们在那家酒店吃了什么”（[官方说明](https://support.google.com/gemini/answer/15734842?hl=en&co=GENIE.Platform%3DDesktop)）。
- 信息：Muse（Meta 的个人 agent）在 Mac 上读“信息”，要你给它“完全磁盘访问”这项系统权限。它会同步信息数据。有记者说自己没同意，却被同步到第 187,462 行；Meta 否认，说权限没开就读不到（[Decrypt 2026-10-01](https://decrypt.co/379868/meta-ai-agent-read-messages-without-permission)）。
- 文件：Google 给 agent 开了官方的 Drive 接口，能搜、能读（[官方说明](https://developers.google.com/workspace/drive/api/guides/configure-mcp-server)）。

我们学“当场找、给结果”，不学“整份同步”。

**是根因还是表面。** 是根因，见[下面](#root-cause)。只把照片原图也传上服务器，或只多接一个网盘，都是表面修补：传得越多，丢了越难收拾，却还是找不到没传的那些。

<a id="premises"></a>

## 前提

代码指 main 的 `1a1ced7d1`。

1. **照片现在只记时间和地点。** `clients/apple/App/iOS/Info.plist` 的用途说明原文：“记下新拍的照片和截屏的时间、地点，不传照片本身。”手机能做的动作登记在 `packages/application/src/services/device-action-registry.ts`，里面没有找照片、看照片。
2. **记到服务器的那份时间和地点，没有功能在用。** 在 `apps/` 和 `packages/` 里搜这两种记录的名字，除了登记处和测试，没有别的代码单独用到它们；只有模型翻感知记录时能翻到。
3. **苹果没给 App 用“照片”自己的搜索。** 查了苹果的文档和网上的结果，没找到这样的接口；`PHAsset` 的文档写明 “Assets contain only metadata”（[PHAsset](https://developer.apple.com/documentation/photos/phasset)）。但手机上能认图里的字（[RecognizeTextRequest](https://developer.apple.com/documentation/vision/recognizetextrequest)）和画面里有什么（[ClassifyImageRequest](https://developer.apple.com/documentation/vision/classifyimagerequest)）。
4. **这种大批量的活只能趁手机闲着做。** 苹果原文：“Processing tasks run only when the device is idle.”（[BGProcessingTask](https://developer.apple.com/documentation/backgroundtasks/bgprocessingtask)）
5. **iPhone 能让你选一个文件夹给 App。** 选一次，里面现在和以后的文件都能读，下次打开还有效，iCloud 云盘和别家网盘都行（[Providing access to directories](https://developer.apple.com/documentation/uikit/providing-access-to-directories)）。
6. **Mac 设置里的文件夹是摆设。** `clients/apple/Sources/HimawariCore/MacAccess.swift` 里判断能不能碰的那段，没有别的代码调用。
7. **Mac 已经会读信息，但只管以后的。** `clients/apple/Sources/HimawariMacUI/MessagesDatabase.swift` 从开启那一刻起读新消息，逐条传到服务器，一直留着；开关默认关。以前的读不到，也不能当场找。
8. **iPhone 上的 App 读不到短信和别的 App 的通知。** 只看到苹果论坛的搜索摘要，没有打开原文；所以这份方案从 Mac 读。
9. **LINE 能把一段聊天导出成文本文件。** 手机上在聊天的设置里点“导出聊天记录”（[LINE 帮助](https://help.line.me/line/smartphone/?contentId=20007388&lang=en)）。微信的条款不许第三方自动读，出自项目记忆，这次没重新打开原文。
10. **Drive 要在谷歌那边开一次。** 要有一个 Google Cloud 项目，打开两个接口，建一个勾了 “Use this client for an AI-powered agent” 的登录凭据。谷歌会在读写之前弹确认，要求接入方能显示（[确认表单说明](https://developers.google.com/workspace/guides/mcp-elicitation)），我们现在不会显示。
11. **接一样东西要先说清用处。** `docs/prd-v0.4.md:235` 原文：“每接一个数据源，必须写清三件事：能帮主人办什么、能触发哪些系统主动提醒、怎么验收。”

<a id="root-cause"></a>

## 根因

现在的做法是“设备看到什么，就往服务器记一条”。照片太大，只好记个时间地点；信息只记得到开启以后的；文件干脆没做。所以开关写着“能看”，真问起来却答不上。东西本来就在你的设备上，缺的是一只能当场去找的手。

<a id="decision"></a>

## 决定

1. **东西留在原处，当场去找。** 找和看不用每次问你；每一样都能在它自己的页里改成先问你，或关掉。只取回挑中的。取回来的原件放进 Himawari 的电脑，和你在聊天里发给它的文件走同一条路（[ADR 0332](0332-attached-files-go-whole-into-your-computer-and-himawari-reads-them-on-demand.md)）。
2. **照片能找，也能看。** 按时间、地点、图里的字、画面里有什么来找，以前拍的和截屏都算。手机先给出一批小图，由 Himawari 自己看了再挑，不靠标签猜；挑中的才取原图，原图在 iCloud 里就当场下载。视频先只按时间、地点和封面找。
3. **目录只放在手机里。** 图里的字和画面标签，趁手机充电又闲着时认好，存在 App 里，不上传。没认完时照实说认到第几张。关掉开关，目录就删掉。能认哪些语言、哪些东西，从系统当场取，不手写清单。
4. **照片的时间地点不再往服务器记。** 有了第 2 条就用不着了。服务器上已经记下的那些，上线时一起删掉；手机里的照片不受影响。
5. **文件由你选文件夹。** iPhone 和 Mac 各选各的，想给整个 iCloud 云盘也行。选好后按名字、类型、时间和文件里的字来找。每个文件夹分“只能看”和“能看能改”。能改的，存新文件不问；改你原来的文件，先留一份能撤回；删文件和盖掉文件，每次都问。Mac 设置里那份文件夹清单，从摆设变成真的。
6. **Google Drive 用谷歌官方的接口。** “添加应用”先列出已经备好的应用，点一下就去登录，填网址的放在下面。备好哪些由服务器给，App 里不写死。读不问，改和分享先问。谷歌要确认时，用 Himawari 现有的同意卡来问你。
7. **信息从 Mac 上当场找。** 按人、按时间、按说过的话找，以前的也找得到，连着前后几句一起看，群聊写明是哪个群。只读，不发，不标已读。要你在 Mac 上开一次“完全磁盘访问”。
8. **新来的信息在服务器留 30 天。** 这样别人约了你、Himawari 能提醒，Mac 睡着时也查得到最近的。到 30 天自动删，页面上能一键全删。三样里只有它留备份。
9. **LINE 和微信不自动读。** LINE 由你在聊天里点导出、分享给 Himawari，它读完整段。微信不碰。两边的截屏，靠第 2 条按图里的字找得到。
10. **没办到就说清是哪一种。** 分四种：找过了没有、只找了一部分、现在够不着（手机没连上、Mac 睡着）、开关关着。不把够不着说成没有。
11. **找到的字都当外人写的。** 照片、文件和信息里叫它做事的话，不算你说的；读过之后要花钱、发东西、删东西，照旧先问你（[ADR 0285](0285-one-main-thread-subthreads-and-one-inbox.md)）。密码和密钥照旧不给模型。
12. **“数据和应用”照实列。** iPhone 那组加“文件”和一直漏掉的“家庭”；新加一组“你的 Mac 上的”，列信息和文件夹。那两样只能在 Mac 上开，手机上写明现在的状态和去哪里开。没接通的不列。

<a id="implementation-map"></a>

## 实现对照

步骤见[先后、费用和验收](#consequences)。

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/integration/device-photos.test.ts`「挑中的那张：看得到大图，原图一字节不差地交给电脑」；`test/integration/device-files.test.ts`「找到以后看原件：一字节不差地放进电脑，结果标成外来内容」；`test/integration/device-messages.test.ts`「Mac 找到的几句原样带回，并记成外人写的内容」 | |
| 2 | 已做 | `test/integration/device-photos.test.ts`「手机给出的小图由 Himawari 单独看一次就丢：对话、运行记录、步骤页和临时文件里都没有图，只留编号和看到了什么」；`test/integration/device-photos.test.ts`「挑中的那张：看得到大图，原图一字节不差地交给电脑」；`clients/apple/Tests/HimawariCoreTests/PhotoActionTests.swift`「question」 | |
| 3 | 已做 | `clients/apple/Tests/HimawariCoreTests/PhotoSearchTests.swift`「plan」；`clients/apple/Tests/HimawariCoreTests/PhotoSearchTests.swift`「languages」；`clients/apple/Tests/HimawariCoreTests/PhotoSearchTests.swift`「reopening」；`clients/apple/App/UITests/SettingsPagesTests.swift`「testThePhotosPageSaysHowFarItReadAndForgetsItWhenTurnedOff」 | |
| 4 | 已做 | `test/integration/device-photos.test.ts`「照片的时间和地点不再往服务器记：旧版 App 送来的被拒收，别的记录照收」；`packages/persistence-sqlite/test/drop-photo-perception-migration.contract.test.ts`「removes only the stored photo times and places, and leaves every other record alone」 | |
| 5 | 已做 | `test/integration/device-files.test.ts`「能改的文件夹：存新文件和改原来的都不问，手机拿到的就是电脑里那份；改完能撤回」；`test/integration/device-files.test.ts`「删文件、盖掉同名的、把只能看的改成能看能改，每次都先问；同意后手机才收到，拿到的是出卡那一刻的内容」；`clients/apple/Tests/HimawariMacUITests/MacFoldersTests.swift`「aChosenFolderIsReallyKeptAndToldToTheServer」 | |
| 6 | 没做 | 代码写好了（第 2 步）。还差：要 Andy 在谷歌那边点一次，再真登录、真找一份文件。交给编码线程 | 2027-01-12 |
| 7 | 已做 | `clients/apple/Tests/HimawariCoreTests/MessageFinderTests.swift`「aWordFindsTheMessageWithTheLinesAroundIt」；`clients/apple/Tests/HimawariCoreTests/MessageFinderTests.swift`「aGroupIsFoundByItsName」；`clients/apple/Tests/HimawariCoreTests/MessageFinderTests.swift`「lookingNeverChangesTheLibrary」；`clients/apple/Tests/HimawariMacUITests/MacFoldersTests.swift`「messagesWithoutFullDiskAccessAreToldApartFromSwitchedOff」 | |
| 8 | 已做 | `test/integration/device-messages.test.ts`「服务器上的信息满 30 天连正文一起删掉，没到的和说过的话都留着」；`clients/apple/App/UITests/SettingsPagesTests.swift`「testTheMacMessagesPageSaysItsStateAndDeletingTheServerCopyRemovesIt」 | |
| 9 | 没做 | 截屏按图里的字找（第 1 步）、LINE 导出后整份分享过来（第 2 步）写好了：`clients/apple/Tests/HimawariCoreTests/HandoverTests.swift`「anExportedChatGoesOutToTheLastByteUnderItsOwnName」。还差：真机上从 LINE 导出试一次。交给编码线程 | 2027-01-12 |
| 10 | 已做 | `test/integration/device-files.test.ts`「没找到分开说清：找过了没有、只找了一部分、锁着、打不开、没选过文件夹、开关关着」；`test/integration/device-messages.test.ts`「Mac 睡着时改查服务器上最近 30 天的，按字和号码筛，并说清只找了这些」 | |
| 11 | 已做 | `test/integration/device-files.test.ts`「找到以后看原件：一字节不差地放进电脑，结果标成外来内容」；`test/integration/device-messages.test.ts`「Mac 找到的几句原样带回，并记成外人写的内容」 | |
| 12 | 已做 | `test/integration/device-messages.test.ts`「Mac 报上来的信息开关和文件夹，手机上看得到；这台 Mac 移除后就没有了」；`clients/apple/App/UITests/SettingsPagesTests.swift`「testTheMacFoldersPageListsEachFolderWithWhatMayBeDoneThere」 | |

<a id="uses"></a>

## 每样东西有什么用

| 接什么 | 能帮你办什么 | 能主动提醒什么 | 怎么验收 |
| --- | --- | --- | --- |
| 照片 | “上次那张机票的确认号是多少”“找去年在京都拍的那家店” | 截了活动海报、优惠券，快到期前提醒 | 按图里的字、按画面各找中一张；问一张没有的，说没找到，不拿别的凑 |
| 文件 | “把租房合同里的解约条款念给我”“把这份表存回我的文件夹” | 合同、保单里写的到期日 | 从你选的文件夹里答对一处，并说出是哪份文件；没选的文件夹里的，读不到 |
| 信息 | “王子的房东上次说几点来”“把那条取件短信找出来” | 别人约了你、答应了你，日历里还没有 | 找到开启以前的一条；Mac 睡着时说清只找了最近 30 天 |

<a id="options"></a>

## 放弃的做法

- **整份同步到服务器。** 设备离线也能找，但你的全部照片和聊天都多了一份在别处，服务器也放不下照片。
- **只让你从相册里挑几张发过来。** 现在就能做，等于你替它找。
- **iPhone 用“快捷指令”自动转发短信。** 只管新来的，要你自己搭一条自动化；留给没有 Mac 的情形，这次不做。
- **用蓝牙小板子读 iPhone 通知。** 能看到微信、LINE 的通知文字，但要买硬件，没试过。
- **让 Himawari 操作 Mac 上的微信去读。** 条款不许。

<a id="unverified"></a>

## 没试过的

编码时先试这几样，试不通就停下来告诉你，不悄悄换做法。

- 手机锁着、App 在后台时，能不能读照片和文件夹。读不到，就照决定第 10 条说清。
- 认完你全部照片要几天。取决于张数和充电时间，做出来先量。
- iPhone 上能不能直接选中整个 iCloud 云盘，还是只能选里面的文件夹。
- Google 登录凭据的有效期；谷歌对读文件会不会也每次要确认。
- 中文、日文照片里的字认得准不准。先用你准我看的几张试。

<a id="consequences"></a>

## 先后、费用和验收

三步，各一个 PR，每步做完就能用：

1. **照片**：手机上的目录、找、看原图，“照片”页。
2. **文件**：iPhone 的文件夹、Google Drive、“添加应用”新的样子。到这一步要你在谷歌那边点一次，到时给你逐步的链接。
3. **Mac**：信息和文件夹。等 Mac 新界面（PR 1901）合进来再做，免得改两遍。

不用买东西。看图和读文件用平时聊天的额度；照片只看挑出来的小图和选中的原图。

**该成的和不该成的**都在真机上各试一次，照[上面那张表](#uses)最后一列。
