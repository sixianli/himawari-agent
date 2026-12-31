---
status: active
document_type: adr
decision_status: accepted
approved_version: "b7abbd363f19"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrJKFqwB9sQhK11YSed5L75r"
approved_at: "2026-12-31T01:19:36Z"
approved_choice: "同意，照方案拆"
implementation: in_progress
supersedes: ""
superseded_by: ""
amends: ""
date: "2026-12-31"
covers: "clients/apple/Sources/HimawariCore/ChatOutline.swift, clients/apple/Sources/HimawariChat/ChatView.swift, clients/apple/Sources/HimawariChat/ChatPagePart.swift, clients/apple/Sources/HimawariChat/ChatTranscript.swift, clients/apple/Sources/HimawariChat/ChatStore.swift, clients/apple/Sources/HimawariChat/TranscriptCollection.swift"
verified_at: 9604e8fb453b06aeef5bf4befbaec99c67d06fa4
---

# ADR 0438：聊天页只重画变了的那一块

<a id="ask"></a>

## 要定什么

**聊天页要不要拆成几块，每块只在自己的内容变了时才重画。推荐要。** 样子和操作都不变，变的是滑动时少顿。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。** ChatGPT 和 Claude 的 iPhone App 内部怎么画，两家都没有公开，这次没查到，不猜。苹果公开教的就是这个做法：每块界面只依赖自己的那份数据（前提 5）。用户看到的应该是：后台再忙，手指滑动也不受影响。

**根因还是表面。** 是根因。现在聊天页是一整块，头像、输入框、消息列表、浏览器画面的数据都由它一起读，任何一样变了，这一整块就重算，再带着没变的部分一起更新。拆开以后，没变的部分不会被叫起来。

<a id="premises"></a>

## 前提

