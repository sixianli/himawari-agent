---
status: active
document_type: adr
decision_status: accepted
supersedes: "https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0086-generate-release-packets-from-parameters.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0099-production-host-firewall-ssh-only.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0120-release-cleanup-on-every-deploy-and-space-preflight.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0135-failure-scenes-in-tmp-capped-at-one.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0151-ship-incremental-source-bundles-to-a-server-side-cache.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0279-history-is-compared-only-while-the-service-is-stopped.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0282-deploy-clears-its-own-leftovers-and-reuses-unchanged-materials.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0290-linux-arm64-is-a-production-platform.md"
superseded_by: ""
date: "2026-11-26"
covers: "scripts/delivery-mode/make-packet.py, scripts/delivery-mode/deploy.sh, scripts/delivery-mode/rollback.sh, scripts/delivery-mode/deploy-preflight.py, scripts/delivery-mode/generated-packet-gate.py, scripts/delivery-mode/run-packet-checks.py, scripts/delivery-mode/release-cleanup.py, scripts/delivery-mode/release-cleanup-remote.py, scripts/delivery-mode/packet-template/install/source-cache.mjs, scripts/delivery-mode/instances/andy-production.json, scripts/delivery-mode/check-account.json, scripts/delivery-mode/fetch-package.mjs, scripts/delivery-mode/release-package/**, scripts/ci/platforms.mjs"
verified_at: "7c8521fe5f55e7dd57c5bd52badd16eef647502e"
---

# ADR 0293：上线包怎样生成、上线和清理

<a id="contents"></a>

## 阅读导航

