---
status: active
document_type: adr
decision_status: accepted
approved_version: "8865a38e7ef9"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgr2TdmUgLKbhC5G5sCpjmo39"
approved_at: "2027-01-01T14:25:01Z"
approved_choice: "同意,照方案改"
supersedes: ""
superseded_by: ""
amends: "docs/adr/0293-how-production-deploys-work.md, docs/adr/0351-deploys-hand-over-to-the-new-version-without-the-app-noticing.md"
date: "2027-01-01"
covers: "scripts/delivery-mode/**, .github/workflows/deploy-production.yml, .github/workflows/deploy-rehearsal.yml, scripts/install/**"
implementation: in_progress
verified_at: 6403af0ad891311126c92d5adc4be0f1c88578d7
---

# ADR 0447：上线就是多一个文件夹，再换一下指向

<a id="ask"></a>

## 要定什么

**同意把上线改成：新版本放进自己的文件夹，试过没问题就把“现用版本”指过去，不行就不指。** 删掉现在那套“每次生成一份上线包、冻结、再自己传给自己”的做法。你看到的变化：合并后大约早 3 分 20 秒用上新版。不停服、自动退回、上线前备份都不变。一页图：<https://claude.ai/artifact/RbDzHLkCcUt1GbKecZ8gM7>。

<a id="contents"></a>

## 阅读导航

