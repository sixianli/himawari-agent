---
status: active
document_type: adr
decision_status: accepted
supersedes: ""
superseded_by: ""
date: "2026-12-03"
implementation: in_progress
covers: "packages/prompt-catalog/**, packages/application/src/services/thread-prompt-bundle-service.ts, apps/agent-service/src/production-run-policy.ts, scripts/evals/**, evals/**"
verified_at: "4bc26b1e0bac4517f0431b88394ceaeee1dd5044"
---

# ADR 0321：改了提示词，看得到成品、知道何时生效、有分数可比

<a id="contents"></a>

## 阅读导航

- [背景](#context)
- [前提](#premises)
- [决定](#decision)
- [业界怎么做](#industry)
- [放弃的做法](#options)
- [后果](#consequences)

<a id="context"></a>

## 背景

Andy 想审查、修改和管理 Himawari 的系统提示词（发给模型、告诉它是谁、怎么做事的那段固定文字）。提示词已经集中放在一个目录包里，每条有编号和哈希，这一点和大厂做法一致。缺的是四处：看不到拼好的整段提示词；主对话只有一个，改了文字什么时候生效全看碰巧；改完没有分数可比，主对话的系统提示连一套评测都没有盯着；还有一段系统指令放在生产机配置里，不在仓库。完整方案和讨论在 [Himawari 提示词审查和管理方案](https://claude.ai/artifact/RQns3WziyZeMCf8ec1347G)，Andy 2026-12-03 同意了其中要他定的三件事。

评测本身、“答得不好”标签和每一轮拆开看，分别由[评测体系方案](https://claude.ai/artifact/67aZPqeC8XSifaur2yR8vU)和[开发者后台方案](https://claude.ai/artifact/1oTs8of2Rcv5Qfr7ibLv63)负责，本 ADR 只定提示词这一边要补的东西，不另建一套。

<a id="premises"></a>

## 前提

1. 提示词集中在目录包：`docs/adr/0303-what-the-model-is-sent.md` 第 69 行“`packages/prompt-catalog/prompt-manifest.json` 记每条的哈希和改动原因”。
2. 改文字不进老对话：同一文件第 61 行“只改提示词文字或参数说明，只有新对话用新文字”；`packages/application/src/services/thread-prompt-bundle-service.ts` 第 84 到 97 行的 `promptBundleChange` 里没有“文字变了”这一条。
3. 只有一个主对话：`docs/adr/0285-one-main-thread-subthreads-and-one-inbox.md` 第 38 行“只有一个主对话，没有新建对话的入口”。子线程每次都是新对话，自然用新文字。
4. 压缩本来就让缓存整段失效一次：`.agents/instructions/prompt-prefix.md` 第 57 行“压缩本来就会让缓存整段失效一次”。
5. 系统提示里有一段来自生产配置：`apps/agent-service/src/production-run-policy.ts` 第 131 行把 `policy.systemInstruction` 拼进系统提示，它来自生产机的配置文件，不经 PR。
6. 评测按改动文件挑题集：`scripts/evals/suites.mjs` 第 248 行用每套题集 `suite.json` 的 `watch` 匹配改动文件；2026-12-03 的 main 上，三套题集写的是整个 `packages/prompt-catalog/**`，记忆抽取那套不盯目录包，没有题集盯主对话的系统提示。
7. 记忆将由主模型自己存：`docs/adr/0286-the-main-model-reads-and-writes-memory-itself.md` 第 49 行“主模型自己读写记忆，后台抽取和确认裁判退役”。之后该记什么、不该记什么都写在主对话的提示和工具说明里。

<a id="decision"></a>

## 决定

1. **每个调用点一份拼好的成品，放进仓库。**程序从目录包按各条的 `usedBy` 拼出每个调用点发给模型的整段固定文字，运行时的值用固定示例填，生成到 `docs/prompts/` 下，一个调用点一个文件。CI 核对生成文件和代码一致，不一致就失败。审查就读这些文件，改动就看它们在 PR 里的差异。
2. **主对话在下一次压缩时换成新提示词（Andy 2026-12-03 同意）。**冻结记录（`thread_prompt_bundles`）多记一项“用的是哪一版目录包”。主对话压缩时，如果当前目录包版本和冻结的不同，就顺带换新一代并留记录，系统提示和工具说明一起换。这一刻历史已经整段变了，换新只多重算一次系统提示和工具。急的照旧用 `thread prompt rebuild` 立刻换。子线程不需要这一步。实施的 PR 同时改 `.agents/instructions/prompt-prefix.md` 第 4、6 条和 ADR 0303“按对话冻结”一节，把这种换新写进例外和换新条件。依据“用户主权”：主人改的提示词要在可预期的时候生效；它排在“主动性与效率”（缓存）前面，而选在压缩时换，缓存几乎不多付代价。
3. **主对话的系统提示有题集盯着（Andy 2026-12-03 同意）。**评测体系里“对话和子线程”那一项的题集负责它：题目从主人反馈过的真实问题里取，先攒 20 到 50 条；能用程序判的用程序判（有没有调设提醒的工具、没存成时有没有说“已记住”、有没有说出内部用语），程序判不了的交给评测体系里校准过的裁判。记忆的实时存上线时，记忆抽取的题改成测主对话。
4. **题集按提示词编号声明自己盯哪几条（Andy 2026-12-03 同意）。**`suite.json` 加一个字段，写它依赖的提示词编号或编号前缀（例如 `chat.`）。`npm run eval -- --changed` 从哈希清单的差异里算出改了哪几条，只拉起相关题集；现在写整个目录包的三套改成具体编号。没有任何题集认领的编号，在 PR 的评测输出里列出来，只提醒不拦。
5. **生产配置里的那段系统指令搬进目录包（Andy 2026-12-03 同意）。**`systemInstruction` 的内容变成目录包里一条有编号的提示词，配置里删掉这个字段，配置校验见到它就拒绝。从此系统提示只有一个来源。
6. **每次运行记下用的是哪一版。**运行记录写上冻结记录的代数和目录包版本，开发者后台“每一轮拆开看”据此显示这一轮用的是哪一版提示词。

<a id="industry"></a>

## 业界怎么做

- OpenAI 2026-11-30 关掉了控制台里的可复用提示词对象，迁移指南要求“Move prompt content into source code”“Move versioning to your repo”，用“git commits, PR review, and tests or evals”管版本（<https://developers.openai.com/api/docs/guides/prompting/migrate-from-prompt-object>）。
- Anthropic 把评测分成能力评测和回归评测，回归评测在“each agent change and model upgrade”时都跑，起步用“20-50 simple tasks drawn from real failures”，并要读逐题记录（<https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents>）。claude.ai 的系统提示按日期公开每一版（<https://platform.claude.com/docs/en/release-notes/system-prompts>）。
- Langfuse 一类平台用“production”标签指向某个版本，回滚是把标签挪回旧版（<https://langfuse.com/docs/prompt-management/features/prompt-version-control>）。它服务于不碰代码、在网页上改提示词的人；Himawari 的提示词在代码里，回滚就是反向提交一次。
- 我们照前两家做：提示词在仓库、用 PR 审、改了跑相关回归。压缩时换新是 Himawari 自己的情况（只有一个主对话，又按对话冻结），别家多数靠新开对话自然生效。

<a id="options"></a>

## 放弃的做法

- **上提示词平台（Langfuse 等）**：自部署要另一套服务和不少内存，提示词和对话记录要外发；开发者后台已决定照它的效果自己做。
- **App 里加提示词编辑页**：绕开审查、哈希清单和回归评测，多一个页面和多余点击。
- **每次上线都让主对话立刻换新**：每次都整段重算，和只追加的缓存规则冲突；放在压缩时换几乎不多花钱。
- **提示词管理自己建评测、标签入口或查看页**：评测体系和开发者后台已经在做，建两套会对不上。

<a id="consequences"></a>

## 后果

- 改一句提示词，PR 里能看到整段成品的差异和相关题集的分数；合并上线后，主对话在下一次压缩时用上，急的可以当场换。
- 主对话压缩那一次，系统提示和工具也要重算，多付几千 token 的全价。
- 题集多了一个要维护的字段；新提示词没人认领时会在评测输出里被点名。
- 生产配置少了一个字段，旧配置文件要在上线时删掉它。
- 回放、让模型帮着分析、每周体检、删一段看分数这四种分析办法是做事方式，不是架构决定，写在方案文档里，由线程按需执行。
