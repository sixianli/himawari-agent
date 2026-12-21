---
status: active
document_type: adr
decision_status: accepted
supersedes: ""
superseded_by: ""
date: "2026-12-03"
covers: "packages/prompt-catalog/**, packages/application/src/services/thread-prompt-bundle-service.ts, apps/agent-service/src/production-run-policy.ts, scripts/evals/**, evals/**"
verified_at: "4bc26b1e0bac4517f0431b88394ceaeee1dd5044"
---

# ADR 0321：改了提示词，看得到成品、知道何时生效、有分数可比

<a id="contents"></a>

## 阅读导航

- [背景](#context)
- [前提](#premises)
- [决定](#decision)
- [实现对照](#implementation-map)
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

1. **每个调用点一份拼好的成品，放进仓库。**程序从目录包按各条的 `usedBy` 拼出每个调用点发给模型的整段固定文字，生成到 `docs/prompts/` 下，一个调用点一个 `.txt` 文件（不用 `.md`，免得被文档检查当成项目文档），主对话的系统提示和工具清单（`main-thread-system-prompt.txt`、`main-thread-tools.json` 和它们的 `.coding` 版本）不由目录拼，而是真实请求的逐字副本，见 [ADR 0326](0326-tools-are-named-object-then-action-and-the-main-prompt-is-rewritten.md#decision) 第 8 条。运行时才知道的值不编造示例，用 ⟦槽位名⟧ 标出来。`npm run docs:prompts` 重新生成；`npm run check:prompt-catalog` 里的 `prompt-docs.unit.test.ts` 核对文件和代码一致，缺文件、多文件、内容过期都失败。审查就读这些文件，改动就看它们在 PR 里的差异。
2. **主对话在下一次压缩时换成新提示词（Andy 2026-12-03 同意）。**冻结记录（`thread_prompt_bundles`）的 `identity_json` 多记两项：冻结时的目录包版本（`promptCatalogVersion`，目录里全部提示词编号和哈希的摘要，由程序现算，不写死）和当时的压缩位置（`compactionId`，由存下的 Pi 历史里最后一条压缩摘要算出：摘要的种类、时间和摘要文字的哈希；下一轮 Pi 把摘要还原成一条用户消息时也认得出，算出同一个值；没压缩过是空）。一轮运行开始时，如果压缩位置和冻结时的不同，说明这个对话压缩过，就换新一代，系统提示和工具说明按当时的目录一起换；这一刻历史已经因压缩整段变了，换新只多重算一次系统提示和工具。**目录包没变时也会新写一代（字节和上一代相同），为的是把压缩位置记下来**：只存“目录包变了才换”的话，旧压缩位置一直留着，之后目录包一改就会在两次压缩之间换新，要重算整段历史的缓存。字节真的变了才发 `prompt.bundle.invalidated` 追踪事件。这一代的 `origin` 沿用 `rollout`（不改表结构：原因不改 `thread_prompt_bundles` 的 `origin` 检查约束，那要重建这张表，而上线包会拒绝改历史表的迁移），是不是压缩引起的看 `compactionId` 有没有变。急的照旧用 `thread prompt rebuild` 立刻换。子线程每次都是新对话，不需要这一步，但同一套代码对它也一样适用。实施的 PR 同时改 `.agents/instructions/prompt-prefix.md` 第 4、6 条和 ADR 0303“按对话冻结”一节，把这种换新写进例外和换新条件。依据“用户主权”：主人改的提示词要在可预期的时候生效；它排在“主动性与效率”（缓存）前面，而选在压缩时换，缓存几乎不多付代价。
3. **主对话的系统提示有题集盯着（Andy 2026-12-03 同意）。**评测体系里“对话和子线程”那一项的题集负责它：题目从主人反馈过的真实问题里取，先攒 20 到 50 条；能用程序判的用程序判（有没有调设提醒的工具、没存成时有没有说“已记住”、有没有说出内部用语），程序判不了的交给评测体系里校准过的裁判。记忆的实时存上线时，记忆抽取的题改成测主对话。
4. **题集按提示词编号声明自己盯哪几条（Andy 2026-12-03 同意）。**`suite.json` 加可选字段 `prompts`，写它依赖的提示词编号，以点结尾的按前缀算（例如 `chat.`），其余整串相等；写了编号而目录包里没有任何一条对得上，`check:eval-suites` 报 `EVAL_SUITE_PROMPTS`。`npm run eval -- --changed` 从哈希清单的差异里算出改了哪几条，只拉起相关题集；原先写整个目录包的三套（记忆时效、主人意图、主人规则）改成具体编号；现有的原 Jarvis 题库暂认领 `chat.` 和 `tools.`，评测体系线程拆题时把 `chat.` 带到“对话和子线程”题集。没有任何题集认领的编号，在评测输出里印 `EVAL_PROMPT_UNCLAIMED`，只提醒不拦。
5. **生产配置里的那段系统指令搬进目录包（Andy 2026-12-03 同意）。**`systemInstruction` 的内容变成目录包里一条有编号的提示词，配置里删掉这个字段，配置校验见到它就拒绝。从此系统提示只有一个来源。落地时有两点和上面不同：一是目录里的新条目（当时叫 `chat.file-safety`，[ADR 0326](0326-tools-are-named-object-then-action-and-the-main-prompt-is-rewritten.md#decision) 第 4 条把它并进了 `chat.identity` 的“做事和批准”一节）取的是 2026-11-09 读过的生产值（[agent-rulebook-inventory](../agent-rulebook-inventory.md) 记着那一行原文；目录里按词汇规则把“用户”写成“主人”，其余一字不改），云端线程没有生产机的登录钥匙，没能再读一次当前值，上线后若发现生产配置里现在写的和它不同，补进目录（2026-12-06 用加密的 diagnose 读出删字段前最后一份上线副本里的值，对照结果是同一句话，只差“用户”写成“主人”和行首的列表短横，目录不用改）；二是配置解析先接受并忽略过 `systemInstruction` 一段时间，因为当时上线包还不改生产机上的配置文件，直接拒绝会让服务起不来。后来上线包在切换时从生产配置里删掉这个字段（PR 990），2026-12-06 用 deploy-host 读回，确认生产配置里已经没有它；配置解析已改成见到就拒绝（PR 993，`CONFIGURATION_UNKNOWN_FIELD`）。
6. **每次运行记下用的是哪一版。**每轮运行第一次取冻结记录时写一条追踪事件 `prompt.bundle.used`，内容是冻结代数和目录包版本；换新时的 `prompt.bundle.invalidated` 事件带上新旧两个目录包版本。开发者后台“每一轮拆开看”据此显示这一轮用的是哪一版提示词。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `apps/agent-service/test/prompt-docs.unit.test.ts`「matches what the catalog and the run policy render now」；`apps/agent-service/test/prompt-docs.unit.test.ts`「REVERSE: reports a changed, a missing and a stray file」；`npm run check:prompt-catalog` | |
| 2 | 已做 | `test/integration/thread-prompt-bundles.test.ts`「[ADR-0321] keeps the frozen text across a catalog change and swaps it in at the first Run after a compaction」；`test/integration/thread-prompt-bundles.test.ts`「[ADR-0321] REVERSE: a compaction with the same text writes a checkpoint without a trace, and a later text change waits for the next compaction」 | |
| 3 | 已做 | `test/tooling/eval-suites.test.mjs`「accepts question sources, judges and gates that point at real things」；`npm run check:eval-suites` | |
| 4 | 已做 | `test/tooling/eval-suites.test.mjs`「--changed picks suites by the prompts whose digest changed since the base」；`test/tooling/eval-suites.test.mjs`「REVERSE: rejects a claim that matches no prompt and an empty claim list」 | |
| 5 | 已做 | `packages/platform-node/test/startup-configuration.unit.test.ts`「refuses the removed run policy keys as unknown fields」 | |
| 6 | 已做 | `test/integration/thread-prompt-bundles.test.ts`「[ADR-0321] records the generation and catalog version once per Run, and not again when the Run resolves its bundle a second time」 | |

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