- [两个问题的回答](#answers)
- [时间花在哪](#where-the-time-goes)
- [前提](#premises)
- [决定](#decisions)
- [实现对照](#implementation)
- [检查怎么办](#checks)
- [分三步做](#delivery)
- [放弃的做法](#rejected)
- [代价](#consequences)

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做。** OpenAI 和 Anthropic 没有公开过自己怎么上线，没查到一手资料。公开写过的单机上线工具做法一致：

- Kamal（37signals 的上线工具）一共七步，和这里有关的是：起新版本；它答得出健康检查，就把请求转过去；停旧版本；清掉没用的（<https://kamal-deploy.org/docs/commands/deploy/>）。
- Capistrano（老牌上线工具）每个版本一个文件夹，`current` 指向现用的那个：“If the deployment fails in any step the `current` symlink still points to the old release.”（<https://capistranorb.com/documentation/getting-started/structure>）。

它们都没有“每次生成一套上线脚本再冻结、传送、核对”这一层。用户那边什么都看不到，这里也一样。

**根因还是表面。** 根因。这一层当初有用：那时在一台机器上出包、由人批准、再送到另一台机器，中间隔了时间和网络，所以要冻结、要逐个核对。现在安装包在 GitHub 只做一次，有签名、考过演练（[ADR 0436](0436-the-package-that-passed-the-rehearsal-is-the-one-that-goes-live.md#decisions)），上线脚本就在生产机上自己跑，要防的事已经没有了。只删几个慢步骤是表面修补：代码还是那么多，下次出事又会往上加一步。

<a id="where-the-time-goes"></a>

## 时间花在哪

最近 10 次真正换了版本的上线（2027-01-01，运行 53116000475 到 53138067745），中位 9 分 49 秒，最快 8 分 14 秒，最慢 11 分 21 秒。

| 段 | 现在（中位） | 改后（估计） |
| --- | --- | --- |
| 收安装包、备份、装门口 | 约 33 秒 | 不变 |
| 生成并冻结上线包 | 64 秒 | 没有了 |
| 换版本前清理两遍 | 90 秒 | 没有了 |
| 传给自己 | 2 秒 | 没有了 |
| 安装 | 54 秒 | 约 10 秒，直接解开，不再为了安装先还原一份源码和依赖 |
| 查电脑、在数据副本上试 | 5 秒；改了数据库结构时约 50 秒 | 不变 |
| 新旧交接 | 28 秒 | 不变 |
| **到这里你已经用上新版** | **4 分 50 秒** | **约 1 分半** |
| 换版本后清理 | 58 秒 | 约 2 秒，只删再上一版的文件夹 |
| 更新电脑服务、浏览器走查 | 约 3 分 38 秒 | 不变 |

改后整次约 5 分半（估计）。各段是各自的中位，加起来和总数会差几秒。

**第一步量到的**（2027-01-02，演练 53156650028 和 53158353760，一台 GitHub 的 ARM 机器，数据库很小）：从开始上线到用上新版约 33 秒，其中备份 10 秒、解开到新文件夹 4 秒、交接 10 秒，失败请求 0 个；整次 1 分 22 秒到 1 分 48 秒。同一种机器上旧做法整次约 3 分 40 秒（演练 53152362988、53152048360）。生产的数据库和浏览器走查更慢。

**生产第一次量到的**（2027-01-02 04:42 JST，运行 53189539579，只有这一次，不是中位）：从开始上线到用上新版 3 分 21 秒，其中约 2 分 15 秒在等每天一次的备份整理做完，扣掉后约 65 秒；安装 6 秒，交接 24 秒。整次 6 分 26 秒，浏览器走查占 2 分 37 秒。失败请求 0 个，最久的一个请求等了 3.6 秒。

<a id="premises"></a>

## 前提

| 编号 | 前提 | 来源 |
| --- | --- | --- |
| 1 | 先出方案，不改代码 | Andy 2027-01-01 22:02 JST：“那就把第六批的方案出出来” |
| 2 | 上线只留必要的 | [ADR 0293](0293-how-production-deploys-work.md#preflight) 记的 Andy 2026-11-30 原话：“只留下必要的步骤就行了，其他全部删掉。”必要＝有备份、迁移成功、新版本健康、不健康能退回 |
| 3 | 上线脚本有 19,379 行 | `scripts/delivery-mode/` 在提交 6403af0ad8 的行数；其中测试和固定样例约 7,700，上线包模板约 4,200，演练约 1,600 |
| 4 | 上线脚本和生产是同一台机器 | `scripts/install/deploy-entry/` 里有把 ssh、scp 转成本机执行的两个转接脚本 |
| 5 | 安装时先还原整份源码和依赖，只为了跑安装程序 | [scripts/delivery-mode/packet-template/install/__PKT_LABEL__-artifact-install.mjs](https://github.com/sixianli/himawari-agent/blob/df23db950a/scripts/delivery-mode/packet-template/install/__PKT_LABEL__-artifact-install.mjs)；运行 53138067745 的清理日志里这份临时目录是 790 MB，装好的版本只有 243 MB |
| 6 | 清理慢在每次把整台机器扫一遍 | 运行 53138067745：三次清理分别 26、26、35 秒，前两次一个字节都没删 |
| 7 | 现在的上线是可靠的，不能改坏 | 最近 100 次上线运行 95 次成功、5 次取消、0 次失败（2026-12-31 11:21 JST 起约 32 小时） |
| 8 | 退回旧版本不用还原数据库 | [ADR 0351](0351-deploys-hand-over-to-the-new-version-without-the-app-noticing.md#decision) 决定 4：“表结构只做‘老版本也能用’的改动” |

<a id="decisions"></a>

## 决定

1. **一个版本就是一个文件夹。** 程序、这一版的配置、这一版的上线程序都在里面，装好后不再改。配置由新版本按实例文件算出，密钥仍只写引用。
2. **现用哪一版，只看一个指向。** 服务、开机启动、运维脚本都认它。全部检查过了才换；任何一步失败都不换，旧版本照常服务。
3. **上线是一个小程序，步骤固定。** 收包并核对；备份；解开到新文件夹；在数据副本上试（有迁移就试迁移，旧版本也要能打开）；新旧交接；换指向；删掉再上一版；装电脑服务、走查浏览器。
4. **删掉上线包这一层。** 不再有模板、占位符、出包、冻结、批准编号、传送、到处抄写的校验值。安装包只在收到时逐个文件核对一次。
5. **清理只管自己建的版本文件夹。** 只留现用的和上一版。别的目录不扫、不碰。
6. **退回就是回到上一版的文件夹。** 它一直在，配置也在里面，不用还原任何东西。
7. **旧做法留下的目录，新做法稳定一周后删。** 指旧的操作目录、传送副本和上线日志。所有数据库副本一份不动，也不碰你的数据、备份和恢复点。
8. **保留的一样不少。** 不停服交接、自动退回、上线前备份、断线探针、门口、刹车、磁盘门槛、合并前的演练。

<a id="implementation"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `scripts/deploy/test_deploy.py`「test_the_first_folder_deploy_takes_the_running_release_along_and_points_to_the_new_one」 | — |
| 2 | 已做 | `scripts/deploy/test_deploy.py`「test_losing_power_at_any_moment_of_taking_the_old_release_along_still_starts_it_and_the_next_deploy_goes_through」；`scripts/deploy/test_deploy.py`「test_losing_power_between_the_handover_and_the_pointer_starts_the_old_release」 | — |
| 3 | 已做 | `scripts/deploy/test_deploy.py`「test_the_pre_deploy_backup_ends_and_every_check_passes_before_the_old_release_is_touched」 | — |
| 4 | 已做 | 不再出现「deployProgram、packet-parameters、rollback-remote」 | — |
| 5 | 已做 | `scripts/deploy/test_deploy.py`「test_the_next_deploy_keeps_two_releases_and_removes_the_one_before_them」 | — |
| 6 | 已做 | `scripts/deploy/test_deploy.py`「test_going_back_points_to_the_release_before_and_restores_nothing_else」 | — |
| 7 | 没做 | 第三步之后，新做法稳定一周再删：`/opt/himawari/operations`、`/var/lib/himawari-deploy/production` 里除 `release-commits` 以外的目录、`/var/lib/himawari/release-cleanup`、`/var/lib/himawari/qualification` 和上线日志；先逐个看清里面没有数据库副本 | 2027-01-15 |
| 8 | 已做 | `scripts/deploy/test_deploy.py`「test_it_says_every_line_the_rehearsal_looks_for」；`scripts/deploy/test_deploy.py`「test_a_new_release_that_stops_answering_hands_back」 | — |

<a id="checks"></a>

## 检查怎么办

演练清单 `scripts/delivery-mode/rehearsal/checks.json` 现在有 78 条：

- **61 条照旧**，都是查程序、数据、备份、交接、退回的。
- **17 条只查上线包自己**：模板填得对不对、包有没有被人手改、冻结后机器变没变、传送时有没有坏。包没有了，它们就没有东西可查。逐条在清单里登记“退役”和理由，少登记一条演练就报红。其中查“启动失败认不认得出”这类固定样例的，改成合并前的普通测试，不删。

改完再故意弄坏几处（新版起不来、迁移失败、解包到一半断掉、换指向前断电），看旧版本是不是照常服务。

<a id="delivery"></a>

## 分三步做

1. 新做法写好，只在演练里跑，生产不变。量出真实时间。
2. 生产换成新做法。旧做法留着能切回，直到连续 20 次上线成功。
3. 删掉旧做法的代码；稳定一周后删决定 7 的目录。

验收：换成新版的时间中位不超过 1 分 45 秒；上线脚本连测试在内少于 8,000 行；交接时失败请求仍是 0。没到就继续查，不改数字。

先做这一份，再做 [ADR 0448](0448-one-machine-one-lock-decides-who-writes.md)：那一份要改交接，先把交接从模板里拿出来，只改一遍。

<a id="rejected"></a>

## 放弃的做法

- 只把清理和出包改快：能省一两分钟，1.9 万行还在。
- 主服务改成容器，用 Kamal 这类工具：主服务要管每人一台隔离电脑和交接数据库，换成容器要重做这两样，得到的还是“新文件夹、换指向”。
- 去掉上线前在数据副本上试：能再省几秒，但迁移坏了要到换版本时才知道。

<a id="consequences"></a>

## 代价

- 过渡期两套并存，所以第二步定了结束条件。
- 少了“冻结后机器被改过”的提醒。换版本前后约一分半，中间没有等人批准的空档，这种情况不会再有；上线锁仍保证同一时间只有一次上线。
- 第一次换成新做法的那次上线风险最大，挑你不用的时候做，失败就停在旧版本。
