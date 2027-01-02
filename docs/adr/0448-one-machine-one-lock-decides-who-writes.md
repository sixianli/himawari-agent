---
status: active
document_type: adr
decision_status: accepted
approved_version: "5675c099197d"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrCvYsgdUTi4pMngTnFf7J6f"
approved_at: "2027-01-01T14:24:58Z"
approved_choice: "同意,照方案改"
supersedes: ""
superseded_by: ""
amends: "docs/adr/0296-foundational-architecture-principles.md, docs/adr/0333-background-memory-work-runs-on-its-own-lease-not-on-a-chat-turn.md, docs/adr/0351-deploys-hand-over-to-the-new-version-without-the-app-noticing.md"
date: "2027-01-01"
covers: "apps/agent-service/src/running-service.ts, packages/persistence-sqlite/src/state-root-lock.ts, packages/persistence-sqlite/src/sqlite-service-start.ts, apps/admin-cli/src/index.ts"
implementation: in_progress
verified_at: 6403af0ad891311126c92d5adc4be0f1c88578d7
---

# ADR 0448：谁能写数据库，由这台机器的系统锁说了算

<a id="ask"></a>

## 要定什么

**同意以后不做“两台服务器在线交接”，谁能写数据库只由这台机器的系统锁决定。** 换服务器时改成：旧的停下、备份、在新的上恢复，中间停服一会儿。你看到的变化：服务万一崩溃，少等 20 到 30 秒就回来；平时聊天不会变快。一页图：<https://claude.ai/artifact/RbDzHLkCcUt1GbKecZ8gM7>。

<a id="contents"></a>

## 阅读导航

