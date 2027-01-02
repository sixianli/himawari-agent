---
status: active
document_type: adr
decision_status: accepted
approved_version: "e21211ec28ca"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgr6ojJyLf3pf44UVwEcZCVUN"
approved_at: "2027-01-01T14:28:53Z"
approved_choice: "同意，照方案做"
supersedes: ""
superseded_by: ""
amends: ""
date: "2027-01-01"
covers: "packages/application/src/services/device-action-service.ts, apps/agent-service/src/production-device-late-reads.ts, apps/agent-service/src/production-perception-tools.ts, clients/apple/Sources/HimawariCore/DeviceActions/DeviceActionExecutor.swift, clients/apple/Sources/HimawariManage/DeviceActions/DeviceActionViews.swift"
verified_at: 8935d6bce7bfa13a2e39bb091c909f092ea9cdeb
---

# ADR 0449：缺权限时在聊天里给一张授权卡，点完接着办

**要你定：Himawari 办事时缺一样权限，就在你那句话下面放一张卡；你点一下，出来的是苹果自己的窗口，允许以后它自动把刚才那件事办完。** 文件夹、照片、健康、位置、日历、通讯录、连接应用都是这一张。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。**

- Claude iPhone App：[用到时才在对话里问](https://support.claude.com/en/articles/11869619-use-claude-with-ios-apps)，说明要用来做什么，选项是“Allow once / Always allow / Don't allow”；健康走苹果自己的页面。
- ChatGPT：[对话里会提议连接 Apple Health](https://help.openai.com/en/articles/20001036-health-in-chatgpt)，照着在 App 里点完。
- 苹果：[隐私规范](https://developer.apple.com/design/human-interface-guidelines/privacy)写“wait to request permission until people actually use an app feature that requires access”；自己画的说明上“Include only one button and make it clear that it opens the system alert”。
- 让程序接外部工具的通用规范 MCP：工具发现缺授权，就[返回一个结构化的“要授权”](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation)，App 弹出界面，办好后自动重试原来的请求。

**根因还是表面。** 根因有两个，这份方案都改。一是手机只报“已经允许的”动作，没允许的在服务器看来等于“这台手机不会”，Himawari 连自己有这个本事都不知道。二是缺权限的结果是一句“告诉用户去设置里点”，它照着念；没有东西可弹，也没有“允许以后接着办”。只改这句话，或者只加一个弹卡工具，都留着第一个根因。

<a id="premises"></a>

## 前提

1. 手机只报已允许的：`clients/apple/Sources/HimawariCore/DeviceActions/DeviceActionExecutor.swift` 的 `supported()` 写着 `where await handler.permission.status() == .authorized`。
2. 让你自己去设置的那句是写给模型的：`packages/prompt-catalog/src/perception.ts` 的 `TOOL_RESULT_FILES_NO_FOLDER` 写“告诉用户 iPhone 在“数据和应用 › 文件”里……点“添加文件夹”选一个”。照片、健康、Mac 信息各有一句同类的。
3. 每种权限在 App 里已经有同一套接口：`clients/apple/Sources/HimawariCore/DeviceActions/DeviceActionHandler.swift` 的 `DevicePermission` 有名字、用途、当前状态和“去申请”。状态分没问过、拒绝过、已允许、这台设备没有。文件夹和 Mac 的完全磁盘访问现在永远报“已允许”，要改成照实报。
4. 晚到的结果能自动接回对话：`apps/agent-service/src/production-device-late-reads.ts` 把手机晚回的读取结果送回原来的对话，Himawari 接着答。写入类的动作现在不走这条，要补上。
5. “留一张没有时限的卡、这一轮先结束、你点完再接着办”已经有了：`apps/agent-service/src/production-password-asks.ts` 填密码的卡就是这样。它和登录接手共用 `HandOverCard`，授权卡再用同一张，不画新的。
6. 已经有过一个单独的特例：发信缺 Gmail 权限时，`apps/agent-service/src/production-message-options.ts` 的 `connect_gmail` 在消息下挂一个“授权发邮件”按钮。
7. 拒绝过的权限，苹果不再弹窗，App 只能[打开自己的设置页](https://developer.apple.com/documentation/uikit/uiapplication/opensettingsurlstring)。选文件夹的窗口随时能再开（[选文件夹](https://developer.apple.com/documentation/uikit/providing-access-to-directories)）。
8. 未核实：Mac 上打开“完全磁盘访问”以后，App 要不要重开才生效。编码第一步在 Mac 上试，要重开就由卡片写明并接着办。

<a id="decisions"></a>

## 决定

1. **由程序发现缺什么，不靠 Himawari 记得。** Himawari 照常去做；设备做到那一步发现没有权限，回一个写明“缺哪一样、现在是什么状态”的结果，那件事留着不算失败，程序放出授权卡。卡上的名字、用途和按钮从设备现报的权限来，不写死一份清单；以后多接一种权限，不用再做卡。
2. **Himawari 看得到还没允许的本事。** 设备报的是“会做什么”加“每样现在允许没有”。没允许的照样能用，用到就走第 1 条。
3. **你主动要的时候，走同一张卡。** 加一个很小的动作“请用户给某样权限”，只能填设备现报的那几样；已经允许的告诉它已经有了，文件夹可以再选一个。它不能自己写卡上的字，也不能自己当作已经允许。
4. **卡上只有三样：要什么、用来做什么、一个按钮。** “用来做什么”由程序照正在做的那件事写。按钮写点了会发生的事：“继续”（出系统窗口）、“选文件夹”、“去设置打开”（拒绝过的）、“打开”（App 里自己关掉的）、“连接 Notion”。不写“允许”，不放“取消”：不想给，在系统窗口里点不允许，或者不理它、接着说话。“等你同意的”页里能左滑去掉。
5. **允许没有，以系统为准。** 点完由设备读系统的真实状态。允许了，同一件事自动接着做，答案出现在原来那句话下面，卡收成一行“已允许：日历”。没允许，收成一行“没有允许：日历”，Himawari 换别的办法或照实说，同一件事不再弹。去设置里打开的，回到 App 就自动接着做。
6. **同一样权限最多一张卡；要你同意的事和权限合成一张。** 几件事缺同一样，并进一张，允许后都接着做。改日历这类本来要你同意的，你点“同意”后直接出系统窗口，不再多一张卡。
7. **只在你让它做的事里弹。** 它自己想到的事缺权限，不弹卡、不发通知，那件事不做。你关着“它能替你做的”某一项，也只在你开口要时才给“打开”。
8. **在哪台设备上要，就在哪台设备上点。** 在 Mac 上问、要的是 iPhone 的权限：Mac 上的卡写“在 iPhone 上点一下”，同时提醒 iPhone，点开就是这张卡。在 LINE 里问也一样。
9. **连接应用用同一张卡。** 没连或要重新登录的应用，卡上是“连接 Notion”，点开是它的登录页；连好后 Himawari 接着做。取代现在单独的 `connect_gmail` 按钮。
10. **旧版 App 不发这张卡。** 设备报过“会画授权卡”才发；没报过的照旧用话告诉你去哪里点。

健康有一处做不到：苹果不告诉 App 你拒绝了读哪一项，只告诉 App 问过没有。所以没问过时出卡；问过却读不到，照实说“没有读到，可能是没开这一项”，并给一个打开“健康”的按钮，不说成“你拒绝了”。

<a id="changed-later"></a>

## 后来改了：卡能拒绝，用不着了自己收掉（2027-01-02）

改的是上面第 4 条里“不放‘取消’”那半句。Andy 用了一次以后说：“不应该授权文件夹，所以我也不想授权文件夹。但是呢，这一个等待我输入的这一个就一直存在，角标也一直存在，关也关不掉。”（消息 cmsg_01EE1hey9cboYNfwFnBv5dgr5p7VhA7PoP1KwjCDGNxjGz）

当初的想法错在两处：以为“不理它、接着说话”就够了，而卡没有时限，不理它就永远算一件等你的事；左滑去掉只在任务页有，聊天里没有，也没人告诉你。

1. **卡上两个按钮。** 原来那一个加“先不给”，样子和别的同意卡一样，聊天、任务页、详情页都有；要在别的设备上点的卡，在这台上也能拒绝。左滑去掉不再需要，删了。
2. **用不着了，Himawari 自己收。** 每一轮它都看得到这个对话里还在等的卡和编号；你说了不要，或它换了别的办法、事情已经办好，就用 `approval_withdraw` 收掉，聊天、任务页、角标一起消失，停着等这张卡的那一轮也一起结束。是不是用不着由模型照对话判断，不用词表。同意卡、要权限的卡、连接应用的卡、要密码的卡都一样。
3. **收卡不算你拒绝。** 卡上那件事不做了，但不会再告诉 Himawari“用户没有允许”，以后真要用还能再要。

<a id="implementation"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/integration/device-access-asks.test.ts`「does the same action once it is allowed, days later too, and hands the result back to the conversation」；`clients/apple/App/UITests/EndToEndTests.swift`「testAllowingOnTheAccessCardDoesTheWaitingThingByItselfAndTheNextTimeThereIsNoCard」 | |
| 2 | 已做 | `test/integration/device-access-asks.test.ts`「describes every permission with its state as the device reports it」；`clients/apple/Tests/HimawariCoreTests/DeviceAccessTests.swift`「whatIsNotAllowedYetIsStillSaidToBePossibleTogetherWithItsState」 | |
| 3 | 已做 | `test/integration/device-access-asks.test.ts`「brings up the same card on request, without inventing what it is for」；`clients/apple/Tests/HimawariCoreTests/DeviceAccessTests.swift`「askingForAccessNeedsItOnceAndThenSaysHowItStands」 | |
| 4 | 已做 | `clients/apple/App/UITests/AccessCardSceneTests.swift`「testEachCardSaysWhatItIsForAndItsButtonSaysWhatHappensNext」；“不放取消”已改，能拒绝：`clients/apple/Tests/HimawariManageTests/AccessCardTests.swift`「testACardCanBeRefusedWithoutOpeningTheSystemWindowAndThenLeavesEveryPlaceThatCountsIt」；用不着了自己收：`test/integration/device-access-asks.test.ts`「when Himawari no longer needs the permission, the card goes everywhere, nobody is told the owner refused, and the phone does nothing」 | |
| 5 | 已做 | `clients/apple/Tests/HimawariManageTests/AccessCardTests.swift`「testAllowingInTheSystemWindowAnswersTheCardAndLeavesOneLine」；`clients/apple/App/UITests/EndToEndTests.swift`「testRefusingInTheSystemWindowIsSaidAndTheNextCardLeadsToTheSettingsAndCarriesOnOnceTurnedOn」；`clients/apple/App/UITests/EndToEndTests.swift`「testChoosingAFolderFromTheCardLooksInItAndClosingThePickerKeepsTheCard」 | |
| 6 | 已做 | `test/integration/device-access-asks.test.ts`「puts everything that waits for the same permission on one card and does all of it once allowed」；`test/integration/device-access-asks.test.ts`「[reverse] what needs the owner's yes anyway gets that one card, not a second one to turn it on」 | |
| 7 | 已做 | 自己想到的事不出卡、不通知，那件事不做：`test/integration/device-access-asks.test.ts`「[reverse] something Himawari thought of itself never brings up a card」 | |
| 8 | 已做 | `test/integration/push-channels.test.ts`「[ADR-0449] asked on the Mac for something on the iPhone: the iPhone rings and the Mac in use does not」；`test/integration/push-channels.test.ts`「[ADR-0449] asked from the iPhone for something on the Mac: only that Mac rings, even when nobody used it lately」；`clients/apple/Tests/HimawariManageTests/AccessCardTests.swift`「testAnotherDevicesCardIsNeverAnsweredFromHere」 | |
| 9 | 已做 | 连上以后信自己发出去：`test/integration/mail-send-tool.test.ts`「[ADR-0449] a read-only Gmail grant brings up the connect card, and the letter goes out by itself once it is connected」；`clients/apple/Tests/HimawariManageTests/AccessSignInTests.swift`「testSigningInAnswersTheCardOnlyOnceTheAppIsReallyConnectedAndLeavesOneLine」；不再叫你自己去设置里找：`apps/agent-service/test/prompts-never-send-owner-to-settings.unit.test.ts`「finds no such sentence outside the registered ones」 | |
| 10 | 已做 | 没报过每样权限状态的设备不发卡，照旧用它自己的话：`test/integration/device-access-asks.test.ts`「[reverse] an app that never said it can show the card keeps its own words and gets no card」 | |

<a id="options"></a>

## 放弃的做法

- **只给 Himawari 一个弹卡工具，由它决定什么时候弹。** 它得先知道缺什么，而现在它不知道；忘了弹、弹错、弹完忘了接着办，都会再发生。所以只留作第 3 条那个小入口，卡和后面的步骤全是程序的。
- **每种权限各画一张卡。** 现在 Gmail 就是这样长出来的，下一种又要再做。
- **新装时一次把权限都问完。** 苹果要求用到才问；那时你也不知道给了有什么用。
- **只改那几句话，给一个跳到设置的链接。** 仍要你去找、回来再说一遍。

<a id="delivery-order"></a>

## 先后

1. 服务器：能收“缺哪一样”的结果、留住那件事、出卡、允许后接回对话；旧版 App 行为不变。
2. iPhone 和 Mac App：照实报权限、画卡、出系统窗口、回到 App 自动接着做。等 [PR 2251](https://github.com/sixianli/himawari-agent/pull/2251) 合进 main 再动，改的是同一批文件。
3. 连接应用并进同一张卡，删掉 `connect_gmail`；把“告诉用户去设置”的几句话都换掉，加一道检查：写给模型的结果里不许再出现让用户自己去设置的话，旧版 App 用的那几句登记在册，旧版没人用后删掉。

验收在模拟器上点真的系统窗口：允许、不允许、拒绝过去设置、选文件夹、选了又取消，各一条；反向是已经允许的和它自己想到的事，都不出卡。健康、Mac 完全磁盘访问和锁屏时的表现，模拟器验不全，上线后由程序记下真机结果带回。
