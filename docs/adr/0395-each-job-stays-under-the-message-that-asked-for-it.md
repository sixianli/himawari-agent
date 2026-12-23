---
status: active
document_type: adr
decision_status: proposed
supersedes: ""
superseded_by: ""
amends: "docs/adr/0369-long-jobs-move-to-one-background-layer-with-the-whole-conversation.md"
date: "2026-12-23"
covers: ""
verified_at: "b7dffbeefac7eef8dad1bf19f7e62009c82077e6"
---

# ADR 0395：每件事的进度只跟着你那句话，新问题不等旧任务

<a id="contents"></a>

## 阅读导航

- [要你定什么](#ask)
- [两个问题的回答](#answers)
- [发生了什么](#facts)
- [根因：为什么修过几次还会再出现](#root-cause)
- [前提](#premises)
- [决定](#decision)
- [会删掉的旧代码](#removed)
- [和别的线程怎么分工](#other-threads)
- [上线顺序和验收](#delivery-order)
- [费用](#cost)
- [放弃的做法](#options)
- [后果](#consequences)

本文的“一轮”指 Himawari 为你一句话从头忙到答完的整个过程。“一步”指其中一次动作，例如打开一个网页。“让路”指旧的一轮转到后台接着做，不挡你的新问题。

<a id="ask"></a>

## 要你定什么

照这个原型改吗？原型能点，六种情形都在里面：<https://claude.ai/artifact/C53UFCyeuhqTMRTQChGGjQ>

```mermaid
flowchart LR
  A["你说一句话"] --> B["这句话下面一行进度"]
  B --> C["答案"]
  D["你又说一句"] --> E["马上开始"]
  D -.->|"旧的还没完"| F["旧的让到后台，<br/>留在自己那句话下面"]
  F -->|"做完"| G["结果作为新消息，<br/>带着你当时那句话"]
```

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做，用户看到什么。**

- Claude Code：还没开始处理的话显示成灰色，“so you can tell which messages Claude hasn't started on yet”；手上的活可以转后台，“that work moves to the background and keeps running, and Claude reads your messages in the same turn”（<https://code.claude.com/docs/en/interactive-mode>）。后台那件要你同意时，“surfaces the prompt in your main session and names the subagent that is asking”（<https://code.claude.com/docs/en/sub-agents>）。
- OpenAI 的开发文档：后台的活带编号，“Save `delegation.id` so you can match updates to that request”；“Live speech and delegated work continue independently”（<https://developers.openai.com/api/docs/guides/live-delegation>）。
- Muse：一个长对话里能连着交代几件事；正在做什么显示在头像下面，点开看记录（<https://muse.ai/blog/how-we-designed-muse>）。
- ChatGPT 和 Claude 的手机 App 遇到同样情况怎么显示，没有找到官方说明。

**根因还是表面。** 根因。App 里“没做完就放到最底下”这条规则、服务器上“一次只放一轮”这条规则，都整个换掉，不再给它们加例外。

<a id="facts"></a>

## 发生了什么

生产记录，2026-12-23，JST（运维工具 run-trace 的 GitHub 运行 51271380804、run-timeline 的 51271386025）：

| 时间 | 发生的事 |
| --- | --- |
| 14:22:17 | 你让它用 Mac 的 Chrome 依次试五个网站 |
| 14:26:01 到 14:31:01 | 打开 yodobashi.com 等满 5 分钟，失败 |
| 14:31:04 | 再开一次，停下等你同意 |
| 15:57:26 | 你点了同意，旧任务接着做 |
| 15:58:48 | 你问“有什么新邮件吗？” |
| 16:02:31 | 旧任务又停下等你同意，邮件这句才开始 |
| 16:02:39 | 邮件答完 |

邮件这句干等了 3 分 43 秒，真正回答只用了 8 秒。等的时候屏幕写“在准备”。旧任务的两行挂在它下面，走着的 1:36:38 是从 14:22 算起的，其中约 1 小时 26 分在等你点同意，手上那一步当时只跑了约 1 分半。

<a id="root-cause"></a>

## 根因：为什么修过几次还会再出现

三条规则从一开始就错了：

1. **位置看“做没做完”。** App 把没做完的轮一律接到聊天最底下，不看它属于哪句话。
2. **时间看“整轮从什么时候开始”。** 等你的时间、已经做完的步骤都算进去。
3. **一次只放一轮。** 旧的停下等你时会让开，你一点同意又变回“正在做”，后面的新问题重新被挡住。

以前每次只补了其中一种情况：

| 日期 | 你看到的 | 当时怎么修 | 留下了什么 |
| --- | --- | --- | --- |
| 11-26（提交 `7d0ffcd52`） | 上一轮的字出现在新问题下面 | 换轮时清掉旧字 | 正在写的字仍按“一个对话一份”存 |
| 11-28（提交 `5fff6314c`） | 没做成的一轮挂在底下 | 没做成、停了的改挂到自己那句话 | 还在做的、等你的仍在最底下 |
| 11-30（I-261130-nmu3） | 后台那轮的想法钉在最底下 | 后台那轮的字不发给 App | “没做完就放最底下”没动 |
| 12-09（PR 1119） | 等你同意时整个对话卡住 | 等同意的不再挡路 | 一恢复又挡 |
| 12-23（PR 1648） | 后台命令没跑完时新问题在等 | 只剩后台命令的不再挡路 | 又多一种例外 |

<a id="premises"></a>

## 前提

以下按 main 的 `b7dffbeef` 核对。

| 编号 | 前提 | 来源和原话 |
| --- | --- | --- |
| 1 | 没做完的轮一律接到最底下 | `clients/apple/Sources/HimawariCore/Execution.swift` 第 443 行：`for run in runs where !shown.contains(run.runId) && !ProcessLine.terminalRunStatuses.contains(run.status)` |
| 2 | 时间从整轮最早的记录算 | 同一文件第 255 行 `startedAt`：`records.map(\.occurredAt).min()`；`clients/apple/Sources/HimawariChat/ChatRows.swift` 第 249 行用它 |
| 3 | 等同意的让路，恢复后又挡 | `packages/persistence-sqlite/src/sqlite-run-dispatch-operations.ts` 第 301 行，挡路的状态是 `'accepted', 'building_context', 'running', 'reconciling_external_result'`，没有等同意 |
| 4 | 中间隔着一句已经答完的，新话插不进旧的一轮，只能另开一轮去排队 | `packages/persistence-sqlite/src/sqlite-thread-operations.ts` 第 1629 行：`.some(({ runId: middle }) => !joined.has(middle))` |
| 5 | 两轮同时做，不会写乱同一段历史 | `packages/persistence-sqlite/src/sqlite-run-payload-artifact-operations.ts` 第 399 行：`Conversation segment belongs to another Run`，写别的轮那一段会被拒绝。12-23 14:24 那轮就是在旧任务等你时另开的，正常答完 |
| 6 | 旧任务晚做完时，它的结果可能不进后面的对话 | `packages/application/src/services/context-projection-service.ts` 第 378 行：`if (message.runId && coveredRunIds.includes(message.runId)) continue;`。会丢的顺序：旧的在做，新的一轮开始，旧的答完，新的才答完，再下一轮就看不到旧的结果。本线程和长活线程各自读代码得出，没有跑过；编码第一步先写测试证实 |
| 7 | 等同意时会让出电脑，恢复后不会 | `packages/persistence-sqlite/src/sqlite-execution-environment-operations.ts` 第 544 行只列了 `awaiting_approval`；抢不到时等着：`packages/application/src/services/worker-delegation-service.ts` 第 343 行 `"WORKSPACE_QUEUED", "WORKSPACE_OCCUPIED"`。实际会等多久，未核实，编码时量 |
| 8 | 同时最多 3 轮，留 1 个给你的新问题 | `scripts/delivery-mode/packet-template/maintenance/production-shape-config-template.json` 第 124、125 行 `"totalRuns": 3`、`"foregroundReserved": 1`。生产当前值未核实 |
| 9 | 没做成的只有最新一句能再试 | `clients/apple/Sources/HimawariCore/Execution.swift` 第 451 行：`guard let question = messages.last(where: { $0.role == .owner }), question.runId == runId` |
| 10 | 头像下的“后台在办”和它点开的一页已经有了，只列子任务 | `clients/apple/Sources/HimawariChat/BackgroundWorkView.swift` 的 `BackgroundWorkCapsule` |
| 11 | 你同意过的规矩：进度只占一行，在原处换，不往下堆 | [界面设计规范](../ui-ux-design-guide.md)第 57 条：“换了一件事就在原地换，不往下堆” |
| 12 | 首字目标：一半 5 秒内，九成 8 秒内 | ADR 0390（[PR 1585](https://github.com/sixianli/himawari-agent/pull/1585)）：“一半的回答在 5 秒内、九成在 8 秒内见到第一个字” |

<a id="decision"></a>

## 决定

1. **每件事认一句话，由服务器说。** 每一轮、它分出的子任务、它后来交回的结果，服务器都写明是为你哪句话做的；几句话合成一轮时，认最后一句。App 不自己猜。不是你说的话引起的活（邮件、到点的提醒）没有这句话，就不在聊天里画进度，只在它真开口时出那条消息。
2. **一句话下面只有一行，只有六种样子。** 在排队、在做、在等你同意（下面带同意卡）、没做成（写明原因）、停了、做完了。App 里不再有“最底下的进度”这种东西：进度是那句话的一部分，没有那句话就画不出来。六种由服务器算好，手机和 Mac 照画。
3. **只有“在做”有时间，算的是手上这一步。** 满 10 秒才出现，换一步从头算。另外五种的数据里没有开始时间，所以走不了秒。同一步失败后再来，在同一行写“再试一次”，前几次点进去看。
4. **你一说新的，旧的就让路。** 旧的一轮只要停下等过你，或者你说新话时它手上这一步 3 秒内做不完，就转到后台，自己接着做完，从此不挡后面的话，也不再变回来。3 秒读配置。手上这一步很快做完，或者它正在写回答，照旧把你的话接进同一轮。
5. **旧的和新的互相知道。** 新的一轮看得到旧那件做到哪、是不是在等你，并且写明“还在做，别重做”。你说的是在改旧那件（例如“改成下周”），它把话带过去；带的话先存下来再送，服务重启也不丢。两件都要用电脑时，旧的做完手上这条命令就让出来。
6. **旧任务的结果带着你当时那句话回来。** 作为新消息出现在最下面，上面引用原话，点它跳回去；原处写“做完了 · 看结果”。后面每一轮都看得到这个结果。
7. **等你点头的不会被埋住。** 头像下面写“1 件等你同意”，点开“后台在办”，每件用你的原话作标题，当场能同意、不用、停掉，点标题跳回原处。和现在的“后台在办”是同一页，子任务归到它那句话名下。输入框上的停止按钮只停最新那句。
8. **没做成的随时能在原处再试。** 不用你重打，也不多发一条一样的话。
9. **以后不等你来发现。** 生产上任何一句话因为别的活多等了 8 秒以上，自动记成事故。

<a id="removed"></a>

## 会删掉的旧代码

| 在哪 | 删什么 | 换成 |
| --- | --- | --- |
| `Execution.swift` 的 `TranscriptLayout.entries` | 把没做完的轮接到最底下的循环，没做成、停了的单独分支 | 进度跟着那句话一起画 |
| `Execution.swift` 的 `ProcessLine` | `startedAt`，从步骤记录推状态的那段，上一步没成时多出来的那一行 | 服务器给的一种样子 |
| `ChatStore.swift` | 正在写的字“一个对话一份”，取最后一轮的 `latestProcessLine` | 每一轮各存各的 |
| `ChatRows.swift` 的 `approvalSpots` | 找不到位置就放最底下 | 跟着那句话 |
| `sqlite-run-dispatch-operations.ts` 两处、`sqlite-thread-operations.ts` 的 `foldOwnerRuns` | 等同意、只剩后台命令、中间隔着一轮，三处各写一遍的例外 | 一个“已让到后台”的标记 |

<a id="other-threads"></a>

## 和别的线程怎么分工

- **长活转后台（ADR 0369）。** 它的决定 4 第 3 点原定“你又说话时程序转后台”，用分身接着做；改成原来那一轮自己接着做，不断、不多花钱，由本方案做。第 2 点（满约 2 分钟程序转）也就不需要了：只有你说话时才要让路。它当初放弃“让主对话同时跑两轮”的理由是“两轮会往同一段历史里写”，前提 5 说明现在不会。那条线程 2026-12-23 16:13 JST 核对后赞成。第 1 点和分身照旧归它，等它的对比结果。
- **共用的浏览器（ADR 0392）。** 那一行的文字和右边那段说明由它改；Mac 的 Chrome 打开网页没有时限也归它。本方案接在它合入之后。
- **Mac App 重做（ADR 0394）。** Mac 和 iPhone 共用同一份聊天（[PR 1647](https://github.com/sixianli/himawari-agent/pull/1647)），改一次两边都有。

<a id="delivery-order"></a>

## 上线顺序和验收

四步都属于这次，连着做完，每步一个 PR：

1. **新问题不再被挡。** 决定 4，和前提 6 的丢结果。
2. **服务器写明每件事是为哪句话、是六种里的哪一种。** 决定 1。
3. **iPhone 和 Mac 换成新画法，删掉旧代码。** 决定 2、3、6、7。
4. **话能带给旧任务，原处再试，自动记事故。** 决定 5、8、9。

自动检查：把 12-23 那一串真实顺序（等同意、中间答完一句、点同意、又问一句）照样放一遍，旧代码上必须失败；再用随机排出来的几百种顺序检查，进度行永远紧跟自己那句话。

在你 iPhone 上验收：

| | 试什么 | 过的标准 |
| --- | --- | --- |
| 该成 | 让它办一件要几分钟的事，中途问邮件 | 邮件 8 秒内开始回答，旧任务留在原处接着走 |
| 该成 | 旧任务等你同意时问别的，再从头像下点同意 | 做完后结果带着原话回来 |
| 该成 | 旧任务做到一半说“改成下周” | 旧那件照改，不重做 |
| 不该动 | 只问一句天气 | 头像下没有小条，没有引用，和现在一样 |
| 不该动 | 停在等你同意，放着不管 | 不走秒，不写“在做” |

<a id="cost"></a>

## 费用

开发期用真模型验决定 5，估计 1 美元以内，用已定的评测密钥。平时你在旧任务做到一半时插一句话，会多一次模型调用，按 ADR 0369 的估算约 1 到 3 美分；主模型走套餐时不另付钱。

<a id="options"></a>

## 放弃的做法

- **只改 App，把那一行挪到旧问题下面。** 看着对了，邮件还是要干等 3 分 43 秒。
- **恢复后仍排队，只把“在准备”改成“在排队”。** 说了实话，但没解决。
- **让新话一律插进旧的一轮。** 要等手上这一步做完才看得到，这一步最长 5 分钟。
- **每次让路都开一个分身。** 要停下手上的活、重新带一遍上下文，而原来那一轮本来就能接着做。
- **把等你同意的卡搬到聊天最底下。** 又回到“旧的挤在新问题下面”；从头像下点开就能同意，不用往回翻。

<a id="consequences"></a>

## 后果

- 两件事可能同时答，最下面会先后出现两条回答；晚到的那条带引用，看得出在答哪句。
- 两轮同时做时，新的一轮只看得到旧那件开始让路之前的过程和之后的结果，看不到中间每一步；要细节时用现有的查看工具取。
- [ADR 0369](0369-long-jobs-move-to-one-background-layer-with-the-whole-conversation.md) 的决定 4 要由那边出新版本；[ADR 0285 的规格](../execution/specs/2026-11-24-main-thread-subthreads-inbox-design.md#steps)里你的话怎么进正在答的那一轮，编码时一起改。

[↑ 回到阅读导航](#contents)
