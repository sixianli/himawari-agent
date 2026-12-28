---
status: active
document_type: adr
decision_status: accepted
approved_version: "8719fe2ccd6d"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrXPzRC72tgiyhPYPExj3NtN"
approved_at: "2026-12-23T14:14:51Z"
approved_choice: "改，下午再量一次"
supersedes: ""
superseded_by: ""
amends: "docs/adr/0393-voice-app-work-starts-now-and-the-five-gates-guard-testflight.md"
date: "2026-12-23"
covers: "scripts/voice-front"
verified_at: "7b00f4c11"
---

# ADR 0404：语音接通：亚洲的显卡不够时，备用那台去远处找

[ADR 0393](0393-voice-app-work-starts-now-and-the-five-gates-guard-testflight.md) 决定 5 说：接通重量以后没过，“就带数据再来问，不悄悄放宽”。量完没过，这份就是带着数据回来的改法。“接通”指按下语音按钮到能对着它说话；“L40S”是现在租的显卡型号，在 Modal（按秒租显卡的公司）上现开现关。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。** ChatGPT、Claude 的语音按下去一两秒就能说。推断是因为它们的显卡一直开着，没有“现开一台”这一步；一直开一台 L40S 一天约 48 美元（每秒 0.000553 美元乘 86400 秒，<https://modal.com/pricing>），不花钱就只能现开。

**根因还是表面。** 根因。现在每通同时开两台，但两台都只在亚洲找，亚洲没有空的时候两台一起等，备用等于没有。备用那台去别处找，才真的是备用。

<a id="facts"></a>

## 量到的

| 量了什么 | 什么时候（12-23，日本时间） | 结果 |
| --- | --- | --- |
| 接通，两台都在亚洲（运行 51261403507） | 15:20～18:54，15 次 | 11 次在 20 秒内，中位 12.6 秒；慢的 4 次是 20、25、29、76 秒 |
| 只分显卡，亚洲的 L40S（运行 51326363287） | 20:58～22:50，15 次 | 全分到，最慢 7.0 秒 |
| 只分显卡，东京附近优先、不够就去别处的 L40S（同上） | 同上 | 全分到，最慢 3.4 秒；5 次在亚洲，9 次在美国东部，1 次在西欧 |
| 只分显卡，亚洲的 A100 和 RTX PRO 6000（同上） | 同上 | 等了 120 秒，30 次一次都没分到 |

- 慢的 4 次里，读回显存快照只要 6～10 秒，其余时间都在等 Modal 分显卡；两台每次都落在亚洲同一个地方，前后差不到 1 秒。
- 晚上亚洲不缺显卡，所以晚上再量一遍很可能会过，但那只说明晚上能用，说明不了下午。
- 没量过：远处那台第一次要多久、走远处时说话会慢多少。按东京到美国东部一来一回约 0.16 秒估算，接话从 1.44 秒变成约 1.6 秒。

<a id="premises"></a>

## 前提

1. ADR 0393 决定 2：接通、插话、办事“三项的线不变”；接话“中位 1.5 秒内，而且测试句里一句都不抢话”。
2. ADR 0393 决定 6：“补量只用每月送的额度，最多再用 3 美元。”已用 2.98 美元，差不多用完了。这个月一共用了 12.21 美元，全走送的 30 美元，自付 0（Modal 记账，运行 51349076290，12-23 23:04）。
3. Modal 的说明：“Modal will attempt to schedule your containers as close to that location as possible.”附近没有空的，就去更远的地方找（<https://modal.com/docs/guide/region-selection>）。
4. Modal 的说明：显存快照按机器种类分开存，“GPU Functions need 2-3 snapshots per GPU type.”（<https://modal.com/docs/guide/memory-snapshot>）。所以远处的机器要先花时间各存一份，一份约 10 分钟、0.45 美元。
5. 多出来的 4 美元怎么来：亚洲重存 1 份、远处存 2～3 份快照约 1.8 美元，15 次接通约 1.3 美元，只走远处的 10 通约 0.3 美元，30 句没见过的新句子约 0.5 美元。

