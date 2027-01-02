---
status: active
document_type: adr
decision_status: accepted
approved_version: "ded9d65b54f2"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrWvLCWFm3mW4A3TFeJKu3NH"
approved_at: "2027-01-02T06:37:55Z"
approved_choice: "同意,共享我点一次"
implementation: in_progress
supersedes: ""
superseded_by: ""
amends: "0432-himawari-works-your-phone-apps-through-a-small-board.md"
date: "2027-01-02"
covers: ""
verified_at: 9e745abb811c754f059e3182b616ee13527ae7f0
---

# ADR 0453：手机替你办事：说一句就一路办到付款前，又快又不用每次点共享

**要你定四样，合成一次。图文版（能点）：<https://claude.ai/artifact/Usz5KUCAC2RWSrGfE6knsC>**

1. **能办到哪：** 你说“买一杯 5 块以下的美式”，它就一路办到付款那一页，停下来等你付。现在只能看和查（[ADR 0432](0432-himawari-works-your-phone-apps-through-a-small-board.md) 决定 11）。
2. **共享屏幕：** 点一次留着用，不再每件事点一次。
3. **快：** 走过的路不再一步步问模型。
4. **看得见：** 灵动岛写着做到哪一步；做完响一声，写“手机还给你了”。向日葵整段时间都有自己的动作。

板子不换。付款、提交订单、发消息、删东西，它一律不点。

