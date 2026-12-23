---
status: active
document_type: adr
decision_status: accepted
approved_version: "fc17eab09cca"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgr5Hx9o9vxEb9rNdHGE13uS5"
approved_at: "2026-12-17T11:40:37Z"
approved_choice: "同意第二版"
implementation: in_progress
supersedes: ""
superseded_by: ""
amends: "docs/adr/0327-a-developer-entry-in-the-apps-for-the-operator.md, docs/adr/0335-time-follows-the-zone-of-the-device-in-your-hand.md"
date: "2026-12-17"
covers: "apps/agent-service/src/service-main.ts, apps/agent-service/src/production-http-composition.ts, packages/application/src/ports/configuration.ts, packages/persistence-sqlite/src/product-state-repository.ts, scripts/delivery-mode/instances/**"
verified_at: 021afd1ee
---

# ADR 0348：很多人用的时候，大家共用一份服务，每人仍是自己的 SQLite 库

<a id="contents"></a>

## 阅读导航

- [两个问题的回答](#answers)
- [前提和来源](#premises)
- [背景](#context)
- [决定](#decision)
- [实现对照](#implementation-map)
- [放弃的做法](#rejected)
- [后果](#consequences)

<a id="answers"></a>

## 两个问题的回答

1. **ChatGPT、Claude 这类产品怎么做，用户看到什么。** 它们是“很多人共用一套服务”，每个人的数据按人分开存：OpenAI 写明，能按用户拆开的写多的数据已经在挪到分片存储，新功能默认不进共用的 PostgreSQL（前提 6）。和我们最像的是 Cloudflare Durable Objects：一套共用的运行环境，每个用户或文档自带一个 SQLite 库，靠“多开”而不是“做大”来扩容（前提 5）。用户看到的只是一个 App、一个地址，登录后只看得到自己的东西，不知道后面怎么分。
2. **根因还是表面。** 这是根上的选择：决定“一台机器能装下多少人”和“隔离靠什么保证”，不是修某个慢的地方。数据库本身不是瓶颈（前提 3），所以不换数据库。

<a id="premises"></a>

## 前提和来源

1. 现在一份实例只服务一个主人：`packages/application/src/ports/configuration.ts` 的配置只有一个 `ownerId`；ADR 0327 第 46 行原话“一份实例只服务一个主人”；`scripts/delivery-mode/instances/` 下只有 `andy-production.json`。代码里按配置取主人的地方有 36 个文件、269 处（`git grep "configuration.ownerId"`，main 021afd1ee）。
2. 每份实例是一个 systemd 服务，里面三个 Node 进程：`pair-supervisor.mjs` 第 112–113 行起 `worker`（himawari-execution-worker）和 `agent`（himawari-agent-service）。每份各自加载一份本地向量模型 `jina-embeddings-v5-text-small-retrieval-int8`（生产 diagnose 的 `OPS_MODEL_DESCRIPTORS`）。
3. 生产读数（运维 diagnose 运行 50023609775，2026-12-17 09:44 UTC）：`himawari-prod.service` 的 `MemoryCurrent=1738444800`（约 1.7 GB，含可回收的文件缓存），机器 `memory_available_mb=21296`；最近 3 小时没有一次数据库操作超过 0.5 秒（日志里没有 `sqlite.slow_operation`）。其中多少是真正占住的，2026-12-23 22:09 JST 量过（运维 diagnose 运行 51340016666，版本 b6fa2255f，上线约 11 分钟后）：`MemoryCurrent` 2229 MB，里面进程自己占住、不能回收的 1555 MB，可回收的文件缓存 652 MB，内核 20 MB；机器还剩 21216 MB 可用。四个进程各占（常驻内存，含共用的代码页）：看门的 `pair-supervisor` 53 MB，执行进程和服务进程 139 MB 和 390 MB，服务进程另起的子进程 1188 MB。最后这个按代码推断是本地向量模型：`packages/platform-node/src/local-onnx-embedding.ts` 用不带启动参数的 `fork` 单独起它，和日志里那个进程的命令行一致；日志把路径截断了，没有直接看到名字。所以每人一整份服务，大头是每人重复加载一份向量模型。
4. 愿景 `docs/product-vision.md` 第 41 行：“不同人的对话、记忆、规则、工具和决策记录互相隔离，一个人的 Himawari 读不到、也用不到另一个人的。”第 149 行：“不做共用一个大脑的多人产品。”
5. Cloudflare（<https://blog.cloudflare.com/sqlite-in-durable-objects/>）：“intended to scale *out*, not *up*”“To handle more traffic, you create more objects”，每个对象自带 SQLite，按“不同的用户、不同的文档”分。
6. OpenAI（<https://openai.com/index/scaling-postgresql/>）：一个主 PostgreSQL 加近 50 个只读副本；PostgreSQL 写多时吃力，“we've migrated, and continue to migrate, shardable” workloads；“New workloads default to the sharded systems”。
7. SQLite 官方（<https://www.sqlite.org/whentouse.html>）：同一个库同一时刻只能一个写，“a write transaction only takes milliseconds and so multiple writers can simply take turns”；很多台机器隔着网络直连同一个库时才该换数据库服务器。
9. 以前定过同样的形状：ADR 0234（Andy 2026-11-11 同意，原文 <https://github.com/sixianli/himawari-agent/blob/ac202d1ab368fa590aa45a7542a85f1591cc6f9a/docs/adr/0234-one-program-per-person-database-file.md>）决定 2“只跑一套程序，每人一个数据库文件”；2026-11-25 提交 ce1fb9378 删掉它，理由原话“多人方案没有实现，Andy 已暂停多人需求”。Andy 2026-11-14 原话：“把多人需求的这些任务先暂停掉，什么时候开等我口令。”0234 里讲网页、Cloudflare 登录、Vercel、CodeBuddy 的部分已经不成立（ADR 0309 删了网页、只用通行密钥），其余照搬进下面的决定。
8. AWS SaaS 架构指南（<https://docs.aws.amazon.com/wellarchitected/latest/saas-lens/silo-pool-and-bridge-models.html>）：每人独占资源叫 silo，大家共用叫 pool，一部分独占一部分共用叫 bridge。

<a id="context"></a>

## 背景

Andy 2026-12-17 说以后会有很多用户，存储不必焊死在 SQLite 上，按第一性原理选。拆到底：

- 每个人的数据只属于自己（前提 4），几乎没有“两个人同时改同一份数据”。跨人的只有：登录时“这把通行密钥、这台设备是谁的”，以及运营者看的合计数。
- 写的大头是每个人自己的对话、每步记录、记忆，小而频繁。按人分开以后，每个库只有一个人在写，SQLite 一个写一个写排着就够（前提 7）。
- 现在“每人一份”是靠“每人一整份服务”做到的（前提 1、2）。人多时先撑不住的是这份服务的固定开销（三个进程、一份向量模型、各自的缓存），不是数据库（前提 3）。
- App 里写死一个服务器地址（ADR 0309）。每人一份服务的话，还得在前面加一层“这个请求是谁的、转给哪份服务”，这层本身就是一份共用的服务。

<a id="decision"></a>

## 决定

1. **存储不换：每人一个 SQLite 库文件。** 不换 PostgreSQL，也不换纯文件或键值存储。另加一个很小的共用库（0234 叫“名册”），只放跨人的东西：主人名单和状态、通行密钥和设备属于谁、主人在哪台机器、每人的额度和用量数字，不放任何私人内容。
2. **一台机器上大家共用一份服务。** 一份服务（还是 worker 和 agent 两个进程）服务这台机器上的所有主人，向量模型只加载一份。某个主人的库在用到时打开，闲置一段时间关上。每人一份的东西放在每人一个目录里：库、加密密钥、恢复点、缓存。
3. **三道防线，防代码写错读到别人的数据**（防的是写错，不是防服务被攻破）：
   - 拿某个主人的数据，只能经过“这一个主人的仓库”；这个仓库只能由登录验证（设备签名、通行密钥）得出，不收请求里自带的主人编号。现在按配置取主人的 269 处全部改成从它取，配置里不再有 `ownerId`。
   - 每个库里记着它的主人，打开时核对，不是要的那个人就拒绝打开。
   - 每人的加密内容用自己的密钥。
   - 门槛测试：用 A 的设备去读、写、搜 B 的任何东西，全部失败。
4. **公平排队。** 整台机器一个同时运行总数，每人一个上限，排队时按人轮流，前台对话优先于后台的事，给 Andy 留一个保底名额。记忆整理、主动提醒、定时任务、收件箱：共用库里记每人“下一次要醒的时间”，到点才打开那个人的库去做，各人的邮件检查错开时间。具体数字按量出来的定，不写死。
5. **每人每月的模型额度由 Andy 配置。** 代码里不写任何额度数字。Andy 在 App 的开发者页按人改，改完立刻生效；能配每人上限、新加的人的默认上限、其他人加起来的总上限；Andy 本人默认不设上限。程序按人按月记用量，调用前先核对，超了就拒绝，本人和 Andy 都看得到“本月用了多少、上限多少”。别人的请求不许落到按 token 付费的路上，除非 Andy 在配置里明确打开。自动检查：代码里出现写死的额度数字就失败。
6. **每人一台电脑不变。** 已经按用户键各开各的，有自己的磁盘和出口（ADR 0298）。
7. **表结构升级按库做，一个人失败不连累别人。** 升级前逐个库做快照，再逐个升；某个人的库升级失败，只有这个人显示“维护中”并告警给 Andy，其他人照常。回滚要把每个已升级的库恢复到快照，只换回旧程序不行。上线前的“升级前后数据比对”演练对每个库都做。
8. **Andy 的数据原样搬进新结构。** 库和密钥不转换；发给模型的系统提示、工具定义、模型和服务方、历史消息，搬前搬后逐字节相同并自动比对，比对不过不上线，否则已有对话的缓存全部失效。
9. **加人、删人、导出。** 只邀请，不开放注册，给谁开、什么时候停由 Andy 定。删一个人按顺序做、每步能重试：停用并断开连接和后台的事，撤销他连的应用授权，删他的目录和电脑，删共用库里他的几行，最后出一张回执，写明模型服务方等外面保留的日志我们删不了。导出一个人就是他的目录加电脑磁盘，含聊天记录。
10. **对受邀的人说清楚。** Andy 是运营者，技术上能读所有人的文件，邀请时要明说；Andy 承诺不读；开发者页只给别人的合计数字，不给内容（ADR 0327）。对话会经过 Andy 的模型套餐账号，要告诉对方。
11. **接受的剩余风险。** 服务崩了所有人一起断几十秒；Linux 内核漏洞被利用时可能读到别人的数据；三道防线挡不住“服务自己被攻破”。
12. **人多到一台机器装不下时，加机器。** 共用库记“这个主人在哪台机器”，前门按它转发；一个主人的库和电脑放在同一台。如果量出来一份共用服务装不下或者需要更强的崩溃隔离，改成“共用前门 + 每人一个进程”，每人的边界已经划清，不用推倒重来。
13. **跟着改的两份 ADR。** ADR 0327 决定 1 的“运营者由每份实例的配置决定”改成“配置里写哪个主人是运营者”；ADR 0335 决定 8 的“时区是整个实例的一个值”改成每个主人一个值。
14. **开工顺序。** 第一步把 `OPS_SERVICE_MEMORY` 合进 main 跑一次，拆清一份服务真正独占多少内存，写进前提 3，再定一台机器放几个人。多人需求 Andy 2026-11-14 说过暂停、等他口令（前提 9），所以写代码从他说开始；开始前先做不碰生产机的部分，搬 Andy 的数据和给别人开通放最后。

[返回目录](#contents)

<a id="implementation-map"></a>

## 实现对照

决定 14 写明写代码等 Andy 的口令（他 2026-11-14 说“把多人需求的这些任务先暂停掉，什么时候开等我口令”）。量内存这一步不用等口令，已经做了；其余的到期日写成 2027-03-31，不用同意那天加 14 天：到那天问 Andy 一次开不开，不开就再改日期并写明。

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 没做 | 等 Andy 的口令；他说开始后协调者开编码线程 | 2027-03-31 |
| 2 | 没做 | 同第 1 条 | 2027-03-31 |
| 3 | 没做 | 同第 1 条 | 2027-03-31 |
| 4 | 没做 | 同第 1 条 | 2027-03-31 |
| 5 | 没做 | 同第 1 条 | 2027-03-31 |
| 6 | 已做 | `packages/runtime-sandbox/test/user-computer.unit.test.ts`「同一个人永远同一台，不同的人不同」 | |
| 7 | 没做 | 同第 1 条 | 2027-03-31 |
| 8 | 没做 | 同第 1 条 | 2027-03-31 |
| 9 | 没做 | 同第 1 条 | 2027-03-31 |
| 10 | 没做 | 同第 1 条 | 2027-03-31 |
| 11 | 没做 | 同第 1 条 | 2027-03-31 |
| 12 | 没做 | 同第 1 条 | 2027-03-31 |
| 13 | 没做 | 两份 ADR 的原文写的是现在的代码，等多人代码合入时在同一个改动里改 | 2027-03-31 |
| 14 | 没做 | 第一步已做：`OPS_SERVICE_MEMORY` 随 PR 1631 上线，数字写在前提 3。还差定一台机器放几个人：要等共用一份服务的代码写出来，量每多一个人多占多少，所以同第 1 条等 Andy 的口令 | 2027-03-31 |

<a id="rejected"></a>

## 放弃的做法

- **每人一整份服务（现在的方向，全部独占）。** 隔离最强、代码不用改。但每个人都要三个进程和一份向量模型，一台机器装得下的人数由这份固定开销决定；每多一个人就多一个要上线、要演练、要盯的服务；前面还是要一层共用的转发。
- **换 PostgreSQL 共用库。** 它擅长的是很多台服务器同时写同一批数据、跨人查询多，我们两样都没有（前提 6、7）。要多跑一个数据库服务、单独备份，还要重写整个存储层。隔离反而变成靠每条查询都写对。
- **SQLite 的并发写（BEGIN CONCURRENT）。** 只在一个分支上，不在正式版里，写冲突了只能整笔重来。按人分库以后也用不上。

<a id="consequences"></a>

## 后果

- 一台机器能装的人数取决于“每多一个人多花多少内存”，不再是“每人一整份服务”。具体数字等第 14 条量完填。
- 同一个进程里有很多人的数据，隔离靠第 3 条的三道防线和门槛测试；一个人的运行出错不能拖垮别人，沿用“一次运行出错不停整个服务”的做法。
- 要改的地方多：269 处取主人、后台调度、额度、表结构升级、备份脚本、上线演练、加人删人。只有 Andy 一个人用时不急，等 Andy 开口再做，第二个用户来之前做完。
- 现在没有第二个用户，第 3 条的门槛测试要造两个主人来跑。
