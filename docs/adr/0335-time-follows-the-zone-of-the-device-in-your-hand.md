---
status: active
document_type: adr
decision_status: accepted
approved_version: "e939074e07e0"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgr8uqnqvdDynh2MFkxhZn7qp"
approved_at: "2026-12-15T08:57:48Z"
approved_choice: "同意(版本 e939074e07e0)"
implementation: implemented
supersedes: ""
superseded_by: ""
date: "2026-12-15"
covers: "apps/agent-service/src/service-main.ts, packages/platform-node/src/strict-configuration.ts, packages/application/src/ports/configuration.ts, packages/application/src/services/durable-schedule.ts, apps/agent-service/src/production-memory-candidates.ts, apps/agent-service/src/production-subthreads.ts, packages/memory-engine/src/episodes.ts, packages/runtime-pi/src/pi-runtime-adapter.ts, clients/apple/Sources/HimawariCore/DeviceAPIClient.swift"
verified_at: "9db47eb395df0fb83aac3a11d9ffcd3d31801196"
---

# ADR 0335：时间跟着你手里设备所在的时区走

<a id="contents"></a>

## 阅读导航

- [两个问题的回答](#answers)
- [前提](#premises)
- [决定](#decision)
- [实现对照](#implementation-map)
- [上线顺序](#delivery-order)
- [放弃的做法](#options)
- [后果](#consequences)

本文的“时区”指 IANA 时区名，也就是 `Asia/Tokyo`、`Europe/London` 这种全球通用的时区编号，它自带夏令时规则；“时差”指某一刻相对 UTC（世界标准时间）差几小时，例如东京是 +09:00。

<a id="answers"></a>

## 两个问题的回答

**大厂遇到换时区怎么做、用户看到什么。**

- **苹果日历。** 日历条目可以带时区，也可以不带。苹果开发文档说，条目的时区为空就是“浮动”条目：“不绑在某个时区上，在任何时区都发生在同一个钟点，例如‘中午吃饭’”（EventKit EKCalendarItem.timeZone：<https://developer.apple.com/documentation/eventkit/ekcalendaritem/timezone>；提醒的到期时间同理，EKReminder.dueDateComponents：<https://developer.apple.com/documentation/eventkit/ekreminder/duedatecomponents>）。日历标准 RFC 5545 也把这种叫“浮动时间”（<https://www.rfc-editor.org/rfc/rfc5545#section-3.3.5>）。设备默认自动换到所在地时区，带时区的会议按新时区显示新的钟点（TidBITS 2025-03 的实测：<https://tidbits.com/2025/03/19/understand-calendar-app-time-zone-support-to-avoid-scheduling-mishaps/>）。用户看到的是：会议还是那一刻开，只是钟点变了；“中午吃饭”这种浮动条目还是中午。
- **苹果提醒事项。** 同一篇 TidBITS 实测：带钟点的提醒一律钉在创建时的时区，到了别的时区响的钟点会变，而且界面不显示它原来是哪个时区的，作者说“没有办法”。这是苹果做得不好的地方，本方案不照搬。
- **苹果闹钟。** 苹果社区里的官方式回答是闹钟按手机当前时区的钟点响，“7 点叫我”到哪儿都是当地 7 点（<https://discussions.apple.com/thread/254799647>）；同一帖里也有用户报告旧闹钟没跟着变，说明这事苹果自己也有坑。这一条来源是社区，不是苹果文档。
- **Google 日历。** 有“用设备时区”开关，打开后出差时自动换到当地时区（密歇根大学 IT 的说明：<https://teamdynamix.umich.edu/TDClient/30/Portal/KB/Article/12013/Preventing-Google-Calendar-Time-Zone-Event-Shifts>）。没找到 Google 官方帮助页的原文。
- **ChatGPT 和 Claude。** 没找到 OpenAI 或 Anthropic 讲出差换时区怎么处理的官方文档。ChatGPT 定时任务的公开说法只有社区和第三方：任务按账号或设备时区跑，出差后可能对不上，建议在任务里写明时区（<https://www.usecarly.com/blog/chatgpt-scheduled-task-wrong-time/>）。Claude Code 有用户报告上下文里没有时区，模型按 UTC 推“现在几点”（<https://claudeissues.com/issue/84145-bug-no-local-time-or-timezone-in-context-claude-reasons-about-time-of-day-in-utc>）。所以这两家都不是可以照抄的样板。

结论：成熟做法是“时间按设备当前时区显示，每个定时的东西要么钉在一个时区、要么浮动”。本方案照这个数据模型做，并补上苹果提醒事项缺的那一半：由模型按用户原话判断一个提醒是浮动还是钉在某地，换时区时告诉用户哪些钉在别处的提醒会在新时区几点响。

**这是根因还是表面修补。** 根因。现在整个服务只认一个启动时从生产配置读一次的时区（前提 1），App 从不上报自己在哪个时区（前提 5），所以出差时一切“今天”“明早 8 点”“安静时段”都还按东京算。只改某几处（比如只把聊天里的“今天”换掉）是表面修补：提醒、每天的定时、安静时段、日总结分天仍会错。本方案把“主人现在在哪个时区”变成随时更新的数据，所有按时区算的地方都读它。

<a id="premises"></a>

## 前提

以 main `0d83828a8` 加 PR 1310 分支（`claude/project-thread-jacjgr`，提交 `d776012e`）为准。

1. 时区只有一个来源，服务启动时读一次：`apps/agent-service/src/service-main.ts` 里约 40 处 `configuration.runPolicy?.timeZone ?? "UTC"`（例如第 1946、2275、2693、3009 行），传进各个组件后不再变。配置校验在 `packages/platform-node/src/strict-configuration.ts` 第 1806–1818 行，只要求它是合法 IANA 名。
2. 提醒存的是绝对时刻：`apps/agent-service/src/production-memory-candidates.ts` 第 161 行 `reminderSchedule` 把模型给的当地钟点（如 `2026-12-20 08:00`）用当时的时区换成 UTC 时刻，存进 `memory_reminders.due_at`、`remind_at`（迁移 `0085_memory_reminder_cancelled.sql`），原来的当地钟点没存。换时区后它不会变。
3. 每天的定时把时区写死在每条定时里：`apps/agent-service/src/production-subthreads.ts` 第 545 行 `daily_at` 生成 `{kind: "daily", timeZone, hour, minute}`，存进 `subthread_timers.schedule`；`packages/application/src/services/durable-schedule.ts` 第 16–20 行按这个时区算下一次。换时区后它仍按创建时的时区响。
4. 安静时段只存钟点不存时区：`packages/application/src/ports/proactive-checks.ts` 第 30–34 行 `ProactiveQuietPeriod {days, start, end}`，判断时用全局时区（`proactive-rules.ts` 第 89、215 行）。所以它天然是“浮动”的，只要全局时区变，它就跟着变。
5. App 不上报时区：`clients/apple/Sources` 里没有任何地方把 `TimeZone.current` 发给服务端（`grep -rn "TimeZone" clients/apple/Sources` 只有格式化用的 UTC 和设备动作）。iPhone 执行设备动作（例如建日历）时按手机自己的时区解析当地时间：`clients/apple/Sources/HimawariCore/DeviceActions/DeviceActionHandler.swift` 第 99 行 `localDate(_:in: TimeZone = .current)`。所以出差时服务端按东京、手机按当地，两边已经会对不上。
6. 日总结按当地日期分天，用的是现在的全局时区：`packages/memory-engine/src/episodes.ts` 第 220、255、274 行 `localDay(…, this.#options.timeZone)`。如果直接把全局时区换掉，过去那些天会按新时区重新切分。
7. 发给模型的时区只在最后一条消息里：`packages/runtime-pi/src/pi-runtime-adapter.ts` 第 736–760 行 `turnPrompt` 写本轮当地时间、星期几和时区名，提示词原文在 `packages/prompt-catalog/src/runtime.ts` 第 15–27 行。规则原话：“每轮会变的值（时间、本轮记忆……）只放在最后一条用户消息里”，“要告诉模型新情况，追加一条消息，不改系统提示”（`.agents/instructions/prompt-prefix.md` 第 10–11 行）。
8. 一个实例只有一个主人（ADR 0310 每人一个自己的 Himawari），所以“主人现在的时区”是整个实例的一个值，不需要按多个用户分。
9. 判断用户一句话的意思交给模型，程序只做校验（`.claude/rules/owner-standing-rules.md`“理解用户的意思交给模型”一节原话：“判断用户一句话的意图、时效、是否明说……一律交给模型；程序只做校验”）。

<a id="decision"></a>

## 决定

1. **时区来源是设备。** iPhone 和 Mac App 上报 `TimeZone.current.identifier`（手机右上角时钟用的那个时区）：App 回到前台时、App 在前台且系统时区变了时（系统通知 NSSystemTimeZoneDidChange）、主人发消息时都带上。服务端只认合法 IANA 名。
2. **多台设备不一致时，取主人最近亲手用的那台。** 只有前台使用（打开 App、发消息、点按钮）的上报能改主人的时区；后台请求（后台刷新、推送唤醒、长连接）带来的时区只记在那台设备上，不改主人的时区。这样留在东京家里一直开着的 Mac，不会把出差中的你拉回东京时间。
3. **存一条只追加的时区变更记录。** 新表记录“从哪一刻起按哪个时区、哪台设备报的、什么时候报的”，只追加不改。当前时区是最新一行；过去某一刻按“那一刻生效的时区”算。日总结分天、记忆里的日期、“昨天聊了什么”都按当时所在地的日期，过去的天不会因为出差被重新切分。
4. **所有按时区算的地方每次用时现取。** 启动时读一次的 `runPolicy.timeZone` 换成一个“取时区”的接口：算现在用当前值，算过去的时刻用当时的值。第一次启动、记录还是空的时候，用配置里的值种第一行（从最早时刻起生效），之后从配置里删掉这个键。既没有记录也没有配置时，告诉模型“还不知道用户在哪个时区”，时间按 UTC 带时差给，不假装知道。
5. **提醒和定时分两种，由模型判断是哪种。**
   - **跟着人走（浮动）**：存当地钟点，不存时区，例如“明早 8 点叫我”“每天 9 点给我简报”“生日那天提醒我”。主人时区一变，就按新时区重算下一次的时刻。这是默认。
   - **钉在某地**：时间属于某个地方的事，例如“东京时间周五下午 3 点的会”“航班 18:40 从成田起飞”。存当地钟点加那个地方的时区，换时区不动，到了那一刻就响。
   - 建提醒和定时的工具多一个可选的时区参数：模型按用户原话判断，属于某个地方就填那个地方的时区，否则不填。程序只校验它是合法 IANA 名。
   - 每天的定时每个当地日期最多响一次：往西飞、同一个当地日期又过一遍时不重复响；往东飞跳过的钟点按现有的“错过宽限”规则处理。
   - 改成浮动后才发生的夏令时“不存在的钟点”（例如春天拨快那一小时），沿用现有换算的做法取往后最近的有效时刻。
6. **已有的提醒和定时怎么迁移。** 已有的每天定时都是按“每天几点”建的，改成跟着人走。已有的一次性提醒和每年提醒，因为不知道当初是哪种，改成钉在创建时的时区，行为和现在一模一样，不猜。
7. **换时区时告诉模型，由模型决定说不说。** 主人时区一变，在主对话末尾追加一条外来事件：“设备时区从 Asia/Tokyo 变成 Europe/London（iPhone，几点报的）”，附上钉在别处、未来 7 天内要响的提醒在新时区是几点。模型判断要不要跟你说（例如“你到伦敦了，周五那个东京的会是你这边早上 6 点”）；它也能按你的话把某条提醒改成另一种。
8. **安静时段、每天的主动检查和记忆整理的时刻都是当地钟点，跟当前时区走。** 晚上 11 点到早上 7 点不打扰，到了伦敦就按伦敦的夜里算。
9. **发给模型的内容只追加。** 时区名和时差继续只出现在最后一条消息里；已经发出的历史消息里的时间原样保留（它们本来就带时差，不会误解）。
10. **不加“固定时区”开关。** 不做苹果日历那种藏在设置里的“时区覆盖”；想按某地算的事，用决定 5 的“钉在某地”逐条解决。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `clients/apple/Tests/HimawariCoreTests/DeviceTimeZoneTests.swift`「usingTheAppReportsTheZoneTheDeviceIsInNow」；`clients/apple/Tests/HimawariCoreTests/DeviceTimeZoneTests.swift`「aZoneChangeWhileTheAppIsOpenIsReportedFromTheSystemNotification」；`test/integration/device-time-zone.test.ts`「rejects a zone the server does not know and extra fields without moving the owner」 | |
| 2 | 已做 | `test/integration/device-time-zone.test.ts`「moves the owner to the zone of the device used most recently and keeps past days in the old zone」；`clients/apple/Tests/HimawariCoreTests/DeviceTimeZoneTests.swift`「reverseAZoneChangeWhileTheAppIsInTheBackgroundIsNotReported」 | |
| 3 | 已做 | `packages/persistence-sqlite/test/owner-time-zones.contract.test.ts`「starts at the first report, switches only to the most recently used device and never rewrites history」；`packages/memory-engine/test/time-scope.unit.test.ts`「[ADR 0335] reads each day in the zone the owner was in on that day」 | |
| 4 | 已做 | `packages/memory-engine/test/time-scope.unit.test.ts`「[ADR 0335] reads each day in the zone the owner was in on that day」；`packages/runtime-pi/test/pi-runtime-adapter.compat.test.ts`「[ADR-0335] tells the model the owner's time zone is not known yet instead of calling UTC theirs, and names the zone once a device reports it」；`test/integration/production-http-composition-process.test.ts`「[ADR-0335] a freshly installed service tells the model the owner's time zone is not known yet, and names it from the turn after the phone reports one」 | |
| 5 | 已做 | `test/integration/device-time-zone.test.ts`「keeps a floating reminder at the same local hour after a move and leaves pinned and older ones where they were」；`test/integration/device-time-zone.test.ts`「lets the model pin a reminder to a real zone and refuses a made-up one」；`test/integration/subthreads.test.ts`「[ADR 0335] a daily task follows the owner to a new zone once per local day, and one pinned to a place stays put」 | |
| 6 | 已做 | `packages/persistence-sqlite/test/floating-and-pinned-times-migration.contract.test.ts`「keeps every existing reminder pinned to its instant and lets every existing daily task follow the owner」 | |
| 7 | 已做 | `test/integration/device-time-zone.test.ts`「moves the owner to the zone of the device used most recently and keeps past days in the old zone」；`test/integration/device-time-zone.test.ts`「keeps a floating reminder at the same local hour after a move and leaves pinned and older ones where they were」 | |
| 8 | 已做 | `packages/application/test/web-push-gate.unit.test.ts`「follows the owner's time zone across a daylight-saving change」；`test/integration/subthreads.test.ts`「[ADR 0335] a daily task follows the owner to a new zone once per local day, and one pinned to a place stays put」 | |
| 9 | 已做 | `packages/runtime-pi/test/prompt-prefix.compat.test.ts`「keeps a plain multi-turn chat with changing time and memories append-only」 | |
| 10 | 已做 | `test/integration/device-time-zone.test.ts`「lets the model pin a reminder to a real zone and refuses a made-up one」 | |

<a id="delivery-order"></a>

## 上线顺序

每步一个 PR，上一步上线并读回后再合下一步。

1. **服务端认时区上报。** 新表和“取时区”接口；设备请求可带时区（前台、后台分开记）；约 40 处启动常量换成现取；过去的时刻按当时时区；换时区追加外来事件。首次启动用配置值种第一行。这一步上线后行为不变，因为还没有设备上报。
2. **iPhone 和 Mac App 上报时区。** 前台、时区变化、发消息时带上。
3. **提醒和定时分两种。** 存储加当地钟点和可选时区，迁移已有数据（决定 6），工具加时区参数，换时区时重算浮动的那些。
4. **删配置键。** 严格配置开始拒绝 `runPolicy.timeZone`，上线包把它加进退役键清单 `RETIRED_CONFIGURATION`（`scripts/delivery-mode/make-packet.py`）。

门槛：一条走真实入口的端到端测试，设备报 `Europe/London` 后，下一轮发给模型的时间、浮动提醒的下一次时刻、安静时段都按伦敦算，钉在东京的提醒时刻不变；反向用例是后台请求报别的时区，主人时区不变。第 4 步之后严格配置拒绝旧键，代码里再也读不到写死的时区。

<a id="options"></a>

## 放弃的做法

- **按 IP 或位置猜时区。** IP 在用 VPN、漫游时经常不准；从经纬度反查时区要额外带一份时区边界数据。设备自己的时区就是你手机上显示的时间，最准，也不用新权限。
- **只取最近一次上报，不分前台后台。** 家里开着的 Mac 每次后台请求都会把时区拉回东京，来回跳。
- **只存当前时区，不存变更记录。** 换时区后过去的天会按新时区重新切分，日总结和“昨天聊了什么”会错位。
- **提醒全部浮动，或全部钉住。** 全部浮动会让“东京时间的会”在出差时错过；全部钉住就是苹果提醒事项的老问题，“明早 8 点叫我”在伦敦半夜响。
- **程序按关键词判断提醒是哪种。** 违反“理解意思交给模型”的规则（前提 9）。
- **只在模型上下文里换时区。** 提醒、定时、安静时段、日总结仍按东京算，是表面修补。

<a id="consequences"></a>

## 后果

- 出差时“今天”“明早”、提醒、安静时段、每天的定时、邮件日期都按你所在地算；手机上的设备动作和服务端用同一个时区。
- 多一张只追加的小表；每次请求多一个很短的字段。
- 生产配置少一个键；新装实例不再需要手填时区。
- 换时区后的第一轮，最后一条消息里的时区变了，这本来就是每轮会变的部分，不影响前面的缓存命中。
