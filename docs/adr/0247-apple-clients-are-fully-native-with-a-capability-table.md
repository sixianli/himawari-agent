---
status: active
document_type: adr
decision_status: accepted
supersedes: ""
superseded_by: ""
amends: "docs/adr/0229-native-apple-clients-and-device-api.md"
date: "2026-11-12"
covers: "packages/gateway-contracts/src/contracts-v2.ts, packages/gateway-contracts/src/contracts.ts, packages/gateway-contracts/src/thread-contracts-v3.ts"
verified_at: "7c8521fe5f55e7dd57c5bd52badd16eef647502e"
---

# ADR 0247：苹果客户端所有页面都用原生界面，不嵌网页；原生页面按客户端能力表走和网页同一份处理程序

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

[ADR 0229](0229-native-apple-clients-and-device-api.md) 决定第 3 条写的是“聊天和语音用原生界面做，不常用的页面嵌网页”，第 4 条里写嵌入的网页用确认密钥换一个短期网页会话。Andy 第二天否定了嵌网页。这份 ADR 修订 ADR 0229 的这两处，其余决定不变。

[↑ 回到阅读导航](#contents)

<a id="owner-words"></a>

## Andy 的原话

- 2026-11-12：“为什么要在 app 里面嵌入网页？”“你不会要跟我说你是直接把网页迁移到 ios app 吧？”
- 2026-11-12：“app 的原型你不出一版给我看看效果再开始？”
- 2026-11-12，看过原型后：“可以，就按照最新版原型做”。

[↑ 回到阅读导航](#contents)

<a id="premises"></a>

## 前提

1. 网关合约把消息类型列成三个数组（最早的一份、现在网页主要用的一份、对话用的一份），里面有查询和命令，也有服务器发的事件和快照。来源 `packages/gateway-contracts/src/contracts.ts:18` 原话：`export const GATEWAY_MESSAGE_TYPES = [`； `packages/gateway-contracts/src/contracts-v2.ts:24` 原话：`export const GATEWAY_V2_MESSAGE_TYPES = [`；`packages/gateway-contracts/src/thread-contracts-v3.ts:19` 原话：`export const THREAD_GATEWAY_MESSAGE_TYPES = [`。
2. 网页有一份页面清单，16 个页面，每个页面有 `queries` 和 `mutations` 两栏，有的是空的，列了的也不全。来源 apps/control-center/src/app/control-center-inventory.ts:23 起的 `id` 联合类型（`"threads"` 到 `"health-deployment"`）；`memory` 一项只列了 `queries: ["memory.overview.read"]`、`mutations: ["memory.mutate"]`（同文件第 184、185 行），没有 `memory.settings.set`。
3. 同一个开关命令管两个方向。来源 `packages/gateway-contracts/src/contracts-v2.ts:2780` 起，`memory.settings.set` 的正文是 `payload: object({ capturePaused: booleanValue })`。
4. 每台设备有两把密钥，确认密钥每次使用都要面容或解锁。来源 ADR 0229 决定第 4 条原话：“设备密钥（平时签请求）和确认密钥（每次用都要面容或解锁……）”。
5. 设备密钥本来就能发消息。来源 ADR 0229 决定第 4 条原话：“设备能调用的命令是一张白名单（发消息、回答审批、提交感知记录、回报动作结果等）”。

[↑ 回到阅读导航](#contents)

<a id="decision"></a>

## 决定

1. **App 里全部页面都用原生界面做，不嵌网页。** 只有第三方授权（例如 Gmail）按苹果的要求用系统登录面板打开。有哪些页面、从哪里进，以 [App 信息架构表](../../clients/apple/information-architecture.json) 和能力表里的页面清单为准，这里不抄。
2. **原生页面不另写业务逻辑。** 网关的每一种消息类型登记进一张客户端能力表（`packages/gateway-contracts/src/client-capabilities.ts`），设备接口 `POST gateway` 验签后按表放行，交给同一个处理程序。表里每种类型标一档：
   - 读：设备密钥签名。
   - 日常：对话里的日常操作（发消息、移到废纸篓、恢复等），设备密钥签名。依据前提 5：这些都比发消息轻，而且能撤回。
   - 收紧：关掉或暂停某一项感知、暂停记忆、让正在跑的一轮停下，设备密钥签名。依据前提 3，这一档的每一行除了类型还写明正文必须恰好是什么；正文不符的请求按“改”处理。
   - 改：改规则、删记忆、改设置、导出、移除设备、重新打开感知等，每次用确认密钥签一个一次性挑战值（依据前提 4）。
   - 手机上不做：写明原因，设备接口拒绝。
3. **两边不能悄悄不一致。** `npm run check:client-parity`：网关合约那几个数组（前提 1）里属于查询和命令的每一种，都要在能力表里登记，否则检查失败；Swift 那边的消息类型清单和页面清单由能力表生成。
4. **确认密钥只给高风险操作用。** 它签高风险审批和“改”这一档的命令，不用来换任何会话。只拿到设备密钥、主人不在场时，做不了改规则、删记忆、导出这些事。

客户端界面先出原型，Andy 批准后才动工；界面基线见[界面设计规范](../ui-ux-design-guide.md)。

原则取舍：第 2 条“收紧”不用面容，依据的是用户主权（想让它少看少听时不该被拦）；往回打开要面容，依据的是边界与可逆性。

[↑ 回到阅读导航](#contents)

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/tooling/information-architecture-check.test.mjs`「passes on the entries and table in the repository」；`npm run check:information-architecture`；`npm run check:client-parity` | |
| 2 | 已做 | `test/integration/device-gateway.test.ts`「“读”只要设备密钥签名，结果和网页同一个处理程序给的一样」；`test/integration/device-gateway.test.ts`「“改”没有确认签名时被拒，用一次性挑战值加确认签名才执行，并记审计」；`test/integration/device-gateway.test.ts`「拒绝手机上不做的、不认识的、自带身份字段的和自带近期验证引用的请求」；`packages/gateway-contracts/test/client-capabilities.contract.test.ts`「只有让 Himawari 收集得更少的那个值算收紧，往回打开要面容」 | |
| 3 | 已做 | `npm run check:client-parity`；`test/tooling/client-parity.test.ts`「生成的 Swift 跟着能力表变：表里加一种类型而文件没重生成就对不上」 | |
| 4 | 已做 | `test/integration/device-gateway.test.ts`「挑战值只能用一次、过期作废、不能拿别的设备的来用」；`test/integration/device-gateway.test.ts`「正文带别的设置的开关和记忆的每种动作都算“改”，只用设备密钥签被拒」 | |

<a id="industry"></a>

## 业界怎么做

苹果的人机界面指南要求 App 用系统的导航和控件，而不是包一层网页；App Store 审核指南 4.2 写明只是把网站包起来的 App 会被拒（<https://developer.apple.com/app-store/review/guidelines/#minimum-functionality>）。敏感操作前再验一次身份（step-up）是银行类 App 和苹果自己“设置”里的通行做法，苹果用 `LocalAuthentication` 加安全芯片里带访问控制的密钥来做（<https://developer.apple.com/documentation/localauthentication>）。我们照这个做，并且把“哪些操作要再验一次”做成一张服务器说了算的表，而不是写在客户端里。

[↑ 回到阅读导航](#contents)

<a id="options"></a>

## 放弃的做法

- 不常用的页面嵌网页（ADR 0229 原决定）：省开发量，但 App 里要另外登录一次、打开慢、离线看不了，Andy 明确否定。
- 给手机另写一套接口和业务逻辑：两端行为迟早不一样。
- 能力表只按消息类型分档：同一类型管开和关两个方向时（前提 3），只凭设备密钥就能把感知重新打开。
- 对话里能撤回的操作（换回答语言、移到废纸篓）也每次刷面容：比发消息还重，没有道理。

[↑ 回到阅读导航](#contents)

<a id="consequences"></a>

## 后果

- 实施计划多一批（第 11 批原生管理页面），共 11 批。
- 服务器多一个入口 `POST gateway`，安全依赖能力表登记正确；所以表里没有的类型一律拒绝，并有反向测试（只用设备密钥签“改”档被拒、签恢复方向的开关被拒、正文多带字段被拒）。
- 网页每加一种消息类型，都要决定它在手机上是哪一档，否则检查失败。
- 没验证：连续改几处设置时每次都刷面容是否太烦，要真机上试（详细设计“还没核实的事”第 26 条）。

[↑ 回到阅读导航](#contents)

<a id="references"></a>

## 关联文档

- [ADR 0229](0229-native-apple-clients-and-device-api.md)：被本 ADR 修订决定第 3、4 条。
- [详细设计](../execution/specs/2026-11-11-apple-device-body-design.md#ui-baseline)
- [实施计划（已删除，链接指向删除前的版本）](https://github.com/sixianli/himawari-agent/blob/e51fe4363ed3e21ab6581e3563c652441f4e6b76/docs/execution/plans/2026-11-11-apple-device-body-plan.md#batches)

[↑ 回到阅读导航](#contents)
