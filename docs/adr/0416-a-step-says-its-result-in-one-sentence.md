---
status: active
document_type: adr
decision_status: accepted
approved_version: "9d41fb9c5d96"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrP5iqDk8LitaZ54SAgiP6Fk"
approved_at: "2026-12-28T07:24:27Z"
approved_choice: "同意，照原型改"
implementation: implemented
supersedes: ""
superseded_by: ""
amends: "docs/adr/0385-the-himawari-page-shows-himawari-first-and-every-second-level-page-uses-one-skeleton.md"
date: "2026-12-28"
covers: "clients/apple/Sources/HimawariChat/StepPage.swift, clients/apple/Sources/HimawariChat/TasksView.swift, packages/application/src/services/thread-execution-projection.ts, apps/agent-service/src/production-step-results.ts"
verified_at: 7fb148a959238813cf0a5a83e344b0e6027d6df9
---

# ADR 0416：每一步先用一句话说结果，工具名和原始数据收进原始记录

<a id="ask"></a>

## 要定什么

**步骤页先只说三件事：做了什么、成没成、结果怎样。工具名和原始数据收进最里面一层，一条不删。** 可点原型第 1 版：<https://claude.ai/artifact/9Rc2V5jmKB7dXKA3zeKw8o>。

| 哪一层 | 现在 | 改成 |
| --- | --- | --- |
| 步骤列表 | 只写要做什么和用时 | 加一句结果；没做成的写原因 |
| 点进一步 | 直接列出工具返回的字段，例如 `alarm.list` | 完整的结果、做成没有、用时、截图 |
| 原始记录 | 没有这一层 | 现在详情页的内容原样搬来，再加上工具名 |

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。** Claude 手机版每次用工具只占一行，点开才看细节。这来自一条用户描述：“each tool execution renders as a **single line**, and you tap it to expand the detail”（<https://github.com/anthropics/claude-code/issues/76487>），没有找到官方说明。ChatGPT 的 agent 用旁白：“an on-screen narration provides visibility into exactly what ChatGPT is doing”（<https://openai.com/index/introducing-chatgpt-agent/>），步骤的细节怎么收，没有查到官方说明。

**根因还是表面。** 只把数据折叠起来是表面修补，页面会只剩“做完了”三个字。根因是没有人写过结果：Himawari 只在动手前用 `activity` 写一句要做什么（前提 2），做完后存下来的只有工具返回的数据，页面只好把它摆出来。所以要补上这句结果。

<a id="premises"></a>

## 前提

1. Andy 2026-12-28 的反馈 PDF 第 8 项：“他只关注这件事情是做什么的、做没做成功、结果怎么样”，“不要删数据，只改呈现层级”，验收是“不点开详情也能判断每一步在做什么、成没成、结果是什么；点开后原有数据一条不少”。
2. `packages/prompt-catalog/src/activity.ts` 里 `activity` 的说明：“用回答的语言写一句话告诉用户这一步在做什么”。没有写结果的字段。
3. `clients/apple/Sources/HimawariChat/StepPage.swift` 把 `step.output` 直接交给 `ContentSections`；`thread-execution-projection.ts` 在没有 `activity`、也没登记说法时，拿工具名当标题（`said.text ?? step?.text ?? toolName`）。
4. [ADR 0396](0396-the-main-conversation-keeps-one-model-and-only-self-contained-jobs-pick-their-own.md) 决定 2：“只拿一份材料就能做的活按活选模型”。给任务和文件起标题已经是这种后台活（`apps/agent-service/src/production-file-labels.ts`）。
5. 生产只读查询（Actions 运行 52236979879）：12-25 到 12-27（UTC）每天 151、788、159 步，一轮最多 37 步。
6. 苹果《Human Interface Guidelines》：“Use a disclosure control to hide details until they’re relevant.”（<https://developer.apple.com/design/human-interface-guidelines/disclosure-controls>）

<a id="decisions"></a>

## 决定

