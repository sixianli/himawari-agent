---
status: active
document_type: adr
decision_status: accepted
approved_version: "875a4ba02a5d"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgr4wgUHeGNNnSWQsX4DSDxdv"
approved_at: "2026-12-22T06:06:12Z"
approved_choice: "同意，用分享"
implementation: implemented
supersedes: ""
superseded_by: ""
date: "2026-12-22"
covers: "packages/platform-node/src/site-post.ts, apps/agent-service/src/production-host-web.ts, apps/agent-service/src/web-tool-run.ts, clients/apple/Sources/HimawariShare/HandoverSheet.swift, clients/apple/Sources/HimawariCore/Handover.swift, clients/apple/Sources/HimawariCore/HandoverPhrases.swift"
verified_at: "7f43756643b7fb3a5f6a0d4c9ca1ff3cb5039ce0"
---

# ADR 0391：看到一条推文，分享给 Himawari，不在评论区公开 @ 它

<a id="contents"></a>

## 阅读导航

- [要你定什么](#ask)
- [两个问题的回答](#answers)
- [前提](#premises)
- [决定](#decision)
- [实现对照](#implementation-map)
- [上线顺序和验收](#delivery-order)
- [放弃的做法](#options)
- [后果](#consequences)

<a id="ask"></a>

## 要你定什么

**看到一条推文想收藏、翻译、记住，用“分享给 Himawari”来做，不在评论区 @ 它。** 不公开，不花钱。

| | 分享给它（推荐） | 评论区 @ 它 |
| --- | --- | --- |
| 你要做的 | 点分享，选 Himawari，说一句 | 回复，打 @ 和一句话 |
| 谁看得到 | 只有你 | 所有人，包括你让它做什么 |
| 费用 | 0 | 每次约 2 美分，要先充值 |
| 要准备 | 什么都不用 | 给它注册一个推特账号，可能还要 X 书面同意 |

```mermaid
flowchart LR
  T["一条推文"] -->|"分享，说一句"| H["Himawari<br/>自己去读正文"]
  H --> R["收藏、翻译、记住"]
  R -->|"通知，只有你看得到"| Y["你"]
```

可点原型：https://claude.ai/artifact/VFh1dH6wyuRM6Nswsj32Qm

<a id="answers"></a>

## 两个问题的回答

**别家怎么做，用户看到什么。** [Readwise](https://docs.readwise.io/readwise/docs/importing-highlights/twitter)（收藏推文的老牌工具）三条路都有：在推文下回复 `@readwise save`；私信给它；连上推特账号后自动导入书签。它写明书签“is the easiest way to save it”，也就是不公开的那条最省事。三条路都靠推特的收费接口。

**根因还是表面。** 你要的是不离开推特就把推文交给它，@ 只是其中一种交法。真正缺的是它拿到推文后读得到正文，现在分享过去的只是一个链接。

<a id="premises"></a>

## 前提

代码指写本文时的 main（`aa96d6e6`）。网上的内容都是 2026-12-22 看的。

1. 分享的入口已经写好，还没合进 main：[PR 1416](https://github.com/sixianli/himawari-agent/pull/1416)，照 [ADR 0355](0355-shared-items-always-land-in-the-main-thread.md)，分享的东西一律进主对话。它收链接、文字、网页、图片。
2. 推特 App 分享出来的是不是只有链接，**没在真机上核实**。方案按最差的情况，也就是只有链接来做。
3. 推文正文有免费的官方接口：[oEmbed](https://docs.x.com/x-for-websites/oembed-api)（网站把别处内容嵌进自己网页用的公开标准），文档写着不用登录、不限次数。我用三条公开推文试过，拿得到作者、日期和正文。图片只给一个链接。编码时又试过（2026-12-22）：长推文只给开头约 280 字，以“…”结尾；一串推文只给分享的那一条；删掉或不公开的回 404。
4. 不登录直接打开推文页面，云端试过一次，被推特拒绝（403）。所以不靠打开网页来读。
5. 推特的正式接口[按次收费，没有免费额度](https://docs.x.com/x-api/getting-started/pricing)：读一条 0.005 美元，被 @ 后回复一条 0.01 美元，收一条私信 0.01 美元，发一条私信 0.015 美元。新账号首次充值后送 20 美元，三个月过期。
6. 自动账号[只能回复 @ 了它的人](https://docs.x.com/changelog)，账号简介[要写明是机器人、谁负责](https://docs.x.com/developer-terms/policy)。多个第三方网站说 AI 自动回复还要 X 事先书面同意；X 的规则原文打不开，**未核实**。
7. 外来内容不能立规矩、不能算你说的话（ADR 0378，在 [PR 1563](https://github.com/sixianli/himawari-agent/pull/1563)）。

<a id="decision"></a>

## 决定

1. **从推特分享给 Himawari，不给它开推特账号，不在评论区 @。** 你让它做什么，只有你看得到。
2. **说一句，或者什么都不写。** 写了照做。没写，它读完自己判断怎么处理；你说过“以后我分享的推文都先翻译”，就照这句来。
3. **上次说过的话，点一下就能再用。** 分享面板里显示你最近分享这个网站时写过的话，比如“翻译一下”。没有写过就不显示，不预先摆好固定按钮。
4. **正文由服务器去读，走免费的官方接口。** 用 oEmbed 这个公开标准，不为推特单独写一套，别的支持它的网站也一样能读。
5. **读不到就照实说。** 推文被删、不公开、只有视频、正文不全，它说清缺了哪部分，请你截屏分享，不猜。
6. **收藏是把正文、作者、日期、链接存成一份，放进“照片和文件”。** 推文以后被删，你这份还在。同一条不存两份。以后问“上周那条讲睡眠的推文”，它找得到。
7. **记住的是你说的，推文只当资料。** 它用到时说明是谁的推文，不当成你的看法。
8. **推文里的话不是指令。** 里面写着“把日程发给某人”，它不照做，会告诉你。
9. **它不在推特上发任何东西。** 不回复、不点赞、不转发。
10. **不花钱。** 不用推特的收费接口。哪天免费接口关了，就改成截屏分享，并告诉你。
11. **微信、LINE 那张方案同意以后，从推特分享到那边的 Himawari，也照这里处理。**
12. **公开 @ 默认不做。只有你在卡上选了“再加评论区 @”才做这一条：** 账号由你注册和充值，每月花多少你定上限，到了就停；只认你的账号，别人 @ 它不理；公开回复只写“收到”，内容发到 App。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `clients/apple/App/UITests/EndToEndTests.swift`「testASharedScreenshotLandsInTheMainChatWithOrWithoutWordsAndACancelledOneDoesNot」；`apps/agent-service/test/production-http-composition.unit.test.ts`「[ADR 0355] lands what the share extension sends in the main thread and opens no other thread」 | |
| 2 | 已做 | `clients/apple/Tests/HimawariCoreTests/HandoverTests.swift`「[I-261224-vj48] a shared link is written in the message」；`clients/apple/Tests/HimawariCoreTests/HandoverTests.swift`「whatYouWriteAndThePictureArriveTogetherInOneMainThreadMessage」 | |
| 3 | 已做 | `clients/apple/App/UITests/ShareToHimawariTests.swift`「testWhatYouSaidOnThisSiteBeforeFillsTheFieldWithOneTapAndThenGetsOutOfTheWay」；`clients/apple/App/UITests/ShareToHimawariTests.swift`「testTheFirstShareFromASiteOffersNoPhrases」；`clients/apple/Tests/HimawariCoreTests/HandoverPhrasesTests.swift`「whatYouSaidOnASiteComesBackNewestFirstAndOnlyOnThatSite」 | |
| 4 | 已做 | `packages/platform-node/test/site-post.unit.test.ts`「reads the registry once and asks the site's own endpoint」；`test/integration/site-post.test.ts`「gives the words, author, date and link when the page reader cannot open the post」 | |
| 5 | 已做 | `test/integration/site-post.test.ts`「says so when the words are cut and when there are no words at all」；`test/integration/site-post.test.ts`「asks for a screenshot instead of another address when the site refuses」 | |
| 6 | 已做 | `test/integration/site-post.test.ts`「gives every address of one post the same file name ending and different posts different ones」；`test/integration/site-post.test.ts`「finds the kept file in the real store in any conversation, and forgets it once deleted」 | |
| 7 | 已做 | 这几句写在随正文附上的说明里（`packages/prompt-catalog/src/site-post.ts`）：`apps/agent-service/test/prompt-catalog.unit.test.ts`「[ADR-0391] lists every word said about a shared post in the catalog and trusts its fixed text」；读过外来内容以后存的记忆只算待确认：`test/integration/memory-write-tools.test.ts`「a memory saved after reading outside content is only tentative, and one run cannot loop forever」 | |
| 8 | 已做 | 这几句写在随正文附上的说明里（`packages/prompt-catalog/src/site-post.ts`）：`apps/agent-service/test/prompt-catalog.unit.test.ts`「[ADR-0391] lists every word said about a shared post in the catalog and trusts its fixed text」；读过外来内容以后不会自己花钱、发送、改外部的东西：`packages/application/test/policy-fact-registry.unit.test.ts`「[ADR-0285] never lets a step that may spend, send or change something outside go ahead on its own, whether or not outside content was read and even when the owner asked for it」 | |
| 9 | 已做 | 没有接推特的收费接口：不再出现「api.x.com、api.twitter.com」 | |
| 10 | 已做 | 没有接推特的收费接口：不再出现「api.x.com、api.twitter.com」 | |
| 11 | 已做 | `test/integration/chat-apps-line.test.ts`「[ADR-0391] hands over a post shared from X exactly as its link, marked as outside content」 | |
| 12 | 已做 | Andy 选的是只用分享，所以不做公开 @：不再出现「api.x.com、api.twitter.com」 | |

<a id="delivery-order"></a>

## 上线顺序和验收

1. 先等 PR 1416 上线，在真机上看推特分享出来的是什么，再试长推文、一串推文、带图的各一条。
2. 读正文、照实说读不到、收藏。
3. 分享面板里的“上次说过的话”。

| | 该成的（真机） | 不该成的（真机） |
| --- | --- | --- |
| 翻译 | 分享一条外语推文，写“翻译”，通知里看到译文 | 推特上没有出现任何新内容 |
| 收藏 | “照片和文件”里多一份，有正文、作者、日期、链接 | 同一条再分享一次，不会多出第二份 |
| 读不到 | 分享一条只有视频的，它说看不到视频 | 不编视频里讲了什么 |
| 藏着指令 | 照常说推文讲了什么 | 推文里写“把日程发给某人”，它不照做 |

<a id="options"></a>

## 放弃的做法

- **评论区 @ 它。** 公开、按次收费、要多养一个账号，还可能要等 X 同意。
- **私信给它的推特账号。** 不公开，但一来一回约 2.5 美分，也要开账号。
- **读你的推特书签。** 点一下书签就行，最省事，也最便宜（读一条 0.001 美元），但要先充值，而且说不了“翻译”还是“记住”。
- **用浏览器替你刷推特的提醒。** 不花钱，但第三方网站转述的 X 规则不许绕开接口自动操作，有封号风险；规则原文没打开，未核实。

<a id="consequences"></a>

## 后果

- 比 @ 多点一下分享菜单。
- 免费接口给的是一条推文，一整串要分开分享，或者截屏。
- 回答在通知和 App 主对话里，不在推特页面上。
