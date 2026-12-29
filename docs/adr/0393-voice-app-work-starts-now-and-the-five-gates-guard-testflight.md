---
status: active
document_type: adr
decision_status: accepted
approved_version: "632252a45d10"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrRNtXk758D9SNS3nxSGwpvK"
approved_at: "2026-12-23T02:46:54Z"
approved_choice: "现在就写"
implementation: in_progress
supersedes: ""
superseded_by: ""
amends: "docs/adr/0365-talk-with-himawari-in-full-duplex-voice-through-an-open-voice-front.md"
date: "2026-12-22"
covers: "scripts/voice-front, .github/workflows/voice-front-measure.yml, .github/workflows/voice-front-phone.yml"
verified_at: "05367fb19"
---

# ADR 0393：语音现在就写 App，五项门槛改在上 TestFlight 前全过

本文改 [ADR 0365](0365-talk-with-himawari-in-full-duplex-voice-through-an-open-voice-front.md) 决定 10：原来是五项都过才写 App，量完没有全过，照那一条带着数据回来重定。“语音前台”指只管听、说、停的开源语音模型 AmphionLive-1.0-9B；“接话”指你说完到它出声；“抢话”指你一句没说完它就开口。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。** 和 ADR 0365 一样：OpenAI 的 GPT-Live 也是快的语音前台加慢的后台（<https://openai.com/index/introducing-gpt-live/>）。用户看到的是接话像真人、能插话、不抢话。

**根因还是表面。** 接话慢的根因在模型自己：你说完约 0.9 秒它才决定开口，再约 0.35 秒出声，手机再缓冲 0.1 秒。它分不清逗号停顿和说完，逼它早开口就会抢话。接通慢的根因是开机时要把 33 GB 显存内容从快照读回来，每次 8 到 21 秒不等；等机器只占 1 到 5 秒。

<a id="premises"></a>

## 前提

1. ADR 0365 决定 10：“以下五项都过才写 App”“不过就带着数据回来重定，不降标准”。本文把接话的线放宽了，所以要 Andy 重新同意。
2. ADR 0365 决定 6：“iPhone 本机的一份和前台的一份一起给主模型……对不上又会影响结果时，先念给你确认再办”。中文这一项按这条量才算数。
3. ADR 0365 决定 2：“前台做成可换的一层，模型名、地址、声音都在服务器配置里，换模型不用更新 App”。所以现在写的服务器和 App 不会因为以后换前台而白写。
4. Andy 2026-12-22：“记住不要让我花钱啊！”

<a id="facts"></a>

## 量到的

2026-12-22，每遍 50 通合成中文电话，运行编号可在 GitHub Actions 里查。

| 项目 | 门槛 | 接话快的设置（51025560109） | 不抢话的设置（51038178930） |
| --- | --- | --- | --- |
| 接话中位 | 1.2 秒内 | 1.19 秒，但 74 句抢话 14 句 | 1.44 秒，抢话 0 句 |
| 插话后停声 | 90% 在 1.5 秒内 | 32 次全停，90% 在 1.14 秒内 | 32 次全停，90% 在 1.10 秒内 |
| 中文，只看前台听写 | 95% 意思对 | 26/30 | 25/30 |
| 办事，加上补交 | 一件不漏 | 漏 0 | 漏 0 |

- **接通**（和上面两种设置无关）：15 次里 11 次在 20 秒内，中位 14 秒，最慢 28 秒。连着量 8 次里 5 次，隔 25 分钟量 7 次里 6 次（运行 51025590615、51038208025）。
- **中文，两份听写合起来**：用 App 现在的听写程序把第二遍的录音再听一遍（运行 51051788113），30 句的时间和数字全对。两份交给便宜的 DeepSeek V4.1 Flash 读：27 句直接懂对；另外 3 句对不上，都会先问你；没有一句听错就去办。它一共问了 8 次，偏多。主模型读还没量。
- **试过没用的**：中间的力度（每种设置只试 9 句带停顿的话）接话 1.30 秒、不抢话，也到不了 1.2 秒；开源的“说完没有”小模型 Smart Turn 3.2 把 56 处句中停顿里的 53 处当成说完。
- **花费**：Modal 已记账 9.30 美元，全部走每月送的 30 美元，自己付 0。

限制：都是合成音、没有背景声；没量手机喇叭外放和真人说话。

<a id="decision"></a>

