---
status: active
document_type: runbook
execution_risk: critical
supersedes: ""
superseded_by: ""
covers: "scripts/operations/backup/**, scripts/deploy/deploy.py, apps/admin-cli/src/index.ts, packages/persistence-sqlite/src/sqlite-recovery-point.ts"
verified_at: "1c168149e0efbcf2edca10611c3ae38dd9b01641"
date: "2026-12-13"
---

# 生产数据机外备份与恢复 Runbook

- [Scope](#scope)
- [Authoritative Sources](#authoritative-sources)
- [Safety and Preconditions](#safety-and-preconditions)
- [Live-State Preflight](#live-state-preflight)
- [Procedure](#procedure)
- [Verification](#verification)
- [Evidence](#evidence)
- [Rollback](#rollback)
- [Stop Conditions](#stop-conditions)
- [Troubleshooting](#troubleshooting)

<a id="scope"></a>
## Scope

本手册管 Himawari 生产机（Oracle 东京的 ARM 机）上用户数据的备份：机外备份的安装、日常运行、每周恢复演练、整台机器丢了之后从机外备份恢复，以及直接用管理命令 `himawari backup` 在本机拍、核对和恢复恢复点。服务器和 Oracle 都没了时，看[取回手册](get-everything-back-runbook.md)。

备份内容（一次备份叫一个“快照”）：

- 产品库副本：备份目录里常驻一份 `product.sqlite`（记忆、聊天记录、对话、任务、保险箱密文等都在里面）的副本，路径 `/var/lib/himawari-backup/replica/state/data/product.sqlite`。每次备份用 SQLite 官方的 `sqlite3_rsync`（把一个正在被写的库同步成某一刻的一致副本、只写变了的页的小程序，[官方说明](https://www.sqlite.org/rsync.html)）以服务账号更新它，再对副本跑 `PRAGMA quick_check`（SQLite 的快速完整性检查）并数每张表的行数。备份不调用正在服务的 Himawari 程序，所以线上版本的代码坏了也不会拦住备份和上线（事故 I-261211-ba0u）。
- 其余全部：`/var/lib/himawari*` 和 `/etc/himawari*` 下的每一个文件，包括附件密文、密钥、配置、每个人的电脑（工作目录、项目、装过的东西、浏览器登录）和以后新加的目录，备份程序直接读原文件，不先复制一份。名单在 `scripts/operations/backup/sources.json`：`sources` 是要备的，`notBackedUp` 是不备的，每一条写明原因，以及仓库里哪段代码建了它。新目录不用登记就会被备份（ADR 0441 决定 6、7）。
- 电脑的硬盘文件（`disk.img`、`drafts.img`）打开以后按里面的文件备份。没有挂上的硬盘，由备份进程在自己单独的挂载视图里打开，别的程序看不到，也不影响电脑服务卸载硬盘。
- 其他正在用的小数据库（例如浏览器的登录记录）：先存一份完整的副本，放在副本目录的 `live-databases/<原来的完整路径>`。服务器上的用 SQLite 自己的备份接口；电脑里的在它停下来不写的那一刻，连同没合并的日志一起复制。一直在写、等 20 秒都没停的，只有直接读到的那份，个数记在 `databasesCopiedAsFiles`。
- 聊天删除名单：`<stateRoot>/data/chat-deletions.json`，只有编号和时间，没有聊天内容（ADR 0375 决定 10）。每份快照里都有当时的一份；另外单独存一份最新的，restic 标签 `chat-deletions`，只留一份，不算进下面的份数。
- 安装时用 `--extra-path` 加进来的目录。
- 不含保险箱总钥匙：它只在 Andy 的 iPhone 和 iCloud 钥匙串里（ADR 0288 第 2 条），服务器和备份里都没有。

每次上传完，备份程序把备份里的文件清单和服务器上的真实目录逐个对照。既不在备份里、又没登记的，打印 `BACKUP_NOT_COVERED` 并在主对话留一行（不上锁屏，ADR 0452），同一批只说一次；这次备份本身仍算成功。`npm run check:backup-sources` 在合并前拦四种错：登记没写原因、建它的代码已经不在了、同一处登记两次、把密钥或电脑文件这类必须备的挡在外面。

副本目录（`/var/lib/himawari-backup/replica`，路径每次相同）和上面那些目录用 restic（一个成熟的开源备份程序，自带加密、去重和按小时/日/周保留）加密后，经 rclone（一个对接各家对象存储的开源程序）上传到 Oracle 对象存储的一个桶里。restic 按内容切块，没变的块不再上传，所以每次只传两次备份之间真正变了的数据（本机 300 MB 的库改几十行后一次备份上传约 2 MB、用时 1.6 秒）。东京机用“实例主体”身份（Oracle 给云主机的免密钥身份）写这个桶，服务器上不放 Oracle 密码。

定时：

| 任务 | 时间（JST） | 做什么 |
| --- | --- | --- |
| `himawari-backup.timer` | 每小时 20 分左右 | 更新副本、核对、上传、对照有没有漏（`hourly` 快照）；一次失败不推送，由检查定时器在连续失败时推送 |
| `himawari-backup-maintain.timer` | 每天 04:40 左右 | 按保留规则删旧快照并 `restic prune` 清掉没人用的数据块 |
| `himawari-backup-drill.timer` | 每周日 04:30 左右 | 新备份一份并上传，再从对象存储下载回来，对下载的库跑 `PRAGMA integrity_check`（完整检查）、逐表核对行数和备份时记下的一致，确认密钥目录、配置和小数据库的副本都在，最后抽查 10% 的仓库数据 |
| `himawari-restore-drill.timer` | 每周三 05:20 左右 | 接上 Cloudflare 后才跑。只用 Cloudflare 上的两份备份取回一整套，在单独隔开、不能联网、看不到服务器其他东西的地方把 Himawari 启动起来，登录进去读最近的聊天、记忆、一个附件，再读一个电脑文件；有满 21 天的上锁份时，用旧的再来一遍。恢复不出来就推送到 Andy 的 iPhone，下次试成了那条原地变成“已恢复”；中途被打断只在主对话留一行。取回走的是[取回手册](get-everything-back-runbook.md)的同一个命令 |
| `himawari-backup-check.timer` | 每 3 小时 | 超过 `pins.json` 的 `checkMaxAgeHours`（3 小时）没有一次成功的定时、上线前或手动备份，就在主对话留一行；上锁份和跟写份也都没有这 3 小时内的新备份时，才推送到 Andy 的 iPhone。没好之前不重复说，有了新备份再补一行，锁屏那条原地变成“已恢复” |
| `himawari-backup-deletions.path` | 删除名单一变就跑（systemd 盯着那个文件） | 单独上传最新的删除名单；每次备份之后也会补传一次没传上的 |
| 上线前 | 每次真正上线之前（`scripts/deploy/deploy.py`） | 备份一份 `pre-deploy` 快照；失败就不上线。备份之前先停掉 `himawari-backup.timer` 和 `himawari-backup-drill.timer`（打印 `CI_DEPLOY_BACKUP_TIMERS_PAUSED`，停不掉就以 `BACKUP_TIMERS_NOT_PAUSED` 拒绝上线），上线脚本退出时不论成功、失败还是退回都再打开它们：定时备份要是在上线迁移库时拿着库，迁移后的检查和退回都会失败（事故 I-261213-2367）。碰到定时备份正拿着备份锁时，用 `--wait-seconds 2700` 排队等它跑完（打印 `BACKUP_WAITING`），等满 45 分钟仍被占才失败。备份和出包不限磁盘带宽：带宽上限会让它们没写下去的数据排长队，线上库每次提交落盘排在后面等几秒。上线脚本在备份之前限制整台机器可积压的未落盘数据（`/etc/sysctl.d/60-himawari-writeback.conf`：`vm.dirty_background_bytes` 4 MB 起开始后台写，`vm.dirty_bytes` 最多积压 16 MB），大写入边写边落盘；按约 94 MB/s 的磁盘，线上库一次落盘最多排在约 16 MB 后面，约 0.2 秒 |

保留规则（`scripts/operations/backup/pins.json` 的 `retention`）：每小时一份留 24 份、每天一份留 7 天、每周一份留 4 周（每小时快照和 2026-12 之前的每日快照合在一起算）；上线前、手动各留最近 5 份，演练 2 份。

30 天上限（ADR 0375 决定 10）写在同一处，机外备份和本机副本分两项：

- `maxDays`：机外快照最多留几天，现在是 30（Andy 2026-12-22 看过当时的 49 份清单后同意）。每天的 `himawari-backup-maintain` 除了按份数删，还删掉超过这个天数的快照；最新的一份永远留着。
- `localMaxDays`：本机上的整库副本最多留几天，现在是 30（Andy 2026-12-30 看过当时满 30 天的 24 份清单后，同意删掉并且以后自动删）。每天的 `himawari-backup-maintain` 删掉超过这个天数的，不像机外快照那样留最新一份；正在用的数据库不在里面。去掉这一项就一份都不删。它管 `<stateRoot>` 下的 `recovery-points/`、`data/pre-migration-*`、`.raw-restore-*-original`、`data.before-restore-*`，以及各次上线证据目录里的 `*-raw-schema*`。

想先看超过 30 天的有哪些，运行 `python3 -I /usr/local/sbin/himawari-backup expiring --max-days 30`，它只列不删；运维入口的 `backup-status` 也会列出来（`OPS_BACKUP_EXPIRING` 开头的几行）。

<a id="locked-copy"></a>
### Cloudflare 上锁的那份

Oracle 账号没了，或者有人进了服务器把备份也删了，还有这一份（[ADR 0441](../adr/0441-a-second-copy-nobody-can-delete.md) 决定 4、5）。它在另一家公司 Cloudflare 的对象存储（R2）里，内容和 Oracle 那份一样，restic 密码也是同一个。

- 每小时的备份跑完后，满 20 小时没传过就再传一份（打印 `BACKUP_LOCKED_COPY`）。Oracle 和 Cloudflare 有一家连不上，另一家照样备。
- 每个文件传上去就锁 28 天，到期才自动删。锁由 Cloudflare 执行，服务器上的钥匙删不掉、也改不了锁。
- restic 会反复用旧数据块，一个仓库用太久，新备份会依赖快到期的旧块。所以每周换一个新仓库：桶里有 `0`～`7` 八个位置，`0`～`5` 按周轮流，`6`、`7` 备用（例如删账号后换了密码，这一周的位置打不开时）。每份备份至少 21 天完整可用，最多 30 天消失。
- restic 自己的占用标记（`locks/`）不上锁，不然它清不掉标记，备份超过约 22 分钟会被它自己取消。
- 超过 30 小时没有新的上锁份，在主对话留一行，不上锁屏。

桶名、天数、位置个数都在 `scripts/operations/backup/cloudflare-storage.json`。服务器上的钥匙在 `/etc/himawari-backup/rclone-cloudflare.conf`，没有这个文件时上锁份不跑。

<a id="follow-copy"></a>
### Cloudflare 上跟着写的那份

服务器突然没了时，每小时一次的备份最多会丢一小时；这一份通常只丢几秒，最多约 15 秒（[ADR 0441](../adr/0441-a-second-copy-nobody-can-delete.md) 决定 2、3）。它只有数据库和聊天删除名单，附件和电脑文件看另外两份。

- 常驻服务 `himawari-follow.service` 用 Litestream（边写边备 SQLite 数据库的程序）每 4 秒读一次写入日志，每 10 秒传一次；每天另存一份整的，留 3 天。
- 传出去之前先在服务器上加密（rclone 的 `crypt`），密码就是 restic 那个。Litestream 0.5 起自己不会加密，所以不能让它直接连 Cloudflare。
- 文件先以 `unfinished-` 开头的名字传到最上层，传完整了才改名放到正式位置，断在一半的文件不会混进来。
- 它不跟写入抢数据库：不许强行清空写入日志（`npm run check:database-log` 拦），存整份时也不挡住聊天写入。后一条靠我们给 Litestream 加的一处小修改，见[更新](#update)。
- 上线和退回停 `himawari-backup.timer` 时，它跟着停；定时器打开时跟着开。退回换了数据库文件，它认得出来，会重新存一份整的再接着跟。
- 每分钟查一次进度（`himawari-follow-check.timer`）：这次启动已满 5 分钟还落后超过 5 分钟，或者停着加刚启动合起来超过 1 小时，在主对话留一行，不上锁屏（ADR 0452）。上线会让它停几分钟，重新启动后先给它 5 分钟追上。反复落后又追上算同一件事，只说一次；追上后又连续落后超过 1 小时，再说一次。连续一个整份重传周期（24 小时）不落后才算好，主对话补一行“恢复正常了”，不推送。连不上 Cloudflare 时聊天照常，恢复后自己补传。

各个时间都在 `scripts/operations/backup/cloudflare-storage.json` 的 `follow`。没有 Cloudflare 钥匙时服务不启动。

2027-01 以前的快照（`backup-info.json` 的 `schema` 为 `himawari.offsite-backup.v2`）没有电脑，附件密文、密钥和配置在副本目录里，不在原来的路径下。它们最多 30 天后自然删掉。

2026-12-12 之前的快照是更旧的格式（`backup-info.json` 的 `schema` 为 `himawari.offsite-backup.v1`）：里面是加密的同机恢复点，不是副本，按[旧格式恢复](#restore-v1)恢复。它们按上面的保留规则在约 4 周内自然删掉。

<a id="authoritative-sources"></a>
## Authoritative Sources

- `scripts/operations/backup/himawari-backup.py`：备份、演练、查看。
- `scripts/operations/backup/install-backup.sh`：安装和更新。
- `scripts/operations/backup/sources.json`：备份哪些目录，哪些不备、为什么。
- `scripts/operations/backup/cloudflare-storage.json`、`cloudflare-storage.mjs`：Cloudflare 的两个桶、锁和钥匙。
- `scripts/operations/backup/pins.json`：rclone 版本和摘要、`sqlite3_rsync` 的 SQLite 源码版本和摘要、保留规则、定时。
- `scripts/deploy/deploy.py`：上线前备份。
- `scripts/delivery-mode/instances/andy-production.json`：服务账号、配置、状态目录等路径。
- `apps/admin-cli/src/index.ts` 和 `packages/persistence-sqlite/src/sqlite-recovery-point.ts`：同机恢复点和旧格式快照的恢复。

<a id="safety-and-preconditions"></a>
## Safety and Preconditions

- restic 密码在服务器 `/etc/himawari-backup/restic-password`（只有 root 能读）。另一份必须存在服务器之外（Andy 的密码管理器）：机器整台丢了时，没有这份密码，对象存储里的备份打不开。
- 恢复到生产会覆盖当前数据，恢复点之后写入的一切都会丢，必须先问 Andy。演练只写临时目录，不碰生产数据。
- 免费额度看账号类型（[Oracle 的说明](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm)）：只用免费额度的账号，三种存储合计 20 GB；付费账号（包括按量付费），标准存储 10 GB，超出部分每 GB 每月约 0.0255 美元。2026-12-22 备份实占约 13 GB。这个账号是哪种、备份桶是哪种存储，还没在 Oracle 控制台核对过。用量接近 15 GB 时先报告再处理。
- 副本多占一份数据库大小的本机磁盘（2026-12 约 2.1 GB）。

<a id="live-state-preflight"></a>
## Live-State Preflight

在生产机上以 root 运行，只读：

```bash
systemctl list-timers 'himawari-backup*' --no-pager
python3 -I /usr/local/sbin/himawari-backup status
journalctl -t himawari-backup -t himawari-backup-maintain -t himawari-backup-drill -n 50 --no-pager
```

<a id="procedure"></a>
## Procedure

<a id="install"></a>
### 安装（一次）

前提：Oracle 控制台里已建好桶，并给东京机建了动态组和只能管这个桶里对象的策略：

```text
Allow dynamic-group <组名> to manage objects in compartment id <区间> where target.bucket.name='<桶名>'
Allow dynamic-group <组名> to read buckets in compartment id <区间> where target.bucket.name='<桶名>'
```

然后在东京机上，用部署入口的仓库副本（`/var/lib/himawari-deploy/checkout`）以 root 运行：

```bash
bash scripts/operations/backup/install-backup.sh install --namespace <对象存储命名空间> --bucket <桶名> [--healthcheck-url-file <文件>]
python3 -I /usr/local/sbin/himawari-backup run --reason manual
python3 -I /usr/local/sbin/himawari-backup drill
```

生产机上 Magpie（模型路由程序）的设置和用量记录也要一起备份，安装时加上 `--extra-path /var/lib/magpie/.config/magpie --extra-path /etc/magpie`。区域和区间号由脚本从实例元数据读出，不用手填。如果 `/etc/himawari/config.json` 里还没有“备份加密”用途的钥匙（生产配置模板原本没有），安装脚本会在密钥目录生成 `backup-key.v1`（属主和数据加密钥匙相同，权限 600），并把它登记进配置；已有就不动。安装后把 restic 密码交给 Andy 存进密码管理器。

<a id="install-cloudflare"></a>
### 接上 Cloudflare（一次；钥匙泄露或要换时重做）

1. Andy 在 Cloudflare 开通 R2，建一把一天后作废的钥匙，权限只勾 `Workers R2 Storage: Edit` 和 `Account API Tokens: Edit`，存成 GitHub 仓库密钥 `CLOUDFLARE_BACKUP_SETUP_TOKEN`。
2. 在 GitHub 上手动运行 `Cloudflare backup` 工作流（`.github/workflows/cloudflare-backup.yml`），选 `install`。它建两个桶、上锁，做一把只能读写这两个桶的钥匙，用这把钥匙试改锁必须被拒，再装到服务器上，当场试删、试改一个上锁的小文件，都被拒才算过（`OPS_BACKUP_CLOUDFLARE delete=refused overwrite=refused readable=yes`），最后作废旧的服务器钥匙和第 1 步那把。
3. 运行 `Production ops` 的 `backup-run`，再看 `backup-status` 的 `OPS_BACKUP_LOCKED`，`count` 应该不是 0。

中途失败可以直接重跑：已有的桶和一样的锁不动；锁和配置不一样时停下，不改。

<a id="update"></a>
### 更新

每次上线时上线程序先运行新提交里的 `install-backup.sh refresh`，再停掉每小时备份和每周演练两个定时器、做上线前备份，上线结束后再打开定时器。`refresh` 做这几件事：
- 没有 `pins.json` 指定版本的 `/usr/local/bin/sqlite3_rsync` 时，下载 SQLite 官方源码包、核对 SHA-256 摘要后在本机编译（第一次约 30 秒；没有 C 编译器时先 `apt-get install gcc libc6-dev`）。
- 把 `himawari-backup.py`、`himawari-follow.py`、`himawari-restore.py` 装到 `/usr/local/sbin/`，去掉 `.py`；演练启动 Himawari 用的几个文件装到 `/usr/local/lib/himawari-restore`。
- 把 `pins.json` 的保留规则、`sources.json` 的名单和电脑目录写进 `/etc/himawari-backup/settings.json`，其余设置、密码和密钥不动。
- 按 `pins.json` 的定时重写五个定时器，以及跟写份的服务和检查。
- 接上了 Cloudflare、但没有 `pins.json` 指定版本的 `/usr/local/bin/litestream` 时，从本仓库的 GitHub release 下载并核对摘要。

Litestream 用的是官方源码加两处修改。第一处（`scripts/operations/backup/litestream/short-write-lock.patch`）：官方 0.5.20 起，存整份时从头到尾锁住数据库，650 MB 的库会让聊天写入停 2.5 秒；改成只在记下起点的一瞬间锁。0.5.19 不锁，但有悄悄丢数据的毛病，不能退回去。第二处（`scripts/operations/backup/litestream/no-upload-time-limit.patch`）：官方把传一个文件的总时间写死成 30 秒，740 MB 的库第一份整份传不完，会一直从头再传；改成不限总时间，真断了由 rclone（负责和 Cloudflare 传文件的程序）按“一分钟没有动静”掐断。升级步骤：改 `pins.json` 的 `litestream.upstream`、`version`，运行 `bash scripts/operations/backup/litestream/build.sh <空目录>`（会跑它自带的测试和我们加的那条），把打印的摘要填回 `pins.json` 推上去，`Litestream package` 工作流重新编一遍，一字不差才发布。官方哪天改好了，就删掉补丁换回官方安装包。

只单独编译 `sqlite3_rsync`：`bash scripts/operations/backup/install-backup.sh sqlite-rsync`。改 rclone 版本时重新运行上面的 `install` 命令（不会换密码）。

<a id="restore-to-production"></a>
### 从机外备份恢复到生产（要 Andy 同意）

1. 在生产机（原机或新装的机器，已装好同一版本的 Himawari）上停服务：`systemctl stop himawari-prod.service`。
2. 列快照，选一个：`python3 -I /usr/local/sbin/himawari-backup status`。新机器先按[安装](#install)装好，并把 Andy 保存的 restic 密码写进 `/etc/himawari-backup/restic-password`。
3. 下载（快照号从第 2 步取，选 `hourly`、`pre-deploy` 或 `manual` 中想要的时间点）：`RCLONE_CONFIG=/etc/himawari-backup/rclone.conf RESTIC_PASSWORD_FILE=/etc/himawari-backup/restic-password RESTIC_REPOSITORY=$(python3 -c 'import json;print(json.load(open("/etc/himawari-backup/settings.json"))["repository"])') restic restore <快照号> --target /var/lib/himawari-restore`。
下载出来的目录按原来的完整路径排。`/etc/himawari/config.json` 平时只是一个指向现用版本文件夹的链接，配置的内容另存在 `/var/lib/himawari-restore/var/lib/himawari-backup/replica/configuration.json`：下载里的那个文件是链接时，先用这一份换掉它。
4. 新机器时：把 `/var/lib/himawari-restore/etc/` 下 himawari 开头的目录放回 `/etc/`；把 `/var/lib/himawari-restore/<stateRoot>` 里除 `data/` 以外的内容放回 `<stateRoot>`；`/var/lib/himawari-restore/var/lib/himawari/workspace` 放回原处。restic 会照原来的属主编号和权限写出文件；新机器上服务账号的编号不同时，用 `chown -R <服务账号>:` 改过来。
5. 数据库副本在 `/var/lib/himawari-restore/var/lib/himawari-backup/replica/state/data/product.sqlite`。先核对：`python3 -c 'import sqlite3;c=sqlite3.connect("file:<副本路径>?immutable=1",uri=True);print(c.execute("PRAGMA integrity_check").fetchone())'` 打印 `('ok',)` 才继续。
6. 把当前数据挪开（不删）：`mv <stateRoot>/data <stateRoot>/data.before-restore-$(date -u +%Y%m%dT%H%M%SZ)`，把 `/var/lib/himawari-restore/<stateRoot>/data` 整个复制成 `<stateRoot>/data`，再把第 5 步的副本复制成 `<stateRoot>/data/product.sqlite`。属主改成服务账号（`chown -R <服务账号>: <stateRoot>/data`），目录 700、文件 600。
7. 放回最新的删除名单，免得旧备份把 Andy 删掉的聊天带回来：用第 3 步的三个环境变量运行 `restic dump latest --tag chat-deletions /var/lib/himawari-backup/chat-deletions/chat-deletions.json > <stateRoot>/data/chat-deletions.json`，属主改成服务账号、权限 600。`status` 里 `deletionListAt` 是 `null` 说明从来没删过聊天，跳过这一步。服务启动时照这份名单把已经删掉的再删一遍，然后才开始服务。
8. 其他小数据库：`…/replica/live-databases/` 下每个文件的路径就是它原来的路径，用它盖掉第 4、6 步复制回去的那一份，旁边有 `-wal` 的一起复制；没有的，删掉目标旁边旧的 `-wal` 和 `-shm`。
9. 恢复电脑（只丢了电脑文件时，只做第 1～3 步和这一步）：停 `himawari-computers.service`，对下载目录里 `var/lib/himawari-computers/computers/` 下的每一台电脑，新建一块空硬盘并挂上（大小取 `scripts/operations/computers/settings.json` 的 `computer.disk.sizeBytes`）：`truncate -s <大小> disk.img && mkfs.ext4 -q -F -m 0 disk.img && mount -o loop,nosuid,nodev disk.img home`，再用 `cp -a` 把下载的 `home/.` 复制进去，照第 8 步盖上小数据库。`projects/` 直接复制回去。原来的 `disk.img` 改名留着，确认无误后再删。
10. 启动服务，读回 `/health/ready`，再跑一次 `himawari-backup drill`。确认无误、Andy 同意后再删第 6 步挪开的旧目录和 `/var/lib/himawari-restore`。

<a id="move-to-another-server"></a>
### 换服务器（要 Andy 同意，中间停服）

两台机器不同时服务：旧的停下、最后备份一次、新的恢复、启动（[ADR 0448](../adr/0448-one-machine-one-lock-decides-who-writes.md) 决定 6）。

1. 在旧机器上停掉服务和所有定时任务：`systemctl stop himawari-prod.service 'himawari-*.timer'`。
2. 在旧机器上做最后一次备份：`python3 -I /usr/local/sbin/himawari-backup run --reason manual`，打印 `BACKUP_PASSED` 才继续，记下快照号。
3. 在旧机器上取消所有 Himawari 程序的开机自启并停掉：`systemctl disable --now $(systemctl list-unit-files 'himawari-*' --state=enabled --no-legend | cut -d" " -f1)`。再以服务账号留下“已搬走”的标记：`himawari state moved-away --config /etc/himawari/config.json --confirm MOVED_AWAY`。有了它，旧机器上的 Himawari 和维护命令都拒绝打开数据库，报 `SQLITE_STATE_ROOT_MOVED_AWAY`，免得两个 Himawari 同时办事。要放着不搬、回到旧机器时，先停掉新机器，再删掉 `<stateRoot>/.himawari-moved-away`，重新启用第 3 步取消的那些程序。
4. 在新机器上照[恢复到生产](#restore-to-production)第 2～10 步做，快照用第 2 步那一份。
5. 把域名隧道改到新机器，`/health/ready` 正常、手机连上以后才算搬完。旧机器留着不删，要删先问 Andy。

<a id="restore-v1"></a>
旧格式快照（`backup-info.json` 的 `schema` 为 `himawari.offsite-backup.v1`）的第 5、6 步换成：把 state/recovery-points/<恢复点号> 复制进 `<stateRoot>/recovery-points/`，属主改成服务账号，然后以服务账号运行 `himawari backup restore --config /etc/himawari/config.json --secret-dir <stateRoot>/secrets --backup <恢复点号> --target <stateRoot> --confirm RESTORE_<恢复点号>`。恢复后内置账号要重新登录。

<a id="same-host-recovery-point"></a>
### 同机恢复点（`himawari backup`）

机外备份不用这组命令；只有需要在本机单独拍一份或退回某份恢复点、或者恢复旧格式快照时才手动用。命令以服务账号运行，`<stateRoot>` 和密钥目录取自 `/etc/himawari/config.json`：

```bash
himawari backup create --config /etc/himawari/config.json --secret-dir <stateRoot>/secrets --backup-id <恢复点号>
himawari backup verify --config /etc/himawari/config.json --secret-dir <stateRoot>/secrets --backup <恢复点号>
himawari backup restore --config /etc/himawari/config.json --secret-dir <stateRoot>/secrets --backup <恢复点号> --target <stateRoot> --confirm RESTORE_<恢复点号>
```

- `create` 只拍 `data/product.sqlite` 的一致性副本和它引用的附件密文，放在 `<stateRoot>/recovery-points/`，保留 30 天；`runtime/`、缓存、锁、密钥、日志都不在里面。拍完当场解密核对，核对不过就不算成功。
- `verify` 会在 `recovery-points/` 下临时写一份解密后的副本，核对完删掉，所以要留出和数据库差不多大的空间。
- `restore` 要求服务已停、`--target` 正好是配置里的状态目录、确认词正好是 `RESTORE_<恢复点号>`。它先解密到临时目录核对，再把当前 `data/` 挪到一边、换上新的；中途任何一步失败都把原来的 `data/` 换回去。成功后旧 `data/` 删除，恢复点之后写入的内容全部丢失，所以恢复到生产要先问 Andy。
- 恢复只换 `data/`，不动配置、密钥、`authority.json`、程序版本和已经发生的外部动作（发出去的邮件、推送）。

<a id="verification"></a>
## Verification

- `himawari-backup run` 打印 `BACKUP_PASSED`，带快照号、库大小（`databaseBytes`）、这次上传的字节数（`uploadedBytes`）、用时（`seconds`）和行数最多的几张表。
- 同一行的 `sources`（备了哪几个目录）、`liveDatabases`（小数据库副本个数）、`databasesCopiedAsFiles`、`notCovered`（漏了几个，应为 0）和 `listedButNotHere`（登记了不备、但服务器上没有的，可以考虑从名单删掉）。
- `himawari-backup drill` 打印 `DRILL_PASSED`，说明从对象存储下载回来的那份库通过完整检查，每张表的行数和备份时记下的一致。
- `himawari-restore drill` 打印 `RESTORE_DRILL_PASSED`，说明只用 Cloudflare 就能重新跑起来；运维入口选 `backup-restore-drill` 随时跑一次。
- 改了备份程序以后，运维入口选 `backup-prove` 验收一遍：`lostSeconds` 是写到一半突然停掉时丢的秒数（超过 15 就报错），`quiet` 和 `following` 是没有跟写、有跟写时写一次数据库的耗时。它只用自己造的数据。
- `himawari-backup prove-locked` 往 Cloudflare 写一个小文件，再试着删掉和改写，都被拒、内容还在，才打印 `BACKUP_LOCK_PROVED`。
- `himawari-backup status` 的 `follow` 是跟写份：`followedAt` 是最后一次确认全部传到 Cloudflare 的时间；运维入口里是 `OPS_BACKUP_FOLLOW` 一行；紧跟着的 `OPS_BACKUP_FOLLOW_TROUBLES` 先给最近一小时报错的总次数，再按报错的种类各写一行：几次、第一次和最后一次的时间、最后一句。`OPS_BACKUP_FOLLOW_CHECKS` 是最近一小时每分钟检查各种结果的次数。
- `himawari-follow restore --target <空目录>` 从 Cloudflare 取回跟写份，做完整检查后打印 `BACKUP_FOLLOW_RESTORED`；它不碰正在用的数据库。
- `himawari-backup status` 的 `locked` 是上锁份：有几份、最老和最新的时间；运维入口里是 `OPS_BACKUP_LOCKED` 一行。
- `himawari-backup status` 里能看到 hourly、pre-deploy、drill 等快照。
- 不登录服务器也能查：在 GitHub 上手动运行 `Production ops` 工作流（`.github/workflows/production-ops.yml`，对应服务器上的 `scripts/operations/production-ops.sh`），选 `backup-status` 只读查看两个定时器、上一次备份和演练的结果，以及每种备份最近一次成功的时间（`OPS_BACKUP_LATEST` 一行，例如 `hourly=2026-12-12T03:20:40Z`），`OPS_BACKUP_LAST_RUN` 是最近一次备份的上面那几个数；选 `backup-run` 手动备份一次（上线进行中时拒绝），每 3 秒采样一次磁盘、压力和线上库落盘等待（`OPS_BACKUP_SAMPLE`，`phase=replica` 是更新副本、`phase=upload` 是上传），结尾 `OPS_BACKUP_RUN` 给出上传字节数和用时。运维入口每次都从 `main` 取最新的脚本，合并后马上能用，不用等上线。公开的运行日志里只有快照号、时间、版本目录名和错误码，没有桶名、表名、行数或报错原文。

<a id="evidence"></a>
## Evidence

结果在 systemd 日志（`journalctl -t himawari-backup -t himawari-backup-maintain -t himawari-backup-drill -t himawari-backup-check`）里。日志里只有快照号、字节数和行数，没有密码或数据内容。

出问题时怎么告诉 Andy（[ADR 0452](../adr/0452-settled-notices-leave-the-lock-screen.md)），走和服务器宕机提醒同一条路（`apps/admin-cli/src/backup-push-command.ts`，命令 `himawari push backup`，用正在服务的版本以服务账号运行）：

- 推送到 iPhone 的只有两种，都是数据真的可能丢：所有备份里最新的一份也超过 3 小时（日志 `BACKUP_NOTHING_NEW`；清单读不到时按上次读到的最新一份算，记在工作目录的 `newest-copies.json`），或者试着恢复却恢复不出来。好了以后锁屏那条原地变成“已恢复”，不响。
- 只在主对话留一行的：上线前、手动或演练前的那次备份失败（`BACKUP_FAILED`、`DRILL_FAILED`）、演练中途断了或连不上存储、读不到快照列表、有文件既没备份也没登记、某一份落后但别的份还新。
- 每小时的定时备份失败一次不说，连续超过 3 小时由检查说（`himawari-backup check --max-age-hours 3`，定时器 `himawari-backup-check.timer`）。

给 Andy 看的字里没有错误码和内部名字，错误码只在服务器日志里。这条路本身失败时日志打印 `BACKUP_ALERT_FAILED`，备份的退出码不变，下次检查再试。服务器整个停了的情况由心跳的宕机推送负责，这里不管。每次上线前 `ci-deploy.sh` 运行 `install-backup.sh refresh`，把备份程序和定时器换成这次上线的版本。安装时给了 Healthchecks.io（一个“定时没收到报平安就发邮件”的网站）地址的，失败时也推到那里。

<a id="rollback"></a>
## Rollback

- 安装出错：`systemctl disable --now himawari-backup.timer himawari-backup-maintain.timer himawari-backup-drill.timer himawari-restore-drill.timer himawari-backup-check.timer himawari-follow-check.timer himawari-follow.service`，删掉 `/etc/systemd/system/himawari-backup*`、`/etc/systemd/system/himawari-follow*`、`/etc/systemd/system/himawari-restore-drill*`、`/usr/local/sbin/himawari-follow`、`/usr/local/sbin/himawari-restore`、`/usr/local/lib/himawari-restore` 和 `/usr/local/sbin/himawari-backup`。不删 `/etc/himawari-backup/restic-password`，否则已有快照打不开。
- 恢复到生产出错：停服务，删掉换上的 `<stateRoot>/data`，把第 6 步挪开的 `data.before-restore-*` 改名回 `data`，再启动服务。旧格式恢复时 `himawari backup restore` 失败会自己把原 `data` 目录换回去（`sqlite-recovery-point.ts` 的 `restore`）。

<a id="stop-conditions"></a>
## Stop Conditions

- 演练失败（`DRILL_FAILED`）时先查原因，不删任何快照。
- restic 报密码错误（`BACKUP_PASSWORD_WRONG`）时停下：不要重新 `init`，那会让人以为旧快照没了。
- 要恢复到生产但 Andy 没同意时停下。

<a id="troubleshooting"></a>
## Troubleshooting

| 现象 | 只读排查 | 处理 |
| --- | --- | --- |
| `BACKUP_LOCKED_FAILED` | 运维入口 `backup-status` 的 `OPS_BACKUP_LOCKED`；<https://www.cloudflarestatus.com/> | 偶发的不用管，下一个小时会重试；`BACKUP_LOCKED_NO_ROOM` 是这一周的位置和两个备用都被占着，核对桶的到期规则还在不在 |
| `BACKUP_LOCK_NOT_WORKING` | `Cloudflare backup` 工作流选 `check` | 锁没生效，当事故处理；不要改锁去迁就程序 |
| 推送“Himawari 的跟写备份落后了” | `journalctl -u himawari-follow.service -n 50`；<https://www.cloudflarestatus.com/> | 多半是连不上，恢复后自己补；服务反复重启时看日志里的 `BACKUP_FOLLOW_` 错误码。`BACKUP_FOLLOW_PILED_UP` 是积压得比重存一份还大，它会自己重存 |
| `LITESTREAM_DOWNLOAD_FAILED` / `LITESTREAM_DIGEST_MISMATCH` | `curl -sIL <pins.json 里 litestream 的 url>` | release 还没发布时先跑 `Litestream package` 工作流；摘要对不上时不要改摘要绕过 |
| `BACKUP_REPOSITORY_UNREACHABLE` | `RCLONE_CONFIG=/etc/himawari-backup/rclone.conf rclone lsd himawari-oci:` | 多半是 Oracle 策略或动态组没包含这台机器；在控制台核对后重试 |
| `BACKUP_REPLICA_DAMAGED` | `ls -l /var/lib/himawari-backup/replica/state/data/` | 副本没通过完整检查；把副本目录挪开（`mv` 成带时间的名字），下次备份会重新整份同步；线上库本身用 `himawari db status` 查 |
| `BACKUP_REPLICA_NOT_SETTLED` | 同上，看有没有非空的 `product.sqlite-wal` | `sqlite3_rsync` 中途被打断留下了日志；同上挪开副本目录 |
| 推送失败日志 `BACKUP_ALERT_FAILED BACKUP_CLI_MISSING` | `grep -o '/opt/himawari/releases/[^ ]*' /etc/systemd/system/himawari-prod.service` | 服务单元里没有在用版本，推送发不出；备份本身不受影响 |
| 上线报 `BACKUP_REFRESH_FAILED`，日志有 `SQLITE_DOWNLOAD_FAILED` / `SQLITE_DIGEST_MISMATCH` / `SQLITE_RSYNC_BUILD_FAILED` | `curl -sI <pins.json 里的 url>` | 下载不到或摘要对不上时不要改摘要绕过；核对 sqlite.org 公布的版本后改 `pins.json` 再上线 |
| 上线报 `CI_DEPLOY_REFUSED BACKUP_TIMERS_NOT_PAUSED` | `systemctl status himawari-backup.timer himawari-backup-drill.timer` | 定时器停不下来，上线没有开始；查 systemd 报错，修好后重新上线 |
| 推送“有文件没备份”，日志有 `BACKUP_NOT_COVERED` | `journalctl -t himawari-backup --since today \| grep NOT_COVERED` | 该备的查备份程序为什么漏；确实不用备的，在 `sources.json` 登记并写原因 |
| `BACKUP_FILES_UNREADABLE` | 报错里的文件路径，`ls -l` 看它还在不在、磁盘有没有读错误 | 文件还在却读不出来，这次备份算失败；修好文件或磁盘再跑 |
| `BACKUP_COMPUTER_DISKS_UNREADABLE` | `systemctl status himawari-computers.service`，`dmesg \| tail` | 有一台电脑的硬盘打不开；先查那块硬盘，不要登记成“不备”绕过 |
| `BACKUP_ALREADY_RUNNING` | `systemctl status himawari-backup.service` | 等前一次跑完；上线前备份已经自己等过 45 分钟，仍出现说明前一次卡住了，查它的日志 |
| 上线报 `CI_DEPLOY_REFUSED BACKUP_FAILED` | 同上几条 | 先修好备份再上线；不要跳过 |
| `RECOVERY_POINT_TARGET_NOT_STOPPED` | `systemctl is-active himawari-prod.service` | 先停服务再恢复；不要删状态目录里的锁 |
| `RECOVERY_POINT_AUTHENTICATION_FAILED`、`RECOVERY_POINT_DIGEST_MISMATCH`、`RECOVERY_POINT_PAYLOAD_INVALID`、`RECOVERY_POINT_SQLITE_CORRUPT` | 记下恢复点号和报错，不改恢复点文件 | 这份恢复点不能用，换另一份 |
| `RECOVERY_POINT_SCHEMA_MISMATCH` | `himawari db status --config /etc/himawari/config.json` | 恢复点和当前程序的数据库版本不同，要用拍它时的那个版本恢复 |
