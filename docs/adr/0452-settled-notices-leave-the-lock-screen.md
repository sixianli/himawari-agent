---
status: active
document_type: adr
decision_status: accepted
approved_version: "e697a37bfdb5"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgr2dsstzdGbRna6X4jgNB78f"
approved_at: "2027-01-01T15:56:06Z"
approved_choice: "同意，照方案做"
supersedes: ""
superseded_by: ""
amends: "docs/adr/0441-a-second-copy-nobody-can-delete.md"
date: "2027-01-01"
covers: "packages/application/src/ports/push-landing.ts, apps/admin-cli/src/outage-push-command.ts, apps/admin-cli/src/backup-push-command.ts, apps/agent-service/src/production-apple-push.ts, apps/agent-service/src/production-push-outbox.ts, clients/apple/Sources/HimawariCore/Notifications/NotificationSettling.swift"
verified_at: 9cd619b86441b26a65f73cbd9b49ff48e4d287a0
---

# ADR 0452：事情好了提醒就跟着变，不用你动手的事不上锁屏

**要你定：以后只有“要你动手”和“你现在用不了”的事才推到锁屏；事情好了，锁屏上那条原地变成“已恢复”，不响也不亮屏。**

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。**

- 苹果的[通知规范](https://developer.apple.com/design/human-interface-guidelines/notifications)：同一件事不发多条，“Avoid sending multiple notifications for the same thing”；出错不用通知说，“Use an alert — not a notification — to display an error message”。
- 苹果给了“安静”这一档：[passive](https://developer.apple.com/documentation/usernotifications/unnotificationinterruptionlevel/passive) 只进列表，“without lighting up the screen or playing a sound”。
- ChatGPT 和 Claude 的服务故障写在状态页（[OpenAI](https://status.openai.com)、[Claude](https://status.claude.com)），订阅了才收到，不推给每个用户。

**根因还是表面。** 根因有两个：发提醒时没人问“他要做什么吗”；事情好了也没人回头管已经发出去的那条。只改备份这一种，下一种照旧。

<a id="premises"></a>

## 前提

1. 同一个 `apns-collapse-id`（苹果用来认“同一条”的编号）再发一次，就合并成一条：[苹果文档](https://developer.apple.com/documentation/usernotifications/sending-notification-requests-to-apns)写“merge multiple notifications into a single notification for the user”。这是普通推送，不需要 App 醒着。
2. 让 App 在后台醒来、自己把旧提醒删掉，苹果不保证：[文档](https://developer.apple.com/documentation/usernotifications/pushing-background-updates-to-your-app)写“the system doesn’t guarantee their delivery”，每小时别超过两三条。
3. iPhone App 里已经有“收到指令就收走”的代码：`clients/apple/Sources/HimawariCore/Notifications/NotificationSettling.swift` 的 `SilentWithdrawPush`。服务器从来没发过这种指令，所以现在要等你打开 App 才收。
4. 系统提醒连“打开 App 时收走”也没有：`apps/admin-cli/src/outage-push-command.ts` 的 `alertPayload` 不带 `notificationId`，App 认不出它。
5. 服务器没响应、模型断线、记忆后台这三种，好了会再响一次（`interruption-level` 是 `active`）；备份、Magpie、出包好了以后，锁屏那条不变。
6. 未核实：旧提醒已经被你划掉时，安静的“已恢复”会不会又出现在列表里。按苹果的说明会，只是不响、不亮屏；第一步在模拟器上看，真机由程序记录带回。

<a id="decisions"></a>

## 决定

1. **上锁屏只有两个理由。** 要你做决定或动手；或者你正等着它、现在用不了它。两样都不是，就只在主会话留一行。每种推送在代码里写明是哪个理由，没写的合不进去。
2. **不再上锁屏的：** 备份落后或失败一次、有文件漏备份、读不到备份列表、模型中转程序没升级成、记忆整理停了。仍在主会话留一行，点得到。
3. **仍上锁屏的：** 等你同意的事、提醒、Himawari 对你说的话、验证码、新设备登录、数据打包结果、服务器没响应、模型用不了、早上的 App 包没好。备份只有真的可能丢数据时才上：超过期限一份新的都没有，或者试着恢复却恢复不出来。
4. **好了，原来那条就地改成“已恢复”。** 用同一个编号、安静地发，不响、不亮屏，不多出一条。等你同意却过了时间的，也原地改成“已过期，没有做”。
5. **你已经处理过的，直接收走。** 在别的设备上同意了、提醒办完了，服务器发收走指令；苹果没及时叫醒 App 的，打开 App 时补收。系统提醒也带上编号，一样能收。
6. **文字说人话。** 先说对你有什么影响，再说要不要你做什么。不写“跟写”“Cloudflare”“Magpie”这些内部名字，由检查拦。

<a id="implementation"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/integration/push-landings.test.ts`「[ADR-0452-D1] every push sent to the phone says why it may light up the lock screen, and one that is over does so silently」、`test/integration/push-landings.test.ts`「[ADR-0452-D1] [reverse] the scan catches a push that is built without a reason」 |  |
| 2 | 已做 | `test/integration/outage-push.test.ts`「[ADR-0452-D2] [reverse] a backup matter that needs nothing from the owner never reaches the phone」、`test/integration/outage-push.test.ts`「[MAGPIE-ALERT] [ADR-0452-D2] a model relay that was not upgraded never reaches the phone, and any other event is refused」、`test/integration/owner-notices.test.ts`「[ADR-0452-D2] what needs nothing from the owner is a line in the main chat and never a push, when it starts and when it is over」 |  |
| 3 | 已做 | `test/integration/outage-push.test.ts`「[ADR-0452-D3] rings each active iPhone only when data could really be lost: nothing new anywhere, or a backup that does not restore」、`test/tooling/himawari-backup-alert.test.mjs`「[ADR-0452-D3] hourly backups that stop while another copy is still fresh are not called lost data, and become it once that copy is old too」、`test/tooling/himawari-backup-alert.test.mjs`「[ADR-0452-D3] a list that stays unreadable counts by the newest copy it last showed」 |  |
| 4 | 已做 | `test/integration/outage-push.test.ts`「[ADR-0452-D4] changes the same notification in place, without a sound, once the data is safe again」、`test/integration/push-channels.test.ts`「[ADR-0452-D4] an approval nobody answered in time changes in place to say so, once, without a sound」、`test/integration/push-channels.test.ts`「[ADR-0452-D4] a password or an agent nobody answered in time says so in place, and a code that ran out just leaves」 |  |
| 5 | 已做 | `test/integration/push-channels.test.ts`「[ADR-0452-D5] what was handled on another device leaves the iPhone by itself, once」、`test/integration/push-channels.test.ts`「[ADR-0452-D5] [reverse] what still waits for the owner stays and is not sent again, and an approval that ran out long ago is not brought back」、`test/integration/push-channels.test.ts`「[ADR-0452-D5] tries again after a minute when Apple cannot take the withdrawal」、`test/integration/push-channels.test.ts`「[ADR-0452-D5] a password, a code or an agent answered elsewhere leaves the iPhone, and the App can ask about it on opening」 |  |
| 6 | 已做 | `test/integration/push-landings.test.ts`「[ADR-0452-D6] no words sent to the owner name a part only the developers know」、`test/integration/push-landings.test.ts`「[ADR-0452-D6] [reverse] the words that were on the lock screen on 2027-01-01 are caught」 |  |

<a id="options"></a>

## 放弃的做法

- **只靠后台指令收走。** 苹果不保证送到，会有几条一直挂着。
- **过一段时间自动消失。** 苹果没有这个功能；`apns-expiration` 只管没送到的那段时间。
- **好了再发一条新的。** 一件事变两条，还会再响一次。
- **备份提醒全部不推。** 真的丢数据时你会不知道。

<a id="delivery-order"></a>

## 先后

1. 服务器：推送写明理由、不该上锁屏的只进主会话、好了原地改、文字重写、两道检查。这一步现在的 App 就能用。
2. App 和服务器：已处理的收走，系统提醒也能收。随下一个 TestFlight。

验收：用 1 月 1 日真实的 13 次备份落后重放，锁屏 0 条；服务器没响应再恢复，模拟器锁屏上始终一条，内容从“没响应”变成“已恢复”，第二次不响；反向是等你同意的事照常上锁屏、照常响。