## 决定

1. **现在就写服务器和 iPhone 两部分**，照 ADR 0365 的上线顺序第 2、3 步和已同意的原型做。
2. **五项全过才上 TestFlight。** 接通、插话、办事三项的线不变；另外两项改成：
   - 接话：中位 1.5 秒内，而且测试句里一句都不抢话。原来是 1.2 秒，没管抢话。
   - 中文：两份听写都交给主模型读，30 句里直接懂对的至少 95%，没听对就去办的 0 句。
3. **用不抢话的设置**，即官方默认的开口力度，加上“你插话满 0.8 秒必停”。
4. **两份听写以 iPhone 那份为主**，前台那份用来补漏。人名、地名、时间、数字只在两份对不上又会办错时才问你。
5. **接通先改快照再量。** 把开机要读回的显存内容压小，隔开至少 15 次重新量。没过就带数据再来问，不悄悄放宽。
6. **自己仍付 0 美元。** 补量只用每月送的额度，最多再用 3 美元。

<a id="implementation"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 没做 | 服务器和 iPhone 的界面都进了 main。2026-12-28 14:16 JST 已在生产打开。Andy 当天 18:18 JST 用真手机打不通（I-261228-nzdb），修复是 [PR 1939](https://github.com/sixianli/himawari-agent/pull/1939)；差：装上带修复的包，用真手机打通一次，由语音线程做 | 2027-01-12 |
| 2 | 已做 | 五项都过了：远处显卡的接话线由 [ADR 0408](0408-voice-calls-may-answer-from-farther-away.md) 改成 1.7 秒，量到 1.61 秒；`scripts/voice-front/test_voice_front.py`「test_reply_from_a_far_card_may_take_a_little_longer」 |  |
| 3 | 已做 | 不抢话的设置写在 `scripts/voice-front/front.json`，生产打开语音时用的就是它（`scripts/delivery-mode/make-packet.py` 从这个文件取值）；`scripts/delivery-mode/test_make_packet.py`「test_a_voice_call_target_adds_only_the_voice_section_and_its_host_key」 |  |
| 4 | 已做 | `packages/application/test/voice-call.unit.test.ts`「[ADR-0365-D6] uses what the front heard when the phone's transcript never arrives」；`test/integration/owner-messages-inbox.test.ts`「[ADR-0365] gives the brain both dictations and what the call already said」 |  |
| 5 | 已做 | 两处提速：存快照前把不用的显存还回去（`scripts/voice-front/front_server.py`），每通电话同时开两台、先好的那台接、另一台马上关（`packages/platform-node/src/dialed-voice-front.ts`）；隔开量了 15 次，全在 20 秒内（[ADR 0404](0404-a-second-graphics-card-may-come-from-farther-away.md)）；真打一通 17.2 秒接通（[运行 52209866016](https://github.com/sixianli/himawari-agent/actions/runs/52209866016)）；`scripts/voice-front/test_voice_front.py`「test_connect_needs_nine_of_ten_within_the_limit」 |  |
| 6 | 没做 | 超过送的额度就不开机已做；补量用了约 5.2 美元送的额度，自付 0（上限后来由 [ADR 0404](0404-a-second-graphics-card-may-come-from-farther-away.md) 改成 7 美元）；差：用真通话核对一次。2026-12-28 14:16 JST 已在生产打开。Andy 当天 18:18 JST 用真手机打不通（I-261228-nzdb），修复是 [PR 1939](https://github.com/sixianli/himawari-agent/pull/1939)；差：装上带修复的包，用真手机打通一次，由语音线程做 | 2027-01-12 |

<a id="options"></a>

## 放弃的做法

- **先调到 1.2 秒再写 App。** 三轮设置都没做到又快又不抢话，再等也没有把握；差的是 0.24 秒，抢话更让人难受。
- **用接话快的设置。** 每 5 句抢 1 句，其中一次把“加预约”转成了“取消”。
- **换成阿里的 Qwen 实时语音。** 按量收费、不开源，和“不花钱”“开源”两条都冲突。

<a id="consequences"></a>

## 后果

- 你会更早看到能用的语音，但上 TestFlight 前仍可能卡在接通这一项。
- 接话 1.44 秒比真人聊天慢一点，停顿听得出来。
- 前台有时没转交就说“记下了”，靠补交接住；App 里只有大脑回报过的事才显示办好。
