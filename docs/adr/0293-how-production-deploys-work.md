---
status: active
document_type: adr
decision_status: accepted
supersedes: "https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0086-generate-release-packets-from-parameters.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0099-production-host-firewall-ssh-only.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0120-release-cleanup-on-every-deploy-and-space-preflight.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0135-failure-scenes-in-tmp-capped-at-one.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0151-ship-incremental-source-bundles-to-a-server-side-cache.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0279-history-is-compared-only-while-the-service-is-stopped.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0282-deploy-clears-its-own-leftovers-and-reuses-unchanged-materials.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0290-linux-arm64-is-a-production-platform.md"
superseded_by: ""
date: "2026-11-26"
covers: "scripts/deploy/**, scripts/delivery-mode/ci-deploy.sh, scripts/delivery-mode/instances/andy-production.json, scripts/delivery-mode/fetch-package.mjs, scripts/delivery-mode/release-package/**, scripts/delivery-mode/deploy-brake.mjs, scripts/delivery-mode/handoff_probe.py, scripts/operations/door/**, scripts/ci/platforms.mjs"
verified_at: "7c8521fe5f55e7dd57c5bd52badd16eef647502e"
---

# ADR 0293：生产上线怎样做、怎样检查、失败怎么办

<a id="contents"></a>

## 阅读导航

