---
status: active
document_type: adr
decision_status: accepted
approved_version: "34bef3c736db"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrMjAcFGsJDshxLdvYDqthjq"
approved_at: "2026-12-29T14:47:23Z"
approved_choice: "同意，点发送就收起"
supersedes: ""
superseded_by: ""
amends: ""
date: "2026-12-18"
covers: "clients/apple/Sources/HimawariShare/**, clients/apple/Sources/HimawariCore/Handover*.swift, clients/apple/App/ShareExtension/**, packages/platform-node/src/device-shares.ts"
verified_at: 629582e79ac5f803956d67a0cb806cbed6e6a83a
implementation: implemented
---

# ADR 0355：分享给 Himawari 的东西一律进主对话，分享面板改成系统发送样式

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

可点原型：<https://claude.ai/artifact/RugNNLCyX3USbxqkFSyWa7>（页面顶部写着本文“决定”一节的版本号）。

<a id="answers"></a>

## 两个问题的回答

**大厂和苹果怎么做、用户看到什么。** 苹果自己的“信息”“邮件”在系统分享面板里打开的都是发送页：顶部左“取消”、右“发送”，正文上方是要发的东西的预览，键盘直接弹出，可以一个字不写就发。这是 iPhone 上直接能看到的系统做法；苹果界面规范的分享一页见 <https://developer.apple.com/design/human-interface-guidelines/activity-views>。ChatGPT、Claude 的 iOS 分享入口这次没有找到一手资料能逐步核对，所以不拿来当依据。用户看到的：截屏 → 分享 → Himawari → 直接点发送钮，截图出现在主对话里，Himawari 看完回话。

**是根因还是表面修补。** 是根因。“没生效”不是网络或偶发问题，而是分享扩展按“写没写字”分两条路：没写字的图片存进一个系统里没有任何代码读的文件夹，没写字的文字和链接记成感知；写了字也是新开一个对话，而 App 只显示主对话。本决定删掉这两条分路，只留“发进主对话”一条，界面和语言问题也改到产生它的那一层。

<a id="premises"></a>

## 前提

| 前提 | 来源 | 原话 |
| --- | --- | --- |
| 没写字时图片走感知素材上传 | `clients/apple/Sources/HimawariCore/Handover.swift:226-227` | `if case let .image(_, mimeType, _) = handover.content { return .media(kind: "image", contentType: mimeType) }` |
| 只有写了字才进对话 | `clients/apple/Sources/HimawariCore/Handover.swift:222-224` | `if handover.request != nil { ... return try conversationPlan(handover, limits: limits) }` |
| 进对话时新开一个对话，不是主对话 | `clients/apple/Sources/HimawariCore/Handover.swift:395` | `let created = try await api.createThread(requestId: handover.threadRequestId, answerLocale: handover.answerLocale)` |
| App 只有一个主对话 | `docs/adr/0285-one-main-thread-subthreads-and-one-inbox.md:38` | “App 和网页只有一个主对话，没有新建对话的入口。” |
| 主对话可以按编号查到 | `clients/apple/Sources/HimawariManage/MainThreadLocator.swift:24` | `let data = try await gateway.read(.threadV3, "thread.main")` |
| 存下的感知素材没人读 | `packages/application/src/ports/perception.ts:969` | 接口 `listMedia(` 在 `packages/` 和 `apps/` 的非测试代码里没有调用方（2026-12-18 grep） |
| 分享面板跟 iPhone 系统语言走 | `clients/apple/Sources/HimawariShare/Strings.swift:6` | `Bundle.module.localizedString(forKey: key, value: nil, table: nil)` |
| 回答语言也按系统语言定 | `clients/apple/Sources/HimawariShare/HandoverSheet.swift:38` | `locale: AnswerLocale = AnswerLocale.matching(preferredLanguages: Locale.preferredLanguages)` |
| 扩展不继承 App 单独设的语言 | Apple 开发者论坛 <https://developer.apple.com/forums/thread/756597> | 苹果工程师回复：小组件和扩展用的是设备语言，不是 App 语言 |
| 一次只能分享一张 | `clients/apple/App/ShareExtension/Info.plist` | `NSExtensionActivationSupportsImageWithMaxCount` 为 `1` |
| 一条消息能带几个附件由服务器给 | `clients/apple/Sources/HimawariCore/Models.swift:46` | `public let perMessage: Int` |
| 生产上分享后没有任何运行 | 生产只读运维 senses，运行 50195779633 | 2026-12-18 09:46 JST 分享之后服务器没有新的运行，最后一轮在 09:44:28 |

