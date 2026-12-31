---
status: active
document_type: adr
decision_status: accepted
approved_version: "b695449a737d"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrFBkWG66YhsqTLx1hGTCGie"
approved_at: "2026-12-31T12:34:52Z"
approved_choice: "同意(b695449a737d)"
implementation: implemented
supersedes: ""
superseded_by: ""
amends: "docs/adr/0288-passwords-and-keys-live-in-a-vault-the-phone-unlocks.md, docs/adr/0305-recognizing-and-masking-secrets.md"
date: "2026-12-25"
covers: ""
verified_at: "ae41e3220090dc9df56b72342f327ea0b7857e55"
---

# ADR 0409：密码打进输入卡，不打进聊天

<a id="contents"></a>

## 阅读导航

- [要你定什么](#ask)
- [两个问题的回答](#answers)
- [决定](#decisions)
- [小模型还值不值得做](#small-model)
- [改完还剩什么拦不住](#limits)
- [前提](#premises)
- [实现对照](#implementation-table)
- [先后和验收](#delivery-order)
- [没查清的](#unknown)
- [放弃的做法](#options)
- [后果](#consequences)

<a id="ask"></a>

## 要你定什么

文件密码可以存，下次来了别的文件，刷一次脸就开，行不行？新加的四种情形都能点：<https://claude.ai/artifact/9gnhnrqshmfLdtfj9TLQ5r>

其余部分（密码一律打进弹出的输入卡，聊天框里像密码的先停一下再发）你 2026-12-25 已经同意，也已经上线，这次不动。

```mermaid
flowchart LR
  A["Himawari 要用密码，<br/>或者你说想给它一个"] --> C["输入卡"]
  B["你直接打进聊天"] --> H{"手机上先看：<br/>像不像密码"}
  H -->|"不像"| S["照常发"]
  H -->|"像"| Q["停住，还没发出去"]
  Q -->|"你说不是"| S
  Q -->|"是"| C
  C --> W["填进正开着的登录页"]
  C --> F["打开这一份文件"]
  F -.->|"你打开开关"| V
  C --> V["手机上加密，存进保险箱"]
  V -->|"下次刷一次脸"| F
  C -.->|"只说：填好了，或者没给"| M["模型"]
```

“保险箱”是设置里“密码”那一页背后已有的功能（[ADR 0288](0288-passwords-and-keys-live-in-a-vault-the-phone-unlocks.md)）：密码在手机上加密，服务器只存打不开的密文，每次用都要你刷脸。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做，用户看到什么。** 都是停下来、弹出单独的输入框，不在聊天里收：

- ChatGPT：“Never paste passwords, security codes, or payment details into the conversation.”走到登录页就停，弹出安全登录表，“The username and password entered there are not visible to the model”（[官方帮助页](https://help.openai.com/en/articles/20001280-using-cloud-browser-in-chatgpt)）。
- Claude：“requests the credential from 1Password instead of asking you to type it”，你用指纹或刷脸批准（[官方帮助页](https://support.claude.com/en/articles/15936181-get-started-with-1password-for-claude)）。1Password 是一个存密码的软件。
- Meta 的 Muse：“What you enter goes straight to secure storage and is not visible to your main agent”（[官方文章](https://muse.ai/blog/security-and-safety-for-ai-agents-our-approach-with-muse)）。

- 文件密码：苹果的 Pages 设密码时可以勾“Remember this password in my keychain”，“so you don't have to type the password each time”，或者改用指纹打开（[Mac 官方文档](https://support.apple.com/guide/pages/password-protect-a-document-tanca246d3ac/mac)）；iPhone 有刷脸或指纹的，“you can use it to open password-protected documents”（[iPhone 官方文档](https://support.apple.com/guide/pages-iphone/tanca246d3ac/ios)）。都是你选了才存。Claude 的接口只收没有密码的 PDF：“Standard PDF (no passwords/encryption)”（[官方文档](https://platform.claude.com/docs/en/build-with-claude/pdf-support)）；ChatGPT 没查到官方说明。

没查到这三家会在你把密码打进聊天时先拦住，它们只写了“别这么做”。先停一下、让你一点就能照常发，是照 GitHub 的做法：它“blocks pushes that contain secrets before they reach your repository”，说明理由就能放行（[官方文档](https://docs.github.com/en/code-security/concepts/secret-security/push-protection)）。

**根因还是表面。** 根因。现在密码漏给模型，是因为它先进了聊天，服务器再从文字里猜哪一段是密码；猜总有猜不中的。这次让密码不进聊天，就不用猜。继续加猜的规则，算表面修补。

<a id="decisions"></a>

## 决定

1. **只有一张输入卡。** 浏览器里的“输入账号密码”、设置里的“手动加”和这次新加的，合成同一张。用苹果的密码输入框，能从苹果“密码”App 里直接选。验证码那张卡和刷脸批准那张卡不变。
2. **密码只有三个去处。** 填进正开着的登录页；打开指定的那一份文件；在手机上加密，存进保险箱。填和打开都由程序做，模型写的命令里拿不到密码，结果里出现密码也遮掉。只用一次的，用完就从内存里清掉，服务重启了就重新问你。
3. **要用时卡自己出来。** Himawari 走到要密码的地方，或者你说想给它一个密码，卡就出现在聊天里。卡上写的网站和文件名由程序填，不用模型的话。你可以点“先不给”，卡没有时限。模型只知道你填好了，还是没给。
4. **登录网站时，“存进保险箱”默认打开；打开文件时默认关。** 免得同一个网站让你打两遍。开关你随时能拨。存过文件密码以后，下次打开别的文件，卡上多一行“刷脸，用存过的密码打开”：刷一次脸，程序拿最近用过的几个文件密码（数量照保险箱一次批准的上限，现在是 8 个）去试，都不对就请你填一次。没存过就没有这一行。
5. **聊天框里像密码的先停一下。** 单独一串、又有字母又有数字或符号的，和“密码：”“密码是”后面跟着一串的，都在手机上停住，你选“存起来”或“照常发”。有卡在等你时，单独一个英文词或一串数字也停。选了存，密码搬进卡里，不用重打；那句话里其余的字照发。手机和 Mac 一样。判断在你的设备上做，用和服务器同一套规则、同一份考题。
6. **不能用的不收。** 保险箱收两种：网站密码，和从打开文件的卡上存下来的文件密码。文件密码用当时的文件名记着，只能用来打开文件，填不进网页；每次用都要你刷脸，在“密码”页能换、能删、不能看。“手动加”只收网站密码。程序用的 key 现在存了也没处用，先从“手动加”里拿掉，等 ADR 0288 第四步做完再放回来；已经存的不动。只想自己记的（例如家里的 Wi-Fi），告诉你放苹果“密码”App。
7. **语音和 LINE 里不收密码。** 只说“手机上有张卡，请在那里填”。
8. **服务器上现有的遮盖照旧。** 它是最后一道，管你选了“照常发”、贴进来的长文字和收到的邮件。

<a id="small-model"></a>

## 小模型还值不值得做

不值得，做完这个就不做它。小模型是在服务器上猜“这串是不是密码”，现在改成在手机上直接问你，你的回答比它准。它也补不上剩下的缺口：试过的那个（`newmean-ai/pii-small`）认得出 `Blue7River` 这样的，普通词一样认不出。

只有一种情况回头再看：上线后发现误停太多。那时把它放在手机上减少误停，而不是放在服务器上。

<a id="limits"></a>

## 改完还剩什么拦不住

| 你怎么给密码 | 现在 | 改完 |
| --- | --- | --- |
| 先发 `Blue7River`，再说这是密码 | 模型看到了 | 发出去之前就停下 |
| 密码是普通词，打进卡里 | 登录网站以外没有卡可打 | 看不到 |
| 密码是普通词，打进聊天，没提“密码”也没有卡在等 | 模型看到了 | **还是看到** |
| 有卡在等你，却在聊天里打一个中文词 | 模型看到了 | **还是看到** |
| 截图、照片里有密码 | 模型看到了 | **还是看到**，这次不管 |

单独发一个型号或快递单号（例如 `RTX4090`）也会停一次，点“照常发”就走；放在一句话里不会停。

<a id="premises"></a>

## 前提

1. 你 2026-11-28 定的硬规则，写在 [产品愿景](../product-vision.md) 第 45 行：“密码和密钥永远不给模型。”
2. 现在认不出的两种，[ADR 0305](0305-recognizing-and-masking-secrets.md#consequences) 写着：“密码本身像普通词的”“先发密码、后说‘这是密码’的，第一次会漏”。
3. **在聊天里打密码，现在对 Himawari 没用。** 发给模型前换成占位符，模型用工具时，工具收到的也是占位符：`packages/runtime-pi/src/egress-context.ts` 第 37 行只对 `block.type === "text"` 换回原文。2026-12-25 用编造的密码跑过一遍，回答里换回来了，工具参数里没有。ADR 0305 原来写“工具收到的都是原文”，写错了，随本文改正。
4. 登录网站的卡已经有：[写这份方案时的登录卡](https://github.com/sixianli/himawari-agent/blob/ae41e3220090dc9df56b72342f327ea0b7857e55/clients/apple/Sources/HimawariManage/Vault/BrowserSignInSheet.swift)第 13 行 `@State private var save = false` 是“存进保险箱”开关默认关着。它只在登录页开着时收：`apps/agent-service/src/production-browser-tools.ts` 第 834 行 `BROWSER_SIGN_IN_NOT_PENDING`。
5. “用到才问”答应过、还没做：保险箱页写着“不先加也行：Himawari 用到一个没存过的网站时会来问你”（`VaultStrings.swift` 第 30 行），[规格](https://github.com/sixianli/himawari-agent/blob/60875e8a0/docs/execution/specs/2026-11-25-secret-vault-design.md)第 143 行写“还没做”。本文做的就是这一件，加上文件和聊天框。
6. 存了 key 没处用：从保险箱取值的 `requestRelease` 只有浏览器登录一处在调（`production-browser-tools.ts` 第 1796 行），ADR 0288 决定 5 的“出口守门程序”没做。
7. 有密码的文件现在打不开：在 `apps` 和 `packages` 里没找到任何处理加密 PDF、压缩包的代码。
8. 没有时限的卡已经有先例：[ADR 0381](0381-carts-stay-in-the-signed-out-browser-and-refusing-sites-open-in-your-mac-chrome.md) 决定 4“留给你的那一步不设时限”。
9. 生产上 2026-12-24 查过两遍：9254 条消息里，修好的那种漏法漏过 0 个，另有 1 处疑似是“先发后说”，等你看。所以这件事不急，但那种漏法真有可能发生过。
10. 打开过的文件不用再要密码：`packages/prompt-catalog/src/password-asks.ts` 第 14 行写着“打开的那份会放在原文件旁边”。所以存文件密码的用处在下一份。
11. 保险箱现在只有两种：`packages/application/src/ports/vault.ts` 第 5 行 `["login", "api_key"]`，每一项至少要有一个网站（`packages/application/src/services/vault-service.ts` 第 183 行）；一次批准最多管 8 项（同一个 `vault.ts` 第 28 行 `itemsPerRequest: 8`）。所以要加第三种，刷脸批准沿用现有那一套，签名里盖住的从网站换成这张卡。

<a id="implementation-table"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `clients/apple/App/UITests/ChatPasswordTests.swift`「testAPlainWordStopsWhileACardWaitsAndGoesIntoThatCard」 | — |
| 2 | 已做 | `clients/apple/App/UITests/ChatPasswordTests.swift`「testALockedFileAsksForItsPasswordOnlyAndAWrongOneIsAskedAgain」 | — |
| 3 | 已做 | `clients/apple/App/UITests/ChatPasswordTests.swift`「testSavingAPasswordFirstAlreadyNamesTheSiteAndNotNowTakesTheCardAway」 | — |
| 4 | 已做 | `clients/apple/App/UITests/ChatPasswordTests.swift`「testASavedPasswordOpensTheNextFileWithoutTyping」「testWhenNoSavedPasswordFitsTheCardAsksForItOnce」，`test/integration/password-ask.test.ts` | — |
| 5 | 已做 | `clients/apple/App/UITests/ChatPasswordTests.swift`「testAPasswordStopsBeforeItIsSentAndGoesIntoTheVaultInstead」 | — |
| 6 | 已做 | 网站密码：`clients/apple/App/UITests/EndToEndTests.swift`「testAddingByHandTakesOnlyWebsitePasswords」；文件密码：`clients/apple/App/UITests/SettingsPagesTests.swift`「testTheVaultListsFilePasswordsThatCanBeReplacedOrDeletedButNotSeen」 | — |
| 7 | 已做 | `test/integration/chat-apps-line.test.ts`「[ADR-0409] says the password goes into the card on the phone, once, and nothing about it without a card」 | — |
| 8 | 已做 | `packages/application/test/model-egress-split-passwords.unit.test.ts`「[ADR-0409] still masks what the owner chose to send anyway: %s」；打进卡里的查过模型请求、聊天记录、文件、推送、日志：`test/integration/ios-e2e-backend.test.ts`「[ADR-0409] a password typed into the card is nowhere in what the model got, the chat, the stored files, the notifications or the logs」 | — |

<a id="delivery-order"></a>

## 先后和验收

“等你同意”那一页（[PR 1526](https://github.com/sixianli/himawari-agent/pull/1526)）和共用浏览器（[ADR 0392](0392-one-browser-shared-by-you-and-himawari-that-shows-up-and-answers-your-touch.md)）正在改卡片那几个文件，等它们合进去再动这几处。

1. 先做聊天框里停一下。它不碰上面两件，也最先堵住漏法。打开之前只读地数一遍生产上的消息：会停下的超过百分之一，就先收窄规则。
2. 再做一张卡和三个去处。
3. 最后做语音、LINE 和“手动加”的收拾。

验收要在真 App 上看到：

- 该停：单独发 `Blue7River`，发送前停住，服务器没有收到。
- 不该停：“好的”“帮我查 RTX4090 多少钱”“密码是什么时候改的？”直接发出。
- 有密码的 PDF，填对能读到内容，填错会再请你填；用特殊的假密码全程查一遍，发给模型的内容、聊天记录、日志、推送里都没有它。

<a id="unknown"></a>

## 没查清的

两条都查清了（2026-12-30）：

- **从苹果“密码”里选的时候，苹果不告诉 App 选中的是哪个网站的密码。** 苹果的文档里，自动填充只按输入框的种类把字填进去（[输入框怎么接自动填充](https://developer.apple.com/documentation/security/enabling-password-autofill-on-a-text-input-view)）；App 主动去要时，拿到的 [ASPasswordCredential](https://developer.apple.com/documentation/authenticationservices/aspasswordcredential)（苹果交给 App 的一份账号密码）也只有 `user` 和 `password` 两项，没有网站。这是照文档查的，没在真机上试。所以“网站对不上”的警告做不成，已从[苹果设备规格](../execution/specs/2026-11-11-apple-device-body-design.md)里去掉。代替它的是：卡上的网站由程序填，写明这个密码会填进哪里；存的时候也记在这个网站名下。选错了别家的密码，程序认不出来，要靠你看一眼。
- **先停一下在生产上会误停多少条。** 上线前只读数过：389 条消息里会停 1 条，没到百分之一，规则不收窄。

<a id="options"></a>

## 放弃的做法

- **在服务器上加小模型认密码。** 理由见[上面](#small-model)。
- **让模型判断是不是密码。** 请它判断，它就已经看到了。
- **聊天框改成一律不许发像密码的。** 型号、单号也长这样，不留“照常发”会挡住正常的话。
- **把密码换回原文交给模型写的命令。** 被网页里的坏话骗一次，命令就能把密码换个写法带出来，遮盖认不出。
- **文件密码默认就存。** 多数文件只开一次，存下来的用不上；每月都来的（例如工资单）你自己打开开关。
- **文件密码干脆不让存。** 每月同样密码的文件要你每次重打。
- **让你自己挑用哪个存过的密码。** 刷脸时交给服务器的密码更少，但你得记得哪个文件配哪个，多点一次。本机试错不会锁文件，所以直接试。
- **只认同一份文件。** 打开过的那份已经放在原文件旁边，再问不用密码；真正省事的是下一份。

<a id="consequences"></a>

## 后果

- 你多做的：第一次给密码要点开一张卡；偶尔单独发型号时多点一下。
- 你少做的：给过的网站不用再打；有密码的文件能直接打开，存过密码的刷一次脸就开；不用自己去设置里找“手动加”。
- 刷一次脸，最多 8 个存过的文件密码会一起短暂经过服务器内存，试完就清掉；网站密码不在里面。
- 只用一次的密码会短暂经过服务器内存，和现在登录网站时一样；存进保险箱的，服务器只收到密文。
- 点了“照常发”的，会和今天一样留在聊天记录里。

[返回目录](#contents)