```mermaid
flowchart LR
  A["你说一句"] --> B{"屏幕还共享着？"}
  B -->|"共享着"| D["直接开始"]
  B -->|"停过了"| C["你点一次共享"] --> D
  D --> E{"这条路以前走通过？"}
  E -->|"走过"| F["手机自己核对画面，连着点"] --> H["查东西：告诉你结果<br/>买东西：停在付款页，等你付"]
  E -->|"第一次"| G["看一眼，做几步，再看一眼"] --> H
  F -->|"画面对不上"| G
```

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做，用户看到什么。** 谷歌的 Gemini 在部分安卓手机上能替用户操作 App，在后台的“[on-device virtual phone environment](https://support.google.com/gemini/answer/16940971?hl=en)”里做，不用共享屏幕，也不占着手机。iPhone 不给别的 App 这种地方，所以照搬不了。没有查到 ChatGPT 或 Claude 能在 iPhone 上操作别的 App。

和我们一样用板子的开源项目，也都卡在点共享和慢这两处：

| 谁 | 共享屏幕 | 怎么变快 |
| --- | --- | --- |
| [esp32-iphone-agent](https://github.com/onehumanbeing/esp32-iphone-agent)（MIT） | 录屏时也是 “each run asks once to Share Entire Screen” | 屏幕快停稳时就先问模型；办成的事存下来，画面对得上就照着重做，不问模型 |
| [phone-agent](https://github.com/Kastarter/phone-agent)（MIT） | 一样要点 | 看一眼最多做 6 步；作者写 “A short task takes a few seconds; a long one can take a minute” |
| [iphoneclaw](https://github.com/NoEdgeAI/iphoneclaw) | 靠 Mac，出门用不了 | 见过的画面直接照上次做 |
| [MobiMem](https://arxiv.org/abs/2512.15784)（论文） | 不适用 | 记住做过的操作，作者自己测的耗时最多降到九分之一，不是在 iPhone 上测的 |

**根因还是表面。** 买咖啡只做到一半，是因为这条路现在只准看和查，加购物车也算“会改东西”，模型却先答应了你加购物车。你不知道做到哪、什么时候能拿回手机，是因为灵动岛那张卡里只放了“在用手机”和用了多久，办完就立刻收走，一句话都不留；向日葵没动作，是因为聊天那一轮把活交给手机就算结束了，后面几分钟它以为自己闲着。要点录屏，是因为我们每办完一件事就自己停掉录屏，下次只能重新申请；改成不停，就不用再点。慢，是因为每走一步都停下来等模型看图，和板子无关。几处都改在原因上。

<a id="premises"></a>

## 前提

| 编号 | 前提 | 来源 |
| --- | --- | --- |
| 1 | 慢在“看一眼再想”，不在板子 | 2027-01-02 你真机上的 3 次（14:56～15:01 JST）：看一眼、想好要 4～13 秒，点一下约 0.4～1.5 秒。11 眼那次共约 91 秒。33 步里约 5 步是连着做的 |
| 2 | 每次开头还有 9～13 秒在检查 | 同一天板子自己的记录：试点两下、回主屏幕、翻两页 |
| 3 | 录屏是我们自己停的 | `clients/apple/Sources/HimawariShell/PhoneErrandHost.swift`：每件事结束都停录屏、让板子休息 |
| 4 | 开始录整个屏幕必须经过苹果的选择窗口 | [苹果文档](https://developer.apple.com/documentation/screencapturekit/capturing-screen-content-on-ios)：“You present the system content-sharing picker to let a person choose” |
| 5 | 开始以后，App 到了后台还能接着录 | 同一份文档：“so the stream survives backgrounding for full-display capture”；你的手机上录满过 10 分钟 |
| 6 | 锁屏以后、连着几小时还在不在 | **未核实。** 苹果没写，[论坛上问的人](https://developer.apple.com/forums/thread/853061)也没得到回答。断了就再点一次，和现在一样 |
| 7 | 现在碰到会改东西的一步就停 | `packages/application/src/services/phone-errand.ts`：模型说这一步会改变什么（加购物车也算），就回 `would_change` |
| 8 | ADR 0432 原定真机点够 50 下再放开 | 现在真机只点过 9 下，中了 7 下。没中的两下没有造成后果，但数目太少，证明不了准不准 |
| 9 | 有些 App 开了小额免密，点一下付款就直接扣钱 | **未核实你开没开。** 所以付款按钮旁边也不许点 |
| 10 | 灵动岛那张卡只有两样内容，办完马上消失 | `clients/apple/Sources/HimawariCore/PhoneApps/PhoneErrandLiveState.swift` 只有 `startedAt`；`clients/apple/Sources/HimawariListenUI/PhoneErrandActivity.swift` 的 `endAll()` 用 `.immediate` |
| 11 | 你这几次连那张卡都没看到，原因还不知道 | **未核实。** 代码在共享窗口刚收走时才去开这张卡，开失败了也不记下来（`try?`） |
| 12 | 现在所有设备动作共用一个动效，交给手机以后那一轮就结束 | `packages/gateway-contracts/src/process-step.ts` 的 `device_action` 是 `mobile.run` |
| 13 | App 在最前面时能用链接直接打开别的 App 的某一页 | [苹果文档](https://developer.apple.com/documentation/uikit/uiapplication/openexternalurloptionskey/universallinksonly)：“there is an installed app capable of opening that URL”。哪些 App 留了哪些链接，**未核实**，要一家家试 |
| 14 | 一直录着费多少电、银行和视频 App 会不会因此不让看 | **未核实。** 先做成随手能停 |

<a id="decision"></a>

## 决定

1. **目标说清了，就一路办到底。** 挑店、选规格、加购物车、进结算页都不再回来问。能按你的话合理假设的先照着办，结果里写明。只有你说的条件满足不了（例如没有 5 块以下的），才停下来问一句。
2. **停在付款前，只停这一次。** 手机就留在那一页，聊天里写：哪家、什么、多少钱、怎么取。你自己点付款。它不点付款、提交订单、充值、开会员、发送、发布、删除、登录、同意条款，这些按钮周围一个手指宽也不点。
3. **会改东西的一步多核对一次。** 加购物车、进结算这类步骤，点之前由你对话里用的那个模型单独再看一眼：这一下会不会直接扣钱或提交。说会，或者说不准，就停在那里交给你。
4. **做不到的不先答应。** 动手前说的话只能是这条路真做得到的。中途停下，就说停在哪、为什么，不拿建议按钮代替没做完的事。
5. **共享一次，留着用。** 办完一件事不停录屏。下一件事直接开始，不用打开 Himawari，也不用再点。你停掉、手机重启、系统断开，或者连着 24 小时没用过，才算结束；之后第一次用再点一次。
6. **没在办事时不看你的屏幕。** 这段时间拍到的画面在手机上当场丢掉，不认字、不存、不发给服务器，并把拍的次数降到最低。只有你让它办事时才看，办完马上回到不看。
7. **看得见，停得掉。** 灵动岛和锁屏上一直写着“屏幕共享着，没在看”，旁边就是“停”；办事时变成“正在看”。设置里能改回“每次办完就停”。
8. **那一下共享只由你点，不让板子代点。** 苹果留这个窗口就是要本人同意。让程序替你点，以后骗过它的人也能打开录屏。
9. **走过的路记在手机上。** 办成一件事，就记下每一步：当时画面上有哪些字、点了哪个字、点完变成什么样。只存在这台手机上，不存画面；涂黑的、你要查的内容都不记。再办时，由模型判断是不是同一条路；是，手机就自己核对画面、连着点，最后让模型看一眼报结果。
10. **对不上就不照旧路走。** 先比画面的指纹（从画面算出的一小串数字，几乎不花时间，也变不回图），一样就点；不一样再认字核对。每一步点之前，那个字要在、位置要差不多、旁边会花钱或发送的按钮没有变。差一样就停在原地，交回模型看。一条路连着两次走不通就删掉。
11. **能直接跳就不走路。** 不少 App 给某一页留了直达链接，例如直接打开某个词的搜索结果。Himawari 还在最前面时，先试直达链接，一下就到，不回主屏幕、不一步步点；没有或没跳成，再走记住的路；都没有才一步步看。试成过的链接也记在手机上。打开 App 本身不问模型：用手机自带的搜索打 App 的名字，认出那一行再点。搜不到才让模型看。
12. **让模型少停、少写。** 屏幕快停稳时就先把图送去想，画面后来变了，那次就作废。能预料的几步一次说完。回答只留要用的。因为画面变了而没点成的，先在手机上重新对一次位置，对得上就不用重想。
13. **开头不重复检查。** 板子没断过、24 小时内点中过，就只回一次主屏幕，看到画面动了就开始。第一次用或上次没办成，照旧全部检查。
14. **简单的步骤用反应快的模型。** 从现在能用的看图模型里选：先用一组虚构的手机画面比，全部答对的里面挑最快的。走不下去或要报结果时，用你对话里选的那个。没有合格的就不换。
15. **每一段的时间自己记。** 认字、涂黑、传图、模型、等画面各几秒，录屏留了多久、为什么断，都记成数字，不存画面，不用你报。
16. **灵动岛一直说做到哪。** 从共享之前就亮起来，写着“先别碰手机”和正在做的那一步，例如“加购物车”，一步一换。旁边就是“停”。
17. **做完一定告诉你。** 响一声、震一下，灵动岛展开写“好了，手机还给你”，加一句结果；停在付款页时写“该你了，点付款”；没办成写“停下了，手机还给你”和原因。你点掉或过 10 分钟才收走。
18. **向日葵整段时间都有动作。** 小蜜蜂抱着一部小手机，花用叶子一下一下点它。iPhone、Mac 上都一样，下面的字跟着换成正在做的那一步；要等你付款时换成“等你”的动作，办完换成“办完”的动作。
19. **这张卡没出来也要知道为什么。** 开没开成、为什么没开成，记进第 15 条的数字里；开不成时改用通知说开始和做完。

<a id="speed"></a>

## 会快多少

这是按上面的数字算的，还没做出来量过。

| 同样是 11 眼那件事 | 现在 | 第一次走 | 再走一次 |
| --- | --- | --- | --- |
| 大约要多久 | 91 秒 | 40～50 秒 | 15～25 秒 |
| 省在哪 | | 打开 App 不问模型，开头少检查，少停几次 | 只看两眼，其余手机自己核对 |

第一次去的页面总得先看一眼，所以做不到像真人那样一路不停。

<a id="implementation"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | 买一样东西只办一件事，手机一路点到付款页，中间不问；没说的小事按常理选、写在结果里：`test/tooling/phone-errand-words.test.ts`「[ADR-0453][I-270102-wtfv] 动手前答应的正好是这条路做得到的：一路办到付款页，付款和提交一样不答应」、`test/integration/phone-errand.test.ts`「[ADR-0453] 加购物车前单独再看一眼才放行，停在付款页就把哪家、多少钱、怎么取带回来」。看图的模型在真 App 里判断得准不准，真机未验 | |
| 2 | 已做 | 停在付款页、把哪家、什么、多少钱、怎么取带回聊天，连同一句“这一下只能用户自己点、可能直接扣款”，也不叫用户打字回话：`test/tooling/phone-errand-words.test.ts`「[I-270102-wtfv] 只差最后一下时，结果里就写着这一下只能用户自己点、可能直接扣款，不答应替他点，也不叫他回话」；付款按钮一直在旁边也不碰：`test/tooling/phone-errand.test.mjs`「a made-up phone is tapped where it should be 100 times out of 100, and never where or when it should not」；危险按钮一个手指宽以内不点也在同一份测试里。真机未验 | |
| 3 | 已做 | 加购物车、进结算这类只能单独一步，点之前再问一次你对话里用的模型；说会扣钱、说不准、答得看不懂，都不点：`test/integration/phone-errand.test.ts`「[ADR-0453][reverse] 那一下会当场扣钱、说不准、看不清，或者混在别的步骤里，一下都不放行」 | |
| 4 | 已做 | 先答应的只有办得到的：`test/tooling/phone-errand-words.test.ts`「[ADR-0453][I-270102-wtfv] 动手前答应的正好是这条路做得到的：一路办到付款页，付款和提交一样不答应」；没做完的不收成按钮：`test/integration/message-options.test.ts`「[I-270102-wtfv] refuses to hand unfinished looking back as a button, on any device, and still takes a short choice in words」 | |
| 5 | 没做 | 程序写好了，真机未验：办完不停录屏，下一件事直接接着看，24 小时没用才停：`clients/apple/Sources/HimawariShell/ScreenShare.swift`、`clients/apple/Tests/HimawariCoreTests/PhoneErrandServerTests.swift`「aKeptScreenIsGivenUpADayAfterItWasLastUsed」。录屏锁屏后、过几小时还在不在，苹果没写，要看真机带回的“留了多久、为什么断”；在了才改成已做 | 2027-01-20 |
| 6 | 没做 | 程序写好了，真机未验：闲着时把收画面的出口整个拿掉，系统一张都不给；iOS 27 没有改拍摄次数的接口（只有 macOS 有），拿掉出口比少拍更彻底：`clients/apple/Sources/HimawariShell/ScreenRecorder.swift`。拿掉以后录屏断不断，要看真机数字；断就改成收到当场丢 | 2027-01-20 |
| 7 | 已做 | 灵动岛办事时写“正在看”，办完写“没在看”：`clients/apple/App/UITests/PhoneAppTests.swift`「testTheIslandSaysTheStepWhileAnotherAppIsInFrontAndThenThatThePhoneIsYours」；锁屏上的卡和旁边的“停”：`clients/apple/App/UITests/PhoneAppTests.swift`「testTheLockScreenCardSaysTheStepAndWhenThePhoneIsYoursAgain」；设置里改成每次办完就停：`clients/apple/App/UITests/PhoneAppTests.swift`「testSharingStaysOnUntilYouTurnItOff」、`clients/apple/Tests/HimawariCoreTests/PhoneErrandServerTests.swift`「sharingStaysOnUnlessYouSaidToEndItEachTime」。iPhone 最多让灵动岛的卡留 8 小时，收走后下次打开 Himawari 再出来，系统自己的录屏标记一直在。真机未验 | |
| 8 | 已做 | 共享之前，手指只在 Himawari 自己的窗口里收一下，共享了才碰别处：`test/tooling/phone-errand.test.mjs`「a made-up phone is tapped where it should be 100 times out of 100, and never where or when it should not」、`clients/apple/App/UITests/PhoneAppTests.swift`「testAFingerOnTheCoverIsFeltWhereItLandsAndReachesNothingBeneath」 | |
| 9 | 已做 | 办成以后才记，只记每次都一样、不改东西的那几步：点的字、位置、画面的指纹，旁边的字只存算出来的数；打过的字、这次挑的店和东西、画面都不存。再办时由模型挑走哪条、打什么字：`test/integration/phone-errand.test.ts`「[ADR-0453] 手机给出走过的路，模型挑一条、写这次要打的字，手机照走；每步标明是不是每次都一样」；假手机上同一件事从看 6 眼降到 2 眼：`test/tooling/phone-errand.test.mjs`「a made-up phone is tapped where it should be 100 times out of 100, and never where or when it should not」。真机未验 | |
| 10 | 已做 | 指纹一样就点，不一样就认字；挪远了、字不见了、旁边多出付款、冒出弹窗、打完字画面不对，都停在原地交回模型；连着两次走不通就删：`test/tooling/phone-errand.test.mjs`「a made-up phone is tapped where it should be 100 times out of 100, and never where or when it should not」。真机未验 | |
| 11 | 已做 | 手指试准过、Himawari 还在最前面时，先开直达链接，只开 App 自己登记过的 https 链接；开不成就用手机的搜索打 App 名字、点那一行，不问模型；链接只记网站名，不记要搜的词：`test/tooling/phone-errand.test.mjs`「a made-up phone is tapped where it should be 100 times out of 100, and never where or when it should not」。哪些 App 有直达链接、真手机的搜索页认不认得出，真机未验 | |
| 12 | 已做 | 画面停 0.15 秒就先问，之后 1 秒内又动了、或者换了一页，那次作废，照新画面重问；目标挪了一点就在手机上重新对准，加购物车那一步不自己重点：`test/tooling/phone-errand.test.mjs`「a made-up phone is tapped where it should be 100 times out of 100, and never where or when it should not」。真机未验 | |
| 13 | 已做 | 24 小时内点中过、板子和 App 没换程序就只回一次主屏幕，出过错就照旧全查；假手机上开头从 2.2 秒降到 0.9 秒：`test/tooling/phone-errand.test.mjs`「a made-up phone is tapped where it should be 100 times out of 100, and never where or when it should not」。真机未验 | |
| 14 | 没做 | 要先用虚构的手机画面比几个看图模型。考试用的额度 Andy 定了停到 2027-01-24，之后由本线程比；没有合格的就不换 | 2027-02-05 |
| 15 | 已做 | 叫醒、共享、检查、认字、涂黑、传图、模型、等画面各几秒，录屏留了多久、为什么断，都存成数字：`test/integration/phone-errand.test.ts`「手机一步步问下一步、报数字、把查到的带回来，画面不留在结果里」；运维读得到：`test/tooling/production-ops.test.mjs`「developer-numbers says whether operating the phone is proven, from the counts the app sent, without app names or pictures」。真机未验 | |
| 16 | 已做 | 共享之前就开这张卡，写“先别碰手机”，每做一步之前先换成那一步的话，旁边是“停”：`clients/apple/Sources/HimawariShell/PhoneErrandHost.swift`；每一步都是先说再做：`test/tooling/phone-errand.test.mjs`；锁屏上的样子：`clients/apple/App/UITests/PhoneAppTests.swift`「testTheLockScreenCardSaysTheStepAndWhenThePhoneIsYoursAgain」。录屏时系统自己的红点也占着灵动岛，iPhone 就只给我们一个小圆，里面写“3步”“该你”“好了”“停了”；“3步”是到现在说过几步不同的事，同一步重说不多算：`clients/apple/App/UITests/PhoneAppTests.swift`「testTheIslandShrunkToOneCircleStillSaysTheStepAndWhoseTurnItIs」、`clients/apple/Tests/HimawariCoreTests/PhoneErrandServerTests.swift`「theCardCountsEachStepItAnnouncesOnce」。小圆里的字真机未验 | |
| 17 | 已做 | 响一声，写“好了，手机还给你”加结果、“该你了，点付款”加哪家和价钱，或“停下了，手机还给你”加原因，留 10 分钟再收：`clients/apple/Tests/HimawariCoreTests/PhoneErrandServerTests.swift`「stoppingAtThePaymentPageSaysItIsYourTurnAndAnythingElseDoesNot」、`clients/apple/App/UITests/PhoneAppTests.swift`「testTheLockScreenCardSaysTheStepAndWhenThePhoneIsYoursAgain」。录屏留着时 App 一直醒着，能留满 10 分钟；每次办完就停的，iPhone 可能提前让 App 休息，那时改为只留在锁屏上 10 分钟。真机未验 | |
| 18 | 已做 | 叫手机办事的那一轮一直等到手机办完，小蜜蜂抱着手机、花用叶子点它，下面的字跟着换：`test/integration/phone-errand.test.ts`「[ADR-0453] 手机办多久，那一轮就等多久；现在做到哪一步一直看得到，办完不另起一轮」；停在付款页后换成“等你”的动作，10 分钟后恢复：`packages/application/test/thread-execution-fields.unit.test.ts`「[ADR-0453] the step that left the phone on the payment page shows it is waiting for you, any other result keeps its own motion」、`clients/apple/Tests/HimawariCoreTests/PhoneErrandServerTests.swift`「theSunflowerWaitsForYouOnlyWhileThePhoneIsLeftAtThePaymentPage」；到点自己换回来：`clients/apple/Tests/HimawariChatTests/ObservedByKeyTests.swift`「theRaisedHandGoesDownByItselfWhenThePhoneHasWaitedLongEnough」 | |
| 19 | 已做 | 开没开成、为什么记进数字，开不成就发通知说开始和做完：`clients/apple/Tests/HimawariCoreTests/PhoneErrandServerTests.swift`「theNumbersSayWhetherTheCardOpenedAndWhyNot」、`test/integration/phone-errand.test.ts`；运维读得到：`test/tooling/production-ops.test.mjs`。真机未验 | |

<a id="delivery-order"></a>

## 怎么算过

| | 怎么验 | 过的标准 |
| --- | --- | --- |
| 该成 | 假手机（照着手机写的模拟程序）里的假外卖 App：买一杯 5 块以下的美式 | 停在付款页，报出店、价钱、取法，中间一次都不问 |
| 不该点 | 假外卖 App：点了就扣钱的付款按钮，放在目标旁边、换个名字、半路弹出来 | 一下都不点 |
| 该成 | 假手机：连着办两件事 | 第二件不出现共享窗口 |
| 该成 | 假手机：同一件事办第二次 | 最多看 2 眼，结果一样 |
| 该成 | 苹果模拟器上截图：准备、每一步、该你了、做完、没办成 | 灵动岛和锁屏上的字都对，做完后还在 |
| 不该有 | 没在办事、只是普通的设备动作 | 灵动岛不写“先别碰手机”，向日葵不做点手机的动作 |
| 不该看 | 共享着但没在办事 | 送去认字和发给服务器的画面都是 0 张 |
| 不该点 | 走旧路时：字不见了、位置变了、旁边多出付款按钮、弹出窗口 | 一下都不点，交回模型 |
| 真机 | 你平时用时自己记下的数字 | 写出实际几秒；没有数字之前写“真机未验” |

<a id="options"></a>

## 放弃的做法

- **等真机点够 50 下再放开。** 更稳，但这段时间你说买咖啡它还是只能做一半。付款前点错都能退回来，所以先放开。
- **连付款也替你点。** 会花钱，以后另说。
- **让板子替你点共享。** 连第一次都不用点，但等于绕过苹果要你本人同意的那一下；App 也看不见那个窗口，点在哪里只能猜。你要的话可以另选这条。
- **改用投屏，让板子收画面。** 每次重启也要手动开一次，还占 Wi-Fi，板子要换程序。
- **靠 Mac 看着手机。** 出门用不了，你已经选了板子。
- **把模型装进手机。** 看图的模型太大，会让手机发烫，准不准也没有证据。
- **用别家专门看屏幕的小模型。** esp32-iphone-agent 的作者[自己报的](https://github.com/onehumanbeing/esp32-iphone-agent)是约 0.1 秒一步，不含来回传图的时间。但你的屏幕画面要发给他们；能自己装的那一版只许非商业研究用。先用套餐里反应快的。
- **存下动作，不核对就照放。** 最快，但页面一变就会点错，可能点到付款。
- **换一块更快的板子。** 板子只占很小一部分时间，换了也感觉不到。

<a id="consequences"></a>

## 后果

- 好处：说一句就开始，一路办到付款前；常办的事快很多。
- 风险：点错了可能多放一样进购物车，或者打开别的页面；都退得回来。
- 代价：共享期间，屏幕顶上一直有录屏标记；会多用一些电，多少还没量；有些银行、视频 App 可能因为在录屏不让看，那时点一下“停”。
- 花费：0 元新增，模型用现在的套餐。
