---
status: active
document_type: adr
decision_status: accepted
approved_version: "9e141cf80a8f"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrRnRACCt8QP8Qp1viNph8NK"
approved_at: "2026-12-21T21:01:51Z"
approved_choice: "开源 9B，0 美元"
implementation: in_progress
supersedes: ""
superseded_by: ""
amends: "docs/adr/0229-native-apple-clients-and-device-api.md, docs/adr/0230-perception-records-and-memories-inferred-from-perception.md"
date: "2026-12-22"
covers: "clients/apple/Sources/HimawariListen/AudioCapture.swift, clients/apple/Sources/HimawariChat/ChatInputBar.swift, packages/platform-node/src/speech-synthesis.ts, packages/platform-node/src/device-api-routes.ts"
verified_at: "d983b739"
---

# ADR 0365：用开源语音前台和 Himawari 全双工说话，办事仍归主对话

<a id="contents"></a>

## 阅读导航

- [两个问题的回答](#answers)
- [前提](#premises)
- [实测和费用](#facts)
- [决定](#decision)
- [上线顺序](#delivery-order)
- [实现对照](#implementation)
- [放弃的做法](#options)
- [后果](#consequences)

本文的“全双工”指边听边说：Himawari 说话时也在听，你随时能插话。“语音前台”指只管听、说、停的语音模型；“大脑”指主对话里的 Himawari，用的是现在的主模型、记忆、规矩和工具。“接话”指你说完到它出声；“冷启动”指租来的显卡从没开到能用。**[决定](#decision) 第 10 条已由 [ADR 0393](0393-voice-app-work-starts-now-and-the-five-gates-guard-testflight.md) 改：现在就写 App，五项门槛改在上 TestFlight 前全过，接话和中文两项的量法也改了；第 6 条补上“以 iPhone 那份听写为主”。** 可点原型和 28 秒实测录音：<https://claude.ai/artifact/RKmqLeZoSJeTHX5nWe673t>。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。** 都分成快的语音前台和慢的大脑两层。OpenAI 的 GPT-Live：“built on a full-duplex architecture, meaning it can listen and speak at the same time”，要搜索或深想时交给后台模型，“brings the result back into the conversation when it's ready”（<https://openai.com/index/introducing-gpt-live/>）；开发者可以把后台换成自己的 agent（<https://developers.openai.com/api/docs/guides/live>）。用户看到的是：接话像真人，能插话，查东西时还能接着聊。Claude 的语音还是一人一句地轮流说，能打断。

**根因还是表面。** 根因。Himawari 不能自然说话，不是缺一个好听的声音：主模型不用工具时，第一个字的中位数约 10 秒（项目记忆 `first-word-latency-2026-12`，30 轮），而人聊天大约 1 秒就要有回应。只给主模型接上听写和朗读，怎么调都要等 10 秒，也没法边说边听。所以必须有一个 1 秒内接话的前台，把慢的事交给大脑。

<a id="premises"></a>

## 前提

1. Andy 2026-12-22：“我要体验最好的开源方案，也不是说不想花钱，但是如果太贵的话我用不起”；看到每月最多自付 40 美元后又问：“要花这么多钱吗？”
2. 只有一个大脑。[产品愿景](../product-vision.md)原则 5：“多接入、多感知都是同一个权威 Agent 的不同感官”。
3. App 只连自己的服务器。[ADR 0296](0296-foundational-architecture-principles.md) 决定 3：“所有客户端只连产品自己的网关”。
4. 你对 Himawari 说的话和打字同一套权限。[ADR 0230](0230-perception-records-and-memories-inferred-from-perception.md) 决定 4：“口头指令和打字走同一套权限：涉及钱、删除、对外发送的仍要确认”；原声不保留。
5. 0230 决定 10 写着“不使用按量付费的实时语音模型”，[PRD v0.3](https://github.com/sixianli/himawari-agent/blob/2f0f9f248a3a71295db329d8919a2e182c27e8a9/docs/prd-v0.3.md) 写着“实时语音对话要用贵模型，这一版不做”。本 ADR 改这两处：前台用开源模型，只付显卡租金。
6. iPhone 现在录音没开回声消除：`AudioCapture.swift` 用的是 `mode: .default`。不改的话，外放时它会听见自己。
7. 首选模型 AmphionLive-1.0（Apache 2.0，模型、数据、程序全开源，<https://github.com/AmphionTeam/AmphionLive>）每 80 毫秒决定一次听、说还是让，并且自带“把你的原话交给后台 agent、再把结果说回来”，已接好 Himawari 底层用的 Pi。它发布才两周，自述是研究预览。
8. 9B 版要约 28 GiB 显存，4B 版约 20 GiB（<https://github.com/AmphionTeam/AmphionLive/blob/main/model_serving/README.md>）。东京生产机没有显卡，Andy 的 Mac 内存 8GB，都跑不了，只能租。

<a id="facts"></a>

## 实测和费用

2026-12-22 在它的公开试用页（<https://live.fourhz.ai>）用合成的中文语音打了 5 通电话，读它回传的事件时间：

| 看什么 | 结果 |
| --- | --- |
| 接话 | 10 次，中位 1.1 秒，最快 0.8 秒，最慢 2.0 秒 |
| 说到一半被插话 | 5 次都停，你开口后 1.2 到 1.4 秒 |
| 它说话时你“嗯嗯”一声 | 1 次，没被打断，接着说 |
| 该交给后台的事 | 7 次里 6 次交了，讲故事、处理邮件交的基本是原话，夹着听错的字。漏的 1 次是“明天十点有约，九点半提醒你出门”，它没交，却答“好，我记下了” |
| 听错 | 会。“神保町”听成“神保厅”；有一句关于天气的问话整句听错；“等一下，先停”听成“线停”，那次它答了“好，我接着讲” |

限制：说话的是合成音，次数少，不是 Himawari 接上去的效果，也没量到声音从手机喇叭出来的时间。

费用按 Modal（按秒计费的显卡租用，<https://modal.com/pricing>，每月送 30 美元）2026-12-22 的价算：9B 用 L40S 显卡约 2.8 美元一小时，4B 用 A10 约 1.65 美元一小时（含处理器、内存和选定地区加价 15%）。假设每通 5 分钟，每通另有 3 分钟开机和等待也计费：

| 每天说多久 | 9B（推荐） | 4B | GPT-Live 对照 |
| --- | --- | --- | --- |
| 10 分钟 | 0 | 0 | 15 |
| 30 分钟 | 约 37 | 约 10 | 45 |
| 60 分钟 | 约 104 | 约 49 | 90 |

单位是美元一个月，已扣掉送的 30 美元。只用送的额度、自己不付钱时，9B 每月约能开机 10.7 小时，合每天说 13 分钟；4B 约 18.2 小时，合每天 23 分钟。GPT-Live 只算每分钟 0.05 美元的语音费，不含后台。开源不比 GPT-Live 便宜很多，好处是声音只经过自己的服务器和自己租的机器、能换、不受一家限制；代价是要等开机。送多少由 Modal 定，哪天它不送了，就停用语音来问你，不自动扣钱。AmphionLive 论文自测里 GPT-Live 办事得分更高（67.8% 对 51.6%），但按现有规矩不能用，这里只作对照。

<a id="decision"></a>

## 决定

1. **分两层，一个 Himawari。** 语音前台只管听、说、停、附和、寒暄，和把结果说回来；凡是要用到记忆、事实、规矩、工具的，都把你的原话交给主对话，当作你发的一条消息，走同一个收件箱、同一套权限和同意卡片。前台只有“转交”这一个工具，拿不到记忆库、密码和账号，也不许说大脑没回报过的“做好了”。实测它会漏交，所以你每说完一句，判断模型（现在用的 Jev）对着文字核一次该不该交，漏了由服务器补交。
2. **前台用 AmphionLive-1.0-9B，自己租显卡跑。** 不用它的公开试用服务：那里会短暂保存通话声音和文字。前台做成可换的一层，模型名、地址、声音都在服务器配置里，换模型不用更新 App。
3. **说话时不离开主对话。** 输入条没打字时，右边是声波圆钮，点一下就开始说；输入条变成通话条（静音、打字、结束），顶上的 Himawari 形象跟着听、说、办事变。两边说的话都变成主对话里的文字；它被打断、没说出口的部分不算说过。锁屏和切到别的 App 时继续，灵动岛上能看到和结束。
4. **打断只停声音，不停办事。** 你一开口它就停下来听；正在后台办的事继续，除非你说的意思是别办了，这个意思由模型判断。
5. **接通前就能说。** 点下去立刻开始听写，显卡还没开好时，第一句话先交给大脑，等前台接通，结果也差不多到了。界面照实写“正在接通”。挂断 2 分钟后关显卡，3 分钟没人说话自动结束；两个数在服务器配置里。
6. **两份听写都交给大脑。** iPhone 本机的一份和前台的一份一起给主模型，由它按上下文判断；人名、地名、时间、数字对不上又会影响结果时，先念给你确认再办。
7. **同意照旧。** 嘴上说同意和打字说同意一样算数；要你本人在场的那几类仍要面容识别。
8. **声音的路。** iPhone 打开系统的语音处理（回声消除、降噪），声音经自己的服务器转到显卡；显卡主动连回服务器，不对外开口。声音不存盘，只留文字。交给前台的文字先过现有的遮盖。
9. **自己付 0 美元，只用每月送的额度。** 在租显卡的账号里把每月总用量封在送的 30 美元，程序出错也越不过去。按上面的假设，每天约能说 13 分钟，没用完的日子可以留给别的日子。用量页显示这个月说了多久、还剩多久（按开机秒数和单价算）。用完就说明原因并停用语音，打字和听写照常，不悄悄换成差的模型。以后觉得不够，由你自己决定加不加钱。
10. **先测后写。** 用送的额度把模型跑起来，Andy 自己先聊，以下五项都过才写 App：接通 90% 在 20 秒内；接话中位 1.2 秒内；插话后 90% 在 1.5 秒内停声；30 句带人名、地名、时间、数字的中文，交到大脑手里意思对的至少 95%；该办的事加上补交后一件不漏。不过就带着数据回来重定，不降标准。

<a id="delivery-order"></a>

## 上线顺序

1. 跑起 9B，量五项。已做完，结果和重定的门槛见 [ADR 0393](0393-voice-app-work-starts-now-and-the-five-gates-guard-testflight.md)。
2. 服务器：前台接口、转交和说回来、开关显卡、用量。真服务测试，不用假替身。
3. iPhone：语音处理、通话条、锁屏和灵动岛。端到端用例：插话停声、说话时办事、等同意、断网重连、上线中不掉线；反向用例：外放时不被自己的声音打断，前台不说没做成的“做好了”。
4. ADR 0393 的五项都过了才上 TestFlight，Andy 真人用一周，再决定 Mac 端。

<a id="implementation"></a>

## 实现对照

服务器这一半已写好，没有 `voiceCall` 这节配置就整个关着；iPhone 那一半也写好了，服务器没打开时声波按钮不出现。

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `packages/platform-node/test/voice-call.replay.unit.test.ts`「[ADR-0365-D1] hands over a task the front only claimed to have noted, and says what it claimed」；`packages/application/test/voice-call.unit.test.ts`「[ADR-0365-D1] hands a sentence over when the judge cannot answer, so nothing is lost」；每句话先判断是要办事、随口聊还是叫安静，前台自己要转交的也过这一关：`test/integration/device-voice-call.test.ts`「[ADR-0365-D1] 显卡前台自己说要转交，判断是随口聊的话就不开任务，话照样留在聊天里」 |  |
| 2 | 已做 | `packages/platform-node/test/startup-configuration.unit.test.ts`「[ADR-0365] reads the whole voice call setting, and leaves voice calls off without it」 |  |
| 3 | 没做 | 两边说的话记成主对话的文字、没说出口的不算，iPhone 的通话条、锁屏和灵动岛都在 main。2026-12-28 14:16 JST 已在生产打开。Andy 当天 18:18 JST 用真手机打不通（I-261228-nzdb），修复是 [PR 1939](https://github.com/sixianli/himawari-agent/pull/1939)；差：装上带修复的包，用真手机打通一次，由语音线程做 | 2027-01-12 |
| 4 | 已做 | `packages/platform-node/test/voice-call.replay.unit.test.ts`「[ADR-0365-D4] stops the sound when the owner cuts in, keeps where it stopped, and hands the correction over」 |  |
| 5 | 没做 | 接通前先交给大脑、点下去就听写、3 分钟没人说话就结束都在 main。2026-12-28 14:16 JST 已在生产打开。Andy 当天 18:18 JST 用真手机打不通（I-261228-nzdb），修复是 [PR 1939](https://github.com/sixianli/himawari-agent/pull/1939)；差：装上带修复的包，用真手机打通一次，由语音线程做 | 2027-01-12 |
| 6 | 已做 | `test/integration/owner-messages-inbox.test.ts`「[ADR-0365] gives the brain both dictations and what the call already said」 |  |
| 7 | 已做 | `packages/application/test/voice-call.unit.test.ts`「[ADR-0365-D7] asks for the owner's consent once per approval」 |  |
| 8 | 没做 | 用一次就作废的票和回声消除都在 main。2026-12-28 14:16 JST 已在生产打开。Andy 当天 18:18 JST 用真手机打不通（I-261228-nzdb），修复是 [PR 1939](https://github.com/sixianli/himawari-agent/pull/1939)；差：装上带修复的包，用真手机打通一次，由语音线程做 | 2027-01-12 |
| 9 | 已做 | `test/integration/voice-credit.test.ts`「[ADR-0365] counts calls Modal has not billed yet, from asking for the card until it goes idle」；`apps/agent-service/test/developer-pages.unit.test.ts`「[ADR-0365-D9] 语音通话写这个月说了多久、还剩多久；没说过、用完了、点了某一天各有各的写法」 |  |
| 10 | 已做 | 五项都过了；门槛由 [ADR 0393](0393-voice-app-work-starts-now-and-the-five-gates-guard-testflight.md) 和 [ADR 0408](0408-voice-calls-may-answer-from-farther-away.md) 管；`scripts/voice-front/test_voice_front.py`「test_reply_from_a_far_card_may_take_a_little_longer」 |  |

代码和测试在哪：

| 决定 | 代码 | 测试 |
| --- | --- | --- |
| 1：交给主对话、补交、只认大脑回报 | `packages/application/src/services/voice-call.ts`、`packages/application/src/services/voice-turn-answer.ts`、`apps/agent-service/src/production-voice-thread.ts` | `packages/application/test/voice-call.unit.test.ts`、`packages/platform-node/test/voice-call.replay.unit.test.ts`（回放 5 通真录音） |
| 2：前台可换，模型和声音在配置里 | `packages/platform-node/src/amphion-voice-front.ts`、`packages/platform-node/src/modal-voice-host.ts`；配置 `voiceCall` 由 `packages/platform-node/src/strict-configuration.ts` 核对，值取自 `scripts/voice-front/front.json` | `packages/platform-node/test/modal-voice-host.unit.test.ts`、`packages/platform-node/test/startup-configuration.unit.test.ts` |
| 3：说的话变成主对话里的文字，没说出口的不算 | `packages/application/src/services/call-speech.ts`、`packages/persistence-sqlite/src/sqlite-thread-operations.ts` | `test/integration/owner-messages-inbox.test.ts` |
| 5：接通前就能说；挂断 2 分钟关显卡，3 分钟没人说话结束 | `packages/application/src/services/voice-call.ts`；关显卡的 2 分钟由 Modal 自己执行，写在 `scripts/voice-front/front.json` 的 `scaledownSeconds` | `test/integration/device-voice-call.test.ts` |
| 6：两份听写都交给大脑 | `packages/application/src/services/voice-hearing.ts`、`packages/prompt-catalog/src/chat.ts` | `packages/application/test/voice-call.unit.test.ts` |
| 8：显卡主动连回服务器，用一次就作废的票进门 | `packages/platform-node/src/device-voice-call.ts`、`packages/platform-node/src/voice-front-lines.ts`、`scripts/voice-front/line.py` | `test/integration/device-voice-call.test.ts`、`scripts/voice-front/test_line.py` |
| 9：额度用完就停，用量按 Modal 的账和开机时间算，等接通时开着的第二台也算；花费页写这个月说了多久、还剩多久 | `packages/application/src/services/voice-credit.ts`、`apps/agent-service/src/production-voice-calls.ts`、`apps/agent-service/src/developer-screens/money.ts` | `test/integration/voice-credit.test.ts`、`test/integration/device-voice-call.test.ts`、`apps/agent-service/test/developer-pages.unit.test.ts` |

开显卡的钥匙用 `.github/workflows/production-ops.yml` 的 `voice-front-install` 装进生产机的密钥目录。

<a id="options"></a>

## 放弃的做法

- **只给主模型接听写和朗读。** 每句等约 10 秒，也不能边听边说。
- **用小零件拼（断句、听写、小模型、Qwen 声音），跑在东京机器上。** 每月只要几美元、没有冷启动，但仍是轮流说，靠规则猜你说完没有，不是全双工。
- **阿里的 Qwen 实时语音。** 便宜、不用等开机，效果没实测；但模型不开源，靠检测静音来分轮次。第 10 条不过时，它是第一个备选。
- **显卡全天开着。** 没有等待，但一个月约 2,000 美元。
- **其他开源模型。** MiniCPM-o 4.5 中文可以，但 1 秒才判断一次，也没有转交后台；Moshi、PersonaPlex 只会英文。
- **直接用现有的 Serena 朗读接口。** 它只会把字念出来，不会听。声音可以沿用：AmphionLive 也带 Serena。

<a id="consequences"></a>

## 后果

- 办事类的问题，它会先应一声，真正的结果仍要等大脑，快慢由主模型决定。
- 你对着它说出的密码会直接进语音前台，没法先遮盖。机器是自己租的、声音不存盘，但仍离开了手机；密码请继续用钥匙串。
- 旁边有人说话或开着电视时，它可能搭腔：论文自测里，旁人说话有 88% 会得到回应（<https://arxiv.org/abs/2612.13684>）。第一版先靠静音钮和 iPhone 的人声隔离。
- 冷启动能不能压到 20 秒还没核实。模型官方写开机要 5 到 15 分钟，要靠 Modal 仍在试验阶段的显卡快照跳过去，这是方案最大的未知数，所以放在第一步测。
