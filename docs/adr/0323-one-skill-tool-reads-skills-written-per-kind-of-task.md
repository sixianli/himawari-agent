---
status: active
document_type: adr
decision_status: accepted
supersedes: ""
superseded_by: ""
date: "2026-12-04"
covers: "apps/agent-service/src/production-skills.ts, apps/agent-service/src/skills/**, apps/agent-service/src/production-run-policy.ts, apps/agent-service/src/production-runtime-tools.ts, apps/agent-service/src/production-tool-actions.ts, apps/agent-service/src/production-computer-tools.ts, packages/runtime-pi/src/skill-directory.ts, packages/prompt-catalog/src/chat.ts, packages/prompt-catalog/src/tools.ts, scripts/check-new-tools.mjs"
verified_at: "8abf611c"
implementation: in_progress
---

# ADR 0323：技能按一类事情写，由一个定义固定的 skill 工具读

<a id="contents"></a>

## 阅读导航

- [两个问题的回答](#answers)
- [前提](#premises)
- [决定](#decision)
- [实现对照](#implementation-map)
- [复用了 Pi 的哪一块](#pi)
- [放弃的做法](#options)
- [后果](#consequences)

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做。** Anthropic 的 Agent Skills 是“渐进披露”：开局只把每个技能的名字和一行简介放进系统提示，模型判断用得上时才读那个技能的全文；技能可以带脚本，模型直接运行，不必每次现写代码。Pi（Himawari 底层的 Agent 框架）实现的是同一套规范，做法相同。ChatGPT 和 Claude 都不是按“做文档”“订票”一件件写死功能，而是给模型通用工具，再加用到时才读的长说明。

**这是不是根因。** 是。现在只有一个写死在提示词里的“做文档”技能：每加一类做法都要改系统提示；读法是让模型用 bash 去 cat 服务器上的一个目录，而生产上命令跑在主人的隔离电脑里，那个目录在电脑里的路径和告诉模型的路径不是同一个（见前提 6）。这次把“技能”做成一个通用机制：技能是仓库里的一个目录，程序动态读出清单，模型用一个定义固定的工具读全文，路径按命令实际运行的地方给出。以后加技能只加目录，不改代码、不改工具定义。

<a id="premises"></a>

## 前提

1. 方案已经 Andy 同意：[补齐 Himawari 缺少的工具：方案](https://claude.ai/artifact/Mp4mrk56F11w2fqeQuh2Uf) 第 2 项“加一个定义固定的 skill 工具：describe 列出技能名和一行简介，read 返回全文……现有的做文档技能搬进来”；“技能（按事情加，不按工具）……开头只有一行简介；模型要用时读全文，全文作为工具结果追加在最后”。Andy 2026-12-04 回复“方案我看过了，需要我掉头的四件事按照你的建议来”，其中第 3 项是“技能机制做成通用的，技能由线程写进仓库、过评测才上”。
2. Anthropic：“At startup, the agent pre-loads the `name` and `description` of every installed skill into its system prompt.”；“If Claude thinks the skill is relevant to the current task, it will load the skill by reading its full `SKILL.md` into context.”；“Skills can also include code for Claude to execute as tools at its discretion.”（<https://www.anthropic.com/engineering/equipping-agents-for-the-real-world-with-agent-skills>）。
3. Pi：“At startup, Pi scans configured skill locations and adds each skill’s name, description, and path to the system prompt. It does not add the full instructions.”（`node_modules/@earendil-works/pi-coding-agent/docs/skills.md` 第 43 行，版本 1.5.0）。Himawari 关着 Pi 自己的技能发现：`packages/runtime-pi/src/pi-runtime-adapter.ts` 第 1569 行 `noSkills: true`。
4. 系统提示和工具定义里不得有会变的值：`.agents/instructions/prompt-prefix.md` 第 28 行“系统提示和工具定义里不得出现会变的值，例如时间、日期、路径、服务商名、额度、版本号、哈希”。
5. 工具定义要固定，能用什么由 describe 告诉模型：同一文件第 48 行“`app_action` 的定义同样是固定文字，不随连接了哪些应用、应用有哪些工具而变；现在能用什么，由 `app_action` 的 `describe` 结果告诉模型”。
6. 生产上命令在主人的隔离电脑里跑，程序目录只读挂在 `/opt/himawari`：`packages/runtime-sandbox/src/user-computer/manager.ts` 第 566 行 `type=bind,source=${runtime},target=${COMPUTER_RUNTIME},readonly`，`COMPUTER_RUNTIME` 是 `/opt/himawari`（`packages/runtime-sandbox/src/user-computer/types.ts` 第 75 行）；而改动前运行环境说明里给的“文档技能目录”是服务端进程自己的路径（`production-run-policy.ts` 原第 189 行 `fileURLToPath(new URL("./document-skill/", import.meta.url))`），在电脑里不存在。这一条是读代码得出的，没有在生产上复现。
7. 改了提示词文字，老对话在下一次压缩后用上：`.agents/instructions/prompt-prefix.md` 第 6 条“改了提示词文字，**只对新对话生效**；老对话在它下一次压缩之后的第一轮用上”（[ADR 0321](0321-prompt-changes-reach-the-main-thread-and-get-evaluated.md)）。
8. 工具少而通用：Anthropic《Writing effective tools for agents》“Too many tools or overlapping tools can also distract agents from pursuing efficient strategies.”（<https://www.anthropic.com/engineering/writing-tools-for-agents>，方案文档引用）。

<a id="decision"></a>

## 决定

1. **技能是仓库里的一个目录。**放在 `apps/agent-service/src/skills/<技能名>/`，里面一个 `SKILL.md`（照 Agent Skills 规范，开头写 `name` 和一行 `description`），可以再放脚本、模板。技能名只用小写字母、数字和连字符，并且必须和目录名相同；`description` 写“什么时候用、做什么”，一行。技能按“一类事情”写：要点和容易踩的坑，不是固定步骤。现有的做文档技能搬成 `skills/documents`。打包时整个 `skills/` 目录随程序一起装到 `dist/skills/`。
2. **清单由程序读目录得到，不写死。**`loadSkillCatalog()` 用 Pi 的 `loadSkillsFromDir` 读目录、解析开头，再按名字排序；名字不合规、和目录名不同、缺简介或重名时启动就失败，`apps/agent-service/test/production-skills.unit.test.ts` 在 CI 里对仓库里的技能跑同一个函数。评测也用这个函数取清单，和生产一致。
3. **一行简介放在系统提示里，按对话冻结。**能力说明末尾加一段（`chat.capabilities.skills`）：说明什么是技能、要做哪类事时先读全文，然后一行一个“名字：简介”。这段只在发新版本时变，和提示词目录里的文字一样按对话冻结：同一对话里不变，不打乱缓存；新加的技能在新对话或下一次压缩后出现在这里（前提 7）。为了让还没换新的老对话也能用上新技能，这段写明“之后新加的用 skill 的 describe 看”。路径不进系统提示（前提 4），所以不用 Pi 的 `formatSkillsForPrompt`（它会写入技能文件的路径）。依据“用户主权”：主人能在 `docs/prompts/main-thread-system-prompt.txt` 里看到模型被告知了哪些技能。
4. **一个定义固定的 `skill` 工具。**参数只有 `action`（`describe` 或 `read`）和 `name`。`describe` 返回现有技能的名字和简介；`read` 返回该技能 `SKILL.md` 的全文、技能目录、目录里的其他文件（最多 50 个）。工具定义里没有任何技能名、简介或路径，加技能不改工具定义（前提 5）。全文只作为这一次调用的工具结果追加在末尾，不进系统提示。它是只读工具，不经过授权出口，结果算 Himawari 自己的内容，不标成外来内容。
5. **技能目录按命令实际运行的地方给出。**命令在主人电脑里跑时，把服务端路径换成电脑里看到的路径（程序目录挂在 `/opt/himawari`，见前提 6，`computerRuntimePath`）；没有电脑、命令在服务器沙箱里跑时给服务端路径；本轮不能运行命令时目录为空，并附一句“脚本和模板用不了，只按做法要点做”。技能带的脚本因此和 [ADR 0313](0313-app-code-mode.md) 的 Code Mode 一样，在主人的隔离电脑里运行，不在服务进程里运行。原来运行环境说明里的“文档技能目录”一行和能力说明里“用 bash cat 读 SKILL.md”一条删掉。
6. **新增工具的 PR 要写理由（CI 检查）。**`ci/required` 运行 `node scripts/check-new-tools.mjs`：拿 PR 基准提交和最新提交的 `apps/agent-service/src/production-tool-actions.ts`（工具登记表，每个工具都必须登记在这里）比较工具名，多出来的工具，PR 说明里必须有 `## 新增工具` 一节，用反引号点名每个新工具，有一行 `并不进现有工具的原因：……`，有一行 `容易混的工具：……` 并用反引号点名至少一个已有工具。缺任何一项就失败。读不到 GitHub 时失败。`test/tooling/new-tools.test.mjs` 用真实的提交 `9d0e2769`（加设置工具的那次）证明：说明里没有这一节时报 `NEW_TOOL_REASON_MISSING`，补上后通过；`apps/agent-service/test/tool-list-names.unit.test.ts` 保证检查读出的工具名覆盖登记表里的每一个工具。这里只检查格式（有没有这几行、点名的是不是已有工具），理由写得好不好由审 PR 的人判断。
7. **技能要过评测才上。**每个技能都要有“该读”和“不该读”的题。题集由评测体系线程做（放在 evals 下的工具题集，用生产的系统提示和完整工具列表跑真实的 Pi 循环）；本 PR 先带文档技能的题：做 Word、PDF 时先 `read documents`；只问天气、闲聊时不调 `skill`。Himawari 自己写技能属于 PRD 里的“自己造工具”，这一版不做。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `apps/agent-service/test/production-skills.unit.test.ts`「loads the repository skills sorted by name, each named after its directory」；`apps/agent-service/test/production-model-composition.unit.test.ts`「ships every file the document skill names next to it」 | |
| 2 | 已做 | `apps/agent-service/test/production-skills.unit.test.ts`「picks up a new skill directory without any code change」；`apps/agent-service/test/production-skills.unit.test.ts`「REVERSE: refuses a skill whose name differs from its directory, has no description or is not lowercase」 | |
| 3 | 已做 | `apps/agent-service/test/production-model-composition.unit.test.ts`「lists every skill by name and one-line description, without any path, whether or not commands exist」 | |
| 4 | 已做 | `apps/agent-service/test/production-runtime-tools.unit.test.ts`「offers one fixed skill tool, describes every skill and returns the full text with the directory as commands see it」；`apps/agent-service/test/production-skills.unit.test.ts`「keeps skill names, descriptions and paths out of the fixed tool definition」 | |
| 5 | 已做 | `apps/agent-service/test/production-skills.unit.test.ts`「maps a directory under the mounted runtime to /opt/himawari」；`apps/agent-service/test/production-skills.unit.test.ts`「REVERSE: a directory outside the mounted runtime has no path in the computer」 | |
| 6 | 已做 | `test/tooling/new-tools.test.mjs`「REVERSE: refuses the real settings change when the description has no new-tool section」；`apps/agent-service/test/tool-list-names.unit.test.ts`「finds each registered tool name in the tool list source, literally or through its template」 | |
| 7 | 没做 | 差：题集里没有一道“该读技能”或“不该读技能”的题，文档技能现在没有评测盯着。由 [ADR 0368](0368-himawari-writes-its-own-skills-and-keeps-only-the-ones-that-prove-better.md) 的编码线程在 [PR 1528](https://github.com/sixianli/himawari-agent/pull/1528) 之后补 | 2027-01-05 |

<a id="pi"></a>

## 复用了 Pi 的哪一块

- 复用：Pi 的 `loadSkillsFromDir`（目录发现、`SKILL.md` 开头解析、缺简介等报错）和 Agent Skills 的文件格式。导入只在 `packages/runtime-pi/src/skill-directory.ts`，对外给 `loadPiSkillDirectory`。
- 不复用：Pi 的技能提示段（`formatSkillsForPrompt`）和它“用 read 读技能文件”的读法。原因有两个：它把技能文件路径写进系统提示，每次发版本路径都变（前提 4）；Himawari 的 `read` 只能读工作目录，而且生产上命令跑在主人电脑里，服务端路径在那里不存在（前提 6）。这和 [ADR 0118](0118-preinstalled-document-tools-and-document-skill.md) 当时不接 Pi 技能加载的理由相同。这一处偏离按 [Pi 二次开发规范](../pi-development-guide.md) 写在这里，方案已经 Andy 同意（前提 1）。

<a id="options"></a>

## 放弃的做法

- **技能列表只放在 describe 里，系统提示里一个都不列**：模型不知道有哪些技能，就不知道什么时候该去读，每次都得先多调一次 describe；Anthropic 和 Pi 都把简介放在开头（前提 2、3）。
- **每个技能一个工具**：工具越多越容易选错（前提 8），而且每加一个技能工具集合就变，要重算整段缓存。
- **把全文塞进系统提示**：每轮都付这部分的 token，技能一多就挤占上下文；全文作为工具结果追加，用不到就不付。
- **继续让模型用 bash cat 读**：路径在主人电脑里不对（前提 6），没有工作目录时也读不了。

<a id="consequences"></a>

## 后果

- 加一个技能：在 `skills/` 下加一个目录，带上评测题，不改代码。新对话立刻用上，老对话在下一次压缩后出现在开头，之前也能用 describe 找到。
- 工具集合多了一个 `skill`，这次上线后每个对话会因“工具集合变了”换新一次（`.agents/instructions/prompt-prefix.md` 第 6 条允许的情况），之后不再因加技能而变。
- 系统提示多了几十个字（每个技能一行）。
- 做文档技能用到的 pandoc、WeasyPrint（装在单独的 Python `/usr/lib/himawari-document-python` 里）和中日文字体，原来只装在服务器上，主人电脑的镜像里没有（[I-261204-ug4w](../incidents-and-gates.md#incidents)）。现在电脑镜像（`packages/runtime-sandbox/computer-image/Dockerfile`）装同一套，WeasyPrint 的依赖清单只有一份，服务器和镜像共用。会运行命令的技能必须带一个 `selftest.sh`：CI 的电脑资格作业和上线装电脑时，都在 gVisor 里对新镜像跑一遍，跑不过就不合并、不上线。
