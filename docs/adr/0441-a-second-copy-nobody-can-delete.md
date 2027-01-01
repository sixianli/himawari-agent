---
status: active
document_type: adr
decision_status: accepted
approved_version: "7a04b4d20e0f"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrHPBXMjg29Dssy2UFXxLtdY"
approved_at: "2026-12-31T17:50:20Z"
approved_choice: "三样都做"
supersedes: ""
superseded_by: ""
amends: "docs/adr/0375-take-everything-with-you-and-delete-chats-or-the-whole-account.md"
date: "2026-12-31"
covers: "scripts/operations/backup/*, scripts/delivery-mode/ci-deploy.sh"
verified_at: f484269bf883e18d1e671609ce14c70ebb16db3a
---

# ADR 0441：另一家存一份删不掉的备份，数据库边写边存，新东西自动进备份

<a id="ask"></a>

## 要定什么

**同不同意在你已有的 Cloudflare 账号里再放两份备份：一份每隔约 10 秒跟着数据库走，一份 28 天内谁都改不了、删不掉。电脑里的文件和项目也一起进备份。**

每月估计 0～0.2 美元。同意后你要亲手做两步，见[要你动手的](#by-hand)。

```mermaid
flowchart LR
  S[东京服务器<br/>聊天、记忆、文件、电脑]
  S -->|每小时，已有| O[Oracle<br/>留 30 天]
  S -->|约 10 秒，新| L[Cloudflare 跟写份<br/>留 3 天]
  S -->|每天，新| K[Cloudflare 上锁份<br/>28 天删不掉，到期自动删]
  L --> R[每周演练：<br/>只用 Cloudflare 重新跑起来]
  K --> R
```

| 出了什么事 | 现在丢多少 | 做完丢多少 |
| --- | --- | --- |
| 服务器坏了 | 最多约 100 分钟 | 约 10 秒；文件和电脑最多约 1 小时 |
| Oracle 账号没了 | **全部** | 数据库约 10 秒；文件和电脑最多一天 |
| 有人进了服务器，把备份也删了 | **全部** | 最多一天 |
| 程序写坏了数据，过几天才发现 | 能退回 30 天内 | 一样，多一份能退 |
| 电脑里的文件和项目丢了 | **全部** | 最多约 1 小时 |

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做。** 用户平时什么都看不到，只在出事时发现数据还在。

- Google：软删除、备份、早发现，三层一起用，并且说复制不等于能恢复，“replication and redundancy are not recoverability”（<https://sre.google/sre-book/data-integrity/>）。
- AWS：备份放进另一个账号、上锁的库，并定期真的恢复一次（<https://docs.aws.amazon.com/wellarchitected/latest/framework/rel_backing_up_data_secured_backups_data.html>）。

**根因还是表面。** 根因有三个，各治一个：

- 备份和服务器在同一个账号，服务器还有权删它。改成另一家，并由那一家上锁。
- 备份靠一张“要备什么”的名单，没写进去的就漏，电脑里的文件就是这样漏的。改成默认全备，不备的才要登记。
- 演练只看数据库打不打得开。改成真的重新跑起来。

<a id="premises"></a>

## 前提

| 前提 | 来源 |
| --- | --- |
| 两份备份之间近两天最长 102 分钟；近 8 天没有失败 | 生产记录，12-31，运维 request-shapes-restore 和 backup-status |
| 备份桶和服务器在同一个 Oracle 账号 | [安装脚本 218 行](https://github.com/sixianli/himawari-agent/blob/f484269bf8/scripts/operations/backup/install-backup.sh#L218)：账号位置取自服务器自己的信息 |
| 备份只收名单上的东西 | [备份脚本 208 行起](https://github.com/sixianli/himawari-agent/blob/f484269bf8/scripts/operations/backup/himawari-backup.py#L208)的 `refresh_files` |
| 演练不启动 Himawari | [备份脚本 446 行起](https://github.com/sixianli/himawari-agent/blob/f484269bf8/scripts/operations/backup/himawari-backup.py#L446)的 `drill` |
| 备份最多留 30 天；删账号时删掉全部备份 | [ADR 0375](0375-take-everything-with-you-and-delete-chats-or-the-whole-account.md)：“备份最多留 30 天”、“删掉数据库、文件、它的电脑、加密钥匙和全部备份” |
| Cloudflare 的存储（R2）能上锁，锁比自动清理优先 | “prevent the deletion and overwriting of objects”、“Bucket lock rules take precedence over lifecycle rules”（<https://developers.cloudflare.com/r2/buckets/bucket-locks/>） |
| 到期的东西通常 24 小时内删掉 | “typically be removed from a bucket within 24 hours”（<https://developers.cloudflare.com/r2/buckets/object-lifecycles/>） |
| 每月免费 10 GB、100 万次写；超出每 GB 0.0185 美元、每百万次写 4.5 美元；取回不收流量费 | <https://developers.cloudflare.com/r2/pricing/> |
| 钥匙能限定只读写指定的桶，改桶的设置要管理员钥匙 | <https://developers.cloudflare.com/r2/api/tokens/> |
| 你已经有 Cloudflare 账号 | [邮箱的配置](https://github.com/sixianli/himawari-agent/blob/f484269bf8/scripts/mail/cloudflare-mail.json)在用它 |

**试跑过的**（云端机器、600 MB 假数据、本地文件夹代替 Cloudflare。真的 Cloudflare 和生产机都还没试）：

| 试什么 | 结果 |
| --- | --- |
| 边写边存会不会拖慢聊天（每秒约 50 次写） | 每次写入中位 0.6 变 0.8 毫秒，99% 在 2.6 毫秒内 |
| 突然断掉再恢复，每 5 秒传一次 | 6.4 秒恢复好，丢 5 秒，数据库检查通过 |
| 换回旧数据库（上线失败退回时会这样） | 重新接上后，恢复出来和换回后的库一条不差 |
| 存的地方不让删，备份程序还能不能用 | 连备 3 次都成功，也能恢复；清理旧备份被拒。它自己的占用标记也删不掉，所以检查时要用不占用的方式 |
| 有程序强行清空数据库的写入日志 | **写入卡住 5 秒**，所以要禁止，见决定 3 |

<a id="decisions"></a>

## 决定

**存在哪**

1. **Oracle 那份照旧，每小时一次，留 30 天。** 它恢复最全、最快。
2. **Cloudflare 跟写份：数据库每约 10 秒传一次新写的内容，留 3 天。** 用开源工具 Litestream（专门边写边备 SQLite 数据库的程序），传出去之前先加密。落后超过 5 分钟就给你发提醒。连不上时聊天照常，恢复后补传。
3. **不许拖慢聊天。** 禁止任何程序在运行中强行清空写入日志，Litestream 自带的这一项也关掉，检查里拦住。上线退回旧数据库时，先停跟写，换完重新存一份整的再接着跟。
4. **Cloudflare 上锁份：每天一次，全部数据。** 每个文件上锁 28 天，满 28 天自动删，通常再过一天内消失，所以不超过 30 天。**每周换一个新仓库**：备份会把没变的内容只存一次，不换的话，旧内容不是被提前删掉，就是一直留过 30 天。这样每天那份至少能用 21 天。
5. **服务器的钥匙只能读写这两个桶，改不了锁。** 建桶、上锁用的是另一把一天就作废的钥匙，不放在服务器上。

**存什么**

6. **默认全备。** Himawari 的数据目录和每台电脑整个进备份，包括以后新加的种类。不备的要在一张表里写明理由，例如模型文件、安装包、临时上传、网页缓存、备份自己的本机副本。表里的条目不存在了，或者没写理由，检查就变红。备份后还会拿实际目录对一遍，有东西既没备、也没登记，就报警。
7. **电脑的文件夹、项目和它装的东西都备。** 直接读，不先复制一份。里面的小数据库用数据库自己的办法抄，免得抄到一半。

**怎么取回**

8. **每周在东京机器上真的恢复一次。** 单独隔开的环境，不给它用服务器上的数据和钥匙，不能联网发东西。只从 Cloudflare 取，恢复、照删除名单再删一遍，把 Himawari 启动起来，读到最近的聊天、记忆、一个附件、一个电脑文件才算过。没过就提醒你。
9. **密码还用你 11 月存进密码管理器的那个，** 不多一个要保管的。服务器和 Oracle 都没了时，靠它和你的 Cloudflare 登录就能取回。取回的步骤写成一页手册，演练走的就是那一页。
10. **删账号改一处。** 上锁份没法立刻删，改成：当场删掉其余备份和服务器上的密码，上锁份最迟 30 天自己消失。删账号那页照实写。删聊天的承诺不变，仍是最多再留 30 天。

<a id="gaps"></a>

## 查出来的每个缺口

| 缺口 | 补不补 | 为什么 |
| --- | --- | --- |
| 服务器有权删掉备份 | **补** | 决定 4、5。Oracle 那份仍然能删，因为它每晚要清理满 30 天的 |
| 两份之间最长 102 分钟 | **补** | 决定 2。文件和电脑仍是每小时，因为它们变得少 |
| 没试过整个跑起来 | **补** | 决定 8 |
| 云端浏览器的登录 | **补** | 不补的话，换机器后每个网站都要重新登录。只去掉网页缓存。有的网站可能仍会要求重新登录 |
| 手机里的声纹 | **不补** | 它只留在手机上，是为了不外传。换手机重念 3 句话就有 |
| 手机里没发出去的消息 | **不补** | 发出去就在服务器上了。没发出去时丢手机，这几条会丢 |

<a id="by-hand"></a>

## 要你动手的

同意以后做，约几分钟：

1. 打开 [Cloudflare 的 R2 页](https://dash.cloudflare.com/?to=/:account/r2/overview)，按页面开通。它走结账流程，可能要绑卡，不超免费额度不扣钱。
2. 在 [Cloudflare 的钥匙页](https://dash.cloudflare.com/?to=/:account/api-tokens)建一把一天后作废的钥匙，贴到 [GitHub 的密钥页](https://github.com/sixianli/himawari-agent/settings/secrets/actions/new)。到时给你的链接会先把权限勾好（<https://developers.cloudflare.com/fundamentals/api/how-to/account-owned-token-template/>），名字也写好。**不要贴在聊天里。**

其余的建桶、上锁、换成小权限钥匙，都由程序做。

<a id="acceptance"></a>

## 怎么算做好

- 上线前后各看一天：聊天写入 99% 的耗时不多于原来的 1.5 倍；没有因为备份卡住超过 1 秒的写入。
- 用服务器自己的钥匙去删、去覆盖上锁份，都被拒；读得到。
- 正在写时突然停掉 Litestream，从真的 Cloudflare 恢复，丢的不超过 15 秒。传到一半断掉，也恢复得出来。
- 每小时的 Oracle 备份和跟写同时跑，两份都恢复得出来。
- 放一个没登记的新目录，它会进备份；反过来，登记了不备的不会进。
- 决定 8 的演练在生产上过一次，取一份 21 天前的也过一次。
- 删一段测试聊天，30 天后三处都找不到。

做不到其中一条，就停下来告诉你，不硬上。

<a id="cost"></a>

## 每月多少钱

| | 估计 |
| --- | --- |
| 上锁份 | 约 5 份底子加 28 天的变化，8～17 GB |
| 跟写份 | 约 3 GB |
| 写的次数 | 约 35 万次，免费 100 万次 |
| **合计** | **11～20 GB，减去免费 10 GB，约 0～0.2 美元** |

按现在数据库 0.6 GB 估的，数据每长一倍，容量也约长一倍。上线后用真实用量重算；估到每月会超过 1 美元就告诉你。Oracle 现在每月约 19 日元，几乎不变。

<a id="risk"></a>

## 代价和风险

- 你自己也不能提前删掉上锁份，除非登录 Cloudflare 手动拆锁。
- 有人同时拿到你的 Cloudflare 登录和服务器，仍能全删。请给 Cloudflare 开两步验证。
- 备份里多了网站的登录信息。它是加密的，但密码和 Cloudflare 登录同时泄露就能打开。
- 密码丢了，而服务器也没了，备份就打不开。

<a id="options"></a>

## 放弃的做法

- **只在 Oracle 上锁：** 账号没了还是全没。
- **新开一家存储（如 Backblaze）：** 能用，但你要多开一个账号，好处和 Cloudflare 一样。
- **每分钟整库同步一次：** 比每次只传新写的内容费机器，丢的还更多。
- **上锁份一直用一个仓库：** 守不住“最多 30 天”。
- **上锁份每小时一次：** 容量约多 20 倍，每月约 2 美元起，只在有人闯进服务器时才多救回几小时。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/tooling/install-backup.test.mjs`「refresh puts the deployed backup tool in place, runs it every hour and takes the retention policy from the pins without touching anything else」；`test/tooling/himawari-backup-replica.test.mjs`「deletes older backups and copies on the machine under the shipped limits, and the app says the same number of days」 | |
| 2 | 已做 | `test/tooling/himawari-follow.test.mjs`「has every message that was written, the list of deleted chats, and nothing readable」；`test/tooling/himawari-follow.test.mjs`「never leaves half a file behind when it is cut off in the middle of sending one」；`test/tooling/himawari-follow.test.mjs`「loses at most a few seconds when everything is killed while messages are being written」；`test/tooling/himawari-follow.test.mjs`「lets writing go on while Cloudflare is away, says it is behind once, and catches up by itself」 | |
| 3 | 已做 | `test/tooling/himawari-follow.test.mjs`「never forces the database's log empty」；`npm run check:database-log`；`scripts/operations/backup/litestream/short-write-lock.patch` 里的 `TestDB_SnapshotLetsWritersContinue`。上线后、退回换库后都能恢复出当时的库，由上线演练在真机器上核对（`REHEARSAL_FOLLOW_RESTORED`） | |
| 4 | 已做 | `test/tooling/himawari-backup-locked-weeks.test.mjs`「starts a new repository every week, never keeps anything past the lock, and always has 21 days to go back to」；`test/tooling/cloudflare-storage.test.mjs`「makes both buckets, locks every part restic must never lose for 28 days and lets restic drop its own locks」 | |
| 5 | 已做 | `test/tooling/cloudflare-storage.test.mjs`「makes a key for these two buckets only, checks it cannot change the locks, and revokes the older key and the setup key」；`test/tooling/himawari-backup-locked.test.mjs`「proves with the server's own key that a locked object can be neither deleted nor replaced」。真 Cloudflare 上由 `Cloudflare backup` 工作流的 `install` 当场试删、试改 | |
| 6 | 已做 | `test/tooling/himawari-backup-everything.test.mjs`「takes a folder nobody registered, a whole new Himawari folder, and a computer's files as they are」；`test/tooling/himawari-backup-everything.test.mjs`「REVERSE: leaves out what is listed, and says which listed places are not here」；`test/tooling/himawari-backup-everything.test.mjs`「says so when a file is neither in the backup nor listed, and tells it once」；`npm run check:backup-sources` | |
| 7 | 已做 | `test/tooling/himawari-backup-everything.test.mjs`「copies small databases whole while they are being written, on the server and inside a computer」；`test/tooling/himawari-backup-everything.test.mjs`「does not follow a link out of a computer」。没挂上的电脑硬盘由上线演练的 erase-account 一步在真机器上核对（`REHEARSAL_EVERYTHING_BACKED_UP`） | |
| 8 | 已做 | `test/tooling/himawari-restore.test.mjs`「runs the newest data in a place with nothing else of the server's and no way out, and the 21-day-old data too」；`test/integration/production-http-composition-process.test.ts`「[ADR-0441] 从备份取回的 Himawari 自己启动起来，像手机那样登录进去，读到最近的聊天、记忆和一个附件」。在真机器上隔开、启动、读回由上线演练核对（`REHEARSAL_RESTORED`） | |
| 9 | 已做 | [取回手册](../runbooks/get-everything-back-runbook.md)；`test/tooling/install-backup.test.mjs`「[ADR-0441] makes a new machine able to fetch the data with only the kept password and a Cloudflare key, without Oracle」 | |
| 10 | 已做 | `test/tooling/account-erase.test.mjs`「到期就把库、文件、电脑、备份全删掉，只留服务器自己的东西，钥匙换新，服务重新可用」；`test/tooling/himawari-backup-locked.test.mjs`「tells the app how many days locked copies stay, only while there can be any」；`test/integration/account-closing.test.ts`「[ADR-0441] says by when the locked backups are gone too, before closing and after erasing」；`clients/apple/App/UITests/SettingsPagesTests.swift` 的 `testDeletingTheAccountSaysWhatGoesWhenAndLetsYouExportFirst` | |
