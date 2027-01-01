---
status: active
document_type: runbook
execution_risk: critical
supersedes: ""
superseded_by: ""
date: "2026-12-22"
covers: "scripts/operations/account/**, packages/platform-node/src/account-deletion.ts, apps/agent-service/src/closed-account-runtime.ts"
verified_at: "2f0f9f248a3a71295db329d8919a2e182c27e8a9"
---

# 删账号后清空服务器 Runbook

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

主人在手机上点“删除账号”并刷脸后，服务器做什么、怎么看它做到哪一步、哪几件事程序做不了要人来做。

- 前 7 天：服务只留登录，别的请求一律回 `DEVICE_ACCOUNT_CLOSED`；所有设备退出登录，不提醒、不收新东西。用通行密钥登录就全部恢复。
- 满 7 天：服务不再接受登录，先请每个连着的应用作废授权；连不上的应用重试，最多等 24 小时。
- 之后由 `himawari-account-erase` 清空。它是一个用 root（系统最高权限的账号）跑的小程序，服务自己没有删备份的权限。它自己从第一次看到请求起也数满 7 天，所以服务就算被人骗着写了一个假日期，备份也不会提前没。

不适用：删几轮聊天（在 App 里做）；只断开一台设备（App 的“设备”页）。

<a id="authoritative-sources"></a>
## Authoritative Sources

- 决定：ADR 0375 决定 11 到 13。
- 清空的步骤和顺序：`scripts/operations/account/himawari-account-erase.py`；哪些东西留下、为什么：`scripts/operations/account/settings.json` 的 `keepInStateRoot`。没写在里面的一律删，以后新加的目录也一样。
- 停用期间的服务：`apps/agent-service/src/closed-account-runtime.ts`。

<a id="safety-and-preconditions"></a>
## Safety and Preconditions

- **清空不能反悔。** 装了 Cloudflare 上锁份时，还剩那一份，谁也没法提前删，最迟 30 天自己消失，密码也已经从服务器上删掉（[ADR 0441](../adr/0441-a-second-copy-nobody-can-delete.md) 决定 10）；别的备份都不留。 只在测试机上试；生产上只由主人自己在手机上发起，不替他写 `account-deletion.json`。
- 清空期间备份停下：`himawari-backup` 打印 `BACKUP_ACCOUNT_ERASING`、退出码 75，所以这时上线会在上线前备份那一步停住，等清空完再上线。
- 停用的 7 天里也不要上线：新版本要等后台进程就绪才算成功，停用时后台进程不启动，上线会失败并退回旧版本。

<a id="live-state-preflight"></a>
## Live-State Preflight

`python3 -I /usr/local/sbin/himawari-account-erase status` 只读不改：`asked` 说有没有人请求删，`progress` 里 `firstSeenAt` 是 root 第一次看到的时间，出现 `beganAt` 就是已经开始清空。

<a id="procedure"></a>
## Procedure

1. 程序自己每 5 分钟看一次（`himawari-account-erase.timer`），`account-deletion.json` 一变也会立刻看，不用人启动。清空按这个顺序做，做完一步记一步，失败就从那一步再来：删机外备份（上锁份除外）和跟写份，并换新的备份密码；删电脑的容器和磁盘；停服务，删数据目录；重新初始化、换新的加密钥匙；启动服务，确认可用，恢复备份。
2. 程序做不了、要人做的：
   - Himawari 自己的邮箱收信在 Cloudflare 那边：手动运行 GitHub 工作流 “Cloudflare mail”，模式选 `close`。
   - 对象存储桶如果开过“版本保留”，旧版本要在 Oracle 控制台删。它们是用旧密码加密的，旧密码在服务器上已经删掉；主人自己另存的那份旧密码也要删。
   - 新的备份密码在 `/etc/himawari-backup/restic-password`，继续用这台机器的话，让主人重新存一份。
   - 写项目用的 GitHub App（在 GitHub 上登记的一个程序身份）：程序会把它从主人的 GitHub 账号上卸掉、撤掉它在仓库里装的通知；这个身份本身还登记在主人的 GitHub 开发者设置里，不再用就在那里删掉。仓库是主人的，不动。
   - 办过替主人打电话的号码，要在电话公司那边退，不退会照旧按月收费。
   - 模型服务方自己的日志、已经发出去的邮件和建好的日程，删不掉，App 的说明页也这样写。
3. 主人想重新开始：在生产机上生成设置码，和新装时一样（[安装与启停 Runbook](install-start-stop-runbook.md)）。

<a id="verification"></a>
## Verification

- `journalctl -t himawari-account-erase` 最后一行是 `ACCOUNT_ERASE_DONE`。只有全部步骤做完、服务重新可用才会打印。
- `account-deletion.json` 里 `closing` 是 `null`、`erasedAt` 有时间。
- `himawari-backup status` 里没有清空之前的快照。

<a id="evidence"></a>
## Evidence

只记 `ACCOUNT_ERASE_` 开头的行。它们只有步骤名、时间和报错，没有用户内容。

<a id="rollback"></a>
## Rollback

到期之前：主人用通行密钥登录。`beganAt` 出现之后没有回退。

<a id="stop-conditions"></a>
## Stop Conditions

- `ACCOUNT_ERASE_LAYOUT_UNKNOWN`：数据目录的上一级不属于服务账号，里面可能有别人的文件，程序不动手。先查清那台机器是怎么装的。

<a id="troubleshooting"></a>
## Troubleshooting

- `ACCOUNT_ERASE_WILL_RETRY <步骤>`：那一步失败，后面跟着原因，5 分钟后自动再试。反复失败时按原因处理，不手动改 `/var/lib/himawari-account-erase/progress.json`，也不手动删 `kept` 目录：服务器自己的凭据这时只在那里。
- `ACCOUNT_ERASE_BUSY`：正在上线或做运维，让开了，下次再来。
- `ACCOUNT_ERASE_APPS_NOT_CONFIRMED`：应用授权过了两天仍没确认作废，照样清空。没作废的授权要主人在那个应用的设置里自己取消。