- [背景](#context)
- [决定](#decision)
  - [上线包由生成器按参数生成](#generate)
  - [生产平台和构建机](#platform)
  - [数据库升级和历史数据比较](#migrations)
  - [上线前检查和步骤顺序](#preflight)
  - [只传变了的东西](#transfer)
  - [失败时怎么办](#failure)
  - [清理上线留下的东西](#cleanup)
- [实现对照](#implementation-map)
- [放弃的做法](#rejected)
- [后果](#consequences)

<a id="context"></a>

## 背景

上线包（把一个提交装到生产机上的那一整套脚本、材料和检查结果）的规矩原来分散在八份 ADR 里：ADR 0086 定由生成器按参数出包，ADR 0120、0135、0282 先后定上线前后怎么清理，ADR 0151、0282 定只传变了的源码和大材料，ADR 0279 改了历史数据的比较时机，ADR 0290 让 ARM 机成为生产平台，ADR 0099 是给已经退租的旧生产机开防火墙。这份 ADR 把仍然有效的决定合成一份；具体命令和每一步的操作写在[交付模式](../../.agents/instructions/delivery-mode.md#fast-mode)，这里只记“定了什么、为什么”。旧文全文在 `supersedes` 列的固定提交链接里。

ADR 0099 整份作废：它是给 2026-11-25 退租的那台 x86 云服务器（Contabo）开 `ufw` 防火墙，Andy 当天说“84.247 这一台就不要再去管了”，现在的生产机是 Oracle 东京的 ARM 机。

<a id="decision"></a>

## 决定

**现在生产上线走 [ADR 0447](0447-deploy-is-one-folder-and-one-pointer.md#decisions)：一个版本一个文件夹，检查全过才换指向，没有上线包。** 下面写的是之前的做法，代码还留着，实例文件 `scripts/delivery-mode/instances/andy-production.json` 的 `deployProgram` 改成 `packet` 就切回；新做法连续 20 次上线成功后连代码一起删。编译、向量模型、刹住自动上线、断线探针、门口、浏览器走查这几样两种做法共用。

七条决定的编号和要点如下，细节、起因和日期在下面对应的小节：

1. **上线包由生成器按参数生成，全部检查在出包时跑。** 不从上一次复制，也不手改。
2. **上线包按目标机器的架构生成，在目标机器的构建账号里构建。**
3. **数据库升级先拿旧版本数据试一遍，历史表不许被悄悄改写。** 历史数据只在服务停着时比较。
4. **能在停服之前查的都在停服之前查，停服后只留必要的几步。**
5. **只传变了的东西。** 源码走增量包，大材料走按摘要的缓存。
6. **失败时能退回，上一次没成功就刹住自动上线。**
7. **上线留下的东西按机器当时的状态清理，宁可少删。**

<a id="generate"></a>

### 上线包由生成器按参数生成

- 模板在 `scripts/delivery-mode/packet-template/`，每次上线会变的值写成 `__PKT_名字__` 占位，生成器是 `make-packet.py`。缺参数或留下没替换的占位就拒绝出包（`PACKET_PARAMETER_MISSING`）。上线包不从上一次复制，也不手改；要改上线做的事，改模板或实例文件后重新生成。
- 要人决定的输入只有：上线哪个提交、给哪个实例上线（`scripts/delivery-mode/instances/<名字>.json`）、可选的日期，以及用 `--host` 指定目标机器。其余全部推出来：第几次上线、原配置的模型上限和读网页上限、生产数据库版本、主机名、CPU 架构、服务账号编号等都从目标机器只读读出（不读、不打印密钥），代码的数据库版本取这个提交的迁移文件，安装包和源码包的摘要取送来的那份安装包（[ADR 0436](0436-the-package-that-passed-the-rehearsal-is-the-one-that-goes-live.md#decisions)）。模板和打包脚本里不得写死机器信息，`check-template-neutral.py` 会拦。
- 全部检查在出包时跑（`run-packet-checks.py`），任何一项不过就不出包，结果写进 `packet-checks.json`。`deploy.sh` 先运行 `generated-packet-gate.py`，不是生成器出的包、或检查没记全部通过、或提交对不上，就以退出码 6 停下，生产机上什么都不动。`rollback.sh` 不受这道检查限制，因为回退要先恢复服务。
- 冻结紧挨着上线：离上线时间长了，用 `make-packet.py freeze` 重新冻结。上线前检查对比生产机现在的配置、服务单元和授权轮次是否和冻结时一样，不一样就在换版本之前停下（`PREFLIGHT_REFREEZE`）。
- 每人一个实例以后只需多写一个实例文件。
- 实例文件的 `configTargets.computers`（浏览器的三个上限）让生成器在配置切换时给 `runPolicy` 加上 `userComputers`（套接字路径取自 `scripts/operations/computers/settings.json`）和 `browser`，由维护脚本按固定顺序算出新配置；回退还原原配置时这两项一起去掉。
- 实例文件的 `configTargets.appConnections`（每项：应用名、显示名、MCP 网址、客户端编号、客户端密钥的引用和版本、`trustsReadOnlyLabels`）让生成器在配置切换时写入 `runPolicy.appConnections`，并在顶层 `secretReferences` 里放一条用途为 `app-connection-client` 的引用（同名引用先去掉再加，重复上线结果不变）；密钥文件本身由 Andy 事先放在 `<stateRoot>/secrets/<引用>.<版本>`，生成器不碰它（见 [ADR 0311](0311-connecting-apps-through-remote-mcp.md#connect)）。
- 实例文件的 `configTargets.applePush`（Team ID、Key ID、App 标识列表、环境列表、签名密钥的引用和版本）让生成器在配置切换时写入 `runPolicy.applePush`，并在顶层 `secretReferences` 里放一条用途为 `apple-push` 的引用（同名引用先去掉再加）；不写 `webPush`，网页推送随网页删除（见 [ADR 0309](0309-apps-sign-in-with-passkeys-and-the-web-is-removed.md)）。`.p8` 密钥文件同样由 Andy 事先放在 `<stateRoot>/secrets/<引用>.<版本>`，生成器不碰它。

<a id="platform"></a>

### 生产平台，在哪里编译，在哪里检查

- linux-arm64 和 linux-x64 都是生产平台，上线包按目标机器的架构生成（Andy 2026-11-25 决定生产只放在 Oracle 东京 ARM 机）。
- 编译只在 GitHub 的 arm64 机器上做一次（演练的 `deploy-rehearsal/package` 作业，或不演练时的 `.github/workflows/release-package.yml`，两处用同一套步骤 `.github/actions/release-package/action.yml`，编译在 `scripts/delivery-mode/release-package/build-package.sh`），演练和上线装的是同一份安装包，见 [ADR 0436](0436-the-package-that-passed-the-rehearsal-is-the-one-that-goes-live.md#decisions)。生产机不编译：上线工作流用 `fetch-package.mjs` 按内容编号（git 树）找到包、核对来源签名，经标准输入送进上线入口；`ci-deploy.sh` 逐个文件核对后交给 `make-packet.py`。按目标机器填参数和出包检查由目标机器上一个没有 sudo 权限的账号做（`check-account.json`）。
- `scripts/ci/platforms.mjs` 承认 `linux-arm64`。在 ARM 机器上运行 `run.mjs` 时给 `build` 检查补一个 ARM 成员，安装包就是这样编译的；`ci/policy.json` 不加 ARM 成员，`ci/required` 不等它。

<a id="migrations"></a>

### 数据库升级和历史数据比较

- 代码的数据库版本比生产高时，生成器从这个提交的 `migration-engine.ts` 取出要补的迁移写进维护脚本。`S1_COPY_CHECK` 先在生产数据的副本上用新版本跑一遍这些迁移；`S7_HANDOVER` 里新版本接过写权后自己升库，只跑副本上演练过的那几条，升完的结构也要和副本上的一样。
- 迁移改写要保留的历史表时拒绝出包（`PACKET_MIGRATION_TOUCHES_PRESERVED_TABLES`）。登记过摘要的例外（`make-packet.py` 的 `ROW_PRESERVING_REBUILDS`、`ADDED_COLUMN_BACKFILLS`）才放行，摘要对不上照样拒绝。
- 历史数据只在数据库副本上比较：`S1_COPY_CHECK` 迁移副本前后逐表核对内容，正在服务的库不参加比较。运行中的服务会合法地改旧行，分不清正常写入和损坏（[I-108](../incidents-and-gates.md#incidents)）。“新版本启动后代码写得对不对”归产品测试管。实例文件带 `historyComparison` 时以 `PACKET_HISTORY_COMPARISON_SWITCH_REMOVED` 拒绝出包。

<a id="preflight"></a>

### 上线前检查和步骤顺序

- 根分区空间按实测算：预计安装占用 = 包大小 + 上一版 S1 实际占用 × 1.2（没有记录时按 3 倍包大小），要求装完还剩 1 GiB 余量，否则在任何上线步骤之前停下（`ROOT_FREE_AFTER_INSTALL`），日志打印 `PREFLIGHT_SPACE`。`/opt` 和状态盘要有两倍包大小。
- 生产机上的验收在换版本之前：步骤顺序是 `S1_TRANSPORT S1_INSTALL S6_COMPUTER_CHECK S1_COPY_CHECK S7_HANDOVER`，验收失败时旧版本照常服务。`S7_HANDOVER` 让新版本先热身待命，再从旧版本手里接过数据库，不停服（[ADR 0351](0351-deploys-hand-over-to-the-new-version-without-the-app-noticing.md)）；带数据库迁移的上线也走它。这是唯一的一条路：正在服务的旧版本不会交接时，上线停在换版本之前，旧版本照常服务。停服、整目录复制、换配置、切换启动这几步已在 2026-12-22 删除（[删除前的写法](https://github.com/sixianli/himawari-agent/blob/f84bec09d539f99169fd4319a51e42651a2c751e/docs/adr/0293-how-production-deploys-work.md#preflight)）。`S6_COMPUTER_CHECK`（`scripts/delivery-mode/packet-template/acceptance/S6-computer-check.mjs`）经正在运行的每人一台电脑服务，用两台检查专用的电脑核对：能跑命令、跑在 gVisor 里、文件在两次调用之间保留、两台电脑互相看不到文件、没给可访问网站时上不了网，并把新版本目录挂进电脑、用新版本的编程工具程序写读一个文件。同一个脚本在合并前由 `.github/workflows/user-computer.yml` 在真 Docker 和 gVisor 上跑（`test/qualification/user-computer-qualification.ts`），不再有只在生产机上跑的验收。2026-12-12 起删掉了沙箱编程路线：原来的沙箱验收、签名、运行目录保护和能力清单（S6_ACCEPTANCE、S6_PUBLISH_MATERIALS、S6_FINALIZE_BINDINGS、S6_SIGN、S6_RUNTIME_PROTECTION、S7_CATALOG_UPGRADE）连同服务单元的启动前准备一起删除；切换配置时去掉旧配置里的 `capabilityDeployment`，回退到旧版本时照旧还原旧版本要的那几份文件。
- 上线只留必要的步骤，依据是 Andy 2026-11-30 的原话：“因为现在只有我一个用户，所以不用搞那么麻烦，只留下必要的步骤就行了，其他全部删掉。”必要指数据有备份（`ci-deploy.sh` 在上线前跑一次增量备份，见[异地备份手册](../runbooks/production-offsite-backup-runbook.md)）、迁移成功、新版本健康、不健康能退回。

<a id="transfer"></a>

### 只传变了的东西

- 源码：生产机留一个只放 git 对象的仓库 `/opt/himawari/source-cache.git`（root 所有，组和其他人不可写）。出包时只读地问它有哪些已装过的提交，挑离编译用的那个提交最近的共同祖先做基点，生成增量包；没有可用基点就生成完整包。编译用的是合并队列的候选提交，和 `main` 上的合并提交内容相同、编号不同，所以候选提交由安装包带来，存在检出的 `refs/himawari-packages/` 下，只留最近 20 个。安装时先 `git bundle verify` 再取进缓存，读回的提交号必须等于冻结值，然后照旧核对源码树指纹。上线前检查发现生产机缓存里没有基点就拒绝上传。缓存只增不减，清理不碰它。
- 大材料：实例文件的 `materialCache`（默认 16 MiB 到 1 GiB 之间的成员）冻结进包参数。传输前只读地查生产机 `/opt/himawari/material-cache/sha256/<SHA>` 里已有哪些，tar 流里不放它们；接收端从缓存核对大小和 SHA-256 后放回，再整体核对冻结清单。核对不符就删掉那条缓存并失败，下次自动整包传；缓存目录不安全或查询失败时照常整包传。
- 依赖包可复现：依赖收集脚本在每个依赖根下只收锁文件列出的包、`.bin` 和 `.package-lock.json`，跳过 `.vite`、`.vite-temp`、`.cache`，遇到其他不认识的条目以 `P5_MODULE_UNEXPECTED_ENTRY` 报错。

<a id="failure"></a>

### 失败时怎么办

- 换版本之前先在数据副本上试新版本（`S1_COPY_CHECK`，2026-11-29 起取代整机影子机演练，Andy 11-29 同意的改法第 3 件，依据是当天 25 次上线失败里 13 次是影子机和真机不一样造成的误报）。只有拿到生产数据才能发现的问题有三样：数据库迁移跑不跑得完、新版本读不读得进生产配置、新版本在这份数据上起不起得来。前两样由操作目录里的 `scripts/delivery-mode/packet-template/maintenance/copy-check.mjs` 在每次上线时查：用新版本自带的 SQLite 驱动对正在服务的数据库做一致备份，放进 /var/lib/himawari 下以 copy-check- 开头的临时目录；把生产配置按 `S7_HANDOVER` 同样的规则改成新配置（同一个 `staticRootConfiguration`），配置里落在状态目录下的路径都换到临时目录；再以服务账号运行新版本的 `himawari db migrate`，要求迁移到新版本要的结构编号、内容逐表和迁移前一致，最后用 `himawari db open-check` 按服务启动的方式打开一次。有迁移时还要证明旧版本能继续用迁移后的库，这样迁移期间和退回旧版本时都不用还原数据库：迁移没有拿走旧版本用的表、列和唯一约束，迁移声明废弃的名字在旧版本安装好的程序里找不到，旧版本自己的 `himawari db open-check` 能打开迁移后的副本，迁移用时短于新版本就绪的时限。结构没变就整步跳过。不在副本上完整启动旧版本：它会真的发推送和邮件，还会和线上的电脑抢名字；完整启动由合并前的上线演练做（演练的退回真的让旧版本在迁移后的库上起来）。结果写进证据目录的 `s1-copy-check.json`，`S7_HANDOVER` 只认这份报告。失败就停在换版本之前，旧版本照常服务；临时目录无论成败都删掉。不起容器、不重启旧版本，所以影子机那些和真机不一样的地方（`/proc`、挂载、网络、旧服务能不能在里面起来）都不存在。第三样（只试启动的方式）要改服务程序，另出方案。
- 不再有“只演练、不上线”和“跳过演练”：上线工作流去掉了 shadow 和 rehearse 两个输入，上线入口只接受 `deploy <提交号> <since 或 -> <0|1>` 和 `ops <动作>`。影子机演练的脚本 shadow-rehearsal.sh、shadow-copy.py 和它的测试已删除，旧写法见 [删除前的 ADR](https://github.com/sixianli/himawari-agent/blob/814326a3a967cd264bdde8e113f021d5e52fbf38/docs/adr/0293-how-production-deploys-work.md#failure)。
- 上一次上线没成功（失败或被取消）时，合并触发的自动上线不跑：工作流先用 `scripts/delivery-mode/deploy-brake.mjs` 向 GitHub 读上一次真正跑过上线步骤的运行，结论不是成功就在摘要里写明是哪次运行并跳过上线（`DEPLOY_BRAKE_ON`）。跳过的这次运行本身记为失败，标题写 `DEPLOY_BRAKED`：刹住时运行若显示成功，看的人会以为改动已上线（[I-261209-4it5](../incidents/I-261209-4it5.md)）；记为失败后它也进“main 上没认领的失败运行”清单，修好原因的那个提交要认领。手动上线（`workflow_dispatch`）不受影响，成功一次后自动上线恢复。
- 上一次失败留下的东西不挡下一次：出包时自动选的版本名已被残留目录占用，就往后取下一个（`PACKET_LABEL_TAKEN`）；上线入口拿到上线锁后，清掉被取消的上线留下、还占着出包锁的进程（`DEPLOY_ENTRY_BUILDER_ORPHAN_CLEARED`）。
- 自动上线（`scripts/delivery-mode/ci-deploy.sh`）在服务读回就绪后，以 root 运行 `scripts/operations/computers/install-computers.sh ensure`，装好或更新每人一台电脑的系统服务（见 [ADR 0298](0298-where-tools-run.md#user-computers)）。这一步失败不回退主服务，上线结果记为失败（`COMPUTERS_FAILED`）。这一步失败后，再跑一次同一个提交的上线就会补装：`ci-deploy.sh` 从服务器读到正在运行的已经是这个提交时，跳过出包和切换（`CI_DEPLOY_SKIPPED already-running`），但仍然执行这一步；调用方自己用 `since` 指明“已经在跑”时不执行。
- 电脑装好以后，`ci-deploy.sh` 用 `scripts/operations/browser-walk.sh` 走一遍浏览器（[ADR 0392](0392-one-browser-shared-by-you-and-himawari-that-shows-up-and-answers-your-touch.md#implementation-notes)）。上一版走得过、这一版走不过时，换回上一版的浏览器镜像、用同一批考题再走一遍；上一版走得过，就再装回这一版走第二次：这次过了，说明第一次是网站或机器一时没反应，留着这一版、上线算成功（`CI_DEPLOY_BROWSER_SITE_RECOVERED`），两次都不过才换回上一版并记为失败（`BROWSER_WENT_BACK`；上一版也走不过或没有上一版就是 `BROWSER_BROKEN`）；主服务和数据库不回退。这次上线没有换浏览器镜像时（`COMPUTERS_BROWSER_UNCHANGED`）没有可换回的，用同一份浏览器、同一批考题再走一遍：过了就算上线成功，还不过记 `BROWSER_BROKEN`。两版都走不过的网站只打印 `CI_DEPLOY_BROWSER_SITES_FAILED`，不算上线失败。走查自己没跑成记 `BROWSER_NOT_CHECKED`。
- 去掉 30 秒凭证（[ADR 0448](0448-one-machine-one-lock-decides-who-writes.md)）以前的版本被强制结束时来不及关数据库，会留下一行没释放的占用标记（`authority_leases` 表里的租约，30 秒到期）；之后的版本不留。回退时 `rollback-remote.py` 先等占用标记到期（最多 60 秒）再启动旧版本，否则旧版本会以 `PORT_CONFLICT` 启动失败。旁边的 `-wal`、`-shm` 文件不用处理，下一个打开数据库的版本会自己并回主文件。
- 每次上线都量 App 能感觉到的断线（[ADR 0351](0351-deploys-hand-over-to-the-new-version-without-the-app-noticing.md#decision) 决定 5）：`ci-deploy.sh` 在调 `deploy.sh` 之前在生产机上起 `scripts/delivery-mode/handoff_probe.py`（探针，不停向服务的监听端口发 `/health/ready`，并挂一条 `/health/stream` 长连接），读回就绪或上线失败后停下，日志写一行 `HANDOFF_GAP`：失败请求数、最长等待、长连接断了多久、断前有没有收到 `device.reconnect`。门槛是没有失败请求、长连接重连短于 App 显示“正在重连”前的宽限（从 `OfflineNotice.swift` 的 `graceSeconds` 读出）；请求在门口等得久只记进 `recordedOnly`，因为连接没断，App 不会显示断线；请求的等待上限取实例文件 `handoffProbe.cloudflareOriginTimeoutSeconds`（Cloudflare 回源超时，官方文档给的数）。超线、或者探针没量到东西，都以 `HANDOFF_GAP_OVER` 让这次上线记为失败，之后的自动上线刹住；探针起不来就不开始上线（`HANDOFF_PROBE_NOT_STARTED`）。测试 `scripts/delivery-mode/test_handoff_probe.py`（`npm run check:delivery-handoff`）。
- 服务不再直接听 `127.0.0.1:8400`（ADR 0351 第 2 步）：Cloudflare 隧道转到的端口由门口 `himawari-door.service`（Caddy）听，门口转到 Unix 套接字 `/run/himawari/active.sock`，上线时服务停开的那几十秒请求在门口排队重试、不报错。端口由 `himawari-door.socket` 拿着交给 Caddy，门口自己重启时新连接也在内核里排队。`ci-deploy.sh` 在起探针前跑 `scripts/operations/door/door.py install`（按实例文件 `door` 写 Caddyfile 和单元，版本不够就从 Caddy 官方 apt 源装，失败记 `DOOR_INSTALL_FAILED`），`deploy.sh` 成功后跑 `door.py start`（门口没开起来记 `DOOR_NOT_OPEN`），读回改走门口。出包时 `staticRootConfiguration` 把 `http.listenPort` 换成 `http.listenSocketPath`，启动读回按 `/proc/net/unix` 核对套接字归服务账号。回滚到还听 8400 的旧版本时，`rollback-remote.py` 先停门口让出端口；回滚到听套接字的版本时确保门口开着。测试 `scripts/operations/door/test_door.py`（`npm run check:door`）。
- `ci-deploy.sh` 把本次提交里的上线入口装到服务器之前，先用 `bash -n`（只检查语法、不执行）检查入口和两个转接脚本；有一个通不过就保留服务器上原来的入口（`CI_DEPLOY_ENTRY_UPDATE_FAILED`）。上线和运维命令都只能经这个入口进服务器，装进一个语法坏掉的入口会把所有人挡在外面。
- `S7_HANDOVER` 之前失败，旧版本没被动过，继续服务。`S7_HANDOVER` 自己有四种结果：交接成功；新版本没热身好或旧版本不会交接，旧版本照常服务（退出码 11）；交接后新版本不健康，还在待命的旧版本接回去（退出码 12）；中途断了，两边都没接稳（退出码 1）。
- 只有最后一种要跑回退，做不做看实例文件的 `onDeployFailure`（或环境变量 `HIMAWARI_DEPLOY_ON_FAILURE`）：`rollback` 时立即回退；`keep` 时不回退，失败的新版本和现场原样保留，要恢复时手动运行 `rollback.sh`。`andy-production` 设为 `rollback`（Andy 2026-11-26 开始真实使用后在决定卡上选了“自动退回上一版”，取代 2026-11-15 的“失败后不回滚，保留现场”）。回退不还原数据库，因为 `S1_COPY_CHECK` 已证明旧版本能用迁移后的库：配置和服务单元还是旧的就直接启动旧版本，已经换过就先放回原来的再启动。

<a id="cleanup"></a>

### 清理上线留下的东西

- `deploy.sh` 在三个时点运行 `release-cleanup.py <操作包> apply`：上线前检查之前、上线成功之后、上线失败但旧版本仍在服务之后。回退也失败、或选了 `keep` 时不清理，现场全部留给诊断。清理失败不改变上线结果，只打印 `DEPLOY_CLEANUP_FAILED`。`plan` 模式只列出会删什么。另外，`ci-deploy.sh` 在生成新的上线包之前，先用上一次留下的上线包跑一遍清理（`CI_DEPLOY_PREVIOUS_CLEANUP`），让上次失败留下的目标目录不会挡住这一次（I-120）。
- 清什么由生产机当时的状态决定：远端脚本从 systemd 单元读出正在服务的版本和它的回退目标，`/opt/himawari/releases/` 只留这两个；正在服务的版本是手装的、没有记录回退目标（操作目录里没有绑定记录）时，照样清掉失败留下的目标路径，其余旧版本一律保留（`serving-release-has-no-recorded-rollback-target`）；`/var/tmp/` 下的上线副本只留正在服务那一版的 `packet/`；正在服务那一版的证据整个保留，其他证据里超过 10 MiB 的文件删除（最新 3 份数据库副本除外）；删之前把 1 MiB 以下的报告和日志复制到 `/var/lib/himawari/release-cleanup/<时间>/`，并写 `cleanup-report.json`。
- `/tmp` 里的验收现场：上线前那次清理留 1 份，上线成功后留 0 份，失败后留 1 份。只删名字、类型、权限、属主都符合、且没有进程在用的目录；测试 `test_release_cleanup.py` 核对清理和验收用的是同一套名字规则。
- 上次失败留在目标路径上的残留由清理自己处理：属于正在服务的版本、回退目标、被进程或数据库引用的、或是符号链接的，保留并报 `CLEANUP_TARGET_PATH_LEFT`，其余先把小文件复制到 `release-cleanup/failed-attempts/` 再删。失败现场最多留 2 份，总量超过 200 MB 时只留最新一份。清理后仍有路径被占用，`deploy.sh` 在预检前以 `target-paths-left` 停下。Andy 同意这作为长期规则，不再逐次授权。
- 上线包里能重新生成的安装材料（Node 安装包、依赖清单、镜像材料）由 `scripts/disk-hygiene/prune-rebuildable.py` 清，只留最近两版。每次上线成功后清一次，`ci-deploy.sh` 开始前也清一次，都不碰一小时内新写的文件，免得删掉正在用的。
- `/opt/himawari/operations/` 下旧版本的操作目录只留最新 5 个；正在服务的版本、回退目标和数据库里提到的不算在内，一律保留，有一张表读不了就一个都不删。
- 出包检查用的目录只留最近 5 次的文件夹，由 `make-packet.py` 在出包后清，每次最多清 60 秒，没清完的下次接着清（`PACKET_CHECK_ACCOUNT_SWEPT`）。
- 磁盘剩余空间：`ci-deploy.sh` 上线前剩余少于 12 GiB 就不上线（`ROOM_TOO_SMALL`，手动上线填 `force=1` 可以越过，给修磁盘的那一版用）；上线后剩余不够再开一台项目电脑（大小取自 `computers/settings.json`）时打印 `CI_DEPLOY_ROOM_LOW`，工作流里 `deploy/room` 这个作业报红，上线结果不变（事故 I-261230-rkn0）。
- 宁可少删也不误删：单元文件或 `/etc/himawari/` 提到的、任何进程在用的、数据库里出现的路径都保留；读不出正在服务的版本、发现上线步骤正在运行、服务不是 active 时什么都不删；同一时间只允许一次清理。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `scripts/delivery-mode/test_make_packet.py`「test_a_missing_parameter_is_refused」；`scripts/delivery-mode/test_make_packet.py`「test_discovery_refuses_a_production_state_the_template_does_not_fit」；`scripts/delivery-mode/test_deploy.py`「test_refused_packet_touches_nothing_on_the_server」；`npm run check:delivery-packet` | |
| 2 | 已做 | `scripts/delivery-mode/test_make_packet.py`「test_the_template_and_the_builder_scripts_carry_no_machine_values」；`scripts/delivery-mode/test_make_packet.py`「test_cleanup_removes_the_rebuildable_copies_and_keeps_logs_and_reports」 | |
| 3 | 已做 | `scripts/delivery-mode/test_make_packet.py`「test_a_migration_that_rewrites_preserved_history_is_refused_before_any_build」；`scripts/delivery-mode/test_make_packet.py`「test_the_new_release_migrates_a_copy_and_the_running_one_opens_it_before_and_after」；`scripts/delivery-mode/test_make_packet.py`「test_a_migration_that_changes_what_was_there_stops_the_deploy」 | |
| 4 | 已做 | `scripts/delivery-mode/test_deploy.py`「test_root_without_room_for_the_install_is_refused」；`scripts/delivery-mode/test_deploy.py`「test_restart_after_freeze_is_refused_before_anything_changes」；`scripts/delivery-mode/test_make_packet.py`「test_the_s6_step_is_the_computer_check_and_no_script_names_the_old_runtime_protection」；`npm run check:delivery-deploy` | |
| 5 | 已做 | `scripts/delivery-mode/test_make_packet.py`「test_an_incremental_bundle_needs_only_its_base_and_is_smaller」；`scripts/delivery-mode/test_deploy.py`「test_an_incremental_bundle_whose_base_the_cache_lacks_is_refused_before_the_upload」；`scripts/delivery-mode/test_make_packet.py`「test_material_cache_settings_come_from_the_instance_file」 | |
| 6 | 已做 | `scripts/delivery-mode/test_deploy.py`「test_failure_before_the_handover_does_not_roll_back」；`scripts/delivery-mode/test_deploy.py`「test_failure_during_the_handover_restores_the_old_release」；`npm run check:delivery-rollback`；`test/tooling/deploy-brake.test.mjs`「[I-120] 上一次上线失败时，自动上线不跑」；`test/tooling/deploy-brake.test.mjs`「[I-120] 被取消的上线也算没成功」 | |
| 7 | 已做 | `scripts/delivery-mode/test_release_cleanup.py`「test_after_a_failed_attempt_only_the_serving_and_rollback_releases_and_the_rollback_packet_remain」；`scripts/delivery-mode/test_release_cleanup.py`「test_an_unknown_serving_release_deletes_nothing」；`scripts/delivery-mode/test_release_cleanup.py`「test_a_running_release_step_stops_the_cleanup_before_anything_is_deleted」；`npm run check:delivery-cleanup` | |

<a id="rejected"></a>

## 放弃的做法

- 复制上一次的上线包再手改：容易漏改、改错，也没法在出包时把检查跑全。
- 停服后才在生产机上验收：验收失败时服务已经停了。
- 启动新版本后逐行比对历史数据：运行中的服务会合法地改旧行，比对只会误报。
- 每次整包上传源码和大材料：大部分内容和上一次一样，白白占上传时间。
- 失败残留一律保留、等人处理：每次都要 Andy 授权删除，上线卡住。

依据的原则：边界与可逆性（失败现场留报告和日志、只删能重新生成的内容）优先于主动性与效率（省下的上传时间和磁盘）。

<a id="consequences"></a>

## 后果

- 上线只需要选提交和目标机器，其余由生成器从机器和仓库读出来，换机器只改 `--host`。
- 上线包没过检查就出不来，`deploy.sh` 也不认手改的包。
- 生产机上同时最多留两个版本和少量失败现场，磁盘不会被历次上线慢慢占满。
- 选了 `keep` 时，失败的上线会让服务停着，直到修好重新上线或手动回退。
