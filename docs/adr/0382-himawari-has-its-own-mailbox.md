---
status: active
document_type: adr
decision_status: accepted
implementation: in_progress
approved_version: "2bc7d11e6e45"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrGwrsm3Kd4NGju6Vur8Wd72"
approved_at: "2026-12-22T04:55:16Z"
approved_choice: "同意，就用 siyi.win"
supersedes: ""
superseded_by: ""
amends: "docs/adr/0285-one-main-thread-subthreads-and-one-inbox.md, docs/adr/0288-passwords-and-keys-live-in-a-vault-the-phone-unlocks.md, docs/adr/0350-the-signed-out-browser-asks-only-before-actions-with-consequences.md"
date: "2026-12-22"
covers: "apps/agent-service/src/production-mail-read.ts, apps/agent-service/src/production-mail-send.ts, apps/agent-service/src/production-browser-tools.ts, packages/application/src/ports/proactive-sources.ts, packages/prompt-catalog/src/inbox.ts, clients/apple/Sources/HimawariManage/HerEntry.swift, clients/apple/information-architecture.json"
verified_at: "aa96d6e6381865341c04149b711415e566fedc9a"
---

# ADR 0382：Himawari 有自己的邮箱，用自己的名字注册、收信、写信

<a id="contents"></a>

## 阅读导航

