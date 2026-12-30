---
status: active
document_type: adr
decision_status: accepted
approved_version: "a5da2c50f4e3"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrSJvjKM8FtqUsmjbT3dB9fS"
approved_at: "2026-12-30T12:26:55Z"
approved_choice: "改成插座"
implementation: implemented
supersedes: ""
superseded_by: ""
amends: ""
date: "2026-12-30"
covers: "packages/runtime-pi/src/model-gateway.ts, packages/runtime-pi/src/configured-model-binding.ts, packages/runtime-pi/src/provider-response-observation.ts, apps/agent-service/src/production-model-connections.ts, apps/agent-service/src/plan-usage-brake.ts, apps/agent-service/src/production-speech.ts"
verified_at: 9979aaa10acd4d58d5a749c284a4ae3a691bdb9e
---

# ADR 0431：模型走哪条路只是一项配置，Himawari 不绑定 Magpie

<a id="ask"></a>

## 要定什么

给 Andy 看的一页图：<https://claude.ai/artifact/6xrvCvaErf4KxQuHERcqbK>。

**同意把“经 Magpie”改成一项可换的配置：一个地址加一把钥匙。** Magpie 是生产机上的模型中转站，Himawari 的聊天和判断现在都经过它。改完以后，换成别的中转站，或者直连 OpenCode Go（现在付费的模型套餐），只改配置，不改代码。日常仍用 Magpie。

起因是 Andy 2026-12-30 的话：“我们的 Himava 里不能强绑定 MacPad……它毕竟只是一个……中转站”（语音转写，MacPad 理解成 Magpie）。

```mermaid
flowchart LR
  H["Himawari"] --> P["模型连接：地址加钥匙"]
  P --> M["Magpie，现在用"]
  P --> D["直连 OpenCode Go"]
  P --> O["别的中转站"]
```

<a id="answers"></a>

## 两个问题的回答

- **别人怎么做。** 我们用的开源 Agent 框架 Pi 就是这样：接一个兼容接口，只在配置里写地址和钥匙。原话是 “Use `models.json` when an endpoint speaks an API Pi already supports. This includes most Ollama, LM Studio, vLLM, SGLang, and proxy deployments.”（<https://docs.earendil.com/pi/latest/models>，本仓库装的那一版在 `node_modules/@earendil-works/pi-coding-agent/docs/models.md`）。ChatGPT 和 Claude 的 App 只用自家模型，没有可比的做法。
- **根因还是表面。** 根因。聊天走的已经是标准接口，绑死的是外面一圈：配置只认 `magpie` 这个名字、只许填本机地址，另有几样信息只会问 Magpie 要。

<a id="where-bound"></a>

## 现在哪里只认 Magpie

| 地方 | 现在 | 改后 |
| --- | --- | --- |
| 配置：`packages/platform-node/src/strict-configuration.ts`、`packages/runtime-pi/src/configured-model-binding.ts` | 供应商只许写 `magpie`，地址只许是本机 | 写连接的名字、地址、钥匙；外网地址必须是 https |
| 有哪些型号、长度上限、单价：`apps/agent-service/src/production-model-connections.ts` | 读 Magpie 自己加的字段 | 连接给了就用；没给用 Pi 自带的目录；都没有就不列 |
| 实际是谁答的，记账用：`packages/runtime-pi/src/provider-response-observation.ts` | 读 Magpie 的回包头 | 有就用；没有就按请求的型号记 |
| 套餐用了多少，省着用的刹车：`apps/agent-service/src/plan-usage-brake.ts` | 只问 Magpie | 每种连接各自的读法；读不到照现在的规矩当作要省着用 |
| 判断模型 Jev | 经 Magpie 的转发入口 | 用 Pi 自带的同一种接口，地址从连接里取 |
| 念出声音：`apps/agent-service/src/production-speech.ts` | 经 Magpie 的转发入口 | 单独写声音服务的地址和钥匙，也可以继续经 Magpie |
| 运维动作：`scripts/operations/production-ops.sh` | 几个动作直接调 Magpie 的命令 | 留着，只在用 Magpie 时有意义 |

<a id="premises"></a>

## 前提

