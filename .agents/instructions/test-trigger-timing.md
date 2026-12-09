<a id="test-trigger-timing"></a>
# 测试触发时机

快速模式下（`DELIVERY_MODE` 写 `fast`）照[交付模式的基本检查](delivery-mode.md#basic-checks)做，这里只补两种模式都适用的几条。

- 第 0 层是定向测试：复现问题的测试，加上 `python3 scripts/layer0-tests/check-layer0-tests.py derive` 为这次改动列出的每个文件（只能加，不能去掉）。修产品代码之前先跑一次看它失败，改完再跑。改了 `apps/*/src/` 或 `packages/*/src/` 的提交，每个第 0 层文件写一行 `Layer-0-tests: <路径>`，没有就写 `Layer-0-tests: none`。合并提交不查；冲突解决改到产品源码时仍要写。
- 改动涉及数据库结构或迁移、Agent 和 Worker 之间的协议、身份认证、构建或打包配置、依赖清单或锁文件、测试运行器本身时，在 CI 之外再跑受影响的整个 Vitest 项目，并在提交说明写明。
- 代码、依赖、测试配置和环境都没变时复用已通过的结果。提交说明写实际跑了哪些测试、在哪个版本上；没经过完整测试的提交不说经过了。
- 不放宽测试时限，不设 `HIMAWARI_TEST_TIMEOUT_MS`：超时是要诊断的缺陷。
