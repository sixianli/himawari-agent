---
status: active
document_type: adr
decision_status: accepted
supersedes: ""
superseded_by: ""
amends: ""
date: "2026-11-12"
covers: "apps/agent-service/src/production-sandbox-services.ts, apps/execution-worker/src/production-worker-composition.ts, apps/execution-worker/src/service-main.ts, apps/execution-worker/test/service-main.unit.test.ts, ci/operations-pending.json, packages/application/src/services/capability-lifecycle-service.ts, packages/application/src/services/recent-authentication-service.ts, packages/execution-contracts/src/sandbox-qualification-v1.ts, packages/gateway-contracts/src/client-capabilities.ts, packages/persistence-sqlite/src/sqlite-durable-operations.ts, packages/platform-node/src/capabilities/capability-deployment.ts, packages/platform-node/src/state-root-layout.ts"
verified_at: "7c8521fe5f55e7dd57c5bd52badd16eef647502e"
---

# ADR 0254：能力重新启用是一条原子命令，核对封存快照和执行进程通过检查后的公布

<a id="contents"></a>

## 阅读导航

- [前提和来源](#premises)
- [背景](#context)
- [决定](#decision)
- [进程之间新增的一份文件](#process-contract)
- [为什么对照快照就够](#why-snapshot)
- [比较过的方案](#options)
- [已知问题](#known-issues)
- [后果](#consequences)
- [关联文档](#references)

<a id="premises"></a>

## 前提和来源

1. 停用能力只允许从在用状态进入：`packages/application/src/services/capability-lifecycle-service.ts` 的 `disable` 调用 `invalidate(capabilityRef, "disabled", ["active"], expectedRevision)`。
2. 现有的“激活”只接受“安装已批准”：同文件 `activate` 里 `current.lifecycle !== "installation_approved"` 时抛错。所以已停用的能力不能直接激活。
3. 停用时同一个事务撤销该能力的执行句柄并取消它名下的定时任务：`packages/persistence-sqlite/src/sqlite-durable-operations.ts` 的 `invalidateCapabilityAuthority`，把个数存进 `lastInvalidation` 的 `cancelledScheduledJobs`。
4. 服务器端验最近认证的办法：`packages/application/src/services/recent-authentication-service.ts` 的 `assertRecentAuthentication` 在 `expectedAuthenticationRef` 为空或不等于当前会话的 `authenticationRef` 时拒绝。
5. 部署快照加载器要求资格记录的 `checkedAt` 距加载时刻不超过 5 分钟：`packages/platform-node/src/capabilities/capability-deployment.ts` 的 `CAPABILITY_DEPLOYMENT_MAX_QUALIFICATION_AGE_MS = 5 * 60 * 1_000`。这条只管启动时的准入，同文件 `revalidateCapabilityDeploymentSnapshot` 上方的说明原话是 “Qualification freshness gates admission; subsequent jobs still verify snapshot bytes and the actual host/runtime binding.”
6. 执行进程启动时现场跑一遍资格检查并和快照比对：`apps/execution-worker/src/production-worker-composition.ts` 的 `qualifyProductionWorkerDeployment` 调用 `qualifyDeployment`。
7. 执行进程写启动绑定不等资格检查完成，两件事并行进行：`apps/execution-worker/src/service-main.ts` 里 `waitForAgentBinding` 和 `qualifyProductionWorkerDeployment` 经 `bindingThenQualification` 一起等，`waitForAgentBinding` 内部调用 `writeWorkerServiceBootBinding`。启动绑定的字段里没有快照摘要：`packages/platform-node/src/state-root-layout.ts` 的 `WORKER_BOOT_BINDING_FIELDS`。
8. 两个进程成对重启：[ADR 0036](https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0036-agent-worker-restart-as-a-pair.md) 决定第 1 条“Agent 和 Worker 是一个重启单位”。

[↑ 返回阅读导航](#contents)

<a id="context"></a>

## 背景

2026-11-12，Andy 同意“重新启用 = 重新检查 + 面容，定时任务不自动恢复”（四块功能设计线程的结论；方案文件在仓库之外的项目文件夹里，本 ADR 把用到的结论都写在下面）。此前能力一旦停用，没有任何命令能让它回到在用（前提 2）。

对标：本线程没有单独调研其他产品的做法，沿用设计线程方案的结论。根因层面的处理是：给“已停用到在用”一条受控的路径（先验面容、再核对），而不是把安装审批流程改宽。

第一版实现让重新启用走部署快照加载器，结果启动 5 分钟后必然失败（前提 5）。设计线程因此定下：运行期核验另写入口，不走启动准入那条规则，也不放宽那个数。

[↑ 返回阅读导航](#contents)

<a id="decision"></a>

## 决定

2026-12-21 起：本命令没有调用方，按 [ADR 0364](0364-adjust-seven-accepted-decisions-after-the-december-review.md) 决定 3 和这份 ADR 一起删除；删之前下面仍是现状。

1. 新增命令 `capability.reactivate`，载荷是能力编号、期望版本号（即 `expectedRevision`，能力记录的修订号）、原因码、最近认证引用。本命令归“改”类操作：要面容确认，服务器端核对最近认证。
2. 顺序：先验最近认证；再核对期望版本号（不符返回冲突）；状态必须是已停用；然后做下面三项核对，全部通过才把状态从已停用直接写成在用。任何一步失败，能力记录不变。
   - (a) 快照文件的摘要仍等于配置里封存的摘要。
   - (b) 这个能力的编号、版本、安装包摘要和快照里那一条完全一致。
   - (c) 执行进程在通过现场检查之后公布了一份记录，记录里的启动编号等于 agent-service 当前认定的对端启动编号，记录里的快照摘要等于配置里封存的摘要。
3. 每种失败给出各自的原因码：快照读不出、快照摘要不符、能力不在快照里、执行进程没有公布、启动编号不符、执行进程准入的是另一份快照。
4. 不恢复执行句柄，不恢复被取消的定时任务。`lastInvalidation` 原样保留。重新启用不改能力声明和资格记录，只改状态、修订号和更新时间。
5. 现有的“已停用直接激活”仍被拒绝（`activate` 不动）。重新启用不依赖退回上一版。
6. 审计：复用现有治理命令的审计追加，动作名是命令类型。
7. 同一条命令重放：记录已是在用且修订号等于期望加 1 时，直接返回同一结果，不再核对、不重复写。
8. 生产网关只在核验入口已装配时才把 `capability.reactivate` 列进已安装清单。配置里没有部署快照时不装配核验入口，命令不进已安装清单。
9. 调用方是 iPhone 端，网页控制中心不加重新启用的按钮（Andy 2026-11-12 定：有 App 版就不再做网页版）；2026-11-24 iPhone 只留一个主对话后，原来要放按钮的“它会的本事”页已删，现在 iPhone 和网页都没有调用方，`ci/operations-pending.json` 里登记为“缺：调用方”，后端和测试保留。手机端界面和回执的说法是“核对安装包和上线时的检查结果”，不写“已重新检查运行环境”。
10. 最近认证在写幂等收据之前先验一次（和停用、退回相同）：认证没过的请求不留收据，不占用那个幂等键。

[↑ 返回阅读导航](#contents)

<a id="process-contract"></a>

## 进程之间新增的一份文件

这是进程间契约的改动，单列说明。

- 执行进程启动时先读 authority 并核对部署、主人、agent 三项与配置一致，一致后才删掉上一次留下的记录（authority 读不出或身份不符时保留，同部署但未激活仍会删除）；现场检查通过、且拿到 agent-service 的绑定之后，才写出 runtime/execution-worker.qualified.json。字段：`schemaVersion`、`workerInstanceId`、`workerBootId`、`deploymentId`、`snapshotDigest`。读到这份文件且启动编号对得上，就等于这次启动的现场检查已经通过。写出记录之后启动仍然失败的（例如后面的装配或监听出错），退出前把记录删掉；正常停止时也删掉。
- 现有的启动绑定文件 `execution-worker.boot.json` 的格式和写入时机都不变，agent-service 启动时等的仍是它，启动顺序不受影响。
- 读写沿用启动绑定的安全做法，和启动绑定共用同一对函数（`commitWorkerRuntimeRecord`、`readWorkerRuntimeRecord`）：临时文件加原子改名、权限 0600；读时拒绝符号链接、组或其他人可读写的文件、属主不是服务账号的文件、超过 16384 字节的文件、多余字段。
- 两个进程成对重启（前提 8），所以不考虑新旧版本混跑，文件不做旧格式兼容。
- 上线脚本不用改：`scripts/delivery-mode/` 下读启动绑定的是 `packet-template/systemd/S7-startup-readback.mjs`（调用 `readWorkerServiceBootBinding`），它读的那份文件没有变。

[↑ 返回阅读导航](#contents)

<a id="why-snapshot"></a>

## 为什么对照快照就够

事实：重新启用时不在生产机上现场重跑隔离检查。它核对的是上线包里封存的部署快照，加上执行进程这次启动时现场检查通过的证据（决定第 2 条的 (c)）。

为什么够：

- 能被重新启用的只能是当前快照里带的那一条；不在快照里、版本或摘要对不上的一律拒绝。
- 现场检查在执行进程启动时做过一次（前提 6），(c) 确认的就是“这次启动做过、通过了、对的是同一份快照”。
- 重新启用只决定这个能力在不在可用清单里。真正调用时，沙箱服务仍然复核快照文件摘要（`apps/agent-service/src/production-sandbox-services.ts` 调用 `revalidateCapabilityDeploymentSnapshot`）。

局限：快照和执行进程的公布只证明“启动时检查通过”，不证明“此刻机器上的隔离环境仍然健康”。所以界面不写“已重新检查运行环境”。执行进程被强杀或崩溃时来不及删记录，记录会留到它下次启动；这段时间里重新启用仍可能通过，但执行进程不在，能力调用不了。

[↑ 返回阅读导航](#contents)

<a id="options"></a>

## 比较过的方案

- 两步走（先回到待批准安装，再由主人批准）：没采纳。第二步失败会停在“已批准未激活”，主人看到的状态更多。
- 重新启用时同时恢复定时任务：没采纳。被取消的任务可能已过期，自动恢复等于不经确认重新授权。
- 让重新启用走部署快照加载器，或给加载器传一个很大的最大年龄：没采纳。那条新鲜度规则是启动准入用的（前提 5），放宽它会同时放宽启动准入。
- 不加文件，只确认执行进程在服务：没采纳。那样“同一份快照”只是假设两个进程的配置相同，不是核对。
- 把摘要加进现有的启动绑定：没采纳。写启动绑定不等现场检查完成（前提 7），加进去就不能表示“检查已通过”。

[↑ 返回阅读导航](#contents)

<a id="known-issues"></a>

## 已知问题

- 已解决（PR 439）：写这份 ADR 时，`CapabilityLifecycleService` 的 `qualify` 要求资格记录的六项管控全部为真，而部署快照加载器要求带沙箱证据的记录 `resourceCeilings` 为假，两处相反，加载器放行的记录过不了 `qualify`。现在两处共用 `packages/execution-contracts/src/sandbox-qualification-v1.ts` 里的 `sandboxEnforcementClaimsMatchEvidence` 和 `sandboxRequiredControlsEnforced`。重新启用不走 `qualify`，前后都不受影响。
- 执行进程“现场检查通过后才写出记录”的顺序，由 `apps/execution-worker/test/service-main.unit.test.ts` 保证：现场检查没通过时没有记录、上一次的记录被删掉；检查通过之前读不到记录，通过之后、装配之前读得到，随后装配失败时记录被删掉。这条测试里现场检查和装配两步是替换掉的，其余是真实启动流程。用真实的现场检查完整启动成功、正常停止时删掉记录，这两条没有自动测试，要在有上线包的环境里用进程级测试或上线后的读回确认。

[↑ 返回阅读导航](#contents)

<a id="consequences"></a>

## 后果

- 不改表，不改迁移号，不改发给模型的内容。
- 契约新增一个命令类型；运行目录多一份文件。
- 手机能力表（`packages/gateway-contracts/src/client-capabilities.ts`）已登记 `capability.reactivate`，归“改”类（要面容），Swift 端生成文件同步；手机上还没有按钮（见上面第 9 条）。
- 重新启用只恢复能力本身，句柄和定时任务不回来。

[↑ 返回阅读导航](#contents)

<a id="references"></a>

## 关联文档

- [ADR 0036：Agent Service 与 Execution Worker 必须成对重启](https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0036-agent-worker-restart-as-a-pair.md)

[↑ 返回阅读导航](#contents)