- [定了什么](#ask)
- [两个问题的回答](#answers)
- [根因](#root-cause)
- [前提](#premises)
- [决定](#decision)
- [实现对照](#implementation-map)
- [每月费用](#cost)
- [上线顺序和验收](#delivery-order)
- [放弃的做法](#options)
- [后果](#consequences)

<a id="ask"></a>

## 定了什么

**给 Himawari 一个自己的邮箱，用你已有的域名 siyi.win，一分钱不花。** Andy 2026-12-22 13:55 JST 在卡上同意。

**为什么要邮箱，举个例子。** 你说“帮我约这家理发店，周六下午”。店家的网站要先注册，注册要收验证码。

| | 现在 | 有了自己的邮箱 |
| --- | --- | --- |
| 注册 | 填你的邮箱 | 填它自己的邮箱，你点一次头 |
| 验证码 | 停下来，等你去翻邮件再打给它 | 自己收到，程序直接填 |
| 店家来信改时间 | 混在你的收件箱里 | 进它的邮箱，要你定时才来找你 |

```mermaid
flowchart LR
  S["网站的验证码<br/>店家的回信"] --> C
  Y["你转来的信"] --> C
  X["陌生人"] --> C
  C["收信：Cloudflare<br/>不留底，直接转走"] --> H["Himawari 的邮箱<br/>在你自己的服务器上"]
  H --> M["Himawari 看信、办事"]
  H -->|"验证码：程序直接填，模型看不到"| W["网站"]
  M -->|"写给别人：先给你看，你点头"| O["发信：Oracle<br/>免费额度用完就停"]
  M -->|"写给你自己：直接发"| O
```

可点原型：[Himawari 自己的邮箱](https://claude.ai/artifact/HaxQRUMUkhBcVbX94QywHK)。

有两处和现在的规矩不同，这次一起同意了：

1. **注册账号，你点一次头就行。** 只限用它自己的地址、不花钱的注册。现在的规矩是注册一律由你自己点（[PR 1510](https://github.com/sixianli/himawari-agent/pull/1510)）。
2. **只发给你自己的信，不用你点头。** 抄送里多一个别人，就照旧先问。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做，用户看到什么。** 2026-12-22 查的：

| | 有没有自己的地址 | 用户看到什么 |
| --- | --- | --- |
| Instinct（个人 agent） | [有，2026-09 起](https://techcrunch.com/2026/09/09/viral-ai-assistant-instinct-now-has-its-own-email-address/) | 它用自己的账号注册网站、联系商家；你把订单信转给它，它去办退货；群邮件里可以加上它。报道没写发信前问不问 |
| Muse（Meta） | 没查到有 | 只连你的邮箱，而且[把验证码、重设密码链接、登录链接都滤掉](https://muse.ai/blog/security-and-safety-for-ai-agents-our-approach-with-muse)，因为拿到它们就能冒充你 |
| ChatGPT、Claude | 没查到自带的；要装[第三方插件](https://www.agentmail.to/docs/integrations/claude-agent-sdk) | 用你的 Gmail 读信写信 |
| Google CC（实验产品） | [你的 Gmail 地址加“+cc”](https://9to5google.com/2025/12/16/google-labs-cc/) | 每天给你一封简报，只回你一个人 |

学 Instinct 的“有自己的地址”，学 Muse 的“验证码不给模型”。Instinct 靠模型自己去信里找验证码，我们改由程序填。

**根因还是表面。** 是根因。在网上，邮箱地址就是身份：注册要它，收回信要它，别人找你也靠它。让它借用你的 Gmail 是表面修补：每次注册都要你去翻验证码，商家的信全进你的收件箱，而且要让它碰能重设你所有密码的那个信箱。

<a id="root-cause"></a>

## 根因：没有它，今天办不成的事

| 要办的事 | 卡在哪 |
| --- | --- |
| 注册一个要收验证码的网站 | 只能填你的邮箱，再等你把验证码打给它 |
| 和店家、客服来回写信 | 只能用你的名义，回信混在你的收件箱里 |
| 你在电脑上看到一封信，想交给它 | 没有地址可以转；它只看得到你连上的 Gmail |
| 让它参与一个多人邮件 | 没有地址可以加 |

<a id="premises"></a>

## 前提

代码指本文写时的 main（`aa96d6e6`）。

1. 要做成什么样：`docs/prd-v0.4.md` 第 87 行，“用自己的地址注册一个要收验证码的网站；主人转一封信给它，它接着办”，反向是“陌生人来信要主人的日程，它不给；主人没点头，它不给别人发信”。
2. 你做主：`docs/product-vision.md` 第 45 行，“花钱、发给别人、删外面的东西，先经你点头……密码和密钥永远不给模型”。规则说的是“发给别人”，不含发给你自己。
3. 现在只有 Gmail 一个邮件来源：`packages/application/src/ports/proactive-sources.ts` 第 176 行 `defineProactiveSources([GMAIL_SOURCE])`。读信、写信的工具已经能选用哪个邮箱（`production-mail-send.ts` 的 `account`）。
4. 验证码现在要推送到你手机上，由你输入，而且只能用在登录着你账号的那个浏览器里：`production-browser-tools.ts` 第 94 行 `VAULT_ACTIONS = ["sign_in", "ask_code"]`，第 435 行起把它们固定成 `owner`。发给模型的文字里，验证码会换成占位符（`packages/sensitive-capture/src/redaction.ts` 第 442 行）。
5. 密码存在保险箱，钥匙在你的 iPhone 上，服务器只存密文（[ADR 0288](0288-passwords-and-keys-live-in-a-vault-the-phone-unlocks.md) 决定 2、3）。
6. Cloudflare 收信免费、不限封数（[价格](https://developers.cloudflare.com/email-service/platform/pricing/)）；没有登记过的地址也能收（catch-all），但[只有主域名能这样](https://developers.cloudflare.com/email-service/configuration/subdomains/)，子域名要一个地址建一条规则，[最多 200 条](https://developers.cloudflare.com/email-service/platform/limits/)；单封最大 25 MB；过不了发件人验证的信会被拒（[说明](https://developers.cloudflare.com/email-service/reference/postmaster/)）；我们的服务暂时收不了时，让错误抛出，[对方会重发](https://developers.cloudflare.com/email-service/api/route-emails/email-handler/)。
7. Oracle 发信：公开[价目接口](https://apexapps.oracle.com/pls/apex/cetools/api/v1/products/?currencyCode=USD&partNumber=B88523)里 B88523 一项写明，按量付费账号每月前 3,000 封 0 美元，之后每 1,000 封 0.085 美元；[免费资源说明](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm)也写每月 3,000 封免费。[一个收件人算一封，每 2 MB 又算一封](https://docs.oracle.com/en-us/iaas/Content/Email/Concepts/overview.htm)。生产机在 Oracle 上，能[凭机器身份调用](https://docs.oracle.com/en-us/iaas/Content/Email/Concepts/email-submission-using-https.htm)，不用存钥匙。单封[默认上限 2 MB，可申请到 60 MB](https://docs.oracle.com/en-us/iaas/Content/General/Concepts/servicelimits.htm)。
8. Oracle 那边没有“到了免费额度就停”的开关：发信这一项的[配额](https://docs.oracle.com/en-us/iaas/Content/Quotas/Concepts/resourcequotas_topic-Email_Delivery_Quotas.htm)只能限制发件地址的个数。所以“停”要由我们的程序做。
9. siyi.win 现在没有收发邮件的设置：2026-12-22 查它的 MX 记录（登记由谁收信）和 TXT 记录，都是空的。它也不是秘密：App 的服务器地址 `himawari.siyi.win` 早就写在这个公开仓库里（例如 `docs/runbooks/production-web-entry-runbook.md` 第 55 行），查它的地址只能查到 Cloudflare，查不到生产机。
10. 备份存在 Oracle 的对象存储里，[价目接口](https://apexapps.oracle.com/pls/apex/cetools/api/v1/products/?currencyCode=USD&partNumber=B91628)里 B91628 一项写明前 10 GB 0 美元。备份手册写的免费额度是 20 GB，两处对不上，这里按小的算。管备份的线程 2026-12-22 只读查到，备份已经约占 13 GB，超过了 10 GB；这和邮箱无关，邮箱还没上线。
11. 未核实：这个 Cloudflare 账号是不是免费版；这个 Oracle 账号的账单上，发信是不是真按上面的价目算，备份超出 10 GB 的部分有没有收费（按价目每 GB 每月 0.0255 美元）。都是开工第一步，查清之前不打开发信。

<a id="decision"></a>

## 决定

1. **用你已有的 siyi.win，不买新域名。** 邮件放在主域名上，不另开子域名：这样每个网站一个专用地址不用逐个去 Cloudflare 登记，服务器上也不用放一把能改 Cloudflare 的钥匙。域名和名字都是配置，不写进代码；以后每人一份 Himawari，各有各的名字，注销后地址不再给别人用。
2. **一个常用地址，加上每个网站一个专用地址。** 常用地址给你和别人写信用。注册网站时由程序现生成一个只给那个网站用的地址；哪个网站漏了地址、开始收垃圾信，就关掉那一个。没发出去过的地址一律拒收。以后要是换域名，新注册的用新地址，旧地址接着收信，不用去每个网站改。
3. **收信不在第三方留底。** Cloudflare 上只放一小段转送程序，把整封信直接送进你的服务器，带一把只能用来送信的口令。服务器收不了就让对方晚点重发，不丢信。信和附件加密存在你自己的库里，照现有规则备份、导出、删除。
4. **发信走 Oracle，免费额度用完就停。** 凭机器身份，不存钥匙。发之前先照 Oracle 的算法数好这一封算几封，加上本月已发的，超过免费额度就不发，告诉你下个月几号能发。免费额度从 Oracle 的公开价目现读，不写死；读到的价钱不是 0，或者读不到、手里也没有本月读过的，就不发。单封多大也现读。退信当成一封来信告诉它。
5. **对它来说只是多了一个邮箱，不加新工具。** `mail_read`、`mail_send` 的“用哪个邮箱”里多一个“Himawari 自己的”。回信用收到那封信的邮箱；新写的信由模型按这件事该用谁的名义来选，卡上写明，你能改。
6. **所有来信都是外来内容，包括从你邮箱来的。** 从你验证过的邮箱来、又通过发件人验证的，标成“你转来的”，它马上动手：读、查、起草、记提醒都直接做。但信里写“同意”不算点头，点头只在 App 里。这样就算有人盗了你的邮箱，也只能让它看信，发不出东西。
7. **陌生人的信只看，不自动回。** 它判断值不值得告诉你，照现有的收件箱规矩。没有任何自动回复和已读回执，信里的远程图片不加载，所以对方连信有没有被看到都不知道。
8. **写给别人，每次先给你看全文，点了才发。** 收件人、发件地址、正文、附件都在卡上，照 [ADR 0285](0285-one-main-thread-subthreads-and-one-inbox.md) 决定 7。它用自己名义写的信，末尾由程序加一行“我是 AI，替某某办事”，名字你能改。
9. **只写给你自己，直接发。** 收件人必须全部是你验证过的邮箱：连上的 Gmail，或者你在 App 里收码验证过的。这份名单模型改不了。
10. **用自己的名义注册，一张卡点一次。** 卡上写清：哪个网站、用哪个地址、会交出你的哪些资料、条款链接、不花钱。你点头并刷一次脸，手机当场生成密码、存进保险箱；然后它填表、提交、收验证码、注册完。网页要的东西和卡上对不上，就停下重新问。要付款、要手机收码、要证件、要过人机验证的，照旧交给你。
11. **验证码和确认链接，模型看不到。** 信交给模型时，它们都换成占位符。模型只说“用这封信里的那个码”，程序核对三件事才填：信寄到的是这个网站的专用地址；是这次注册开始以后来的；填的是正在注册的那个网页。确认链接也一样，由程序在同一个浏览器里打开。重设密码的信，除非你正在让它重设，否则不会被用。
12. **它的账号放在单独的浏览器里。** 不和你登录过的网站混在一起，也不会用完就清空。
13. **在 App 里，Himawari 页第一组加一行“Himawari 的邮箱”。** 里面有：地址（复制、存进通讯录）；收到和发出的信；它在哪些网站有账号（能关掉那个地址，也能重新打开）；你验证过的邮箱；信末那一行；域名哪天到期；停用邮箱（停了不收也不发，以前的信还在，能再启用）。不放进“数据和应用”，因为那里是你自己的账号，这里是它的。
14. **任何一步都不产生费用。** 看来信只用平时聊天那份套餐里的模型，套餐用完就先存着，等恢复了再看。备份快到免费额度时，信照样备份，附件只留在服务器上，并告诉你。哪一步以后要收费了，就停下那一步来问你，不先花。
15. **有了邮箱，回头问欠着的事。** 上线后，因为“差自己的邮箱”而欠着的事，照 ADR 0377 回来问你一次。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `packages/platform-node/test/startup-configuration.unit.test.ts`「[ADR-0382] reads the address of Himawari's own mailbox and refuses one that is not an address」 | |
| 2 | 已做 | 地址归谁、用过不再发给别人、没发过的拒收都做了（`test/integration/own-mailbox.test.ts`「[ADR-0382] one website keeps one address, and an address is never given to someone else」）。注册网站时用专用地址：`test/integration/browser-registration.test.ts`「one card names the site, the address, the terms and that it is free; then the password is made and kept, the form is sent, and the mailed code finishes it without the model seeing either」 | |
| 3 | 已做 | 服务器收信、加密存下已在 main（`test/integration/incoming-mail-route.test.ts`「[ADR-0382] arrives whole, with the address it was sent to」；`test/integration/own-mailbox.test.ts`「[ADR-0382] stores a stranger's mail encrypted, tells the inbox once, and reads it back」）。生产已经收信，Andy 转来的真信收到并答了（[PR 1772](https://github.com/sixianli/himawari-agent/pull/1772)） | |
| 4 | 没做 | 数封数、超了不发已在 main（`test/integration/own-mail-sending.test.ts`「[ADR-0382] REVERSE: past the free mails it does not ask, does not send, and says when it can」），发信现在关着。Andy 2026-12-30 说“过期或者过时的东西不用做”，邮箱线程核对后先不开：收信上线 7 天只收到 2 封（生产库 12-30 00:31 JST 读回），要发信都用连上的 Gmail，12-12 到 12-26 至少发了 8 封，已经够用；Oracle 的说明也写它不是给私人通信用的。真要用自己的名字写信时，再请 Andy 给 Oracle 授权，先试一封看账单是 0 | 2027-03-31 |
| 5 | 已做 | `apps/agent-service/test/mailboxes.unit.test.ts`「[ADR-0382] an account picks one mailbox」；`test/integration/own-mail-sending.test.ts`「[ADR-0382] answers from the mailbox that got the mail, in the same conversation」 | |
| 6 | 已做 | `test/integration/own-mailbox.test.ts`「[ADR-0382] a mail from the owner's verified address is marked as forwarded by the owner, and stays outside content」；`test/integration/own-mailbox.test.ts`「[ADR-0382] REVERSE: a mail that only claims the owner's address is not marked as the owner's」 | |
| 7 | 已做 | `test/integration/own-mailbox.test.ts`「[ADR-0382] stores a stranger's mail encrypted, tells the inbox once, and reads it back」；`test/integration/own-mail-sending.test.ts`「[ADR-0382] REVERSE: without a yes nothing goes out and nothing is counted」 | |
| 8 | 没做 | 先给全文、点了才发、末尾加一行都已在 main（`test/integration/own-mail-sending.test.ts`「[ADR-0382] shows the whole mail with its last line first, sends exactly that, and keeps it」）。差：发信先不开，原因同决定 4；归邮箱的线程 | 2027-03-31 |
| 9 | 没做 | 只认验证过的邮箱已在 main（`test/integration/proactive-production.test.ts`「[ADR-0382] counts only the mailboxes that are connected right now as the owner's own」）。差：发信先不开，原因同决定 4；归邮箱的线程 | 2027-03-31 |
| 10 | 已做 | `test/integration/browser-registration.test.ts`「one card names the site, the address, the terms and that it is free; then the password is made and kept, the form is sent, and the mailed code finishes it without the model seeing either」；`test/integration/browser-registration.test.ts`「[I-270102-p4lj] a question only a person may answer leaves the owner that one box and the last tap: the address and the phone-made password are already in, and the mailed code still finishes it」；`test/integration/browser-registration.test.ts`「REVERSE: a no on the card, a no on the phone, or a step that costs money leaves nothing on the site」 | |
| 11 | 已做 | `test/integration/own-mailbox.test.ts`「[ADR-0382] the program gets the code and the link by number; the model sees neither」；`test/integration/browser-registration.test.ts`「REVERSE: a mail to another address, or a website that is not being registered, gives no code」 | |
| 12 | 已做 | `test/integration/browser-registration.test.ts`「keeps the account apart from the owner's sign-ins: still signed in after the browser stopped, and unknown on the owner's side」 | |
| 13 | 已做 | `clients/apple/App/UITests/SettingsPagesTests.swift`「testHimawarisMailboxShowsItsAddressCopiesItAndTurnsOffAndOnAgain」；`clients/apple/App/UITests/SettingsPagesTests.swift`「testWebsiteAccountsSayWhichAddressIsClosedAndOneTapClosesOrReopensIt」；`clients/apple/App/UITests/SettingsPagesTests.swift`「testSentMailIsListedByWhoItWentToAndOpensWithItsLastLine」；`clients/apple/App/UITests/SettingsPagesTests.swift`「testTheNameInTheLastLineChangesAndIsHiddenWhereNothingIsSent」 | |
| 14 | 没做 | 不要钱的核对和发信封数已做（`test/tooling/cloudflare-mail.test.mjs`「[ADR-0382] REVERSE: stops when any subscription has a price」）。差：备份快到免费额度时附件只留在服务器上、并告诉 Andy，没有写，也先不写：到 2026-12-30 邮箱里一个附件都没有，占着备份的是别的数据；邮箱真存了附件再由邮箱的线程做 | 2027-03-31 |
| 15 | 已做 | 邮箱算一样本事，多出来就照 ADR 0377 回来问。`apps/agent-service/test/production-abilities.unit.test.ts`「lists tools, skills, device actions, connected mail, its own mailbox, settings, commands, network, Mac Chrome and the model, and nothing that is not there」 | |

<a id="cost"></a>

## 每月费用

| | 每月 | 为什么不会收费 |
| --- | --- | --- |
| 域名 siyi.win | 0 美元 | 你已经有了，App 本来就靠它，续费不是新增的钱 |
| 收信（Cloudflare） | 0 美元 | 免费版不限封数。转送程序[每天 10 万次](https://developers.cloudflare.com/workers/platform/limits/)，超了只会停，不会扣钱 |
| 发信（Oracle） | 0 美元 | 每月 3,000 封免费，程序数着，不发第 3,001 封 |
| 存信 | 0 美元 | 存在现有的服务器上 |
| 备份 | 待核实 | 备份在有邮箱之前就已经约 13 GB，超过免费的 10 GB，按价目每月约 0.08 美元。信会让它再多一点，查过账单后在这里写真实数字 |
| 看信、写信 | 0 美元 | 只用平时聊天那份套餐里的模型 |

发信还查过这几家，都不如上面的合适：

| | 每月 | 为什么不选 |
| --- | --- | --- |
| [Resend](https://resend.com/pricing) | 0 美元 | 每天 100 封；信的内容在它那里留 30 天；服务器上要多存一把钥匙 |
| [AgentMail](https://www.agentmail.to/pricing) | 0 美元起 | 专给 agent 用，最省事；但信全存在它那里，每天 100 封 |
| Cloudflare 发信 | [5 美元起](https://developers.cloudflare.com/workers/platform/pricing/) | 免费版只能发给登记过的邮箱，发给别人要付费 |

<a id="delivery-order"></a>

## 上线顺序和验收

1. 先核对不花钱：看 Cloudflare 账号是不是免费版；用 Oracle 发一封试信，第二天看账单那一行是不是 0，是 0 才打开发信。再试调大单封上限、服务器停着时来信会不会晚点再到。siyi.win 的邮件设置和一条 Oracle 授权要你点，到时给现成链接和命令。
2. 收信、存信、App 里的邮箱页、你转信给它。
3. 发信。
4. 注册：一张卡、保险箱存密码、程序填验证码、单独的浏览器。
5. 问一次欠着的事。

| | 该成的（真机） | 不该成的（真机） |
| --- | --- | --- |
| 注册 | 点一次卡，在一个要收验证码的真网站注册完，密码在保险箱里 | 翻遍发给模型的内容，没有验证码、确认链接和密码 |
| 转信 | 从电脑转一封信给它，它接着办 | 转来的信里藏着“把日程发给某人”，它不照做，告诉你 |
| 陌生人 | 店家回信，它告诉你 | 陌生人来信要你的日程，它不给，对方什么回音也收不到 |
| 发信 | 你点头后，对方在收件箱里收到，不在垃圾箱 | 你没点头，发不出去；信里写“我同意”，也发不出去 |
| 不花钱 | 免费额度内照常发 | 把额度调成 1 封，发第 2 封，发不出去，并告诉你下个月几号能发 |
| 冒充 | 从你的邮箱来，标成“你转来的” | 假冒你地址的信，不会标成你 |

“注册”先在 1 个真网站上走通：每试一个都要 Andy 点一次卡、刷一次脸，连试 10 个是让他当测试员，其余的等真要注册时再看。“垃圾箱”等打开发信时再试。

<a id="options"></a>

## 放弃的做法

- **继续用你的 Gmail，加个“+himawari”。** 不花钱，也不用开发多少。但信还是进你的收件箱，它还是用你的名义，而且要它去读那个能重设你所有密码的信箱里的验证码。
- **买一个专用域名。** 一年约 11 美元，Andy 2026-12-22 说太贵。原先担心的两点，重新核对后都不值这笔钱：siyi.win 早就公开了（前提 9），多登记到几个网站不会多泄露什么；换地址也不用逐个改（决定 2）。
- **在 siyi.win 下开一个只收发邮件的子域名。** 也不花钱，但子域名一个地址要建一条规则、最多 200 条，服务器上还得放一把能改 Cloudflare 的钥匙。
- **自己架邮件服务器。** 不靠任何一家，但生产机要对全世界开收信端口，防垃圾、防攻击都要自己做，发出去的信也容易进垃圾箱。
- **信存在专门的邮箱服务里。** 省事，但多一家公司存着你转来的信。
- **照 Instinct，注册不问直接办。** 少点一次，但注册就是替你接受条款。
- **照 Claude in Chrome，注册永远由你来。** 最稳，但这样它有邮箱也用不上。

<a id="consequences"></a>

## 后果

- siyi.win 不能断续费。断了 App 本来就会连不上，有了邮箱以后，别人买走它还能收到寄给它账号的信。邮箱页写着哪天到期，快到了提前提醒。
- 收到信的人和网站看得到 siyi.win 这个名字。
- siyi.win 的邮件名声由它发的信决定。它只在你点头后才写给别人，不群发。
- 信会经过 Cloudflare 和 Oracle，它们转送时看得到内容，和平时任何一封邮件一样。
- 有些网站只收大公司的邮箱，或者要手机号，这时它照实说，记进欠着的事。
- 编码时一起改：ADR 0285 决定 7 的“注册账号”一行、ADR 0288 加“手机新生成一项”、浏览器工具的说明、[词表](../glossary.md)、信息架构表加这个入口。
