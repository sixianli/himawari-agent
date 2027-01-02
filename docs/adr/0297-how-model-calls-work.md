---
status: active
document_type: adr
decision_status: accepted
supersedes: "https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0048-vercel-ai-gateway-replaces-openrouter.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0076-no-model-cost-budget-limits.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0109-paid-eval-runs-need-cost-cap-and-preflight.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0111-no-expensive-models-anywhere.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0117-magpie-routes-models-through-owned-subscriptions.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0124-unknown-model-call-blocks-only-its-own-resend.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0128-record-cache-usage-of-every-model-request.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0148-send-every-model-request-through-one-in-process-egress.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0245-retry-rate-limited-model-requests-at-the-request-layer.md"
superseded_by: ""
date: "2026-11-26"
covers: "packages/platform-node/src/strict-configuration.ts, packages/runtime-pi/src/configured-model-binding.ts, packages/runtime-pi/src/pi-model-transport.ts, packages/runtime-pi/src/pi-runtime-adapter.ts, packages/runtime-pi/src/cache-usage-observation.ts, packages/application/src/services/model-egress.ts, packages/persistence-sqlite/src/sqlite-model-budget-operations.ts, apps/agent-service/src/production-model-composition.ts, scripts/check-expensive-models.mjs, scripts/operations/cache-hit-report.mjs, packages/platform-node/src/speech-synthesis.ts, apps/agent-service/src/production-speech.ts"
verified_at: "7c8521fe5f55e7dd57c5bd52badd16eef647502e"
---

# ADR 0297：模型调用的现行做法

<a id="contents"></a>

## 阅读导航

