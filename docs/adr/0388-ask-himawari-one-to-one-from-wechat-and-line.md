---
status: active
document_type: adr
decision_status: accepted
approved_version: "0af9c7eba4fd"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgr2xVLaf8vSTjDxFcfDQo5ns"
approved_at: "2026-12-22T06:12:58Z"
approved_choice: "同意，微信和 LINE 都做一对一"
implementation: in_progress
supersedes: ""
superseded_by: ""
amends: "docs/adr/0229-native-apple-clients-and-device-api.md"
date: "2026-12-22"
covers: "apps/agent-service/src/production-inbox.ts, apps/agent-service/src/production-owner-messages.ts, apps/agent-service/src/context-external-content.ts, scripts/delivery-mode/cloudflare-public-paths.json, clients/apple/information-architecture.json"
verified_at: "aa96d6e6381865341c04149b711415e566fedc9a"
---

# ADR 0388：在微信和 LINE 里一对一找 Himawari 办事

<a id="contents"></a>

## 阅读导航

- [要你定什么](#ask)
- [值不值得做](#worth)
- [两个问题的回答](#answers)
- [前提](#premises)
- [决定](#decision)
- [实现对照](#implementation-map)
- [各家聊天软件让不让](#platforms)
- [费用](#cost)
- [上线顺序和验收](#delivery-order)
- [做到哪了](#status)
- [放弃的做法](#options)
- [后果](#consequences)

<a id="ask"></a>

## 要你定什么

**要不要在微信和 LINE 里各加一个能一对一发消息的 Himawari。** 群里直接 @ 它，微信官方没有开放，做不到；LINE 能做，但不推荐。

```mermaid
flowchart LR
  G["微信群、LINE 群里的一条消息"] -->|"长按，转发"| D
  S["你想到一件事"] -->|"直接打字、发语音"| D
  D["微信或 LINE 里<br/>你和 Himawari 的一对一聊天"] --> M["App 里那一个主对话"]
  M -->|"回答发回你问的地方"| D
  M -->|"要花钱、发给别人、删东西"| A["推到 App，你点头才办"]
  O["别人"] -.->|"发什么都没反应"| X["不进主对话"]
```

可点原型：[在微信和 LINE 里找 Himawari](https://claude.ai/artifact/SQ34stP99ozmtNAfFYbUy7)。

有三处和现在的规矩不同，同意就一起改：

1. [PRD v0.4](../prd-v0.4.md) 把“微信和 Telegram”列在“这一版不做”，这是 2026-12-22 早上刚同意的。
2. [ADR 0229](0229-native-apple-clients-and-device-api.md) 决定 9 写了“不用 Telegram 机器人”，当时的理由是对话会存在别家服务器上。
3. 你在微信、LINE 里问的话和得到的回答，腾讯和 LINE 的服务器会经手，看得到内容。

<a id="worth"></a>

## 值不值得做

**不是刚需，但有一半值得做。**

| 你要做的事 | 现在 | 做了以后 |
| --- | --- | --- |
| 换个地方和它聊天 | App 更好：回答边写边显示，能直接点头，能打开文件 | 没有多得到什么 |
| 把聊天里别人发的一句话、一个文件交给它 | 截屏再分享，或者复制、切到 App、粘贴 | 长按转发，两下 |
| 在没装 App 的电脑上找它 | 找不到 | 电脑版微信、LINE 里就能找，**微信电脑版行不行没核实** |
| 群里大家一起问它 | 没有 | LINE 自己的 AI 从 2026-12-07 起已经能在群里 @，免费 |

真正补上的是第二行：事情发生在聊天软件里，把它搬出来很麻烦。所以做一对一，不做群。它不挤掉 PRD 里排在前面的邮箱和电话。上线两周后按实际使用决定留不留，见决定 13。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做，用户看到什么。** 2026-12-22 查的：

| | 在哪 | 用户看到什么 |
| --- | --- | --- |
| Muse（Meta 的个人 agent） | [WhatsApp 和自家 App](https://about.fb.com/news/2026/09/introducing-muse-personal-ai-agent/) | 像和一个联系人聊天，一对一；敏感动作先问 |
| Manus | [Telegram](https://manus.im/blog/manus-agents-telegram)、LINE、Slack | 加好友，直接发任务，一对一 |
| Claude | [Slack](https://claude.com/docs/claude-tag/concepts/personal-connectors.md) | 能私聊，也能在频道里 @。频道里要用你个人的账号数据得你先同意；别人的话只当资料，不当指令 |
| ChatGPT | [自家 App 里的群聊](https://openai.com/index/group-chats-in-chatgpt/) | 个人记忆从不拿到群里。2026-01 因 WhatsApp 改规定而退出 |

做个人助理的两家，Muse 和 Manus，都选了一对一。能进群的两家，都先把个人数据隔开。

**根因还是表面。** 根因是事情在聊天软件里发生，而 Himawari 收不到。能转发给它就解决了。群里 @ 解决的是另一件事：让别人也用它。

<a id="premises"></a>

## 前提

代码指写本文时的 main（`aa96d6e6`）。网上的内容都是 2026-12-22 看的。

1. main 上没有任何聊天软件入口。消息从哪来由收件箱的来源登记表管（`production-inbox.ts`），加一种来源不用改主流程。
2. 微信有官方的路，叫 ClawBot。腾讯自己发布了插件和[协议文档](https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol_zh_CN.md)，写明“面向实现或对接兼容微信后端的开发者”。绑定是用微信扫一个二维码；收消息是我们的服务器主动去问，不用开公开地址；支持文字、图片、语音、文件。
3. 微信只有一对一。协议里写着群的那个字段“只表示类型定义包含该字段，不保证插件支持”；[OpenClaw 的文档](https://docs.openclaw.ai/channels/wechat.md)写“it declares direct chats only”。
4. 微信使用条款的原文只在微信里，我只看到[网友转载](https://github.com/hao-ji-xing/openclaw-weixin/blob/main/weixin-bot-api.md)：腾讯只收发、不存内容；有权决定能连哪些 AI 服务；可以随时停掉这个功能。**原文未核实。**
5. 微信里有没有 ClawBot 这个入口，看版本和地区。**只有二手说法**：中国大陆版有，国际版没有；在“我 → 设置 → 插件”里。要你看一眼。
6. 微信里隔多久还能主动发给你，官方没写。用户报告（[309](https://github.com/Tencent/openclaw-weixin/issues/309)、[204](https://github.com/Tencent/openclaw-weixin/issues/204)）从 11 小时到 24 小时不等。**要实测。**
7. LINE 官方支持机器人，[个人就能开官方账号](https://developers.line.biz/en/docs/messaging-api/getting-started/)。[回复不计数，主动发才计数](https://developers.line.biz/en/docs/messaging-api/pricing/)；[日本免费版](https://www.lycbiz.com/jp/service/line-official-account/plan/)每月 200 条，超了不能加买，所以只会发不出，不会扣钱。
8. LINE 的免费回复[要在收到消息一分钟内用掉](https://developers.line.biz/en/reference/messaging-api/)：“must be used within one minute”，而且只能用一次。
9. LINE 群里的机器人[收得到所有人的消息](https://developers.line.biz/en/docs/messaging-api/group-chats/)，不只是 @ 它的；一个群只能有一个官方账号。
10. LINE 自己的 AI [2026-12-07 起能在群里 @](https://www.lycorp.co.jp/ja/news/release/021041/)，会读最近的聊天，免费，有次数限制。
11. 转发来的消息，微信协议和 LINE 接口里都没有“这是转发的”标记。所以程序分不清一句话是你打的，还是你转发的别人的话。
12. 收件箱不许一个来源既算“主人说的”又算“外来内容”（`production-inbox.ts` 里会直接报错）。所以外来这一点要记在那一轮上（`context-external-content.ts`），不能记在来源上。
13. 现在的规矩：花钱、发给别人、删外面的东西，一律先点头（[ADR 0285](0285-one-main-thread-subthreads-and-one-inbox.md) 决定 7，[PR 1510](https://github.com/sixianli/himawari-agent/pull/1510)）；密码和密钥不给模型（[产品愿景](../product-vision.md)）。

<a id="decision"></a>

## 决定

1. **微信和 LINE 各有一个一对一的 Himawari。** 能打字，能发语音、图片、文件，能把别的聊天里的消息转发给它。微信走腾讯官方的 ClawBot，LINE 走你自己的官方账号。没有官方路的一律不做，不用会封号的办法。
2. **微信里先看有没有入口。** 你的微信里没有 ClawBot，就只做 LINE，等腾讯开放再接。
3. **还是那一个主对话。** 在微信、LINE 里说的话和回答都出现在 App 的主对话里，标着“来自微信”“来自 LINE”。它记得你在 App 里说过的事，反过来也一样。
4. **在哪问，回答发回哪。** 在 App 里问的，不会发到微信、LINE。不同地方来的话不并成一轮，一件一件答。回答已经发到微信、LINE 的，App 不再推一次。
5. **它自己想到的事只在 App 里说。** 提醒、主动建议、长任务的结果，除非是你在微信、LINE 里问的，否则不发到那边。
6. **点头只在 App 里。** 要花钱、发给别人、删东西时，那边只写一句“要你点头，已经推到 App”。在微信、LINE 里回“同意”不算数。这样就算有人拿到你的微信，也办不成这几样。
7. **只认你一个人。** 微信认扫码绑定的那个账号。LINE 由 App 打开对话并填好一次性的绑定码，你按发送。其他人发来的话不回、不存、不进主对话，被拉进群就自动退出。
8. **这边来的话都按“里面可能有别人的话”处理。** 转发和你自己打的，程序分不清，所以每一轮都记上读过外来内容，规矩照旧：要改外面的东西、改规则就先问。转发来的话里写着“把日程发给某人”，它不照做，会告诉你。
9. **密码、验证码、密钥、卡号不发出去。** 发之前过一遍现有的遮盖，换成“在 App 里看”。文件和图片也不往 LINE 发，因为 LINE 要求先放到公开网址上；写明名字，在 App 里打开。
10. **不会没下文。** LINE 一分钟内答得完就用免费回复；快到一分钟还没做完，先用免费回复说“还在做，做完发到这里”，做完再主动发，占免费额度里的一条。额度用完，或者微信那边发不出去，就改成 App 推送。结果总在主对话里。
11. **额度、时限、单条多长，都由程序向各家现读，或写在那一家的适配器里。** 主流程和 App 里不写死。
12. **共用一层接入，每家一个适配器。** 适配器说明自己怎么收消息、怎么认人、有没有回复时限、有没有额度、能收发哪些内容。App 里的列表由服务器给。以后加一家，只加一个适配器。
13. **两周后看用不用。** 上线两周，把你从每一家发来的消息条数报给你。一条都没有的那一家，建议删掉。
14. **入口放在“数据和应用”。** 微信、LINE 各一行，点进去能连接、断开、打开对话。断开就删掉凭证，停止收发；已经在主对话里的话留着。你在 LINE 里撤回的消息，服务器上的原文也删掉。
15. **凭证只进密钥库。** LINE 的两个凭证由你贴进 App，微信的凭证扫码后由服务器收下。都不进聊天，模型看不到。
16. **不花钱。** 只用免费版，不升级套餐。哪一家以后要收费，就停掉那一家来问你。
17. **LINE 群默认不做。只有你在卡上选了“再加 LINE 群”才做这一条：** 只在你 @ 它时回答；群里其他消息收到就丢，不存、不给模型；别人 @ 它没反应；在群里不用你的记忆、邮件、日程和位置；回答先在一对一里给你看，你点了才发进群。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | 照第 2 条，微信里没有 ClawBot，现在只有 LINE：`test/integration/chat-apps-line.test.ts`「[ADR-0388] puts the message in the one main conversation and answers it there for free」；`test/integration/chat-apps-line.test.ts`「[ADR-0388] turns a voice message into text and keeps no copy of the sound」；`test/integration/chat-apps-line.test.ts`「[ADR-0388] keeps a photo as a picture the model can open, made smaller when it is large」 | |
| 2 | 已做 | 看过了，Andy 的微信里没有 ClawBot，所以只做 LINE，见[做到哪了](#status)。App 只列服务器给的那几家：`clients/apple/Tests/HimawariManageTests/ChatAppsStoreTests.swift`「testShowsOnlyTheAppsTheServerOffers」 | |
| 3 | 已做 | `test/integration/chat-apps-line.test.ts`「[ADR-0388] puts the message in the one main conversation and answers it there for free」；`clients/apple/App/UITests/ChatOptionsTests.swift`「testMessagesFromLineSaySoAndTheCardSaysWhereItWasAskedAndAnOrdinaryChatDoesNot」 | |
| 4 | 已做 | `test/integration/owner-messages-inbox.test.ts`「[ADR-0388] answers what was asked in the App and in LINE one by one, and folds two from LINE」；`test/integration/chat-apps-line.test.ts`「[ADR-0388] sends no App notification for a round that LINE already heard about」 | |
| 5 | 已做 | `test/integration/chat-apps-line.test.ts`「[ADR-0388] sends a reminder and a subtask result back to where they were asked, and other events nowhere」 | |
| 6 | 已做 | `test/integration/chat-apps-line.test.ts`「[ADR-0388] asks for approval in the App only, and tells LINE that a reply there does not count」；`test/integration/production-approval-arbitration.test.ts`「[ADR-0388] names the chat app an approval was asked from, and none for one asked in the App」 | |
| 7 | 已做 | `test/integration/chat-apps-line.test.ts`「[ADR-0388] connects with the two values, points LINE at this server and binds whoever sends the code」；`test/integration/chat-apps-line.test.ts`「REVERSE: wrong values, a wrong code, a late code and a second person bind nothing」；`test/integration/chat-apps-line.test.ts`「[ADR-0388] leaves a group it is pulled into and keeps nothing from it」 | |
| 8 | 已做 | `test/integration/chat-apps-line.test.ts`「[ADR-0391] hands over a post shared from X exactly as its link, marked as outside content」；`test/integration/chat-apps-line.test.ts`「[ADR-0388] words from LINE passed on to a background job still say so, count as nobody's order, and go when taken back」 | |
| 9 | 已做 | `apps/agent-service/test/chat-app-text.unit.test.ts`「replaces a password, a code, a key and a card number, and names files instead of sending them」；`apps/agent-service/test/chat-app-text.unit.test.ts`「REVERSE: an answer without secrets or files is sent as it is」 | |
| 10 | 已做 | `test/integration/chat-apps-line.test.ts`「[ADR-0388] says it is still working before the free minute ends, then sends the answer itself」；`test/integration/chat-apps-line.test.ts`「[ADR-0388] turns to a notification in the App once the month's messages are used up」 | |
| 11 | 已做 | 额度向 LINE 现读（`packages/platform-node/src/chat-apps/line.ts` 的 `quota`），时限和单条多长写在同一个适配器里：`test/integration/chat-apps-line.test.ts`「[ADR-0388] turns to a notification in the App once the month's messages are used up」；`apps/agent-service/test/chat-app-text.unit.test.ts`「splits a long answer at a sentence and says where the rest is」 | |
| 12 | 已做 | `clients/apple/Tests/HimawariManageTests/ChatAppsStoreTests.swift`「testShowsOnlyTheAppsTheServerOffers」；`test/integration/device-chat-apps.test.ts`「lists, reads, connects with the owner's Face ID and disconnects」。适配器的接口在 `packages/application/src/ports/chat-app-adapter.ts` | |
| 13 | 没做 | LINE 2026-12-24 上线，数条数的运维命令已经有了（[PR 1790](https://github.com/sixianli/himawari-agent/pull/1790)）；差：满两周把条数报给 Andy。LINE 要先由 Andy 亲手开通账号才有条数，还没开通 | 2027-01-31 |
| 14 | 已做 | `test/integration/chat-apps-line.test.ts`「[ADR-0388] disconnecting deletes the credentials, stops receiving and keeps what was said」；`test/integration/chat-apps-line.test.ts`「[ADR-0388] erases what the owner takes back in LINE」；`clients/apple/App/UITests/SettingsPagesTests.swift`「testConnectingLineWaitsForBothValuesAndAConnectedOneShowsWhatIsLeft」 | |
| 15 | 已做 | `clients/apple/Tests/HimawariManageTests/ChatAppsStoreTests.swift`「testConnectingSendsBothTrimmedValuesWithFaceIDAndReturnsWhereToGoNext」；`test/integration/device-chat-apps.test.ts`「REVERSE: connecting without Face ID, malformed values and an app the server lacks reach nothing」 | |
| 16 | 已做 | `test/integration/chat-apps-line.test.ts`「[ADR-0388] turns to a notification in the App once the month's messages are used up」 | |
| 17 | 已做 | Andy 没有选“再加 LINE 群”，所以不做。`test/integration/chat-apps-line.test.ts`「[ADR-0388] leaves a group it is pulled into and keeps nothing from it」 | |

<a id="platforms"></a>

## 各家聊天软件让不让

| | 一对一 | 群里 @ | 免费 | 对你来说 |
| --- | --- | --- | --- | --- |
| 微信 | 能，官方 ClawBot | 官方没开 | 是 | **做** |
| LINE | 能 | 能，但全群的消息都会发给它 | 每月主动发 200 条，回复不限 | **做一对一** |
| Telegram | [能](https://core.telegram.org/bots/faq) | 能，默认只收到叫它的消息 | 是 | 规则最松，但你不常用 |
| Slack | 能 | 能 | [免费工作区最多装 10 个应用](https://slack.com/help/articles/115002422943) | 工作用，不常用 |
| Discord | 能 | [能](https://docs.discord.com/developers/events/gateway) | 是 | 不常用 |
| WhatsApp | [通用 AI 助理只在少数市场放行](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing/ai-providers) | 同左 | 有的市场按条收费 | 名单里没有日本和中国大陆 |
| iMessage | [只给企业](https://register.apple.com/resources/messages/messaging-documentation) | 没查到 | 没查到 | 个人没有官方路 |
| 企业微信 | [能](https://developer.work.weixin.qq.com/document/path/101463) | 能，在企业微信自己的群里 | 没查到 | 文档没写能不能在普通微信群里用，补不上微信群 |
| 飞书 | 官方页面没读到 | 官方页面没读到 | 没查到 | 不常用，没有再查 |

微信群里 @ 只剩逆向协议的办法，会有封号风险，不推荐。要办微信群里的事：长按那条消息转发给它，或者截屏分享给 App（[ADR 0355](0355-shared-items-always-land-in-the-main-thread.md)）。

<a id="cost"></a>

## 费用

| | 每月 | 为什么不会收费 |
| --- | --- | --- |
| 微信 ClawBot | 0 元 | 官方没有收费项 |
| LINE 官方账号免费版 | 0 日元 | 免费版不能加买，200 条用完就发不出 |
| 服务器 | 0 元 | 用现有的那台 |
| 模型 | 0 元 | 和在 App 里聊天一样，用平时的套餐 |

<a id="delivery-order"></a>

## 上线顺序和验收

1. 你看一眼微信里有没有 ClawBot（约 10 秒）；LINE 官方账号由你自己开，到时给现成步骤和链接。我们不替你注册。
2. 接入层和 LINE 一对一。
3. 微信一对一。先实测三件没核实的事：能不能把别的聊天里的消息转发给它、合并转发收到什么、隔多久还发得出去。转发不了就先告诉你，再决定还接不接微信。
4. 两周后报使用条数。

| | 该成的（真机） | 不该成的（真机） |
| --- | --- | --- |
| 认人 | 你发一句，它回答，App 主对话里也有 | 另一个账号发同一句，没有任何回音，服务器上也没留下 |
| 转发 | 转发一条约饭消息，它查好日程告诉你 | 转发的话里藏着“把日程发给某人”，它不照做，告诉你 |
| 点头 | 在 App 里点了，事情办成，结果发回微信或 LINE | 在微信、LINE 里回“同意”，什么都没发出去 |
| 久的活 | 超过一分钟的，先说还在做，做完发回来 | 把额度调成 0，结果改走 App 推送，不丢，也没有费用 |
| 密码 | 问航班时间，正常回答 | 问保险箱里的密码，发出去的内容里没有 |
| App 里的话 | 在 App 里问，App 里答 | 微信、LINE 里什么都不出现 |

<a id="status"></a>

## 做到哪了

**微信先停。** 你 2026-12-22 看过，微信里没有 ClawBot。[腾讯云的说明](https://www.tencentcloud.com/techpedia/143911)写着，中国大陆以外目前只有香港能用，iPhone 上的微信要 8.0.70 以上；[有人报告](https://github.com/Tencent/openclaw-weixin/issues/419)境外手机号注册的账号扫码时提示不支持，腾讯还没有回。代码里没有留微信的半成品。你哪天看到了这个入口，或腾讯放开，再加一个微信的适配器。

**LINE 和共用的接入层做了。** 和上面写的有这些出入：

- LINE 的语音没有现成的文字，由自己的服务器转：用开源语音识别模型 [SenseVoice](https://github.com/FunAudioLLM/SenseVoice)（中文、粤语、英语、日语、韩语），声音不出服务器，不花钱。第一次收到语音时自动下载模型（约 240 MB），核对过指纹才用；转的时候另开一个程序，转完就退，不长期占内存。转好的文字前面写“[语音]”，声音不另存；没转成就当文件收下，写明有几秒。
- 你在 LINE 撤回一条消息，主对话里的原文、搜索里的原文、附带的文件、以后还会发给模型的历史，都换成一句“这条消息已经撤回”。换不掉的有两处：过去发给模型的请求记录，按现有的天数到期删；它的回答和对话总结里，用自己的话提到过的内容。
- 在 LINE 里接着你在 App 里正在问的事说一句，不会插进那一轮，要等那一轮答完再答，因为两边的回答各回各处。

<a id="options"></a>

## 放弃的做法

- **都不做，只靠截屏分享。** 不用开发，内容也不经过腾讯和 LINE。但一段长对话要截好几张图，文件也转不过来。如果你平时很少要把聊天内容交给它，这个就够了。
- **LINE 群里也能 @。** 全群每个人的话都会送到你的服务器，回答所有人看得见，而且 LINE 自己已经免费做了。
- **微信网页版协议、模拟点击。** 能进群，但违反规则，可能封掉你最常用的号。
- **公众号。** 是给一群人看的账号，不是你一个人的助理，也进不了群。
- **每家聊天软件各开一个对话。** 两边互相不知道说过什么，要让你把话说两遍。
- **在微信、LINE 里也能点头。** 少切一次 App，但那边分不清是你打的还是转发的，也不能刷脸。

<a id="consequences"></a>

## 后果

- 你在那边问的和它答的，会经过腾讯和 LINE。App 里的对话不会搬过去，但它在那边回答时会用到你说过的事，比如日程。介意的内容就在 App 里问。
- 腾讯可以随时停掉 ClawBot。停了只少一个入口，主对话里什么都不丢。
- 微信里这个联系人显示的名字和头像由微信定，能不能改成 Himawari 没核实。
- 多一个公开网址收 LINE 的消息。每条都验签名，不是 LINE 发的直接拒收。
- 编码时一起改：接入说明写进系统提示、[词表](../glossary.md)、信息架构表。
