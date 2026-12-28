---
status: active
document_type: runbook
execution_risk: critical
supersedes: ""
superseded_by: ""
date: "2026-11-26"
covers: "apps/agent-service/src/service-main.ts, packages/platform-node/src/http-gateway-server.ts, scripts/delivery-mode/rollback-remote.py, scripts/operations/prod-read.sh, scripts/delivery-mode/sync-cloudflare-public-paths.mjs, scripts/delivery-mode/cloudflare-public-paths.json"
verified_at: "409377c44c6792ea22e4f23ac90e7f4b2ea914ec"
---

# 生产公网入口 Runbook

本手册写生产服务怎样从公网到达：Cloudflare 隧道、边缘的 Cloudflare Access（Cloudflare 提供的登录关卡）怎样给 iPhone 和 Mac App 放行，入口出问题时怎样查，以及域名的 TLS 设置怎样改。主人的登录只有 App 里的通行密钥加设备签名一种（[ADR 0334](../adr/0334-production-signs-the-owner-in-only-the-built-in-way-and-web-login-goes.md)），服务端不再看 Cloudflare 的身份；网页已经删除（[ADR 0309](../adr/0309-apps-sign-in-with-passkeys-and-the-web-is-removed.md)）。

## 阅读导航

- [适用范围](#scope)
- [权威来源](#authoritative-sources)
- [安全前提](#safety-and-preconditions)
- [目标现场只读检查](#live-state-preflight)
- [步骤](#procedure)
- [结果验证](#verification)
- [证据](#evidence)
- [回退](#rollback)
- [停止条件](#stop-conditions)
- [排障](#troubleshooting)

<a id="scope"></a>

## Scope

- 适用：Claude 排查 App“连不上 Himawari”时检查公网入口；核对或改 App 用的放行路径；改域名整域的 TLS 设置。
- 不适用：Hermes 测试机的入口；程序上线和回滚（按[交付模式](../../.agents/instructions/delivery-mode.md#fast-mode)）；服务安装和启停（见[生产机安装与启停 Runbook](install-start-stop-runbook.md)）；App 第一次登录用的设置码（见[安装与启停 Runbook 的设置码一节](install-start-stop-runbook.md#app-sign-in-setup-code)）。
- 目标：生产机（Oracle 东京的 ARM 机，地址见[交付模式](../../.agents/instructions/delivery-mode.md#fast-mode)）上的 `/etc/himawari/config.json`、`himawari-prod.service`、cloudflared.service（Cloudflare 隧道程序）；Cloudflare 账号 `341855223c647728540929c55d92ccc8` 下的隧道 `himawari-prod` 和 Access 应用。

[返回导航](#阅读导航)

<a id="authoritative-sources"></a>

## Authoritative Sources

- 主人只用内置登录、服务端删掉 Cloudflare 身份的决定：[ADR 0334](../adr/0334-production-signs-the-owner-in-only-the-built-in-way-and-web-login-goes.md)。
- App 用的路径在边缘放行、由 Himawari 自己把关：[ADR 0309](../adr/0309-apps-sign-in-with-passkeys-and-the-web-is-removed.md) 第 6 条；放行清单 `scripts/delivery-mode/cloudflare-public-paths.json`，同步脚本 `scripts/delivery-mode/sync-cloudflare-public-paths.mjs`。
- 网页端口什么时候打开：`apps/agent-service/src/service-main.ts`。
- 现场配置以生产机上 `/etc/himawari/config.json` 的读回为准，不以本手册为准。

[返回导航](#阅读导航)

<a id="safety-and-preconditions"></a>

## Safety and Preconditions

- **入口的组成**：
  - `himawari.siyi.win` 经隧道 `himawari-prod`（编号 `5f2c1695-5510-4e12-a44a-85b33a12e87c`）转到生产机 `http://127.0.0.1:8400`。隧道令牌是用户自己用 `cloudflared service install` 装的，Claude 不读、不复制。
  - `127.0.0.1:8400` 上听的是门口 `himawari-door.service`（Caddy，一个反向代理程序：收下请求再转给后面的服务），不是 Himawari 服务本身（[ADR 0351](../adr/0351-deploys-hand-over-to-the-new-version-without-the-app-noticing.md#decision) 第 2 步）。门口把请求转给 Unix 套接字 `/run/himawari/active.sock`（本机进程之间用的、不走网络的连接口），服务配置 `http.listenSocketPath` 指向它。上线换版本、套接字暂时没人听时，门口用 `lb_try_duration` 把请求接住、每 250 毫秒重试，最多等到 Cloudflare 回源超时减 5 秒（实例文件 `scripts/delivery-mode/instances/andy-production.json` 的 `handoffProbe.cloudflareOriginTimeoutSeconds` 和 `door.cloudflareMarginSeconds`），所以 App 看到的是一次慢请求而不是断线。门口的 Caddyfile 和 systemd 单元由 `scripts/operations/door/door.py` 按实例文件生成，每次上线 `ci-deploy.sh` 先跑 `door.py install`；Caddy 版本至少是实例文件 `door.minimumVersion`：Ubuntu 自带的 2.6.2 重试时会丢 POST 正文（返回 502），所以 `door.py` 从 Caddy 官方 apt 源安装并核对签名指纹。端口本身由 `himawari-door.socket` 拿着，以文件描述符 3 交给 Caddy（Caddyfile 里 `bind fd/3`，Caddy 2.9 起支持），所以门口自己重启或升级时新连接在内核里排队、不会被拒；停门口要同时停 `.socket` 和 `.service`。
  - 边缘的 Access 应用 “Himawari” 仍拦着整站，只放一个邮箱；Himawari 服务端不再读它发的身份令牌。
  - 应用 “Himawari app entry (bypass)” 给 iPhone 和 Mac App 用的路径放行所有人（[ADR 0309](../adr/0309-apps-sign-in-with-passkeys-and-the-web-is-removed.md) 第 6 条），这些路径由 Himawari 自己的通行密钥和设备签名把关。它不在控制台手改：要放行的路径写在 `scripts/delivery-mode/cloudflare-public-paths.json` 的 `paths`，每次自动上线成功后，`.github/workflows/deploy-production.yml` 用 production 环境密钥 `CLOUDFLARE_ACCESS_TOKEN`（只有 Access: Apps and Policies 的编辑权限）运行 `scripts/delivery-mode/sync-cloudflare-public-paths.mjs`，把这个应用改成和清单一致，读回核对，再从外网确认每条路径不再跳到 Access 登录页、首页仍然跳。所以接口的代码和它的放行写在同一个 PR 里，代码上线后才放行。原先守着同一路径的其他 Access 应用会让脚本以 `CONFLICTING_APPLICATION` 停下，要在同一个 PR 里把它的名字写进 `retireApplications`，脚本先删它再放行；删除会连同那个旧应用的全部路径一起删掉，所以它只要还守着一条清单之外的路径，脚本就以 `RETIRE_UNCOVERED_PATH` 停下、什么都不改，`plan` 会列出每个要退役的旧应用的全部路径。上线没跑通、或者只想先看会改什么时，在 GitHub Actions 手动运行工作流 “Cloudflare public paths”（`.github/workflows/cloudflare-public-paths.yml`）：`plan` 只读出计划和冲突的旧应用名，`apply` 按清单改并从外网核对。`apply` 只在生产已经跑着带这些接口的版本时用。
  - 放行应用的路径不是精确匹配：Cloudflare 的 Access 应用路径会连带覆盖它下面的子路径，而且实测不分大小写，所以放行 `/sw.js` 也会放行 `/sw.js/x`、`/SW.JS`。这些请求到了应用只会得到 404：网页删除后（2026-12-03）应用不再提供任何网页文件，`/sw.js`、`/manifest.webmanifest` 和图标也一律 404，“Himawari public files (bypass)” 这个放行应用已经没有用处，等关掉整站 Access 时一起删。
  - 生产配置：`publicOrigin` 是 `https://himawari.siyi.win`，`publicMode` 是 `true`，`identity` 只有 `kind: "built-in"` 和 `recentAuthentication`。
  - 域名 `siyi.win` 的整域设置（2026-10-28 读回）：最低 TLS 版本（TLS 是 HTTPS 用的加密协议）`1.2`，TLS 1.3 开，SSL 模式 `full`，自动 HTTPS 改写开，“始终用 HTTPS”（Always Use HTTPS，http 请求自动跳到 https）开。
- **改 Cloudflare 账号设置要用户在对话里明确同意**（改策略、改隧道、删 Access 应用），Claude 的自动权限检查也会拦。
- **服务按 Host 头核对来源**：只认 `publicOrigin` 的主机名。这条检查在收到请求时就做，不分 GET、POST 还是 WebSocket 升级：主机名不是 `publicOrigin` 的请求一律 403（`HTTP_GATEWAY_ORIGIN_REJECTED`），不进任何业务处理；例外只有 `/health/*`。所以 Mac 上的 ssh 隧道 `127.0.0.1:8400` 在浏览器里不能用，生产机上 `curl http://127.0.0.1:8400/`（经门口）也会得到 403；本机检查要带 `-H "Host: himawari.siyi.win"`。回滚脚本 `scripts/delivery-mode/rollback-remote.py` 查 `/health/ready` 时也按这个 Host 发请求（网页删除后首页是 404，所以回滚和首装都改看 `/health/ready`）。
- **授权编号要两处一致**：服务每次启动都把授权编号（fencing token，只增不减）写进数据库 `deployments` 表和 `/var/lib/himawari/state/authority.json`。只换回数据库而不换镜像文件，启动会报 `PRODUCTION_AUTHORITY_MIRROR_MISMATCH`。回退时要么只撤回改过的那一行，要么把同一时刻的数据库和 `authority.json` 一起换回。

[返回导航](#阅读导航)

<a id="live-state-preflight"></a>

## Live-State Preflight

生产机上没有 `sqlite3` 和 `node` 命令；只读查库用 `ssh root@<生产机地址> 'sudo -u himawari-prod python3 -I -' < 本地脚本`，脚本里用 `mode=ro` 打开 `/var/lib/himawari/state/data/product.sqlite`。

1. `systemctl is-active himawari-prod.service himawari-door.service cloudflared.service`：三个都是 `active`。
2. `curl -s -o /dev/null -w '%{http_code}' -H 'Host: himawari.siyi.win' http://127.0.0.1:8400/health/ready`：200（经门口转到服务）。绕过门口直接查服务：`curl -s -o /dev/null -w '%{http_code}' --unix-socket /run/himawari/active.sock http://localhost/health/ready`。不带 Host 头的非健康检查请求是 403，属正常。
3. 从外网 `curl -s -o /dev/null -w '%{http_code}' https://himawari.siyi.win/`：302，跳到 Access 登录页；清单里的 App 路径不跳。
4. 读配置的 `publicOrigin`、`publicMode`、`identity.kind`，不要打印 `secretRef` 指向的内容。

[返回导航](#阅读导航)

<a id="procedure"></a>

## Procedure

1. **改 App 用的放行路径**：只改 `scripts/delivery-mode/cloudflare-public-paths.json`，和接口代码放在同一个 PR 里，新版本开始服务后由上线工作流同步（后面的浏览器走查没过也照样同步）；手动时运行工作流 “Cloudflare public paths” 的 `plan`，确认后再 `apply`。
2. **改域名整域的 TLS 或 HTTPS 设置（最低 TLS 版本、“始终用 HTTPS”）**：
   1. 用户在对话里同意，并建一把只含 `Zone → Zone Settings → Edit`、只限 `siyi.win`、次日过期的 API Token，用 `umask 077; cat > ~/.cloudflare-edit-token` 存在 Mac 上。不要借用别的任务留下的 Cloudflare 凭据。
   2. 改前从外网记一次握手基线，命令见[结果验证](#verification)最后一条。
   3. 读出当前值存档：`GET https://api.cloudflare.com/client/v4/zones/<zone_id>/settings/<设置名>`，设置名是 min_tls_version、always_use_https、tls_1_3、`ssl`。`siyi.win` 的 zone 编号是 `b94608b666d43ee024b95a21a337fdd8`。
   4. 修改：`PATCH` 同一地址，正文是 `{"value":"1.2"}` 或 `{"value":"on"}`；再 `GET` 一次，读回的值要和请求的一致。
   5. 按[结果验证](#verification)里从外网测 TLS 的两条复测，然后删掉 `~/.cloudflare-edit-token`，请用户在控制台删掉这把 Token。
3. **打开或停止 Himawari 邮箱的收信**：来信先到 Cloudflare 的转送程序（一小段跑在 Cloudflare 上的代码，`scripts/mail/incoming-mail-worker.mjs`），再带着口令送到生产服务的 `/api/mail/v1/incoming`。域名、编号和程序名都在 `scripts/mail/cloudflare-mail.json`。全部用工作流 “Cloudflare mail” 做，每次选一个 `mode`：
   1. `check`：只读。令牌的权限不对，或账号有付费订阅，就失败，后面几步也都会先跑它。`MAIL_CHECK_BEYOND` 几行查令牌有没有多给：列表能打开但里面是空的（`items=0`）不算多给，因为 Cloudflare 的隧道列表接口只列出令牌读得到的东西（[官方说明](https://developers.cloudflare.com/tunnel/advanced/granular-permissions/)），而这个账号里有隧道和 Access 应用，真有权限就不会是空的。
   2. `forwarder`：放上转送程序并生成口令，日志只印口令的 SHA-256（`MAIL_FORWARDER_TOKEN_SHA256`）。
   3. 把这个 SHA-256 写进 `scripts/delivery-mode/instances/andy-production.json` 的 `configTargets.mailbox.incomingTokenSha256`，同一段写上邮箱名和域名，走正常上线。gitleaks（找密钥的扫描器）会把这个值当成密钥拦下，在 `ci/rules/gitleaks.toml` 里把已有的那一条白名单换成新值，并照 `check:ci-policy` 的报错更新 `ci/toolchain-lock.json` 的摘要。
   4. `open`：先确认服务对没带口令的请求回 401、域名上没有别家的收信记录，再把整个域名的来信交给转送程序。
   5. 停止收信用 `close`，立刻生效，已收到的信不动。换口令用 `forwarder-new-token`，接着重做第 3 步；新旧口令交替的这段时间，来信会由寄信方的服务器稍后再送。
4. **打开或停止 Himawari 邮箱的发信**：信由 Oracle Email Delivery（Oracle 的发信服务）发出，服务器凭自己这台机器的身份调用，没有存密钥。默认关着，没打开时写信工具只会回“还没有开通发信”。
   1. 先确认不花钱：账号是按量付费版（Always Free 账号每天能发 0 封），并且试发一封以后账单是 0。拿不准就不开，先问 Andy。
   2. 在 `scripts/delivery-mode/instances/andy-production.json` 的 `configTargets.mailbox` 里加 `"sendingService": "oracle"`，走正常上线。
   3. 停止发信就去掉这个字段再上线。每月的免费封数由程序从 Oracle 公开价目现读，用完就停到下个月（按 UTC 算），不用人管。

[返回导航](#阅读导航)

<a id="verification"></a>

## Verification

- [目标现场只读检查](#live-state-preflight)第 1–3 步全部符合。
- 就绪日志（`journalctl -u himawari-prod.service`）里 `service.ready` 带 `"listenPath":"/run/himawari/active.sock"`；`journalctl -u himawari-door.service` 没有报错。
- App 能发消息并收到回答。
- 改了[步骤](#procedure)第 2 步的 TLS 设置后，在 Mac 的沙箱外对 `himawari`、`himawari-test`、`himawari-files` 三个子域名逐个跑 `echo | openssl s_client -connect <主机>:443 -servername <主机> -tls1 -cipher 'DEFAULT@SECLEVEL=0'`，`-tls1` 依次换成 `-tls1_1`、`-tls1_2`、`-tls1_3`。低于最低版本的应报 `tlsv1 alert protocol version`，其余应出现 `New, TLSv1.x`。测 1.0 和 1.1 必须带 `-cipher 'DEFAULT@SECLEVEL=0'`，否则本机 OpenSSL 自己就拒绝发起连接，测不出 Cloudflare 的真实设置；在沙箱里跑会因为代理解析不了域名而失败。
- 同时确认首页仍 302 到 Access 登录页；开了“始终用 HTTPS”后，`curl -s -o /dev/null -w '%{http_code} %{redirect_url}' http://<主机>/` 应得到 301 和对应的 https 地址。
- 打开收信后，`open` 的日志是 `MAIL_ROUTING enabled=true` 和 `catch_all=true to=worker`；再从外面寄一封到邮箱的地址，App 的“Himawari 的邮箱”里能看到，寄到没给过的地址会被退回。

[返回导航](#阅读导航)

<a id="evidence"></a>

## Evidence

- 不记录隧道令牌、Access 令牌、推送私钥或 `secrets/` 目录的内容。
- 改 TLS 设置时记下改前读回的值和改前改后的外网握手结果。

[返回导航](#阅读导航)

<a id="rollback"></a>

## Rollback

1. **放行路径改坏了**：用 Git 撤回清单的改动，重新运行工作流 “Cloudflare public paths” 的 `apply`。
2. **撤回域名 TLS 设置**：只有出现确实需要旧版本 TLS 的客户端时才做。用[步骤](#procedure)第 2 步的 Token 把设置按改前存档的值 `PATCH` 回去，再读回确认。这一项不用停服，立即生效。

回退后按[结果验证](#verification)检查。

[返回导航](#阅读导航)

<a id="stop-conditions"></a>

## Stop Conditions

- 同步脚本以 `CONFLICTING_APPLICATION` 或 `RETIRE_UNCOVERED_PATH` 停下：不手改控制台，按清单的 `retireApplications` 处理。
- 启动报 `PRODUCTION_AUTHORITY_MIRROR_MISMATCH`：停服，不要放宽检查，把同一时刻的数据库和 `authority.json` 一起换回。
- 要改 Cloudflare 账号设置而用户没在对话里同意：停下问。
- “Cloudflare mail” 的 `check` 报账号有付费订阅或价钱不是 0：不打开收信，先告诉用户。

[返回导航](#阅读导航)

<a id="troubleshooting"></a>

## Troubleshooting

| 现象 | 含义 | 处理 |
| --- | --- | --- |
| 外网打开是 Cloudflare 的 502/1033 错误页 | 隧道、门口或服务没在跑 | 生产机上看 cloudflared.service、`himawari-door.service` 和 `himawari-prod.service` |
| 外网请求卡很久才回 502 或 524 | 门口在等服务，服务一直没起来听 `/run/himawari/active.sock` | 看 `himawari-prod.service` 日志的错误码；门口本身正常 |
| App 的请求被跳到 Access 登录页 | 这条路径不在放行清单里，或同步没跑成 | 看清单和最近一次 “Cloudflare public paths” 运行 |
| 生产机本机 `curl http://127.0.0.1:8400/` 得到 403 | 没带 `publicOrigin` 的 Host 头，属正常 | 加 `-H 'Host: himawari.siyi.win'` 再试 |
| 寄给 Himawari 的信一直没到，寄信方也没收到退信 | 服务没收下，寄信方的服务器在重试 | 看服务日志的 `own_mailbox.failed`；服务恢复后信会自己到 |
| 就绪日志没有 `listenPath`，外网打不开 | 服务没起来或配置不对 | 看日志里的错误码，读配置的 `publicMode` 和 `http` |

[返回导航](#阅读导航)
