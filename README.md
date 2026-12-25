# Himawari

Himawari（向日葵）是 Andy 给自己做的个人 AI agent（自己想办法、自己动手把事办完的 AI）：一直在线，长期记得他，会先想到、先准备，花钱、往外发、删外面的东西之前先问他。手机和 Mac 上是同一个 Himawari，跑在他自己租的服务器上。它要做到什么程度，写在[产品愿景](docs/product-vision.md)里：始终朝向你，无所不能。

- [现在能做什么](#features)
- [架构](#architecture)
- [代码结构](#layout)
- [本地开发](#development)
- [上线](#deploy)
- [文档在哪](#docs)

<a id="features"></a>
## 现在能做什么

这里只写已经在 `main` 里的；还没做到的和先后见 [PRD v0.4](docs/prd-v0.4.md)。

**办事**

- **一个主对话**：回答边写边出。一件长活由它自己做到底，中途插话照样先答（[ADR 0369](docs/adr/0369-long-jobs-move-to-one-background-layer-with-the-whole-conversation.md)）；互不相干的几件事可以拆给后台子线程同时办，说停就整棵任务树一起停（[ADR 0320](docs/adr/0320-subthreads-form-a-task-tree-that-stops-together.md)）。
- **自己的电脑和浏览器**：每个用户有一台不能上网的隔离电脑，用来写文件、跑命令；要联网跑的活另开一台新电脑，做完收掉（[ADR 0376](docs/adr/0376-every-job-can-use-a-computer-that-goes-online-and-holds-nothing-private.md)）；还有一台开着浏览器的电脑替你上网办事，手机上能看实时画面、随时接手，也能借用你 Mac 上的 Chrome（[ADR 0330](docs/adr/0330-watch-himawaris-browser-live-and-take-over-when-it-is-stuck.md)）。
- **做一个完整的软件项目**：先给你看开工单，同意后在单独的联网电脑里写，做完由另一个从头开始的代理验收；接上 GitHub 后自己推分支、开 PR、排队合并（[ADR 0366](docs/adr/0366-himawari-builds-whole-projects-on-their-own-computer.md)）。
- **接应用**：Gmail 能读能发；其他应用走远程 MCP（让 AI 调用外部工具的公开协议），填网址就能接（[ADR 0311](docs/adr/0311-connecting-apps-through-remote-mcp.md)）。日历、通讯录、闹钟、健康、位置和家里的设备由 iPhone 执行。
- **自己的邮箱**：能收信、读信；往外发信还没开（[ADR 0382](docs/adr/0382-himawari-has-its-own-mailbox.md)）。
- **自己写技能**：把一类事的做法存成技能，以后照着做；每次改动留一版，能换回、停用、删除（[ADR 0368](docs/adr/0368-himawari-writes-its-own-skills-and-keeps-only-the-ones-that-prove-better.md)）。

**懂你**

- **长期记忆**：主模型自己读写，每条能点回原话、能恢复到旧版本；改了一个事实，由它推出来的跟着改（[ADR 0318](docs/adr/0318-memory-corrections-cascade-and-memory-import.md)）。能从别的 AI 导入记忆。
- **主动**：提醒、定时任务、条件任务（“某人回信了告诉我”），加上 Himawari 给自己定的回顾；没有值得说的就不出声（[ADR 0341](docs/adr/0341-himawari-reviews-your-whole-situation-on-times-she-sets-herself.md)）。

**你做主**

- **先问再做**：有后果的工具调用都走同一个授权出口，由模型之外的程序判断放行、先问还是拒绝（[ADR 0257](docs/adr/0257-consequential-tool-calls-go-through-one-authorization-exit.md)）。密码和密钥放在 iPhone 解锁的保险箱里，永远不给模型（[ADR 0288](docs/adr/0288-passwords-and-keys-live-in-a-vault-the-phone-unlocks.md)）。
- **看得见，退得回**：做过的事列在一处，写明原因，能撤的一点就撤（[ADR 0322](docs/adr/0322-one-list-of-what-himawari-did-and-how-to-undo.md)）。
- **带得走**：App 里一次导出聊天、文件、信、记忆和规则，密码和密钥不在里面（[ADR 0375](docs/adr/0375-take-everything-with-you-and-delete-chats-or-the-whole-account.md)）；别的 agent 经 MCP 入口读写 Himawari 的记忆（[ADR 0307](docs/adr/0307-external-agents-and-the-memory-hub.md)）。

<a id="architecture"></a>
## 架构

```mermaid
flowchart TD
  apps["iPhone App、Mac App"] -->|设备接口，每个请求带设备签名| service
  agents["别的 agent"] -->|MCP，OAuth 登录| service
  service["Agent 服务：主对话、收件箱、授权、记忆、主动"]
  service --> db[("SQLite：唯一的产品数据库")]
  service -->|模型请求| magpie["Magpie：本机的模型路由"]
  magpie --> models["已付费套餐里的模型"]
  service -->|编码工具、浏览器| computers["每人自己的电脑：gVisor 隔离的容器"]
  service -->|MCP 或官方接口| external["Gmail、GitHub 等应用"]
```

几条贯穿全局的决定：

- **产品状态以 SQLite 为准**，Agent 框架 Pi 的会话只是运行时的投影（[ADR 0296](docs/adr/0296-foundational-architecture-principles.md)）；数据每小时加密备份到机外（[备份手册](docs/runbooks/production-offsite-backup-runbook.md)）。
- **所有新事情走同一个收件箱**：你的消息、提醒、新邮件、子线程的结果都先进来，由主对话处理（[ADR 0285](docs/adr/0285-one-main-thread-subthreads-and-one-inbox.md)）。
- **发给模型的内容只追加**：固定的在前、每轮会变的在最后，让模型服务商的 KV 缓存（开头相同的部分不重算）命中（[ADR 0303](docs/adr/0303-what-the-model-is-sent.md)、[KV 缓存规范](docs/kv-cache-guide.md)）。
- **理解意思交给模型**，程序只校验格式、出处、额度，不用关键词表猜（[ADR 0249](docs/adr/0249-the-model-judges-meaning-where-word-lists-guessed-it.md)）。

进程、数据位置和一条消息怎样走完，见[架构 v0.2](docs/architecture-v0.2.md)。

<a id="layout"></a>
## 代码结构

TypeScript monorepo（npm workspaces），Node.js `>=22.22.3`，Agent 循环用 Pi（`@earendil-works/pi-coding-agent`）`1.11.0`。

| 目录 | 放什么 |
| --- | --- |
| `apps/agent-service` | 主服务：对话调度、工具、收件箱、记忆、推送，把各个包组装起来 |
| `apps/execution-worker` | 和主服务一起启动的独立进程，只剩启动握手，不执行任何工具 |
| `apps/admin-cli` | 服务器上的 `himawari` 管理命令：建库和升级、备份恢复、诊断 |
| `packages/domain` | 领域对象和必须始终成立的规则 |
| `packages/application` | 产品的接口定义和应用服务，不碰数据库和 Node.js |
| `packages/runtime-pi` | 对接 Pi 的适配层，全仓只有这里直接用 Pi |
| `packages/prompt-catalog` | 发给模型的固定文字 |
| `packages/memory-engine` | 自研记忆引擎：向量、全文、实体三路检索，合并排序 |
| `packages/persistence-sqlite` | SQLite 存储、迁移、导出 |
| `packages/platform-node` | HTTP 和设备接口、配置、联网搜索、Gmail |
| `packages/runtime-sandbox` | 每人一台电脑的管理程序、电脑镜像和网络出口 |
| `packages/sensitive-capture` | 识别并遮盖密码、密钥 |
| `packages/calibration` | 判断门槛的统计 |
| `packages/gateway-contracts`、`packages/execution-contracts` | 客户端协议和执行进程协议 |
| `packages/testing` | 测试用的参考实现 |
| `clients/apple` | iPhone 和 Mac 的原生 App（SwiftUI），见[它的说明](clients/apple/README.md) |
| `clients/chrome-extension` | 让 Himawari 借用你 Mac 上 Chrome 的扩展 |
| `evals` | 真模型评测的题集 |
| `test` | 集成测试和脚本测试 |
| `scripts` | 检查、CI、评测、上线和运维脚本 |

包之间允许的依赖方向由 `npm run check:boundaries` 检查。

<a id="development"></a>
## 本地开发

```bash
npm ci
npm run build          # 构建全部包和上线用的产物
npm run check          # 格式、类型和仓库检查
npm test               # 服务端测试
npm run test:tooling   # 脚本和 CI 工具的测试
```

只跑一类用 `npm run test:unit`、`npm run test:contracts` 或 `npm run test:integration`。这些测试不调用付费模型，也不用真实账号。App 用 Xcode 构建，不带界面的 `HimawariCore` 在 Linux 上也能测，做法见 [clients/apple/README.md](clients/apple/README.md)。

<a id="deploy"></a>
## 上线

合进 `main` 就自动上线到一台 Linux 服务器，失败自动退回上一版（[ADR 0293](docs/adr/0293-how-production-deploys-work.md)）。PR 通过 CI 后由合并队列在最新 `main` 上重测再合并（[ADR 0292](docs/adr/0292-how-ci-runs-now.md)）。装一台新服务器见[安装与启停手册](docs/runbooks/install-start-stop-runbook.md)。

<a id="docs"></a>
## 文档在哪

- [产品愿景](docs/product-vision.md)：最高层的产品原则；[PRD v0.4](docs/prd-v0.4.md)：这一版做什么、不做什么。
- [架构 v0.2](docs/architecture-v0.2.md)：现在是怎样搭起来的；`docs/adr/`：重要决定和理由（ADR，架构决策记录），只留现行有效的。
- [工程案例库](docs/engineering-casebook.md)：做这个项目时遇到的难题、根因和取舍。
- `docs/runbooks/`：运维操作手册；[词表](docs/glossary.md)：统一用的名字。
- [AGENTS.md](AGENTS.md)：给编码代理的规则。
