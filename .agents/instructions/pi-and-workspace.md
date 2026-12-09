<a id="pi-and-workspace"></a>
# Pi 优先与工作区约定

<a id="pi-first-development-principle"></a>
## Pi 优先

- Himawari 构建在 Pi 之上。设计或实现模型连接、提供方、路由、流式输出、Agent 循环、工具、会话或扩展之前，先看锁定版本的 `@earendil-works/pi-*` API 和相关的 Pi 源码，只看和这次改动有关的模块。Pi 源码的只读检出在 Andy 的 Mac 上 `/Users/triggerjames/DoNotDeleteThis/documents/sxl_code_work_space/pi-mono`；云端线程读 `node_modules/@earendil-works/` 下的已发布包。
- Pi 已经能做的，复用、组合、配置或做最小适配，不在 Himawari 里重写；Himawari 只补 Pi 不管的产品事务（权限与审批、数据分级、密钥、持久状态与审计、模型选择策略、预算、Gateway/Worker/记忆集成）。要保留一份重复实现，先写明缺的是哪项 Pi 能力、为什么薄适配做不到。
- 接入方式以 [Pi 二次开发规范](../../docs/pi-development-guide.md) 为准：官方有写法就照官方写，偏离要先出方案经 Andy 同意。
- 不得把 Himawari 专属的产品逻辑放进 `pi-mono`。

<a id="workspace-contract"></a>
## 工作区约定

直接依赖写精确版本、只在 `packages/runtime-pi` 导入 `@earendil-works/pi-*`，都由 `npm run check:boundaries` 拦。本地 `../pi-mono` 源码链接只能主动开启、可撤销，不改已提交的依赖声明。
