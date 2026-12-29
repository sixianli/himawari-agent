---
status: active
document_type: adr
decision_status: accepted
approved_version: "4d82a0b7bf1f"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrJMiBXoVVteUdVaL8kobJg4"
approved_at: "2026-12-22T04:44:48Z"
approved_choice: "同意，两样都做"
supersedes: ""
superseded_by: ""
amends: "docs/adr/0350-the-signed-out-browser-asks-only-before-actions-with-consequences.md, docs/adr/0330-watch-himawaris-browser-live-and-take-over-when-it-is-stuck.md"
date: "2026-12-22"
covers: "packages/runtime-sandbox/computer-image/himawari-browser.mjs, apps/agent-service/src/production-browser-tools.ts, apps/agent-service/src/production-mac-chrome.ts, clients/apple/Sources/HimawariManage/Vault/BrowserSitesSection.swift, clients/chrome-extension/worker.js"
verified_at: "aa96d6e6381865341c04149b711415e566fedc9a"
---

# ADR 0381：购物车留在不登录的浏览器里，网站不让云端浏览器进时问过你再用你 Mac 的 Chrome

<a id="contents"></a>

## 阅读导航

- [要 Andy 定什么](#ask)
- [两个问题的回答](#answers)
- [前提](#premises)
- [决定](#decision)
- [实现对照](#implementation-map)
- [实现说明](#implementation-notes)
- [放弃的做法](#options)
- [后果和验收](#consequences)

本文的“公开浏览器”指云端那个不登录任何账号的浏览器，“主人浏览器”指云端留着你登录状态的那个。cookie 是网站存在浏览器里的小段数据，购物车多半靠它记住是谁的。

<a id="ask"></a>

## 要 Andy 定什么

同不同意两件事：购物车留到你有空来付款（有账号的放进你的账号，没账号的留在公开浏览器里，不再 15 分钟就清空）；网站拒绝云端浏览器时，按网站问你一次，再用你 Mac 的 Chrome。

原型：<https://claude.ai/artifact/UAG7WCpTJstB2BrJ8Lz5jp>。

```mermaid
flowchart LR
  A[云端浏览器打开网站] --> B{网站让进吗}
  B -- 让 --> C[办到要你付款那一步] --> D[留一张没有时限的卡，你有空再点开]
  B -- 不让 --> E{问你能不能用 Mac 的 Chrome}
  E -- 同意 --> F[在 Mac 上办]
  E -- Mac 没连着 --> G[先记下，连上后接着办]
  E -- 不同意 --> H[换别的来源]
  F -- 还是进不去 --> I[停下告诉你]
```

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。** ChatGPT 的云端浏览器把登录留到过期，设置里能按网站或全部清掉浏览数据；网站拒绝时，它让你换个网站，或者在自己的浏览器里打开（[官方说明](https://help.openai.com/en/articles/20001280-using-cloud-browser-in-chatgpt)）。Muse（Meta 的个人 agent）有 Chrome 扩展，原文 “Muse can use any website that you're already logged into”，并写明活动会算在你头上（[官方说明](https://www.meta.com/help/superintelligence/2124746764949121/)）；第三方实测它的购物车第二次打开还在（[Fullstory](https://www.fullstory.com/resources/engineers/a-tale-of-three-agents/)，样本小）。

**是根因还是表面。** 是根因。“请你来”按你 10 分钟内会来设计，公开浏览器按用完就扔设计；你晚上才有空时，两处都让前面做的白费。只把 15 分钟调长是表面修补，见前提 3。

<a id="premises"></a>

## 前提

1. **三处会清空公开浏览器。** 闲置 15 分钟删资料：当时 himawari-browser.mjs 的 [PUBLIC_IDLE_MS](https://github.com/sixianli/himawari-agent/blob/85ae56707eaea76c6a2dfe1f8ce83372b2b6b548/packages/runtime-sandbox/computer-image/himawari-browser.mjs)；浏览器程序每次启动删掉整个公开目录：同文件 `serve`；整台浏览器电脑闲置 15 分钟关机：`scripts/operations/computers/settings.json` 的 `stopAfterMs`。
2. **接手卡只等 10 分钟。** [ADR 0330](0330-watch-himawaris-browser-live-and-take-over-when-it-is-stuck.md) 实现说明：“等多久是配置 `browser.handOver.waitSeconds`（生产 600 秒）”，到期算没接手。
3. **只留文件夹不够。** 2026-12-22 本机实测：用 Playwright 开一个带资料目录的 Chromium，往自己写的测试网页购物车里放 1 件，关掉再开，购物车变成 0 件，因为“关浏览器就失效”的 cookie 没了；关之前另存、打开时放回去，还是 1 件。没有拿真的商店测。
4. **每个对话一个公开浏览器。** 当时 production-browser-tools.ts 的 [publicSession](https://github.com/sixianli/himawari-agent/blob/85ae56707eaea76c6a2dfe1f8ce83372b2b6b548/apps/agent-service/src/production-browser-tools.ts) 按对话编号算，所以子线程放的购物车，主对话找不到。
5. **Mac 的 Chrome 已经能用，但只给主人浏览器走。** 同文件 `#routeOwner`：扩展连着时，打开网页走 Mac。扩展在你自己的 Chrome 里单开标签页，带着你的登录。
6. **被拒的网站。** 2026-12-22 走查记录：JR 东日本、JAL、Uniqlo、trip.com、ヨドバシ 拒绝云端浏览器。换到 Mac 能不能进，**没有测过**；也没有查到生产上连过扩展的记录。
7. **美国的官司没有结束。** 亚马逊告 Perplexity 用浏览器 agent 进它的网站，2026 年 8 月上诉法院撤掉了禁令，认为访问的是用户本人（[Engadget](https://www.engadget.com/2230471/)）。日本的情况没有查。
8. **账号里的购物车不靠浏览器留着。** 亚马逊帮助页要你登录来保存购物车（“How to Place an Order”）。别的店的 App 和网页是不是共用购物车，没有逐家核实。

<a id="decision"></a>

## 决定

1. **你在这家店登录着，就放进你账号的购物车。** 主人浏览器或 Mac 的 Chrome 里已经登录这家店时，用那个浏览器放，照原来的规则按网站问你一次。卡上写明“在你的账号里”；这家店的手机 App 和网页共用购物车时，你直接在 App 里付。没登录的店不为这件事催你登录，用下面第 2 到 4 条的办法。
2. **公开浏览器的资料留下来。** 闲置时只关程序、不删资料；关之前另存“关浏览器就失效”的 cookie 和当时那一页，下次打开放回去。程序重启、电脑关机再开也不删。一个网站 30 天没再用过就清掉它的资料，天数读配置。
3. **所有对话共用一个公开浏览器，各用各的标签页。** 哪个对话放进购物车的，别的对话都找得到。
4. **留给你的那一步不设时限。** 事情办到只差你自己来（付款、登录、人机验证），对话里留一张卡，写明停在哪一页、有什么、什么时候的价钱。这一轮就此结束，不占着等。你什么时候点开，网页重新加载、直接由你操作；交还后 Himawari 读一遍，把结果记下来。东西没了就照实说是没了，问你要不要重做。
5. **你能看、能清。** 保险箱页“浏览器里登录着的网站”下面加一组“没登录、留着东西的网站”，只列它停留过的网站，可以单个清，也可以全清。删账号时一起删。
6. **网站拒绝云端浏览器时，问过你再用你 Mac 的 Chrome。** 是不是被拒由模型看页面判断，程序只如实给出网站的回应。卡上写明要做什么、会用到你家的网络和你在这个网站的登录、会留在 Chrome 历史记录里。选项是“只这一次”“这个网站以后都用 Mac”“不用”。花钱、提交这些步骤照原来的规则另问。
7. **Mac 没连着就照实说。** 你可以选“连上后接着办”，用 [ADR 0377](https://github.com/sixianli/himawari-agent/pull/1536) 的欠着办法，连上后不再问第二次；也可以自己打开网站，或者不办。
8. **不绕。** 不伪装云端浏览器。网站写明不许 AI 代办的，不换到 Mac，交给你自己办。Mac 上也被拒绝或要人机验证的，停下告诉你。
9. **第 6、7 条先试再做。** 用已经做好的扩展，在你的 Mac 上只读打开前提 6 的五个网站各一次。至少三个能正常看到内容才写代码；不到三个就不做，把结果告诉你。第 1 到 5 条不等这个试验。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/integration/browser-tool.test.ts`「[ADR-0392] is one browser for every conversation, reaches every public site, and still takes the arguments an older conversation knows」、「[ADR-0392] opens a site nobody signed in to without asking, asks before it uses one the owner is signed in to, and reads nothing there when the owner says no」。[ADR 0392](0392-one-browser-shared-by-you-and-himawari-that-shows-up-and-answers-your-touch.md) 第 3 步合成一个浏览器后，放进谁的购物车只看这家店登录着没有，模型不再选浏览器，所以不另出考题 |  |
| 2 | 已做 | `test/integration/browser-kept.test.ts`「[ADR-0381] still has the cart after the computer was turned off, even one the shop kept only until the browser closes」；`test/integration/browser-kept.test.ts`「[ADR-0381] forgets a site nobody used for the number of days it was told, and keeps one used since」 | |
| 3 | 已做 | `test/integration/browser-kept.test.ts`「[ADR-0381] is one browser for every conversation, each with its own page」；`test/integration/browser-kept.test.ts`「[ADR-0381] goes back to the page a conversation was on, and asks for a fresh look before a number from the old page is used」 | |
| 4 | 已做 | `test/integration/browser-hand-over.test.ts`「[ADR-0381] leaves a card with no deadline that says where it stopped, and tells the model to end this turn instead of waiting」；`test/integration/browser-hand-over.test.ts`「[ADR-0381] loads the page again from the card after the computer was turned off, lets the owner work on it, and queues what happened for Himawari to read」；`test/integration/browser-card-outlives-turn.test.ts`「tells the model the page was shut in between, instead of doing the step blind」；`clients/apple/App/UITests/EndToEndTests.swift`「testACartLeftForTheOwnerShowsWhatIsInItAndClearingItFromTheCardEmptiesTheSite」 | |
| 5 | 已做 | `test/integration/browser-kept.test.ts`「[ADR-0381] empties one site the owner cleared and leaves the others as they were」；`clients/apple/Tests/HimawariCoreTests/BrowserLiveTests.swift`「theOwnerSeesWhichSitesKeepThingsAndClearsOneOrAllOfThem」 | |
| 6 | 已做 | `test/integration/browser-mac-cards.test.ts`「the card says what will be done, what it uses and what it leaves, and a yes covers this once」；`test/integration/browser-mac-switch.test.ts`「[ADR-0381] yes to one time opens the site on the Mac now and asks again next time; always stops the asking until it is taken back」；`test/integration/browser-mac-cards.test.ts`「[reverse] a no is final for this run: no second card, no cloud try, no Mac try」 | |
| 7 | 已做 | `test/integration/browser-mac-switch.test.ts`「[ADR-0381] while the Mac is away the refused site leaves one card, and once the Mac connects Himawari finishes by itself without asking again」；`test/integration/browser-mac-switch.test.ts`「[reverse] [ADR-0381] a no, or the owner opening the page, ends it: nothing goes on when the Mac connects」；`test/integration/browser-mac-cards.test.ts`「when the Mac is back the owner's earlier yes is enough, and losing it again keeps waiting without a new card」 | |
| 8 | 已做 | `test/integration/browser-mac-cards.test.ts`「[reverse] once a refused site moved to the Mac, it does not bounce back to the cloud」；`test/integration/browser-mac-cards.test.ts`「[reverse] a site the cloud browser can open, or one that answers 403 only, brings no card by itself」；不许 AI 代办的不换、Mac 上也被拒就停，写在工具说明里，由模型判断 | |
| 9 | 已做 | 试验在 2026-12-22 到 24 日做完，三个网站能看，结果在[实现说明](#implementation-notes)；照结果写的代码由 `test/integration/browser-mac-switch.test.ts`「[ADR-0381] while the Mac is away the refused site leaves one card, and once the Mac connects Himawari finishes by itself without asking again」盯着 | |

<a id="implementation-notes"></a>

## 实现说明

第 1 到 8 条已按下面做。第 9 条的试验在 2026-12-22 到 24 日做完：JAL、JR 东日本、trip.com 能在 Mac 的 Chrome 里打开，Uniqlo 拒绝，ヨドバシ 没有回应，够三个。

- **只剩一个浏览器。** 公开、登录两个浏览器已由 [ADR 0392](0392-one-browser-shared-by-you-and-himawari-that-shows-up-and-answers-your-touch.md#implementation-notes) 第 3 步合成一个，下面写的“公开浏览器”都指它：资料搬到 `~/.himawari/browser/profile` 和 `owner-pages.json`，天数和清理照旧；你登录着的网站不按天数清。
- **资料放哪。** 公开浏览器的资料在浏览器电脑的 `~/.himawari/browser/public-kept`，旁边的 `public-kept.json` 记哪些网站停留过、什么时候用过、“关浏览器就失效”的 cookie、每个对话停在哪一页（`packages/runtime-sandbox/computer-image/browser-place.mjs`）。只记经过公开网址检查的主页面。天数是配置 `browser.publicKeepDays`（生产 30）。主人浏览器收起、电脑关机后，也按同样的办法回到停下的那一页。
- **重新打开的页面。** 页面重新加载后，之前读到的元素编号作废：这时按旧编号点或填会报 `BROWSER_PAGE_REOPENED`，让模型先读一遍，不会点错地方。
- **没有时限的卡。** `hand_over` 发卡后就返回，这一轮结束；卡里记着网址、当时看到的时间和（登录时）那两格的叫法，网址只在服务器上用，不经设备接口给出。你答完卡由 `apps/agent-service/src/production-browser-hand-overs.ts` 送进收件箱开新的一轮；分身留的卡回到那个分身，分身已经收起就回主对话，还有卡没答的分身不收起。卡发出后画面上写着在等你，你点“先不用”就不再这样写。
- **从卡片打开网页。** 和 Himawari 自己打开网页走同一条路（[ADR 0392](0392-one-browser-shared-by-you-and-himawari-that-shows-up-and-answers-your-touch.md)），所以隔天点开时也看得到“正在打开”，网站不回应会说清楚，点“再试一次”有用。点开只是看一眼、没碰网页就收起画面，不算交还，卡还留着；碰过网页再收起，才当成交还（`BrowserLiveModel` 的 `putAway`）。
- **卡上写什么。** 停在哪一页由程序填；卡上有东西和价钱时，程序再写当时看到的时间（价钱会变），只是请你登录或点一下验证的卡不写；商店、东西、价钱、放在谁的购物车由模型按页面写，格式和提交前那张卡一样（[ADR 0383](0383-the-browser-asks-only-before-steps-with-consequences-and-shows-one-full-card.md#decision)）。公开浏览器里带内容的卡，“不要”那个按钮是“清掉”。
- **看和清。** 设备接口 `GET browser/kept-sites` 和 `POST browser/kept-sites/clear`（带 `host` 清一个，带 `everything: true` 全清），界面在 `clients/apple/Sources/HimawariManage/Vault/BrowserSitesSection.swift`。清一个网站时清掉它所在域名下的 cookie、站点存储和另存的那一页，别的网站不动。
- **什么算被拒。** 工具说明写清：页面写着拒绝访问、把云端浏览器当成机器人拦下才算；只是慢、一时出错、内容没找到不算；网站写明不许 AI 代办的不换。换到 Mac 时模型必须写 `because`（被拒，还是你点名要用）和 `purpose`（要做什么），少一个就退回。意思由模型判断，程序不看词。
- **问你的卡。** `apps/agent-service/src/production-mac-chrome-cards.ts` 写卡。“这个网站以后都用 Mac”用现成的放行记录，记在“不用再问”页，能撤销；撤销后又会问。同意按网站算，子域名算同一个网站。点了“不用”，这一轮里这个网站不再试，云端也不试；换到 Mac 以后不再回云端。同意了用 Mac 不等于同意花钱和提交，那些照样另问。
- **Mac 没连着。** 留一张没有时限的卡，这一轮结束。点“连上后接着办”，记进欠着的事（`apps/agent-service/src/production-owed.ts` 的 `keep`），写明你已经同意；每 30 秒看一次，Mac 一连上就开新的一轮，不再问你。办到一半又断了就接着等，从 1 分钟起每次等的时间加倍，最长 6 小时；Himawari 自己把它放回欠着，或者你说不要了，就不再自动接着办。点“我自己打开网站”，手机直接打开网页，Himawari 等你告诉它结果。
- **Mac 上也被拒。** 扩展不报告网站的回应码，所以由模型看页面文字判断；工具说明要求停下照实说，标成过时并写明停在哪里。
- **没有核实的。** 只用自己写的测试网页测过，没拿真的商店测；sessionStorage（标签页关掉就没的那种存储）留不住，靠它记购物车的网站会是空的，这时照实说。
- **测试。** `test/integration/browser-kept.test.ts`（停掉程序再开还在、清一个不影响别的、30 天、各对话共用、主人浏览器的登录不进公开浏览器）、`test/integration/browser-hand-over.test.ts`、`test/integration/ios-e2e-backend.test.ts` 和 iPhone 界面测试里的购物车那条。换到 Mac 的部分在 `test/integration/browser-mac-cards.test.ts`、`test/integration/browser-mac-switch.test.ts`（真的服务器加真的扩展：没连着的卡、连上后自己办完、三个选项和撤销）、`test/integration/browser-mac-chrome.test.ts`（真的扩展）、`apps/agent-service/test/production-mac-chrome-cards.unit.test.ts`、`test/integration/inbox-main-thread.test.ts` 和 iPhone 端到端测试里“拒绝云端浏览器的网站”两条。

<a id="options"></a>

## 放弃的做法

- **只把 15 分钟调长。** 前提 3 证明购物车照样会没，关机和重启也会清空。
- **让模型判断哪些值得留。** 判断错一次，东西就没了；全留下、到期清更简单，也不会漏。
- **被拒时自动换到 Mac。** 用的是你的身份和网络，得你知道。
- **用 Chrome 的无痕窗口。** 不带登录，隐私更好，但要你另开一个开关，关窗后购物车也没了，订票付款还得重新登录。
- **给请求签名，向网站证明自己是谁（Web Bot Auth）。** 这是正在形成的新标准，ChatGPT 的 agent 已在用，Muse 在试（[ppc.land 转述 DataDome 和 Arkose 的数据](https://ppc.land/metas-muse-agent-gains-a-signed-id-in-a-quiet-test-datadome-finds/)）。但同一篇写着正当 agent 的访问里只有 2.3% 带有效签名，也没写哪些网站因此放行；还要向 Cloudflare 这类公司申请登记（[说明](https://developers.cloudflare.com/bots/concepts/bot/signed-agents)）。现在做了也没有证据能进前提 6 的网站，所以先不做；等有网站写明放行再提。
- **一律走 Mac。** Mac 睡着就办不了，也没有必要把逛网页都记到你头上。

<a id="consequences"></a>

## 后果和验收

- 网站能认出“还是上次那个访客”，广告和推荐会受影响；清掉就断开。两件事同时往同一家店的购物车放东西，会在同一个购物车里。
- 网站自己清掉的留不住，例如限时占座；填了一半的表也不保证还在。
- 这些资料在浏览器电脑里，不进备份，机器坏了会丢。
- 改 [ADR 0350](0350-the-signed-out-browser-asks-only-before-actions-with-consequences.md) 里“每件事用一个新资料目录、闲置 15 分钟就整个删掉”的说法和工具说明里的“每件事用完就清空”；改 ADR 0330 里接手卡到期作废的做法。
- 正向：登录着的店，东西出现在你账号的购物车里；没登录的店，放进购物车，停掉浏览器电脑再开，点卡片，东西还在；网站拒绝时出卡，点“只这一次”后在 Mac 上办完、关掉标签页。
- 反向：能正常打开的网站不出 Mac 卡；Mac 没连着时不说“正在办”；清掉一个网站后再打开是空的，别的网站不受影响；主人浏览器的登录不出现在公开浏览器里。
