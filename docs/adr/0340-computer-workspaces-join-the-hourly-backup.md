---
status: active
document_type: adr
decision_status: proposed
implementation: not_started
supersedes: ""
superseded_by: ""
date: "2026-12-16"
covers: "scripts/operations/backup/himawari-backup.py, scripts/operations/backup/install-backup.sh"
verified_at: "f2616947cfcf276f74ff0da6f3ee4c555818ea84"
---

# ADR 0340：每台电脑的工作目录加进每小时备份

<a id="contents"></a>

## 阅读导航

- [两个问题的回答](#answers)
- [前提](#premises)
- [决定](#decision)
- [花费和对聊天的影响](#cost)
- [放弃的做法](#options)
- [后果](#consequences)

本文的“电脑”指每人一台、跑在东京生产机上的 Himawari 电脑（gVisor 容器加一块常驻磁盘）；“工作目录”指电脑里的 `/home/himawari/workspace`，上传的文件放在它下面的 `uploads/<对话>/`，Himawari 写出来的文件也在这里；“restic”是现在每小时备份用的开源备份工具，它按文件内容切块去重、加密后传到 OCI 对象存储（甲骨文云的文件存储服务）。

<a id="answers"></a>

## 两个问题的回答

**大厂遇到同样情况怎么做、用户看到什么。** 大厂的代码执行环境基本都不备份，用户自己负责把东西拿走：OpenAI 的代码解释器容器 20 分钟没用就作废，里面的文件“不可恢复”，官方建议趁容器还在把文件下载下来（[OpenAI 代码解释器文档](https://developers.openai.com/api/docs/guides/tools-code-interpreter)）；GitHub Codespaces 停用的环境最多保留 30 天，到期删除，“不管里面有没有没推送的改动”（[GitHub 文档](https://docs.github.com/en/codespaces/setting-your-user-preferences/configuring-automatic-deletion-of-your-codespaces)）。它们的用户看到的是“环境会过期，自己保存”。Himawari 的电脑是长期跟着主人的，主人把它当自己的电脑用，不会想到要另存，所以不能照搬“会丢、你自己存”。

**根因还是表面修补。** 根因是备份范围只按“产品数据”划，电脑上线时没有人把电脑磁盘算进去；电脑本身不会自动删（见前提 2），缺口只在“整台生产机坏掉”这一种情况。这个决定直接把电脑工作目录放进已有的每小时备份，不是另做一套补丁。

<a id="premises"></a>

## 前提

1. 电脑磁盘是常驻的：每人一块 10 GB 磁盘镜像，挂成电脑家目录。来源：`scripts/operations/computers/settings.json:25` `"disk": { "mode": "loop", "sizeBytes": 10737418240 }`；`packages/runtime-sandbox/src/user-computer/disk.ts` `computerDiskPaths` 把它放在 `<stateDirectory>/computers/<主人>/disk.img`，挂到同目录的 `home`。
2. 电脑不会被自动删：空闲 15 分钟只停容器（`settings.json:33` `"stopAfterMs": 900000`），删磁盘的 `deleteComputer`（`packages/runtime-sandbox/src/user-computer/manager.ts:452`）在生产代码里没有调用方，只有资格测试调用；`staleComputers`（同文件 441 行）只列出、不删。
3. 上传的文件放进电脑工作目录：`apps/agent-service/src/production-chat-files.ts:345` `directory: path.posix.join("uploads", state.threadId)`。
4. 32 MB 以内的原件另存一份进产品数据，跟着产品数据备份；更大的只在电脑里。来源：`production-chat-files.ts:298` `state.bytes <= this.#options.originalBytes`、402 行 `originalBytes: THREAD_ARTIFACT_COPY_LIMIT_BYTES`（32 MB，`production-thread-artifacts.ts:16`）；单个上传上限默认 200 MB（`packages/application/src/ports/device-limits.ts:44` `defaultValue: 209_715_200`）。
5. 生产备份范围不含电脑：2026-12-16 生产只读读数（运维动作 `backup-status`，运行 [49852021226](https://github.com/sixianli/himawari-agent/actions/runs/49852021226)）`OPS_BACKUP_SCOPE stateRoot=/var/lib/himawari/state extraPaths=/var/lib/magpie/.config/magpie,/etc/magpie`。
6. 电脑盘现在很小：同日运维动作 `computers`（运行 [49851350489](https://github.com/sixianli/himawari-agent/actions/runs/49851350489)）6 块盘，家目录合计约 21 MB，工作目录合计约 6 MB，还没有 `uploads`。
7. 备份库已经超过免费额度：同一次 `backup-status` 读数 `OPS_BACKUP_REPOSITORY mode=raw-data totalMB=17430`（去重压缩后实际占 17.4 GB，78 个快照）。
8. OCI 对象存储：付费账号免费 10 GB 标准存储、每月 5 万次请求（[OCI Always Free 文档](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm)）；超出部分标准存储约每 GB 每月 0.0255 美元（未核实：甲骨文价格页拒绝脚本访问，这个数来自第三方汇总，开工前在控制台核对）。
9. 现有备份把额外目录整份复制进打包目录再交给 restic：`scripts/operations/backup/himawari-backup.py:209` 起对每个 `extraPaths` 调 `copy_tree`（`shutil.copytree`），每小时都整份复制一遍；restic 只备份打包目录（239 行 `restic(settings, ["backup", ..., str(bundle)])`）。

<a id="decision"></a>

## 决定

- 备份范围加上每台电脑的工作目录 `<stateDirectory>/computers/<主人>/home/workspace`，跟产品数据在同一个每小时快照里，用同样的加密、同样的保留规则（每小时、每天、上线前的快照照现在的规则删旧）。
- 只备工作目录，不备整个家目录：浏览器登录资料（cookie）和缓存不备。丢了重新登录就能恢复，备份它只会把登录凭据多复制一份到云上。磁盘镜像文件 `disk.img` 本身也不备：它是 10 GB 的一整个文件，改一个字节 restic 都要重新读整个文件。
- 工作目录直接交给 restic 读，不先复制进打包目录：restic 按修改时间和大小跳过没变的文件，每小时只读新文件和改过的文件；现在额外目录那种整份复制（前提 9）对几百 MB 的工作目录会每小时多写一遍磁盘。
- 挂载中的和停着的电脑都备：磁盘停机后仍挂在生产机上（`computers` 读数里 `mounted` 为真的盘），没挂的跳过并在备份日志里写明哪台没备上。
- 恢复演练（每周一次）要恢复出至少一台电脑的工作目录并逐个文件比对大小，演练不过就推送报警，和现在演练产品库一样。
- 运维 `backup-status` 报每台电脑工作目录在最新快照里的文件数和大小，用来读回验证。

<a id="cost"></a>

## 花费和对聊天的影响

- **多占空间**：今天约 6 MB（前提 6）。最坏情况按每台电脑 10 GB 盘写满算，6 块盘约 60 GB；实际只有 Andy 一个人用，按他把上传上限 200 MB 的文件传几十个估，几 GB 量级。restic 去重，同一个文件只存一次；工作目录里和 32 MB 以内原件重复的内容在 restic 里加密方式不同（原件先被产品数据加密），按不去重算。
- **每月多花**：备份库已经超过免费 10 GB（前提 7），多出来的每 GB 每月约 0.0255 美元。今天多 6 MB，约 0.0002 美元/月；涨到 5 GB 约 0.13 美元/月；最坏 60 GB 约 1.5 美元/月。请求次数：每小时一次备份，没变的文件不上传，基本不加请求。
- **对聊天的影响**：12 月备份拖慢聊天的原因是一次写 6 GB、脏页积压挤掉产品库的 fsync（见 `/backup-slows-chat-2026-12.md` 记录的生产实测）。这里 restic 对工作目录只读不写（缓存写在备份工作目录，几 MB），全机脏页上限（`/etc/sysctl.d/60-himawari-writeback.conf`）照旧生效；第一次备份会把现有文件读一遍，今天约 6 MB，可以忽略。上线前和第一次真实备份时用 `backup-run` 读 fsync 时间和磁盘压力，超过现在的 2~5 ms 就退回。

<a id="options"></a>

## 放弃的做法

- **不备份，照大厂说“电脑会丢，自己存”**：Himawari 的电脑是主人长期用的，主人不会另存；而且现在根本不会自动删，丢只会因为整台机坏，这种时候让主人自己找回不现实。
- **把原件另存上限从 32 MB 提到 200 MB**：只能保住上传的文件，保不住 Himawari 在电脑里写出来的文件；还要把 200 MB 原件读进内存加密（`production-chat-files.ts:302` `bytes: await readFile(part)`）。
- **备份整块磁盘镜像**：每小时读 10 GB，会重现 12 月拖慢聊天的问题。
- **用 OCI 块存储快照（整盘快照）**：生产机启动盘的快照粒度是整台机，恢复一台电脑要整机回滚；也多一套要维护的备份。

<a id="consequences"></a>

## 后果

- 生产机整台坏掉时，电脑里的文件最多丢最近一小时的改动，和产品数据一样。
- 备份库会随工作目录变大，`backup-status` 的 `OPS_BACKUP_REPOSITORY` 读数用来盯它；超过每天 5 美元预算前会先问 Andy（现在离这个数差三个数量级）。
- 主人删掉电脑（今天没有入口）时，旧快照里的工作目录要按保留规则过期后才真正消失：`scripts/operations/backup/pins.json` 的保留规则是每小时 24 份、每天 7 份、每周 4 份，所以最长约 4 周。