- [背景](#context)
- [决定](#decision)
  - [配置](#configuration)
  - [在哪里编译](#platform)
  - [数据库升级和历史数据](#migrations)
  - [换版本之前的检查](#preflight)
  - [失败时怎么办](#failure)
  - [换版本时 App 不能断线](#unnoticed)
  - [清理和磁盘](#cleanup)
- [实现对照](#implementation-map)
- [放弃的做法](#rejected)
- [后果](#consequences)

<a id="context"></a>

## 背景

上线怎么换版本由 [ADR 0447](0447-deploy-is-one-folder-and-one-pointer.md#decisions) 定：新版本放进自己的文件夹，检查全过才把“现用版本”指过去。这一份记它周围仍然有效的规矩：配置从哪来、在哪里编译、数据库怎么升级、失败时怎么办、磁盘怎么守。具体命令写在[交付模式](../../.agents/instructions/delivery-mode.md#fast-mode)。

2027-01-02 以前每次上线先生成一份“上线包”（一整套按参数填好、冻结、逐个核对的脚本和材料）。那一层连代码一起删了，写法和理由见[删除前的全文](https://github.com/sixianli/himawari-agent/blob/df23db950af7a0aab2bd2152dc1ea467ec191ca2/docs/adr/0293-how-production-deploys-work.md)。更早的八份 ADR 列在 `supersedes`。

<a id="decision"></a>

## 决定

1. **新配置从正在服务的那一份现算，不手改。**
2. **编译只在 GitHub 的 arm64 机器上做一次，生产机不编译。**
3. **数据库升级先在生产数据的副本上做一遍，历史表不许被悄悄改写。**
4. **能在换版本之前查的，都在换版本之前查。**
5. **失败时旧版本继续服务，上一次没成功就刹住自动上线。**
6. **每次上线都量 App 能不能感觉到，感觉得到就算失败。**
7. **只留两个版本，磁盘太少就不上线。**

<a id="configuration"></a>

### 配置

- `scripts/deploy/configuration.py` 拿正在服务的配置，去掉新版本已不认识的字段，再写上实例文件 `scripts/delivery-mode/instances/andy-production.json` 的 `configTargets` 里要的几样（模型上限、电脑、应用连接、推送、邮箱、电话等）。实例文件没写的部分原样保留；写了程序不认识的就拒绝。
- 新版本自己的程序先读一遍新配置（`scripts/deploy/load-configuration.mjs`），读不了就停在换版本之前。
- 密钥只写引用和版本号，文件由 Andy 事先放进 `<stateRoot>/secrets/`，上线脚本不读也不打印（应用连接见 [ADR 0311](0311-connecting-apps-through-remote-mcp.md#connect)）。
- 每人一个实例以后只需多写一个实例文件。

<a id="platform"></a>

### 在哪里编译

- 生产机是 ARM（Andy 2026-11-25 决定只放在 Oracle 东京）。编译只在 GitHub 的 arm64 机器上做一次，演练和上线装的是同一份安装包（[ADR 0436](0436-the-package-that-passed-the-rehearsal-is-the-one-that-goes-live.md#decisions)）。上线工作流用 `scripts/delivery-mode/fetch-package.mjs` 按内容编号找到它、核对来源签名，经标准输入送进上线入口；生产机逐个文件核对后才装。
- `scripts/ci/platforms.mjs` 承认 `linux-arm64`，安装包就是这样编译的；`ci/policy.json` 不加 ARM 成员，`ci/required` 不等它。

<a id="migrations"></a>

### 数据库升级和历史数据

- 结构有变时，`scripts/deploy/copy-check.mjs` 把正在服务的数据库在线备份出一份副本，以服务账号在副本上跑新版本的迁移，再按服务启动的方式打开一次。结构没变就跳过。
- 还要证明旧版本能继续用迁移后的库：旧版本用的表、列和唯一约束还在，迁移声明废弃的名字在旧版本的程序里找不到，旧版本自己能打开迁移后的副本，迁移用时短于交接的时限。所以切回旧版本不用还原数据库。
- 迁移前后在副本上逐表、逐列、逐行比对，少一行、改一列都停下。正在服务的库不参加比较：运行中的服务会合法地改旧行，分不清正常写入和损坏（[I-108](../incidents-and-gates.md#incidents)）。
- 历史表（列在 `scripts/deploy/history-tables.json`）需要重建时，行号和每一列都要原样放回。写法对不对合并前就由 `npm run check:migration-conflicts` 查，不等到上线（事故 I-261210-2nm3）。
- 不在副本上完整启动新版本：它会真的发推送和邮件，还会和线上的电脑抢名字。完整启动由合并前的演练做。

<a id="preflight"></a>

### 换版本之前的检查

- 依次是：上线前备份（见[异地备份手册](../runbooks/production-offsite-backup-runbook.md)）、磁盘空间、下次开机用的内核、本机向量模型、没人证明过的关键路径（`Untested-critical-path:`）、装进去的文件和清单一致、新版本读得了配置、电脑检查、数据库副本。任何一项不过，旧版本没被动过，继续服务。
- 电脑检查（`scripts/deploy/computer-check.mjs`）用两台检查专用的电脑核对：能跑命令、跑在 gVisor（隔离程序的运行环境）里、两台互相看不到文件、没给可访问网站时上不了网，并用新版本的编程工具写读一个文件。同一个脚本合并前在 `.github/workflows/user-computer.yml` 里跑。
- 上线只留必要的步骤，依据是 Andy 2026-11-30 的原话：“因为现在只有我一个用户，所以不用搞那么麻烦，只留下必要的步骤就行了，其他全部删掉。”

<a id="failure"></a>

### 失败时怎么办

- 新版本先在旧版本旁边热身，再接手（[ADR 0351](0351-deploys-hand-over-to-the-new-version-without-the-app-noticing.md)）。没热身好，旧版本照常服务；接手后不健康，还在待命的旧版本接回去；两边都没接稳，就按没动过的指向重新启动旧版本。
- 上一次上线没成功（失败或被取消）时，合并触发的自动上线不跑：工作流用 `scripts/delivery-mode/deploy-brake.mjs` 向 GitHub 读上一次真正跑过上线步骤的运行，不是成功就在摘要里写明是哪次（`DEPLOY_BRAKE_ON`）。跳过的这次运行记为失败，标题写 `DEPLOY_BRAKED`：若显示成功，看的人会以为改动已上线（[I-261209-4it5](../incidents/I-261209-4it5.md)）。手动上线不受影响，成功一次后自动上线恢复。
- 换好版本以后，以 root 运行 `scripts/operations/computers/install-computers.sh ensure`，更新每人一台电脑的系统服务（[ADR 0298](0298-where-tools-run.md#user-computers)）。这一步失败不退回主服务，上线记为失败（`COMPUTERS_FAILED`）；再跑一次同一个提交的上线会补装。
- 然后用 `scripts/operations/browser-walk.sh` 走一遍浏览器（[ADR 0392](0392-one-browser-shared-by-you-and-himawari-that-shows-up-and-answers-your-touch.md#implementation-notes)）。上一版走得过、这一版两次都走不过，就换回上一版的浏览器镜像并记为失败（`BROWSER_WENT_BACK`）；没有可换回的记 `BROWSER_BROKEN`；第二次过了说明是网站或机器一时没反应，算成功（`CI_DEPLOY_BROWSER_SITE_RECOVERED`）。主服务和数据库不退回。
- 上线入口只接受 `deploy <提交号> <since 或 -> <0|1>` 和 `ops <动作>`。装新入口之前先用 `bash -n` 检查语法，不通过就保留原来的（`CI_DEPLOY_ENTRY_UPDATE_FAILED`）：坏掉的入口会把所有人挡在外面。

<a id="unnoticed"></a>

### 换版本时 App 不能断线

- 上线时在生产机上开着探针 `scripts/delivery-mode/handoff_probe.py`：不停发 `/health/ready`，并挂一条 `/health/stream` 长连接，结束时写一行 `HANDOFF_GAP`。门槛是没有失败的请求、长连接重连短于 App 显示“正在重连”前的宽限（从 `OfflineNotice.swift` 的 `graceSeconds` 读出）。超线、或者探针没量到东西，都以 `HANDOFF_GAP_OVER` 记为失败。
- Cloudflare 转来的请求由门口 `himawari-door.service`（Caddy，一个网页服务器）接，再转到服务的 Unix 套接字（本机程序之间的连接口），换版本的一两秒里请求在门口排队、不报错。门口由 `scripts/operations/door/door.py` 在换版本之前装好、之后打开，失败分别记 `DOOR_INSTALL_FAILED`、`DOOR_NOT_OPEN`。

<a id="cleanup"></a>

### 清理和磁盘

- 版本文件夹只留正在服务的和它的上一个，上线记录留最近 20 次。中途失败的，这次建的文件夹当场删掉。
- 剩余不到 12 GiB 就不上线（`ROOM_TOO_SMALL`，手动上线填 `force=1` 可以越过，给修磁盘的那一版用）；预计装完剩不到 1 GiB 也停下（`ROOT_FREE_AFTER_INSTALL`）。上线后剩余不够再开一台项目电脑时，工作流里 `deploy/room` 这个作业报红，上线结果不变（事故 I-261230-rkn0）。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `scripts/deploy/test_configuration.py`「test_the_new_configuration_is_the_serving_one_with_what_the_instance_file_asks_for」；`scripts/deploy/test_configuration.py`「test_an_instance_file_that_names_no_such_model_or_an_unknown_setting_is_refused」 | |
| 2 | 已做 | `scripts/delivery-mode/test_collect_dependencies.py`「test_one_build_makes_one_package_that_says_which_content_it_holds_and_which_checks_passed」；`scripts/delivery-mode/test_collect_dependencies.py`「test_a_file_changed_on_the_way_is_refused」 | |
| 3 | 已做 | `scripts/deploy/test_copy_check.py`「test_the_new_release_migrates_a_copy_and_the_running_one_still_opens_it」；`scripts/deploy/test_copy_check.py`「test_a_migration_that_changes_what_was_there_names_the_columns」；`npm run check:migration-conflicts` | |
| 4 | 已做 | `scripts/deploy/test_deploy.py`「test_the_pre_deploy_backup_ends_and_every_check_passes_before_the_old_release_is_touched」；`scripts/deploy/test_deploy.py`「test_an_untested_path_nobody_proved_stops_the_deploy」 | |
| 5 | 已做 | `scripts/deploy/test_deploy.py`「test_a_check_that_fails_before_the_handover_leaves_the_old_release_running_and_nothing_behind」；`scripts/deploy/test_deploy.py`「test_a_new_release_that_stops_answering_hands_back」；`scripts/deploy/test_deploy.py`「test_a_browser_that_did_worse_twice_goes_back」；`test/tooling/deploy-brake.test.mjs`「[I-120] 上一次上线失败时，自动上线不跑」；`test/tooling/deploy-brake.test.mjs`「[I-120] 被取消的上线也算没成功」 | |
| 6 | 已做 | `scripts/deploy/test_deploy.py`「test_what_goes_wrong_after_the_switch_fails_the_deploy_and_keeps_the_new_release」；`npm run check:delivery-handoff`；`npm run check:door` | |
| 7 | 已做 | `scripts/deploy/test_deploy.py`「test_the_next_deploy_keeps_two_releases_and_removes_the_one_before_them」；`scripts/deploy/test_deploy.py`「test_too_little_room_stops_before_anything_changes_unless_the_deploy_is_forced」 | |

<a id="rejected"></a>

## 放弃的做法

- 停服后才在生产机上验收：验收失败时服务已经停了。
- 启动新版本后逐行比对历史数据：运行中的服务会合法地改旧行，比对只会误报。
- 整台影子机演练（在生产机上开一台断网的虚拟机先跑一遍）：2026-11-29 那天 25 次上线失败里 13 次是影子机和真机不一样造成的误报。
- 失败残留一律保留、等人处理：每次都要 Andy 授权删除，上线卡住。

<a id="consequences"></a>

## 后果

- 上线只需要选提交，其余从机器和仓库读出来。
- 改生产配置就是改实例文件再合并一次，正在服务的配置里别的东西不会被顺手改掉。
- 生产机上同时最多留两个版本，磁盘不会被历次上线慢慢占满。
