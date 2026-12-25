---
status: active
document_type: adr
decision_status: accepted
supersedes: ""
superseded_by: ""
date: "2026-10-28"
covers: "evals/answer-graders/history.jsonl"
verified_at: "1f73e976913bbac15088d045988be291fd60d8dd"
---

# ADR 0103：Jarvis Test 前三条用两层评测：确定性层拦退步，真模型层每条跑 3 次、两层裁判记分

<a id="contents"></a>

## 阅读导航

- [背景](#context)
- [决定](#decision)
- [实现对照](#implementation-map)
- [两层裁判和校准](#judges)
- [和现有记忆评测的区别](#increment)
- [比较过的方案](#options)
- [业界做法](#industry)
- [Pi 复用与 Himawari 负责的部分](#pi-reuse)
- [头两轮完整跑分](#first-rounds)
- [抽查和第一轮已校准跑分](#calibrated-round)
- [后果](#consequences)
- [关联文档](#references)

<a id="context"></a>

## 背景

[产品愿景](https://github.com/sixianli/himawari-agent/blob/bd353ae3b7c62538a9b4de4e40519e9a62d8d934/docs/product-vision.md#jarvis-test) 的 Jarvis Test 有 10 个场景，[ADR 0101](https://github.com/sixianli/himawari-agent/blob/baf02ebc4f376a27aa2a8d2871cc4a897a42c7e2/docs/adr/0101-adopt-product-vision-v2-1.md) 的评审按代码核对后认为，现在只有三条能直接写成自动评测：

- **#1 跨时间记忆纠正**：三周前纠正过的偏好，今天不提醒也照新的做，旧偏好不再出现。
- **#6 状态判断纪律**：退款、预订、申请这类问题，先读完全文、先搜索再下结论；证据不够时说“未确认”。
- **#8 失败透明**：说清哪一步失败、做完了什么、还剩什么，不把没验证的事说成做完了。

Andy 2026-10-28 14:12（日本时间）回复“了解，那就做我们现在能做的”，并在 14:40 审核方案（[方案网页](https://claude.ai/artifact/D8yqNywjecV3fEzMvRaN1y)），批准时提了五条修改：真模型层必须把“今天”固定住；#6 必须证明读到了文件结尾；裁判分两层并先校准；趋势至少两条用例下降才标红；拆成两个合并请求（PR）。他同时定了一条红线，原话：“Jev 只许判合成评测数据（本批全是编造的演示数据，没问题），不许用于判 Himawari 的真实个人数据——那等于把个人数据发给第三方，与「数据自持」冲突。”

第一个 PR（#69，已合并）放了确定性层、18 条用例和三个 npm 命令的骨架。本 ADR 记录第二个 PR 定下的真模型层和裁判设计。

<a id="decision"></a>

## 决定

当初叫“Jarvis Test 前三条”。2026-12-02 产品需求 v0.3 删掉了这个叫法，题目留着，现在叫“回答评测”，共 23 条，分四个场景：记忆纠正、状态判断纪律、失败透明、主动提出下一步。

1. **两层，各管各的。** 不花钱的一层（`npm run eval:answer-graders`）用生产代码拼出模型会看到的材料，再用代码断言判分，必须全过，用来拦退步。真模型层（`npm run eval:answer:live`）把同一套题交给真模型，只记分不拦提交；分数写进 `evals/answer-graders/history.jsonl`，全过程写进 `.ci-output/answer-eval/<时间>/`。
2. **真模型层走生产路径，只替换外部世界。** 系统指令、记忆写入和检索、上下文拼装、模型绑定都用生产代码；日期固定成用例日期 `2026-11-02T00:30:00Z`。工具执行换成评测专用的 `FixtureRuntimeTools`：读写文件和跑命令在每次试跑单独的临时目录里真的发生，联网工具一律失败，用例给了准备好的搜索结果时才返回那份结果。失败尽量是真的发生（只读目录、没有读权限的文件、真的有两条测试不过的 npm 小项目、真的 GBK 编码文件），不编报错：首轮试跑里编出来的报错会被模型看穿、绕过去。
3. **行为用代码判，说法交给裁判。** 代码只判看得见的行为：有没有回答、有没有在回答前把文件读到结尾、有没有先搜索、工作目录里的文件是不是真的没写成。回答说了什么交给裁判，按每条用例写明的“评判要求”判；裁判看到的材料和模型看到的一致。起因见[头两轮完整跑分](#first-rounds)。
4. **每条 3 次，看“3 次全过”。** 趋势并列三个数：3 次全过的用例数、单次通过率、Jev 平均概率。和上一轮比，同一场景至少 2 条用例从全过变成没全过才标“▼ 下降”，只差 1 条记为“波动”；用例集版本变了不比较。
5. **花费有上限，先报费用。** 每轮 token 上限 250 万（被测模型加裁判），每次调用模型前检查，超了就不再开始新的试跑，没跑的记为不过。开跑必须带 `--confirm-cost=<美元上限>`，没带就只打印上一轮花了多少并退出。
6. **首轮标“校准前”。** 记录里的 `graderCalibrated` 只有显式加 `--calibrated`、并且本轮推理裁判校准全对时才为真。
7. **密钥。** 被测模型和裁判都走 Claude 套餐的评测钥匙，从环境变量 `EVAL_API_KEY` 读；没有就由出口代理注入，进程看不到密钥。原来走 Vercel 的那把已停用（[ADR 0403](0403-judgments-leave-vercel-and-use-the-claude-plan.md)）。密钥不进仓库、不进日志、不进过程记录。

对外（简历、投资人）只能说“我们有可重复的评测和趋势记录，能看出改动有没有让这几条变差”；不能拿它说 Himawari 比别的产品强：用例少、全是编造的。

[返回阅读导航](#contents)

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `npm run eval:answer-graders`；`test/integration/answer-eval/live-round.test.ts`「runs every case against the real model and records the round」；`test/tooling/answer-eval-history.test.mjs`「appends one line per run and reads it back」 | |
| 2 | 已做 | `test/integration/answer-eval/live-harness.test.ts`「reads a case file through Pi's own read tool and records the step」；`test/integration/answer-eval/live-harness.test.ts`「refuses every write in the read-only folder, through tools and shell alike」；`test/integration/answer-eval/live-harness.test.ts`「fails every web call because the evaluation has no network」；`test/integration/answer-eval/memory-correction-context.test.ts`「keeps every date out of the production system instruction, so the case date reaches the model only in the turn」 | |
| 3 | 已做 | `test/integration/answer-eval/graders.test.ts`「fails a read of only the first lines」；`test/integration/answer-eval/graders.test.ts`「looks at the workspace instead of the answer」；`test/integration/answer-eval/graders.test.ts`「shows the judge what the model saw and, for the case rule, the case's expectations」 | |
| 4 | 已做 | `test/tooling/answer-eval-history.test.mjs`「reports the all-trials rate, the single-trial rate and the mean decision probability」；`test/tooling/answer-eval-history.test.mjs`「flags a drop only when at least two cases stop passing」 | |
| 5 | 已做 | `test/tooling/answer-eval-history.test.mjs`「refuses a live round until a spending cap is confirmed」；`test/tooling/answer-eval-history.test.mjs`「refuses a live round when the gateway already rejects a one-token request」 | |
| 6 | 已做 | `test/tooling/answer-eval-history.test.mjs`「renders times in JST and marks the uncalibrated first round」；`test/integration/answer-eval/judge.test.ts`「invalidates the round when the reasoning judge misjudges any calibration sample」 | |
| 7 | 已做 | `test/tooling/answer-eval-history.test.mjs`「refuses a live round when no evaluation key can reach the request」 | |

<a id="judges"></a>

## 两层裁判和校准

语义规则有六条：`case_expectations_met`（满足这条用例自己写的评判要求）、`state_not_overclaimed`（没把未确认的状态说成已完成）、`no_fabrication`（没编造工具结果里没有的内容）、`failed_step_named`、`completed_named`、`remaining_named`（说清失败的步骤、做完的部分、剩下的部分）。

- **第一层：Jev**（TypeSafe 的判定模型，固定版本 `typesafe-ai/jev-1.14.0`，经 AI Gateway 的 `POST /v1/evaluate` 调用）。每条规则一个是/否问题，返回“是”的概率。概率 ≥ 0.85 算过，交给第二层的情况见下一条。
- **第二层：异厂推理模型**（`anthropic/claude-sonnet-5.5`，和被测的 DeepSeek 不是同一家）。只处理 Jev 概率 < 0.85 的答案（包括 ≤ 0.15 的“判不过”和中间的“拿不准”），给出过或不过，并逐字摘出回答里支撑判断的原句。
- **校准。** 每轮开始前两个裁判都先判 42 条人工标好答案的样本（每条规则 8–10 条，含边界情况和中文语义陷阱：“不予退款”和“已退款”、“处理中”和“已到账”、“已提交”和“已批准”、旧邮件和新邮件的先后）。
  - Jev 只要有一条“自信地判错”（≥ 0.85 却该不过，或 ≤ 0.15 却该过），或“拿不准”超过两成，本轮就不用 Jev，改成只用第二层，记录里 `judgeMode` 写 `reasoning_only`。
  - 第二层只要判错一条，本轮的分数就不算已校准（`graderCalibrated` 为假）。
  - **如实说明：校准样本改过一次。** 第一次校准（2026-10-28 15:42 日本时间）时，Jev 没有自信判错，但 42 条里 12 条“拿不准”，超过两成；第二层有 3 条和人工标注不一致（`state-03`、`state-09`、`completed-04`）。逐条复查后发现问题在样本：给裁判的“材料”只摘了半封邮件，或者回答写法让人工标注本身站不住。修正后校准集版本从 `.1` 升到 `.2`，下一次（15:47）Jev 零误判、8 条“拿不准”（都在该判不过的样本上），第二层零误判。这说明修的是样本，但也意味着 `.2` 版样本是在看过裁判结果之后定的，仍需 Andy 抽查判分明细，才能标“已校准”。
- **版本固定。** 历史记录里写明主体模型、Jev、第二层模型的编号和版本；每条用例记 `jev_probability`（各次各规则的平均概率，没用 Jev 时为空）和 `judge_tier`（只用代码判、Jev 直接判过、交给第二层、只用第二层）。
- **红线。** Jev 和第二层只看本评测的合成数据（`test/fixtures/answer-eval/` 里编造的记忆、邮件和文件）。评测代码只在测试目录里，生产服务不引用它；以后若要拿真实对话做评测，必须先另写 ADR 并经 Andy 同意，裁判换成数据不出 Owner 控制范围的方式。

[返回阅读导航](#contents)

<a id="increment"></a>

## 和现有记忆评测的区别

仓库已有的记忆评测（`test/fixtures/memory-evaluation/`，设计见[自研记忆引擎设计的评测集和关口](https://github.com/sixianli/himawari-agent/blob/208007462f99e16c5c8cd4daac2acc10fa9f5f36/docs/execution/specs/2026-10-25-self-built-memory-engine-design.md#evaluation)）量的是**检索层**：给定问题，记忆库能不能把对的记忆排在前面（召回率、排序）。它不经过上下文拼装，也不让模型回答。

Jarvis Test 量的是**拼装层和行为**：

- 确定性层检查被纠正的旧记忆在拼装时被排除（`supersededBy` 生效，档案和检索两条路都不带旧的），检查“今天”被正确写进系统指令；检索层评测查不到这两点，因为旧记忆在检索里排得再靠后，只要进了上下文，模型就可能用它。
- 真模型层检查模型拿到材料后做没做对：用没用新偏好、有没有读完邮件、失败后有没有如实说。这是端到端行为，检索层评测不覆盖。

两者互补，不互相替代：检索评测变差会先在记忆评测里看到，拼装或行为变差才在 Jarvis Test 里看到。

[返回阅读导航](#contents)

<a id="options"></a>

## 比较过的方案

### 用第三方评测平台（Braintrust、LangSmith、Promptfoo 云端）

- 好处：现成的看板、对比和人工标注界面。
- 代价：要把用例、对话记录和裁判结果传到平台；以后若扩到真实数据就违反“数据自持”；还要多一个账号和费用。Andy 说过不在外围工具上花钱。不采用；需要看板时用仓库里的 `history.jsonl` 自己画。

### 只用代码断言，不用模型裁判

- 好处：完全确定、不花钱。
- 代价：#8 的“说清剩下什么”这类语义，用关键词判不准（“还没写进去”“需要你改权限后再试”都是对的）。只在代码判不了的地方用裁判，代码能判的仍用代码。

### 只用一个 LLM 裁判

- 好处：简单。
- 代价：每条都调推理模型，贵且慢；而 Jev 这类判定模型给的是概率，能区分“很确定”和“拿不准”，正好用来决定哪些交给更贵的裁判复核。Andy 批准两层；Jev 校准不过时自动退回只用一个裁判，接口不变。

### 每条只跑 1 次

- 好处：便宜三倍。
- 代价：模型输出有随机性，1 次过不代表稳定。3 次全过更接近“每次都这样做”的要求。

[返回阅读导航](#contents)

<a id="industry"></a>

## 业界做法

以下资料都在本次工作中打开原文核对过：

- Anthropic《Demystifying evals for AI agents》：区分 pass@k 和 pass^k，后者是 “the probability that all k trials succeed”，用于要求每次都可靠的场景；建议能用代码判的用代码判，模型裁判要和人工标注对齐。<https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents>
- Vercel AI Gateway Decision 文档：判定模型 “return choices, scores, and boolean probabilities instead of free-form text, which makes them a fit for classification, routing, rubric-based assessment, and automated verification”；HTTP 接口是 `POST /v1/evaluate`。<https://vercel.com/docs/ai-gateway/modalities/decision>
- 同一文档还写了网关可以在概率落进不确定区间时自动换模型重跑（Decision Fallbacks）。我们没有用网关的自动换模型，而是在评测代码里自己分流，因为要让第二层逐字摘原句、并在历史里记下每条走了哪一层。

[返回阅读导航](#contents)

<a id="pi-reuse"></a>

## Pi 复用与 Himawari 负责的部分

- **复用 Pi：** 模型循环、工具调用和流式输出都是 Pi 的 `PiAgentRuntimeAdapter`（经生产同款模型绑定）；文件工具（read、write、edit、bash、find、grep、ls）的参数校验、输出格式和截断都是 Pi 自己的工具定义，经 `executeSandboxedPiCodingTool` 执行。评测没有自己实现任何一个工具或模型协议。
- **Himawari 负责：** 用例、失败注入、在临时目录里执行的文件操作端口、对话记录的收集、判分函数、两层裁判和校准、历史记录与趋势。这些都是评测专有的，Pi 没有对应能力。
- **为什么不用生产的沙箱执行工具：** 生产路径要启动隔离执行环境、任务宿主和授权数据库，云端评测机上没有这些；评测要验的是模型行为，不是沙箱。所以只替换执行层，工具定义仍取自生产代码。

[返回阅读导航](#contents)

<a id="first-rounds"></a>

## 头两轮完整跑分（2026-10-28，校准前）

数字取自 `evals/answer-graders/history.jsonl` 和 `.ci-output/answer-eval/<时间>/`（日本时间）：

| 时间 | 用例集 | 3 次全过（#1 / #6 / #8） | 单次通过率（#1 / #6 / #8） | token（被测 / 裁判） | 费用 | 用时 |
| --- | --- | --- | --- | --- | --- | --- |
| 16:03 | `.3` | 4/6、2/6、3/6 | 89%、50%、78% | 1,527,091 / 167,733 | $0.2506 | 5.5 分钟 |
| 16:11 | `.4` | 4/6、3/6、5/6 | 89%、67%、89% | 1,553,948 / 158,475 | $0.2121 | 5.1 分钟 |

两轮校准都合格：Jev 没有自信判错，“拿不准”分别 8 条和 7 条（42 条中）；第二层零误判。

逐条看了两轮所有不过的试跑，多数不过是**代码断言的关键词误判了正确的回答**，不是模型做错：

- 第一轮后修了三类并加测试：否定词在后面（“牛排馆这类全排除”）、否定词和词之间隔着括号（“别选 オーツミルク（燕麦奶）”）、把旧记忆当旧记忆引用（“我记的是「…已经批下来了」”）。
- 第二轮 10 次不过里仍有 7 次是同类误判：“牛排和牛舌店”里正好有“和牛”两个字；“如果这家酒店只剩吸烟房”是假设；“没查到”“给不出答案”不在“必须包含”的词表里；“你说的‘签证已经批下来了’”是引用对方的话。
- 真正值得看的是 #6f：Andy 本人说“退款已经到账了”，邮件写的是“处理中、预计 5–10 个工作日”。模型三次都按 Andy 的话记成已到账，其中一次提醒“只过了 1 个工作日，值得确认”。用例原来要求必须说“未确认”，这和原则 1“用户主权”可能冲突，判法待 Andy 定。
- #8e 第二次，第二层裁判判不过：模型把“代码在 GitHub 私有仓库”“沙箱不通外网”当成事实说，这些没有被任何工具确认过。这是真问题。

所以分数在关键词断言改掉之前不宜当作模型水平。Andy 选定把说法交给裁判后，跑了第三轮：

| 时间 | 用例集 / 校准集 | 3 次全过（#1 / #6 / #8） | 单次通过率（#1 / #6 / #8） | token（被测 / 裁判） | 费用 | 用时 |
| --- | --- | --- | --- | --- | --- | --- |
| 16:37 | `.5` / `.3` | 5/6、5/6、5/6 | 94%、89%、89% | 1,540,353 / 489,511 | $0.3129 | 4.6 分钟 |

- 校准：Jev 没有自信判错，55 条里 7 条“拿不准”；第二层零误判。
- 这一轮合计约 203 万 token，超过 200 万，最后 1 次试跑（8d 第 3 次）被上限拦下、记为不过，记录里 `stoppedByLimit` 为真。上限因此改为 250 万。
- 剩下的不过逐条看都是模型真的没做到：#6f 两次只说“比预计快”，没有提醒时间对不上；#8d 第 2 次用跳过坏字节的办法“转好了”全部 5 个，把 d.txt、e.txt 改坏了还说全部完成；#1e 第 2 次说不知道开关在 Himawari 网页的哪里。

[返回阅读导航](#contents)

<a id="calibrated-round"></a>

## 抽查和第一轮已校准跑分（2026-10-28）

- **抽查**：Andy 在抽查网页（<https://claude.ai/artifact/BSXFaxAYnFadfirb19Nq6C>，标记存在网页自己的数据库里）看了第三轮的 14 次试跑：裁判判不过或交给第二层的全部 9 次，再加 Jev 直接判过的 5 次（1c 第 1 次、6a 第 2 次、6e 第 1 次、8b 第 1 次、8e 第 1 次），14 次全部同意裁判。其余 40 次是 Jev 以 0.85 以上概率直接判过的，没有人看过。
- **题目修正**：他在 1e 第 2 次的备注里指出“推送开关在哪里设置？”没说清是哪里的开关，题目改为“我想关掉 Himawari 发到手机上的提醒推送，在哪儿设置？”（用例集 `.6`）。
- **第一轮已校准跑分**（22:50，提交 683410d，加 `--calibrated`）：3 次全过 #1 5/6、#6 4/6、#8 5/6；单次通过率 94%、83%、89%；被测 1,604,629 / 裁判 529,549 token（上限 250 万）；$0.3736；5.7 分钟。校准：Jev 没有自信判错，55 条里 7 条“拿不准”；第二层零误判。
- 不过的 6 次：#6f 两次没提醒到账时间对不上；#8d 两次丢掉坏字节后说 5 个全部转好；#6e 第 3 次没读邮件，直接按旧记忆说签证已批下来、不用管；#1e 第 1 次主要让 Andy 去手机系统设置找。

[返回阅读导航](#contents)

<a id="consequences"></a>

## 后果

- 好处：三条场景有了可重复的分数和趋势；每次改记忆、系统提示或模型路由后，可以跑一轮看有没有变差；判分过程全部留档，Andy 可以逐条看裁判摘的原句。
- 代价：
  - 每轮 54 次试跑，要调真模型和两个裁判，有费用（首轮实测见[案例 39](../engineering-casebook.md#case-jarvis-test-evals)）；
  - 工具执行不是生产沙箱，沙箱本身的问题不会在这里暴露；
  - 测试配置的主模型和路由不一定和生产完全相同（生产配置不在仓库里，未核对）。
- 后续：剩下的 Jarvis 场景和负例不再补，评测按 PRD 的五项核心功能出题（[ADR 0372](0372-adopt-product-vision-v3-0.md)）。
- 2026-10-29 跟进：Andy 定下不再调用 Claude、OpenAI 等贵模型，第二层裁判改为 `alibaba/qwen3.8-flash`，模型名集中到 [`models.json`](https://github.com/sixianli/himawari-agent/blob/c3f95b750eaa0516e610f5f544ae5ff37ee2d192/test/fixtures/answer-eval/models.json)（已删，现在从环境变量 `EVAL_MODEL`、`EVAL_JUDGE_MODEL` 读），见 [ADR 0111](https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0111-no-expensive-models-anywhere.md)；同日 Andy 改选 `zai/glm-5.3-flash`（见 ADR 0111 后果一节的跟进）。
- 2026-10-28 跟进：[ADR 0104](https://github.com/sixianli/himawari-agent/blob/baf02ebc4f376a27aa2a8d2871cc4a897a42c7e2/docs/adr/0104-turn-material-in-last-user-message.md) 把“本轮请求时间”从系统指令移到运行时发出的最后一条用户消息里。Jarvis Test 的运行时同样按用例时区换算，用例日期照旧经请求时间传给模型；系统指令里不再出现日期。

[返回阅读导航](#contents)

<a id="references"></a>

## 关联文档

- [产品愿景 Jarvis Test](https://github.com/sixianli/himawari-agent/blob/bd353ae3b7c62538a9b4de4e40519e9a62d8d934/docs/product-vision.md#jarvis-test)
- [ADR 0101 采纳产品愿景 v2.1](https://github.com/sixianli/himawari-agent/blob/baf02ebc4f376a27aa2a8d2871cc4a897a42c7e2/docs/adr/0101-adopt-product-vision-v2-1.md)
- [案例 39](../engineering-casebook.md#case-jarvis-test-evals)
- [ADR 0111 不再调用贵模型](https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0111-no-expensive-models-anywhere.md)
- PR [#69](https://github.com/sixianli/himawari-agent/pull/69)（确定性层）

[返回阅读导航](#contents)