- [两个问题的回答](#answers)
- [现在有什么问题](#problems)
- [前提](#premises)
- [决定](#decisions)
- [实现对照](#implementation)
- [分三步做](#delivery)
- [放弃的做法](#rejected)
- [代价](#consequences)

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做。** ChatGPT 和 Claude 没有公开这一层，用户也看不到。公开的工程资料分得很清楚：

- **多台机器抢同一份数据**，才需要会过期的凭证加递增编号。因为拿着凭证的机器可能卡住，凭证过期了它自己不知道，醒来接着写（<https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html>）。
- **一台机器上的一个数据文件**，用系统的文件锁。bbolt（etcd 用的数据库）的说明：“Bolt obtains a file lock on the data file so multiple processes cannot open the same database at the same time.”（<https://github.com/etcd-io/bbolt>）。

我们是第二种，却做了第一种的整套。

**根因还是表面。** 根因。系统锁不会过期：程序活着就一直占着，死了系统立刻放开。所以“凭证过期、别人接手、旧的醒来乱写”这件事根本不会发生，用来防它的续期、编号、逐次核对也就不用了。只把核对变快或把 30 秒调长，都是表面修补。

<a id="problems"></a>

## 现在有什么问题

- **自己把自己停掉。** 生产 30 天里服务 12 次被判“失去写权”而退出，11 次是因为自己忙、没赶上 30 秒续期，另 1 次没查清；那时只有这一台机器。12 月 24 日已经改成“没人接手就不算丢”，但这套机制还在，代码还得一直防着它。
- **崩溃后白等。** 旧进程死了，新进程要等它的凭证到期，最长 30 秒。
- **现在那把锁有漏洞。** 它是自己写的：在文件夹里记下进程号。实测两种情况会一直占着、服务起不来，要人去删：断电重启后那个进程号被别的程序用了；机器改了名字。
- **代码多。** 递增编号和任期号出现在 254 个文件、1,295 行，其中测试 145 个文件。两台机器交接那部分 1,682 行，从来没用过。

扫描报告原来的建议是“去掉逐次核对，只靠文件锁”。方向对，但有两处要改：现在这把锁不够牢，要先换；上线交接和“停下来等你同意”的续办也在用那些编号，不能直接删。

<a id="premises"></a>

## 前提

| 编号 | 前提 | 来源 |
| --- | --- | --- |
| 1 | 两台机器交接从没用过 | 生产库 2027-01-01 19:28 JST 只读读数：`authority_transfers` 0 行，`deployments` 1 行 |
| 2 | 凭证 30 秒到期，每 10 秒续一次；新进程会等它到期 | `apps/agent-service/src/service-main.ts` 的 `AUTHORITY_LEASE_DURATION_MS`、`AUTHORITY_RENEWAL_INTERVAL_MS`、`claimAuthorityWhenFree` |
| 3 | 12 次被判失去写权 | [I-261129-u50o](../incidents/I-261129-u50o.md)，运维运行 51588685605 |
| 4 | 编号每次上线都变，已经让“等你同意”的那一轮失败过 | [I-261223-ojra](../incidents/I-261223-ojra.md) |
| 5 | 现在那把锁的两个漏洞 | 2027-01-01 用 `packages/persistence-sqlite/src/state-root-lock.ts` 在测试机上跑：记录里的进程号被别的程序占用、机器名不同，都返回 `SQLITE_STATE_ROOT_LOCKED` |
| 6 | 程序结束，系统自动放锁 | Linux 手册：“record locks are automatically released when the process terminates”（<https://man7.org/linux/man-pages/man2/F_GETLK.2const.html>） |
| 7 | SQLite 能拿住这种锁 | 同一天用项目自带的 SQLite 驱动试：占锁的程序被暂停时，别人拿不到；被强杀后 0.1 秒内别人就拿到 |
| 8 | 锁文件不能被同一个进程用别的方式打开再关上，否则锁会丢 | SQLite 官方（<https://www.sqlite.org/howtocorrupt.html>）2.2 节 |
| 9 | 以后多人、多台机器也够用 | [ADR 0348](0348-many-people-share-one-service-each-keeps-own-database.md)：每人一个库，“一个主人的库和电脑放在同一台” |
| 10 | 在新机器上从备份恢复已经每周演练 | [取回手册](../runbooks/get-everything-back-runbook.md#scope) |

<a id="decisions"></a>

## 决定

1. **用系统锁，一个库一把。** 单独一个锁文件，由 SQLite 拿住不放，别的代码不碰它。程序一死，系统立刻放开。取代现在记进程号的那把。
2. **先拿锁，再打开数据库；先关数据库，再放锁。** 上线交接时旧版本关了数据库才交锁，之后想写也写不了。不再需要每次写之前核对“我还有没有权”。
3. **去掉 30 秒凭证、续期、任期号和逐次核对。** 每次启动只记一个递增的启动编号，用来查“这条是谁写的”，不用来判断能不能写。
4. **接手后立刻处理上一个进程没做完的事。** 拿到锁就说明上一个进程已经不在，不用等到期。
5. **停下来等你同意的那一轮，换版本后照样接着办。** 比对“是不是同一件事”时不看启动编号，为它专门做的那段转换代码删掉。
6. **不做两台服务器在线交接，删掉那部分代码和命令。** 换服务器＝旧的停下、做最后一次备份、在新的上恢复、启动。停下时在旧机器上留一个“已搬走”的标记，旧服务看到就不启动，免得两个 Himawari 同时办事。步骤写进取回手册，演练一次。
7. **数据库里用不到的表和列分两次上线删。** 先让代码不用，再删。删前核对交接表是 0 行、其他内容逐表不变，对不上就停。删的只是内部记号，不含聊天、记忆和文件。

<a id="implementation"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `packages/persistence-sqlite/test/state-root-system-lock.unit.test.ts`「lets the next process in as soon as the one before it was killed」；`packages/persistence-sqlite/test/state-root-system-lock.unit.test.ts`「keeps everyone out while the holder is paused」 | — |
| 2 | 已做 | `packages/persistence-sqlite/test/state-root-system-lock.unit.test.ts`「lets go of the state root only after every connection to the database is closed, even when one refuses to close」 | — |
| 3 | 已做 | `packages/persistence-sqlite/test/left-by-the-previous-process.contract.test.ts`「starts at once although the killed version's hold runs for hours, and counts on from it」 | — |
| 4 | 已做 | `packages/persistence-sqlite/test/left-by-the-previous-process.contract.test.ts`「offers the run it was working on, hours before the old hold would have run out」；`packages/persistence-sqlite/test/left-by-the-previous-process.contract.test.ts`「publishes again the event it was sending」；`packages/persistence-sqlite/test/left-by-the-previous-process.contract.test.ts`「picks up the timed job it was doing」；`packages/persistence-sqlite/test/left-by-the-previous-process.contract.test.ts`「puts back the memory it was filing」 | — |
| 5 | 已做 | `apps/agent-service/test/production-coding-workflow.unit.test.ts`「[ADR 0448] goes on with a call frozen by an earlier release, and still rejects changed outer tool arguments」；`test/integration/thread-run-lifecycle.test.ts`「[ADR 0448] replays a committed receipt and goes on with the Run after the service started again」。为上一版留的旧写法（恢复点里的编号、旧的比对值）第三步删 | — |
| 6 | 没做 | 代码和命令已删，步骤已写进手册；还差演练一次 | 2027-01-15 |
| 7 | 没做 | 第三步，分两次上线 | 2027-01-15 |

<a id="delivery"></a>

## 分三步做

1. 换上系统锁，旧凭证照常运行。先修好那两个漏洞。
2. 去掉凭证、续期和核对，没做完的事立刻接手；删掉在线交接的代码。
3. 删数据库里用不到的表和列。

每步都要过：强杀后重启，新进程一起来就能写，不用等；占锁的程序暂停时别人写不进；两个版本同时启动只有一个能写；进程号被占用、机器改名都能正常启动；换 0、1、3 次版本后同意，都能接着办。连同测试约少 4,000 行（估计）。

在 [ADR 0447](0447-deploy-is-one-folder-and-one-pointer.md) 之后做。

<a id="rejected"></a>

## 放弃的做法

- 直接删编号、只靠现在那把锁（报告原来的写法）：漏洞会让服务起不来，续办也会坏。
- 留着两台机器交接以备后用：从没用过，每次改数据库都要跟着改；以后加机器也用不上它，见前提 9。
- 凭证放宽到几分钟：自己停掉自己会变少，但崩溃后要白等几分钟。

<a id="consequences"></a>

## 代价

- 换服务器要停服一会儿，时间取决于恢复要多久，第二步演练时量出来写进手册。
- 锁只在本机磁盘上有效。数据库不能放到网络共享盘上，这本来就是现在的规矩（[ADR 0296](0296-foundational-architecture-principles.md#authority) 第 6 条：“数据库在权威主机的本地磁盘上”）。
