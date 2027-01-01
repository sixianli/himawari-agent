---
status: active
document_type: runbook
execution_risk: critical
supersedes: ""
superseded_by: ""
date: "2026-11-26"
covers: "scripts/install/first-install.sh, .github/workflows/release-package.yml, scripts/operations/install-deploy-key.sh, scripts/delivery-mode/packet-template/systemd/pair-supervisor.mjs, apps/admin-cli/src/sign-in-command.ts"
verified_at: "409377c44c6792ea22e4f23ac90e7f4b2ea914ec"
---

# 生产机安装与启停 Runbook

本手册写怎样把 Himawari 装到一台新的生产机上、怎样启动和停止生产服务，以及 App 第一次登录用的设置码怎样生成。日常升级不在这里：合进 `main` 后由 GitHub 工作流自动上线，做法见[交付模式](../../.agents/instructions/delivery-mode.md#fast-mode)和 [ADR 0293](../adr/0293-how-production-deploys-work.md)。时间一律日本时间（JST）。

<a id="contents"></a>

## 阅读导航

- [Scope](#scope)
- [Authoritative Sources](#authoritative-sources)
- [Safety and Preconditions](#safety-and-preconditions)
- [Live-State Preflight](#live-state-preflight)
- [Procedure](#procedure)
- [Verification](#verification)
- [Evidence](#evidence)
- [Rollback](#rollback)
- [Stop Conditions](#stop-conditions)
- [Troubleshooting](#troubleshooting)

<a id="scope"></a>

## Scope

- 适用：在一台新的 Ubuntu 机器（linux-arm64 或 linux-x64）上第一次装生产；装好后放上线用的钥匙；平时启动、停止、查看生产服务；生成 App 第一次登录或找回用的设置码。
- 不适用：日常上线和回滚（[交付模式](../../.agents/instructions/delivery-mode.md#production)，程序是 `scripts/deploy/deploy.py`）；备份和恢复（[生产数据机外备份 Runbook](production-offsite-backup-runbook.md)）；网页入口和 Cloudflare 登录（[生产网页入口 Runbook](production-web-entry-runbook.md)）。
- 目标：生产机上的服务 `himawari-prod.service`（管 Agent 进程，它退出就重启）、程序目录 `/opt/himawari`、配置 `/etc/himawari/config.json`、状态目录 `/var/lib/himawari/state`。

<a id="authoritative-sources"></a>

## Authoritative Sources

- `.github/workflows/release-package.yml`：在 GitHub 上编译，做出安装包 `release-package.tar`。
- `scripts/install/first-install.sh`：装软件包、建账号、核对并安装这份包、写配置、初始化数据库、搬密钥、写 systemd 单元并启动。
- `scripts/operations/install-deploy-key.sh`：建 `himawari-deploy` 账号和上线入口，把上线钥匙放进 GitHub 的 `production` 环境。
- `scripts/delivery-mode/packet-template/systemd/pair-supervisor.mjs`：服务单元实际运行的成对启动程序。

<a id="safety-and-preconditions"></a>

## Safety and Preconditions

- 首次安装以 root 运行，会装软件包、建账号、改 systemd；只在一台还没有生产数据、或已经决定要换上去的新机器上运行。
- 从旧机器搬过来时，`first-install.sh` 要一个“种子目录”：里面按原路径放旧机器的 `/etc/himawari/config.json` 和状态目录下的 `secrets/`（可选再放旧数据库，用来带过登录身份绑定）。种子目录含密钥，传完即删，不打印、不提交。
- 旧机器的数据不由这个脚本搬：搬数据用[机外备份恢复](production-offsite-backup-runbook.md#restore-to-production)。
- 停服、改配置、改数据库都要先按交付模式的生产访问规则先备份；删除或不可逆地改动生产数据要先问 Andy。

<a id="live-state-preflight"></a>

## Live-State Preflight

以 root 在目标机器上只读执行：

```bash
uname -m
cat /etc/os-release
systemctl is-active himawari-prod.service
df -h / /opt /var/lib
```

- 首次安装前：`himawari-prod.service` 不应存在，状态目录 `/var/lib/himawari/state` 不应存在（存在时脚本跳过初始化并打印 `FIRST_INSTALL_STATE_ROOT_EXISTS`）。
- 启停前：记下 `systemctl is-active` 的结果和 `journalctl -u himawari-prod.service -n 20` 的最后几行。

<a id="procedure"></a>

## Procedure

<a id="first-install"></a>

### 第一次安装

1. 在能登录 `gh` 的地方取 `main` 上这个提交的安装包（`fetch-package.mjs` 会核对来源签名；没有现成的就让 GitHub 现做一份）：

   ```bash
   GITHUB_REPOSITORY=sixianli/himawari-agent GITHUB_TOKEN="$(gh auth token)" node scripts/delivery-mode/fetch-package.mjs deploy <提交号> /tmp/first-install
   ```

   把 `/tmp/first-install/release-package.tar` 和种子目录传到目标机器（例如 `/root/release-package.tar`、`/root/seed`）。
2. 在目标机器上以 root 取代码、检出同一个提交，再安装：

   ```bash
   git clone https://github.com/sixianli/himawari-agent.git /root/himawari-agent
   git -C /root/himawari-agent checkout --detach <提交号>
   bash /root/himawari-agent/scripts/install/first-install.sh --package /root/release-package.tar /root/seed [--public-origin https://<域名>]
   ```

   包的内容和检出的不同、检出改动过，或者包是给另一种 CPU 做的，它就停下，什么都不装。它建服务账号 `himawari-prod` 和跑出包检查的账号 `himawari-build`，按 `ci/toolchain-lock.json` 下载并核对 Node，把包安装到 `/opt/himawari/releases/<日期>-<提交前 8 位>/`，写配置、初始化数据库、搬密钥、生成新的 Worker 令牌，写 `himawari-prod.service` 并启动，最后对本机 `/health/ready` 请求 90 秒，拿到 200 打印 `FIRST_INSTALL_OK`（网页删除后首页是 404，不能拿来判断服务起来没有）。
3. 在能以 root SSH 到这台机器、并已登录 `gh` 的地方，运行 `HIMAWARI_PACKET_HOST=<地址> bash scripts/operations/install-deploy-key.sh`。之后合进 `main` 的提交会自动上线到这台机器。
4. 按[机外备份 Runbook 的安装](production-offsite-backup-runbook.md#install)装备份。
5. Cloudflare 隧道和边缘关卡不由这些脚本装，按[生产公网入口 Runbook](production-web-entry-runbook.md) 核对。

<a id="start-stop"></a>

### 启动、停止和查看

```bash
systemctl status himawari-prod.service --no-pager
systemctl stop himawari-prod.service
systemctl start himawari-prod.service
journalctl -u himawari-prod.service -n 100 --no-pager
journalctl -u himawari-door.service -n 50 --no-pager
```

配置里有 `http.listenSocketPath` 时，服务不再自己听端口，外面进来的请求先到门口 `himawari-door.service`（Caddy 反向代理，听实例文件 `door.listen`），再转到这个套接字（[ADR 0351](../adr/0351-deploys-hand-over-to-the-new-version-without-the-app-noticing.md#decision)）。只停 `himawari-prod.service` 时门口还开着：请求会被接住、等服务重新起来，最长等到实例文件里的 Cloudflare 回源超时减余量。要让外面立刻看到断开，再停 `himawari-door.service`。

停止时 systemd 先发 SIGTERM，35 秒内没退出再强制结束。不要单独停其中一个进程：它们由同一个单元管理。

<a id="app-sign-in-setup-code"></a>

### App 第一次登录和找回：一次性设置码

iPhone、Mac 的 App 只用通行密钥（passkey，存在苹果钥匙串里、刷面容就能用的登录凭据）登录，没有密码和验证码（[ADR 0309](../adr/0309-apps-sign-in-with-passkeys-and-the-web-is-removed.md)）。第一次登录、或者所有设备都丢了要找回时，在服务器上生成一个一次性设置码，在 App 里输入后当场创建通行密钥。

1. 用服务账号（或 root）运行 `himawari sign-in setup-code --config /etc/himawari/config.json`。默认 15 分钟有效，可以加 `--minutes 1-1440`。命令只在 state root 下写一个文件、不碰数据库，所以服务开着也能跑。
2. 输出一行 JSON：`setupCode` 是 8 位、4 位一组的码（不含 0、O、1、I、L 这类容易看错的字），`expiresAt` 是过期时间。码只显示这一次，服务器只存哈希（文件 600、目录 700）。再跑一次会让上一个没用的码作废。
3. 在 App 里输入设置码，按系统提示刷面容创建通行密钥。创建成功时码才作废；中途取消，有效期内还能再用。输错 5 次锁 15 分钟。
4. 之后同一个苹果账号的其他设备直接用这把通行密钥登录，不需要设置码；其他已登录的设备会收到“新设备已登录”推送。

<a id="verification"></a>

## Verification

- 首次安装：输出里有 `FIRST_INSTALL_OK`；`curl -s -o /dev/null -w '%{http_code}' -H 'Host: <域名>' http://<实例文件 door.listen，配置用端口时是 127.0.0.1:http.listenPort>/health/ready` 是 200。
- 上线钥匙：脚本最后打印 `DEPLOY_KEY_INSTALLED`；下一次合进 `main` 的上线工作流不再提示钥匙缺失。
- 启停：`systemctl is-active himawari-prod.service himawari-door.service` 都是 `active`，日志里有 `service.ready`。

<a id="evidence"></a>

## Evidence

脚本的输出（每步以 `FIRST_INSTALL_STEP` 开头）和 `journalctl -u himawari-prod.service` 就是记录；交付报告里写提交号、安装目录和最后一行结果，不写密钥、种子目录内容或配置全文。

<a id="rollback"></a>

## Rollback

- 首次安装失败：机器上还没有生产数据时，修好原因后重跑同一脚本（它会跳过已建的账号和已存在的状态目录）。已经有数据时不要重跑，按[机外备份恢复](production-offsite-backup-runbook.md#restore-to-production)处理。
- 上线钥匙放错：重跑 `install-deploy-key.sh` 会生成新钥匙并覆盖服务器和 GitHub 上的旧值。

<a id="stop-conditions"></a>

## Stop Conditions

- `FIRST_INSTALL_NODE_DIGEST_MISMATCH`：不改摘要，查清下载来源。
- `RELEASE_PACKAGE_REFUSED`、`FIRST_INSTALL_CHECKOUT_DIRTY`、`FIRST_INSTALL_PACKAGE_OTHER_MACHINE`：包坏了、检出改动过或不是给这台机器做的；重新取包、重新取代码，不改核对。
- `FIRST_INSTALL_HEALTH_FAILED`：先看脚本打印的最后 40 行日志，不要放宽检查。
- 目标机器上已经在跑生产服务、而这次不是有意替换它。

<a id="troubleshooting"></a>

## Troubleshooting

| 现象 | 排查 | 处理 |
| --- | --- | --- |
| 本机 `curl http://<door.listen 或 127.0.0.1:http.listenPort>/` 是 403 | 没带 `publicOrigin` 的 Host 头 | 加 `-H 'Host: <域名>'` |
| 服务反复重启 | `journalctl -u himawari-prod.service -n 100` | 按日志里的错误码查；下次开机的内核不对时看上线前检查的提示 |