1. 聊天已经走标准接口，不是 Magpie 专有的。`packages/runtime-pi/src/configured-model-binding.ts` 注册的是 `openai-completions` 和 `anthropic-messages`。读过代码。
2. 配置现在写死了名字。同一个文件：`export type ConfiguredPiModelProvider = "magpie";`。读过代码。
3. Pi 自带直连 OpenCode Go，聊天和判断都有。`node_modules/@earendil-works/pi-ai/dist/providers/opencode-go.js`：“OpenCode Go serves TypeSafe's System One protocol at /inference/go/systemone/v1/systemone.”。读过代码，没有真的发过请求，第 3 步会试。
4. 声音服务不经 Magpie 也能直接用。阿里云官方文档 <https://www.alibabacloud.com/help/en/model-studio/qwen-tts-api> 给出同一个路径 `/api/v1/services/aigc/multimodal-generation/generation`，用 `Authorization: Bearer` 带钥匙，用 `X-DashScope-SSE: enable` 边生成边传。只读了文档，没有拿真钥匙试过。

<a id="decision"></a>

## 决定

1. **配置里只有“连接”：名字、地址、钥匙、接口种类。** 代码不按供应商名字分支。
2. **必需的只有两样：能列出型号，能收发标准接口。** 用量、单价、谁答的都是可有可无；没有时界面不显示，不猜。
3. **主对话、判断、声音各自指定用哪个连接，可以不同。**
4. **现在的连接继续叫 `magpie`。** 你选过的型号、聊天记录和账都不用搬。
5. **密钥遮盖在发出去之前做，换哪条路都一样。** 直连外网的新地址也要过这道检查。
6. **换连接只在你改配置时发生，不自动换。**
7. **真的换过一次才算做完。** 直连 OpenCode Go 聊一句、判断一次、读一次用量，再切回 Magpie。

<a id="steps"></a>

## 分几步

1. 把 Magpie 的专有读法收进一个文件，别处只认“连接”。行为不变。
2. 配置放开：名字、https 地址、每种用途各选连接。
3. 照决定 7 真的换一次。只发几句很短的请求，用的是现有套餐，不另花钱。

<a id="cost"></a>

## 会失去什么

直连时没有 Magpie 的管理页和路由组（一家不行自动换另一家）。所以日常仍用 Magpie，直连是随时能走的另一条路。

<a id="options"></a>

## 放弃的做法

- **现在就去掉 Magpie：** 会失去管理页和自动换路，也没有必要。
- **自己写一层通用网关：** Pi 已经有了。
- **只把代码里的名字改掉：** 地址和专有读法还是绑着，换不了。

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `packages/platform-node/test/startup-configuration.unit.test.ts`「[ADR-0431] takes any connection by name, address and key, and one main model for each」 |  |
| 2 | 已做 | `packages/runtime-pi/test/model-connections.unit.test.ts`「reads the models and the three usage limits OpenCode Go reports itself, and claims neither usage nor a voice for a plain service」；`apps/agent-service/test/production-model-connections.unit.test.ts`「[ADR-0414] 带着聊天那把钥匙读 Magpie 留着的额度；反向：连接读不出用量就不读，读不到就报错，不当成还有额度」 |  |
| 3 | 已做 | `packages/runtime-pi/test/model-connections.unit.test.ts`「finds a judgment model through the connection its name starts with; reverse: an unknown connection is refused」；`packages/platform-node/test/startup-configuration.unit.test.ts`「[ADR-0431] takes a voice service by its own address and key, without Magpie」 |  |
| 4 | 已做 | `packages/platform-node/test/startup-configuration.unit.test.ts`「accepts a Magpie primary on a loopback address」 |  |
| 5 | 已做 | `packages/runtime-pi/test/model-connections.unit.test.ts`「reaches each connection at its own address with its own key, masks a pasted token on both, and counts an answer without a named answerer as the model asked for」 |  |
| 6 | 已做 | `packages/runtime-pi/test/model-connections.unit.test.ts`「keeps its connections when the model list is read again; only the configuration changes them」 |  |
| 7 | 已做 | `test/tooling/production-ops.test.mjs`「[ADR-0431] tries production without Magpie, then as it is, and leaves neither the key nor a changed service behind」；2026-12-31 02:35（日本时间）在生产机上用生产版本跑过（运行 52803579355）：直连 OpenCode Go 列型号、聊一句、判断一次、读一次用量都通，再按现配置走 Magpie 也都通。用的是另起的一次试跑，正在服务的那一份没有切换 |  |
