---
status: active
document_type: adr
decision_status: accepted
supersedes: ""
superseded_by: ""
date: "2026-11-11"
amended_by: "docs/adr/0247-apple-clients-are-fully-native-with-a-capability-table.md"
covers: "packages/application/src/services/approval-service.ts, packages/application/src/services/thread-prompt-bundle-service.ts, packages/gateway-contracts/src/contracts.ts, packages/platform-node/src/http-gateway-server.ts"
verified_at: "7c8521fe5f55e7dd57c5bd52badd16eef647502e"
---

# ADR 0229：做 iPhone、Apple Watch、Mac 的原生客户端，设备走专用接口、设备密钥和苹果推送

<a id="contents"></a>

## 阅读导航

- [背景](#context)
- [Andy 的原话](#owner-words)
- [前提](#premises)
- [决定](#decision)
- [实现对照](#implementation-map)
- [业界怎么做](#industry)
- [放弃的做法](#options)
- [后果](#consequences)
- [关联文档](#references)

<a id="context"></a>

## 背景

[ADR 0089](https://github.com/sixianli/himawari-agent/blob/baf02ebc4f376a27aa2a8d2871cc4a897a42c7e2/docs/adr/0089-web-push-only-owner-entry.md) 定的是：不做原生 iOS App，网页之外只用网页推送（Web Push：服务器经浏览器厂商的推送服务把通知送到设备）。它的第 7 条留了重新评估的条件，其中一条是“需要锁屏小组件、灵动岛、Siri 深度整合或后台感知这类网页做不到的能力”。

2026-11-11 Andy 要把 Himawari 做成“全能的 personal agent”：能听、能看、知道他此刻在做什么、能在他的设备上直接动手。这些能力网页做不到：网页应用一到后台就丢麦克风（前提 4），也拿不到位置轨迹、健康数据、通讯录和日历。所以重新评估的条件已经出现。

这份 ADR 只管三件事：做不做原生客户端、设备怎样连到服务器、提醒怎样送到设备。设备采集到的东西怎样存、怎样变成记忆，由 [ADR 0230](0230-perception-records-and-memories-inferred-from-perception.md) 管。每个接口、每张表、每道检查的细节在[详细设计](../execution/specs/2026-11-11-apple-device-body-design.md)里。

状态说明：Andy 2026-11-11 21:32（日本时间）看过要点后说“那这样，我们先做，等需要我开的时候，我再开”（“开”指苹果开发者账号），本 ADR 随即改为 `accepted`，ADR 0089 标成已被取代。

[返回阅读导航](#contents)

<a id="owner-words"></a>

## Andy 的原话

都是 2026-11-11（日本时间）在“设计环境感知和 iOS App”线程里对方案的批注。

- 范围：“同意 iPhone，我还有 Apple Watch，还有 Mac，我可能还会随身带一个麦克风，对吧？就是做到极致啊！”
- 取代旧决定：“同意取代，不做原生客户端，站外只用网页推送这一条”
- 测试规则：“同意改写”
- 方向：“这是我的个人产品，我想做得激进一点……我希望它是一个我的全能 AI personal agent。”
- 传输：“我不知道 WebSocket 的方案是不是最好的……找一个最好的实现出来”
- 给别人用：“客户端分两个版本：完整版本我自己用，然后上架给 App Store 的版本给别人用。还是说你有其他更好的方式”
- 以后的 Mac 端：“现在要做 iOS，以后可能会做 macOS 的 App 端”
- 老对话缓存失效一次：“我还是那句话，做到极致。我不管以前的老规则怎么样”
- 口头指令：“我戴着 AirPods Pro 对吧，难道我还得手去摁一下我的耳机，才能唤醒 Himawari 吗？”（据此改了 ADR 0230 决定第 4 条）
- 开工：“那这样，我们先做，等需要我开的时候，我再开”

[返回阅读导航](#contents)

<a id="premises"></a>

## 前提

1. 多种设备是同一个 Agent 的感官。来源 `docs/product-vision.md` 原则 5 原话：“多接入、多感知都是同一个权威 Agent 的不同感官。”
2. 原则冲突时的顺序。来源同文件原话：“用户主权 > 边界与可逆性 > 记忆可靠性 > 主动性与效率”。
3. 现行决定留了重新评估的条件。来源 [0089-web-push-only-owner-entry.md](https://github.com/sixianli/himawari-agent/blob/baf02ebc4f376a27aa2a8d2871cc4a897a42c7e2/docs/adr/0089-web-push-only-owner-entry.md) 决定第 7 条原话：“原生 App 只在下面任一条件出现时重新评估：需要锁屏小组件、灵动岛、Siri 深度整合或后台感知这类网页做不到的能力”。
4. 原生 App 在前台开始录音后可以在后台一直录；网页应用做不到。来源苹果技术支持在开发者论坛的回答 <https://developer.apple.com/forums/thread/776949> 原话：“we allow apps that start an audio recording session in the foreground to continue recording indefinitely in the background.”（这句话线程读到过，另一个模型复核时被验证页挡住，动工前再核一次。）
5. 服务器现在只接受浏览器里同源页面发来的修改请求。来源 `packages/platform-node/src/http-gateway-server.ts:261` 原话：`header(request, "sec-fetch-site") !== "same-origin"`，不满足就拒绝。
6. 当时已经有不经过浏览器的入口先例（这个 Muse 推送入口后来按 [ADR 0309](0309-apps-sign-in-with-passkeys-and-the-web-is-removed.md#decision) 第 10 条删了）：Muse 推送入口用 Cloudflare 服务令牌（Cloudflare 发给程序用的一对编号和密钥，带在请求头里就能通过登录门）加应用自己的密钥。来源 [ADR 0162](https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0162-receive-muse-data-through-a-service-token-and-an-app-secret.md) 决定第 1 条原话：“两层认证。边缘层用 Cloudflare Access 的服务令牌（Service Auth 策略，请求头 `CF-Access-Client-Id` 与 `CF-Access-Client-Secret`）”“应用层再要求 `Authorization: Bearer <应用密钥>`”。MCP 入口早先也是这个做法（ADR 0219），现已由 ADR 0227 改成只认 Cloudflare Access 的登录凭证，不拿它当先例。
7. 网页收服务器消息用的是一条带编号、带心跳、能断线续传的事件流。来源 `packages/platform-node/src/http-gateway-server.ts:194` `SSE_CONTENT_TYPE = "text/event-stream; charset=utf-8"`；`:1115` `request.query.afterCursor ?? header(request, "last-event-id")`；`:428` `heartbeatFrame`。
8. 这条事件流每发一个事件都重新核对身份。来源同文件 `:463`、`:497` 原话：`readonly revalidate: () => Promise<void>;`、`await input.revalidate();`。
9. 工具集合一变，老对话下一轮会重建一次请求开头。来源 `packages/application/src/services/thread-prompt-bundle-service.ts:89` 原话：`if (!sameNames(record.identity.toolNames, identity.toolNames)) return "tool_set_changed";`。
10. 审批只接受两个值，高风险审批要有近期身份验证的凭据。来源 `packages/gateway-contracts/src/contracts.ts:97` `decision: enumeration(["approved", "denied"])`；`packages/application/src/services/approval-service.ts:73` `current.recentAuthenticationRequired &&`。
11. 苹果推送（APNs，苹果把通知送到设备的服务）的快慢由优先级决定，后台静默推送会被限流。来源 <https://developer.apple.com/documentation/usernotifications/sending-notification-requests-to-apns> 原话：“Specify `10` to send the notification immediately.”“Notifications with `apns-priority 5` and `apns-priority 1` might get grouped and delivered in bursts… may also get throttled… and in some cases, not delivered.”
12. 有后台模式的 App 在后台可以像在前台一样用普通网络连接；系统代传只支持从文件上传。来源 <https://developer.apple.com/documentation/foundation/downloading-files-in-the-background> 原话：“Apps that declare appropriate background modes can use default URL sessions and data tasks, just as if they were in the foreground.”“Only upload tasks from a file are supported”。
13. Cloudflare 所有套餐都支持 HTTP/3，但到源站那一段不是。来源 Cloudflare 文档原话：“HTTP/3 is available to all plans”“HTTP/3 connection to the origin is not yet supported”（线程在调研时读到，网址和上下文见 `/mnt/project-files/ambient-sensing/transport-research.md`）。
14. 苹果系统自带 HTTP/3，不通时自动退回。来源苹果技术说明 TN3102 原话：“you will see the protocol fall back to `h2` or `http1.1`”。
15. 多通道比单条连接在后台有大传输时快。来源开源项目 Cindy（提交 `58169050`）docs/agent-net-plan.md 第 2.1 节的实测：空闲时两种方式延迟都是 44 毫秒；后台有大传输时单条连接形态涨到 246 毫秒，多通道 51 到 74 毫秒。这是它在一台 Mac 上的模拟链路，不是 Himawari 的实测。
16. HTTP 请求签名有现成标准。来源 RFC 9421 <https://www.rfc-editor.org/rfc/rfc9421.html> 原话：“This document describes a mechanism for creating, encoding, and verifying digital signatures or message authentication codes over components of an HTTP message.”参数 `created`：“Creation time as a UNIX timestamp value of type Integer.”`nonce`：“A random unique value generated for this signature as a String value.”算法名 `ecdsa-p256-sha256`。
17. 本 ADR 之前的规则不许在 MacBook 上做任何构建（这一句已随本 ADR 改写，下面引的是改写前的原话）。来源 `.agents/instructions/test-and-production-hosts.md` 第 8 行改写前的原话：“绝不在用户的 MacBook 上运行 Himawari 测试：不做构建，不跑 `npm run check`、`npm test`、任何 Vitest 项目或产品路径资格验证。”
18. 每个人一个只属于自己的 Himawari；一套程序、一个网址、每人一个数据库文件。来源 [ADR 0234](https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0234-one-program-per-person-database-file.md) 决定第 2 条原话：“只跑一套程序，每人一个数据库文件。”第 5 条原话：“登录：一个网址、一个 Cloudflare Access 应用，名单里放所有受邀邮箱。”（它取代了 ADR 0083 的“每人一个独立实例”。）

未核实、所以本 ADR 不依赖的：苹果安全芯片（Secure Enclave）里生成的密钥不能导出，这一点线程没读到原文；TestFlight 的人数和有效期、不公开上架、日本的第三方应用商店，线程读的是搜索结果摘录。它们列在详细设计的[还没核实的事](../execution/specs/2026-11-11-apple-device-body-design.md#unverified)里，动工前读原文。

[返回阅读导航](#contents)

<a id="decision"></a>

## 决定

本 ADR 取代 ADR 0089，2026-12-22 按现状重写。当初写的 Apple Watch、随身麦克风配对、嵌网页、扫码配对、Cloudflare 邮箱验证码、在 Andy 的 Mac 上用 Xcode 测，已被 [ADR 0247](0247-apple-clients-are-fully-native-with-a-capability-table.md)、[ADR 0258](0258-each-apple-device-plays-to-its-strength.md) 和 [ADR 0309](0309-apps-sign-in-with-passkeys-and-the-web-is-removed.md) 取代或停掉。原来第 5 条的 HTTP/3 多通道传输层没有做，也不再做：系统网络库自己会用 HTTP/3，另写一层没有收益。

依据的原则：愿景原则 5（多感知是同一个 Agent 的感官）和原则 6（感知当下、把事办成）。它和原则 2（边界与可逆性）之间的取舍是：给服务器多开一个写入口，换来设备能力；用每台设备自己的密钥、逐台吊销、动作走现有审批来守住边界。

1. **做原生客户端。** iPhone 和 Mac 各有原生 App，是正式客户端。每样设备做什么见 ADR 0258。
2. **设备是身体，大脑只在服务器。** 设备负责采集、显示和执行；记忆、规则、决策记录、调用大模型做判断，只在服务器。设备上可以有只读缓存，不放第二份可写的记忆，所以每台设备上都是同一个 Himawari。
3. **聊天、语音和其余页面都用原生界面做。** 怎样登记见 ADR 0247。
4. **设备走单独的一组接口 `/api/device/v1/`。**
   - 每台设备在自己的安全芯片里生成两把 P-256 密钥：设备密钥（平时签请求）和确认密钥（每次用都要面容或解锁，给高风险操作用）。服务器只存两把的公钥。登录和登记设备用通行密钥（ADR 0309）。
   - 单次请求按 RFC 9421 用设备密钥签名，覆盖方法、主机名、路径、查询参数、正文摘要，带创建时间和一次性随机值；服务器拒绝过期和重复的签名，也拒绝白名单以外的路径。
   - 交给苹果系统代传的文件可能拖几天才发出，用另一种上传凭据：事先向服务器申请，绑定设备和文件摘要，只在上传路径上有效，只能用一次。
   - 可以在 App 里逐台移除，立即生效：这台设备的连接最迟在下一次心跳时被掐断，并收到清掉本地数据的通知。
5. **一条一直开着的事件流往下推，消息往上各发各的请求。** 断线续传用事件编号，编号太旧时整份重新取；设备发的每条消息带唯一编号，服务器只认一次；连接期间持续核对设备是否仍有效；设备只收到和它有关的事件。
6. **提醒走苹果推送。**
   - 三种推送类型：主人看得见的通知、刷新小组件、刷新锁屏实时活动。
   - 通知上的批准按钮各带一个只有服务器能认的一次性凭据，过期、重复、内容变了都无效。需要主人本人在场的动作，要在设备上用面容或解锁确认。
   - 正在看 Himawari 时不推，同一件事只推一次，锁屏上不放私人内容。
7. **动手：模型那边只有一个固定存在的设备工具 `device_action`。** 用参数区分动作；没有可用设备时由执行端回答；设备支持哪些动作由工具的“describe”动作当场返回，不写进工具定义，所以登录、移除设备和以后加新动作都不会让请求开头变化。
   - 每个动作带服务器生成的唯一编号，设备存下来去重；回报丢了记为“结果未知”，不自动重做，只读回核实；模型换个编号再调同样的动作也不重做。
   - 每个动作绑定设备、动作类型、有效期，走现有权限和审批。

发布渠道、Mac 的更新方式和测试在哪里跑，见 ADR 0309 和[测试与生产主机](../../.agents/instructions/test-and-production-hosts.md)。不用 Bark，不用 Telegram 机器人；主人可以在微信、LINE 里一对一找它（[ADR 0388](0388-ask-himawari-one-to-one-from-wechat-and-line.md)）。

[返回阅读导航](#contents)

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `clients/apple/Package.swift` 的平台是 iOS 26 和 macOS 26；`npm run check:apple-design` | |
| 2 | 已做 | `test/integration/device-api.test.ts`「puts a device message into the existing conversation once, even when sent twice」；`test/integration/device-api.test.ts`「creates a conversation once per requestId and reads its messages and texts back」；`clients/apple/Tests/HimawariCoreTests/ListeningTests.swift`「sendsTheEvidenceButNeverAVerdict」 | |
| 3 | 已做 | `test/tooling/client-parity.test.ts`「Swift 的消息清单和原生页清单由能力表生成，没有手改」；`npm run check:client-parity` | |
| 4 | 已做 | `test/integration/device-api.test.ts`「rejects replay, changed body, changed query, other host, clock skew and paths outside the allow list」；`test/integration/device-request-signature.test.ts`「requires the confirmation key when asked and rejects a device-key-only request」；`test/integration/device-upload.test.ts`「accepts a file days after the grant was issued and processes a repeat only once」；`test/integration/device-api.test.ts`「removes the paired device when its signed-in browser entry is revoked」；`test/integration/push-channels.test.ts`「[IOS-4] tells a device to wipe its local data only after it is revoked, and a revoked device loses its tokens」 | |
| 5 | 已做 | `test/integration/device-api.test.ts`「streams events after a cursor without loss or duplicates and asks for a full refetch when the cursor is unknown」；`test/integration/device-api.test.ts`「returns the first result when a message is resent with the same messageId and another revision」；`test/integration/device-api.test.ts`「sends only conversation events the device shows and still reports the cursor of skipped ones」 | |
| 6 | 已做 | `test/integration/push-channels.test.ts`「[IOS-4] gives each approval button its own one-time token and marks the presence-required approve button」；`test/integration/push-channels.test.ts`「[IOS-4] refreshes widgets only when the home content changed and no more often than the configured interval」；`test/integration/push-channels.test.ts`「[IOS-4] starts a Live Activity only for a run that has gone on long enough, updates it on a phase change and ends it once」；`test/integration/push-channels.test.ts`「[IOS-4] retries after a server error and sends nothing while Himawari is on screen」；`test/integration/push-channels.test.ts`「[IOS-4] asks the owner to open the app for a waiting device action with generic text, and puts nothing private on the lock screen」 | |
| 7 | 已做 | `test/integration/device-actions.test.ts`「a newly registered action runs end to end without any change to the pipeline, and the tool definitions keep their bytes」；`test/integration/device-actions.test.ts`「[reverse] asking again while the result is unknown adds no action and the device is only asked to read back」；`test/integration/device-actions.test.ts`「replaying the same tool call returns the original record even after its target left the mirror」；`test/integration/device-action-approval.test.ts`「[ADR-0257] asks the owner through the unified approval once outside content is in the run, and runs only after approval」 | |

<a id="industry"></a>

## 业界怎么做

- ChatGPT 和 Claude 的手机 App 是原生界面的对话入口加语音，要用户打开、主动说话；不在后台感知用户，也不按用户状态挑推送时机。这一条是线程的判断，没有逐个找一手来源。界面和传输照它们的做法（原生界面、流式出字、语音边生成边读）；感知这块是它们没做的。
- 开源项目 Cindy 第一代用单条 WebSocket 加应用层的编号、确认和重放，第二代因为大传输会挡住交互而换成多通道传输（前提 15）。从它学的做法：多通道分优先级；“重连后对账”当主路径；判断连接死没死看有没有任何有效消息进来；每个队列有上限；传输层可以整个换掉。没有照搬它自研的 UDP 传输：它那样做是因为它的“服务器”是用户家里的电脑，要打洞，Himawari 有公网服务器。
- OpenAI 对“手机直接连实时语音模型”建议用 WebRTC。那类模型是按量付费的贵模型，和“禁用贵模型”冲突，本方案不用。语音对话改用自己租显卡跑的开源模型，声音经自己的服务器中转，见 [ADR 0365](0365-talk-with-himawari-in-full-duplex-voice-through-an-open-voice-front.md)。

[返回阅读导航](#contents)

<a id="options"></a>

## 放弃的做法

- **继续只做网页应用。** 拿不到后台麦克风、位置、健康、通讯录，也没有小组件和通知按钮。和 Andy 定的方向不符。
- **只做 iPhone。** Andy 明确要手表、Mac 和随身麦克风；它们各有 iPhone 做不到的事（手腕收音、Mac 上一直看屏幕、麦克风不间断）。
- **单条 WebSocket。** 所有东西排一个队，全天上传感知数据时回答要排在后面。留作实测的对照。
- **自研 UDP 传输或直接照搬 Cindy 第二代。** 拥塞控制、加密握手都要自己维护，没有上游修 bug；Himawari 不需要打洞。
- **让 App 用浏览器的登录会话。** 设备在后台过不了邮箱验证码；一个会话泄露等于全部权限；不能逐台吊销。
- **每个动作一个工具，或者按配对的设备增减工具。** 每次配对、断开都会让所有对话的请求开头重算。
- **在手机上放第二个大脑（本地模型自己决定、本地可写记忆）。** 会出现两个各说各话的 Himawari，违反“单一权威源”。
- **只上架 App Store 一个版本。** 全天录音、整本通讯录要逐项过审核，Andy 自己用的版本会被最严的那一档限制住。

[返回阅读导航](#contents)

<a id="consequences"></a>

## 后果

- 好处：Himawari 有了感官、嘴和耳、手；提醒可以带按钮，能及时送到；以后加 Mac 端不用再开新入口。
- 代价：
  - 服务器多了一个能写数据的入口，安全依赖设备密钥、服务令牌和吊销。
  - 加工具的那次上线，每个老对话缓存失效一次。
  - 多了一套 Swift 代码和它的测试，只能在 Andy 的 Mac 上构建。
  - 每年 99 美元；TestFlight 的包每 90 天要发新版（未核实的数字，见前提末尾）。
  - 苹果推送的内容经过苹果的服务器，所以沿用锁屏规则，正文不放进推送。
- 未验证：HTTP/3 经 Cloudflare 在 Wi-Fi 和蜂窝切换时连接断不断；Cloudflare 到生产机那一段会不会让大传输挡住回答；在听的时候后台连接能不能一直保持；手表能不能自己直连服务器。都在详细设计的真机清单里。
- 随这份 ADR 一起改的文档：ADR 0089 已标成被取代；`AGENTS.md`、`.agents/instructions/test-and-production-hosts.md`、`.agents/instructions/delivery-mode.md` 按决定第 8 条改写（已随本 ADR 的提交改好，合并后生效）。`docs/runbooks/` 下两份操作手册里不许在 MacBook 上构建和跑测试的句子（`test-host-operations-runbook.md` 的“Mac 只用来编辑、审查、提交”，`agent-tooling-runbook.md` 的同类句子）等切回完整模式时重新封存，在那之前以指令文件为准。更早的 ADR 里“开发 Mac 不跑测试、不做构建”的说法（ADR 0041 到 0047、0056、0063、0073、0092 等）对服务器端照旧成立；对苹果客户端，以本 ADR 决定第 8 条为准。
- 工程案例：做完第一批（地基）后写进案例库，题目是“为什么从‘不做原生 App’改成四样设备”。

[返回阅读导航](#contents)

<a id="references"></a>

## 关联文档

- [SOURCE: https://github.com/sixianli/himawari-agent/blob/baf02ebc4f376a27aa2a8d2871cc4a897a42c7e2/docs/adr/0089-web-push-only-owner-entry.md]
- [SOURCE: https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0234-one-program-per-person-database-file.md]
- [SOURCE: https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0162-receive-muse-data-through-a-service-token-and-an-app-secret.md]
- [SOURCE: https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0165-freeze-the-request-head-per-conversation.md]
- [SOURCE: docs/adr/0230-perception-records-and-memories-inferred-from-perception.md]
- [SOURCE: docs/execution/specs/2026-11-11-apple-device-body-design.md]
- [SOURCE: docs/product-vision.md]
- 方案和调研（不在仓库里）：`/mnt/project-files/ambient-sensing/integrated-plan.md`、`transport-research.md`、`verified-apis.md`、`device-test-list.md`
- 两个模型的方案和审核原文：[`.agents/reviews/topic-ios-capabilities/`](https://github.com/sixianli/himawari-agent/tree/d352f451270cc150d5d915da1e035cbdc4fc9ff1/.agents/reviews/topic-ios-capabilities)
