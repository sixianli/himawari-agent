<a id="himawari-agent-project-instructions"></a>
# Himawari Agent 项目指令

这里只写自动检查拦不住的事。能用程序拦的规则都已经在 `npm run check`、提交钩子（`scripts/git-hooks/`，`npm run check:layer0-hooks` 会把它接上）和 CI 里：报错时照报错信息改，不绕过、不放宽检查。`npm run check:agent-text-budget` 限制每个会话开头都会载入的这几份文件的总字数，新规则先想能不能写成检查。

<a id="read-first"></a>
## 做这些事之前先读

| 要做的事 | 先读 |
| --- | --- |
| 设计或修改面向用户的功能、记忆、主动行为、工具、权限、自我改进 | [产品愿景](docs/product-vision.md)（只有 Andy 能改正文）和 [词表](docs/glossary.md) |
| 改发给模型的内容：系统提示、工具定义、历史、资料块、遮盖、压缩 | [发给模型的内容只追加](.agents/instructions/prompt-prefix.md) |
| 模型连接、Agent 循环、工具、会话、依赖、`@earendil-works/pi-*` | [Pi 优先与工作区](.agents/instructions/pi-and-workspace.md) |
| 苹果客户端的界面和交互 | [界面设计规范](docs/ui-ux-design-guide.md)；网页已删，不拿网页当依据 |
| 改 `docs/` | [文档治理](.agents/instructions/document-governance.md) |
| 测试、合并、上线、登录生产机 | [交付模式](.agents/instructions/delivery-mode.md) |
| 产品库迁移 | [数据库迁移](.agents/instructions/migrations.md) |
| 修事故，或者同一个错误又出现了 | [事故门槛](.claude/rules/incident-gates.md) |
| 交付一个能在面试里讲的大问题或重要决定 | [工程案例库](.agents/instructions/engineering-casebook.md) |

<a id="pushing-commits"></a>
## 提交和推送

- 每个提交立即推送到同名分支；PR 标成准备合并以后，一轮修改改完再一起推（[草稿和准备合并](.agents/instructions/delivery-mode.md#draft-then-ready)）。
- 提交说明写实际跑了哪些测试；没跑的不说跑过。
- 本文件和 `.agents/instructions/` 下的指令可以单独提交，不用问。

<a id="working-with-opencode"></a>
## OpenCode 复核

已暂停（Andy 2026-11-25 定）：方案讨论、方案说法核对和合并前代码复核都不跑，合并只看测试和 CI。恢复时的做法在 [model-review.md](.agents/instructions/model-review.md)。

<a id="engineering-casebook"></a>
<a id="judgment"></a>
## 检查管不了的判断

- 文档、指令和给 Andy 的话一律用简体中文。
- 用不到的过时代码和文档，能确定的直接删，拿不准的问 Andy。
- 不用 `archify` 技能画图，除非用户点名要它。
