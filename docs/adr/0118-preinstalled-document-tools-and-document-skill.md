---
status: active
document_type: adr
decision_status: accepted
supersedes: ""
superseded_by: ""
date: "2026-10-29"
covers: "packages/runtime-pi/src/pi-runtime-adapter.ts, scripts/delivery-mode/deploy-preflight.py"
verified_at: "7c8521fe5f55e7dd57c5bd52badd16eef647502e"
---

# ADR 0118：生产机预装文档库和中日文字体，用“文档技能”告诉模型怎么做 Word、Excel、PDF

<a id="contents"></a>

## 阅读导航

- [背景](#context)
- [决定](#decision)
- [实现对照](#implementation-map)
- [比较过的方案](#options)
- [后果](#consequences)
- [关联文档](#references)

<a id="context"></a>

## 背景

2026-10-29（日本时间），Andy 在生产网页（第十八版）上让 Himawari 做文档，遇到两次问题：

- 写一份 Word 版新闻整理，一轮用了 50.4 秒。按这一轮的步骤时间线拆开（运行 `fee9ac00`，只读诊断脚本的结果存在项目共享目录 `result-20261029.txt`）：模型约 23 秒，工具约 23 秒，前后准备约 4 秒。其中约 30 秒、约 3,300 个输出 token 花在三轮多余的步骤上：先探测有没有 python-docx，发现没有，再手写一段 7.5 KB 的脚本拼 Word 的内部 XML，最后补字体。
- 让它做一份骑行 PDF，它在沙箱里“找不到任何字体”，只能手写 PDF 坐标，用的字体也没有嵌进文件，做出来很难看。

查生产机确认：Ubuntu 24.04 上 pandoc、LibreOffice、python-docx、openpyxl、python-pptx、pypdf、reportlab 都没有装。另外，模型的命令沙箱只允许读 `/usr/bin`、`/usr/lib` 等几个目录（出包脚本 scripts/delivery-mode/packet-template/signing/cloud-seal.mjs（已删） 的 `readOnlyToolchainPaths`），字体所在的 `/usr/share/fonts` 和字体配置 `/etc/fonts` 都读不到。所以就算装了字体，沙箱里的命令也看不见。

模型也不知道服务器上有什么。它只能先跑命令试探，每试一次就多一轮模型调用。

[返回目录](#contents)

<a id="decision"></a>

## 决定

1. **文档工具装在每人一台的电脑里。** 电脑镜像 `packages/runtime-sandbox/computer-image/Dockerfile` 装好 python-docx、openpyxl、pypdf、pdfminer、python-pptx、pandoc、Noto 中日文字体和霞鹜文楷。原来装在生产机上给命令沙箱用，2026-12-12 删沙箱编程路线后，编程命令都在电脑里跑。
2. **用“文档技能”告诉模型怎么做。** 完整做法放在 `apps/agent-service/src/skills/documents/`，由 [ADR 0323](0323-one-skill-tool-reads-skills-written-per-kind-of-task.md) 的 `skill` 工具读，随程序一起打包：`SKILL.md`（第一句写明“库和字体都已装好，不要探测或安装，也不要手写文件格式”）、A4 模板 `a4.css`、Word 样式 `reference.docx`、`make_pdf.py`。`make_pdf.py` 把 HTML 排成 PDF，再检查字体是否已嵌入、文字能否提取、中日文是否用了中日文字体，结果打印成一行 JSON。
3. **上线前自动检查。** `scripts/delivery-mode/deploy-preflight.py` 的 `DOCUMENT_TOOLS_INSTALLED`：生产机缺少任何一个库、pandoc 或字体，`deploy.sh` 就拒绝上线，并打印安装命令。这是事故 [I-26](../incidents-and-gates.md#incidents) 的门槛。
4. **PDF 用固定版本的 WeasyPrint 70。** Ubuntu 自带的 61.1 只能用 fontTools 裁剪字体，每份 PDF 要 20 到 22 秒；70 版配 HarfBuzz 裁剪（`libharfbuzz-subset0`）后，每次新起进程约 2.5 秒。版本和每个文件的 SHA-256 都固定在 `packages/runtime-sandbox/computer-image/document-python-requirements.txt`，安装时 pip 校验。要不要做常驻渲染进程省掉启动的 2 秒，记为 [BL-20261029-004](../backlog/BL-20261029-004-pdf-render-warm-process.md)，先不做。

[返回目录](#contents)

<a id="implementation-map"></a>

## 实现对照

决定 1、4 由工作流 `.github/workflows/user-computer.yml` 在造好的电脑镜像里跑文档技能的自检来证明。

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | 文档技能的自检脚本 `apps/agent-service/src/skills/documents/selftest.sh` 会导入这些包；`test/tooling/skill-selftests.test.mjs`「CI 的电脑资格作业和上线装电脑时都在镜像里跑每个技能的自检」；`test/qualification/user-computer-qualification.ts`「Word、Excel、PowerPoint、PDF 在电脑里转出文字版；旧版 .doc 照实说读不了」 | |
| 2 | 已做 | `apps/agent-service/test/production-model-composition.unit.test.ts`「ships every file the document skill names next to it」 | |
| 3 | 已做 | `scripts/delivery-mode/test_deploy.py`「test_server_without_document_libraries_or_fonts_is_refused」；`scripts/delivery-mode/test_deploy.py`「test_the_remote_program_reuses_the_preflight_checks_and_pins_every_document_package」 | |
| 4 | 已做 | 版本锁在 `packages/runtime-sandbox/computer-image/document-python-requirements.txt`；`test/tooling/skill-selftests.test.mjs`「文档技能的 Python 依赖只锁一份，服务器和电脑镜像装的是同一份」；`scripts/delivery-mode/test_deploy.py`「test_the_remote_program_reuses_the_preflight_checks_and_pins_every_document_package」 | |

<a id="options"></a>

## 比较过的方案

### 方案 A：apt 预装库和字体，加一个文档技能（选用）

好处是模型不用再探测，也不用手写格式，一次命令就能做出来；只用官方源，以后跟着系统安全更新走。代价是生产机多占约 0.5 GB，而且库只装在生产机上，换机器时要重新装。上线检查保证了不会漏装。

### 方案 B：每次运行时在沙箱里临时安装

沙箱没有外网，命令用的是主机上的系统工具（[ADR 0055](https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0055-bash-uses-system-commands-in-sandbox.md)），装不了；即使能联网，每轮也要多等下载时间。不选。

### 方案 C：只在系统提示里写一段长说明

能省掉探测，但每轮都要多带几百个 token，大部分对话根本不做文档。大厂的做法是提示里只放一行索引，用到时再读全文，所以不选。

### 方案 E：直接用 Pi 自带的技能加载

Pi（Himawari 底层的 Agent 框架，版本 0.84.2）已经支持 Agent Skills：`loadSkillsFromDir` 读技能目录，`formatSkillsForPrompt` 把名称、用途和路径以 `<available_skills>` 的格式接在系统提示后面；Himawari 的 `packages/runtime-pi/src/pi-runtime-adapter.ts` 也已经留了 `skillPaths` 这个入口，只是生产组装没有接。没有直接用它，原因是 Pi 生成的那段说明写的是“Use the read tool to load a skill's file”，而 Himawari 的 read 工具只能读主人授权的工作目录，技能目录在程序安装目录里，用 read 去读会被拒绝（`CODING_PATH_OUTSIDE_SCOPE`）。要让 read 能读技能目录，就得改授权范围，这超出了这次的改动。所以这次在 Himawari 自己的能力说明里加一行，写明用 bash 的 `cat` 读；`SKILL.md` 按 Agent Skills 标准写了 `name` 和 `description`，以后 read 工具能读安装目录里的技能时，改成经 `skillPaths` 交给 Pi 就行，不用改技能文件。

### 方案 D：装 LibreOffice，统一用它转换

LibreOffice 能转的格式最多，但装完约 1 GB 以上，启动一次要几秒，排版也不如 HTML 加 CSS 好控制。等以后需要“把生成的文件转成图片让模型自己看一遍”时再考虑。

[返回目录](#contents)

<a id="consequences"></a>

## 后果

- 下一次出包（第十九版）之前，必须先在生产机上执行安装脚本，否则出包时取真实路径会失败，上线检查也会拒绝。
- 模型做文档的轮数应该会减少，PDF 会嵌入字体、能正常显示中日文。上线后在真实网页上重跑 Word 新闻和骑行 PDF 两个任务，用同一个诊断脚本对比时间。
- WeasyPrint 的已知问题（GitHub issue #1593）：用 CFF 格式的 CID 字体（Noto 中日文字体就是这种）时，Mac 的“预览”可能显示空白。要在 Mac 或 iPhone 上打开生成的 PDF 确认。
- 沙箱多了三个只读目录。里面只有字体、文档和配置这类公开文件，不含密钥。

[返回目录](#contents)

<a id="references"></a>

## 关联文档

- 事故：[I-26](../incidents-and-gates.md#incidents)
- 案例：[案例 61：做一份 Word 要 50 秒、PDF 找不到字体](../engineering-casebook.md#case-document-tools)
- 一手资料：
  - [Anthropic 工程博客：Agent Skills](https://www.anthropic.com/engineering/equipping-agents-for-the-real-world-with-agent-skills)：“pre-loads the name and description of every installed skill into its system prompt”
  - [Anthropic docx 技能](https://github.com/anthropics/skills/blob/main/skills/docx/SKILL.md)：“docx is preinstalled — do not run npm install first”
  - [OpenAI Skills](https://developers.openai.com/api/docs/guides/tools-skills)：“adds each available skill's name, description, and path to user prompt context”
  - [Manus 上下文工程](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus)：“avoid dynamically adding or removing tools mid-iteration”

[返回目录](#contents)
