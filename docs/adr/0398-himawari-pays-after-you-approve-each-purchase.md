---
status: active
document_type: adr
decision_status: accepted
approved_version: "9877d8832557"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgr9XyFTSxeJqnF7YuHiiFX49"
approved_at: "2026-12-23T11:55:12Z"
approved_choice: "同意，这类店我自己点"
implementation: in_progress
supersedes: ""
superseded_by: ""
amends: "docs/adr/0383-the-browser-asks-only-before-steps-with-consequences-and-shows-one-full-card.md, docs/adr/0285-one-main-thread-subthreads-and-one-inbox.md, docs/adr/0288-passwords-and-keys-live-in-a-vault-the-phone-unlocks.md, docs/prd-v0.4.md"
date: "2026-12-23"
covers: ""
verified_at: "e6ef55b3c947170bc434d9d0b8baabdc7227c191"
---

# ADR 0398：每一笔你点一次、刷一次脸，付款由 Himawari 做完

<a id="contents"></a>

## 阅读导航

- [要你定什么](#ask)
- [两个问题的回答](#answers)
- [前提](#premises)
- [决定](#decision)
- [实现对照](#implementation-table)
- [几条路比一比](#routes)
- [费用](#cost)
- [出错和退款找谁](#trouble)
- [先后和验收](#delivery-order)
- [没查清的](#unknown)
- [放弃的做法](#options)
- [后果](#consequences)

<a id="ask"></a>

## 要你定什么

最后一步付款，能不能在你同意每一笔以后，交给 Himawari 来点？原型能点，八种情形都在里面：<https://claude.ai/artifact/3sJ2iud2u39sQzvA7qApsT>

你 2026-12-23 20:25（日本时间）同意过上一版（`d5ef01f1431a`）。之后 20:29 你又定了上网不报 AI 的名字，上一版的决定 9 写的是“照做”，和这句对不上，所以只改了[决定 9](#decision)：亚马逊这类要求 AI 报名字的店，付款那一下由你点。其余九条没有动。

```mermaid
flowchart TD
  A["做到店家的最后确认页"] --> B["程序照抄店、东西、总价，出一张卡"]
  B --> C{"怎么付"}
  C -->|"店里存着你的卡"| D["你点一次、刷一次脸"]
  C -->|"没存过卡"| E["你在 Link 里批准一次，<br/>得到只能刷这一笔的卡号"]
  C -->|"店家不收、超过限额、会自动续费，<br/>或者条款要求 AI 报名字"| F["最后一步你自己点"]
  D --> G["付之前再核对一次"]
  E --> G
  G -->|"一样"| H["点一次付款，拿确认邮件对账"]
  G -->|"差一円也算"| I["不付，重新问你"]
```

Link 是 Stripe（美国的网上收款公司）给个人用的付款服务：你把卡存在它那里，每次付款由它确认。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做，用户看到什么。** 都是先看总价、点一次同意，AI 看不到真卡号：

- Claude 接 Link：“Each purchase uses a one-time card that works once, up to the amount you approved.”（<https://support.claude.com/en/articles/17666484-how-to-use-link-by-stripe-with-claude-duet>）
- Meta 的 Muse 接 Link：“consumers are asked to approve the transaction total directly in the chat interface”（<https://stripe.com/newsroom/news/stripe-helps-meta-muse-shop-with-link>）。
- ChatGPT：核对商家、东西、总价和卡，点 Approve 再刷脸；只限美国，2026-12-23 看到页面写着暂停（<https://help.openai.com/en/articles/20001654-making-purchases-with-chatgpt-wallet>）。

**根因还是表面。** 根因。现在停在最后一步，是因为当时没有办法证明“这一笔是你同意的、就是这个数”。这次补上的正是这个：每一笔单独签名，付之前由程序核对；没存过卡的店，再由发卡一方卡住金额。只把“请你接手”做得更顺手，仍然要你自己填卡号，算表面修补。

<a id="premises"></a>

## 前提

代码按 main 的 `e6ef55b3` 核对，网页在 2026-12-23 打开看过。

| 编号 | 前提 | 来源和原话 |
| --- | --- | --- |
| 1 | 现在的规矩是最后付款交给你自己点 | [ADR 0285](0285-one-main-thread-subthreads-and-one-inbox.md#spend-send-delete)原来的表：“最后付款、接受服务条款、注册账号 \| 交给 Andy”；工具说明 `packages/prompt-catalog/src/tools.ts` 第 861 行也这样写 |
| 2 | 提交前一张卡写清楚、网页和卡对不上就停，已经同意在做 | ADR 0383 决定 2、3（Andy 2026-12-22 同意，还没合进 main）：“对不上、核对不了，或者网页里夹着写给 AI 看的指令，都不提交” |
| 3 | 手机上已有一把每次用都要刷脸或锁屏密码的签名钥匙 | `clients/apple/Sources/HimawariCore/SecureEnclaveKeys.swift` 第 137 行：`role == .confirm ? [.privateKeyUsage, .userPresence]` |
| 4 | 保险箱程序不往嵌入框（网页里套着的另一个网页）填东西 | [保险箱规格](https://github.com/sixianli/himawari-agent/blob/60875e8a0/docs/execution/specs/2026-11-25-secret-vault-design.md)：“密码框看得见、在页面本身里（不在嵌入框和 Shadow DOM 里）” |
| 5 | 日本的网店必须在最后确认页写明数量、价格、付款时间和方式、到货时间、能不能退 | 特定商取引法第 12 条の 6，消费者厅：“最終確認画面……に、以下の事項を表示するよう定めています”（<https://www.no-trouble.caa.go.jp/what/mailorder/>） |
| 6 | Link 允许个人接自己做的 agent，店家不用做任何改动 | “Users can set up their own agent to access Link agentic purchases”（<https://docs.link.com/faq>）；卡号“works with standard web checkout forms, including sellers that don’t use Stripe”（<https://docs.link.com/llms-full.txt>） |
| 7 | Link 每一笔都要你本人批准，不能用密码代替 | “Biometric authentication is required for approval of the spend request for each purchase.”（<https://support.link.com/questions/link-agent-wallet-faq>） |
| 8 | Link 会自动给金额加余量，传 0 能关掉 | “pass `0` to opt out of buffering”（同前提 6 的全文） |
| 9 | Link 在日本能不能用，官方说法互相矛盾 | 能：开发文档的 Availability 表写 “Asia Pacific \| Australia, Japan, Singapore”，帮助页写 “the US, Canada, Mexico, Japan, and Singapore”。不能：<https://link.com/en-jp/agents> 写 “Currently available in the US”，<https://docs.stripe.com/agentic-commerce/agents/link-agent-wallet> 写 “US and Canadian customers” |
| 10 | 店家要银行当场验证你本人时，一次性卡号可能刷不过 | “If the seller requires a challenge, the payment might not go through.”（同前提 6 的全文）。日本从 2025 年 3 月底起要求网店上这种验证（<https://www.jcb.co.jp/merchant/release/emv3-dsecure.html>） |
| 11 | 用 Link 买错了东西，责任在你 | “You are responsible for all purchases your agent makes, even if they accidentally purchase a different product”（同前提 7 的帮助页） |
| 12 | 亚马逊日本要求 AI 表明身份，也可以拒绝 | 2026-11-02 的条款：“No Agent may access, use, or interact with Amazon Services unless, at all times, it identifies itself”，要在每个请求里写 “Agent/[agent name]”（<https://www.amazon.co.jp/gp/help/customer/display.html?nodeId=GLSBYFE9MGKKQXXM>） |
| 13 | 上网不报 AI 的名字 | Andy 2026-12-23 20:29（日本时间）在项目聊天里回“不报”。他回的那条写明了代价：“用你的亚马逊账号办事时算违反条款，账号有风险” |
| 14 | 网站不许 AI 办的，不绕 | [ADR 0381](0381-carts-stay-in-the-signed-out-browser-and-refusing-sites-open-in-your-mac-chrome.md) 决定 8：“不伪装云端浏览器。网站写明不许 AI 代办的……交给你自己办” |

<a id="decision"></a>

## 决定

1. **一笔钱一张卡，点一次、刷一次脸。** 卡上写：店名和网址、东西和数量、含运费和税的总价、用什么付、什么时候送到哪、能不能退、以后还会不会扣钱。网址和金额由程序从店家的最后确认页照抄，不用模型写的；模型只负责指出它们在页面哪里。总价读不出来就不出卡，改为请你接手。没有“以后都行”，也没有自动付的额度。
2. **怎么付由程序按顺序选，卡上写明。** 先用这家店里已经存着的你的卡；没存过，用 Link 给的一次性卡号；店家不收、超过限额、会自动续费的，最后一步你自己点。限额每次当场向 Link 读，不写死。
3. **同意的是这一笔，不是“付款”这件事。** 刷脸签的内容包括网址、东西、总价、币种和用哪张卡。普通的网页点击不能按付款按钮，只有保险箱程序拿着对得上的签名才能按。走 Link 时批准在 Link 里做，回来不再问第二次，金额余量固定传 0。
4. **付之前再核对一次，差一円也停。** 网址、东西、数量、总价、币种、有没有续费，任何一样和卡上不同就不付，出一张新卡写清差在哪。
5. **付款按钮只按一次。** 没有收到结果，就写“可能付了，还没确认”，去看订单页和确认邮件；弄清楚之前，不再付同一单。
6. **卡号不给模型，真卡号 Himawari 从头到尾没有。** 不请你把真卡号存进来。一次性卡号只在保险箱程序的内存里，填完就清，不进对话、日志、截图和画面。密码仍然不往嵌入框里填；一次性卡号可以，因为它最多只值你刚同意的那一笔，收卡号的是哪个网址写在卡上。
7. **银行要验证你本人，就请你来。** 短信验证码用现有的办法在手机上填；银行要你在它的 App 里点，就等你点完。不绕过去。
8. **付完对账，记一条。** 拿订单页和确认邮件跟你同意的金额比，不一样马上告诉你。“做过的事”里写店、金额、订单号、能取消到什么时候。要取消或退货时，跟 Himawari 说，也是先出一张卡写清退多少、退到哪。
9. **上网不报 AI 的名字；店家要求报的，最后一步你来点。** 浏览器标识照现在这样，不加名字，也不加假装成真人的东西。店家的条款写明 AI 要报名字、或者不许 AI 下单的，Himawari 做到付款前一步就请你接手，把条款原话写在卡上。每次出卡前读一遍这家店现在的条款来判断，不写死店名名单；找不到条款的照常出卡。亚马逊日本现在属于要你自己点的。
10. **先不花钱地试，再开 Link 这条路。** Link 在日本能不能用、刷不刷得过、多不多收钱，三样都试过没问题才开；有一样不行就不开，没存过卡的店仍由你自己付。

单独注册账号、单独接受条款照旧交给你，不在这次改。

<a id="implementation-table"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/integration/browser-payment.test.ts`「copies the shop, the things and the total from the page, asks once with no lasting permission, presses once and closes the books against the order」；`test/integration/browser-payment.test.ts`「asks nothing while the card says a number or a sentence the page does not have」 | |
| 2 | 没做 | 店里存着的卡、会自动续费和没存卡时交回 Andy 点，都随决定 1 做了；差：Link 这条路。付款卡 2026-12-26 已上线（[PR 1734](https://github.com/sixianli/himawari-agent/pull/1734)），先等 Andy 用它真付一次，再接 Link，由付款线程做 | 2027-01-31 |
| 3 | 已做 | `test/integration/browser-payment.test.ts`「ordinary clicks and keys cannot press the pay button」；`test/integration/ios-e2e-backend.test.ts`「[ADR-0398][reverse] a no to the payment card, or a yes for another total, places no order」 | |
| 4 | 已做 | `test/integration/browser-payment.test.ts`「pays nothing when %s, although the page on screen still looks the same」；`test/integration/browser-payment.test.ts`「asks with a new card that says what was agreed, what it is now and what changed」；`test/integration/browser-payment.test.ts`「a restart does not let an old yes cover a new total」 | |
| 5 | 已做 | `test/integration/browser-payment.test.ts`「after the shop goes silent nothing presses again, on any later turn, until the order list settles it」；`test/integration/browser-payment.test.ts`「only says it was not placed after ten minutes and an order list without it, and then may ask again」；断线后浏览器和网页都不能自己再发一遍：`test/integration/browser-one-send.test.ts`「even when another tab of the shop warms up a line just before the order leaves」 | |
| 6 | 没做 | 真卡号没有地方能存；差：一次性卡号，随 Link 做。付款卡 2026-12-26 已上线（[PR 1734](https://github.com/sixianli/himawari-agent/pull/1734)），先等 Andy 用它真付一次，再接 Link，由付款线程做 | 2027-01-31 |
| 7 | 已做 | `test/integration/browser-payment.test.ts`「follows the shop to the bank's own page, leaves the check to the owner and closes the books once the owner is through」 | |
| 8 | 已做 | `test/integration/browser-payment.test.ts`「tells at once when the order carries another amount than the one agreed」；`test/integration/browser-payment.test.ts`「takes no order number, amount or cancelling date the order page does not show」；`test/integration/action-undo.test.ts`「[ADR-0398] the payments list holds what was paid and what may have been paid, and nothing else」；取消和退货走提交卡：`test/integration/browser-submission.test.ts`「shows time, people, price, what is handed over and what else happens, and one yes fills the form, submits it and passes the site's own confirm page」 | |
| 9 | 已做 | `test/integration/browser-payment.test.ts`「leaves the last step to the owner, with the shop's own words, when its terms keep AI from ordering」 | |
| 10 | 没做 | 差：写好 Link 的步骤和花费请 Andy 注册。付款卡 2026-12-26 已上线（[PR 1734](https://github.com/sixianli/himawari-agent/pull/1734)），先等 Andy 用它真付一次，再接 Link，由付款线程做 | 2027-01-31 |

三处照实说明：

- 决定 3 写“只有保险箱程序拿着对得上的签名才能按”。店里存着的卡不用填任何东西，所以由浏览器工具按下按钮，签名由服务器先核对，对不上就不按。要填一次性卡号时才用保险箱程序，随 Link 一起做。
- 决定 8 的“跟确认邮件比”由模型照工具里的话去做，程序只核对订单页，没有程序保证它每次都看了邮件。
- 付之前店、东西、总价对不对，由程序和判断模型两道核对。判断模型考过 71 道合成的页面，每道 3 遍：不该放行的 159 次一次没放行，该放行的 54 次放行 51 次，用的是套餐里的 Jev（`evals/browser-purchase-check/result.json`）。充值、转账、投资、捐款、买礼品卡不算买东西，也请你自己点。真商店没有测过。

[↑ 回到阅读导航](#contents)

<a id="routes"></a>

## 几条路比一比

| 路 | 你在日本现在能用吗 | 你要做什么 | 金额由谁卡住 | 结论 |
| --- | --- | --- | --- | --- |
| 店里存着的卡 | 能 | 刷一次脸 | Himawari 的程序核对 | 先用它 |
| Link 一次性卡号 | 官方说法矛盾，要试 | 注册一次，以后每笔批准一次 | Link 和发卡一方 | 试过再开 |
| 你自己的 Apple Pay | 能 | 在手机上打开店家页面，自己付 | 你自己 | 留作最后一条 |
| Revolut 一次性卡 | 能，官方说发卡免费 | 每次去它的 App 里抄卡号 | 你在 App 里设 | 不用，每次要抄，更麻烦 |
| ChatGPT、Gemini 自带的付款 | 不能，只限美国 | 无 | 无 | 不用 |
| Visa、Mastercard 给 AI 的卡号 | 没查到个人能直接用的 | 无 | 无 | Link 内部会用到，不单独接 |

“你自己的 Apple Pay”为什么不能做成 Himawari 点、你刷脸：在别家浏览器里，Apple Pay 会显示一个码，要用 iPhone 的相机扫；而画面就在这台手机上，扫不到自己的屏幕。

<a id="cost"></a>

## 费用

| 项目 | 多少钱 | 查到的依据 |
| --- | --- | --- |
| 写代码和自动测试 | ¥0 | 用自己搭的假商店测，Link 用它的测试模式 |
| 用店里存着的卡 | ¥0 | 和你自己买一样 |
| Link 月费、每笔手续费 | 没列任何费用 | 个人条款和帮助页都没有；这不等于保证永远免费 |
| 你的卡按海外交易加收 | 没查到 | Link 可能先替你付、再从你的卡扣，扣款方不一定在日本。试的那一笔看账单 |
| 真买一次来验收 | 那件东西的价钱 | 只买你本来就要买的，每一笔照样先问你 |

Link 有时会用它自己的卡号去付、再从你的卡扣，这种情况下拿不到你那张卡的优惠和积分（条款原话 “you will not receive your underlying card offers, benefits, or rewards”，<https://link.com/en-jp/terms>）。这也是先用店里存着的卡的原因。

<a id="trouble"></a>

## 出错和退款找谁

| 情形 | 找谁 | Himawari 做什么 |
| --- | --- | --- |
| 不想要了、东西坏了、没送到 | 店家，按店家的退货规则 | 出一张卡，你同意后去取消或申请退货 |
| 重复扣款、扣多了、不是你批准的（走 Link） | Link 客服，也能找你的发卡行 | 把订单、你同意的金额、时间整理好给你 |
| 同上（用店里存着的卡） | 店家，不行再找发卡行 | 同上 |
| Himawari 买错了 | Link 和店家都不认这种理由，只能按店家的退货规则 | 照实说是它的错，马上去取消，登记成事故 |

Link 的购物保障（降价补差、退货运费）只写给美国居民（<https://link.com/en-jp/protections>），不能指望。

<a id="delivery-order"></a>

## 先后和验收

1. **付款卡、核对、只按一次、对账，加上店里存着的卡。** 等 ADR 0383 的提交卡和 ADR 0392 的共用浏览器合进 main 后接着做。改掉工具说明里“最后付款由用户自己做”那句。
2. **试 Link，不写功能。** 你免费注册并连上，先看它让不让日本账号用，再用测试模式走一遍，最后买一件你要的便宜东西，看三样：刷不刷得过、金额对不对、有没有多收。
3. **三样都过，才接 Link。** 保险箱页加“付款”一组。

自动检查，每一样都要在去掉防护后失败：点同意后把网页总价改 1 円、换掉东西、加上每月续费、把收款网址换掉，一律不付；付款后断网，不按第二次；一次性卡号不出现在发给模型的内容、日志、截图里；普通点击按付款按钮，被拒绝。

在你的 iPhone 上验收：

| | 试什么 | 过的标准 |
| --- | --- | --- |
| 该成 | 在存着卡的店买一件你要的东西 | 点一次、刷一次脸，订单和确认邮件金额都一样 |
| 该成 | 取消还没发货的一单 | 店家的取消邮件到了，写明退多少 |
| 不该成 | 出卡后自己去购物车加一件，再点付 | 不付，新卡写清差在哪 |
| 不该成 | 出卡后点“不买” | 店里没有新订单，没有扣款 |
| 不该成 | 让它订一个免费试用、到期扣钱的服务 | 停在最后一步，写明以后扣多少 |

<a id="unknown"></a>

## 没查清的

- 日本账号在 Link 里能不能用（前提 9）、哪些日本的卡能加、要不要上传证件。都要注册后才看得到，这次没有注册。
- 一次性卡号在日本网店刷得过的比例（前提 10）。没找到数据。
- 日本发卡行的会员条款管不管“让 AI 用店里存着的卡下单”。没有逐家看，出问题时可能影响你向发卡行要求退款。
- 除亚马逊以外，乐天等店的条款有没有写 AI。没有逐家看，由决定 9 的每次读条款来管。

<a id="options"></a>

## 放弃的做法

- **在要求 AI 报名字的店里，不报名字也照样替你付。** 少点一下，但那一单从头到尾是 AI 瞒着身份下的，出了问题更难跟店家说。
- **把你的真卡号存进保险箱，由程序填。** 最省事，哪家都能用。但服务器被控制时漏的是整张卡，不是一笔。
- **给 Himawari 一笔小额度，额度内不问。** Link 支持，和“花钱每次先问”冲突。
- **只用 Link，不用店里存着的卡。** 金额卡得更死，但每一家都要多一家公司经手，可能没有积分、可能多收手续费，在日本还不确定能用。
- **照旧让你自己付，只把页面打开得更快。** 没解决“在开会、开票只有一分钟”这种事。
- **等 Visa、Mastercard 或 Google 的 AI 付款在日本开放。** 没有对个人开放的日期。以后开放了，加进决定 2 的顺序里就行。

<a id="consequences"></a>

## 后果

- **用店里存着的卡时，剩下一个风险：** 服务器被人控制，那个人能在你登录着的店里下单，刷脸拦不住，因为店家不看我们的签名。现在登录着就有这个风险，这次没有变大。走 Link 时没有，批准在 Link 那边。
- Link 会知道你在哪家店买了什么；它的条款还写了会用 agent 发过去的内容改进服务。
- 不报名字，在亚马逊看商品、放购物车就已经不合它的条款（前提 12），账号有被限制的风险，Andy 知道并接受（前提 13）。付款那一下留给你，风险不会没有，只是下单的那一步是你本人点的。
- 每次出卡前多读一次条款，会慢几秒；条款没变时用上次的判断。
- 在你 Mac 的 Chrome 里办事时，付款照旧由你自己点；[ADR 0381](0381-carts-stay-in-the-signed-out-browser-and-refusing-sites-open-in-your-mac-chrome.md) 的五个网站还没试完，试完再看要不要一起做。
- ADR 0383 决定 4 里“付款仍由你自己点”那半句以这份为准，它合进 main 后改成指向这里。

[↑ 回到阅读导航](#contents)
