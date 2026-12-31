---
status: active
document_type: adr
decision_status: accepted
approved_version: "00ebe504ab33"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgr1uZMXxU2MMvjzrJPWALVdn"
approved_at: "2026-12-25T01:37:57Z"
approved_choice: "同意，按版本 00ebe504ab33 补上"
implementation: implemented
supersedes: ""
superseded_by: ""
amends: ""
date: "2026-12-19"
covers: "apps/agent-service/src/production-model-connections.ts, apps/agent-service/src/production-device-chat-models.ts, apps/agent-service/src/service-main.ts, packages/runtime-pi/src/pi-runtime-adapter.ts, packages/runtime-pi/src/pi-model-transport.ts, packages/runtime-pi/src/provider-refusal.ts, packages/platform-node/src/device-api-routes.ts, clients/apple/Sources/HimawariManage/Settings/PersonalPages.swift, clients/apple/Sources/HimawariChat/ProcessRowView.swift, apps/agent-service/src/model-availability.ts, apps/agent-service/src/production-model-catalog.ts, clients/apple/Sources/HimawariChat/ModelSubstitutionLine.swift"
verified_at: b677c95f5e394cde3cac92927ea14bff70014a93
---

# ADR 0363：供应商拒绝的模型在选模型页灰掉、写明原因，并自动复查

<a id="contents"></a>

## 阅读导航

