---
status: active
document_type: adr
decision_status: accepted
approved_version: "2d5348d8e28f"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrLgyqrnGwVRtEMmjWoBrPtF"
approved_at: "2026-12-25T06:30:32Z"
approved_choice: "两样都拿掉"
implementation: in_progress
supersedes: ""
superseded_by: ""
amends: "docs/adr/0298-where-tools-run.md, docs/adr/0351-deploys-hand-over-to-the-new-version-without-the-app-noticing.md"
date: "2026-12-25"
covers: "scripts/deploy/pair-supervisor.mjs, apps/agent-service/src/service-main.ts, packages/persistence-sqlite/src/schema-catalog.ts"
verified_at: a3f705d778276632dab441d539cb70d267a7d51c
---

# ADR 0411：拿掉空转的后台进程和 22 张旧沙箱的表

<a id="ask"></a>

## 要定什么

**旧沙箱的代码删到最后一批了，剩下两样空的东西也拿掉：一个什么都不干的后台进程，和 22 张没人用的表。**

| 东西 | 现在 | 拿掉以后 |
| --- | --- | --- |
| 后台进程（Execution Worker，以前替旧沙箱跑命令） | 一个工具都没有，一直占约 134 MB 内存；它一退出，整个 Himawari 跟着重启 | 只剩一个服务进程 |
| 22 张旧表 | 21 张是 0 行；`capability_declarations`（旧能力清单）剩 3 行，还害得生产机多留两份 12-11 的旧程序删不掉 | 表和这 3 行都删掉，删了找不回来 |

你用起来没有变化。命令、改文件、开网页都在你自己的电脑里跑（[ADR 0298](0298-where-tools-run.md)），不经过这个进程，也不碰这些表。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做。** 代码只在隔离的电脑或容器里跑，没有在服务旁边再留一个执行进程的做法。OpenAI 的说明：“A container is a fully sandboxed virtual machine that the model can run Python code in.”（<https://developers.openai.com/api/docs/guides/tools-code-interpreter>）。Claude 的说明：“Run Python and Bash code in a sandboxed container”（<https://platform.claude.com/docs/en/agents-and-tools/tool-use/code-execution-tool>）。

**根因还是表面。** 根因。这个进程和这些表唯一的用处是旧沙箱，旧沙箱已经没了。留着它们，每次上线都要多核对一个进程，它自己出错还会连累正常的服务。

<a id="premises"></a>

## 前提

1. 执行进程里一个工具都没有：ADR 0298「进程和历史」写“执行进程里现在一个工具都没有，只剩启动、握手和存活检查”；代码在 `apps/execution-worker/src/service-main.ts`。
2. 它退出会带倒整个服务：[scripts/delivery-mode/packet-template/systemd/pair-supervisor.mjs](https://github.com/sixianli/himawari-agent/blob/df23db950a/scripts/delivery-mode/packet-template/systemd/pair-supervisor.mjs) 的 `childEnded` 对正在服务的那一对，任一个退出就 `stop(1, ...)`。服务的健康检查也要它在（`apps/agent-service/src/service-main.ts` 的 `WORKER_NOT_READY`）。
3. 占用内存：2026-12-25 13:31 JST 生产读数，执行进程 137,024 KB（[运行 51724030732](https://github.com/sixianli/himawari-agent/actions/runs/51724030732)）。
4. 旧表行数：2026-12-23 20:47 JST 生产读数，`capability_declarations` 3 行，其余 21 张 0 行（[运行 51324410683](https://github.com/sixianli/himawari-agent/actions/runs/51324410683)）。删之前再读一次。
5. 两份旧程序删不掉：上线日志里 `CLEANUP_KEPT named-by-database:capability_declarations.record_json` 留着 `2026-12-11-c927cfb89983d` 和 `2026-12-11-cb3017693d631`（[运行 51734783358](https://github.com/sixianli/himawari-agent/actions/runs/51734783358)）。
6. 上线时常驻的守护进程不换，只换它带的那一对进程（ADR 0351 决定 2）。所以旧守护进程还在时，新版本的包里仍要有一个叫 `himawari-execution-worker` 的程序给它启动。
7. 表要等代码不再用它的版本上线以后才能删（ADR 0351 决定 4）。代码不再用它们的改动是 [PR 1864](https://github.com/sixianli/himawari-agent/pull/1864)。
8. 重启一次约 20 秒：停旧服务 7 秒、启动和健康检查 12 秒（ADR 0351 前提 1 的实测）。
9. 留下的表里只有 `authorization_reservations.handle_ref` 一列指向这 22 张表，在装好全部迁移的空库上逐张查过外键。

<a id="decision"></a>

## 决定

1. **拿掉执行进程，分两次上线。**
   1. 第一次：服务启动和健康检查不再等执行进程；守护进程改成看这个版本的包里有没有执行进程，有才启动。包里先放一个只等停止信号的占位程序，给还没换掉的旧守护进程用。
   2. 上线后在你不用的时候重启一次服务，换上新守护进程。重启约 20 秒，App 会短暂显示“正在重连”，只这一次。
   3. 第二次：删掉占位程序、执行进程的代码、它和服务之间的通信协议、令牌文件，以及上线、装机、演练脚本里对它的核对。
2. **退回旧版本照样能用。** 旧版本的包里有执行进程，守护进程看到就照旧启动两个。
3. **22 张旧表一次删掉，连同 `capability_declarations` 的 3 行。** 等 PR 1864 上线后再推；删之前读一次生产行数，除了这 3 行还有别的数据就停下来问你。`authorization_reservations` 去掉 `handle_ref` 一列，其余数据原样保留。
4. **上线后读回。** 服务正常、0 次重启，生产机上只剩一个服务进程，22 张表不在了，两份 12-11 的旧程序被清理掉。

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/integration/production-http-composition-process.test.ts`「[I-261223-a0mi] the old release leaves by itself while the Mac's Chrome stays connected」：两个都不带执行进程的版本，靠守护进程换手 |  |
| 2 | 已做 | `test/tooling/pair-supervisor-handover.test.mjs`「[ADR 0411] runs only the agent of a release that ships no worker, and both programs again after going back to one that does」 |  |
| 3 | 已做 | `packages/persistence-sqlite/test/drop-old-sandbox-tables-migration.contract.test.ts`「[ADR 0411] drops the old sandbox tables and keeps every reservation, its index and its revision triggers」 |  |
| 4 | 没做 | 第二次上线后读回 | 2027-01-08 |

<a id="options"></a>

## 放弃的做法

- 都留着：每次上线多核对一个没用的进程，它出错还会让 Himawari 重启。
- 一次上线就删掉执行进程：正在跑的旧守护进程找不到它，会判新版本启动失败，上线过不去。
- 旧表先导出再删：里面只有 3 条旧程序的登记，没有你的对话、记忆或文件；机外备份按规则还会留最多约 4 周。
