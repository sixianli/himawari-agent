<a id="test-and-production-hosts"></a>
# 测试主机与生产主机

<a id="where-tests-run"></a>
## 测试在哪里跑

- 定向测试和提交前基本检查在云端线程自己的容器里跑；完整测试由 GitHub CI 跑。没有单独的测试服务器。
- 绝不在 Andy 的 MacBook 上跑 Himawari 服务器端的构建、`npm run check`、`npm test`、任何 Vitest 项目或服务；发现在跑就停掉。Mac 上开的会话推分支让 CI 跑，或交给云端线程。
- 苹果客户端的构建、单元测试、端到端测试和打包都在 GitHub 的 macOS 机器上做，经 TestFlight 装到 Andy 的设备上；`clients/apple/scripts/e2e.sh` 不在 Andy 的 Mac 上跑。

<a id="production"></a>
## 生产机

- 生产在 Oracle 东京的 ARM 机上（地址上线时用 `--host` 或 `HIMAWARI_PACKET_HOST` 给）。上线和生产访问的规则见[交付模式](delivery-mode.md#production)。
- 测试绝不以 root 或生产账号运行，绝不读生产机密。
- 只读查看生产机用 `bash scripts/operations/prod-read.sh <查询>`，不要用 ssh 跑任意命令；它接受哪些查询见脚本的 `usage`。

<a id="platforms"></a>
## 平台不能互相代替

Mac 和 Linux、CI 的 x64 机器和云端容器，都不能代表生产的 ARM 机。生产上的行为以上线后的读回（`/health/ready`）和 Andy 的试用为准。
