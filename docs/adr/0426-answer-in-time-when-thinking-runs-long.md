---
status: active
document_type: adr
decision_status: accepted
approved_version: "75600aec1a47"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrXexRZHhCXGZtbHGWnGiesf"
approved_at: "2026-12-29T12:32:16Z"
approved_choice: "同意，照方案改"
implementation: in_progress
supersedes: ""
superseded_by: ""
amends: "docs/adr/0396-the-main-conversation-keeps-one-model-and-only-self-contained-jobs-pick-their-own.md, docs/adr/0410-say-first-and-never-stop-to-compact.md"
date: "2026-12-29"
covers: "packages/runtime-pi/src/cuttable-stream.ts, packages/runtime-pi/src/pi-runtime-adapter.ts, packages/runtime-pi/src/quicker-route.ts, packages/runtime-pi/src/thinking-pace.ts, apps/agent-service/src/quick-routes.ts, apps/agent-service/src/thought-teller.ts, apps/agent-service/src/plan-usage-brake.ts"
verified_at: 2a701f249eaf06c293685bdfa58783a407fe477a
---

# ADR 0426：10 秒内看到它在想什么，想太久就收住，卡住就换路

<a id="ask"></a>

## 要定什么

**同意下面四处改法，治 12-24 起变慢的两个根因：想太久、模型服务卡住。**

| 出了什么事 | 现在 | 改成 |
| --- | --- | --- |
| 平常每一句 | DeepSeek 普通版 | 同一个模型的快速版 |
| 模型服务卡住 | 干等，等过 23 秒 | 5 秒没动静，另一版也去答，谁先到用谁 |
| 6 秒还没开口 | 只写“在想” | 写它真的在想什么 |
| 一直想不完 | 没有上限，等过 180 秒 | 想满 20 秒就收住，照想到的回答 |

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。**

- Claude App：想的时候有一行带计时的“Thinking”，可以点开看（<https://support.claude.com/en/articles/8664678>）。
- Gemini：想的时候旁边有“Answer now”，点了就显示“Skipping in-depth thinking”，不想了直接答，还是用你选的那个模型（<https://9to5google.com/2026/01/18/gemini-answer-now/>，没找到 Google 自己的说明页）。
- ChatGPT：平常默认用不深想的 Instant，复杂的才自动多想（<https://help.openai.com/en/articles/11909943-gpt-5-in-chatgpt>）。
- 通义千问给开发者的做法：想到上限就补一句“时间有限，直接答”，再让它接着写答案（<https://qwen.readthedocs.io/en/latest/getting_started/quickstart.html>）。

**根因还是表面。** 根因是 12-24 主对话从 Claude 换成 DeepSeek：它低档也不限想多久，又只有一条路可走。决定 1、2、4 治这两处。决定 3 不让它变快，只是让你等的时候看得见。

<a id="facts"></a>

## 事实

生产机 7 天逐轮核对（2026-12-22 到 12-29 18:50 JST，只读，运行 52493985521、52494238756）。[ADR 0410](0410-say-first-and-never-stop-to-compact.md) 上线以后你的 125 轮里，83 轮（66%）在 10 秒内开口。慢的 42 轮：

| 原因 | 轮数 |
| --- | --- |
| 开口前想太久，最长 3 万个 token（模型计长度的单位）、180 秒 | 约 13 |
| 没说话就先用工具 | 12 |
| 模型服务很久不出字 | 6 到 9 |
| 排在前一句后面，或准备慢 | 7 |

- 12-29 16:43 JST：8 万多 token 的请求等了 11 到 23 秒才出第一个字，同一分钟问同一个模型的小请求约 1 秒。为什么只有大请求慢，没查到原因。
- 当天大请求等第一个字，中位 2.9 秒；101 次里 17 次超过 5 秒。

**实测**（自编对话约 6.8 万 token，低档，套餐额度 0.25 美元，运行 52508492507、52510877674）：

| | 普通版 | 快速版 |
| --- | --- | --- |
| 有反应，中位 | 1.2 秒 | 0.7 秒 |
| 每秒写多少，中位 | 181 个 token | 445 个 token |
| 难题想完再答 | 11 次对 10 次 | 4 次对 3 次 |
| 难题只想一半就收住 | 7 次对 4 次 | 6 次对 5 次 |