1. 真机（TestFlight 539、540，只读运维 developer-numbers 运行 52866754511）：聊天页晚 20 毫秒以上的帧有 33 次，其中 14 次带着整页重算的记号，晚 21～94 毫秒，主线程（负责画界面、接手指的那条执行线）真在忙 26～101 毫秒。
2. 模拟器实验（[运行 52868849670](https://github.com/sixianli/himawari-agent/actions/runs/52868849670)，场景在 `clients/apple/Sources/HimawariChat/DemoFeed.swift`）：停在旧消息处，每种内容改 40 次、跑 3 遍，画面上看得见的消息一个字都没变。每次改动占用主线程的中位数：

   | 来了什么 | 每次占用 | 40 次里整页重算 |
   | --- | --- | --- |
   | 什么都没来（对照） | 0.1 毫秒 | 0 |
   | 回答多几个字 | 6 毫秒 | 1 |
   | 后台任务变了 | 9 毫秒 | 20 |
   | 只让整页重算（对照） | 16 毫秒 | 40 |
   | **别的对话有更新** | 20 毫秒 | 40 |
   | 当前回答进度变了 | 26 毫秒 | 40 |
   | 当前回答多一步 | 43 毫秒 | 40 |

   iPhone 一帧只有 8～17 毫秒。所以原来的猜测只对了一半：多几个字不会重算整页，多一步、进度、后台任务、别的对话都会。
   更正（12-31 12:20 JST）：“进度变了”和“多一步”两行量的时候，场景没有模拟手指按下，列表以为你还在跟最新，所以这两行其实停在最新处，画面上的步骤行在变，毫秒数里包含了它。整页重算的次数不受影响，结论不变；场景已改成先模拟手指停住，并检查停的位置没被移动。
3. 边滑边改进度时（同一次运行，每遍滑约 23 秒），晚的帧从 4～62 次变成 84～112 次，三遍都是这个方向；边滑边多几个字是 19～41 次，和不改时差不多。
4. 整页重算那一步本身只有约 1 毫秒，其余花在它带起来的界面更新和消息列表上：别的对话有更新时，一行都没变，列表仍被重排，约 5～6 毫秒；`clients/apple/Sources/HimawariChat/ChatStore.swift` 的 `details` 是一张装着所有对话的表，表里任何一个对话变了，读过它的界面都会被叫起来。
5. 苹果 WWDC25《Optimize SwiftUI performance with Instruments》原话：“So instead of each view being dependent on the full array of favorites, each view only depends directly on its own landmark’s view model.”（<https://developer.apple.com/videos/play/wwdc2025/306/>）

模拟器的毫秒数不能当成真机的毫秒数，只用来比谁多谁少、数次数。

<a id="decisions"></a>

## 决定

1. **聊天页外壳不读聊天数据。** 头像、待确认的操作、输入框、空聊天提示、浏览器画面、各种“变了就做某事”的监听，各自成一块，各读各的；外壳重算时，内容没变的块不跟着重算。
2. **每个对话的数据分开通知。** 别的对话有更新，不惊动正在看的这个。
3. **消息列表只动真正变了的行。** 一行都没变就完全不碰列表；你停在旧消息处时，屏幕外的变化先记着，滑近或跳到最新之前补上。
4. **样子和操作不变。** 改前改后逐页比截图，手机和 Mac 都比。
5. **用次数把关，不用毫秒。** 滑动测试里固定要求：别的对话有更新时，整页重算 0 次、列表更新 0 次；多一步、进度、后台任务时，整页重算 0 次。超过就报红。
6. **真机上再看一次。** 新包用满一天后读真机记录，带整页重算记号的晚帧要从 14 次变成 0 次；没做到就继续查，不算完成。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | 合并后的滑动测速拦：外壳重算时各块 0 次、来新内容时外壳 0 次，`test/tooling/iphone-suite.test.mjs`「滚动测速仍然挡住数得清的次数，时间类数字只在有对照时比（PR 1187 的病根）」 | |
| 2 | 已做 | `clients/apple/Tests/HimawariChatTests/ObservedByKeyTests.swift`「nothingAboutAnotherChatWakesTheOneBeingRead」；`clients/apple/Tests/HimawariChatTests/ObservedByKeyTests.swift`「whatTheChatShowsStillWakesIt」 | |
| 3 | 已做 | `clients/apple/Tests/HimawariChatTests/TranscriptWaitingTests.swift`「theSameRowsHaveNoDifference」；`clients/apple/Tests/HimawariChatTests/TranscriptWaitingTests.swift`「onlyWhatIsBelowTheRowsNearTheScreenWaits」 | |
| 4 | 已做 | 手机和 Mac 的截图合并前逐张比过，Mac 是[运行 52928004834](https://github.com/sixianli/himawari-agent/actions/runs/52928004834)，手机是[运行 52935032524](https://github.com/sixianli/himawari-agent/actions/runs/52935032524)；截图等静止的头像画完再拍，`clients/apple/Tests/HimawariChatTests/AvatarTests.swift`「drawingStopsOnlyAfterTheStillFrameIsOnScreen」 | |
| 5 | 已做 | 上限写在 `scripts/ci/iphone-suite.mjs`，`test/tooling/iphone-suite.test.mjs`「滚动测速仍然挡住数得清的次数，时间类数字只在有对照时比（PR 1187 的病根）」 | |
| 6 | 没做 | 拆块和对话概要都进包、用满一天后，读真机记录里带整页重算（chat-view）和各块重算（chat-part）记号的晚帧。体验审核线程做 | 2027-01-14 |

<a id="expected"></a>

## 预期和范围

- 别的对话有更新：20 毫秒降到接近 0。多一步、进度：26～43 毫秒降到约 6 毫秒，和多几个字时一样。这是推算。
- 做完实际量到的（模拟器，停在旧消息处，每场景 3 遍，[运行 52924860961](https://github.com/sixianli/himawari-agent/actions/runs/52924860961)）：多一步 3.9～4.4 毫秒，进度 3.2～4.2 毫秒，后台任务 0.4～0.6 毫秒，整页和各块重算都是 0 次。改场景后、拆块前是 23～38、32～38、9～19 毫秒。真机未验，看决定 6。
- 能去掉的是真机 33 次里的 14 次。剩下 19 次不是这个原因：多数是新消息滑进屏幕时现排版，还有 2 次主线程在等、原因没查到。做完这件接着查。

<a id="options"></a>

## 放弃的做法

- 滑动时先不更新，停下再补：最省事，但滑动时进度会停住，手一松还是要顿一下，只是把顿挪了地方。
- 只给消息列表加一层“没变就别重算”：已经有一层，有的启动里不起作用，而且头像、输入框照样跟着重算。
- 不改：每次约 16 毫秒的白算会一直在，后台活越多顿得越多。

代价：聊天页代码约 2000 行要重新分块，会和同时改聊天页的线程撞车，所以分两个 PR，先做决定 2、3，再做决定 1。