<a id="decisions"></a>

## 决定

1. **一台在亚洲，一台去远处找。** 每通仍然同时开两台 L40S。一台照旧只在亚洲，另一台用 Modal 的“东京附近优先，不够就去别处”。
2. **能用亚洲的就用亚洲的。** 远处那台先好时，等亚洲那台到按下后第 12 秒；到时还没好，就用远处那台。没用上的马上关。
3. **下午重量，线不放宽。** 在上次慢的时段（15:00～19:00）隔开量 15 次，仍要 90% 在 20 秒内。另外打 10 通只走远处的电话，看接话和插话还过不过原来的线。
4. **自己仍付 0 美元。** 补量的上限从 3 美元加到 7 美元，只用 Modal 每月送的 30 美元。中文题再用 Claude 套餐送的额度，最多 0.6 美元。
5. **还不过就停。** 带着新数据再来问，不自己换线、不自己加钱。

<a id="implementation"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `scripts/voice-front/front.json` 列着亚洲和远处两种显卡，`scripts/voice-front/front_app.py` 各租一台；`scripts/voice-front/test_voice_front.py`「test_only_the_first_place_is_near_and_the_other_may_go_far」 |  |
| 2 | 已做 | `test/integration/device-voice-call.test.ts`「[ADR-0404] a near graphics card and a far one」七条：先等亚洲、到时用远处、亚洲开不了就不等、远处先走了还能用亚洲、挂断时两台都不留、没人要的那台开完自己走、一直开不起来才掐断 |  |
| 3 | 已做 | 12-24 15:19～18:39 隔 14 分钟量 15 次，全在 20 秒内，中位 12 秒，6 次用了美国或欧洲的显卡（[运行 51522829286](https://github.com/sixianli/himawari-agent/actions/runs/51522829286)）；只走远处的 10 通：插话过，接话中位 1.61 秒，比线慢 0.11 秒（[运行 51364106285](https://github.com/sixianli/himawari-agent/actions/runs/51364106285)）。`scripts/voice-front/test_voice_front.py`「test_connect_needs_nine_of_ten_within_the_limit」 |  |
| 4 | 已做 | 补量一共用了约 5.2 美元送的额度，没到 7 美元；到 12-24 18:40 本月用了 15.22 美元，自付 0（Modal 记账，运行 51522829286）；`scripts/voice-front/test_voice_front.py`「test_a_run_that_could_pass_the_free_credit_is_refused」 |  |
| 5 | 已做 | 接通过了；远处的接话慢 0.11 秒没过，带数据问了 Andy，12-28 同意按 1.7 秒算（[ADR 0408](0408-voice-calls-may-answer-from-farther-away.md)）；`scripts/voice-front/test_voice_front.py`「test_reply_from_a_far_card_may_take_a_little_longer」 |  |

<a id="options"></a>

## 放弃的做法

- **两台都在亚洲，晚上再量一次。** 数字会好看，你下午按下去还是可能等一分钟。
- **备用那台换成 A100 或 RTX PRO 6000。** 亚洲一次都分不到。
- **指定美国西部。** 离东京更近，但指定单个地区要乘 1.75 的价，现在是 1.15。
- **一直开着一台。** 一天约 48 美元。

<a id="consequences"></a>

## 后果

- 亚洲缺显卡时，那一通的声音会经过美国或欧洲的机器，接话慢约 0.16 秒。声音只经过、不保存，和现在一样。
- 每通多花的钱很少：两台本来就都开，只多了等亚洲那台的几秒。
- 没用上的那台如果还在开机，不掐断：让它开完，5 秒里没人要就自己走，约多花 0.01 美元。Modal 说它会不定期重存快照（“Modal recaptures Memory Snapshots to keep up with the platform's latest runtime and security changes.”，同前提 4 的页面），重存要约 10 分钟；每次都掐断的话就永远存不完，以后一直接不通。已经开好、等着的那台照旧马上关。
- 要存快照的机器种类变多，改一次语音前台的代码，重新存快照要用掉更多送的额度。