- 次数少，只够说明想一半就收住会多错，所以不能一到 6 秒就掐断；分不出两版谁答得更好，决定 1 要先考过再换。
- 照它想到一半的内容写一句“在想什么”：18 次，0.4 到 0.8 秒写好，一次约 0.0002 美元。第一版写法有一次反问你、一次把还没查的说成在查；改了写法后的 10 次没有再出现，但有 2 次把算到一半的数说了出来，编码时还要改。
- 快速版有 1 次回“请求太多”（429）。所以两版要能互相替。

**改后能到多少**（拿上面 125 轮推算，不是实测）：只做决定 2、4，10 秒内开口从 66% 到 70%；加上决定 1 到 80%，中位从 7.5 秒到 5.4 秒。剩下的多数是先用工具和排队，靠决定 3 让你在约 7 秒时看到它在做什么。

<a id="premises"></a>

## 前提

1. 快速版和普通版是同一个模型。OpenCode 的人加它时写的是“DeepSeek V4.1 Flash 1214”（<https://github.com/anomalyco/models.dev/pull/16534>），普通版在 OpenCode Go 里也标 1214（<https://opencode.ai/docs/go/>）。
2. 快速版单价是普通版的 2 倍：每百万 token 输入 0.3 美元、输出 1.2 美元、读缓存 0.006 美元（<https://models.dev/api.json> 的 `opencode-go`）。它在套餐里的每月上限是 20 美元，普通版是 100 美元，扣同一份额度（<https://opencode.ai/docs/go/>，12-30 读）。所以同一句话占的额度是普通版的 10 倍。
3. DeepSeek 只能选想多深，没有“最多想多少”这个参数（<https://api-docs.deepseek.com/guides/thinking_mode/>）。所以上限要由我们来掐。
4. [ADR 0396](0396-the-main-conversation-keeps-one-model-and-only-self-contained-jobs-pick-their-own.md) 决定 3：“你选了具体的模型，就一直用你选的”。决定 1、2 是它的例外，只在同一个模型的两版之间换。
5. App 已经有“在想”这一行，带计时。决定 3 只换它的字，不加新东西。

语音通话 2027-01-24 每月额度重算以前只问普通版，决定 1 在通话里不适用，见 [ADR 0428](0428-one-mind-one-voice-for-calls.md) 决定 14。

<a id="decision"></a>

## 决定

1. **主对话改用同一个模型的快速版。** 套餐的 5 小时、每周、每月任何一档用到 85%，自动回到普通版，降下来再换回；聊天不停。上线前先考 12 道难题各 3 遍，快速版比普通版少对 2 次以上就不换，其余三条照做。
2. **卡住就换路。** 主对话的请求发出 5 秒还没有任何反应，就把同一份请求也发给另一版，谁先有反应用谁，另一个取消。一次回答里最多换一次；另一版也不行，照现在的办法报错重试。
3. **6 秒还没开口，“在想”那一行换成它真的在想什么。** 由快速版照它想到一半的内容写一句短话，以后每 10 秒最多换一次。还没做的事不说成在做，不给答案，不反问你。这句不进回答、不进对话记录，也不算“开口了”。写不出来就仍写“在想”。
4. **连着想满 20 秒就收住。** 停下来，把已经想到的带上，关掉思考再问一次：能答就答，要查要做就先说一句再动手。同一轮最多收住一次。你自己选了“高”或“最高”时不收。
5. **上线满 3 天读回。** 看四个数：10 秒内开口的占比（推算 80%，目标仍是 90%）、10 秒内看到字的占比（90%）、最慢一次（40 秒以内）、快速版每天用掉多少套餐。达不到就接着查，不算做完。

<a id="stop-line"></a>

## 停线改成 80%

决定 1 写的是 85%。Andy 同一时刻（12-29 21:32 JST）在“挑旧对话的自动停线”那张卡（cmsg_01EE1hey9cboYNfwFnBv5dgrNSB3Ew4ZTeC5uE1t8XJyAC）上选了“改成 80%”。快速版和挑旧对话读同一条停线（`apps/agent-service/src/plan-usage-brake.ts`），所以快速版也停在 80%。“决定”一节保留他同意时的原文，不改版本号。

