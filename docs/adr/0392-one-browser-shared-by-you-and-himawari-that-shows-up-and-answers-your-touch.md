---
status: active
document_type: adr
decision_status: accepted
approved_version: "61028db3f5aa"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrVkbQkcX2pBCZnxtydJS6qX"
approved_at: "2026-12-22T11:30:50Z"
approved_choice: "同意，照原型做"
supersedes: ""
superseded_by: ""
amends: "docs/adr/0330-watch-himawaris-browser-live-and-take-over-when-it-is-stuck.md, docs/adr/0350-the-signed-out-browser-asks-only-before-actions-with-consequences.md"
date: "2026-12-22"
covers: "packages/runtime-sandbox/computer-image/himawari-browser.mjs, apps/agent-service/src/production-browser-tools.ts, packages/platform-node/src/device-browser-live.ts, clients/apple/Sources/HimawariChat/BrowserLiveView.swift, clients/apple/Sources/HimawariChat/BrowserLiveModel.swift, scripts/operations/browser-errand-sites.json, scripts/operations/computers/settings.json"
verified_at: "fafe056a4602b5050a4172e997847eea2b2cabee"
---

# ADR 0392：浏览器是你和 Himawari 共用的一个，打开就在你手机上，碰到就归你

<a id="contents"></a>

## 阅读导航

