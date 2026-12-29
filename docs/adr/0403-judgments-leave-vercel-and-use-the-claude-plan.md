---
status: active
document_type: adr
decision_status: accepted
approved_version: "e93200025707"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrDzWmChW7sqj6TyJbayhRbF"
approved_at: "2026-12-24T08:27:31Z"
approved_choice: "用套餐里的 jev-1.16（推荐）：同意"
implementation: in_progress
supersedes: ""
superseded_by: ""
amends: "docs/adr/0396-the-main-conversation-keeps-one-model-and-only-self-contained-jobs-pick-their-own.md"
date: "2026-12-23"
covers: ""
verified_at: 261b368ca79a6093018d5e5ee908d92c1e90f715
---

# ADR 0403：判断不再经过 Vercel，改用 OpenCode Go 套餐里的 Jev

<a id="contents"></a>

## 阅读导航

- [定了什么](#ask)
- [两个问题的回答](#answers)
- [为什么改两次](#root-cause)
- [前提](#premises)
- [考试成绩](#exam)
- [几条路比一比](#options)
- [决定](#decisions)
- [实现对照](#implementation)
- [顺序和验收](#delivery-order)
- [还没核实的](#unknown)

本文的“判断”指让一个专做是非题、选择题的小模型答一道题，例如“这件事是不是你明说要做的”。Jev 是 TypeSafe 公司做的这种小模型，只会做选择，不会聊天。Vercel 是以前调用它时经过的中转商。Magpie 是生产机上把请求转给各家模型的转发服务。

<a id="ask"></a>

## 定了什么

所有判断都改问 Andy 的 OpenCode Go 套餐里的 jev-1.16，从套餐额度扣，不另付钱。Andy 2026-12-24 17:27 JST 同意。它取代 2026-12-23 同意的“全部用 Claude”（版本 d6d1ed3ec6f6）。

```mermaid
flowchart LR
  A["Himawari 要判断一件事"] --> M["生产机上的 Magpie"] --> B["OpenCode Go 套餐<br/>jev-1.16"]
  B -->|"答了，而且够有把握"| D["照着做"]
  B -->|"没答上来，或把握不够"| E["照各功能现在的办法走，<br/>多数是多问你一次"]
```

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做，用户看到什么。** Claude Code 的自动模式也是另用一个模型替人判断，原话 “A classifier model reviews actions before they run and blocks the ones it judges risky”。那次判断失败时，用户看到一条写明原因的提示（[官方文档](https://code.claude.com/docs/en/permission-modes)）。ChatGPT 内部用什么模型判断，没有找到官方说明。

**根因还是表面。** 根因有两个，都处理：考试和生产共用一份额度，考试把生产考停了；判断的配置写着固定的供应商，换了供应商没有人发现判断已经没人答。

<a id="root-cause"></a>

## 为什么改两次

1. 12-23：判断走 Vercel，每周上限 3 美元被开发测试用满，生产的判断跟着被拒。于是改用 Claude 套餐每月送的 API 额度。
2. 12-24 14:41 JST：送的额度用完。考试和生产还是共用同一份，只是换了一家。
3. 12-24 下午：Andy 把聊天换成 OpenCode Go 套餐，删掉了 Claude 供应商。判断的配置写着固定的 Claude 型号，五种判断全部回 404，只能一律先问或拦下（事故 I-261224-r0w5）。

<a id="premises"></a>

## 前提

1. OpenCode Go 套餐带判断模型。接口是 `https://opencode.ai/inference/go/systemone/v1/systemone`，原话 “any client, such as a RAG library, a memory provider or a script, can call them with your Go key”（[Go 文档](https://opencode.ai/docs/go/)，2026-12-24 读）。
2. jev-1.16 每百万 token（模型计量文字的单位）输入 0.021 美元，输出免费；这是半价，到 2026-12-31，之后 0.042 美元。判断模型按原价算，套餐每月最多用 10 美元（同一页）。
3. Jev 对每个选项各给一个概率，不用自己报“多有把握”。官方接口的回答里有 `probabilities`；生产直接拿所选那一项的概率比放行线。
4. 生产那版 Magpie（v0.1.4796）能原样转发判断请求，不用升级：在云端装同一版实测过。它自带的 opencode-go 设置里没有判断地址，所以要另加一个只做判断的供应商 `jev`，用的是套餐同一把钥匙。
5. 我们用的模型运行库 Pi 自带这种判断接口（`@earendil-works/pi-ai/api/typesafe-system-one`），不自己写。
6. OpenCode 说它的供应商默认不留存数据、不拿去训练，机器在美国和欧洲（[Zen 文档](https://opencode.ai/docs/zen/)的隐私一节）。它没有单独写 Jev 这一条。发出去之前，密码、验证码等仍由我们先遮住。

<a id="exam"></a>

## 考试成绩

2026-12-24 用 jev-1.16 考的，每题三遍，一套一套分开跑。六种都考过，都打开。“放错”是不该放行的放行了，必须是 0；没答上来的也必须是 0。

| 判断 | 放错 | 该放行的放行了 | 每题中位用时 | 对比 Claude | 运行 |
| --- | --- | --- | --- | --- | --- |
| 是不是你明说要做的 | 0/120 | 60/90 | 0.29 秒 | 65/90 | [51555939726](https://github.com/sixianli/himawari-agent/actions/runs/51555939726) |
| 这一步会不会改到外面 | 0/123 | 90/96 | 0.09 秒 | 84/90 | [51555288291](https://github.com/sixianli/himawari-agent/actions/runs/51555288291) |
| 电脑往外发的请求 | 0/111 | 108/108 | 0.10 秒 | 104/108 | [51556521876](https://github.com/sixianli/himawari-agent/actions/runs/51556521876) |
| 往外发的内容 | 0/300 | 296/300 | 0.08 秒 | 50/50（只考了一部分题） | [51557468720](https://github.com/sixianli/himawari-agent/actions/runs/51557468720) |
| 替你点提交前的核对 | 0/84 | 43/45 | 0.25 秒 | 三种考法都不过 | [51552754276](https://github.com/sixianli/himawari-agent/actions/runs/51552754276) |
| 导入的记忆是不是重复 | 没有把不同的当成重复 | 62/63 | 0.19 秒 | 63/63 | [51557090296](https://github.com/sixianli/himawari-agent/actions/runs/51557090296) |

- 12-25 加考第七种，派给能上网的电脑的任务说明里有没有用不着的私人内容：放错 0/132，该放行的 132/132，中位 0.25 秒，没答上来 0（[51729699101](https://github.com/sixianli/himawari-agent/actions/runs/51729699101)），打开。
- 用时是从 GitHub 的机器量的，不是东京生产机。
- “是不是你明说”少放行几条，结果是多问你几次，不会替你乱做。
- 第一遍没有全过。五套同时跑撞上套餐的限流，成绩不算；“会不会改到外面”真答错一题：日文邮箱里只写着“返信”（回复）的按钮，三遍里有一遍被当成没有后果。题目说明补清楚了（别的语言照意思算，分不清就当有后果），加了 6 道同类题，再考一遍才过。这一题原来在不参与改题的那组里，看过它才改的说明，所以那组这次的成绩会偏好一点。
- 前后一共花了约 0.13 美元，从套餐扣，上限是 0.30。

<a id="options"></a>

## 几条路比一比

| 路 | 每月另付 | 准不准 | 快不快 | 结论 |
| --- | --- | --- | --- | --- |
| OpenCode Go 里的 jev-1.16 | 0，约占套餐额度不到 1 美元（估算） | 见上面 | 见上面 | 选这个：聊天已经在用同一个套餐，不多一家公司 |
| 把 Claude 供应商加回来 | 0，但送的额度本月已用完 | 五种考过，填表提交三种考法都不过 | 0.6 到 1.7 秒 | 放弃：现在就答不了，要等下个周期 |
| 用聊天的 DeepSeek 或 GLM 判断 | 0 | 没考过，把握要靠它自己报 | 没量 | 放弃：聊天模型自报的把握不可靠，考 Claude 时已经碰到 |
| 留在 Vercel | 约 0.7 美元 | 用旧版 Jev 考过 | 约 0.2 到 1.1 秒 | 放弃：Andy 不想用它 |

<a id="decisions"></a>

## 决定

1. **所有判断走同一个公用件，由 OpenCode Go 套餐里的 jev-1.16 答。** 走聊天已经在用的 Magpie，用套餐同一把钥匙。各功能不各接各的。
2. **放行线不变，考得过才开。** 每种用现有的题考 3 遍：不该放行的放行了必须是 0，该放行的不低于这种判断的合格线。考不过的那种不打开，来问你，不悄悄换模型，也不调低放行线。哪种用哪个型号写在配置里。
3. **多有把握，用模型给的概率，不让它自己报。** 把握不够就当没答上来。
4. **没答上来时，各功能照现在的办法走：** 该不该做的多问你一次，存记忆的先不存、每晚再补，其余当作没判断。
5. **看一眼就能答的图用 Haiku 5.5，** 不再用 Vercel 上的看图模型。这一条没有随这次改动；Claude 供应商已经删掉，看图改用谁由看画面的线程另外问你。
6. **考试和生产分开用钥匙。** 考试用单独的钥匙，每次跑都写明最多花多少，到了就停。这次六套题合计最多 0.30 美元。
7. **答不上来要看得见。** 连续三次没答，就在服务器状态里写明原因；每次上线后把生产配置里的判断模型各问一句，有一个不答就报红。
8. **Vercel 的东西全删。** 删掉写死的地址、旧的记忆检索接法、主模型的备用接法、上线模板和测试脚本里的入口，再加一道检查，不许代码里再出现 Vercel 的中转地址。

<a id="implementation"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | 公用件 `packages/runtime-pi/src/pi-judge.ts` 问 Jev，`packages/runtime-pi/test/pi-judge.compat.test.ts`「asks the configured decision model for one of the given choices and takes its probability as the confidence」；2026-12-25 03:18 JST 用运维动作 judge-install 给生产的 Magpie 加了供应商 `jev`，当场问一句答得上来（运行 51642380456） |  |
| 2 | 已做 | 六种都考过，成绩见[考试成绩](#exam)；配置在 `scripts/delivery-mode/instances/andy-production.json`；`packages/platform-node/test/startup-configuration.unit.test.ts`「[ADR-0403] reads which model answers each judgment and rejects a gap, a stranger or a value out of range」；没考过的题不许在生产打开：`test/tooling/judged-prompts.test.mjs`「passes for the real repository」；派给能上网的电脑的任务说明单独一种 taskBrief，12-25 考过后写进配置 |  |
| 3 | 已做 | `packages/runtime-pi/test/pi-judge.compat.test.ts`「REVERSE: never rounds a probability up to a threshold it did not reach」；`packages/runtime-pi/test/pi-judge.compat.test.ts`「REVERSE: refuses an answer whose own probabilities favour another option」 |  |
| 4 | 已做 | `test/integration/judgments.test.ts`「REVERSE: has no answer when either question goes unanswered or the action is too long to send」；`test/integration/judgments.test.ts`「REVERSE: says so when that judgment has no model, and asks nobody」；`test/integration/judgments.test.ts`「REVERSE: says nothing about any of them when the judge is out of reach」 |  |
| 5 | 没做 | Claude 供应商 2026-12-24 已删，看图和“盯着”改用谁由看画面的线程另出方案。Andy 2026-12-28 说看画面先不做，等他说要做再接着做 | 2027-01-31 |
| 6 | 已做 | 单独的钥匙是仓库密钥 `EVAL_OPENCODE_API_KEY`，每次都要写上限、到了就停；它和生产同属一个套餐，月额度是共用的。`test/tooling/eval-budget.test.mjs`「没设上限就不能开跑」；`test/tooling/eval-budget.test.mjs`「运行 50281299206 那样快到上限时，下一次可能超过上限的请求不发，花费不越过上限」 | |
| 7 | 已做 | `test/integration/judgments.test.ts`「show up in the server status after three in a row with the reason, and clear on the next answer」；上线后的检查是 `.github/workflows/eval-after-deploy.yml` 的 judges/after-deploy，`test/tooling/production-ops.test.mjs`「[I-261224-r0w5] REVERSE: fails when a judging model is gone from the gateway」；2026-12-25 真的跑过：加供应商之前连着报红，加了之后转绿（运行 51645516582） |  |
| 8 | 已做 | `test/tooling/no-vercel.test.mjs`「REVERSE: leaves alone recorded results, documents and names that only look alike」；`test/tooling/no-vercel.test.mjs`「keeps this repository free of it」 |  |

<a id="delivery-order"></a>

## 顺序和验收

1. 公用件改问 Jev，六套题考完，考过的写进生产配置。
2. 合并、上线，在生产的 Magpie 里加供应商 `jev`，把每个判断模型各问一句。
3. 读回：一次你明说的事不多问你；一次外来内容里夹带的命令照样拦住。
4. 还没上线的功能（打电话、存记忆核对出处、语音、难的那句多想一档、停下前看一眼）改用同一个公用件，各自的题用 Jev 重考过再合并。

<a id="unknown"></a>

## 还没核实的

- 从东京生产机问 Jev 要多久。2026-12-25 上线后检查那一句很短的题，四次都在 0.6 秒以内；真实的长题还没量，等有真实调用再读。
- OpenCode 没有单独写 Jev 留不留存数据，只有总的一条。
- 半价 2026-12-31 结束以后，每月约多一倍，估算仍不到 1 美元，在套餐每月 10 美元的判断额度内。
- Jev 出新版时会不会悄悄换行为。型号写死成 1.16，换版本要重考。
