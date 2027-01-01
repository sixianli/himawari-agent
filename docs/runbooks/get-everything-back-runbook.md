---
status: active
document_type: runbook
execution_risk: critical
supersedes: ""
superseded_by: ""
covers: "scripts/operations/backup/himawari-restore.py, scripts/operations/backup/start-and-read.mjs, scripts/operations/backup/install-backup.sh"
verified_at: "b4f78ec69b54fd981dc2f8c25d1562d3ebbbdce8"
date: "2027-01-01"
---

# 取回手册：服务器和 Oracle 都没了，怎么把 Himawari 找回来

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

只用 Cloudflare 上的两份备份，在一台新机器上把聊天、记忆、文件和电脑全部找回来（[ADR 0441](../adr/0441-a-second-copy-nobody-can-delete.md) 决定 8、9）。数据库通常只丢几秒，电脑里的文件最多丢一天。每周的演练（`himawari-restore-drill.timer`）走的就是第 3 步的同一个命令，所以这一页每周都有人试。

原服务器还在、只想退回某个时间点时，用[机外备份 Runbook](production-offsite-backup-runbook.md#restore-to-production)，那边每小时有一份。

<a id="authoritative-sources"></a>
## Authoritative Sources

- `scripts/operations/backup/himawari-restore.py`：取回和演练的程序。
- `scripts/operations/backup/start-and-read.mjs`：启动取回的 Himawari，像手机那样登录，读最近的聊天、记忆和一个附件。
- `scripts/operations/backup/install-backup.sh` 的 `restore-only`：在新机器上只装取回要用的程序，不用 Oracle。

<a id="safety-and-preconditions"></a>
## Safety and Preconditions

要有三样：

1. Andy 存在密码管理器里的 restic 密码（restic 是加密备份的程序）。没有它，谁都打不开备份。
2. Andy 的 Cloudflare 登录。
3. 一台按[安装 Runbook](install-start-stop-runbook.md) 装好 Himawari 的新机器，上面还没有要留的数据。

密码和钥匙只写进新机器上的文件，不贴进聊天或日志。取回只读 Cloudflare，不改也不删那里的任何东西。

<a id="live-state-preflight"></a>
## Live-State Preflight

- `systemctl is-active himawari-prod.service`，确认是新机器，不是还在用的那台。
- `df -h /var/lib`，空闲至少是数据的两倍再加一成；不够时程序会停下报 `RESTORE_NO_ROOM`。

<a id="procedure"></a>
## Procedure

以 root 在新机器的仓库目录里做：

1. **做一把只能读的钥匙。** 打开 [Cloudflare 的 R2 页](https://dash.cloudflare.com/?to=/:account/r2/overview)，点 `Manage API tokens`，建一把 `Object Read only`、只选 `himawari-backup-locked` 和 `himawari-backup-follow` 两个桶的钥匙。把账号编号和它给的两串字写进新机器的 `/root/cloudflare-key.json`（权限 600）：`{"accountId":"…","accessKeyId":"…","secretAccessKey":"…"}`。
2. **装取回程序。** 把 restic 密码写进 `/etc/himawari-backup/restic-password`（目录 700、文件 600），然后：

   ```bash
   bash scripts/operations/backup/install-backup.sh restore-only < /root/cloudflare-key.json
   himawari-restore list
   ```

3. **取回来。** 默认取最新的；想要更早的，加 `--at-least-days-old <天数>`，那时数据库用当天的，删除名单和钥匙仍用最新的。

   ```bash
   himawari-restore fetch --into /var/lib/himawari-restore
   ```

   取回的目录里每样东西都在原来的位置上，例如 `/var/lib/himawari-restore/etc/himawari/config.json`。数据库已经查过完整，小数据库和删除名单也已经放好。
4. **放回去。**

   ```bash
   systemctl stop himawari-prod.service himawari-computers.service
   mv /var/lib/himawari/state/data /var/lib/himawari/state/data.before-restore-$(date -u +%Y%m%dT%H%M%SZ)
   cp -a /var/lib/himawari-restore/var/lib/himawari/. /var/lib/himawari/
   cp -a /var/lib/himawari-restore/etc/himawari/. /etc/himawari/
   chown -R himawari-prod: /var/lib/himawari
   ```

   取回目录里还有别的 `etc/himawari-*` 时，照样复制回去。电脑照[机外备份 Runbook 第 9 步](production-offsite-backup-runbook.md#restore-to-production)放回。
5. **启动。** `systemctl start himawari-computers.service himawari-prod.service`。启动时它会照删除名单把已经删掉的聊天再删一遍，然后才开始服务。
6. **收尾。** 把域名指向新机器；按[机外备份 Runbook](production-offsite-backup-runbook.md#install) 重新装好备份；删掉 `/root/cloudflare-key.json`，并在 Cloudflare 作废第 1 步那把钥匙。

<a id="verification"></a>
## Verification

- 第 3 步打印 `RESTORE_FETCHED`，`takenAt` 是这份备份的时间，`database` 是 `follow` 表示数据库来自几秒前的那份。
- `/health/ready` 返回 200；手机上能看到最近的聊天和记忆，能打开一个附件和一个电脑文件。
- 平时想试一遍而不动正在用的数据：`Production ops` 工作流选 `backup-restore-drill`，看 `OPS_BACKUP_RESTORE_DRILL state=passed`。

<a id="evidence"></a>
## Evidence

演练的结果在 `journalctl -t himawari-restore-drill`（`RESTORE_DRILL_PASSED`），运维入口的 `backup-status` 里是 `OPS_BACKUP_RESTORE_DRILL` 和 `OPS_BACKUP_RESTORED` 两种行。里面只有时间、个数和字节数，没有聊天内容。

<a id="rollback"></a>
## Rollback

第 4 步放错了：停服务，把 `/var/lib/himawari/state/data` 挪开，把 `data.before-restore-*` 改回 `data`，再启动。取回目录和 Cloudflare 上的备份都没有变，可以从第 4 步重来。

<a id="stop-conditions"></a>
## Stop Conditions

- 机器上还有在用的数据，而 Andy 没有同意换掉它。
- `himawari-restore list` 一份都不列，先查第 1 步的钥匙和第 2 步的密码，不要重新建仓库。

<a id="troubleshooting"></a>
## Troubleshooting

| 现象 | 只读排查 | 处理 |
| --- | --- | --- |
| `RESTORE_NOTHING_THERE` | `himawari-restore list` | 没有那么旧的备份，减小 `--at-least-days-old`；一份都没有时查钥匙和密码 |
| `BACKUP_REPOSITORY_UNREACHABLE` | <https://www.cloudflarestatus.com/> | 钥匙没选对两个桶，或 Cloudflare 暂时连不上 |
| `RESTORE_TARGET_NOT_EMPTY` | `ls /var/lib/himawari-restore` | 上一次取回留下的；确认不用后换一个空目录 |
| 演练报 `RESTORED_COPY_DID_NOT_RUN`、`READ_BACK_NEVER_READY` | `journalctl -t himawari-restore-drill -n 200` | 取回来了但启动不了。当事故处理：真出事时也会启动不了 |
| 演练报 `RESTORED_COPY_IS_MISSING_SOMETHING` | 同上，报错里写了缺哪一种 | 备份里本来有、取回后读不到；当事故处理 |
| `RESTORE_DRILL_CUT_OFF` | `journalctl -u himawari-restore-drill.service -n 50` | 演练到一半被打断（多半是服务器重启）；手动再跑一次 |
