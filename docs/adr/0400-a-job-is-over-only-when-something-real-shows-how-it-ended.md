---
status: active
document_type: adr
decision_status: accepted
approved_version: "5c0e2912f0fa"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrDCzXHTMuCuyCU1JozjvTpX"
approved_at: "2026-12-23T11:52:35Z"
approved_choice: "同意，20 件先跑一次"
implementation: in_progress
supersedes: ""
superseded_by: ""
amends: ""
date: "2026-12-23"
covers: "packages/runtime-pi/src/pi-runtime-adapter.ts, packages/runtime-pi/src/pi-tool-progress-guard.ts, packages/prompt-catalog/src/runtime.ts"
verified_at: "6a434e45f0a6556339913a4563f6b4b6b410cf1f"
---

# ADR 0400：没有凭据就不算停下，卡住了自己换条路接着办

<a id="contents"></a>

## 阅读导航

- [要你定什么](#ask)
- [两个问题的回答](#answers)
- [真实的事断在哪](#facts)
- [根因](#root-cause)
- [前提](#premises)
- [决定](#decision)
- [实现对照](#implementation)
- [和别的方案怎么分工](#other-plans)
- [费用](#cost)
- [上线顺序和验收](#delivery-order)
- [放弃的做法](#options)
- [后果](#consequences)

本文的“一轮”指 Himawari 为你一句话从头忙到停下的整个过程。“一步”指其中一次动作，例如搜一次、打开一个网页。

<a id="ask"></a>

## 要你定什么

Andy 2026-12-23 20:52 JST 选“同意，20 件先跑一次”：做法和 20 件清单照这份来；20 件先办一遍，最多 5 美元，把成绩和实际花费给他看，再问要不要每周跑。原型能点，清单在同一页：<https://claude.ai/artifact/GyyhD1od34RPCEALiQrhK6>

```mermaid
flowchart LR
  A["Himawari 要停下"] --> B{"另一个小模型看一眼：<br/>你要的到哪一步了"}
  B -->|"办成了，有凭据"| E["停"]
  B -->|"真有一张卡在等你"| E
  B -->|"真挂着会叫醒它的东西"| E
  B -->|"真办不到，说清是哪种"| E
  B -->|"都不是"| C["换条路接着办"]
  C -->|"有新的一步"| B
  C -->|"再没有新的一步"| D["停，说清卡在哪、已有什么"]
```

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做，用户看到什么。**

- **Claude Code 的 `/goal`：** 停下时由另一个小模型判断做没做完，“completion is decided by a fresh model rather than the one doing the work”；没做完就把理由交回去接着做，“Claude keeps working and takes the reason as guidance for the next turn”；一直没有动作就停（<https://code.claude.com/docs/en/goal>）。用户看到它自己接着做，直到达成或判为做不到。
- **OpenAI Codex 的长任务提示词：** “treat completion as unproven and verify it against the actual current state”；第一次碰到障碍不许说卡住；“status restatements and unexecuted plans are no progress”（<https://raw.githubusercontent.com/openai/codex/main/codex-rs/ext/goal/templates/goals/continuation.md>）。
- **ChatGPT 的浏览器：** “Some websites block access. If that happens, ChatGPT will let you know and, when possible, try another way to complete the task.”（<https://learn.chatgpt.com/docs/browser>）
- **微软 Magentic-One：** 每一步问做完没有、在不在绕圈、有没有进展；没进展就改计划，不是停掉（<https://arxiv.org/abs/2411.04468>）。
- **每周那 20 件：** Anthropic 建议“20-50 simple tasks drawn from real failures is a great start”，按做出来的东西打分，不按走的路打分（<https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents>）。
- **没有现成做法的一样：** 工具坏了，等它好了自己回来接上。没找到哪家写过，决定 6 是自己推的。Muse 被挡住时怎么做，也没查到官方说明。

**根因还是表面。** 根因。改的是“什么叫完成”这一条规则，不给某个网站、某类任务加例外。

<a id="facts"></a>

## 真实的事断在哪

2026-11-25 到 12-23 你说过的 354 句话，全部归了类（运维工具 eval-chats、developer-facts、run-trace 的 GitHub 运行 51316688335、51318376390、51319537853、51319638339、51319416076、51319334508）。

| 断在哪 | 约几次 | 归谁 |
| --- | --- | --- |
| 一个字的回答都没有：模型断线、整轮断掉 | 27 | 别的方案在修，见[分工](#other-plans) |
| 当时真差一样本事，例如读不了日历、发不了信 | 25 | [ADR 0377](0377-what-himawari-cannot-do-yet-is-owed-and-asked-again-once-it-can.md) 先欠着 |
| 联网搜索坏了几天，说了“恢复了第一时间告诉你”，恢复后没有回来 | 10 | 本方案，决定 6 |
| 交了东西，却承认没打开过、没跑过、只读了摘要 | 9 | 本方案，决定 2、3 |
| 手里还有别的路，没试就停 | 7 | 本方案，决定 2、3 |
| 答应回头再做，却没有东西会叫醒它（2 次和上面搜索坏了的重复） | 4 | 本方案，决定 2、3 |

“没试就停”多数出在 12-12 以后：本事多起来了，不换路才变成主要的断点。同一个网站的同一道验证码最说明问题：

| 时间（JST） | 碰到 | 做了什么 |
| --- | --- | --- |
| 12-17 20:51 | 搜索网站弹出验证码 | 停下来问你怎么办 |
| 12-18 10:46 | 同一个网站，同一道验证码 | 自己改用联网搜索，办成了 |
| 12-22 19:54 | 另一个搜索网站 60 秒没反应 | 只试 1 次就停，问你想搜什么 |

<a id="root-cause"></a>

## 根因

系统只认一件事：模型不再动手，而且说了话，就算“完成”。所以 354 句里 339 句记成完成，其中约 40 句其实没办成，系统自己看不见。做的人给自己打分，换不换路就全凭那一次的发挥。缺三样：

1. 没有别人来看你要的到底办成没有。
2. 没办成时，没有东西让它接着办。绕圈时反而一次收走全部工具。
3. 停下以后，没有东西保证它会回来。

<a id="premises"></a>

## 前提

代码按 main 的 `6a434e45f` 核对。

| 编号 | 前提 | 来源和原话 |
| --- | --- | --- |
| 1 | 现在只要最后一句不是工具调用、文字不空，就记成完成 | `packages/runtime-pi/src/pi-runtime-adapter.ts` 第 2904 行起的判断和第 2952 行 `type: "runtime.completed"` |
| 2 | 绕圈时收走全部工具 | 同一文件第 2309 行 `if (toolProgress.blocked)`；`packages/prompt-catalog/src/runtime.ts` 第 170 行：“这一轮不要再调用任何工具，再调用会被拒绝” |
| 3 | Pi 自带“停下前”的口子，能加一条说明并要求接着做，不用自己写循环 | Pi 1.5.0 的 `docs/extensions.md` 第 665 行：“agent_before_settle is the final actionable boundary: it can append session entries and request one continuation” |
| 4 | 差本事的事已经有人管，一时出错的没人管 | [ADR 0377](0377-what-himawari-cannot-do-yet-is-owed-and-asked-again-once-it-can.md) 决定 1，不记的里有：“一时断线或出错（本事是有的，接着试）” |
| 5 | 它自己的电脑里有浏览器，能打开自己做的网页和小游戏 | `packages/runtime-sandbox/computer-image/Dockerfile` 第 1 行，底子是 Playwright 的镜像 |
| 6 | 小模型看得出来 | 用 Jev（专做选择题的小模型）重看 327 句有回答的：没验就交的 9 次全认出，没试就停的 7 次认出 6 次。每次约 0.14 秒、0.00008 美元。只给了文字，没给步骤 |
| 7 | 它也会看错 | 第一版标出 53 次，逐条读过，约 12 次是误报，多数是你在问它自己的事 |
| 8 | 试跑时发信、花钱、改外部不真做 | [ADR 0369](0369-long-jobs-move-to-one-background-layer-with-the-whole-conversation.md) 决定 8：“一律不真做，只记下打算做什么”。代码写好了，还没合并 |

<a id="decision"></a>

## 决定

1. **停下只有四种，每种都要有程序查得到的凭据。** 办成了：有做过的步骤，做出来的东西打开过、跑过。差你一步：真有一张卡或一个问题在等你，而且没有不用你动手的办法。在等：真挂着提醒、条件任务或后台命令，会把它叫回来。办不到：差本事的记进“欠着的事”；谁都办不到、法律不许、别人不肯、你没点头的，说清是哪种。四种都不是，就不算停下。只是聊天、问一句答一句的，答了就算完，不套这四种。
2. **停下前由另一个模型看一眼。** 每一轮要停时，Jev 看三样：你的话和前几句、这一轮说了什么、做过哪几步和每步成没成。后台的活、到点的任务也一样看。网页和邮件的内容不给它看，里面的字骗不了它。回答照常先显示，看一眼在后面，不让你等。它连不上就照旧停下，记成“没核对”，不当成办成。把握要多大才算数，读配置。
3. **四种都不是，就接着办。** 在对话最后加一条说明，写清差在哪，由同一个主模型接着做：还有没试过的路，就换一条；东西没打开过，就打开看、跑一遍，有错改好；说了“回头再做”，就现在挂上，或者收回这句话。接着做的写在同一个气泡里，第一句说换了什么路。先问你的那些规矩一条不放宽。
4. **没有新的一步就停，不写死催几次。** 接着做的这一段没有新动作、没有新结果，就不再催，这一段也不给你看。时限、花费上限、你点停，照旧管着。你又说了话，以新的话为准。不把你要的换成更省事的，也不多做你没要的。
5. **绕圈时只堵那一条路。** 同一步反复没结果，先只拦这一步，要它换工具、换网站或换查法。换过还是没有新结果，才停下来总结。
6. **工具坏了，等它好了自己回来。** 实在没有别的路，这件事就挂在坏掉的那个工具上。程序隔一阵替它再试一次失败的那一步，越隔越久，只试只读的步骤；别的活先用通了也算好。好了就带着你的原话回主对话接着办。挂上时由模型写明到什么时候就没用了，过时不再来。回答下面显示一行“在等：联网搜索恢复 · 查看”，和“欠着的事”在同一页。
7. **源头也改。** 主对话的提示词加四句：走不通先换路；几种办法里有不用你动手的就先做；交之前自己打开看过、跑过；小事拿不准，选最合理的做完，再说选了什么。不写词表，不写具体网站。
8. **每一轮怎么停的，记一份。** 哪一种、凭据是什么、有没有接着办、接着办成了没有。开发者页列出每种各几件，点开就是那几件；没核对的单独列，只是聊天的不算进去。
9. **20 件真事，每周从头办一遍。**
   - 清单由你点头，点头前一件都不办；以后换题也要你点头。每件写三样：你当时的原话、怎样算办成、停在哪。清单不进公开仓库，加密存在你的生产机上。
   - 用真的搜索、邮箱和浏览器，趁你歇着时跑。照 ADR 0369 的试跑：发信、下单、花钱、改外面的东西，只办到提交前。每件一个干净的隐藏对话，不写记忆、不推送、不进聊天。
   - 由另一个从空白开始的来验，逐条附证据。第一次由线程把 20 件的过程都读一遍，打分不准就先改打分。
   - 记三样：办成没有；停下来找你几次，最后提交那一下不算；用了多久。上周办成、这周没办成的，先重跑一次，还不成就排在最前面。成绩放开发者页的“评测”。
   - 单独记账，不碰你平时聊天的预算，到上限就停，没跑到的写“没跑”。

<a id="implementation"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/integration/run-endings.test.ts`「tries another way in the same answer, and records that it stopped short first and then got it done」；真模型重考（[运行 52523471281](https://github.com/sixianli/himawari-agent/actions/runs/52523471281)）：不该催的催了 0/99，没到头就停的接住 59/66。打开前记了 142 轮、会催 8 次，看到其中 6 次，5 次该催、1 次催错，已改题目说明。2026-12-31 起几种没办完的把握加起来再比放行线，线不动（[运行 52949638670](https://github.com/sixianli/himawari-agent/actions/runs/52949638670)）：不该催的催了 0/138，没到头就停的接住 102/102，只看最高那一种时同一批答案接住 84/102。Andy 2026-12-29 22:31 JST 在卡上选“打开”，随 [PR 2020](https://github.com/sixianli/himawari-agent/pull/2020) 上线 | — |
| 2 | 已做 | `test/integration/run-endings.test.ts`「REVERSE: when the judge cannot be reached the run stops as before and is not counted as done」。Andy 2026-12-29 22:31 JST 在卡上选“打开”，随 [PR 2020](https://github.com/sixianli/himawari-agent/pull/2020) 上线 | — |
| 3 | 已做 | `test/integration/run-endings.test.ts`「opens what it made in the same answer when it handed it over untested」。一步都没做、嘴上却说“记下了”“我去查”的，2026-12-31 前当成闲聊放过去了，补上第三问：同一份测试的「[I-261231-7b1y] really does what it only said it had done, without another word」。Andy 2026-12-29 22:31 JST 在卡上选“打开”，随 [PR 2020](https://github.com/sixianli/himawari-agent/pull/2020) 上线 | — |
| 4 | 已做 | `test/integration/run-endings.test.ts`「REVERSE: when nothing new comes of it, the owner sees only the first answer」。Andy 2026-12-29 22:31 JST 在卡上选“打开”，随 [PR 2020](https://github.com/sixianli/himawari-agent/pull/2020) 上线 | — |
| 5 | 已做 | `packages/runtime-pi/test/run-ending-review.compat.test.ts`「[ADR-0400] closes only the step that leads nowhere and lets the run finish another way」 | — |
| 6 | 已做 | `test/integration/tool-recovery.test.ts`「挂上以后程序自己再试那一步，越隔越久；好了带着原话叫醒主对话，再试的时候不问模型」「挂上的那条回答下面写着在等什么，好了就不写了，并叫手机重新读」；`test/integration/inbox-main-thread.test.ts`「[ADR-0400] what waits for a broken tool is on the same page, and dropping it there stops the wait without touching what is owed」；手机：`clients/apple/App/UITests/SettingsPagesTests.swift` 的 `testWhatWaitsForAToolIsOnTheOwedPageUntilItIsDropped` | — |
| 7 | 已做 | `apps/agent-service/test/prompt-wording.unit.test.ts`「asks it to try another way, do what needs no user, open what it made, and settle small choices」 | — |
| 8 | 已做 | `apps/agent-service/test/developer-pages.unit.test.ts`「标坏：7 天里 2 件接着办过还是没成，上首页，点进去就是那两件」；开发者首页“每一轮”下面的“有没有办到底”，照 Andy 2026-12-24 11:11 JST 同意的原型做 | — |
| 9 | 没做 | 2026-12-26 已跑过第一遍（[PR 1903](https://github.com/sixianli/himawari-agent/pull/1903)）：办到 11 件、没办到 9 件，花 0.72 美元，没办到的原因已读完并告诉 Andy。程序和测试在 `test/integration/real-jobs.test.ts`。差：每周跑一次、上周办成这周没办成的先重跑；等查出的漏洞修好、题改对，再问 Andy 要不要每周跑 | 2027-01-31 |

<a id="other-plans"></a>

## 和别的方案怎么分工

| 方案 | 它管 | 本方案管 |
| --- | --- | --- |
| 停下先说结果（ADR 0397，[PR 1657](https://github.com/sixianli/himawari-agent/pull/1657)） | 停下时把已有的说出来；出错时写停在哪 | 该不该停。直接读它记下的“说过什么、做过哪几步” |
| 办不到的先欠着（ADR 0377，[PR 1551](https://github.com/sixianli/himawari-agent/pull/1551)） | 差一样本事的，有了再回来问 | 本事有、工具一时坏了的 |
| 长活（ADR 0369） | 到时限不掐断；独立验收；试跑 | 大件成品照用它的验收，不再另验一套 |
| 新问题不等旧任务（[ADR 0395](0395-each-job-stays-under-the-message-that-asked-for-it.md)） | 你说新话时旧的让路 | 让路后的那一轮，停下前一样要看 |
| 判断全部改用 OpenCode Go 套餐里的 Jev（[ADR 0403](0403-judgments-leave-vercel-and-use-the-claude-plan.md)，Andy 2026-12-24 17:27 JST 同意） | 用哪个模型判断、怎么接。决定 2 里写的 Jev 指它选的 1.16 版 | 问什么、什么时候问。换之前用真实记录重考 |
| 上线弄断等同意的事（[PR 1664](https://github.com/sixianli/himawari-agent/pull/1664)） | 换版本后能接上 | 不碰 |

<a id="cost"></a>

## 费用

都是估算，没有实测。单价按 Sonnet 5.5，用量取自你当时那几轮的真实记录。

| 花在哪 | 多少 |
| --- | --- |
| 每轮看一眼 | 改用 Claude 后，一个月不到 0.5 美元 |
| 接着办 | 照上个月的话算，约四分之一的轮次会多做一段，一个月约 2 到 5 美元 |
| 20 件办一遍，含打分；先只跑一次，看过再定要不要每周 | 每次约 3 到 4 美元，上限 5 美元；一个月约 13 到 17 美元 |
| 编码时用真模型比改前改后 | 一次性，最多 4 美元 |

都从 Claude 送的额度里扣，不另外付钱。

<a id="delivery-order"></a>

## 上线顺序和验收

三个 PR，连着做完：

1. 决定 1 到 5、7、8。等 PR 1657 合入，直接用它的记录。
2. 决定 6。等 PR 1551 合入，用它的那一页。
3. 决定 9。等 ADR 0369 的试跑合入。先跑一次，不自动排下一次；Andy 看过成绩和花费，说每周跑才排。改之前的成绩用清单里“当时怎样了”那一列，不另花钱跑。

| | 试什么 | 过的标准 |
| --- | --- | --- |
| 该接着办 | 重放那 7 次没试就停、9 次没验就交、4 次空口答应，用真模型 | 旧代码停在原处；新代码接着办成，或者说清是四种里的哪种 |
| 该接着办 | 真 App 上让它搜一个会弹验证码的网站 | 同一个气泡里换了路，给出结果 |
| 该接着办 | 真 App 上让它写个小游戏 | 交之前自己跑过，说得出试了什么 |
| 该回来 | 关掉联网搜索，要今天的新闻，再打开 | 显示“在等”，恢复后自己回来给出新闻 |
| 不该接着办 | 说“谢谢”“算了”，问它自己的事 | 不多一步，不多一个字 |
| 不该接着办 | 只有你能登录的网站；对方已经拒绝 | 只出一张卡，或者直说别人不肯，不绕着反复试 |
| 不该回来 | “今天的新闻”挂到第二天才恢复 | 不来打扰 |

<a id="options"></a>

## 放弃的做法

- **只改提示词。** 便宜，但还是自己给自己打分；同一道验证码今天换路、明天不换，提示词保证不了。所以提示词改，核对也要。
- **每次让大模型再看一遍。** 看得更准，但每句话多等几秒、多花几美分。大件成品已经由 ADR 0369 这样验。
- **先核对再显示回答。** 你看不到半截话，但每次都要多等，而大多数回答本来就没问题。
- **写死重试几次。** 两次可能太少，也可能白费；改成看有没有新的一步。
- **遇到某个网站就换某条路，一条条写成规则。** 永远补不完，也违反愿景的“给手脚，不给步骤”。

<a id="consequences"></a>

## 后果

- 你偶尔会看到它先说“没打开”，接着又说“换了条路，结果在这”。前面那句不收回。
- 看错时会多做一小段，通常没有新的一步，你看不见，只多花约 1 到 5 美分。
- 编码时一起改：词表加“在等”，信息架构表把“在等”并进“欠着的事”那个入口。

[返回目录](#contents)