<a id="root-cause"></a>

## 根因

1. 分享扩展把“写没写字”当成“要不要 Himawari 管”的开关：没写字就只存下来。存图的那一头从来没接上理解或展示，所以图片进了死胡同，面板却显示“交好了”。
2. 写了字时新开对话，这是 ADR 0285 之前的做法，改成一个主对话时分享扩展没跟着改，所以回复落在 App 看不到的对话里。
3. 面板是自绘的底部卡片，放在系统给扩展的整屏里，上半屏留白；只显示文件名不显示图；键盘要再点才出来；底部还有一句说明。
4. 扩展的文字和回答语言都取系统语言，没有读 App 实际在用的语言。

<a id="decision"></a>

## 决定

1. **只有一条路：发进主对话。** 分享扩展收到的图片、文字、链接、网页，不管写没写字，都作为一条你的消息发进主对话（`thread.main` 查到的那个），图片和文件当附件，写的字当正文，没写就只有附件。Himawari 像收到你在 App 里发的消息一样处理、回话、推送。删掉 `HandoverPlan` 的 `.record` 和 `.media` 两条路、`createThread` 调用和只为它们存在的代码。
2. **系统弹层和系统工具栏。** 面板是系统弹层，顶部用系统工具栏：左边 `.cancellationAction` 位置放 `Button(role: .cancel)`，右边 `.confirmationAction` 位置放 `Button(role: .confirm)`、标签是发送箭头，由系统画成 iOS 26 的玻璃 ✕ 和突出的确认钮，不自绘（苹果文档：<https://developer.apple.com/documentation/swiftui/buttonrole/confirm>、<https://developer.apple.com/documentation/swiftui/toolbaritemplacement/cancellationaction>）。正文先是要发的内容预览（图片显示缩略图，网页和链接显示标题和网址），下面是输入框，面板出现时键盘已弹出，占位字“想让 Himawari 做什么（可以不写）”。发送钮随时可点。删掉“只当资料看”那句说明，这条保护仍由服务器照常执行。
3. **点发送就收起，图在后台传。** 点发送后面板马上收起，不等图片传完。要发的内容先存在这台 iPhone 上，再交给苹果系统的后台上传（`URLSession` 的 background 会话）：面板关了、切到别的 App、锁屏都接着传，没网时等有网再传。每张图一次请求带齐（压缩图、原图、你写的话），服务器收齐后自己把一条消息发进主对话；同一份重复送到只算一次。面板打开时也不等网络：能发几张用上次从服务器记下的数。真没发成（服务器拒收、太大、这台 iPhone 已被移除）用一条系统通知说原因，点开进 App。点发送之前就能判断的问题（太多、入口关了、没登录）照旧留在面板里说。
4. **一次能分享多张。** 系统分享入口放宽到多张；面板里按服务器给的 `perMessage` 判断，超出时说清能发几张，不在客户端写死张数。
5. **语言跟 App 走。** App 启动时把自己实际在用的语言写进和扩展共享的 App Group，扩展的文字从这个语言的资源里取；读不到时才退回系统语言。发进主对话后回答语言照主对话原有设置，不再由扩展另定。
6. **门槛。** iPhone UI 测试覆盖：不写字直接发送后，主对话里出现这条带图的消息；写字发送后正文和图都在；扩展界面语言和 App 设定语言一致。服务器端加一条测试：分享扩展的请求只能落在主对话。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/integration/device-shares.test.ts`「一张截屏一次请求就成一条消息，模型看的图和原件都一字节不差」；`clients/apple/Tests/HimawariCoreTests/HandoverTests.swift`「[I-261224-vj48] a shared link is written in the message」 | |
| 2 | 已做 | `clients/apple/App/UITests/ShareToHimawariTests.swift`「testTheShareSheetShowsThePictureOpensTheKeyboardAndCanSendWithoutWords」 | |
| 3 | 已做 | `clients/apple/Tests/HimawariCoreTests/HandoverTests.swift`「[I-261229-rll1] sending asks the server nothing: the picture is on this phone and with the system when the sheet closes」；`clients/apple/Tests/HimawariCoreTests/HandoverTests.swift`「aBusyServerIsAskedAgainLaterWithAFreshSignatureAndNothingIsLost」；`clients/apple/Tests/HimawariCoreTests/HandoverTests.swift`「aRefusedShareIsToldOnceWithItsReasonAndNotSentAgain」；`test/integration/device-shares.test.ts`「系统原样重发同一个请求、主对话已经往前走了，都不报错也不多发一条」；`clients/apple/App/UITests/EndToEndTests.swift`「testASharedScreenshotLandsInTheMainChatWithOrWithoutWordsAndACancelledOneDoesNot」；打开 App 先显示这台 iPhone 上存着的那份（I-270103-hctg）：`clients/apple/Tests/HimawariChatTests/SharedShowsAtOnceTests.swift`「[I-270103-hctg] a shared picture is in the chat without asking the server, as still being sent」；`clients/apple/Tests/HimawariChatTests/SharedShowsAtOnceTests.swift`「theSharedMessageStaysOneRowWithItsPictureWhenTheServerListsIt」 | |
| 4 | 已做 | `clients/apple/Tests/HimawariCoreTests/HandoverTests.swift`「severalScreenshotsGoInOneMessageEachWithItsOwnUpload」；`clients/apple/App/UITests/ShareToHimawariTests.swift`「testMoreItemsThanTheServerAllowsSaysHowManyAndCannotBeSent」 | |
| 5 | 已做 | `clients/apple/App/UITests/ShareToHimawariTests.swift`「testTheSheetSpeaksTheLanguageTheAppUsesNotTheSystemOne」 | |
| 6 | 已做 | `clients/apple/App/UITests/ShareToHimawariTests.swift`「testTheShareSheetShowsThePictureOpensTheKeyboardAndCanSendWithoutWords」；`test/integration/device-shares.test.ts`「一张截屏一次请求就成一条消息，模型看的图和原件都一字节不差」；`clients/apple/App/UITests/ShareToHimawariTests.swift`「testTheSheetSpeaksTheLanguageTheAppUsesNotTheSystemOne」；`apps/agent-service/test/production-http-composition.unit.test.ts`「[ADR 0355] lands what the share extension sends in the main thread and opens no other thread」 | |

<a id="delivery-order"></a>

## 上线顺序

1. 一个 PR：客户端改发送路径、界面、语言，同时删掉旧分路代码，带上面的测试；改完在 iPhone 模拟器截正反两组图（反向：取消后主对话里没有新消息）。
2. 合并后随每日 TestFlight 出包；不需要改服务器数据，不需要迁移。

<a id="options"></a>

## 放弃的做法

- **等传完再收起面板（本文 2026-12-18 的原做法）。** 2026-12-29 Andy 在三亚分享一张 1.4 MB 的截屏，面板一直转圈：生产记录里消息 22:37:46 才到，截屏是 22:37:08 截的。手机要先后来回十几次（问配置、问主对话、压缩图和原图各自开始、分块、收尾、最后发消息），离东京远时每次来回都要等。
- **面板收起后靠扩展自己剩下的几十秒传完。** 苹果文档写明，扩展报告完成后系统随时可以停掉它，网慢时传不完，要等下次打开 App 才补发。同一页要求耗时的上传用后台会话，扩展停了也不影响：<https://developer.apple.com/library/archive/documentation/General/Conceptual/ExtensibilityPG/ExtensionScenarios.html>。
- **不写字时仍只存不回，但把图交给记忆整理去看。** 截屏分享几乎都是“你看看这个”，存而不回会让人以为没生效，这正是这次的问题。
- **发送后跳进 Himawari App。** 多一次切换，打断正在用的 App；回复已经会推送，想看再点推送。
- **保留新开对话。** 违背 ADR 0285 的单一主对话，App 也看不到。

<a id="consequences"></a>

## 后果

- 每次分享都会让 Himawari 跑一轮，花的是正常对话的模型费用。
- 服务器上“感知素材”里图片那一类不再有分享扩展送来的东西；它本身还有没有别的用处，另由感知相关的工作判断，本决定不动服务器那部分。
- `docs/ui-ux-design-guide.md` 里分享面板测试的描述（“交之前能打字、交过之后不能再改”）随实现一起改成新的流程。