- [要 Andy 定什么](#ask)
- [两个问题的回答](#answers)
- [前提](#premises)
- [生产上的事实](#facts)
- [根因](#root-cause)
- [决定](#decision)
- [实现对照](#implementation-map)
- [花多少钱](#cost)
- [放弃的做法](#options)
- [后果](#consequences)

本文的“Magpie”是生产机上替 Himawari 转发模型请求的本机网关，它把好几家模型服务（这里叫“供应商”，例如 OpenCode Go、claude-2、qwen）合成一个模型目录；“目录”指 Magpie 的 `/v1/models` 接口列出的全部模型。“HTTP 状态码”是服务器回答请求时附的三位数，例如 200 表示成功、403 表示“不让你用”。“复查”指 Himawari 自己发一个极小的请求，看这个模型现在能不能用。可点原型见 [原型](#prototype)。

<a id="ask"></a>

## 要 Andy 定什么

你 2026-12-19 和 12-22 已同意这份方案。这次补一个漏洞，再把第 8 条改成你 12-24 同意过的第 4 版样子。**漏洞是：有的模型对你的账号根本用不了，供应商却只回一个笼统的 400（“请求不对”），原来的第 1 条不记它**，所以它照样列在能选的模型里，点了才发现答不了。现在有两个这样的模型：OpenCode Go 的 `beam-contributor` 和 `iceman-contributor-free`，要你先在 OpenCode 的隐私设置里允许拿请求内容去训练才给用。要你定的只有一件：同意按下面补。

| 条 | 原来 | 现在 |
| --- | --- | --- |
| 1 | 说不清原因的 400 一律不记 | 先对同一个模型发一次固定的极小请求；连它也被拒，才记“拒绝使用”，照写供应商原话和里面的网址 |
| 5 | 目录里新出现的模型直接列成能选 | 照样马上列出，同时查一次；被拒就灰掉，不用等你选中它才发现 |
| 8 | 用不了的列在同一页最下面 | 照你同意的第 4 版：收成一行，点进去一页 |

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。** 共同点是：能不能用，按真实请求的结果判断，不靠猜；用不了的写明原因；好了自动恢复。

- LiteLLM（开源的模型网关）：`/health` 对每个模型发一次真实请求（“makes an API call to each model”），请求的 `max_tokens` 默认 16；可以开后台定时检查，默认每 300 秒一次；结果分成 healthy、unhealthy 两列，开了“按检查结果路由”后，检查失败的模型在用户请求到达前就被移出（<https://docs.litellm.ai/docs/proxy/health>，<https://docs.litellm.ai/docs/proxy/health_check_routing>）。
- OpenRouter（多家模型合一的服务）：“tracks response times, error rates, and availability across all providers in real-time”，并据此路由；模型页显示每家的可用率（<https://openrouter.ai/docs/guides/best-practices/uptime-optimization>）。
- Magpie 自己：供应商回答“模型已下线”（410）时，这个模型从 `/v1/models` 里拿掉，“comes back once a request for it … is answered, or after a week”；但密钥被拒（401、403）只是让这个密钥“休息”，模型照样留在目录里（Magpie 参考文档 第 405–409 行、第 2795 行附近，<https://github.com/yetone/magpie/blob/main/docs/reference.md>）。
- Claude App：用量到上限时，错误信息告诉你什么时候能再用（<https://support.claude.com/en/articles/12466728-understand-claude-error-messages>）；选模型菜单是否灰掉，没找到一手来源，未核实。
- Cursor：自带密钥失效时，官方人员在论坛答复的做法是到 Settings → Models 关掉或换掉那个密钥（论坛帖，不是正式文档：<https://forum.cursor.com/t/error-invalid-api-key-unauthorized-user-api-key-request-id-420729f6-705b-448a-a88d-9c183a8132ed/164716>）。
- ChatGPT：没找到一手来源，未核实。

你看到的会是：选模型页里 OpenCode Go 的模型收在“暂时用不了”一组，组头一句“OpenCode Go 套餐已结束”，点开看供应商原话、发现时间、上次复查时间和续费网址；点它不会切换。续费后，下一次打开页面或下一次成功请求，它们自己回到能用的那组。

**根因还是表面。** 根因是“模型列表里没有可用性这一项”：列表只照抄 Magpie 目录，而 Magpie 对“套餐到期”不拿掉模型；Himawari 收到拒绝只记一行日志，不回写到列表，也不告诉你真实原因。这份方案把“供应商拒绝”记成一条有原话、有时间、能自动解除的状态，列表、聊天失败提示、复查都从这一条来，是从根上补上缺的那项，不是把 DeepSeek 一个个写死成不可选。

<a id="premises"></a>

## 前提

1. 模型列表在服务启动时读一次 Magpie 目录：`service-main.ts` 第 721 行调用 `expandConfigurationWithConnectedModels`；它请求 `${baseUrl}/models`，结果冻结进配置（`apps/agent-service/src/production-model-connections.ts` 第 169–282 行）。之后 `deviceChatModels` 的 `list: () => list` 一直返回同一份（`apps/agent-service/src/production-device-chat-models.ts`）。
2. 进 App 列表的条件只有：在目录里、`tool_call` 为真、能收文字、不是 `auto/`、`group/` 开头（`production-model-connections.ts` 第 236–251 行）。没有“能不能用”这一项。
3. 主对话请求被拒时，HTTP 401、403 一律变成 `PI_MODEL_AUTH_FAILED`（`packages/runtime-pi/src/pi-runtime-adapter.ts` 第 572 行），日志只写 `provider_status_403`，供应商原话不留（同文件 `loggableModelFailure`）。聊天里显示“没做成：连模型用的密钥失效了”（`clients/apple/Sources/HimawariChat/Resources/zh-Hans.lproj/Localizable.strings` 第 21、24 行）。
4. 后台请求被拒时记 `model.request_rejected`，带最多 400 字的原话（`packages/runtime-pi/src/pi-model-transport.ts` 第 134、367–399 行），只进日志，不回写。
5. App 的选模型页是“Himawari → 模型”，每行一个模型，点一下就选中（`clients/apple/Sources/HimawariManage/Settings/PersonalPages.swift` 的 `ModelPage`）。
6. 回执头 `x-magpie-provider` 告诉我们这次是哪家答的（`pi-model-transport.ts` 第 401 行读它；生产探测里也拿到了，见下节）。目录每条有 `owned_by` 字段（同一次探测的 `catalog_fields`）。
7. Anthropic 额度用完有几种回法。官方错误页写：400 `invalid_request_error` 除了请求写错，也用于花费上限；402 是 `billing_error`；429（类型是限流）里 `error.details.error_code` 为 `enforced_spend_limit_reached` 的是到了月度上限（<https://platform.claude.com/docs/en/api/errors>）。自己设的花费上限用完时回 400，“The message starts with `You have reached your specified API usage limits`”（<https://platform.claude.com/docs/en/api/rate-limits>）。余额用完时回“Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.”（<https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers>）；官方没写这句配哪个状态码，用户贴出的真实回答是 400、类型只写 `invalid_request_error`（<https://github.com/anthropics/claude-code/issues/4207>），Magpie 源码里的测试样例也是这样。没有拿真账号试。
8. OpenAI 把额度类拒绝写在 `error.code` 里，例如 `credit_balance_exhausted`、`project_spend_limit_exceeded`（<https://developers.openai.com/docs/guides/error-codes>）。
9. 生产上的默认模型 `group/himawari-main` 2026-12-21 10:51 JST 还答过后台请求，那时 OpenCode Go 已经到期，所以它还有能用的成员（运维读数，运行 50927338797）。从 12-12 起它的缓存用量规律和 claude-2 一样，据此推断它现在也落在 claude-2 这个账号上；这是推断，没有直接读到成员名单。claude-2 是你 Claude Console 账号的密钥，花的是套餐每月送的额度，自购余额 0、自动充值关（你 2026-12-22 的账单截图，查费用的线程核对）；官方说没有别的余额时“API requests stop until your next monthly API credits arrive”（同上一条的官方页）。
10. Magpie 另有 `/v1/magpie/accounts`、`/v1/magpie/quotas`，能列账号和额度（Magpie 参考文档 第 3292–3384 行）。生产 Magpie 版本 v0.1.4796 有没有这两个接口、我们的密钥能不能读：未核实。本方案不依赖它们。

<a id="facts"></a>

## 生产上的事实

运维探测 cache-probe，运行 50339256135（2026-12-19 01:36 JST）：

| 供应商 | 目录里的模型 | 一次最小请求的结果 |
| --- | --- | --- |
| claude-2 | 3 | 200，能用 |
| opencode-go | 24（能走 Messages 接口的 18 个被探测） | 18 个全是 403 `permission_error`：“The OpenCode Go subscription for this API key's workspace has ended. An owner or admin can get it back at https://opencode.ai/console/…/go.” |
| qwen | 24 | 400：请求里一段写法不被接受（“messages.1.content.0.type: Input should be 'thinking'”），是这次探测请求的写法问题，不说明账号用不了 |

所以：同一家的模型会因为账号一起用不了；400 这类“请求写错了”的拒绝不能算“用不了”。被拒的回答里没有用量回执（claude-2 那几次成功的才有），按常理不计费，没向 OpenCode 核实。

运维探测 cache-probe，运行 51590581507（2026-12-24 22:10 JST，套餐已恢复）：

- `opencode-go/beam-contributor` 用两种接口、不带思考设置和带各档思考设置，14 次请求全是 400，类型只写 `invalid_request_error`，没有别的错误码；原话是“Every provider serving this model trains on request data. Turn on "Allow paid endpoints that train on request data" at https://opencode.ai/console/…/settings/privacy#training to use it.” `iceman-contributor-free` 的一次请求回的一样。所以换什么写法都没用，是账号设置的问题。
- 同一次探测里 `opencode-go/deepseek-v4.1-flash` 和 `opencode-go/glm-5.3-flash` 都回 200。

<a id="root-cause"></a>

## 根因

1. 列表只有“目录里有没有”，没有“现在能不能用”（前提 1、2）。Magpie 对套餐到期不拿掉模型（Magpie 文档，见上），所以目录照列。
2. 拒绝的结果被丢掉：主对话只留状态码，后台只进日志，没有地方把它变成列表上的状态（前提 3、4）。
3. 失败提示说错原因：403 是“套餐到期”，提示却说“密钥失效了”，你会去查密钥而不是换模型或续费（前提 3）。
4. 目录只在启动时读一次，Magpie 里新加或拿掉的模型要等重启（前提 1）。

<a id="decision"></a>

## 决定

1. **被拒就记，先看供应商给的错误类型，再看状态码。** 任何一次模型请求（主对话、后台、复查）被供应商拒绝，就按下面的顺序判断原因，记一条“这个模型现在用不了”：模型、哪家（回执头 `x-magpie-provider`，没有就用目录的 `owned_by`）、原因、状态码、供应商原话（最多 400 字，先过现有的密钥遮盖）、发现时间。
   - 错误类型或错误码明说是付费或额度用完的（例如 `billing_error`、`enforced_spend_limit_reached`、`credit_balance_exhausted`），不管状态码是 400、402、403 还是 429，都记成“额度用完”。
   - 没有这种类型时看状态码，按 HTTP 标准的含义：401 密钥不对，402 额度用完，403 拒绝使用，404、410 模型没了。
   - 只剩一种情况看原话：400 而且类型只写 `invalid_request_error` 或没写。这时原话以供应商固定的额度用完那几句开头，才记成“额度用完”。这是核对供应商的固定回执，不是判断你说的话的意思。
   - 其余的 4xx（408、429 除外）先不下结论，马上对同一个模型发一次固定的最小请求：一句固定的短话，不带历史、工具、图片，也不带思考设置。最小请求也被 4xx 拒绝，说明不是那句话的问题，是这个模型对这个账号用不了，记成“拒绝使用”，照写供应商原话；最小请求通过，说明是原来那次请求的写法问题，不记。
   - 408、429、5xx 不记：是一时忙或限流，Magpie 自己会重试和换账号。
2. **同一家一起查，各按各的结果记。** 一个模型因密钥不对、额度用完、拒绝使用被拒，马上对同一家的其余模型各发一次最小请求，每个按自己的回执记，不按“同家必然同命”去猜。
3. **成功一次就恢复。** 任何一次成功的请求，立刻清掉这个模型的记录。
4. **打开选模型页时现查，用着默认模型时顺手查。** App 打开选模型页时，服务器现读 Magpie 目录（本机请求，不花钱），合上第 1 条的记录返回；同时对记着“用不了”的模型各复查一次，同一时间只跑一轮复查。你选的模型用不了、这一轮改用默认模型时，后台也对你选的那个复查一次，通了下一轮就用回。不加定时轮询：没人看页面也没人发消息时，不发复查请求。
5. **新模型不用重启。** 启动时读一次改成每次现读，Magpie 里新出现的模型马上能选，拿掉的马上消失；模型的上下文长度、价格、思考档位都按现读的目录。目录里第一次见到的模型（服务每次启动后算重新见到）照样马上列出，同时在后台发一次第 1 条那个最小请求，被拒就按第 1 条记；每个模型只查这一次，之后按第 3、4 条。
6. **你选的模型用不了时，这一轮自动改用默认模型回答，并照实说。** 默认模型就是配置里的主模型（现在是 `group/himawari-main`），不写死。回答下方一行：“你选的 X 用不了（{供应商}：{原因类别}），这次改用 Y 回答”，带“换模型”。你保存的选择不改，恢复后自动用回。只换到这个已经在用的默认模型，不会另找别的渠道，所以不会多出一处花钱的地方。默认模型记着用不了时，先复查它一次；还是不行才算失败，并直接说“{供应商}说要付费或额度用完，默认模型也用不了”，因为两个模型可能是同一个账号，换了等于没换。
7. **失败提示按真实原因写，并说去哪处理。** 密钥不对写“{供应商}说密钥不对”，额度用完写“{供应商}说要付费或额度用完”，拒绝使用写“{供应商}拒绝使用（常见是套餐到期或没开通）”，模型没了写“{供应商}说这个模型没了”；点开看原话。原话里有网址就给“去处理”链接；额度用完但原话里没有网址，就写“去{供应商}那里充值或调高花费上限，也可以等它发下一期额度”。不再把 401、403 统一说成“密钥失效了”。模型连不上满 5 分钟的那条推送和服务器状态页，原因是额度用完时也照实写，不只写状态码。
8. **选模型页的样子照第 4 版原型。** 推理强度在最上面，只列当前模型真能设的档位；能用的模型按供应商分组、能搜索，点一下就换。用不了的收成一行“暂时用不了 N”，全部能用时没有这一行；点进去一页，按供应商分组写原因，原话里有网址就给“去供应商那里处理”（链接取自原话，不写死某家的网址），没有网址而原因是额度用完就写第 7 条那句。点某个用不了的模型不切换，打开详情页：原话、状态码、发现时间、上次复查时间、“现在再查一次”。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `apps/agent-service/test/model-availability.unit.test.ts`「records an account out of credit that answers 400 and checks the rest of that provider」；`test/integration/device-chat-models.test.ts`「records the refusal with the provider's words, checks the rest of that provider once and lists both as unavailable」；`apps/agent-service/test/model-availability.unit.test.ts`「REVERSE: a model that is gone (404) is recorded alone and the rest of its provider is not checked」 | |
| 2 | 已做 | `apps/agent-service/test/model-availability.unit.test.ts`「checks the rest of a refusing provider once with the smallest request, leaves other providers alone, masks keys and recovers on success」；`apps/agent-service/test/model-availability.unit.test.ts`「REVERSE: a model that is gone (404) is recorded alone and the rest of its provider is not checked」 | |
| 3 | 已做 | `packages/persistence-sqlite/test/model-availability.contract.test.ts`「keeps the first sighting, updates the last check, clears on success and goes with the agent」；`test/integration/judgments.test.ts`「[ADR-0363-D1][ADR-0363-D3] greys the model out when the plan refuses to answer, and brings it back with the next answer」 | |
| 4 | 已做 | `clients/apple/Tests/HimawariManageTests/PersonalStoreTests.swift`「testRecheckReplacesTheListWithTheServersAnswerSoARecoveredModelLeavesTheRefusedGroup」；`apps/agent-service/test/model-fallback.unit.test.ts`「goes back to the chosen model by itself on the turn after its account works again」 | |
| 5 | 已做 | `apps/agent-service/test/production-model-catalog.unit.test.ts`「adds a model Magpie starts listing when the model page opens, and the new model can be used straight away」；`apps/agent-service/test/production-model-catalog.unit.test.ts`「REVERSE: an unchanged list applies nothing, and a list Magpie fails to give keeps the models it had」。按量付费的那几家不再自动查（事故 I-261231-5gct）：`apps/agent-service/test/model-availability.unit.test.ts`「REVERSE: never asks a provider that bills per token on its own, yet greys a model out when the owner's own question is refused」 | |
| 6 | 已做 | `apps/agent-service/test/model-fallback.unit.test.ts`「answers with the default model the first time the chosen model is refused, says so, and on the next turn asks the default model straight away」；`apps/agent-service/test/model-fallback.unit.test.ts`「REVERSE: a working chosen model answers itself with no note and no switch」；`clients/apple/App/UITests/ChatComposerTests.swift`「testARefusedChosenModelSaysThisAnswerUsedTheDefaultAndAWorkingOneSaysNothing」 | |
| 7 | 已做 | `clients/apple/App/UITests/ChatComposerTests.swift`「testARefusedTurnNamesTheProviderAndOpensItsWordsAndAnotherFailureDoesNot」；`clients/apple/App/UITests/ChatComposerTests.swift`「testAUsedUpQuotaSaysSoAndWhereToFixItAndThatTheDefaultModelIsOutToo」；`test/integration/model-route-alert.test.ts`「[ADR-0363-D7] says in the status and the push that the quota is used up when the provider answers 400 for it」 | |
| 8 | 已做 | `clients/apple/App/UITests/SettingsPagesTests.swift`「testRefusedModelsAreOneRowThatOpensTheirReasonAndTheProvidersWords」；`clients/apple/Tests/HimawariCoreTests/UnavailableModelsTests.swift`「refusedModelsAreSplitFromUsableOnesAndGroupedByProviderInListOrder」 | |

<a id="prototype"></a>

## 原型

选模型页：[第 4 版原型](https://claude.ai/artifact/EyUQHC2xW69u4cv86vynoV)，Andy 2026-12-24 21:50 JST 在决策卡（cmsg_01EE1hey9cboYNfwFnBv5dgr9TSBADcGyPWU4w65T45q2i）上选了“同意，照第 4 版做”。单个模型的详情页和聊天里的提示：[12-19 的原型](https://claude.ai/artifact/CFnKULAbVbZWW2gGy3Fw18)。信息架构：入口不变，仍是 Himawari → 模型；“暂时用不了”从这一页推进去，因为你会在选模型的地方找“为什么这个选不了”。

<a id="cost"></a>

## 花多少钱

复查请求只发一句很短的话、`max_tokens` 为 16（`MODEL_CHECK_OUTPUT_TOKENS`；有的供应商不收比 16 小的值，LiteLLM 的健康检查默认也是 16，这一条未逐家核实）。被拒的请求回答里没有用量，按不计费算（上节，未向供应商核实）。成功的请求按目录里最贵的 claude-2 Opus 5.5 标价（输入 4 美元、输出 20 美元每百万 token）算，约 10 个输入 token 加 16 个输出 token，一次约 0.00036 美元；把目录里 51 个模型全查一遍、全部成功，也不到 0.02 美元。第 2 条只在出现新的拒绝时触发，第 4 条只查记着“用不了”的那些；改用默认模型期间每一轮多一次对所选模型的复查，被拒时不计费，通了那次也不到 0.0004 美元。服务每次启动后把目录里的模型各查一次，按 2026-12-24 目录里的 6 个模型算不到 0.003 美元，走 OpenCode Go 套餐时不另外收钱。远低于每个 PR 1 美元、每天 5 美元的预算。

<a id="options"></a>

## 放弃的做法

- 写死“OpenCode Go 到期就灰掉”：只解决这一家这一次，换一家又坏；也违背“不写死”。
- 用 Magpie 的额度接口判断：额度只说用了多少，不说“套餐结束”；生产版本有没有、能不能读也没核实。
- 像 LiteLLM 那样后台每 5 分钟把全目录探一遍：没人看页面时这些请求白发，成功的还要花钱；真实请求和打开页面两处已经够及时。
- 像 Magpie 对 410 那样直接从列表拿掉：你会只看到 DeepSeek 不见了，不知道为什么、该去哪处理。
- 把所有 400 都当成用不了：请求写错也回 400（qwen 那 24 个就是），会把好模型灰掉。所以要用固定的最小请求再问一次。
- 从原话里找“隐私”“训练”这类字眼：供应商换一句话就漏，也违背“理解意思不用词表”。
- 额度用完时自动换到另一家付费渠道：会在你不知道的地方另外花钱。
- 只改失败提示、不改列表：你还是会选中它再失败一次。

<a id="consequences"></a>

## 后果

- 要加一张小表存“用不了”的记录（模型、供应商、原因、状态码、原话、发现时间、上次复查时间），属于数据存储结构改动。
- 主对话的选模型逻辑多一步“选中的用不了就用默认”，属于模型路由改动，要有端到端测试：给一个返回 403 的假供应商，正向是这一轮用默认模型答完并出现说明行，反向是选中的模型正常时不出现说明行、不换模型。
- 额度用完的识别用供应商官方样例回答做检查：正向是额度用完的 400、402、429 被记成额度用完、换到默认模型并写明，反向是写错参数的 400 和普通限流的 429 不记、不换。不拿真账号耗额度，所以“真实额度用完时 Magpie 原样转回这句话”只读过它的源码，没有实测。
- 供应商改掉那几句固定开头又不给错误类型时，会记成“拒绝使用”并照写原话，不再写成“额度用完”。
- 最小请求现在带“关掉思考”，要去掉：关不掉思考的模型可能因为这一项被拒，会误灰。测试要有反向：一个只拒绝长请求的假供应商，最小请求通过，模型不灰。
- 目录改成现读后，模型的绑定不再在启动时冻结，编码时要核对 Pi 的模型绑定和价格表都跟着现读的目录走。
- 供应商原话是英文，界面上的类别用三种语言写，原话照原样放在详情里。