- [背景](#context)
- [决定](#decision)
  - [走哪条路发请求](#routes)
  - [用哪些模型、不用哪些](#models)
  - [花费：只记账，不设上限](#cost)
  - [结果不确定的调用](#unknown)
  - [唯一的出口和遮盖](#egress)
  - [念出来的声音](#speech)
  - [限流时重试](#retry)
  - [记下每次请求的缓存命中](#cache)
- [实现对照](#implementation-map)
- [放弃的做法](#rejected)
- [后果](#consequences)

<a id="context"></a>

## 背景

模型调用（Himawari 向模型服务方发请求的那一层）的决定原来分散在九份 ADR 里：换成 Vercel 网关（0048）、不设费用上限（0076）、花钱的评测先定上限（0109）、禁用贵模型（0111）、经 Magpie 用套餐额度（0117）、结果不确定的调用只挡自己（0124）、记缓存命中（0128）、唯一出口和遮盖（0148）、限流重试（0245）。后面的改了前面的不少地方（例如 0117 让主模型改走 Magpie，0111 改掉了 0109 的裁判模型）。这份 ADR 只写现在为真的做法；旧文全文在 `supersedes` 列的固定提交链接里。原则层面的“模型按策略路由”见 [ADR 0296](0296-foundational-architecture-principles.md) 第 12 条。

<a id="decision"></a>

## 决定

七条决定的编号和要点如下，细节在下面对应的小节：

1. **请求经 Magpie 发出，用 Andy 已付费套餐里的模型。** 协议用 Pi 的接口，不另写。
2. **不通过按 token 付费的渠道调用 Claude、OpenAI 或同价位模型。** 花钱的评测先定上限。
3. **花费只记账，不设上限。**
4. **结果不确定的调用不重发，也不挡住同一轮里别的调用。**
5. **唯一的出口负责遮盖密码和密钥。**
6. **念出来的声音经 Magpie 合成，带密码或密钥的句子不出机器。**
7. **限流时只重发字节相同的请求；每次请求都记下缓存命中。**

<a id="routes"></a>

### 走哪条路发请求

- 主模型配置成 `provider: "magpie"`：Magpie（装在生产机上的模型路由程序）的路由组名加本机回环地址，只接受本机 http。Magpie 按路由组的顺序把请求交给 Andy 已付费套餐里的模型，套餐内的 token 优先用（[Andy 定的长期规则](../../.claude/rules/owner-standing-rules.md#money-and-models)）。
- 主模型只能走 Magpie，不再允许 Vercel 网关；`npm run check:no-vercel` 扫描代码、脚本、测试、配置和工作流，出现它的地址、密钥名或依赖就失败（[ADR 0403](https://github.com/sixianli/himawari-agent/pull/1710)）。
- 请求由 Pi 的接口发出，只换地址和密钥，不另写协议：Magpie 模型目录标明能走 Anthropic 原生接口的模型用 Pi 的 `anthropic-messages`，其余用 `openai-completions`（[ADR 0339](0339-the-main-thread-keeps-its-prompt-cache-warm-and-sent-history-stays-put.md)）。Magpie 路线打开 Pi 的 `sendSessionAffinityHeaders`：主对话带按对话算的编号（主人、Himawari、对话三者的哈希，不含登录会话或收件箱条目，所以同一对话从哪个入口开始的一轮都一样；没有对话的调用才带会话编号），单次调用带本次运行的编号，Magpie 据此把同一段对话固定在同一个账号上，保住服务方的缓存。OpenCode Go 的缓存按这个编号分开：2026-12-07 实测，同样的 4.8 万 token 开头换一个编号就一个 token 都不命中。
- Magpie 只接 API Key 和 Andy 明确同意的订阅登录；条款不允许第三方转发的订阅（例如 Claude Max）不接。
- Magpie 是独立的程序，版本不写进 Himawari 的代码，也不随 Himawari 上线（Andy 2026-12-30 定）。生产机每周三 05:05（日本时间，Andy 2026-12-31 由每天改成每周）用 Magpie 自带的升级查一次稳定版，由它核对官方签名；换上后聊天和判断的模型各问一句，答不上来就退回旧版、不再试这一版，并通知 Andy。手动升级是在生产机上运行 `sudo magpie-update now`，退回是 `sudo magpie-update back`，也可以派运维动作 `magpie-update`。脚本在 `scripts/magpie/host/`。`scripts/magpie/gateway-lock.json` 只固定测试用的那一份。
- 签名只证明程序是 Magpie 官方发的，不证明新版没有问题；它拿着模型的钥匙，这个风险 2026-12-30 已经告诉 Andy。
- 读模型列表时跳过 Magpie 标了 `free` 的型号：它们不在套餐里，其中几个会用对话改进模型。
- 记忆向量的算法见 [ADR 0224](https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0224-memory-embedding-runs-on-the-host.md)。

<a id="models"></a>

### 用哪些模型、不用哪些

- 任何场景（生产、评测、裁判、测试、后台任务）都不通过按 token 付费的渠道调用 Claude、OpenAI 或同价位的模型。`npm run check:expensive-models` 扫描代码、脚本、测试和配置，出现 `anthropic/…`、`openai/…` 或不带前缀的 `claude-…`、`gpt-<数字>…` 就失败；`docs/` 和评测原始记录不扫。新增任何模型名都写进集中配置，并在 PR 里写出每百万 token 的价格。
- 评测的被测模型和裁判模型由环境变量 `EVAL_MODEL`、`EVAL_JUDGE_MODEL` 指定，两者相同就不开跑。
- 花钱的评测要先定上限：`npm run eval:answer:live` 不带 `--confirm-cost=<美元>` 就不开跑（`ANSWER_EVAL_LIVE_COST_APPROVAL_REQUIRED`），开跑前先发一个只要 1 个 token 的请求试探网关，被拒就不开跑（`ANSWER_EVAL_LIVE_GATEWAY_REFUSED`）。评测和生产不共用预算。

<a id="cost"></a>

### 花费：只记账，不设上限

- 配置里没有 `budgets` 段，出现就以 `UNKNOWN_FIELD` 拒绝启动；准入不因费用拒绝任何调用。
- 预算账本（`model_budget_accounts`、`model_budget_allocations` 和调用身份）照旧记每次调用的预估、实际花费和 `reserved → started → settled | unknown | released` 状态，用作用量统计和防重复发送的门禁。
- Magpie 不返回账单字段，所以自己用单价乘以 token 数记账。单价取实际回答的那个型号的：型号看响应头 `x-magpie-model`，价格看 Magpie 的模型目录；选的是路由组也一样，和 [OpenRouter 的做法](https://openrouter.ai/docs/guides/routing/model-fallbacks)相同。响应头没说是谁答的，或目录里没有这个型号，才按所选模型的配置价记，后一种另写一条诊断 `model-price.answer_not_listed`；连配置价也没有就拒绝。结算后，调用身份里的单价就是这次用的单价。套餐内的实际花费是 0。
- 对话模型返回 402（额度用完）时记为 `PI_MODEL_QUOTA_EXCEEDED`，App 说明是额度用完、不是网络问题。

<a id="unknown"></a>

### 结果不确定的调用

- 同一调用位置上有一笔 `unknown`，再申请仍返回 `replay`，挡住它自己的重发；账户保持“待对账”，但同一轮里其他调用照常预留和开始。
- 账户“待对账”时，整轮不会被重新派发，后台任务的这一次也不会被恢复重跑，因为那等于把不确定的那次调用再发一遍。
- 聊天这一轮里，服务方报错、中途断线或没给用量时，那次调用按下一条的估算结算，不记 `unknown`；协调者明说这是再试一次时（`modelCallsBefore`），用新的调用位置把同一份对话重发一次（[ADR 0405](0405-an-unreadable-conversation-steps-back-one-round-instead-of-being-rebuilt.md) 决定 3）。不这样做，重发会被上面第一条挡住，这一轮之后停下等同意时也不会再被派发。后台任务不变。
- 整轮被取消（主人叫停、停子线程）时，正在进行的那次调用不记 `unknown`，按估算结算：输入用 Pi 的 `estimateContextTokens` 估（上一次服务方报的用量加之后新增内容，按未命中缓存的单价），输出按已收到的内容估；不写用量记录，所以“已结算却没有用量记录”的那笔就是估算。取消后的轮次不会再派发，结算不影响上一条。只是执行被打断（重启、租约丢失、超时）时照旧记 `unknown`。不按开调用前的预留（整段上下文加最长输出）记，因为那会让叫停一次三个子线程多记约 0.5 美元。Vercel 网关的调用照旧记 `unknown`，它的结算要服务方报的费用。做法照 [TrueFoundry 的流断开记账](https://www.truefoundry.com/docs/ai-gateway/stream-disconnect-cost-accounting)。

<a id="egress"></a>

### 唯一的出口和遮盖

- 主对话、辅助调用和嵌入都只用 `model-egress.ts` 的 `ModelEgress` 包过的 `fetch` 发请求，不接外部网关。出口识别请求路径，解析 JSON 后逐段遮盖字符串；推理块、图片、工具定义、结构标识这些位置不碰，工具参数一律检查。
- 拒绝发送而不是放行：路径不认识、请求体不是 JSON、嵌入输入是 token 编号数组、遮盖后仍检出机器密钥、读不到以前遮过的密码，都抛 `ModelEgressRefusedError`。
- 占位符形如 `[验证码#kqzmdwrp]`，编号由 HMAC 取得、按值稳定，所以前缀不变；机器密钥固定写 `[密钥]`，不可还原。只在主对话的显示端把占位符换回原文（`restoreModelStream`），什么时候遮、内部存原文的做法见 [ADR 0183](https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0183-mask-only-when-data-leaves-and-keep-the-original-inside.md)。
- `npm run check:egress-redaction` 要求三个发送点都用 `exchange.wrapFetch(`，并拒绝出口模块之外直接遮盖或另开模型请求出口。

<a id="speech"></a>

### 念出来的声音

- 手机要把她的回答念出来时，一句一句调用签名接口 `POST /api/device/v1/speech`（请求体只有 `{"text"}`）。服务端经 Magpie 的原样转发入口 `/v1/magpie/native/{服务方}/…` 调阿里云百炼国际站的 `qwen3-tts-flash`（HTTP 流式，SSE 即服务器一段段推送的事件流），把收到的 PCM 音频（未压缩的原始采样）原样流给手机。不用 WebSocket 版实时接口，因为 Magpie 的原样转发只转 HTTP。
- 模型、声音、语言、首包等待上限和每句字数上限都写在配置的 `speech` 一节，由 `strict-configuration.ts` 严格校验，上线时从实例文件的 `configTargets.speech` 写进生产配置；不写这一节就不开这项功能，接口回 `503 SPEECH_UNAVAILABLE`。
- 这条出口不经 `ModelEgress`：发出前用 `redactForExternalText` 检查，只要检出密码或密钥就整句拒绝（`422 SPEECH_SENSITIVE_TEXT`），由手机用系统声音在本机念，原文不出机器。`npm run check:egress-redaction` 只允许 `speech-synthesis.ts` 发这种请求，且必须带这道检查。
- 首包超过配置的上限回 `504`，服务方拒绝回 `502`；手机遇到任何错误都改用本机声音念这一句。每句的字数、首包毫秒数、流式时长和字节数写进 `speech.synthesized` 日志。

<a id="retry"></a>

### 限流时重试

- 聊天请求和压缩摘要请求在请求层最多重试 2 次（`maxRetries: 2`，服务方要求等超过 10 秒就立刻失败），只重发字节完全相同的请求，失败的那次不进历史，不影响缓存。Pi 自己的自动重试仍然关着。
- 出口对同一份请求的重发只遮盖一次，直接沿用上一次的请求体，保证重发的字节相同。
- 每个被拒绝的响应写一行 `model.request_rejected` 日志（状态码、`retry-after`、服务方主机名）。
- 服务方已经开始回答、中途断线时，这一步还没执行任何工具，所以可以重来：这一轮已经用过工具（或是暂停后接着跑）时，运行时用同样的字节把这一次调用重发一次（`packages/runtime-pi/src/dropped-model-line.ts`），断掉的半截不进历史，已经显示出来的字原地换掉，日志写 `model.stream_resent`；还没用过工具时，仍由协调者把整轮重跑一次（[ADR 0405](0405-an-unreadable-conversation-steps-back-one-round-instead-of-being-rebuilt.md) 决定 3）。两处不会叠加，再断就判失败，错误码写明是断线。
- 后台单次调用（`pi-model-transport.ts`）仍是 `maxRetries: 0`。不在同一对话中途自动换模型或服务方，因为那会让缓存整段重算。

<a id="cache"></a>

### 记下每次请求的缓存命中

- 每次正常请求结束后在 `model_usage_observations` 记一行：输入、输出、缓存读、缓存写 token，加用途、来源、服务方、模型和时间。服务方没上报缓存字段时记 `cache_reported = 0`，和“命中 0”分开。
- 命中率 = 已上报且输入不少于 1024 token 的请求的缓存读取之和 ÷ 输入之和，样本少于 5 条不出数。记录在预算结算之后写，失败只写诊断，不影响回答。报告用 `scripts/operations/cache-hit-report.mjs`。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `packages/platform-node/test/startup-configuration.unit.test.ts`「accepts a Magpie primary on a loopback address」；`apps/agent-service/test/production-model-connections.unit.test.ts`「[ADR-0339-D1] sends a model Magpie lists with the Messages endpoint on Pi's Anthropic API, and the rest on Chat Completions」；`packages/runtime-pi/test/prompt-prefix.compat.test.ts`「sends one routing key for every run of a thread, whichever entry point started the run」 | |
| 2 | 已做 | `npm run check:expensive-models`；`test/tooling/answer-eval-history.test.mjs`「refuses a live round until a spending cap is confirmed」 | |
| 3 | 已做 | `test/integration/sqlite-model-budget-operations.test.ts`「never caps Run allocations by cost and keeps an overrun account usable」 | |
| 4 | 已做 | `test/integration/sqlite-model-budget-operations.test.ts`「keeps an uncertain model call from being sent again while other calls in the same run go on」；`test/integration/sqlite-model-budget-operations.test.ts`「keeps an unknown external result reservation for reconciliation」 | |
| 5 | 已做 | `packages/application/test/model-egress.unit.test.ts`「masks message text, tool results and every string inside tool-call arguments」；`packages/application/test/model-egress.unit.test.ts`「refuses a body sent to an unknown path」；`packages/application/test/model-egress.unit.test.ts`「never restores a machine secret」；`npm run check:egress-redaction` | |
| 6 | 已做 | `test/integration/device-speech.test.ts`「streams the voice's PCM audio and sends the configured model, voice and language through Magpie」；`test/integration/device-speech.test.ts`「keeps a password on the phone: the sentence is refused before anything leaves」；`test/integration/device-speech.test.ts`「answers within the first-audio limit when the voice stays silent, so the phone can speak instead」 | |
| 7 | 已做 | `packages/application/test/model-egress.unit.test.ts`「[RETRY-429] resends the same bytes and reports once when the identical request is sent again」；`packages/runtime-pi/test/pi-runtime-adapter.compat.test.ts`「records one chat usage observation after durable settlement」 | |

<a id="rejected"></a>

## 放弃的做法

- 全局费用上限：挡住正常对话，Andy 定为只记账；按任务的预算另记在 backlog。
- 接 LiteLLM、Portkey 这类外部网关做遮盖：多一个要运维的服务，遮盖规则也要在两处保持一致。
- 失败时换模型或服务方：缓存整段重算，对话前后用的模型也不一致。

<a id="consequences"></a>

## 后果

- 换模型或加服务方，先改配置和 Magpie 的路由组；代码里不写模型名。
- 所有发给模型的内容都经同一个出口，新加的模型调用必须走它，否则 `check:egress-redaction` 失败。