1. **步骤列表每行两句：做了什么，结果是什么。** 没做成的一步第二句以“没做成”开头，写原因。分组标题写共几步、几步没做成。用时挪进详情。
2. **点进一步只有结果、做成没有、用时和当时的画面，** 最下面一行是“原始记录”。
3. **“原始记录”放现在详情页的全部内容，一条不少，** 再加上工具名。工具名只在这一层出现；没有说法的一步，标题也由决定 4 的模型写。
4. **结果这句由便宜的小模型照这一步的原始记录写，** 用你的界面语言。按 ADR 0396 登记成“只拿一份材料就能做的活”，不写死模型名。发出去的内容照旧先遮盖密码。不改主对话的提示词和运行过程。
5. **打开步骤页时才写，一轮一起写，写好存下来。** 没打开过的不写。写的时候标题和成没成已经看得到，写好就地补上。
6. **成没成只看程序的记录，不由模型说。** 句子里的数字在原始记录里找不到，就不用这句。写不出来时只写“做完了”或“没做成”，不拿原始数据顶上，下次打开再写。
7. **不加新入口。** 仍从长按回答的“查看步骤”和“任务”进。子任务的步骤用同一套。开发者页不变。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `clients/apple/App/UITests/BackgroundWorkTests.swift`「testARoundSaysWhatEachStepDidAndHowItEndedWithoutOpeningAnyOfThem」；`clients/apple/Tests/HimawariChatTests/StepResultReadingTests.swift`「theHeadingOfARoundSaysHowManyStepsDidNotWork」 |  |
| 2 | 已做 | `clients/apple/App/UITests/BackgroundWorkTests.swift`「testAStepShowsItsResultAndKeepsEverythingElseInTheFullRecord」 |  |
| 3 | 已做 | `clients/apple/App/UITests/BackgroundWorkTests.swift`「testAStepShowsItsResultAndKeepsEverythingElseInTheFullRecord」；`test/integration/step-results.test.ts`「names a step nobody described and never sends the tool's name to the page as its title」 |  |
| 4 | 已做 | `apps/agent-service/test/step-results-model-call.unit.test.ts`「is accounted under its own slot for each batch, and under another when asked again」；真模型考卷 `scripts/evals/step-results-live.eval.ts` |  |
| 5 | 已做 | `test/integration/step-results.test.ts`「writes nothing until a page asks, then writes every finished step of the round once and keeps it」；`clients/apple/Tests/HimawariChatTests/StepResultReadingTests.swift`「whatWasWrittenBeforeIsShownAndOnlyTheMissingStepsAreWritten」 |  |
| 6 | 已做 | `test/integration/step-results.test.ts`「drops a sentence whose number is not in the record or that names the tool, and tries again next time」；`clients/apple/Tests/HimawariChatTests/StepResultReadingTests.swift`「aStepWithoutAResultSaysOnlyWhetherItWasDoneAndNeverNamesTheTool」 |  |
| 7 | 已做 | 入口由 `npm run check:information-architecture` 拦；子任务页和一轮的页面用同一个 `StepTreeRowLink`（`clients/apple/Sources/HimawariChat/BackgroundWorkView.swift`）；开发者页没有改动 |  |

<a id="options"></a>

## 放弃的做法

- 只折叠数据：看不出结果，达不到验收。
- 让主模型每次用完工具多写一句：要改全部工具和提示词，拖慢回答，最后一步也没有下一次可写。
- 按工具写死句子模板：外接应用的工具没有模板，内容一变就说错。
- 每一步做完就写：一天几百步，大多没人看。

<a id="consequences"></a>

## 后果

- 比“只改呈现”多一样：服务器上多一种后台小活，多存一句话。主对话不受影响。关掉它，页面退回只写“做完了”。
- 第一次打开要等这句写出来，要等多久还没测过。编码时用真模型测，并用工具返回内容各不相同的题考它写得对不对。
- [ADR 0385](0385-the-himawari-page-shows-himawari-first-and-every-second-level-page-uses-one-skeleton.md) 决定 11 的“看得懂的”和“原始数据”两档还在，在步骤页里挪到“原始记录”这一层。
