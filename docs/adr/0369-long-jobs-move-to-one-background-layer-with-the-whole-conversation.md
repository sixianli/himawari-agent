---
status: active
document_type: adr
decision_status: accepted
approved_version: "089d4e4eeaba"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgr7np6n6QVqrTXMqe51fZWAa"
approved_at: "2026-12-21T22:06:12Z"
approved_choice: "同意,先对比再做"
implementation: in_progress
supersedes: ""
superseded_by: ""
amends: "docs/adr/0285-one-main-thread-subthreads-and-one-inbox.md, docs/adr/0320-subthreads-form-a-task-tree-that-stops-together.md"
date: "2026-12-22"
covers: "apps/agent-service/src/production-subthreads.ts, apps/agent-service/src/production-inbox-delivery.ts, packages/prompt-catalog/src/subthreads.ts, packages/application/src/services/run-coordinator.ts, packages/application/src/services/run-execution-input-service.ts, packages/runtime-pi/src/pi-runtime-adapter.ts"
verified_at: "f84bec09d539f99169fd4319a51e42651a2c751e"
---

# ADR 0369：长活交给同一层后台来做，带着主对话的全部内容接着做，到点不掐断

<a id="contents"></a>

## 阅读导航

- [一句话](#ask)
- [两个问题的回答](#answers)
- [前提](#premises)
- [根因](#root-cause)
- [决定](#decision)
- [花多少钱](#cost)
- [上线顺序](#delivery-order)
- [实现说明](#implementation-notes)
- [放弃的做法](#options)
- [后果](#consequences)

本文的“长活”指一轮里做不完、要查很多步或等很久的事。“分身”指带着主对话到这一刻的全部内容、在后台接着做的那一个。“从空白开始的”指看不到主对话、只拿到一段任务说明的那一种，也就是现在的子线程。“一轮”指 Himawari 从收到消息到说完话的一次运行。“让路”指正在做的那一轮转到后台自己接着做完，不再挡后面的事。

<a id="ask"></a>

## 一句话

**长活不占着主对话：一看就是长活的，交给带着全部上下文的分身在后台做；做到一半有别的事要进来，原来那一轮让路，自己接着做完。语音、浏览器、写代码、技能四件事都用这一层，不各建一套。** 到点不掐断已经上线；分身等对比过线才做（决定第 10 条）；让路不用分身，不等对比，随 [ADR 0395](0395-each-job-stays-under-the-message-that-asked-for-it.md) 做。

```mermaid
flowchart LR
  A["你说一件事"] --> B["主对话先做"]
  B -->|"很快做完"| C["直接回答你"]
  B -->|"一看就是长活"| D["后台：分身带着<br/>全部上下文做"]
  B -->|"做到一半，你又说了话，<br/>或提醒、邮件在等着进来"| H["后台：原来那一轮<br/>自己接着做完"]
  B -.->|"主对话当场空出来"| E["马上接下一件"]
  D --> F["需要时另一个从头验收"]
  H --> F
  F --> G["结果回到聊天"]
```

整体评估和图在[定位和架构评估](https://claude.ai/artifact/BKXFzHgBcGW1xfcdtWyhhn)。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做，用户看到什么。**

- Claude Code：分身默认就能用，Claude 会自己开：“Claude can start a fork on its own while fork mode is on, as it is by default”。“A fork is a subagent that inherits the entire conversation so far instead of starting fresh”，“runs in the background while you keep working. When it finishes, its result arrives as a message in your main conversation”。不是分身的子代理仍从空白开始。分身用同一套系统提示和工具，所以“a fork costs less than a fresh subagent for tasks that need the same context”（<https://code.claude.com/docs/en/sub-agents>）。跑得久的命令到时限不停掉，“was moved to the background”（<https://code.claude.com/docs/en/tools-reference>）；长时间的子代理约两分钟后转后台（<https://code.claude.com/docs/en/env-vars>）。
- ChatGPT 的实时语音：“Live speech and delegated work continue independently”；打断说话时“leaves backend work running”（<https://developers.openai.com/api/docs/guides/live-delegation>）。
- Muse：一个长的主对话，“Muse can manage multiple tasks and do it in the background while the app is closed”（<https://muse.ai/blog/how-we-designed-muse>）。

**根因还是表面。** 根因：长活和随时能说话现在只能二选一。提示词改过几轮，让模型更愿意开子线程，效果不稳（前提 3、4），而且把小事也拆出去只会更慢、更贵（前提 11）；再改提示词是表面修补。

<a id="premises"></a>

## 前提

| 编号 | 前提 | 来源和原话 |
| --- | --- | --- |
| 1 | 主对话自己做的一轮，到 5 分钟直接记成失败，不接着做 | `scripts/delivery-mode/packet-template/maintenance/production-shape-config-template.json` 第 129 行 `"runMs": 300000`；`packages/application/src/services/run-coordinator.ts` 第 473 行 `RUN_EXECUTION_DEADLINE_EXCEEDED`；`apps/agent-service/src/developer-screens/failed.ts` 第 35 行“跑太久，超过时限”。生产当前值没有直接读回（未核实） |
| 2 | 只有子线程被掐断后会接着做 | `apps/agent-service/src/production-inbox-delivery.ts` 第 345 到 347 行，`cutOff` 只在交给子线程的那条路里判断 |
| 3 | 生产上几乎不开子线程 | 一共 11 个，全在第 1 层，12-08 以后没再开；其中 4 个是定时任务自带的，4 个是你明说要拆，模型自己决定拆的只有 3 个（[子任务用量报告](https://claude.ai/artifact/VT94wwZ1B8vQmqiM7eLpPu)，12-22 的生产只读查询） |
| 4 | 评测里也不稳：该拆的 9 次只开了 4 次、过了 2 次；改过提示词后会开 3 到 4 个，但 4 次都没在 8 分钟内交回 | 12-06、12-09 任务树题集实跑（题集在 `scripts/evals/task-tree-live.eval.ts`），当时用的是 DeepSeek V4.1 Flash，不是现在的主模型 |
| 5 | 开子线程要先写一长串说明，因为对方看不到主对话 | `packages/prompt-catalog/src/subthreads.ts` 的 `tools.open-subthread`：“它看不到主对话的全文，只看到你写的任务说明” |
| 6 | 你在它干活时说的话，要等手上这一步做完才看到 | [Pi 二次开发规范](../pi-development-guide.md)：“`deliverAs: "steer"` 在当前这轮工具跑完、下一次请求模型之前送达” |
| 7 | 同时最多 3 轮，没有给你的话留位子 | 同前提 1 的文件第 124 行 `"totalRuns": 3`；`apps/agent-service/src/production-run-dispatcher.ts` 第 536 行 `const freeSlots = limit - this.#executing.size;`，不分是不是你说的话。第 125 行的 `"foregroundReserved": 1` 只管定时任务这类后台活（`packages/persistence-sqlite/src/sqlite-durable-operations.ts` 第 4535 行）。生产当前值未核实 |
| 8 | “做完手上这一步先停、下次接着走”已经有现成零件 | [ADR 0351](0351-deploys-hand-over-to-the-new-version-without-the-app-noticing.md) 上线交接用的 `pauseForHandover` |
| 9 | 进度、叫停、花费上限、结果交回、“后台在办”已经做好 | [ADR 0320](0320-subthreads-form-a-task-tree-that-stops-together.md)、[ADR 0337](0337-one-rounds-page-lists-everything-the-task-did.md) |
| 10 | 两轮同时做不会写乱同一段历史，但后面的话该接哪一轮要另外定 | 每一轮只写自己那段，写到别的轮会被拒：`packages/persistence-sqlite/src/sqlite-run-payload-artifact-operations.ts` 第 399 行 `Conversation segment belongs to another Run`。接哪一轮现在按谁的消息最新选：`packages/persistence-sqlite/src/sqlite-thread-operations.ts` 第 2254 行 `ORDER BY MAX(sequence) DESC`。2026-12-23 在本机照真实顺序跑过：旧任务最后答完，下一句会接到旧任务那段上，中间聊的只剩问答的字；新的一轮最后答完，旧任务的结果会丢。怎么改由 [ADR 0395](0395-each-job-stays-under-the-message-that-asked-for-it.md) 定 |
| 11 | 开子线程又贵又慢，这一点属实；但现在不开，主要是因为还没有要拆的大活 | [同一份报告](https://claude.ai/artifact/VT94wwZ1B8vQmqiM7eLpPu)：12-08 起你发的 145 条消息里，没有一条是几件互不相干的事；同一个新闻问题，自己并行查 40 秒答完，拆成 4 个用了 4 分 17 秒，内容更多，能证实的慢处有两个：第 4 个因为同时最多 3 件，干等约 1 分 40 秒；67 次工具调用里 26 次是记计划和交结果（是不是重查了主对话已经知道的东西，搜索词过了保存期，证实不了）；12-06 的评测里，拆的平均 0.072 美元，不拆的 0.0175 美元，约 4 倍，只有 9 次，当大概看。所以本方案是为写项目、长时间调研、实时语音这些大活准备的，不是为了让模型多开子线程。Sonnet 5.5 遇到真该拆的事会不会拆，没测过 |

<a id="root-cause"></a>

## 根因

你要的是两样同时成立：随时能说话，长活也做得完。现在二选一：

- 主对话自己做：上下文全，但做的时候占着主对话，5 分钟到点就失败。
- 开子线程：不占主对话，也能接着做，但它从空白开始。模型要先写一长串说明，对方看不到主对话里已经知道的东西，容易漏；实测也更慢、更贵，但有多少该算在从空白开始头上，证实不了（前提 11）。

现在的活小，主对话自己做就够，这个缺口还不明显（前提 11）。写项目、长时间调研、边说话边办事一来，就绕不过去。

缺的是第三种：不占主对话，又带着全部上下文。语音、浏览器、写代码、技能四件事都要它；没有它，四个方案会各补一套。

<a id="decision"></a>

## 决定

1. **后台做长活只有一层。** 语音里交代的事、浏览器办事、做项目、技能试跑、Himawari 自己到点做的事，凡是一轮做不完的，都用现有子线程这一套进度、叫停、花费上限和交回结果，不另建任务系统。
2. **新开的后台活默认用分身。** 开的时候带着主对话到这一刻的全部内容、同一套系统提示和工具定义。做的过程不回到主对话，只交回结果。开分身只要说两样：办什么、怎样算做完。
3. **从空白开始的只留两种用途。** 一是验收，不能让它先入为主；二是同时查好几样互不相干的资料。用哪种由模型判断。
4. **两种情况转后台。**
   1. 模型一开始就看出是长活，直接开分身。
   2. 主对话正做着，又有别的事在等着进来（你又说了话，或者到点的提醒、邮件、后台交回的结果），原来那一轮让路：自己转到后台接着做完，手上那一步不断，不开分身。什么时候让、让了以后怎么接话，由 [ADR 0395](0395-each-job-stays-under-the-message-that-asked-for-it.md) 定。

   没有别的事在等，就不转。已经开始写回答的不转。转了以后，进度留在它自己那句话下面，聊天里不另外报一句。
5. **到时限不掐断。** 主对话和后台都一样：到一轮的时限，做完手上这一步，换下一轮接着做，不再记成失败。只有四种情况会停：做完了、你叫停、花到上限、试了几种办法都没有进展。后两种要告诉你做到哪、还差什么。
6. **同时做几件按当时算。** 按机器空着的内存和模型额度现算，不写死 3 件。主对话永远留一个位子。
7. **验收只做一套。** 要验收的活由另一个从空白开始的来验：只给它“要什么、怎样算做完”和做出来的东西，不给做的过程；每一条过没过都要附证据，没有证据不算过。写代码方案（[PR 1504](https://github.com/sixianli/himawari-agent/pull/1504) 决定 5）和技能方案（[PR 1502](https://github.com/sixianli/himawari-agent/pull/1502) 决定 4）用同一套。
8. **试跑只做一套。** 试跑时，发出去、花钱、改外部账号和删外部数据一律不真做，只记下打算做什么。技能试跑和评测用同一套。
9. **权限跟着走。** 分身带着原来的“读过外来内容”标记，同一套授权；要你同意的照样出卡片，写明是哪件活。分身不能再开分身，只能开从空白开始的，层数照 [ADR 0320](0320-subthreads-form-a-task-tree-that-stops-together.md)。
10. **先比再换。** 先拿老办法和分身做同一批题，每题各 3 遍，比交回率、用时、花费。其中 3 道是聊了很久、上下文已经很长之后才交代的长活。分身的交回率更高、中位用时不更长，才做分身（第 2、3 条和第 4 条第 1 点）；达不到就带着数据回来重新定。第 4 条第 2 点和第 5 条不用分身，不等这个结果。

<a id="cost"></a>

## 花多少钱

以下是估算，没有实测。

- 对比：6 道题、三种办法（见上线顺序第 1 步）、各 3 遍，共 54 次，用 Claude 评测 key 跑。上限 10 美元，到顶就停；不够跑完时，先保证每题每种办法都跑过一遍。
- 平时：让路不多花钱，原来那一轮本来就带着全部上下文。分身每走一步都带着全部上下文，约 14 万 token；开头和主对话一样，读的是缓存。按 Sonnet 5.5 缓存读每百万 token 0.1 到 0.2 美元算，每步约 1 到 3 美分，20 步约 0.3 到 0.6 美元。主模型走套餐额度时不另外付钱。

<a id="delivery-order"></a>

## 上线顺序

1. 对比（第 10 条），不上线。老办法有两种，都拿来比：主对话自己做，和开从空白开始的子线程。只比后一种，看不出转后台本身值不值。比的是事办成没有、用了多久、花了多少、主对话长了多少；不数开了几个，题集 `test/fixtures/task-tree-eval/questions.json` 里的 `minOpened` 不再当判据。
2. 到时限不掐断（第 5 条）。先写测试复现主对话 5 分钟失败，再改。这一步和第 1 步同时做。
3. 分身（第 1 到 3、6、9 条，第 4 条第 1 点）。第 4 条第 2 点随 [ADR 0395](0395-each-job-stays-under-the-message-that-asked-for-it.md) 上线，不等第 1 步。同一次上线里，把主对话提示词“哪怕每件都不难，也每件开一个子线程”（`packages/prompt-catalog/src/chat.ts` 第 33 行）换成按活的大小判断：几次查询能答完的自己同时查。它和 Anthropic 的写法相反：“Do not delegate work you can finish yourself in a handful of tool calls”（<https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5>）。
4. 验收和试跑两个公用件（第 7、8 条）。
5. 接上项目、技能、语音、浏览器，由各自的线程接。

**不用等这一层就能先做的：** 写代码方案的联网项目电脑，技能方案的存储和技能页，语音方案的显卡开机和中文听写实测，浏览器打不开网页的修复。

**验收。** 在生产上真做：

- 正向：查很多步的长活做到一半，问一句别的，主对话马上回答，长活的结果随后回来；长活做着，或者停着等你同意时，到点的提醒照样准时说出来；超过 5 分钟的活做得完；做到一半说“改成下周”，后台那件照改；上线换版本时后台的活不断。
- 反向：问天气不转后台；已经在写回答的不转；叫停以后不再有动作；分身读过外来网页后要发邮件，照样先问。

<a id="implementation-notes"></a>

## 实现说明

写“决定”里各条的具体做法，按编码时查到的事实调整，不进决定一节。

- **第 5 条（到时限不掐断）已做。**
  - 时限（配置键 `deadlines.runMs`）只管一步：每次工具从开始时算起，各有一整段时限。每满一轮，程序查一次花费，在下一个工具结果后面追加一条说明（`chat.round-finished`），同一次运行接着做。历史、提示词和工具都不动，缓存照样命中。
  - 没有照前提 8 用 `pauseForHandover` 先停再接：重新接要核对提示词、工具和授权版本，中途连上一个应用就会被拒绝（`RUNTIME_CONTINUATION_BINDING_CHANGED`），长活反而更容易断。
  - 花到上限：主对话比的是这一轮自己花的钱和一棵任务树的上限（设置项 `subthreadTreeBudgetDollars`）；子线程照旧比自己和上层的上限。到了就追加 `chat.round-spend-limit`，之后的工具一律不执行，模型只写做到哪、还差什么。
  - 没有进展：沿用现有的绕圈判断（`packages/runtime-pi/src/pi-tool-progress-guard.ts`）。停下时它写的总结留在对话里，以前直接丢掉。
  - 一步超过时限再加 30 秒没有任何动静，才当成卡住，记 `RUN_EXECUTION_DEADLINE_EXCEEDED`。
  - 服务中断后，恢复的期限从最后一次存进度算起，给一整轮，不再看第一轮的截止时间。
  - 后台的活由收件箱（把任务、邮件、提醒这些事件交给一次运行去做的那一层）投递，它以前另有一道总时限：10 分钟没做完就取消这次运行，过一会儿从头重做，三次后放弃。这道总时限已经拿掉。配置键 `runPolicy.inbox.runTimeoutMinutes` 没有改名，现在只管一件事：主对话里的一次运行停下来等你同意，或者你点了同意以后它迟迟没有接着做，最多等多久。
  - 上线或重启停下服务时，收件箱以前也会取消正在做的运行，新版本从头再做一遍。现在不取消：事件表的 `run_id` 列一开始就记下是哪次运行在做，新版本拿到同一个事件时接着等那一次运行；它在没人等的时候已经做完了，就从交回结果那一步接上。
  - 判断一个事件是不是卡死，不再按时间猜本进程在不在做，只看它是不是正在本进程手里。
- **第 1 到 4、6 到 10 条还没做。** 第 4 条第 2 点由 [ADR 0395](0395-each-job-stays-under-the-message-that-asked-for-it.md) 的编码线程做。

<a id="options"></a>

## 放弃的做法

- **继续改提示词，让模型多开子线程。** 已经改过几轮，会开了也交不回（前提 4）。
- **按工具次数或上下文大小强制拆开。** [ADR 0320](0320-subthreads-form-a-task-tree-that-stops-together.md) 已经否掉，理由是“会把‘要不要拆’变成写死的门槛”。第 4 条第 2 点不替模型判断要不要拆，只看有没有别的事在等，把同一件事挪个地方做，所以不违反它。
- **单纯把 5 分钟调长。** 长活能做完，但做的时候一直占着主对话，语音会等得更久。
- **每件事各建一套后台。** 四份方案各写各的最快，但进度、叫停、花费、验收会有四种样子，以后每改一处要改四遍。
- **做满约 2 分钟就转后台。** 没有别的事在等，转了谁也没得到好处；有事在等，也不该等满 2 分钟。
- **你又说话时停下手上的活，另开一个分身接着做。** 手上那一步要断开重来；原来那一轮本来就带着全部上下文，让它自己接着做就行。

<a id="consequences"></a>

## 后果

- 改了你 11-24 说的“开一个干净上下文的子线程”。[PRD 第 1 项](../prd-v0.4.md#conversation)（[原稿](https://claude.ai/artifact/WCCkPctmSLLatQJTgpFMVw)）和 [ADR 0285](0285-one-main-thread-subthreads-and-one-inbox.md) 决定 2 也这样写，做分身的那次改动里一起改：干净的留给验收和分头查资料，其余用分身。你当时担心的“主对话太长会变差”仍然照顾到：分身做的过程，和让路以后做的过程，都不回主对话。没有别的事插进来的长活，过程照旧留在主对话里，太长时由 [ADR 0387](0387-the-main-thread-compacts-while-you-are-away-and-not-while-you-wait.md) 的整理处理。
- 做项目的线也从空白开始，这一点由写代码方案 ADR 0366 的决定 4 定（[PR 1504](https://github.com/sixianli/himawari-agent/pull/1504)）：那台项目电脑能上公网，所以只给开工单，不带你和 Himawari 的聊天内容。它不在第 3 条的两种用途里，进度、叫停、花费和交回结果仍照第 1 条共用。
- 分身开头就很长，做着做着会先碰到压缩线，压缩时要多等一次。对比题里专门有 3 道测这个。
- 过程放在后台，主对话只记得交回的结果；要细节时用现有的查看工具取。
- 子线程的工具定义会变，缓存要重建一次。
- 你在 [ADR 逐份评估](https://claude.ai/artifact/Ra7maD9kpiynu6VBLze2Af)里定过：先查清模型为什么不用子任务，查清之前不再加功能。原因已经查清（前提 11）；分身仍要等第 1 步的对比过线才做。

[↑ 回到阅读导航](#contents)
