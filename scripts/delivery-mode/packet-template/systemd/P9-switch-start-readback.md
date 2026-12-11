# S7：第十二次变更（__PKT_LABEL__-__PKT_DATE_COMPACT__）的换配置、服务切换与启动

本目录是第十二次变更（R2-L13）操作包的一部分，包还没有冻结，也没有在生产执行。冻结后由 Andy 运行 `scripts/delivery-mode/deploy.sh`，按[步骤入口](../steps/README.md)的顺序执行。第十二次的数据库结构版本（Schema，数据库表结构的编号）从头到尾都是 56，没有迁移。S7 分两步（原先单独的 `S7_DB_STATUS` 已删掉，它的读取并进 `S7_CONFIG_APPLY` 开头；本文下面写到 `S7_DB_STATUS` 的地方都指 `S7_CONFIG_APPLY` 开头那次读取）：

1. `S7_CONFIG_APPLY`：先只读核对数据库（Schema 56）、授权和能力登记，配置仍是原件；然后把正式配置文件 `/etc/himawari/config.json` 里的 `http.staticRoot`（网页静态文件目录，网页已删除）去掉，数据库不升级（见[网页静态文件目录配置](#网页静态文件目录配置)和包的 [README](../README.md#数据库不升级)）。
2. `S7_SWITCH_START`：发布新 unit（systemd 系统服务定义文件）并正式启动一次。

它不新增 `enable`（设置开机自启），不重跑 `capabilities register` 命令，也不自动回退。

导航：[前置门槛](#前置门槛) · [网页静态文件目录配置](#网页静态文件目录配置) · [执行命令](#执行命令) · [独立启动读回](#独立启动读回) · [失败与用户包装](#失败与用户包装) · [清理候选](#清理候选) · [包自带检查](#包自带检查)

## 前置门槛

`S7_DB_STATUS` 必须在配置保持原样时先完成。它以生产账号运行新版本的维护程序：

```bash
umask 022
/usr/sbin/runuser -u himawari-prod -- /usr/bin/env -i HOME=/var/lib/himawari/state PATH=/opt/himawari/node/bin:/usr/bin:/bin LANG=C.UTF-8 /opt/himawari/node/bin/node --no-global-search-paths /opt/himawari/operations/__PKT_LABEL__-__PKT_DATE_COMPACT__/maintenance/run-maintenance.mjs S7_DB_STATUS
```

这一步：

- 要求 `S3_COPY51` 的报告 passed，且报告里的绑定 SHA（`inputs/bindings.json` 的 SHA-256，即内容指纹）等于当前冻结绑定。第十二次没有跨绑定复用旧报告的例外：绑定里不能有 `retainedStepBindingSha256`；
- 检查 Schema current 和 minimum writer 都是 56、未解决的沙箱预留为零、没有未结束的 Run（一次对话运行）、历史表与 S3 复制后的读回 `s3-copy-after56.json` 相同；
- 读取升级前的授权和能力登记（`s7-preupgrade-authorization.json`，格式 `himawari.__PKT_LABEL__-change-preupgrade-authorization.v1`），要求配置 SHA 仍等于 S0（冻结前在生产机上做的只读读取）读到的原配置、三个能力的登记仍是 S0 读到的严格一致形状、授权和工作目录逐字等于 S0 冻结读回。

它保留 `s7_db_status-result.json`、`s7-preswitch-state.json` 和 `s7-preupgrade-authorization.json`。读取失败、表缺失、SQL 错误和身份不符均停止，不能当作零计数。若 Claude 的自动权限检查拒绝此步骤，由用户运行[数据库备用包装](../maintenance/run-user-maintenance.sh)的 `S7_DB_STATUS`，不要改权限或绕过检查。

S7 切换脚本（`S7_SWITCH_START`）在替换 unit 之前还要求：

- 服务 `inactive`、MainPID 0，unit 文件仍是 S0 读到的原件，Node 是锁定版本；
- 正式配置已经由 `S7_CONFIG_APPLY` 改过：与 S2 保存的 `original-config.json` 相比，只去掉了 `http.staticRoot` 和 `capabilityDeployment`（原配置里没有它们时不变），其他字段逐字相同；原配置 SHA 等于 S0 读到的摘要；绑定里没有 `configurationChange`；
- `S7_DB_STATUS` 和 `S7_CONFIG_APPLY` 两份报告都 passed、绑定 SHA 一致，报告引用的每份证据文件 SHA 不变；
- `s7-config-apply.json` 记录的配置前后 SHA 和字节数，与脚本自己按原配置算出的新配置一致；`s7-static-root-authorization.json` 里的授权等于 S0 冻结读回；
- 授权计划固定为 G90 的 `directory:himawari-prod-workspace-20261015`（目录 `/var/lib/himawari/workspace`，子目录 `files`、`repos`），原配置的编码路由指向它；目录当前的 device/inode、属主 __PKT_SERVICE_UID__:__PKT_SERVICE_GID__ 和权限 0700 等于 S0 冻结读回；
- 切换前的读回 `s7-preswitch-state.json` 和换配置后的读回 `s7-config-apply-after56.json` 都是 Schema 56/56、门槛为零、没有未结束的 Run、部署租约等于绑定，两者历史表相同；
- S6 电脑检查（`S6_COMPUTER_CHECK`）的报告 passed。

`bindings.json` 必须是 `frozen-approved`。S7 不修改该文件或冻结 SHA。新 pair supervisor（同时拉起并看管 Agent 和 Worker 两个进程的程序）放在 `/opt/himawari/operations/__PKT_LABEL__-__PKT_DATE_COMPACT__/pair-supervisor.mjs`；绑定里的 `service.pairSupervisor` 记的是 S0 读到的旧服务正在用的 `/opt/himawari/operations/__PKT_LABEL__-__PKT_DATE_COMPACT__/pair-supervisor.mjs`，不覆盖它。

[返回导航](#s7第十二次变更__PKT_LABEL__-__PKT_DATE_COMPACT__的换配置服务切换与启动)

## 网页静态文件目录配置

`S7_CONFIG_APPLY` 在 `S7_DB_STATUS` 之后、服务仍停着时运行，由维护程序的 `applyStaticRootConfiguration` 完成：

```bash
umask 022
/usr/sbin/runuser -u himawari-prod -- /usr/bin/env -i HOME=/var/lib/himawari/state PATH=/opt/himawari/node/bin:/usr/bin:/bin LANG=C.UTF-8 /opt/himawari/node/bin/node --no-global-search-paths /opt/himawari/operations/__PKT_LABEL__-__PKT_DATE_COMPACT__/maintenance/run-maintenance.mjs S7_CONFIG_APPLY
```

它要求（缺一即停，不改配置）：`S7_DB_STATUS` 报告 passed、服务停着、当前配置的 SHA 等于 S0 读到的原配置、原配置里的 `http.staticRoot` 要么没有、要么正是上一次的 `__PKT_OLD_PREFIX__/share/control-center`、旁边没有 `config.json.next` 残留。

动作依次：

1. 在原配置上去掉 `http.staticRoot` 和 `capabilityDeployment`（旧版本记能力清单快照位置的字段，新版本的编程和网页工具是内置的，不再读它），其余字段和键的顺序不变，得到唯一允许的新配置。原配置里 `deepseek-primary` 不是正好一项、或窗口和输出长度不是 1000000 和 32768，以 `__PKT_LABEL_UPPER___MAINTENANCE_ORIGINAL_MODEL_DESCRIPTOR_CHANGED` 停止；原配置带 `budgets`，以 `__PKT_LABEL_UPPER___MAINTENANCE_ORIGINAL_BUDGETS_PRESENT` 停止；读网页上限不是 102400，以 `__PKT_LABEL_UPPER___MAINTENANCE_ORIGINAL_PUBLIC_FETCH_CHANGED` 停止；字节要等于绑定能算出的 SHA，否则以 `__PKT_LABEL_UPPER___MAINTENANCE_STATIC_ROOT_CONFIG_BYTES_CHANGED` 停止；
2. 以独占方式写 `/etc/himawari/config.json.next`（生产账号所有、权限 0600），读回字节一致；
3. 用新安装前缀里的配置解析器 `JsonFileConfigurationPort` 加载它，要求读出的配置里没有 `http.staticRoot`、主模型的窗口和输出长度仍是 1000000 和 32768、解析结果里没有 `budgets` 且读网页上限仍是 102400，否则分别以 `__PKT_LABEL_UPPER___MAINTENANCE_NEW_RUNTIME_KEPT_STATIC_ROOT`、`__PKT_LABEL_UPPER___MAINTENANCE_NEW_RUNTIME_REJECTED_MODEL_LIMITS`、`__PKT_LABEL_UPPER___MAINTENANCE_NEW_RUNTIME_REJECTED_PUBLIC_FETCH` 停止并删掉 `.next`；
4. 通过后一次改名替换正式配置，再读回属主、权限 0600 和 SHA，并确认配置阶段是“静态目录和 `capabilityDeployment` 都已去掉”；
5. 再读一次升级前的授权和能力登记，要求其中的配置 SHA 等于新配置 SHA，保存为 `s7-static-root-authorization.json`；改动记录（路径、前后 SHA、字节数）保存为 `s7-config-apply.json`。
6. 数据库不升级（见包的 [README](../README.md#数据库不升级)），换配置后再读一次数据库，保存为 `s7-config-apply-after56.json`。

配置改完后，维护程序重新读回的“原配置”判断都改成：当前配置必须等于只改了上面第 1 条那些字段的原配置，多出任何别的改动都拒绝。

`S7_CONFIG_APPLY` 成功后不能重跑：再运行会因“当前配置已不是原配置”以 `__PKT_LABEL_UPPER___MAINTENANCE_ORIGINAL_CONFIG_REQUIRED` 拒绝。在改名之前中断，配置仍是原件，留下的 `.next` 文件由下面的 S9 控制文件恢复处理（见 [S9 恢复](../maintenance/S9-rollback.md#控制文件恢复)）。

[返回导航](#s7第十二次变更__PKT_LABEL__-__PKT_DATE_COMPACT__的换配置服务切换与启动)

## 执行命令

冻结后经步骤入口 `S7_SWITCH_START` 以 root 执行：

```bash
/usr/bin/python3 -I /var/tmp/himawari-__PKT_LABEL__-__PKT_DATE_COMPACT__/packet/systemd/S7-switch-start-readback.py --approved-r2l13-__PKT_LABEL__-deployment-switch-start
```

脚本先核对冻结清单 `freeze-manifest.json` 的批准标识和全部冻结字节，以及[本目录 SHA 清单](OWNED-SHA256SUMS)，保存旧 unit 原字节和摘要，再发布新的操作辅助文件。它只替换 `/etc/systemd/system/himawari-prod.service` 这一个文件，执行 `daemon-reload`，独立读回 systemd 解析后的 User/Group、环境、安全属性、新安装目录和停止期限，然后执行一次 `start`。

[新 unit](himawari-prod.service.draft)使用新安装目录 `/opt/himawari/releases/__PKT_DATE__-__PKT_LABEL__` 和第十二次操作目录 `/opt/himawari/operations/__PKT_LABEL__-__PKT_DATE_COMPACT__`。新 unit 没有 `ExecStartPre`（服务启动前先运行的命令）：编程和网页工具已改成内置，启动时不再准备能力快照、不再核验签名。冻结时把 unit 文件的 SHA 写进绑定的 `service.newUnitSha256`；S7 发布前核对它，S2 的只检查模式和 S9 控制文件恢复用它识别“已经换成新 unit”的状态。`UnsetEnvironment=TMPDIR` 保持主服务入口没有 TMPDIR。NoNewPrivileges、空 capability 集合、Restart on-failure、先 Worker 后 Agent 的启动顺序、先 Agent 后 Worker 的停止顺序、supervisor 30 秒与 unit 35 秒停止上限均保持。脚本要求本次初次启动没有自动重启；启动异常不能被自动重启掩盖。

[返回导航](#s7第十二次变更__PKT_LABEL__-__PKT_DATE_COMPACT__的换配置服务切换与启动)

## 独立启动读回

[S7-startup-readback.mjs](S7-startup-readback.mjs)读取本次 systemd 启动的 JSON 日志、当前快照、配置、启动证明、当前部署租约、Agent 和 Worker 两份启动绑定、实际进程、执行 socket 和 HTTP 监听。它检查：

- 部署身份与 S0 一致，epoch（租约代数）等于绑定的 `authority.authorityEpoch`。正式启动领取新租约，启动后的 fencing token（防止旧进程继续写的递增编号）必须大于 S0 绑定的值，并与当前数据库、两个启动绑定和双方就绪日志完全相同。
- Worker 与 Agent 使用同一 worker 实例和启动身份；双方真实就绪，协议为 `execution.v2`，Worker 的适配器清单是 `tools-disabled`（Worker 不再运行沙箱工具）；Agent 使用正式 Pi 和 Memory 路径。
- 两个子进程实际 UID/GID 为 __PKT_SERVICE_UID__/__PKT_SERVICE_GID__，没有新权限和 capability；Node 和执行入口来自新运行时，父进程是本次的新 supervisor（`__PKT_LABEL__-__PKT_DATE_COMPACT__/pair-supervisor.mjs`）。
- HTTP 只监听配置中的本机地址，监听由当前 Agent 持有；执行 socket 为服务账号拥有的 0600 socket。外部监听、额外启动、错误、超时、心跳丢失等事件均拒绝。

Doctor（自检命令）实际有七个依赖键。已知 [BL-20261008-007](../../../../docs/backlog/BL-20261008-007-doctor-把-已-配-置-内-置-身.md) 只允许 `identity=unavailable` 且 `ready=false`；`authority`、`schema`、`sqlite`、`payload`、`worker`、`memory` 六项必须全部 `available`。[verify-doctor.mjs](verify-doctor.mjs) 独立检查输出，不能以一条 success 或 ActiveState 代替两进程检查。

成功后 root 写 `/var/lib/himawari/__PKT_LABEL__-__PKT_DATE_COMPACT__-evidence/s7-startup-verification.json`（root:himawari-prod 0640，格式 `himawari.__PKT_LABEL__-change-startup-verification.v1`）。报告必须有 `passed=true`、配置、快照、回执的 SHA、运行时摘要、当前租约和 `currentEpoch`、`currentFencingToken`。S8 必须先读取这份报告，才在切换后的配置下做数据库读回。

S7 保留原始 stdout/stderr、启动日志、unit 前后属性、旧 unit 与编排回执。它不把配置、token、消息正文、工具结果或完整环境输出到聊天。S7 证明启动读回；它没有执行付费模型请求，所以读网页和 DeepSeek 能否真的返回结果，要靠之后的一次真实对话确认；它也没有验证 systemd 崩溃后自动重启。

[返回导航](#s7第十二次变更__PKT_LABEL__-__PKT_DATE_COMPACT__的换配置服务切换与启动)

## 失败与用户包装

任一前检失败，脚本不会切换 unit。切换后失败，脚本停止本次新 unit，保留新 unit、配置、状态、日志和失败回执。它不恢复旧 unit，不启动旧版本，不继续 S8/S9，也不自动重试验收或工具 read。

若自动权限检查在执行前拒绝，用户在仓库根目录运行步骤入口，不产生另一套步骤：

```bash
bash <操作包目录>/steps/run-user-step.sh S7_DB_STATUS
bash <操作包目录>/steps/run-user-step.sh S7_CONFIG_APPLY
bash <操作包目录>/steps/run-user-step.sh S7_SWITCH_START
```

后两条只适用于该步尚未开始的拒绝。`S7_CONFIG_APPLY` 已写入 started 报告，或 S7 已切换、启动后，任何失败都先报告用户并保留现场，不能重新执行。最后的真实聊天由用户另行执行。

[返回导航](#s7第十二次变更__PKT_LABEL__-__PKT_DATE_COMPACT__的换配置服务切换与启动)

## 清理候选

切换启动成功后，全部报告、状态读回、日志和恢复点都保留；运输目录里可重建的副本由 `scripts/delivery-mode/release-cleanup.py` 在上线结束时清理。

旧版本（`/opt/himawari/releases/__PKT_DATE__-__PKT_LABEL__`）和新版本（`/opt/himawari/releases/__PKT_DATE__-__PKT_LABEL__`）的正式安装、正式 state/jobs/secrets（包括 `deepseek-web` 密钥文件）、授权目录、证据根、备份和恢复点不在清理候选中。失败现场不进入自动清理。恢复只按[维护恢复流程](../maintenance/S9-rollback.md)由 Andy 具体批准的路线手动执行；清理不会触发它。

[返回导航](#s7第十二次变更__PKT_LABEL__-__PKT_DATE_COMPACT__的换配置服务切换与启动)

## 包自带检查

按用户决定 G180 的快速模式，第十二次不在 Hermes（用户的另一台 Linux 服务器）上跑 L2–L4 测试、不做整包演练，也不做“生产形状演练”。冻结前只运行包自带的检查：`systemd/fixtures/verify-doctor.test.mjs`（用锁定的 Node 检查 `verify-doctor.mjs` 对 Doctor 输出的判断）、`maintenance/verify-fixtures.mjs` 等固定样例检查、`inputs/check-packet-consistency.py` 和 `steps/verify-steps.py`。它们都没有执行固定生产目标的 S7 脚本。

因此第十二次的 `S7_CONFIG_APPLY` 和能力升级，第一次完整运行就在生产上；生产上的真实 systemd、AppArmor（Ubuntu 的程序访问限制）、UID __PKT_SERVICE_UID__ 和当前数据库状态，由 Andy 在批准后的冻结操作中检查，不能用任何固定样例的结果代替。

[返回导航](#s7第十二次变更__PKT_LABEL__-__PKT_DATE_COMPACT__的换配置服务切换与启动)
