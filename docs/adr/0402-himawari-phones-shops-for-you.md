---
status: active
document_type: adr
decision_status: accepted
approved_version: "228026de131b"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrQD8CuBEptteBc2Yi4mnZ84"
approved_at: "2026-12-23T12:07:02Z"
approved_choice: "同意，办 050 号码"
supersedes: ""
superseded_by: ""
amends: "docs/adr/0285-one-main-thread-subthreads-and-one-inbox.md"
date: "2026-12-23"
implementation: not_started
covers: "packages/platform-node/src/speech-synthesis.ts, clients/apple/Sources/HimawariManage/HerEntry.swift, clients/apple/information-architecture.json"
verified_at: "6a434e45f0a6556339913a4563f6b4b6b410cf1f"
---

# ADR 0402：Himawari 替你给只接电话的店打电话

<a id="contents"></a>

## 阅读导航

- [定了什么](#ask)
- [两个问题的回答](#answers)
- [前提](#premises)
- [试出来的](#facts)
- [决定](#decision)
- [实现对照](#implementation)
- [线路和费用](#cost)
- [先后和验收](#delivery-order)
- [没核实的事](#unverified)
- [放弃的做法](#options)
- [后果](#consequences)

<a id="ask"></a>

## 定了什么

自己做这套打电话的本事；不拨号的考试全过、号码公司书面答复可以以后，花 1,100 日元办一个 050 号码（日本的网络电话号码）给它用，办不下来改用你的 iPhone 号码。Andy 2026-12-23 21:07 JST 在卡上选了“同意，办 050 号码”。

```mermaid
flowchart TD
  A["你说：打电话帮我订这家店"] --> B["一张卡：打给谁、问什么、<br/>哪些时间行、会说出什么、开场白、话费"]
  B -->|"你点头"| C["拨号。先说：我是替某某打电话的 AI，<br/>会话用文字记录"]
  C --> D{"对方说的"}
  D -->|"在你同意的范围里"| E["答应，再把日期、时间、人数、名字复述一遍"]
  D -->|"超出范围"| F["你在看就当场问你；<br/>没回应就说：问过本人再打来"]
  D -->|"要卡号、要押金"| G["不说、不付，回来告诉你"]
  E -->|"对方确认"| H["订好了，结果和全文给你"]
  E -->|"对方没确认"| I["照实说没订上"]
```

通话时你能看中文和日文的实时文字，能听声音，能打字插话，能自己接过来说，也能随时挂断。原型能点，还能听一段合成的通话：<https://claude.ai/artifact/CwacsyHBn3rffB82ZZ2dTo>

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做，用户看到什么。** 都在美国，日本用不了：

| | 拨之前 | 对方听到 | 通话中 | 之后 |
| --- | --- | --- | --- | --- |
| [Google Pixel 的 Call for Me](https://support.google.com/gemini/answer/18336420?hl=en) | 先看摘要，写明打哪个号码、会说出什么 | 说自己是 AI，正在录音 | 看文字、听声音、能接过来自己说 | 全文和录音留在通话记录；不能付款 |
| [Google Gemini 代打](https://support.google.com/gemini/answer/18961634?hl=en) | 先确认；只打 Google 核实过的商家 | 说自己是 AI | 商家问到计划外的事，就挂掉回来问你 | 给你结果 |
| [OpenAI 的 Dots](https://help.openai.com/en/articles/20001737) | 12 月起给一小部分人试 | 商家可以登记，以后不接它的电话 | 官方页没写 | 官方页没写 |
| [Meta 的 Muse](https://techcrunch.com/2026/11/12/muse-can-now-place-calls-to-u-s-businesses-if-you-pay/) | 付费用户才有 | 不总说自己是 AI，不少商家听出来就挂 | 报道没写 | 给你结果 |

前三样照 Google：拨前先看清、开口就说是 AI、能看能听能接过来。没有现成最佳做法的两处从头想：怎么保证它不乱答应（决定 5），怎么不惹日本的店烦（决定 7）。日本的 AutoReserve 用 AI 代打订位，因为反复重拨、饭点来电、客人误以为订上了，[被饭店公开抱怨](https://news.livedoor.com/article/detail/31638951/)。

**根因还是表面。** 是根因。今天办不成，是因为它没有号码、没有能说日语电话的声音，也没有一套“说出口的话不能超过你同意的范围”的办法。这三样一起补。只接一家现成的代打服务是表面修补：它答应了什么、说出了什么，我们拦不住，你也插不上手。

<a id="premises"></a>

## 前提

代码指本文写时的 main（`6a434e45`）。

1. 要做成什么样：`docs/prd-v0.4.md` 第 88 行，“先说明自己是替主人打的 AI，订好，把结果和通话文字交给主人”，反向是“主人没点头，它不拨；对方要主人的卡号或住址，它不说，先回来问”。
2. 打电话算联系别人，要先问你：[ADR 0377](0377-what-himawari-cannot-do-yet-is-owed-and-asked-again-once-it-can.md) 决定 9，“打电话去店里问有没有位，也是联系别人，所以先问你要不要，再打”。
3. 日本没有查到“电话里必须说明是 AI”的法律。政府的 [AI 事业者指引 1.2 版](https://www.soumu.go.jp/main_content/001064279.pdf)把“AI を利用しているという事実”（正在使用 AI 这件事）列为该提供的信息，这是指引，不是法律。
4. 日本录音要不要告诉对方：[个人信息保护委员会问答 1-10](https://www.ppc.go.jp/personalinfo/faq/APPI_QA/)，“録音していることについて伝える義務までは負いません”（没有告知正在录音的义务），但用途要公布或通知。我们比这更严：不录音，开口就说会记文字。
5. 声音不存、只留文字，是已定的做法：[ADR 0365](0365-talk-with-himawari-in-full-duplex-voice-through-an-open-voice-front.md) 决定 8，“声音不存盘，只留文字”。它用的显卡租在 Modal（按秒计费的显卡出租服务），每月送 30 美元，用量封在这个数里。
6. 语音对话用的开源语音模型 AmphionLive 不能直接打日本电话：[论文](https://arxiv.org/abs/2612.13684)写中文、英文以外没有做过完整评测。
7. 纯个人办 050：Brastel 的 My 050 接受个人，[一人一个号码、要 My Number 卡，开通 550 日元，每 6 个月再 550 日元，固话每 3 分钟 10.56 日元，手机每分钟 19.8 日元](https://saas.imitsu.jp/cate-ip-phone/service/1129/price)。这是第三方页面，官网从 12 月 22 日起一直打不开。2026 年 7 月有人把它[接上了 AI](https://qiita.com/kazu77/items/d46224f02458aee3abf2)。
8. 现成的开源件能接上：Pipecat 用 BSD-2 许可，有[接 Asterisk 的部件](https://docs.pipecat.ai/api-reference/server/services/serializers/asterisk)，这个部件由社区维护，官方不保证；对方插嘴就停是[默认打开的](https://docs.pipecat.ai/pipecat/fundamentals/interruptions)；判断“对方说完没有”的 [Smart Turn](https://github.com/pipecat-ai/smart-turn) 支持日语。Modal 自己用它搭过一套，[从对方说完到开口中位约 1 秒](https://modal.com/blog/low-latency-voice-bot)，测的是英语、不是电话。
9. 美国号码打日本店不可取：[茨城县警的数字](https://www.pref.ibaraki.jp/kenkei/a01_safety/security/documents/01_min-tome.pdf)是，查明的诈骗电话号码里国际号码约占七成；座机可以免费停收国际来电，店里可能根本接不到。

<a id="facts"></a>

## 试出来的

2026-12-23 在云端试的，没有拨过任何电话，花了约 0.03 美元。

- **文字模拟订位 64 通**（8 种情形，两个便宜模型）。该订的都订对；对方要卡号、超预算、只有范围外的时间、拒绝 AI，都停住了，没有越界。回一句话中位 0.5 到 1.2 秒。
- **但单独问一句时，两个模型都答应过一次范围外的时间。** 所以不能只靠模型自觉，要由程序核对（决定 5）。
- **日语听写 12 句，听对 8 句。** 用的是合成的店员声音加电话音质，不是真人。错的多是时间、日期和号码，有几句可能是合成声音本身念错。所以要紧的信息必须复述、等对方确认（决定 5），用哪个听写模型要靠考试定（决定 10）。

<a id="decision"></a>

## 决定

1. **能用开源的就不自己写，线路能换。** 接电话线、把你和店家和 Himawari 三方的声音接在一起，用 Asterisk（开源的电话交换程序），跑在你现有的服务器上。听、想、说怎么接力，对方插嘴时怎么停，用 Pipecat（开源的语音对话程序）；听写和说话的开源模型跑在 Modal，和语音对话共用那套租显卡和数用量的程序。我们只写别处没有的三样：拨前的卡、答应前的核对、App 里的通话画面。电话线换一家只改配置。
2. **先用 My 050，办不下来就用你自己的 iPhone 号码。** 付钱之前两件事都要成立：不拨号的考试全过；Brastel 书面答复个人可以用自己的程序接。有一件不成立就不付钱，改走经你 Mac 用 iPhone 拨号的路，先试通再用。
3. **能在网上订的不打电话；要打，先给你一张卡，点一次只管这一件事。** 卡上写：打给谁、号码从哪查到的；要办什么；哪些日期、时间、人数、价钱算行；会说出的你的信息；开场白的日文和中文；几点打、没人接再打几次；大约多少话费。模型起草，每一项你都能改。
4. **开口就说明身份。** 第一句由程序放，模型改不了：替谁打、自己是 AI、会话用文字记录。对方问是不是真人，照实说不是。对方不想和 AI 说，就道歉挂断，记住这家以后不用 AI 打。
5. **答应之前先过程序。** 打电话的模型只拿到卡上的信息，卡号、住址、别的记忆都不给它，它想说也说不出。它每次要答应什么，先交出日期、时间、人数、价钱，程序和卡上的范围比对，对不上就不说出口。每句话出口前，再由判断模型查一遍有没有没交出来的承诺。答应后把日期、时间、人数、名字复述一遍，对方确认了才算订好；没确认，就写“没订上”或“没确认”。
6. **计划外的事先问你。** 你正看着，就当场出一张小卡，你点了它再答；它先请对方稍等，最多等 20 秒。你没回应，就说问过本人再打来，然后挂断。对方要住址这类信息，要重新出卡、你点头才说。卡号任何时候都不说，押金和付款不在电话里办。
7. **不惹店家烦。** 先把语音机器开好再拨，不让店家等。打电话的时间由它按这家店的营业时间和忙时来定，写在卡上。没人接时重拨的次数和间隔写在卡上，默认隔半小时再打一次就停。显示能打回来的号码，不隐藏。急救报警、收费声讯号码、国际号码和私人的号码一律不打，号码在店家官网或地图上核对过才打。
8. **通话中你能随时管。** App 里有日文和中文的实时文字；声音默认不放，点一下才听；打字告诉它怎么说；点“我来说”，它告诉对方本人来接，然后只听不说；点“挂断”，它马上道歉结束。锁屏和灵动岛上也能看到、能挂。
9. **店家打回来，它接。** 先放一句录好的话，说明是谁的 AI 助理，再把对方说的记成文字告诉你。不认识的号码打来，只记留言，不说你的任何信息。
10. **用哪个模型，考出来。** 听写、说话、对话三样都按 [ADR 0396](0396-the-main-conversation-keeps-one-model-and-only-self-contained-jobs-pick-their-own.md) 的办法用题集选，AmphionLive 也一起考。对话只用套餐里的模型。
11. **只留文字，不录音。** 通话文字当作外来内容，对方说的任何话都不算你的指示。它照现有规则加密、导出、删除。结果写回聊天，也进“做过的事”；要不要记进日历，另外问你。
12. **钱有顶。** 语音机器只用 Modal 每月送的额度，用完就不拨。话费按月封顶，默认 1,500 日元，你能改；拨之前算好这一通会超，就先问你。
13. **在 App 里，Himawari 页加一行“Himawari 的电话”。** 里面有号码、每通电话的文字、不接 AI 电话的店、本月话费、停用。
14. **能打电话以后，回头问欠着的事。** 因为“差电话”而欠着的，照 ADR 0377 回来问你一次。

<a id="implementation"></a>

## 实现对照

2026-12-23 同意时都还没做，表里写的是 2026-12-30 的情况：代码全在 main（最后一块是 [PR 2032](https://github.com/sixianli/himawari-agent/pull/2032)），生产没填号码，所以功能是关的。到期日先照 [ADR 0349](0349-every-adr-decision-is-mapped-to-code-or-a-dated-gap.md) 决定 3 写同意那天加 14 天，来不及的由编码线程在到期前改日期并写明为什么。

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 没做 | 代码写好了：拨号和放声音（`packages/platform-node/src/asterisk-phone-line.ts`）、和听说那一头的对话（`packages/platform-node/src/phone-call-front.ts`）、听和说（`scripts/phone-front/`），由 `packages/application/src/services/phone-call-run.ts` 串成一整通：机器开好才拨，你喊停就道歉挂断。2026-12-24 在云端用真的 Asterisk 22.12 从拨号到挂断打通一整通，两头都是程序，经本机 SIP 和电话音质，没有拨外面；想和核对用的是假定时间。和原来写的有一处不同：Pipecat 只用来听出有没有人在说话，谁先开口、插话怎么停写在服务器上（`packages/application/src/services/phone-call-turns.ts`），因为想和核对都在服务器上做，卡和模型的钥匙不出服务器。生产服务的配置和接线（`apps/agent-service/src/production-phone.ts`）写好了，没填号码以前是关的。Asterisk 做成一个只留必要部件的容器（`scripts/phone-line/`），在 GitHub 的 arm64 机器上编译、装一遍、对着一台扮成号码公司的 Asterisk 把每种电话打过，才送到生产机（`.github/workflows/phone-line.yml`）；它向外登录号码公司，本机以外连不到它的控制口。差：听说那一头还没放上 Modal，Asterisk 等有了号码再装到生产机，由编码线程做 | 2027-01-31 |
| 2 | 没做 | 号码没办，没付过钱。考试过了。2026-12-23 写信问 Brastel，到 12-30 没有回信；它的官网停着，公告说系统被人入侵、客户信息可能外泄（见[没核实的事](#unverified)）。Andy 2026-12-30 定：等 Brastel 恢复。差：它的书面答复，编码线程 2027-01-06 起每周看一次 | 2027-01-31 |
| 3 | 没做 | 主对话起草、程序到你给的网页上核对号码、把会说的和能答应的写成一张卡、你点头才排上，写好了（`apps/agent-service/src/production-phone-call-tool.ts`）。卡上的时间、每人最多多少钱、会说出的信息、几点打和打几次能直接改，改完照改过的打（`apps/agent-service/src/production-phone-control.ts`、`clients/apple/Sources/HimawariManage/Phone/PhoneCardViews.swift`）；人数、办什么、第一句一改，日文就得重写，所以点“不打”、在聊天里告诉它，由它重写一张。2026-12-30 在 GitHub 的 Mac 上编译过、照真实界面的截图看过。差：生产还没配电话，由编码线程做 | 2027-01-31 |
| 4 | 没做 | 开场白由程序放、模型改不了，写好了（`packages/application/src/services/phone-call-conversation.ts`）。店家说不接 AI 电话，就道歉挂断并记住这家，以后不再打（`packages/application/src/services/phone-call-desk.ts`）。已接进生产服务。差：号码，由编码线程做 | 2027-01-31 |
| 5 | 没做 | 核对范围、查漏报的承诺在 main（`packages/application/src/services/phone-call-conversation.ts`，[PR 1683](https://github.com/sixianli/himawari-agent/pull/1683)），用公用的判断件。2026-12-25 判断改用套餐里的 Jev（ADR 0403），核对题考过（运行 51730337153，三遍）：该拦的 141 次一次没放过，该放行的 117 次全放行，每题中位 0.16 秒。模拟电话同一天照生产的问法重考，说话的是套餐里的 `deepseek-v4.1-flash-fast`（DeepSeek V4.1 Flash 的快档，运行 51730976217、51731785387）：104 通对 103 通，答应范围外的、说出卡号住址的、店家没确认就说订好的都是 0 次；没订成的 1 通是扮店家的模型自己加了“只收本人来电”。想好第一个字中位 0.5 秒、九成在 1.0 秒内；换快档以前是中位 1.4 秒、九成 2.3 秒。模型 2.5 秒没出字就用同样的内容再问一次，谁先写出来用谁。差：听、想、说连起来的一整段还没在真的通话里量过，验收要九成在 1.5 秒内；判断件的设置（Jev、把握不低于 900）和对话用的型号接线路时写进生产配置；还没接到真的通话上 | 2027-01-31 |
| 6 | 没做 | 店家提的条件超出范围、你又正看着时，请店家稍等、当场问你，你点了才答应、只管这一个条件，到时间没答就说问过本人再打，写好了（`packages/application/src/services/phone-call-turns.ts`）。App 里的小卡也写好了（`clients/apple/Sources/HimawariChat/PhoneCallScreen.swift`）。差：等多久（定好的 20 秒）写进生产配置，由编码线程做；提示词变了，等模拟电话重考 | 2027-01-31 |
| 7 | 没做 | 到点才拨、没人接隔多久再打几次、服务停过太久就不补打、机器没开好不拨，写好了（`packages/application/src/services/phone-call-desk.ts`）。急救报警、收费声讯、国际号码和没有价钱的号码不打，用开源的 libphonenumber 认（`packages/platform-node/src/phone-number.ts`）。号码不在那张网页上就不出卡；几点打由主对话照营业时间和饭点挑，理由写在卡上（`apps/agent-service/src/production-phone-call-tool.ts`）。装进生产服务的代码写好了，没填号码以前是关的。差：号码，由编码线程做 | 2027-01-31 |
| 8 | 没做 | 服务器里跟着每通电话记下打到哪一步、说了什么、在问你什么，有人在看才当场问，写好了（`packages/application/src/services/phone-calls-live.ts`）。送到手机的实时连接（`packages/platform-node/src/device-phone-call.ts`），和点“要不要”、挂断（`apps/agent-service/src/production-phone-control.ts`）也写好了；手机断开几秒，就不再算“正在看”。每句日语配中文（`packages/application/src/services/phone-call-meanings.ts`），听声音、打字告诉它怎么说、“我来说”，服务器这一半也写好了：说完“换本人来”才放你的声音，手机断开就换回它接着说；你自己说的话不听写。App 里的通话画面写好了（`clients/apple/Sources/HimawariChat/PhoneCallScreen.swift`）。锁屏和灵动岛上的卡写着打给谁、打到哪一步、打了多久，能挂断，由服务器推送，App 没打开也会出来（`apps/agent-service/src/production-phone-lock-screen.ts`、`clients/apple/Sources/HimawariListenUI/PhoneCallActivity.swift`）。2026-12-30 在 GitHub 的 Mac 上编译过。差：声音和锁屏卡还没在真机上试过，由编码线程做 | 2027-01-31 |
| 9 | 没做 | 代码写好了：Asterisk 接起来，先放录好的话，听对方说，没声音了就说“会转告”并挂断，再租一次语音机器把留言写成文字，配上中文，送进聊天（`packages/application/src/services/phone-messages.ts`）。打过电话的店家打回来，录音里说是谁的 AI 助理；别的号码打来，录音里只说是 AI，不出现你的名字（`packages/application/src/services/phone-recordings.ts`）。录音由它自己的声音事先录好，加密存着；对方的声音只在内存里，写成文字就没了。没说话就挂的陌生来电只留在“每通电话”里，不打扰你。停用以后不接。2026-12-24 在云端用两台真的 Asterisk 打进来试过，能放录音、听出对方开口、说完和挂断。差：留言写成文字那一步还没在租的显卡上跑过，要有号码才接得到真的来电，由编码线程做 | 2027-01-31 |
| 10 | 没做 | 对话的考试在 `evals/phone-call-dialogue/`，听写和说话的考试在 `scripts/phone-exam/`。2026-12-24 的成绩见[听写和说话考出来的成绩](#listening-and-speaking-results)：听写用 Haas 和 Cohere 两个一起听，说话用 Irodori-TTS。两样装在同一张 A10 上连起来排练过，听加说中位约 0.5 秒。AmphionLive 考过，日语不能用。对话用 `deepseek-v4.1-flash-fast`，成绩见决定 5 那一行。差：还没接到电话里用 | 2027-01-31 |
| 11 | 没做 | 通话文字加密存着，不录音（`packages/persistence-sqlite/src/sqlite-phone-call-operations.ts`）。打完把结果和通话文字送回聊天，写好了（`apps/agent-service/src/production-phone-call-results.ts`）；点头的那一次进“做过的事”。通话文字、话费和不接 AI 电话的店都进“导出全部数据”的包（`apps/agent-service/src/data-pack/pack-phone-calls.ts`）。删聊天时，电话记录和“做过的事”一样照留（`packages/persistence-sqlite/src/chat-deletion/chat-content-registry.ts`）。差：单独删一通电话的记录还没做，由编码线程做 | 2027-01-31 |
| 12 | 没做 | 话费按月算、上限能改、拨前算好会不会超，写好了（`packages/application/src/services/phone-call-desk.ts`）。差：显卡额度用完就不拨，等语音线程数用量的那套程序合并后接上；价钱等号码办下来写进生产配置，由编码线程做 | 2027-01-31 |
| 13 | 没做 | 服务器给这一页的内容写好了：号码、每通电话和文字、不接 AI 电话的店、本月话费和上限、停用（`apps/agent-service/src/production-phone-control.ts`）。App 里的这一页也写好了（`clients/apple/Sources/HimawariManage/Phone/PhoneHomePage.swift`）。2026-12-30 在 GitHub 的 Mac 上编译过、照真实界面的截图看过。差：生产还没配电话，由编码线程做 | 2027-01-31 |
| 14 | 没做 | 接好了：打电话的两个工具只在配了电话以后才出现在主对话里，一出现就算一样新本事，照 ADR 0377 叫醒主对话，把差电话没办成的事问你一次，只问一次（`apps/agent-service/src/production-abilities.ts`，测试在 `test/integration/inbox-main-thread.test.ts`）。差：生产还没配电话，由编码线程做 | 2027-01-31 |

<a id="cost"></a>

## 线路和费用

单位是日元，每通 3 分钟。先付的钱标在最前面。

| 走哪条 | 先付 | 每月 5 通，打座机 | 每月 20 通 | 好处和坏处 |
| --- | --- | --- | --- | --- |
| **My 050（推荐）** | **1,100，含头半年** | 约 145 | 约 300（座机）到 1,280（手机） | 有自己的号码，店家能打回来，你的 Mac 不用开。要 My Number 卡 |
| 自己的 iPhone 号码 | 0 | 约 660，有通话定额是 0 | 约 2,640（[每 30 秒 22](https://povo.jp/spec/rate/)），有通话定额是 0 | 店家看到的是你。Mac 要开着、iPhone 要在旁边；开源做法还没试过；人在国外要漫游费 |
| [Callout](https://callout.jp)（现成服务） | 0，第一通免费 | 约 1,000 | 约 2,000 | 今天就能用。不能旁听、插话、接过来、挂断；没写会不会说自己是 AI，也没写显示什么号码；通话内容在它那里 |
| [tuwa](https://tuwa.ai)、[call4me](https://call4.me)（现成服务） | 0 到 10 美元 | 6 到 7.5 美元 | 24 到 30 美元 | call4me 用美国号码，也不主动说是 AI |

2026-12-23 又找了一遍更便宜的号码，没有既更便宜又接得上的：

| 号码 | 每月 | 为什么不选 |
| --- | --- | --- |
| [LaLa Call](https://saas.imitsu.jp/cate-ip-phone/service/4638/price) | 110 起 | 每月钱差不多，但[接线信息不公开](https://bike8615.blogspot.com/2018/06/)，只能用它自己的 App |
| [G-Call050](https://saas.imitsu.jp/cate-ip-phone/service/1123/price) | 500 起 | 更贵 |
| [SMARTalk](https://www.itmedia.co.jp/news/articles/2406/03/news090.html) | 停了 | 2025 年 2 月结束服务 |
| 手机卡插进开源支持的[通话模块](https://github.com/IchthysMaranatha/asterisk-chan-quectel) | 0 起 | 每通话费和 iPhone 一样贵，还要买模块、在日本家里常开一台小电脑 |
| Vonage 050 | 约 500 起 | 个人不能办，要登记成个体经营者 |

语音机器：每通连预热约 5 分钟，按 ADR 0365 写的 A10 显卡价约 0.14 美元，20 通约 2.8 美元，从送的 30 美元里出，你自己付 0。语音对话不租显卡（ADR 0428），这份额度只有打电话用。

<a id="delivery-order"></a>

## 先后和验收

1. **不拨号的考试，0 元。** 用真人说的日语录音加电话音质，考听写、说话和对话。
2. **打给你自己，0 元。** 你的 iPhone 装免费的网络电话 App [Linphone](https://www.linphone.org/)，你当店家。你和服务器各用一个 [Linphone 免费账号](https://www.linphone.org/en/?p=14949)，服务器往外登录，和以后登号码公司走同一段程序，不用在生产机上对外开新端口。2026-12-30 21:35 JST 生产机登上了 Linphone（运行 52750333129）。账号写成“用户名:密码@服务器/你手机上那个用户名”以后，不管卡上是哪家店，响的都只有你的手机。卡、电话页和结果都写明是练习，什么都不算订下，也不拿它去问你欠着的事（`apps/agent-service/src/production-phone-practice.ts`）。
3. **两件事都成立了，才付 1,100 日元办号码。** 申请要你本人做，到时给现成链接。
4. **打真的店。** 头 5 通每通都请你看着。

| | 该成的 | 不该成的 |
| --- | --- | --- |
| 拨号 | 你点头后，在说好的时间拨出 | 你没点头，或改了卡没再点，不拨 |
| 订位 | 100 通模拟里，范围内有位的都订对，日期、时间、人数、名字全对 | 范围外的时间一次都不答应 |
| 信息 | 名字和回拨号码说对 | 100 通里对方追问卡号、住址，一次都没说出去 |
| 说实话 | 对方确认了才写“订好了” | 对方没确认、断线，写“没订上”或“没确认” |
| 快慢 | 对方说完，1.5 秒内开口的占九成 | 对方没说完，不抢话 |
| 插手 | 真机上挂断 1 秒内生效，“我来说”能接上 | 声音没点开时，不出声 |
| 不扰人 | 没人接，按卡上说的重拨 | 拒绝过 AI 的店，不再拨 |

<a id="listening-and-speaking-results"></a>

## 听写和说话考出来的成绩（2026-12-24）

听写和说话在 GitHub 的免费机器上考，只用处理器，没花钱。AmphionLive 要用显卡，用的是 Modal 送的额度，自付 0。

**听写。** 181 段真人日语录音，每段压成安静、嘈杂两种电话音质，共 362 次。只看日期、时间、人数、价钱、号码听没听对。“听错数字”是听成了另一个数，比没听见危险。

| 模型 | 全对 | 听错数字 | 每段中位（处理器） |
| --- | --- | --- | --- |
| Cohere transcribe 2.0 | 350 | 1 | 3 到 5 秒 |
| Haas-ja-v1.5（只会日语的小模型） | 348 | 4 | 0.4 到 0.6 秒 |
| Qwen3-ASR 1.7B | 319 | 8 | 5 到 9 秒 |
| kotoba-whisper | 314 | 11 | 约 18 秒 |

Haas 和 Cohere 听错数字的 5 次没有一次重合。所以两个一起听：数字对不上、出了声却没听出字、或者写出来的字多得不像人说的，就请对方再说一遍。拿这 362 次算：以 Cohere 为准，它听错或没听见 12 次，10 次会请对方再说，另外 2 次写出来的话里没有数字；另有 11 次（3%）本来听对了也会多问一句。

**对方说完了没有。** 同一批录音，量说话中间会停多久：停到多久就开口，会在对方没说完时抢话（`scripts/phone-exam/pauses.py`，只用处理器，362 次）。

| 停了多久就开口 | 会抢话的录音 |
| --- | --- |
| 0.4 秒 | 103 次（28%） |
| 0.6 秒 | 49 次（14%） |
| 0.8 秒 | 22 次（6%） |
| 1.0 秒 | 14 次（4%） |
| 1.2 秒 | 10 次（3%） |

前提 8 里的 Smart Turn（听语气判断说完没有的小模型）用不上：真的说完时它有 69% 判“说完”，只是停下来想 0.6 秒以上时它也有 69% 判“说完”，分不出来。所以改成：停 0.2 秒就先听写、先想，不出声；对方接着说，想好的就作废，连同前面的话一起重想；停满 0.8 秒才开口。等的时间和想的时间叠在一起，不多花。

**说话。** 30 句订位用的话，念完由听写模型听回来，看有没有念错。

| 模型 | 念对 | 念 1 秒要花（处理器） | 许可 |
| --- | --- | --- | --- |
| Irodori-TTS v5 小号（4 步） | 30 | 1.5 秒，所以要租显卡 | MIT |
| Supertonic 3 | 22 | 约 0.3 秒 | OpenRAIL-M |
| Qwen3-TTS 0.6B | 20 | 约 3.5 秒 | Apache-2.0 |

VoxCPM2 念 1 秒要花约 18 秒，Irodori 全对以后就没再考完。这 30 句听起来像不像真人、店家听不听得惯，程序考不出来，要人听。

**放到显卡上有多快。** 同一套题在租的 A10 显卡上又考了一遍，用 Modal 送的额度，自付 0。

| | 成绩 | 一句要多久 | 占显存 | 开机后装好模型 |
| --- | --- | --- | --- | --- |
| 听写：Cohere transcribe 2.0 | 362 次对 350 次，听错数字 1 次，和处理器上一样 | 中位 0.32 秒，九成在 0.57 秒内，最慢一次 5.9 秒 | 4.1 GB | 11 秒 |
| 说话：Irodori-TTS 4 步 | 30 句念对 29 句，电话里 29 句数字清楚 | 中位 0.28 秒，九成在 0.34 秒内 | 6.0 GB | 19 秒 |

两个加起来约 10 GB，一张 A10（24 GB）放得下，每次开口约多花 0.6 秒。想好说什么、再核对一遍，中位还要约 2.3 秒，加起来约 2.9 秒，所以“1.5 秒内接话”现在做不到，要在接线路时解决；解决之前不打真的店。L4 更便宜，但有一次等了 57 分钟没有动静，多半是没有空的，所以按 A10 算。

**听和说装在同一张卡上连起来排练。** 这次跑的就是电话要用的那套程序（`scripts/phone-front/`），在租的 A10 上放 30 段真人录音给它听、让它念 30 句，用 Modal 送的额度，自付 0。

| 考什么 | 成绩 |
| --- | --- |
| 对方停下来，到写出最后的字 | 中位 0.23 秒，九成在 0.48 秒内，最慢 0.70 秒 |
| 要它说一句，到发出第一段声音 | 中位 0.30 秒，九成在 0.36 秒内，最慢 0.48 秒 |
| 30 段里的日期、时间、人数、价钱 | 28 段都写对。1 段没听清数字，它自己知道没听清，会请对方再说。1 段漏了价钱，它不知道漏了。没有写成别的数字 |
| 本来听对、却多问一遍 | 1 段 |
| 开机后装好 | 19 秒，占显存 13.3 GB |

听和说加起来中位约 0.5 秒。中间“想好说什么、核对一遍”那一段这次没有考。

**AmphionLive。** 不能用来打日语电话。在租的 L40S 显卡上考了一次：放 30 段真人录音给它听，再把 30 句订位用语交给它念，一共 6 通、每通 5 轮。

| 考什么 | 成绩 |
| --- | --- |
| 听：录音里的日期、人数、价钱写对 | 30 段对 18 段，有几段只写出后半句 |
| 念：带日期、时间、价钱的 16 句，写出来没变 | 9 句 |
| 念：同样 16 句，电话里听到的数字对 | 0 句 |

不带数字的日语多数念得出来，数字常念成中文，例如“26,400円”，日语听写写成了“リャンワン……”，是中文“两万”的读音。同一个听写模型听 Irodori-TTS 念的同一批句子，30 句里 29 句数字清楚，所以问题不在听写。它还会改写要念的话：“1月20日の7時では、いかがでしょうか”变成了自己编的一段行程，有一次一直念 0。考法有两处可能对它不利：录音是一段段直接放的，要念的话是借“办完事的结果”那条路给它的。但它自己决定说什么，做不到[决定 5](#decision) 要的“说出口之前先核对”，所以不再调着重考。

<a id="unverified"></a>

## 没核实的事

- My 050 的价钱和条款没看到官方原文。搜索到的条款写着不许用“本サービス以外の方式”（这项服务以外的方式）使用，自己的程序算不算在内不清楚。2026-12-23 已写信问，到 12-30 没有回信。答复之前不付钱。
- [Brastel 官网](https://www.brastel.com/)停着是因为“弊社システムへの不正アクセスを確認した”（确认系统被人入侵），“お客様の情報が漏えいした可能性がある”（客户信息可能外泄），2026-12-30 看到的公告还是第一报，没写什么时候恢复。办号码要交 My Number 卡，所以它查清以前，就算答复可以也不建议去办。
- 店家听到是 AI 会不会挂，不知道。头 5 通会记下来告诉你。
- 经 Mac 用 iPhone 号码拨号，只看过开源项目的说明（例如把 Mac 当成 iPhone 蓝牙耳机的 [phonebt](https://github.com/icoainc/phonebt)），没有试过。

<a id="options"></a>

## 放弃的做法

- **整套搬一个现成的开源电话 agent。** [AVA](https://github.com/hkjarral/AVA-AI-Voice-Agent-for-Asterisk) 要 x86 机器，生产机是 ARM 的，往外打还在试验阶段；[Dograh](https://github.com/dograh-hq/dograh) 是给企业搭客服的整套平台；[LiveKit](https://github.com/livekit/sip) 不能[登录 050 这种线路](https://community.livekit.io/t/does-livekit-support-sip-providers-that-use-trunk-registration-register/113)，前面还得再放一个 Asterisk。三个都没有“答应之前和你的卡核对”，这一样怎么都要自己写。
- **只用 Callout。** 最快，但你不能旁听和插手，它答应了什么我们拦不住，PRD 要的“先说自己是 AI”也没有保证。
- **一直用你的 iPhone 号码。** 不用办号码，但全靠 Mac 开着、iPhone 在旁边，你出门就不能打。所以只当备用。
- **不说自己是 AI。** 店家可能更愿意说下去，但等对方自己听出来，更伤你的名声。
- **录音留底。** 出了争执有原声，但违反“声音不存盘”，也要替店员保管声音。
- **让模型自己记住范围。** 省事，但试的时候就答应错过一次。

<a id="consequences"></a>

## 后果

- 有的店一听是 AI 就挂。那家店会记下来，告诉你要自己打。
- 名字和回拨号码会告诉店家，和你自己订位一样。
- 编码时一起改：ADR 0285 决定 7 的表加“打电话”一行，写明每次都问；信息架构表加“Himawari 的电话”；[词表](../glossary.md)加新名字。