<a id="same-version-when-tight"></a>

## 额度紧时，卡住就再问一次普通版

2026-12-30 查明：OpenCode Go 给每个模型的每月上限不同，扣的是同一份额度（<https://opencode.ai/go>：普通版 100 美元、快速版 20 美元）。快速版每花 1 美元占的额度是普通版的 5 倍，单价又是 2 倍，“前提”第 2 条没核实的就是这一点。所以决定 2 问一次快速版约占每周额度的 0.27%，慢的日子一天可能占一成。

Andy 12-30 16:41 JST 在卡（cmsg_01EE1hey9cboYNfwFnBv5dgr8YZSNr4iW9VdsF1LnMqRgE）上选了“只省着用,不加钱”：卡住时再问一次普通版。实现成跟着用量走：任何一档到停线（80%），或者读不到用量，就把同一份请求再发一次给普通版；用量降到停线以下，仍照决定 2 问快速版。普通版读得到这段对话的缓存，一次约占每周 0.03%。“决定”一节保留他同意时的原文，不改版本号。

12-31 起生产的 Magpie 里同一套餐有两个账号，聊天在一个账号用完时会自动换到另一个（[Magpie 参考文档](https://github.com/yetone/magpie/blob/main/docs/reference.md)的 Quota first）。所以停线每个账号各自看：任一档到线算这个账号紧，读不到的账号也算紧，全部账号都紧才算到了停线。只有一个账号时和原来一样。

<a id="implementation"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 没做 | 差：考 12 道难题，考过才把主对话换成快速版。2026-12-31 00:48 JST Andy 把主对话换成了 muse-ember-1.1，它没有快速版，所以现在没有可换的；换回 DeepSeek，或者 muse 出了快速版，再考 | 2027-01-31 |
| 2 | 已做 | `packages/runtime-pi/test/answers-in-time.compat.test.ts`「[ADR-0426] asks the other route when the first one stays silent, and shows one answer」；`packages/runtime-pi/test/answers-in-time.compat.test.ts`「[ADR-0426] sends one request when the first route reacts in time」；`test/integration/answers-in-time.test.ts`「keeps two requests of one round open at once, records both, and finishes with one answer」；额度紧时：`test/integration/answers-in-time.test.ts`「asks the same version again when that is the route to take, and records both」、`apps/agent-service/test/thought-teller.unit.test.ts`「asks the plain version again while the plan is nearly used up, and the quick one otherwise」 | |
| 3 | 已做 | `packages/runtime-pi/test/answers-in-time.compat.test.ts`「[ADR-0426] tells what it is thinking while it has said nothing, and takes it back once it speaks」；`test/integration/round-progress.test.ts`「[ADR-0426] says what it is thinking about once that is known, tells a watching App, and REVERSE: a step in progress and the plain line stay as they are」 | |
| 4 | 已做 | `packages/runtime-pi/test/answers-in-time.compat.test.ts`「[ADR-0426] stops thinking at the limit once and goes on from the thought」；`packages/runtime-pi/test/answers-in-time.compat.test.ts`「[ADR-0426] thinks as long as it needs when the owner chose high」 | 被判成难、按 ADR 0396 多想一档的那一句也不收 |
| 5 | 已做 | 2027-01-02 读回，见下面「读回」。以后由每日核对看着：`test/tooling/prep-time-gate.test.mjs`「第一个字太晚时红，都在上限以内时通过」；换路、收住的次数用运维 `run-timeline` 读：`test/tooling/production-ops.test.mjs`「[ADR-0426] [ADR-0429] run-timeline lists for seven days which rounds were asked again or had their thinking stopped, without any conversation text」 | |

编码时定的细节：

- 只有主对话里你在等的轮次这样做。邮件这类外来的事、子线程照旧。
- “另一版”从网关给的型号名单里找：同名加 `-fast` 的那个。名单里没有就不换路，“在想什么”用原来那一版写。
- 收住以后再问的那一次，前面的内容一字不变，只在末尾加已经想到的，所以缓存还读得到。

<a id="readback"></a>

## 读回

2027-01-02 10:55 JST 读生产（[运行 53232414932](https://github.com/sixianli/himawari-agent/actions/runs/53232414932)、[运行 53226781718](https://github.com/sixianli/himawari-agent/actions/runs/53226781718)），只算你打字的轮：

| 时段 | 主对话的模型 | 有回答的轮数 | 10 秒内开口 | 中位 | 最慢一次 |
| --- | --- | --- | --- | --- | --- |
| 12-26 到 12-29 23:43 JST，上线前 | 多半是 DeepSeek | 112 | 70% | 7.0 秒 | 180.6 秒 |
| 上线后到 12-31 00:48 JST | DeepSeek | 13 | 11 轮 | 5.8 秒 | 13.4 秒 |
| 12-31 00:48 JST 以后 | muse-ember-1.1 | 107 | 98% | 4.5 秒 | 11.4 秒 |

- 四个数都到了目标：10 秒内开口 98%（目标 90%），10 秒内看到字至少也是 98%，最慢一次 11.4 秒（目标 40 秒以内），快速版几乎没用额度（每天不到 0.01 美元）。
- **大半是换模型的功劳，不是本方案的。** DeepSeek 下只有 13 轮，证明不了光靠本方案能到 90%。
- 三天里换路 2 次，想满 20 秒收住 0 次，写“在想什么” 4 次。muse 没有快速版，决定 2 在它上面不起作用；这段时间它没有一次 5 秒还没反应：从问出去到有反应，中位 2.4 秒，最长 3.4 秒。

<a id="cost"></a>

## 代价

- 额度：聊天这一项约翻倍。按 12-26 到 12-29 的用法，每天约多 0.3 美元，用满到 1 月 24 日重算约多用每月额度的 8%。
- 照 80% 停线重算到 1 月 24 日（估算；21:23 JST 读到每周 69%、每月 67%，每天用量取自生产账：聊天约 0.7%、挑旧对话约 0.9%、其他判断约 0.2%，快速版再加约 0.3%，写作网站考试最多 6%）：
  - 每周那档约 12 月 30 到 31 日到 80%，快速版和挑旧对话停到 1 月 4 日 09:00 JST 重算。
  - 每月那档约 1 月 4 到 5 日到 80%，之后停到 1 月 24 日 17:08 JST 重算。
  - 所以 1 月 24 日前快速版几乎用不上，这段时间 10 秒内开口按不换快速版算，约 70%。聊天到 24 日约用到 98%，聊得比平时多就可能提前用完。
- 换路的那一次，两份请求都算额度：快速版没有这段对话的缓存，10 万 token 的对话约 3 美分（按上面的单价推算），额度紧时见[再问一次普通版](#same-version-when-tight)。换了几次，看诊断日志 `model.other_route_asked`，读回时一起算。
- 收住以后，要重读一遍整段对话，约多 1.5 秒、1 到 2 美分的额度。
- 收住的答案可能不如想完的好。最近 125 轮里，开口前想超过 20 秒的有 3 到 6 轮。

<a id="options"></a>

## 放弃的做法

- **关掉思考：** 难题从 10/12 对降到 8/12（ADR 0410 实测）。
- **一到 6 秒就掐断：** 想一半时难题错得多。
- **只加一行字：** 不会更快，只治表面。
- **换回 Claude：** 送的额度 12-24 已用完，按量付费不在预算里。
- **把整理旧对话的线调低：** 20 万以上只比 10 万以下慢约 1.5 秒。

<a id="acceptance"></a>

## 怎么算做好

- 正向：让模型 5 秒没反应，另一版答上，你只看到一个回答。反向：3 秒有反应，只发一份请求。
- 正向：让它一直想，6 秒后那一行写出它在想什么，20 秒后开始回答。反向：4 秒就开口的，那一行不变，也不多问模型。
- 正向：用量到停线（现在 80%），下一句走普通版，照常回答。反向：差 1% 到停线时不换。
- 反向：选了“高”，想 30 秒也不收住。
- 界面在 TestFlight 真机上截图验收。