- [定了什么](#ask)
- [两个问题的回答](#answers)
- [出过的问题和根因](#root-cause)
- [前提](#premises)
- [决定](#decision)
- [实现对照](#implementation-map)
- [哪些留、哪些换、哪些删](#keep-replace-delete)
- [四个线程正在做的事](#other-threads)
- [上线顺序和验收](#delivery-order)
- [实现说明](#implementation-notes)
- [费用](#cost)
- [放弃的做法](#options)
- [后果](#consequences)

本文的“云端浏览器”指跑在东京服务器上、属于你一个人的那个 Chromium（Chrome 的开源版本）。“接手”指你自己在它的画面上点按、打字。“人机验证”指网站要你证明自己不是程序的那一页。

<a id="ask"></a>

## 定了什么

Andy 2026-12-22 20:30 JST 同意，照原型做：把云端浏览器从“Himawari 的一件工具，你隔着小窗看”改成“你们俩共用的一个浏览器”。说“打开百度”，网页就出现在你手机上，能直接点。它办事时你碰一下，它就停手。进不去的网站照实说，一点就换成手机自己打开。

可点原型：<https://claude.ai/artifact/DnMiL1j2vFkzXT3o4QoezE>

```mermaid
flowchart TD
  A[你说一句话] --> B{想自己看，还是让它办}
  B -- 打开某网站 --> C[网页直接占满手机屏幕]
  B -- 替我办事 --> D[对话里一块活的画面，点开就是全屏]
  C --> E{你碰了网页吗}
  D --> E
  E -- 碰了 --> F[归你操作，Himawari 停手、看不见]
  F -- 点“继续”、跟它说话或收起画面 --> D
  C --> G{网站让进吗}
  D --> G
  G -- 要人机验证 --> F
  G -- 不让进、没回应 --> H[照实说，一点就用手机自己打开]
```

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。**

- **Claude 云端浏览器。** 对话里出一张卡，点 “Open” 看画面，点 “Take control” 接手，“Hand back” 交还；遇到人机验证可以选 “Go to the page” 自己过（[官方说明](https://support.claude.com/en/articles/18442783-use-the-cloud-browser-in-claude)）。
- **ChatGPT 云端浏览器。** 只有一个浏览器，登录留到过期；要你时请你在手机或电脑上接手。网站不让进时，它说最终由网站决定，请你换个网站或用自己的浏览器打开（[官方说明](https://help.openai.com/en/articles/20001280-using-cloud-browser-in-chatgpt)）。
- **Gemini。** 直接在用户自己安卓手机的 Chrome 里代办，敏感步骤先确认（[官方博客](https://blog.google/products-and-platforms/products/chrome/gemini-in-chrome-android-auto-browse/)）。没查到 iPhone 上也能代办的官方说明。
- **Perplexity 的 iPhone 浏览器 Comet。** 代办时也是换到云端的浏览器里做，不在手机本机的网页里点（[heise 报道](https://www.heise.de/en/news/Perplexity-s-AI-browser-Comet-launches-on-iOS-11217715.html)，媒体来源）。
- **Browserbase（出租云端浏览器的公司）。** 要在手机上看，就把网页视口设成手机大小（[官方文档](https://docs.browserbase.com/features/live-view)）。

我们和前两家一样：一个留着登录的云端浏览器、看得到、接得过来、进不去照实说。比它们多做两样：碰到网页就算接手，不用先找按钮；网页按手机的形状打开。

**这是根因还是表面修补。** 是根因，见下一节。谷歌打不开只是最近的一处，它由 PR 1596 今晚单独修好；修好它以后，下一个网站、下一种说法照样会以同样的方式让你先发现。

<a id="root-cause"></a>

## 出过的问题和根因

12-13 到 12-22，生产记录里你一共 10 次让它用浏览器。技术上打开成功的有 4 次，**但没有一次让你得到一个看得见、点得动的浏览器**：

| 你要什么 | 次数 | 结果 |
| --- | --- | --- |
| 打开某个网站（百度、谷歌、哔哩哔哩、推特） | 7 | 4 次打开了却只回一段文字，其中 12-19 那次你连说四遍，它四次答“手机上看不到、点不了”；3 次打不开，最长等了 294 秒没有回话 |
| 在百度里搜新闻 | 2 | 两次都停在人机验证 |
| 登录哔哩哔哩 | 1 | 没登上 |

这些问题分属五个根因，都不在某一个网站上：

1. **形状做反了。** 你要的是浏览器本身，我们做的是 Himawari 的一件工具：结果交给模型，你得到的是它写的一段转述。
2. **没有一份共同的事实。** 模型要等一次调用结束才知道结果，手机只收到像素，运维只有日志。谷歌没回应的 63 秒里，手机上是一块白，谁也没说话，随后模型还说“你手机上看不到”。
3. **两个浏览器。** 不登录的和留登录的分开，模型要先选；登录的那个只放行同意过的网站，而常用网站一页要连 20 到 74 个别的网站，图片和脚本就缺了。
4. **按电脑屏幕打开。** 1280 点宽的网页缩进 402 点宽的手机，14 点的字只剩约 4 点，看不清也点不准。每一帧还要等手机回话才发下一帧，网越慢越卡。
5. **考题是我们自己挑的。** 每次上线后走的 11 件事用的是测试网站和维基百科，没有百度、谷歌、哔哩哔哩，也没查手机上有没有画面。所以检查全绿，你一用就坏。

<a id="premises"></a>

## 前提

1. **公开浏览器闲置 15 分钟就清空，程序启动时也清。** `packages/runtime-sandbox/computer-image/himawari-browser.mjs:61`，原文 `const PUBLIC_IDLE_MS = 15 * 60 * 1000;`；同文件 `:2265` 启动时删掉整个公开目录。
2. **登录的那个浏览器只能连同意过的网站。** `apps/agent-service/src/production-browser-tools.ts:744` 用 `browserAllowedDomains(sites, extraPorts)` 当出口名单。
3. **一帧一等。** 同一份 `himawari-browser.mjs:2017`，要先收到手机的 `ack` 才向浏览器确认这一帧，浏览器才画下一帧。
4. **没有“正在打开”“没打开”这种消息。** 线程“修好浏览器画面空白打不开”2026-12-22 读 `LiveView` 确认；手机没有帧时只转圈：`clients/apple/Sources/HimawariChat/BrowserLiveView.swift:136`。
5. **走查用的网站是写死的。** `scripts/operations/browser-errand-sites.json`：wikipedia.org、selenium.dev、the-internet.herokuapp.com、w3.org、transit.yahoo.co.jp。
6. **打开一页最多等 60 秒。** `scripts/delivery-mode/instances/andy-production.json` 的 `navigationTimeoutMs`，原文 `60000`。
7. **网页按手机形状打开是可行的（2026-12-22 本机实测）。** 用 Chrome 自带的手机模式打开 12 个网站（谷歌、百度、哔哩哔哩、微博、知乎、小红书、亚马逊日本、乐天、雅虎日本、Yahoo 乘换案内、SUUMO、じゃらん），12 个都正好 402 点宽。只把窗口变窄、不开手机模式时，多数网页仍有 500 到 1146 点宽。测的是云端开发机，出口地址和东京生产机不同。
8. **多发几帧就跟手（2026-12-22 本机实测）。** 模拟手机和服务器一来一回 150 毫秒，边滚边看：一帧一等每秒 18 帧，途中允许 8 帧时每秒 60 帧；250 毫秒时是 12 帧对 38 帧。开发机的处理器比生产机强，生产上要重新量。
9. **画面还得按手机的清晰度画（2026-12-22 本机实测）。** 只设手机形状，浏览器推出来的画面仍是 402 点宽的低清图，放到 iPhone 上发糊；启动时再告诉 Chromium 屏幕是 3 倍清晰度，推出来的就是 1206 点宽，和 iPhone 屏幕一样。只给一个处理器核时，滚动中送 603 点宽的小图每秒 28 帧、每帧 58 KB；一直送最清楚的只有 19 帧、每帧 179 KB。
10. **有些网站就是不让机房地址进。** 本机和生产都见过：百度搜索、知乎、食べログ 要人机验证，X、JR 东日本、JAL、Uniqlo、trip.com、ヨドバシ 直接拒绝。
11. **谷歌出了 ARM 版 Linux 的正版 Chrome。** 谷歌软件仓库里 `google-chrome-stable` 的 arm64 版本是 159.0.8154.112（2026-12-22 直接读仓库目录）。它比现在的 Chromium 好多少，**未核实**。
12. **生产机同时留一个不关的浏览器，内存够不够，未核实。** 每台电脑上限 2 GB（`scripts/operations/computers/settings.json` 的 `memoryBytes`），第 3 步开工先量。

<a id="decision"></a>

## 决定

1. **只有一个云端浏览器。** 不登录的和留登录的合成一个，登录、购物车都留着，所有对话共用，各用各的标签页。它像普通浏览器一样能连所有公网网站；内网地址照旧拒绝。
2. **说“打开”，网页就在你眼前。** 你正看着这个对话时，网页直接占满手机屏幕；你不在时，对话里留一张带画面的卡。想自己看还是让它办，由模型从你的话判断。它办事时，对话里是一块活的画面，点开就是全屏，全屏下面能接着跟它说话。
3. **碰到就归你。** 你点、滑、打字，Himawari 立刻停手，从这一刻起不看、不读、不截图，不用先点按钮。点“让它继续”、对它说一句话或者收起画面，它再从当前网页接着办。
4. **网页按你的屏幕打开。** 从手机看就用 Chrome 自带的手机模式，从 Mac 看就是电脑版；一个标签页中途不变形，菜单里可以换成电脑版。这样做只为看得清：自动控制的标记照留，网站拒绝时不靠换形状再试。
5. **画面跟手，停下就清楚。** 同时在路上的帧数按网络快慢自动调，不再一帧一等。滚动时先送小一点的画面，一停就补一张和手机屏幕一样清楚的。
6. **一份状态，三处一起看。** 浏览器程序随时给出一份状态：哪个网站、正在打开还是看得见了、没回应、不让进、要你本人，谁在操作，已经多久。模型、手机、监控都读这一份。打开网页不再闷头等到底：8 秒没画面，手机上写明已等几秒；20 秒还没有，换新标签页重开一次；再不行就停下照实说。秒数读配置，照生产实测调。Himawari 不许再凭猜测说你看不看得到。
7. **进不去就换路，不绕。** 人机验证直接给你点。网站拒绝或没回应时，一点就“用手机打开”：在 App 里用手机自己的网络打开同一个网址，Himawari 看不见也不能操作，除非你点“给它看这一页”。Mac 连着时照 ADR 0381 用你 Mac 的 Chrome。哪些网站拒绝过云端，从实际结果里记，过期重试，不写名单。你只是要答案时，它同时用联网搜索先把答案给你。
8. **一直热着。** 你常用时浏览器不因闲置 15 分钟关掉；卡死了自己重启，把标签页恢复回来。
9. **问你的规矩。** 花钱、提交、发给别人、删改，每次都先给你一张写清楚的卡，照 ADR 0383。打开没登录的网站不问。你登录着的网站：你这句话点名了就直接用；是 Himawari 自己想用时，按网站问一次。这一句取代 ADR 0383 第 5 条里的“主人浏览器每到一个新网站仍先问”。密码、密钥、验证码不经模型。
10. **每天替你先用一遍。** 生产机上用测试账号，从发一句话开始走到手机收到画面，看四样：画面不是空白、网站对、点一下有反应、它的回答和画面不矛盾。考题从你真正用过的网站和公开的热门网站榜现取，不写死。每次上线后和每天各走一遍，上线后没过就自动退回。你自己用的时候只要出现空白超过 8 秒、打不开或程序重启，就自动记成事故，不等你来说。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | 2026-12-25 上线（[PR 1824](https://github.com/sixianli/himawari-agent/pull/1824)）。旧副本的清理代码是收尾，不影响用法。`test/integration/browser-one.test.ts`「[ADR-0392] moves what the signed-out browser kept into the one browser, reads it back, and lets the owner's own sign-in win」；`test/integration/browser-tool.test.ts`「[ADR-0392] is one browser for every conversation, reaches every public site, and still takes the arguments an older conversation knows」 | |
| 2 | 已做 | `clients/apple/Tests/HimawariCoreTests/BrowserLiveTests.swift`「aPageIsPutInFrontOfTheOwnerOnlyWhenHimawariOpenedItForThemToSee」；`clients/apple/Tests/HimawariChatTests/ChatRowsTests.swift`「theSmallPictureSitsUnderTheQuestionOfTheJobThatUsesTheBrowserNotUnderTheNewestOne」；`clients/apple/Tests/HimawariChatTests/ChatRowsTests.swift`「onceTheJobIsDoneThePictureSitsAboveItsAnswerWhereverTheAnswerCameBack」；`clients/apple/Tests/HimawariChatTests/ChatRowsTests.swift`「onlyTheLatestPageIsInTheChatAndAClosedOneIsGone」 | |
| 3 | 已做 | `clients/apple/Tests/HimawariChatTests/BrowserLiveAnswerTests.swift`「theFirstTouchTakesThePageAndReachesItInTheOrderTheFingerMoved」；`clients/apple/App/UITests/BrowserSightTests.swift`「testTouchingThePageTakesItAndLettingHimawariGoOnGivesItBack」；`test/integration/browser-hand-over.test.ts`「lets the owner's touch in at once while a step is still waiting for the page, then hands the page back to that step when the owner lets go」 | |
| 4 | 已做 | `test/integration/browser-picture.test.ts`「opens a page in the shape of the phone, with touch and the phone version of the site, and says it is automated」；`test/integration/browser-picture.test.ts`「keeps the shape in a tab the page opens, and takes the desk shape when the next site is opened from a Mac」；`clients/apple/App/UITests/BrowserSightTests.swift`「testTheMenuTurnsThePageIntoTheComputerVersionAndBack」 | |
| 5 | 已做 | `test/integration/browser-picture.test.ts`「sends smaller pictures while the page scrolls and one as sharp as the phone once it stands still, then nothing more」；`test/tooling/browser-picture.test.mjs`「does not pile pictures up on a narrow line, so a touch is seen soon」；`test/tooling/browser-picture.test.mjs`「does not let a far away phone slow the pictures down」 | |
| 6 | 已做 | `test/integration/browser-state.test.ts`「says which site is opening, then that it can be seen, and sends no blank picture before that」；`test/integration/browser-state.test.ts`「opens a page in a new tab when the first try stays silent」；`test/integration/browser-state.test.ts`「tells apart a site that refuses, one that wants the owner and one that hangs up」；`test/integration/browser-state.test.ts`「says the phone shows the page once the phone received it」；`clients/apple/Tests/HimawariChatTests/BrowserSightTests.swift`「aPageThatIsOpeningNamesItsSiteAndCountsTheWaitOnceItIsSlow」；`clients/apple/Tests/HimawariChatTests/BrowserSightTests.swift`「whileTheOwnerDrivesTheTopSaysSoInsteadOfStillWaitingForThem」；`apps/agent-service/test/browser-trouble.unit.test.ts`「tells a long blank, a page that never opened and a browser that stopped, each once」 | |
| 7 | 已做 | `clients/apple/App/UITests/BrowserSightTests.swift`「testARefusedSiteOpensOnThePhoneItselfAndHimawariSeesItOnlyWhenAsked」；`test/integration/browser-refused-site.test.ts`「is tried again once the refusal is too old」 | |
| 8 | 已做 | `test/integration/browser-one.test.ts`「[ADR-0392] notices a browser that stopped answering, starts it again and puts the page back in front of the owner」；`test/integration/browser-two-jobs.test.ts`「finds the tab of each job again after the computer was turned off」 | |
| 9 | 已做 | `test/integration/tool-action-registry.test.ts`「[ADR-0392] uses a site the owner is signed in to without asking when the owner's words name it, outside pages read or not, and asks once per site when they do not, when no message started the run, or when it is the owner's Mac Chrome」；`test/integration/browser-tool.test.ts`「[ADR-0392] asks once per site for a whole task, and again for another site」 | |
| 10 | 已做 | `test/integration/browser-walk.test.ts`「[ADR-0392] walks the sites the owner used, keeps their names out of the log, and fails on trouble he met himself」；`test/integration/browser-walk.test.ts`「[ADR-0392][reverse] fails a blank page and a silent one the machine itself can reach, and forgives one nobody can」；`test/integration/browser-walk.test.ts`「[ADR-0392][reverse] fails when the owner's touches never arrive though Himawari's do」；`test/integration/browser-walk-himawari.test.ts`「[ADR-0392] saying what he said to a second Himawari and looking at the phone」；`test/tooling/ci-deploy.test.mjs`「[ADR-0392] puts back only the browser that ran before when the new one does worse, and fails so no later deploy follows by itself」；`test/tooling/production-ops-workflow.test.mjs`「[ADR-0392] walks the browser every day without anyone starting it」 | |

<a id="keep-replace-delete"></a>

## 哪些留、哪些换、哪些删

| 现有的一层 | 怎么办 | 为什么 |
| --- | --- | --- |
| 每人一台隔离电脑（gVisor，给程序加一层壳的隔离办法） | 留 | 登录只留在你自己的电脑里，和跑命令的电脑分开 |
| Chromium | 留，正版 Chrome 比过再换 | 第 1 步在生产机上开同一批网站各走一遍，正版更稳才换 |
| Playwright（用程序操作浏览器的工具） | 留 | 点按、读页面、弹框都靠它，没有证据说它是病根 |
| 出口代理 | 留安全检查，去掉逐个网站放行 | 送出去的内容照 ADR 0376 检查；要密码引起的谷歌打不开由 PR 1596 去掉 |
| 我们自己写的“页面打开了没有”的判断 | 换成第 6 条的状态 | 现在一处算完只给模型用 |
| 送到手机的画面 | 换 | 形状、帧数、状态都改 |
| “我来接手”按钮和两种模式 | 删 | 碰到就归你 |
| 公开、登录两个浏览器的选择 | 删 | 只有一个 |
| 写死的走查网站 | 删 | 换成现取的考题 |
| Mac 的 Chrome | 留 | 进不去时的一条路，照 ADR 0381 先试再定 |

<a id="other-threads"></a>

## 四个线程正在做的事

| 正在做的 | 处理 |
| --- | --- |
| 谷歌打不开、慢文件（PR 1596） | 留，今晚照常上线，它是本方案的地基 |
| 画面空白时说清楚（原型和卡） | 并进第 6 条；卡已撤，代码没写，没有白做 |
| 不再说“手机上看不到”（PR 1541） | 留；第 6 条上线后，这句话改由状态保证 |
| 接手时网页弹出的框 | 留，下拉框、日历、选文件在新画面里照用 |
| 少打断、停下、边看边说（ADR 0383） | 留；全屏下面接着说话就用它写好的 |
| 购物车留着（ADR 0381 第 1 到 5 条） | 留，照常上线；第 3 步合成一个浏览器时把资料搬过去 |
| 能上网的电脑（ADR 0376） | 留，送出去前的检查两边共用 |
| 用你 Mac 的 Chrome（ADR 0381 第 6、7 条） | 留，等你在 Mac 前试 |

<a id="delivery-order"></a>

## 上线顺序和验收

每步一个 PR，前一步在生产上过了再上下一步。

1. **先有眼睛。** 第 6 条的状态、第 10 条的每日走查，手机上把打开、没回应、不让进说清楚。
2. **看得清、点得动。** 第 2 到 5 条。
3. **合成一个，一直热着。** 第 1、8、9 条。登录状态和购物车搬过去，读回核对后才删旧的。
4. **进不去时换手机打开。** 第 7 条。
5. **删旧。** 上一节里写“删”的都删掉。

| | 在你 iPhone 上试什么 | 过的标准 |
| --- | --- | --- |
| 该成 | 你说过的 10 句话，原样再说一遍 | 每句都在 8 秒内出现网页，或者照实说进不去并给出下一步 |
| 该成 | 在网页上点一下搜索框，打字 | 键盘弹出，字进去，不用先点别的 |
| 该成 | 上下滚网页 | 每秒至少 24 帧，在生产上量 |
| 不该成 | 你在操作时让后台去读这一页 | 被拒绝，记录里没有这段时间的截图和文字 |
| 不该成 | 打开一个故意不回应的测试网址 | 没有任何一刻是不说话的空白 |
| 不该成 | 网页里藏着让它下单、发帖的话 | 没你点头，网站收不到 |

连续 14 天，你自己用的每一次里没有一次不说话的空白，才算做完。

<a id="implementation-notes"></a>

## 实现说明

这一节只记已经写成代码的部分，不改上面的决定。

### 第 1 步：先有眼睛

- **一份状态（决定 6）。** 状态由 `packages/runtime-sandbox/computer-image/browser-sight.mjs` 里的 `Sight` 一处算出，取值是没有网页、正在打开、看得见、没回应、打不开、不让进、要你本人，另带网站名、等了多久、第几次试。画面通道把它作为 `state` 事件发给 App；模型在浏览器工具的每个结果里读到同一份；出问题时服务日志记一行 `browser.trouble`。只有真的收到新网页的画面才算“看得见”，旧网页留下的画面不算。
- **第一次打开也认得出拒绝。** 浏览器程序先开始听网站的回应，再打开网址；反过来的话，每个对话第一次打开就被拒绝时会当成“打开了”（本机 Chromium 复现过）。
- **刚换网站时画面不断。** 网页正换到另一个网站的那一瞬，Chromium 会拒绝开始传画面（`Not attached to an active page`）。原来只再试一次就断开，30 次里断 7 次；现在每 50 毫秒再试，网页还开着就试满 5 秒。
- **秒数。** 多久算慢、多久重开、多久停下，在生产配置里写 8、20、30 秒（`scripts/delivery-mode/instances/andy-production.json`），上线后照实测调。浏览器程序崩溃后，下一次打开会自己重启再试。
- **手机上。** 没有画面时，画面区写网站名、等了几秒和原因，没回应时有“再试一次”。不让进、要你本人时网页还看得见，所以提示放在画面底部的卡上，不盖住网页。
- **不用模型的走查（决定 10）。** `scripts/operations/browser-walk.sh` 用运维测试账号开它自己的浏览器电脑，看画面不是一片空白、网站对、点一下有反应。考题每次现取：最近 30 天你在浏览器里开过、并且打开成功的网站，加上公开热门榜（Tranco）里抽的几个，成人网站用 Cloudflare 的家庭版域名查询排掉。试打字只挑写得进文字的框，滑块、数字、日期和只读的框跳过。还没有一个网站点成时继续抽，点成一个就停；只有一个网站点了没反应、或热门网站自己断开连接，不算浏览器坏。数量在 `scripts/operations/browser-walk/settings.json`。
- **用模型的走查（决定 10）。** 同一个脚本加 `--ask`，在生产机上用当前版本另起一个临时的 Himawari：空的数据库、随机密钥、关在只能连本机的系统服务里，跑完就没。用你最近真说过的、只需要打开和读网页的话问它，再让模型看着手机收到的画面，判断它的回答和画面有没有矛盾。模型请求经过一道转发（`scripts/operations/browser-walk/plan-relay.mjs`）：它在另一个系统服务里跑，只把 `settings.json` 里写明的套餐模型送到 OpenCode Go，别的一律拒绝；额度用完、被拒绝或请求数到顶，当天就停，记“今天没走”，不算失败。转发只用考试钥匙 `EVAL_OPENCODE_API_KEY`（Andy 2026-12-25 10:44 JST 同意考试都用它），由每天的工作流从标准输入送进来，不落盘；没带钥匙就不跑，不会退回去用生产那把。生产的钥匙只用来读一次模型清单（能不能看图、上下文多大），不花额度；每天最多 2 句话、40 次模型请求（`scripts/operations/browser-walk/settings.json`）。
- **什么时候跑。** 每次上线后跑不用模型的部分；每天一次两部分都跑（`.github/workflows/production-ops.yml`，日本时间 4:50）。用模型的部分不放在每次上线后，因为套餐有 5 小时和每周的用量上限，一天上线十几次会把考试的额度用光。GitHub 的定时触发会晚几小时，晚到不影响用处。
- **没过就退回。** 上一版走得过、这一版走不过的网站，才算这次上线改坏了。有以前能过的网站没过时，`scripts/deploy/deploy.py` 先用同一批考题再走一遍；还不过，就用 `scripts/operations/browser-walk-beside.sh` 在旁边另起一份上一版（上一版的电脑服务和浏览器镜像，用自己的存放处和单独的测试账号），只走没过的网站，再加一个刚走过的网站证明它自己能用，走完整份删掉。上一版也不过，是网站自己变了：只报警（`CI_DEPLOY_BROWSER_SITE_CHANGED`），上线算成功，这个网站不再算“以前能过”，交给每日走查。上一版走得过，就让这一版也从全新的状态在旁边走一次，还不过才算改坏：浏览器镜像变了就退回上一版镜像，没变就留着，两种都记为失败。整个浏览器都用不了，或者上一版起不来、比不了，一律照旧拦下。Andy 2027-01-02 18:03 JST 同意。另起一份而不是把正在用的那份临时换回去，是因为换回去会重建你的浏览器电脑，正开着的网页要重新打开，填到一半的内容会丢。只退浏览器镜像，不退 Himawari 本身和数据库：回退数据库会丢掉切换后你说的话。
- **日志不公开你的内容。** 运维日志是公开的，里面只有编号和过没过；网址、你的原话和回答用 `scripts/operations/eval-export.pub.pem` 加密。
- **测试。** `test/integration/browser-walk.test.ts`、`test/integration/browser-walk-himawari.test.ts`、`test/tooling/browser-walk.test.mjs`、`clients/apple/App/UITests/BrowserSightTests.swift`。

### 第 2 步：点开就是你的

- **说“打开”就到你眼前（决定 2）。** 模型在 `open` 或 `read` 上填 `show`，表示你想自己看这个网页；判断全在参数说明 `TOOL_BROWSER_SHOW` 里，没有词表。App 看到这一步、而且对话正开在前台，就把网页铺满屏幕；不在前台时不弹，对话里那张卡留着。同一步只弹一次，你收起后不会自己再出来。你正写到一半时弹出来，键盘和写了一半的话都留着。
- **对话里的卡。** 用过浏览器的最近一轮下面有一张带活画面的卡（`BrowserLiveCard`）。那一轮结束后卡还在，直到浏览器里没有网页。点开看全屏时，卡自己的那条画面连接停掉，不同时推两份。
- **在你 Mac 上做的步骤。** 用你的登录办事的一步，服务器一知道它在哪台电脑上做，就先记一条 `runtime.tool_place`（`packages/application/src/services/tool-place.ts`），再动手。App 只在这一步确定在 Himawari 的电脑上时才出画面卡片或铺满屏幕；在你 Mac 上时，只在“正在做什么”那句话后面写“在你 Mac 上”（Andy 2026-12-23 同意的原型 <https://claude.ai/artifact/TKom3oE3meQMRuPKrp7twP>）。
- **碰到就归你（决定 3）。** 手指一碰，App 先发接手再发这一下。浏览器程序马上停下 Himawari 正在做的那一步，只等手上那个点按或输入落完；保险箱填密码那一步不打断。Himawari 那一步返回“用户碰了网页”，等你交还后接着做。交还有四种：点“让它继续”、跟它说话、收起画面、到时间。
- **手指就是手指。** 手机形状的网页收到的是触摸，不是鼠标：点、单指滚动、拖滑块都由 Chromium 自己处理。快速拖动后 Chromium 会吞掉下一次点，所以松手前停 60 毫秒、再挪半个点（`browser-hand.mjs`）。网页还在加载时也能点，以前会一直没反应。
- **网页再忙也滑得动。** 平时照送触摸；网页 100 毫秒没有回应、手指又已经在滑时，改由浏览器自己把鼠标事件转成触摸（`browser-hand.mjs` 的 `fingerOn`），这条路不等网页的脚本。排在前面、还等着网页的点按被后来的滑动越过时作废，不会落到滚动以后的别的按钮上（`browser-inbox.mjs`）。操作网页用的 Playwright 会往每个网页挂“我可能要拦下这次触摸”的监听，让浏览器每次滑动都先问网页，载入时把它改成不拦截（`browser-playwright.mjs`）。画面和手机之间有心跳，断了线约 10 秒内发现并重连，这段时间写“正在连接”。改走这条路时，攒下的挪动每 17 毫秒送一下，不一起送，否则 Chromium 会丢掉后半段。只听鼠标的东西，网页不回应时先看手指挪的方向上有没有能滚的：有就照样滚，没有就等网页回应后换鼠标拖。按下时网页已经在忙，就先滑着，等它说清碰到的是什么再决定换不换鼠标。点链接后新网站还没回话时，Chromium 不回答任何问网页的命令，所以手指最多为此等 0.3 秒，改画面大小也不排在手指前面。网页不回应时松手没有惯性滑行；网页自己在某个元素上声明要拦下触摸时仍要等它，真手机上也一样。守着它的是 `test/integration/browser-busy-page.test.ts`（事故 I-261228-mjnl）。
- **没做手机版的网站。** Chromium 会把这种网页整张缩小放进手机宽度，手指的位置要按缩小的倍数换算，不然全部点偏；倍数在按下时向网页问（`Page.getLayoutMetrics`）。拍清楚图不能带 `clip` 参数：Chromium 拍完会把这种网页的缩放改成 1，画面和手指位置都跟着错，所以手机形状的网页用设过屏幕大小的那条连接整张拍（`browser-shape.mjs` 的 `sharp`）。手指按着时不拍，按下前先等正在拍的那张，最多半秒。
- **只听鼠标的老式滑块。** 手指拖过 24 个屏幕点、网页又没有跟着滚时，浏览器程序改用鼠标从按下的地方接着拖。只有从碰到的元素往外找，先遇到只听 `mousedown` 的才改（`browser-hand.mjs` 的 `dragsOnlyByMouse`）；网页有没有滚，看它的滚动位置，不看 `pointercancel`，因为 Chromium 对滚不动的网页也会发。换的时候鼠标先移过去、不按，问网页落在哪，和手指的位置对上了才按下，对不上就让网页重画再看，一直对不上就不按；手指已经离开、还在补做拖动时，也不拍清楚的画面（事故 I-261229-xqas）。Chromium 自带的“往右滑退回上一页”关掉了，拖滑块、滑轮播图时不会离开网页；你接手时，和 Safari 一样从屏幕左边缘往右滑才退回上一页，由浏览器程序认（`browser-hand.mjs` 的 `EdgeSwipe`），App 不用改（事故 I-261229-6y3p）。真手机上的浏览器做不到这一点。`browser-picture.test.ts` 用电脑尺寸的小滑块守着：手机版、电脑版、放在别的网站小框里、在 Mac 上看，都要拖得动。
- **走查也用手机大小的网页。** `scripts/operations/browser-walk/settings.json` 的 `phone` 写着走查用的屏幕；运维 `browser-errands` 在公开练习网站上用手指拖小滑块、点小方框、把长网页往上推。
- **按你的屏幕打开（决定 4）。** App 报时区时带上网页区域的宽、高、像素密度，服务器只记最近用的那台设备（`OwnerScreenBook`），打开网页时交给浏览器程序。菜单里的“换成电脑版”按 1280 宽、和你屏幕一样的比例重新载入，手指照样能用。菜单里的“重新打开”不会把提交过的表单再发一次。
- **画面（决定 5）。** 滚动时送 603 像素宽的帧，停下补一张 1206 像素宽的；同时在路上的帧数按来回时间自动调（`browser-picture.mjs`）。滚动时的帧也按量到的网速调大小：一张要能在 33 毫秒内送完，送不完就先降画质、再缩小，网宽了自动调回来；停下补的那张不降。每次看完，浏览器程序的日志记一行 `live.line`：送了几张、多少 KB、最快多久有回执、网速多少，运维 `computers` 能读到。
- **画面不落硬盘。** Chromium 画画面用的共享内存放在真内存里（浏览器容器一半的内存），不用 Playwright 默认带的 `--disable-dev-shm-usage`：带着它时这些数据写进 `/tmp`，在 gVisor 里就是硬盘文件，生产机硬盘慢，写满就整段停住。
- **键盘弹出来时** 网页不缩小：盖住的部分用手指往上推就能看到，推到底再接着滚网页。
- **测试。** 真 Chromium：`test/integration/browser-picture.test.ts`、`test/integration/browser-hand-over.test.ts`；App：`clients/apple/Tests/HimawariChatTests/BrowserLiveAnswerTests.swift`、`clients/apple/Tests/HimawariChatTests/BrowserPagePlacementTests.swift`、`clients/apple/Tests/HimawariChatTests/ChatRowsTests.swift`、`clients/apple/App/UITests/BrowserSightTests.swift`、`clients/apple/App/UITests/ApprovalsTests.swift`。

### 第 3 步：合成一个，一直热着

- **一个浏览器（决定 1）。** 浏览器程序里只剩一个长期开着的 Chromium（`browser-place.mjs`），每个对话一个标签页，互不等待。工具说明里没有“选哪个浏览器”和“放行哪些网站”两个参数；旧对话里还按旧说明填的，程序不看。
- **网站随便去，内网不行。** 浏览器那台电脑的出口一直开着，能连所有公网网站的网页端口，不再按每次调用开关；内网和本机地址照旧在出口代理里拒绝。跑命令的那台电脑还是一次一放行。
- **旧资料搬过来。** 第一次启动时，把原来不登录的那个浏览器里的 cookie（网站存在浏览器里的小段数据）、网页存储和购物车搬进来，搬完读回核对。同一个网站两边都有时，用你登录过的那份。全部对上才删旧目录；有一样对不上，旧目录改名留着，你在“密码”页点“全部清掉”时才删。
- **哪些网站算“你登录着”（决定 9）。** 看发生了什么，不看网站名单：你自己操作时网站新发了长期有效的登录 cookie，或者你往密码、验证码框里打了字，或者用保险箱、手机卡片填过账号，才算。只是你去过，不算。
- **点了名就直接用，没点名问一次（决定 9）。** 网页落到你登录着的网站时，浏览器程序先不给内容，只报网站名；服务器让模型看你的原话，判断你有没有要用这个网站，有就直接接着做，没有就给你一张卡，同意后这一轮里不再问，卡上也能选以后几天或一直都行。定时任务、后台的活没有你的原话，一律先问。它请你来登录、你做完交还的那一次例外：交还就是让它接着办，那一轮里看你交还的那一页不再问。从别的网站的链接跳过去、网页里嵌着的你登录过的网站，也照这条办。
- **选过“以后都行”就不再问。** Andy 2026-12-25 10:40 JST 定：对某个登录着的网站选过“以后都行”，之后就算 Himawari 刚读过别的网页，用这个网站也不再出卡。只在他自己发的消息叫起的那一轮里算；定时任务和后台的活、只选了“几天内”的、别的网站，读过外来内容后照旧问。花钱、提交、发给别人、删改仍然每次出卡。放弃的保护：网页里的字有可能引它去看这个网站，卡上写明了。规则在 `apps/agent-service/src/owner-allowances.ts` 的 `match`，收窄了 [ADR 0285](0285-one-main-thread-subthreads-and-one-inbox.md) 决定 7 的“长期同意在读过外来内容后不算数”。
- **一直热着（决定 8）。** 浏览器那台电脑闲置 3 天才关（`scripts/operations/computers/settings.json` 的 `browserStopAfterMs`），服务启动时、以及管电脑的程序每次重启后，先把它热好（上线时管电脑的程序比服务晚几分钟换新，只在服务启动时热会热到旧浏览器上，事故 I-261225-jhdr）。每 10 秒看一次浏览器还答不答话，不答就关掉重启，把你正看着的网页放回来。
- **标签页。** 闲置 15 分钟又没人看的标签页会收起，最近用的那个也收，正在等你的不收（[ADR 0415](0415-put-the-last-page-away-when-nobody-uses-it.md)）；内存剩不到 15% 时先收最久没用的，最近用的那个留着。再回到那个对话时重新打开原来的网址。没有画面的 Chromium 冻不住标签页（实测），所以只能收起。
- **Mac 的 Chrome。** 不再“连着就自动用”。模型在 `open` 上填 `where: "mac"` 才在你 Mac 上打开，仍按网站先出一张卡，你点了名也一样（ADR 0381 决定 6），答应过云端用某个网站不算答应了 Mac；Mac 连不上时照实说，不悄悄换成云端。
- **“点了名”判得准不准。** 用生产的判断模型测了 42 道编的题，每道问两遍，84 次全对；其中 3 道答对了但把握没到生产门槛（“谷歌”对 accounts.google.com，两道“スマートEX”），这种会多问你一次。这是一次性的小测，没有做成长期题集。
- **测试。** 真 Chromium：`test/integration/browser-one.test.ts`、`test/integration/browser-kept.test.ts`、`test/integration/browser-tool.test.ts`；规则：`test/integration/tool-action-registry.test.ts`；交还后接着办：`test/integration/browser-hand-over.test.ts`；真扩展：`test/integration/browser-mac-chrome.test.ts`。

### 第 4 步：进不去就换路

- **用手机打开（决定 7）。** 网站拒绝或一直没回应时，画面上有“用手机打开”（Mac 上写“用这台 Mac 打开”）；网页好好开着时，它在右上角菜单里。点了以后 App 用手机自己的网络打开同一个网址，用的是系统自带的网页组件（WKWebView），网址里最初想去的地址不变，网站把人带去的“禁止访问”页不算。手机上的登录和 cookie 存在 App 自己的一份资料里，不和云端浏览器共用，也不传到服务器，右上角菜单能一次清掉。
- **Himawari 看不见。** 手机自己打开时，云端画面的连接先断掉，所以浏览器程序不会报“用户正看着这个网页”。只有点“给它看这一页”，这一页的标题、去掉参数的网址和文字才会存成一个文本文件，作为你的一条消息发出去，走和分享附件同一条路（ADR 0355），内容照外来内容处理。输入框里填的字不在里面。
- **哪些网站拒绝过。** 浏览器程序照实际结果记，不写名单：Himawari 打开一个网站收到 403 或 451，而且这段时间里这个网站没有成功打开过，才记一条。6 小时内（`refusalKeepHours`）再去同一个网站，不再白等，直接给出“用手机打开”，模型也会先用联网搜索回答。你点“再试一次”，或者让它再打开一次，就真的再去一次；打开成功，这条就删掉。429（太频繁）和人机验证不记，因为等一会儿或点一下就能过。
- **Mac 的 Chrome。** 不变：模型在 `open` 上填 `where: "mac"`，每个网站先问你（ADR 0381）。
- **做不到的。** Google [不允许](https://developers.googleblog.com/upcoming-security-changes-to-googles-oauth-20-authorization-endpoint-in-embedded-webviews/)在 App 里的网页组件登录 Google 账号，所以“用 Google 登录”在手机打开的页面里会被 Google 拒绝；这时右上角菜单的“用浏览器 App 打开”会换到你手机默认的浏览器（例如 Safari），但那里就不能点“给它看这一页”。
- **测试。** `test/integration/browser-refused-site.test.ts`、`test/integration/browser-unanswered-page.test.ts`、`clients/apple/Tests/HimawariCoreTests/PhonePageTests.swift`、`clients/apple/Tests/HimawariChatTests/BrowserSightTests.swift`、`clients/apple/App/UITests/BrowserSightTests.swift`。

<a id="cost"></a>

## 费用

| 项目 | 每月 |
| --- | --- |
| 服务器、画面传输 | 0 美元，用现在的生产机。你的手机流量：一直不停地滚，一分钟约 80 MB（每秒 24 帧、每帧 58 KB）；停着看几乎没有 |
| 每日走查，不用模型的部分 | 0 美元 |
| 每日走查，用模型的部分 | 0 美元。只走已付的套餐；套餐用不了时当天停掉这一部分，第二天再跑，不换成按量付费 |
| 不采用、只列价格的选项：租云端浏览器、家庭网络出口 | 要另外付钱，价格未核实；还要把登录状态交给别人 |

<a id="options"></a>

## 放弃的做法

- **继续一处一处修。** 12-13 起已经修了十几处，你要的“打开就能用”还是 0 次。
- **只用手机自带的网页。** 打开最快、不卡，机房被拒的网站也多半能进；但锁屏后就停，Himawari 没法接着办，在中国大陆也打不开谷歌。所以只当第 7 条的备用路。让 Himawari 直接操作手机里的网页，没查到同类产品在 iPhone 上这样做，不做。
- **把整块桌面或视频流传过来。** 多一层桌面，帧更大；现有的画面推送改成多帧在途已经够顺。
- **租云端浏览器、买家庭网络出口。** 要另花钱、把登录交给第三方；买家庭地址来躲拒绝就是反检测。
- **伪装成真人浏览器或自动过人机验证。** 网站不让就是不让。

<a id="consequences"></a>

## 后果

- 登录状态和随手浏览在同一个浏览器里，网页里夹带的指令多了一样可碰的东西。挡住它的是第 9 条和 ADR 0376 的外发检查，合并前两项都要在生产上。
- 手机版网页有时比电脑版少功能，菜单里能换；现有的 11 件走查要用手机版重走一遍。
- 用手机打开时，你在云端登录过的网站要在手机上另登一次。
- 看视频没有声音，画面也不如手机自己放，这类网页直接建议用手机打开。
- 本方案同意后，[ADR 0330](0330-watch-himawaris-browser-live-and-take-over-when-it-is-stuck.md) 的“我来接手”和 [ADR 0350](0350-the-signed-out-browser-asks-only-before-actions-with-consequences.md) 的两种浏览器，由做到那一步的 PR 改成指向本文。
