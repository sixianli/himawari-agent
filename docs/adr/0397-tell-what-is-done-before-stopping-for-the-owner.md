---
status: active
document_type: adr
decision_status: accepted
approved_version: "bcf27cd2a834"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrJCKSZpRnna3zCCa6nDSTmq"
approved_at: "2026-12-23T08:53:16Z"
approved_choice: "同意，照原型改"
supersedes: ""
superseded_by: ""
amends: ""
date: "2026-12-23"
covers: "packages/application/src/services/run-account.ts, packages/application/src/services/run-ending-words.ts, packages/application/src/services/action-policy-service.ts, apps/agent-service/src/production-untold-results.ts, apps/agent-service/src/production-browser-tools.ts, scripts/check-stops-tell-first.mjs"
verified_at: "776cecbc7ae70bf09b7f21771f6edecbd4df4380"
---

# ADR 0397：停下来等你、或者出错停了，都先把已经有的结果说出来

<a id="contents"></a>

## 阅读导航

- [要你定什么](#ask)
- [两个问题的回答](#answers)
- [发生了什么](#facts)
- [根因](#root-cause)
- [前提](#premises)
- [决定](#decision)
- [实现对照](#implementation)
- [验收和费用](#acceptance)
- [放弃的做法](#options)
- [后果](#consequences)

本文的“一轮”指 Himawari 为你一句话从头忙到答完的整个过程；“工具”指模型在途中能调用的动作，例如打开网页、发邮件。

<a id="ask"></a>

## 要你定什么

照这个原型改吗？能点：<https://claude.ai/artifact/Qc2H6dFS6tqXCBDbAVwAu9>

```mermaid
flowchart LR
  A["做完几步"] --> B{"下一步要<br/>停下等你？"}
  B -->|"有结果还没说"| C["先说结果，<br/>再弹同意卡"]
  B -->|"没有新结果"| D["直接弹卡"]
  C --> E["你点同意，接着做"]
  D --> E
  E --> F["最后的回答里，<br/>说过的话都在"]
  E -->|"中途出错"| G["说过的话留着，<br/>写明停在哪一步"]
```

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做，用户看到什么。**

- Claude 的官方写法：删掉让模型憋到最后才说的提示词，“Remove any instruction that holds updates back, such as ‘hold all findings for the final response.’”（<https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-5#user-facing-progress-updates>）；中途要让用户看到准确的话，“give it a tool that sends the user a message”（<https://platform.claude.com/docs/en/build-with-claude/thinking/progress-updates/reference>）。
- ChatGPT 的代理模式在重要动作前停下来请用户确认（<https://help.openai.com/en/articles/11752874-chatgpt-agent>）。
- 两家的手机 App 停下时会不会先显示已有结果，没有找到官方说明。

**根因还是表面。** 根因。不是给浏览器加一句提示，而是所有停下等人的地方走同一道关；说过的话只存一份，停下、出错、做完都从这一份读。

<a id="facts"></a>

## 发生了什么

生产记录，2026-12-23，JST（运维工具 run-trace 导出的那一轮）：

| 时间 | 发生的事 |
| --- | --- |
| 14:22:17 | 你让它依次试五个网站，最后逐个说结果 |
| 14:25:04 | JAL 能打开 |
| 14:25:27 | Uniqlo 拒绝访问 |
| 14:25:50 | JR 东日本能打开 |
| 14:26:01 到 14:31:01 | 第四个网站等满 5 分钟，没打开 |
| 14:31:04 | 停下，等你第五次同意 |
| 15:57:26 到 16:02:27 | 你点了同意，第四个网站又等满 5 分钟，还是没打开 |
| 16:02:31 | 又停下，等你第六次同意 |
| 16:24:09 | 你点了同意，随即出错停了（错误码 `PI_RUNTIME_ERROR`） |

从头到尾两个小时，这一轮没有存下一句给你的话：前三个网站的结果没说，出错停了也没说。按现在的代码，App 上只会有一行小字“没做成：服务器内部出错”；你当时屏幕上是不是这样，没有核实。出错的原因是上线换了版本以后接不上，由[另一条线程](https://claude.ai/code/project/chan_01EE1hey9cboYNfwFnBv5dgr?thread=cmsg_01EE1hey9cboYNfwFnBv5dgrBnh5jMbt2zF6a6fgA3EukK)修；本文管的是出错以后怎么告诉你。

停下之前的那几步里，模型的输出只有工具调用（有几步前面带一小段内部思考），没有写过给你看的字，所以不是“写了没显示”。

按这个顺序在真服务器上重放（假模型、测试库），复现了三件：

1. 模型不说话就停下，什么都看不到。
2. 模型每次停下前都说了，关掉 App 再打开，只剩最后一段。
3. 点同意接着做完，最后的回答里只有最后一次停下以后说的话，更早的永久没了。

<a id="root-cause"></a>

## 根因

1. **我们叫它别说。** 主对话的提示词写着每一步不用报告；你又说了“最后逐个告诉我”。程序也没有任何地方看“停下之前，还有没有没说的结果”。
2. **一停下就没有机会再说。** 等同意时这一轮整个停住，点同意之前模型不会再被调用。
3. **说过的话没有存成一份。** 正在写的字只在服务器内存里，每一轮只留最后一段；每次停下再接着做，拼最后回答的那份清单又从空的开始。
4. **出错时没有人负责告诉你。** 一轮出错，正在写的字跟着丢掉，只有“一直重复同一步”这一种错会留下；之后也没有哪一处把已有的结果交给你。

<a id="premises"></a>

## 前提

按 main 的 `776cecbc7` 核对。

| 编号 | 前提 | 来源和原话 |
| --- | --- | --- |
| 1 | 提示词叫它不用逐步报告 | `packages/prompt-catalog/src/chat.ts` 的 `CHAT_SPEAK_BEFORE_TOOLS`（当时叫另一个名字）：“后面每一步也不用逐条报告”。[PR 1585](https://github.com/sixianli/himawari-agent/pull/1585)（ADR 0390，还没合）改写后仍是“只说这一句，后面每一步不用逐条报告” |
| 2 | 所有要等你点头、接手、登录的动作，最后都走同一处发卡 | `packages/application/src/services/action-policy-service.ts` 第 556 行：`const stored = await this.dependencies.store.createApproval(request);`；让整轮停下的只有 `packages/runtime-pi/src/pi-runtime-adapter.ts` 第 3294 行：`if (result.outcome === "awaiting_approval") {` |
| 3 | 重新打开 App 只补发最后一段 | `packages/application/src/services/execution-live-feed.ts` 的 `#texts` 按一轮存一条；`packages/application/src/services/product-thread-gateway-adapter.ts` 第 777 行：`for (const current of live?.current(threadId) ?? [])` |
| 4 | 最后的回答每次接着做都从空的拼起 | `packages/runtime-pi/src/pi-runtime-adapter.ts` 第 1929 行：`const answeredTexts: string[] = [];`，第 2909 行：`const text = answeredTexts.join("\n\n");` |
| 5 | 模型写的每条消息都已存进这一轮的历史，停下、重启都在 | 同一文件：停下时把历史存好才算停住（`packages/runtime-pi/src/pi-tool-batch-continuation.ts` 的 `capturePiToolBatch`：`if (history.length !== messages.length) throw new Error("PI_CONTINUATION_HISTORY_BEHIND");`） |
| 6 | 我们用的模型，调工具之间的话超过一两句就不算普通文字，默认是空的 | Anthropic 参考页：“On Claude Opus 5.6, Claude Sonnet 5.6, and Claude Sonnet 5.5, notes longer than a sentence or two are progress updates, and shorter remarks stay `text`.” 12-23 那一轮用的是 Sonnet 5.5 |
| 7 | 出错时只有一种情形会留下已经写出的字 | `packages/runtime-pi/src/pi-runtime-adapter.ts`：`errorCode: "PI_TOOL_LOOP_DETECTED"` 那一支带 `stoppedAnswerRef`；其余走 `runtimeFailure`，只有错误码：`return { type: "runtime.failed", runId: request.runId, errorCode, occurredAt: now };` |
| 8 | 子任务停下等同意时，主对话只收到“在等同意”，没有它已有的结果 | `packages/prompt-catalog/src/subthreads.ts` 的 `SUBTHREAD_APPROVAL_WAITING`：“它要做的一件事在等用户同意，同意卡片已经直接给用户看了” |

<a id="decision"></a>

## 决定

1. **停下等你之前，先说已经有的结果。** 成的、没成的都说，再说接下来要你做什么。凡是停下等你的都算：同意卡、接手网页、登录、Face ID，不只浏览器。
2. **两道保证。** 提示词要求它在要你点头的那一步之前先说。程序在真正发卡那一处再看一遍：上次开口以后又有步骤做完、却还没说的，卡先不发，把这件事告诉模型，让它说完再发起同一步。只提醒一次；提醒后还是不说，卡照样发，不因此多等。
3. **说这句话用一个专门的工具，话由模型自己写。** 前提 6 说明，直接写在工具调用之间的长一点的话可能到不了你眼前；工具里的字一定原样送到。程序不替它总结；唯一由程序写的，是第 6 条里出错时那一句。
4. **说过的话只有一份，存在这一轮的历史里。** 重新打开 App、服务器重启、换版本、你点停、最后的回答，都从这一份读。停下几次，前面说的都在，做完后和答案在同一条回答里。
5. **子任务停下时，把它已有的结果一起交给主对话，** 由主对话告诉你；不再只说一句“在等同意”。
6. **出错停下，也要告诉你停在哪、已经有什么。** 分两层：
   - 不靠模型的一层，和“出错”同一刻存下，模型坏了也送得到：说过的话全部留着，后面由程序写一句停在哪一步、哪几步做完了、哪几步没成。步骤的名字用过程里已经给你看的那些，不编结果。通知和普通回答一样发。
   - 靠模型的一层：要是还有做完了却没说的结果，马上另开一轮，让 Himawari 看着那一轮的过程把结果补给你，再问你要不要接着做。这一轮只说话，不重做任何一步。它也失败就不再试，前一层已经在了。
   - 你自己点的停不算出错，说过的话照样留着，不另开一轮。
7. **不多话。** 一步都没做完、没有结果时直接发卡。平时每一步仍然不逐条报告。被邮件、提醒这类外来的事叫醒的那几轮不变，它们本来就要先说清楚、不许自己停下等你。

<a id="implementation"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/integration/ios-e2e-backend.test.ts`「keeps what it already found on screen at every stop for the owner, and in the answer after the yes」；`test/integration/mail-send-tool.test.ts`「[I-261223-74o2] sends no approval card for a letter while there are untold results, and shows the card once they are told」；`test/integration/tool-action-registry.test.ts`「[ADR-0330] asks the owner to take over the browser on a card every time, even when the owner's own words would let the same action through without one」；`apps/agent-service/test/production-runtime-tools.unit.test.ts`「[I-261223-74o2] refuses to wait for Face ID while there are untold results, even though the site itself is already allowed」；`test/integration/browser-vault.test.ts`「fills username and password from the vault, submits, and never shows them to the model」 |  |
| 2 | 已做 | `test/integration/ios-e2e-backend.test.ts`「makes a model that keeps quiet say what it found before it stops for the owner」；`test/integration/ios-e2e-backend.test.ts`「[reverse] still shows the card when the model says nothing even after the one reminder」；`test/tooling/stops-tell-first.test.mjs`「passes on the repository as it is」 |  |
| 3 | 已做 | `apps/agent-service/test/production-runtime-tools.unit.test.ts`「[I-261223-74o2] refuses user_tell in a round whose words the owner never sees, and every other tool in a round that may only talk」 |  |
| 4 | 已做 | `packages/application/test/thread-execution-watch.unit.test.ts`「[I-261223-74o2] gives back everything a Run said before it stopped when the conversation is opened again, and repeats nothing still being written」；`packages/application/test/run-account.unit.test.ts`「rebuilds the same account after a restart and only reads what is new the next time」；`test/integration/run-coordinator.test.ts`「keeps what was said when the owner stops a Run that is waiting and has no live model」 |  |
| 5 | 已做 | `test/integration/subthreads.test.ts`「[I-261223-74o2] hands the main conversation what a subthread already found each time it stops for the owner, and says nothing extra when it found nothing」 |  |
| 6 | 已做 | `test/integration/ios-e2e-backend.test.ts`「keeps what it already told the owner when the run breaks after the yes and the model is gone」；`packages/application/test/run-account.unit.test.ts`「names the step it stopped at, what is done and what did not work, in the owner's language」；`test/integration/inbox-main-thread.test.ts`「[I-261223-74o2] tells the owner once what a broken errand had already found, in a round that may only talk」；`test/integration/ios-e2e-backend.test.ts`「[I-261223-74o2] tells what a broken errand had found even when the owner asked something else in the meantime」；`test/integration/ios-e2e-backend.test.ts`「keeps what it already told the owner when the owner stops it while it waits, and adds nothing」 |  |
| 7 | 已做 | `packages/application/test/run-account.unit.test.ts`「[reverse] needs nothing told when no step finished, when it has just spoken, or when only a search for tools ran」 |  |

<a id="acceptance"></a>

## 验收和费用

| | 试什么 | 过的标准 |
| --- | --- | --- |
| 该说 | 重放 12-23 的顺序，模型一直不说话 | 每次停下时屏幕上都有前面的结果；旧代码上是红的 |
| 该说 | 每次都说了，关掉 App 再打开、重启服务器再打开 | 几段都在，一段不少 |
| 该说 | 停下五次才做完 | 最后的回答里每一段都在 |
| 该说 | 停下以后点停 | 说过的话留着 |
| 该说 | 发邮件、接手网页、登录、Face ID、子任务各一次 | 都先说后停 |
| 该说 | 停下、同意、接着做时出错（16:24 那一次），模型同时连不上 | 说过的话都在，写明停在哪一步、哪几步做完了 |
| 该说 | 有结果还没说就出错，模型连得上 | 自动补一条，说出结果，没有重做任何一步 |
| 不该动 | 你自己点停 | 不多出一条解释 |
| 不该动 | 第一步就要同意 | 直接弹卡，不多说一句 |
| 不该动 | 提醒一次后仍不说 | 卡照样弹 |

另加一道检查：以后新写的“停下等你”必须经过发卡那一处，绕开就过不了 `npm run check`。

用真的 Sonnet 5.5 把 12-23 的顺序跑 10 遍，量它自己记得先说的有几成，估计不到 0.5 美元，用已定的评测密钥。2026-12-23 只跑了 1 遍（`evals/tell-before-stop`，0.04 美元）：4 次停下前都说了结果，3 次自己记得，1 次被提醒后说。剩下的没有跑，不再为它花钱，改成上线后看生产记录。平时只有它忘了说、被提醒时，或者出错后要补说时，才多调一次模型，照 [ADR 0395](https://github.com/sixianli/himawari-agent/pull/1651) 的估算约 1 到 3 美分。

App 不用改：这些话走现有的“正在写的字”和“停下时留下的半截回答”。摆在哪由 ADR 0395 画，两边已说好：你那句话，下面是说过的话，再下面是“在等你同意”和卡。0395 的新画法上 TestFlight 之前，这些话会先出现在卡的下面。

<a id="options"></a>

## 放弃的做法

- **只改提示词。** 最省事，但没有保证，忘一次你就又白等一次；也治不了说过的话丢掉。
- **先弹卡，停下以后再另外调一次模型补一段。** 模型接着做时不知道自己说过什么，容易重复；你点得快时，补的话和接着做的会撞在一起。
- **程序直接列出做完了哪几步。** 用户要的是“能不能打开”，不是“打开了三个网页”；这要看懂内容，归模型。
- **出错以后自动从头再做一遍。** 已经打开过的网页、发过的东西会重来一次，还要你把同意再点一遍；先说清楚，再由你定要不要接着做。
- **等你时接着做不用同意的那几部分。** 单说这件事帮不上：剩下的每个网站都要同意。几部分互不相干的活，现在就能分给子任务同时做，不会因为一件在等而全停。

<a id="consequences"></a>

## 后果

- 忘了说、被提醒的那一次，同意卡晚两三秒出来。
- 多一个常驻工具，工具说明变一次，上线后的第一轮要重新读一遍整段内容，会慢一次。
- 一轮停几次，最后那条回答会更长：前面说过的几段都在里面。
- ADR 0390 决定 2 的“只说一句，后面每一步不再报告”加一个例外，指向本文。它合入后，提示词在它的新文字上改。

[↑ 回到阅读导航](#contents)
