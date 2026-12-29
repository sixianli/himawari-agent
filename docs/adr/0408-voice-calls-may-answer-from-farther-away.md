---
status: active
document_type: adr
decision_status: accepted
approved_version: "897c40e36c23"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrHTtqH7ZBoM4BZid9E9G2qk"
approved_at: "2026-12-28T02:35:54Z"
approved_choice: "算过,接着上线"
implementation: in_progress
supersedes: ""
superseded_by: ""
amends: "docs/adr/0393-voice-app-work-starts-now-and-the-five-gates-guard-testflight.md"
date: "2026-12-24"
covers: "scripts/voice-front"
verified_at: 488cc60be65c8aabac212e0b307528545cc75cbd
---

# ADR 0408：亚洲没有空显卡时，语音接话慢 0.1 秒也收下

[ADR 0404](0404-a-second-graphics-card-may-come-from-farther-away.md) 决定 5 说：重量以后还不过，“带着新数据再来问”。接通这次过了，可是走远处那台显卡的通话，接话比定好的线慢 0.1 秒，所以来问。“接通”指按下语音按钮到能对着它说话；“接话”指你说完到它开口。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。** ChatGPT、Claude 的语音在显卡忙的时候照样能打通，用户感觉不到换了机房。推断是因为它们各地都有一直开着的显卡；我们不花钱，只能忙的时候借远处的。

**根因还是表面。** 慢的 0.1 秒多是声音来回美国、欧洲花的时间，是真实的距离，调设置去不掉。要去掉只能一直开一台亚洲的显卡，一天约 48 美元（[ADR 0404](0404-a-second-graphics-card-may-come-from-farther-away.md) 有算法）。

<a id="facts"></a>

## 量到的

| 量了什么 | 什么时候（日本时间） | 结果 |
| --- | --- | --- |
| 接通，亚洲和远处各开一台（运行 51522829286） | 12-24 15:19～18:39，每 14 分钟一次，共 15 次 | 15 次全在 20 秒内，中位 12 秒，最慢 13.6 秒，过 |
| 这 15 次最后用了哪里的显卡 | 同上 | 9 次在亚洲，6 次在美国东部或欧洲；这 6 次里 4 次在 15:19～16:03 |
| 如果只用亚洲那台 | 同上 | 11 次在 20 秒内，不过 |
| 接话，亚洲的显卡（运行 51038178930） | 12-22 | 中位 1.44 秒，74 句没有抢话，过 |
| 接话，远处的显卡（运行 51364106285） | 12-24 凌晨 | 中位 1.61 秒，最慢 1.77 秒，50 句没有抢话；比 1.5 秒的线慢 0.11 秒 |
| 插话，远处的显卡（同上） | 同上 | 20 次全在 1.26 秒内停，过 |

15 次只能说明这一个下午。远处那台的接话时间包含按距离算进去的线路时间 0.17 秒，不是真手机打出来的。

<a id="decisions"></a>

## 决定

1. **远处的显卡，接话中位 1.7 秒以内算过。** 亚洲的显卡仍是 1.5 秒。两种都不许抢一句话。
2. **还是能用亚洲的就用亚洲的。** 亚洲那台先等到按下后第 12 秒，这一条不变。
3. **其余四项的线不变。** 上线后真打通一次，再进 TestFlight。

<a id="implementation"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | 两条线写在 `scripts/voice-front/gates.json`；`scripts/voice-front/test_voice_front.py`「test_reply_from_a_far_card_may_take_a_little_longer」；远处量过的那 10 通按新线重算是过 |  |
| 2 | 已做 | `scripts/voice-front/front.json` 的 `preferFirstSeconds` 还是 12；`test/integration/device-voice-call.test.ts`「[ADR-0404] a near graphics card and a far one」 |  |
| 3 | 没做 | 其余四项的线没动；用真服务器代码和真显卡真打一通过了（[运行 52209866016](https://github.com/sixianli/himawari-agent/actions/runs/52209866016)：17.2 秒接通，说完 0.9 秒开口），手机那头是合成的声音。2026-12-28 14:16 JST 已在生产打开。Andy 当天 18:18 JST 用真手机打不通（I-261228-nzdb），修复是 [PR 1939](https://github.com/sixianli/himawari-agent/pull/1939)；差：装上带修复的包，用真手机打通一次，由语音线程做 | 2027-01-12 |

<a id="options"></a>

## 放弃的做法

- **先把远处那台调快。** 接话快的那组设置试过，中位 1.19 秒，可是约每 5 句抢 1 句（ADR 0393 记着）。慢 0.1 秒比被打断好。
- **只用亚洲那台。** 忙的时候 15 次有 4 次要等 23 秒以上，接通就不过了。

<a id="consequences"></a>

## 后果

- 下午忙的时候，约四成通话会慢 0.1～0.2 秒接话。这个比例只来自一个下午。
- 声音会经过美国或欧洲的机器，只经过、不保存，和 ADR 0404 定的一样。
