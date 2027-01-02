---
status: active
document_type: adr
decision_status: accepted
approved_version: "7e7f86aad103"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrXj3RPft3EYYPHtdX5rgwHo"
approved_at: "2026-12-21T22:06:38Z"
approved_choice: "同意新版 7e7f86aad103"
implementation: implemented
supersedes: ""
superseded_by: ""
amends: "docs/adr/0293-how-production-deploys-work.md"
date: "2026-12-17"
covers: "scripts/deploy/handover.py, scripts/delivery-mode/deploy.sh, scripts/delivery-mode/rollback.sh, scripts/delivery-mode/packet-template/systemd/**, scripts/delivery-mode/packet-template/maintenance/**, apps/agent-service/src/service-main.ts, packages/platform-node/src/device-api-routes.ts, .github/workflows/deploy-rehearsal.yml"
verified_at: e03a8ad6751f13ddcfa56348079cc350039604d3
---

# ADR 0351：上线时新旧版本当面交接，App 感觉不到断线

<a id="contents"></a>

## 阅读导航

- [两个问题的回答](#answers)
- [前提](#premises)
- [根因](#root-cause)
- [决定](#decision)
- [实现对照](#implementation-map)
- [上线顺序](#delivery-order)
- [实现说明](#implementation-notes)
- [放弃的做法](#options)
- [后果](#consequences)

本文的“停服窗口”指上线时旧版本已经停下、新版本还没起来的那段时间，App 在这段时间里连不上。“门口”指新加的一个常驻转发程序：Cloudflare 隧道（`cloudflared`，把公网请求转到生产机的程序）把请求交给它，它再交给当前在班的服务。“在班”指持有数据库写权的那个服务进程；“待命”指新版本已经启动、预热好，但还没拿写权、不接请求。“交接”指旧版本交出写权、新版本接过写权的那一下。“写权”是数据库里 `authority_leases` 表的一行租约，同一时间只有一个进程能持有，30 秒到期。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。** 用户什么都看不到：没有“正在重连”，请求不报错，最多慢一点。做法有四个共同点。

- 先起新的、确认健康，再把流量切过去，旧的处理完手上的请求再退。37signals 的 Kamal Proxy（Rails 8 默认的上线工具，单机跑 SQLite 也用它）原话：新实例“as soon as those health checks succeed, will start routing traffic to it”，并且 `deploy` 会“wait for traffic to drain from the old instance”（<https://github.com/basecamp/kamal-proxy>）。
- 监听端口由一个不重启的东西拿着，程序重启时新连接排队而不是被拒。Cloudflare 自己的代理用 systemd 拿着套接字，旧进程不再接新连接、继续服务已有连接；他们 2026-02 开源的 ecdysis 写明目标是“no live connections are dropped, and no new connections are refused”（<https://blog.cloudflare.com/oxy-the-journey-of-graceful-restarts/>、<https://blog.cloudflare.com/ecdysis-rust-graceful-restarts>）。
- 长连接由服务端先说“请换一条线”，客户端马上重连并从断点补齐。Discord 网关的 7 号消息就是 Reconnect，客户端带上最后的序号 Resume，漏掉的事件会重放（<https://docs.discord.com/developers/topics/opcodes-and-status-codes>）。
- 单写者数据库靠“交接写权”而不是“停机换人”。Fly.io 的 LiteFS（SQLite 的复制方案）在滚动上线时把主节点身份交给另一个候选者，官方 FAQ 写滚动上线“may have a short window of a few milliseconds of write availability loss”；只有一台机器、没人可交接时才会停服（<https://fly.io/docs/litefs/faq>、<https://community.fly.io/t/zero-downtime-deployments-with-litefs/15572>）。表结构变化用“先加后删”分两次上线，Stripe 的做法是先双写、再切读、再切写、最后删旧（<https://stripe.com/blog/online-migrations>）。

ChatGPT、Claude 的上线流程没有公开的一手资料，这里不下结论；它们的用户在上线时看不到断线，这是现象。

**根因还是表面。** 根因。现在的上线是“先停旧的、再备份、再迁移、再起新的”串成一条，四步全落在停服窗口里，而且公网入口直接连到服务进程，进程一停端口就没人接。本方案把能提前做的全部挪到停服之前，把必须串行的只剩“交出写权、接过写权”这一下，并在门口把这一下的请求接住。缩短停服、攒批少上线、拉长 App 的宽限都是表面，见[放弃的做法](#options)。

<a id="premises"></a>

## 前提

代码在 main `e03a8ad6` 上核过；上线数据来自 GitHub Actions 的 Deploy production 运行日志。

1. 2026-12-17 21:00 JST 的“正在重连”是上线停服：[运行 50043717881](https://github.com/sixianli/himawari-agent/actions/runs/50043717881) 日志 `DEPLOY_STEP_START S2_STOP 2026-12-17T11:59:12Z` 到 `DEPLOY_STEP_PASSED S7_SWITCH_START` 在 `12:00:11Z`，停服 59 秒。四步分别是停旧服务 7 秒、备份 27 秒、换配置和迁移 14 秒、启动和健康检查 12 秒。
2. 2026-12-17（JST）一天成功上线 24 次，其中 20 次真的停了服（另 4 次是已在跑、跳过），每次 54–81 秒，合计约 21 分钟；09:38 到 20:59 之间 11 次。数据取自这 24 次运行的日志里 `S2_STOP` 和 `S7_SWITCH_START` 两行的时间。
3. 上线步骤顺序（`scripts/delivery-mode/deploy.sh` 第 110 行）：`actions=(S1_TRANSPORT S1_INSTALL S6_COMPUTER_CHECK S1_COPY_CHECK S2_STOP S3_COPY51 S7_CONFIG_APPLY S7_SWITCH_START)`。
4. 公网入口（`docs/runbooks/production-web-entry-runbook.md` 第 55 行）：“`himawari.siyi.win` 经隧道 `himawari-prod` … 转到生产机 `http://127.0.0.1:8400`”。服务停着时这个端口没人监听。
5. App 断线超过 3 秒才显示“正在重连”（`clients/apple/Sources/HimawariCore/OfflineNotice.swift` 第 5 行 `graceSeconds: TimeInterval = 3`）。
6. App 已经认得“服务端让你换线”：收到 `device.reconnect` 事件就当计划内断开，立即重连、不报断线（`clients/apple/Sources/HimawariCore/DeviceEvents.swift` 第 231 行 `if event.event == "device.reconnect" { return .reconnect(.serverRotated) }`，第 192 行 `if reason.planned { continue }`）。服务端现在只在连接到最长时限时发它（`packages/platform-node/src/device-api-routes.ts` 第 881 行 `reasonCode: "CONNECTION_MAX_LIFETIME"`）。重连时带断点补发（`DeviceEvents.swift` 的 `CursorStore`）。
7. 写这份方案时，写权是 30 秒租约（2027-01 起改成一把系统锁，没有租约了，见 [ADR 0448](0448-one-machine-one-lock-decides-who-writes.md)）；被强杀的旧版本留下没释放的租约时，备份那一步要等它到期（[ADR 0293](0293-how-production-deploys-work.md#failure) “占用标记还没到期就等到它到期”）。
8. 服务已经能监听 Unix 套接字（只在本机用的通信文件）而不是端口（`service-main.ts` 第 679 行 `{ readonly kind: "unix"; readonly path: string }`）。
9. 服务在输出中途重启，半截文字丢掉、由模型重新生成（[ADR 0325](0325-run-progress-is-kept-in-memory-and-only-steps-are-stored.md) 第 73 行“服务器在输出中途重启，这一步已经写出的半截文字找不回来，要等模型重新生成”）。所以现在每次停服还会打断正在写的回答。
10. SQLite 的 WAL 模式（改动先写进旁边的日志文件）允许同一台机器上多个进程同时读、一个写（<https://sqlite.org/wal.html>）。`sqlite3_rsync` 可以在库正在使用时同步，结果是“a fully-consistent snapshot of ORIGIN at an instant in time”，相近的两份库只传极少数据（<https://sqlite.org/rsync.html>）。
11. Caddy（开源 Web 服务器和反向代理，Apache 2.0 许可）的 lb_try_duration 在后端连不上时让请求等着重试，连接失败时不分 GET、POST 都会重试；后端可以是 Unix 套接字；`text/event-stream`（App 长连接用的格式）立即转发不缓冲（<https://caddyserver.com/docs/caddyfile/directives/reverse_proxy>）。
12. Andy 2026-12-07 已要求“上线不停服”（`docs/incidents-and-gates.md` 第 190 行 I-261129-45rf：“缩短停服（Andy 要上线不停服）”），当时做的是缩短停服和 App 自动重连。2026-12-08 的决策卡上没有选“socket 排队”（项目记忆 `/deploy-downtime-app-reconnect.md`，未核实卡片原文）。

<a id="root-cause"></a>

## 根因

从“你什么时候会撞上”往下拆：你撞上的概率 = 停服总时长 ÷ 你用的时长。停服总时长 = 上线次数 × 每次停服。上线次数是开发节奏决定的（一天 20 次），不该为了你的体验去压；每次停服 54–81 秒，是因为停服窗口里串着四件事（前提 1、3）。

再看这四件事哪件真的必须在停服时做：

- 备份：只是要一份“迁移前的样子”。`sqlite3_rsync` 能在服务运行时同步出某一时刻的完整快照（前提 10），提前同步好，交接那一刻只补最后几页。
- 换配置和迁移：配置可以提前写好；绝大多数上线没有迁移，有迁移的在 `S1_COPY_CHECK` 已经在副本上实测过要多久。
- 新版本启动和预热：完全可以在旧版本还在服务时做，前提是新版本启动时不抢写权（前提 7）。
- 真正必须串行的只有“旧的交出写权、新的接过写权”，加上少数上线里的迁移。

另一半根因在入口：端口直接由服务进程监听（前提 4），进程一换，Cloudflare 那头立刻 502，App 3 秒后显示“正在重连”（前提 5）。即使停服只有 1 秒，没人接的请求也会失败。所以要同时做两件事：把窗口压到只剩交接，并在门口把交接那一下的请求接住。

<a id="decision"></a>

## 决定

1. **加一个常驻的门口。** 生产机装 Caddy（前提 11），监听 `127.0.0.1:8400`，`cloudflared` 的配置不动。Caddy 把请求转给固定的 Unix 套接字 `/run/himawari/active.sock`，谁在班谁监听它。套接字暂时没人监听时，Caddy 用 lb_try_duration 让请求等着、隔一小段重试，而不是报错；等待上限取 Cloudflare 回源的超时时间减去余量，从 Cloudflare 官方文档读出后写进实例文件，不在模板里写死。上线时不重启门口。
2. **服务分待命和在班两种状态。** 服务单元仍是一个 `himawari-prod.service`，单元里的守护进程（pair-supervisor，管 Agent 和 Execution Worker 这一对进程）改成能同时带新旧两对进程，每个版本用自己的运行目录，新旧两版可以同时在跑。部署脚本通过一个只有 root 能写的请求文件加 `SIGUSR2` 信号让守护进程“拉起新版本待命”“让旧版本交班”“撤掉新版本”。不用 systemd 模板单元 `himawari-prod@<版本>.service`，因为仓库里 40 多处脚本、检查和文档按这个单元名找服务，全改一遍风险大、收益为零；父进程不换、只换子进程也是 nginx 和 Cloudflare ecdysis 平滑升级的做法。新版本以待命状态启动：读配置、开数据库只读、加载向量模型、起 Execution Worker、做健康检查，但不拿写权、不起定时任务、不监听 `active.sock`。现在启动时写库的几件事（登记部署、记录版本启动）挪到接班之后。
3. **交接按固定次序。**
   1. 旧版本收到“准备交班”（守护进程在旧版本的运行目录写一个交班标记，再发停止信号；没有这个标记的普通停止照旧立刻打断运行）：照常服务，不再等所有运行同时停在两步之间，而是让每个运行各自走到下一步就停：模型这一轮的回复已经完整收到、下一个工具调用还没执行时，存下恢复点（包括这一步的过程记录编号和当时的写权编号）再停，运行只释放租约、不算出错；正在写最终回答的运行写完就是做完，不打断（避免前提 9 的半截回答重写）。新版本接班后认领这些停下的运行，从恢复点接着执行那个工具，同一轮回答不重写。等待上限取最近 7 天每一步耗时的 P99（99% 的步骤在这个时间内做完），从过程记录里算，不写死，且不超过运行停止的超时；旧版本把这个上限写进运行目录，守护进程的强制结束计时按它顺延，保证不会在上限内被强杀。到上限仍没停下的运行照旧打断，由新版本按现有的重启恢复接着做。
   2. 旧版本给每条 App 长连接发 `device.reconnect`（App 已经会立即重连、不报断线，前提 6），关掉 `active.sock` 的监听，写完手上的事务，释放写权并把 WAL 并回主文件。
   3. 部署脚本对这一刻的库开始 `sqlite3_rsync` 增量同步（提前已同步到几秒前），拿到交接时刻的一致快照作为回退点（前提 10）。
   4. 新版本拿写权（新的授权编号），有迁移就迁移，监听 `active.sock`，起定时任务。门口里等着的请求（包括 App 的重连）这时接上。
   5. 旧版本不退出，以待命状态留到新版本健康运行满一段观察期（取 `S1_COPY_CHECK` 和交接实测，不写死），然后退出。观察期内新版本不健康，旧版本按同样次序接回来，不用还原数据库（见第 4 条）。
4. **表结构只做“老版本也能用”的改动。** `S1_COPY_CHECK` 在副本上迁移完之后，再用正在服务的旧版本对这份迁移过的副本做一次启动和健康检查；旧版本读不了新结构就不上线，改动要拆成“先加、后删”两次上线（Stripe 的做法，见[两个问题的回答](#answers)）。这样回退永远只是“旧版本接回写权”，数据库不用换回去。
5. **每次上线都量用户能感觉到的断线，超了就算失败。** 上线时生产机上跑一个探针：一直从门口发请求、挂着一条长连接。部署日志写 HANDOFF_GAP：失败请求数、请求最长等了多久、长连接是否收到 `device.reconnect` 并在多久内重连上。门槛是失败请求为 0、长连接重连小于 App 的宽限（从 `OfflineNotice.graceSeconds` 读出，不写死），超了就拦。请求最长等了多久只记录、不拦：App 只在断线超过宽限时显示“正在重连”（`OfflineNotice.connectionChanged` 只看连接），门口接住的请求连接不断，只是这一次回答晚几秒；生产上打出交接用时的两次真交接里，旧版本开始交出写权到新版本就绪用了 2.3 和 2.6 秒，有运行正走到一半时还要等它停在下一步之前（决定 3.1），所以等待会超过 3 秒却不会显示断线。同一个探针在每个 PR 的 Deploy rehearsal（`.github/workflows/deploy-rehearsal.yml`）里跑，过不了就拦合并。
6. **删掉停服窗口里的旧步骤。** `S2_STOP`、`S3_COPY51`、`S7_SWITCH_START` 换成待命启动、预同步、交接三步；`settleDatabaseAfterStop` 等租约到期只在旧版本被强杀时才需要，保留给回退脚本。生产上正在跑的守护进程还不会交接，所以第一次装上会交接的守护进程的那次上线仍走旧步骤；那次上线读回通过、下一次上线真正交接成功后，旧步骤和它们的测试在下一个改动里删除。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `scripts/operations/door/test_door.py`「test_requests_sent_while_no_release_listens_wait_and_reach_the_release_that_starts」；`scripts/operations/door/test_door.py`「test_the_door_waits_as_long_as_cloudflare_waits_for_the_origin_minus_the_margin」 | |
| 2 | 已做 | `test/tooling/pair-supervisor-handover.test.mjs`「starts the new pair beside the running one, then retires the old pair and keeps serving」；`apps/agent-service/test/service-orchestration.unit.test.ts`「[ADR 0351] stands by while the running release holds the state root, then takes over once it lets go」 | |
| 3 | 已做 | `packages/runtime-pi/test/pi-runtime-adapter.compat.test.ts`「[ADR-0351] stops before the next tool when the service hands over, and the next service runs it once」；`test/integration/sqlite-run-dispatch-lease.test.ts`「[ADR-0351] resumes a Run paused for handover instead of reconciling it, until it moves on」；`packages/platform-node/test/http-gateway-server.contract.test.ts`「[ADR 0351] tells every open stream to reconnect before the service closes, so the app hands over without showing a disconnect」；`test/tooling/himawari-backup-replica.test.mjs`「[ADR-0351] brings the replica up to this moment without uploading, as the handover's fallback point」；`scripts/delivery-mode/test_make_packet.py`「test_a_new_release_that_stops_answering_while_the_old_one_is_warm_is_handed_back」 | |
| 4 | 已做 | `scripts/delivery-mode/test_make_packet.py`「test_the_new_release_migrates_a_copy_and_the_running_one_opens_it_before_and_after」；`scripts/delivery-mode/test_make_packet.py`「test_a_running_release_that_cannot_open_the_migrated_copy_stops_the_deploy」；`scripts/delivery-mode/test_make_packet.py`「test_a_migration_that_takes_something_away_stops_the_deploy_and_says_to_split_it」；`npm run check:migration-conflicts` | |
| 5 | 已做 | `scripts/delivery-mode/test_handoff_probe.py`「test_the_report_blocks_a_deploy_the_app_would_notice_and_passes_one_it_would_not」；`scripts/delivery-mode/test_handoff_probe.py`「test_the_threshold_is_the_apps_own_grace_before_it_shows_reconnecting」；`scripts/delivery-mode/test_handoff_probe.py`「test_every_deploy_runs_the_probe_around_the_switch_and_reports_it_whether_it_passed_or_failed」 | |
| 6 | 已做 | `scripts/delivery-mode/test_make_packet.py`「test_the_s6_step_is_the_computer_check_and_no_script_names_the_old_runtime_protection」；`scripts/delivery-mode/test_deploy.py`「test_a_handover_that_failed_after_the_old_release_left_restores_the_old_release」；`npm run check:delivery-deploy` | |

<a id="delivery-order"></a>

## 上线顺序

每一步单独 PR、单独上线，都过第 5 条的探针才合并。

1. **先装探针和门槛（决定 5）**，在 rehearsal 上量出现在的断线（预计每次失败若干请求、断线约一分钟），作为对照；这一步门槛先只记录不拦，否则现有上线必失败。
2. **门口上线（决定 1）**：装 Caddy、服务改听 `active.sock`。这一步之后停服仍在，但请求从“报错”变成“等着”。Caddy 自己升级时能不能不丢连接（套接字交给 systemd 保管）未核实，这一步里查官方文档并实测。
3. **待命和交接（决定 2、3）**：服务加待命状态和交接控制，部署脚本改顺序（决定 6），探针门槛改成拦。
4. **迁移约束（决定 4）**：`S1_COPY_CHECK` 加旧版本读新结构的检查，回退改成“旧版本接回”。

正在写回答时的交接（决定 3.1）在第 3 步用真实长回答验证：交接前后同一轮回答不重写、不丢字。后台命令的租约（`run_background_holds`，每 10 秒续一次）由新版本接上，同样在第 3 步实测。

2026-12-22 用真安装包和真模型（DeepSeek）实测的结果：

- **长回答不重写、不丢字。** 3244 字的最终回答一字不差，只问了一次模型，旧版本等了 14 秒才写完；带工具的一轮在工具执行前停下，新版本接着执行，工具只跑一次。测试是 `production-http-composition-process.test.ts` 里 `[ADR-0351]` 开头的四条。
- **实测查出五处和决定 3.1 不符，同一个改动里修好。** 等回答写完的这段时间，旧版本已经不接请求；新版本的工具清单变了，停下的那一轮接不上；交接前刚补的一句话，模型看不到；上线脚本只等 90 秒，旧版本获准多等时会被判失败；这一轮里转到后台的命令被打断，新版本的模型不知道。
- **当时后台命令不会接着跑，后来补上了。** 实测时命令挂在旧版本进程的连接上，旧版本退出它就停，新版本只能告诉用户结果没拿到。现在命令留在用户的电脑里跑，新版本按编号接回，做法见 [ADR 0369 的实现说明](0369-long-jobs-move-to-one-background-layer-with-the-whole-conversation.md#implementation-notes)。

<a id="implementation-notes"></a>

## 实现说明

- 决定 3 说的“写权”和“授权编号”，[ADR 0448](0448-one-machine-one-lock-decides-who-writes.md)（Andy 2027-01-01 同意）换成了一把系统锁和一个启动编号：新版本拿到锁就能写，启动编号只用来查是谁写的。交接的次序不变。
- **生产的交接现在由 `scripts/deploy/handover.py` 做。** 2027-01-02 起上线换成[一个版本一个文件夹](0447-deploy-is-one-folder-and-one-pointer.md#decisions)，交接的规矩不变；下面几条里点名的旧脚本留到切回期结束。
- **等租约到期在回退脚本里。** 决定 6 写的“等租约到期保留给回退脚本”由 `scripts/delivery-mode/rollback-remote.py` 的 `wait_out_unreleased_lease` 做：启动旧版本之前读 `authority_leases`，没释放的租约等到它到期，最多 60 秒。停服步骤里原来那个函数还会把 `-wal` 并回主文件，回退不需要：旧版本打开数据库时 SQLite 自己会并。
- **旧步骤删了什么。** `S2_STOP`、`S3_COPY51`、`S7_CONFIG_APPLY`、`S7_SWITCH_START` 和它们的测试，以及只有它们用的整目录复制、停服读回、S9 还原。上线只剩 `S1_TRANSPORT S1_INSTALL S6_COMPUTER_CHECK S1_COPY_CHECK S7_HANDOVER`；正在服务的版本不会交接时，上线停在换版本之前，不再改走停服。
- **回退只剩两条路。** 配置和服务单元还是旧的，直接启动旧版本；已经换过，先放回原来的再启动。两条都不还原数据库，依据是决定 4 的检查。
- **先就绪，再监听。** 决定 3.4 的“监听 `active.sock`”是接班的最后一步：上次没挂断的电话清完、主对话在、标成就绪之后才开始监听。先监听再就绪时，门口里排队的请求会在中间那几十毫秒收到 503，门口不会替它重试（事故 I-261229-irsa）。
- **首次安装不走这里。** 新机器由首装脚本 `scripts/install/first-install.sh` 装，本来就没有旧版本可交接。

<a id="options"></a>

## 放弃的做法

- **只再缩短停服（例如没有迁移就跳过备份）。** 能从约 60 秒压到约 30 秒，你一天还是会撞上十几次，超过 3 秒就看到“正在重连”。
- **少上线（攒更久、只在夜里上线）。** 把修好的东西推迟几个小时才到你手上，问题只是换了时间出现。
- **把 App 的宽限拉长到 90 秒。** 横幅不出现了，但这一分钟里发消息会失败、回答会中断，显示和实际不一致。
- **只用 systemd 拿着端口排队（2026-12-08 卡片上的第 3 项）。** 只解决“新连接不被拒”，停服的一分钟还在，请求在内核里排一分钟，超过 Cloudflare 回源时限照样失败；而且一个单元同时只能跑一个版本，做不到先起新的再交接。
- **两台机器或 LiteFS。** 只有一台生产机、一个用户，LiteFS 的交接也是在多台机器之间（见[两个问题的回答](#answers)里的 FAQ）；同一台机器上两个进程交接写权就够了。
- **自己写门口程序。** 等后端、重试、长连接直通、Unix 套接字这些 Caddy 都有现成配置（前提 11），自己写要重新踩一遍。

<a id="consequences"></a>

## 后果

- 你在上线时看不到“正在重连”和“没连上”；交接那一下发出的请求会晚一点回来，不报错；正在写的回答不会被打断重写。
- 上线总耗时会变长（要等运行的空当、观察期），但这段时间旧版本照常服务，不影响你。
- 生产机多一个常驻程序 Caddy，要跟着系统更新；门口出问题时整站不通，所以它的健康也进探针。
- 表结构改动多了约束：删列、改名要拆成两次上线。
- 回退变快：观察期内只要旧版本接回写权，不再复制数据库。
- 每次上线留一行 HANDOFF_GAP，断线有没有回来一眼能看到，也是 I-261129-45rf 这一类事故的硬门槛。
