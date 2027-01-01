---
status: active
document_type: architecture
version: "0.2"
supersedes: ""
superseded_by: ""
date: "2026-12-17"
covers: "package.json, scripts/boundary-policy.mjs, scripts/check-boundaries.mjs, scripts/delivery-mode/packet-template/systemd/pair-supervisor.mjs, apps/agent-service/src/production-http-composition.ts, apps/agent-service/src/service-main.ts, apps/agent-service/src/production-run-composition.ts, packages/runtime-pi/src/pi-round.ts, packages/runtime-pi/src/model-ask.ts, apps/agent-service/src/production-computer-tools.ts, apps/agent-service/src/production-browser-tools.ts, apps/agent-service/src/production-model-connections.ts, apps/admin-cli/src/index.ts, packages/platform-node/src/device-api-routes.ts, packages/runtime-pi/package.json, packages/runtime-sandbox/src/user-computer/manager.ts, clients/apple/Package.swift, clients/chrome-extension/manifest.json"
verified_at: "a0f2206a344b39eaf527a74fef8720def92a5d8a"
---

# Himawari Agent 架构 v0.2

本文只写 Himawari 现在是怎样搭起来的：有哪些程序、代码怎样分包、数据放在哪里、一条消息怎样走完。为什么这样做写在各份 ADR（架构决定记录）里，本文末尾按主题列出；产品要做什么以[产品愿景](product-vision.md)为准。本文取代 v0.1：v0.1 写于 2026-08，里面的 Mem0、OpenRouter、退租机器和已删规格都已不是现状，旧文见[删除前的版本](https://github.com/sixianli/himawari-agent/blob/7c8521fe5f55e7dd57c5bd52badd16eef647502e/docs/architecture-v0.1.md)。

<a id="contents"></a>

## 阅读导航

- [现在的系统](#current-system)
- [分包和依赖方向](#boundaries)
- [数据放在哪里](#data-model)
- [主要流程](#main-flows)
- [正在变的部分](#in-progress)
- [相关决定](#decision-links)

<a id="current-system"></a>

## 现在的系统

- **一个服务器，几种客户端。** 大脑只在服务器上：记忆、规则、决策记录、调用模型都在服务器做。iPhone 和 Mac 的原生 App（代码在 `clients/apple/`，Swift 包只声明 iOS 和 macOS 两个平台；Apple Watch 已暂停，没有手表目标）负责采集、显示和执行，经设备接口 `/api/device/v1/` 连服务器（[ADR 0229](adr/0229-native-apple-clients-and-device-api.md)）。每个设备请求都带设备签名，App 用通行密钥登录（[ADR 0309](adr/0309-apps-sign-in-with-passkeys-and-the-web-is-removed.md)）。
- **gateway v2 没有自己的网址。** 读写设置、同意卡片这类命令和查询用 gateway v2 的消息格式（`packages/application/src/services/agent-gateway-v2-service.ts`），装在设备接口的 `/api/device/v1/gateway` 里传。网页时代的 `/api/gateway/v1`、`/api/gateway/v2` 等独立地址已删，`packages/platform-node/test/http-gateway-server.contract.test.ts` 要求它们返回 404。
- **Mac 上的 Chrome 扩展。** `clients/chrome-extension/` 让 Himawari 借用主人 Mac 上的 Chrome 办事：Mac App 兼当扩展的本机程序，扩展连着时浏览器工具整轮走主人的 Chrome（[ADR 0330](adr/0330-watch-himawaris-browser-live-and-take-over-when-it-is-stuck.md)）。
- **外部 agent。** 别的 agent 经 MCP（模型上下文协议）入口 `/api/mcp/v1` 读记忆、提议记忆和规则，授权走 `/api/mcp-auth/v1` 的 OAuth（[ADR 0307](adr/0307-external-agents-and-the-memory-hub.md)）。
- **生产机。** 一台 Oracle 东京的 ARM 机（linux-arm64）。服务 `himawari-prod.service` 运行成对启动程序 `pair-supervisor.mjs`，它看版本目录里有哪些程序就拉起哪些，任一个退出就一起重启：
  - Agent 服务（`apps/agent-service`）：HTTP 网关、模型循环、授权、记忆、收件箱、提醒和系统主动提醒，以及对 SQLite 的全部写入。

  同一台机上还有：模型路由 `magpie.service`；以 root 运行的电脑宿主服务 `himawari-computers.service`（管理每人一台电脑）；每小时备份、心跳、每日 TestFlight 触发等 systemd 定时器。
- **每人一台电脑。** 每个用户一个长期 Docker 容器，用 gVisor（`runsc`，给容器一个用户态内核）隔离，带自己的磁盘和出口代理（`packages/runtime-sandbox/src/user-computer/`）。七个编码工具在主人自己的电脑里跑（`apps/agent-service/src/production-computer-tools.ts`）；浏览器在同一套机制的第二台“浏览器电脑”里跑 Chromium，手机能看实时画面、卡住时主人接手（`apps/agent-service/src/production-browser-tools.ts`，[ADR 0298 的“每人一台电脑”](adr/0298-where-tools-run.md#user-computers)、[ADR 0330](adr/0330-watch-himawaris-browser-live-and-take-over-when-it-is-stuck.md)）。
- **管理命令。** `apps/admin-cli` 编出 `himawari` 命令，做初始化、数据库升级（`himawari db migrate`）、同机恢复点（`himawari backup create/verify/restore`）、账号和沙箱预约处置、推送告警等离线管理。
- **模型。** 模型循环和工具定义用 Pi（`@earendil-works/pi-coding-agent` 与 `@earendil-works/pi-ai`，版本固定在 `packages/runtime-pi/package.json`）。生产的主模型配置成 `provider: "magpie"`，请求发给本机的模型路由程序 Magpie，由它按路由组把请求交给 Andy 已付费套餐里的模型（[ADR 0297](adr/0297-how-model-calls-work.md)）。Magpie 模型目录里原生接口是 `/v1/messages` 的模型（例如 Claude），按 Anthropic Messages 接口发，主对话缓存留 1 小时（`apps/agent-service/src/production-model-connections.ts`，[ADR 0339](adr/0339-the-main-thread-keeps-its-prompt-cache-warm-and-sent-history-stays-put.md)）。怎样在 Pi 上开发见 [Pi 二次开发规范](pi-development-guide.md)。
- **接应用。** 通用做法是远程 MCP 加 OAuth，填网址就能接（[ADR 0311](adr/0311-connecting-apps-through-remote-mcp.md)、[ADR 0312](adr/0312-add-any-mcp-app-by-url.md)）。Gmail 是例外：用 Google OAuth 授权后直连 Gmail API 读信和发信（`packages/platform-node/src/gmail-source.ts`）；授权后只会试连一次 Google 官方的 Gmail MCP、写一条日志，不用它干活。
- **推送。** 推送排队、开关和免打扰判断在 `apps/agent-service/src/production-push-outbox.ts`，发给 iPhone 和 Mac 走苹果推送 APNs（`apps/agent-service/src/production-apple-push.ts`）。名字里的“web push”是网页时代留下的：浏览器推送已删，待发的推送只在登记了能收提醒的 iPhone 时发出，没有就留在队列里等登记。每条推送都带一个落点（`packages/application/src/ports/push-landing.ts`），点开就到能看到那件事的地方；服务器、备份、出包这类系统提醒没有自己的页面，由 `apps/agent-service/src/production-owner-notices.ts` 在主对话留一行同样的话，落点就是那一行。
- **上线。** 合进 `main` 后由 GitHub 工作流出包、上线，失败自动退回上一版（[ADR 0293](adr/0293-how-production-deploys-work.md)）；CI 跑在 GitHub 的免费托管机器上（[ADR 0292](adr/0292-how-ci-runs-now.md)）。PR 加 `merge-queue` 标签后由合并队列合并。安装和启停见[生产机安装与启停 Runbook](runbooks/install-start-stop-runbook.md)，备份见[机外备份 Runbook](runbooks/production-offsite-backup-runbook.md)。
- **工具链。** Node.js `>=22.22.3`、npm `11.8.0`、TypeScript `5.9.3`（只用能直接擦除的语法）、Biome `2.3.5`、Vitest `4.1.9`，都写在根目录 `package.json`。

[返回目录](#contents)

<a id="boundaries"></a>

## 分包和依赖方向

仓库是 npm 工作区单仓：`apps/` 下 3 个可部署入口，`packages/` 下 13 个包。允许的内部依赖由 `scripts/boundary-policy.mjs` 定义，`scripts/check-boundaries.mjs` 在 `npm run check` 里检查方向、循环、未声明依赖和越界的相对导入。现行方向（省略 `@himawari-agent/` 前缀）：

```text
domain、calibration、prompt-catalog、sensitive-capture、gateway-contracts、execution-contracts → 不依赖内部包
application        → domain、gateway-contracts、execution-contracts、sensitive-capture、calibration、prompt-catalog
runtime-pi         → application、sensitive-capture、prompt-catalog
memory-engine      → application、domain、sensitive-capture、prompt-catalog
persistence-sqlite → application、domain、calibration、gateway-contracts
platform-node      → application、domain、gateway-contracts、execution-contracts、sensitive-capture、prompt-catalog
runtime-sandbox    → execution-contracts
testing            → application、domain、gateway-contracts
agent-service      → 组装上面大多数包
admin-cli          → application、persistence-sqlite、platform-node
```

几条额外限制，同样由 `scripts/check-boundaries.mjs` 拦：`@earendil-works/pi-*` 只能出现在 `packages/runtime-pi`；`domain`、各 contracts 包和 `application` 不能导入 `node:` 模块。

各包做什么：

| 包 | 做什么 |
| --- | --- |
| `domain` | 身份、所有权、Run 状态机等纯规则，不碰数据库和 Node |
| `gateway-contracts` | 客户端和服务器之间的命令、查询、事件格式 |
| `execution-contracts` | 电脑里执行程序的输入格式 |
| `application` | 产品的端口（接口）和应用服务：上下文形成、授权、收件箱、记忆读写等 |
| `persistence-sqlite` | SQLite 上的全部存储、迁移、恢复点、导出 |
| `memory-engine` | 自研记忆引擎：写入校验、检索、整理 |
| `runtime-pi` | Pi 适配器：把产品状态拼成模型请求，把 Pi 事件映射回产品记录 |
| `runtime-sandbox` | 每人一台电脑：开关机、磁盘、出口代理、在电脑里执行命令 |
| `platform-node` | HTTP 网关、设备接口、严格配置读取、网页搜索和读取、Gmail |
| `prompt-catalog` | 发给模型的固定文案和提示清单 |
| `sensitive-capture` | 密钥识别和遮盖 |
| `calibration` | 判断门槛和校准 |
| `testing` | 测试用的参考实现 |

改这几样东西时先看哪些文件（一个函数最多 200 行，`scripts/check-function-length.mjs` 拦新写的长函数，也拦旧的长函数再变长）：

| 要改的事 | 入口 | 分出去的文件 |
| --- | --- | --- |
| 服务启动：按什么先后开哪些功能 | `apps/agent-service/src/service-main.ts` 的 `startTenantRuntime` | 每一步一个 `tenant-` 开头的文件 |
| 网络接口的组装 | `apps/agent-service/src/production-http-composition.ts` | `http-` 开头的文件 |
| 一轮运行的组装：准备资料、派工、起标题、后台记忆 | `apps/agent-service/src/production-run-composition.ts` | `run-` 开头的文件 |
| 手机和 Mac 调的接口 | `packages/platform-node/src/device-api-routes.ts` | `packages/platform-node/src/device-api/`，一类接口一个文件 |
| 模型的一轮运行 | `packages/runtime-pi/src/pi-runtime-adapter.ts` | 整轮在 `packages/runtime-pi/src/pi-round.ts`，一次提问在 `packages/runtime-pi/src/model-ask.ts` |

[返回目录](#contents)

<a id="data-model"></a>

## 数据放在哪里

- **SQLite 是唯一的权威数据库**（[ADR 0296](adr/0296-foundational-architecture-principles.md) 决定第 6 条）。文件是 `<stateRoot>/data/product.sqlite`，`stateRoot` 写在 `/etc/himawari/config.json`，生产是 `/var/lib/himawari/state`。对话、消息、Run、授权、记忆、决策记录、收件箱事件都在这里；一个写连接加一个只读连接（[ADR 0306](adr/0306-database-access-and-concurrent-conversations.md)）。迁移的编号和合并规则见 [ADR 0265](adr/0265-migrations-get-unique-ids-and-merge-in-any-order.md)；对话记录只追加，运行日志会过期（[ADR 0329](adr/0329-one-append-only-conversation-record-and-run-logs-expire.md)）。
- **正文加密存放。** 消息正文、附件等放在受保护的 Payload 里，附件密文在 `<stateRoot>/data/payload-ciphertext/`；数据库里只存引用。
- **密钥** 在 `<stateRoot>/secrets/`，不进同机恢复点，也不写进日志；机外备份会带上它（加密后上传）。
- **记忆** 全部在主库里，检索索引是派生数据，可以重建；检索把向量（`sqlite-vec`）、全文和实体三路结果合并排序；嵌入默认用本机模型，不出机器（[ADR 0300](adr/0300-how-memory-works-now.md)、[ADR 0286](adr/0286-the-main-model-reads-and-writes-memory-itself.md)）。改一条记忆时顺着推出来的记忆一起改（[ADR 0318](adr/0318-memory-corrections-cascade-and-memory-import.md)）。
- **每人一台电脑的文件** 在电脑自己的磁盘文件里，不在主库，也不在备份里。
- **备份** 两层：同机恢复点在 `<stateRoot>/recovery-points/`；机外备份每小时用 `sqlite3_rsync` 增量更新一份本机副本，再由 restic 加密、只上传变了的数据块到 Oracle 对象存储（[机外备份 Runbook](runbooks/production-offsite-backup-runbook.md)）。

[返回目录](#contents)

<a id="main-flows"></a>

## 主要流程

1. **主人发一句话。** App 经设备接口把消息交给 Agent 服务；服务把消息、触发记录写进收件箱（[ADR 0285](adr/0285-one-main-thread-subthreads-and-one-inbox.md)），调度器取出后开一次 Run。同时执行的对话数由配置 `totalRuns` 定。提醒、计时器、条件任务、子任务回报、新邮件、感知、同意答复也都先写进这个收件箱。
2. **拼上下文、调模型。** 固定内容在前、本轮会变的内容在后，按“只追加”规则拼请求（[ADR 0303](adr/0303-what-the-model-is-sent.md)、[KV 缓存规范](kv-cache-guide.md)）；经 Pi 发给 Magpie。主模型自己用记忆工具读写记忆。
3. **拆子任务。** 主对话可以开子任务，子任务还能再开；层数默认 3，设置里可改 2 到 10；停一个，它下面整棵树一起停（[ADR 0320](adr/0320-subthreads-form-a-task-tree-that-stops-together.md)）。要做一个能用的程序时，子任务在自己的一台联网电脑（项目电脑）里由完整的官方 Pi（编程代理）一直做到完：服务只负责派活、插话、叫停、收过程和按线记账，服务换版本时它不停；模型请求从电脑出口转回服务，在那里换上真钥匙。
4. **调工具。** 每次工具调用先由模型之外的授权判为 `ALLOW`、`ASK` 或 `DENY`（[ADR 0299](adr/0299-tool-calls-and-command-lifecycle.md)）。要问主人的，Run 停在 `awaiting_approval`，App 上出同意卡片；放行的，编码工具和浏览器交给主人自己的电脑（[ADR 0298](adr/0298-where-tools-run.md)）。效果没确认的外部动作只对账，不自动重做。
5. **回答和推送。** 回答流式写回对话，App 不在前台时经 APNs 推送；后台子线程、提醒和系统主动提醒也走同一个收件箱，由主模型决定要不要开口。
6. **外部 agent。** 别的 agent 经 `/api/mcp/v1` 搜记忆、提议记忆或规则；接入由主人建，写入同样经过校验（[ADR 0307](adr/0307-external-agents-and-the-memory-hub.md)）。

[返回目录](#contents)

<a id="in-progress"></a>

## 正在变的部分

这些设计已经定了，代码还在写，以对应 ADR 为准：

- 密码和密钥放进手机解锁的保险箱（[ADR 0288](adr/0288-passwords-and-keys-live-in-a-vault-the-phone-unlocks.md)）。
- 主对话的提示缓存保活和压缩改法（[ADR 0339](adr/0339-the-main-thread-keeps-its-prompt-cache-warm-and-sent-history-stays-put.md)），旧对话在你歇下来时才整理（[ADR 0387](adr/0387-the-main-thread-compacts-while-you-are-away-and-not-while-you-wait.md)）。
- 苹果客户端各自发挥设备长处（[ADR 0247](adr/0247-apple-clients-are-fully-native-with-a-capability-table.md)、[ADR 0258](adr/0258-each-apple-device-plays-to-its-strength.md)），感知记录见 [ADR 0230](adr/0230-perception-records-and-memories-inferred-from-perception.md)。

[返回目录](#contents)

<a id="decision-links"></a>

## 相关决定

- 基础原则：[ADR 0296](adr/0296-foundational-architecture-principles.md)
- 在 Pi 上开发：[ADR 0294](adr/0294-building-on-pi.md)
- 模型调用：[ADR 0297](adr/0297-how-model-calls-work.md)；发给模型的内容：[ADR 0303](adr/0303-what-the-model-is-sent.md)；提示缓存：[ADR 0339](adr/0339-the-main-thread-keeps-its-prompt-cache-warm-and-sent-history-stays-put.md)
- 工具在哪跑：[ADR 0298](adr/0298-where-tools-run.md)；工具调用和命令生命周期：[ADR 0299](adr/0299-tool-calls-and-command-lifecycle.md)；浏览器实时画面和接手：[ADR 0330](adr/0330-watch-himawaris-browser-live-and-take-over-when-it-is-stuck.md)
- 主对话、子线程和收件箱：[ADR 0285](adr/0285-one-main-thread-subthreads-and-one-inbox.md)；子任务树：[ADR 0320](adr/0320-subthreads-form-a-task-tree-that-stops-together.md)
- 记忆：[ADR 0300](adr/0300-how-memory-works-now.md)、[ADR 0286](adr/0286-the-main-model-reads-and-writes-memory-itself.md)、[ADR 0318](adr/0318-memory-corrections-cascade-and-memory-import.md)
- 规则手册：[ADR 0301](adr/0301-the-owners-rule-book.md)；决策记录和校准：[ADR 0302](adr/0302-decision-records-and-calibration.md)
- 数据库读写和并发：[ADR 0306](adr/0306-database-access-and-concurrent-conversations.md)；导出：[ADR 0304](adr/0304-data-and-chat-export.md)；密钥识别：[ADR 0305](adr/0305-recognizing-and-masking-secrets.md)
- 外部 agent：[ADR 0307](adr/0307-external-agents-and-the-memory-hub.md)；接应用：[ADR 0311](adr/0311-connecting-apps-through-remote-mcp.md)、[ADR 0312](adr/0312-add-any-mcp-app-by-url.md)
- 客户端：[ADR 0229](adr/0229-native-apple-clients-and-device-api.md)、[ADR 0309](adr/0309-apps-sign-in-with-passkeys-and-the-web-is-removed.md)
- CI 和上线：[ADR 0292](adr/0292-how-ci-runs-now.md)、[ADR 0293](adr/0293-how-production-deploys-work.md)
