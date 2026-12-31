---
status: active
document_type: adr
decision_status: accepted
approved_version: "ac5129d1d123"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrAxnHHdADNJyZ3d99u3Zxzp"
approved_at: "2026-12-17T02:08:48Z"
approved_choice: "同意"
supersedes: ""
superseded_by: ""
amends: "docs/adr/0319-proactive-proposals-and-conditional-tasks.md, docs/adr/0285-one-main-thread-subthreads-and-one-inbox.md"
date: "2026-12-17"
covers: "packages/prompt-catalog/src/inbox.ts, packages/prompt-catalog/src/subthreads.ts, packages/prompt-catalog/src/chat.ts, apps/agent-service/src/production-inbox-worker.ts, apps/agent-service/src/production-subthreads.ts, apps/agent-service/src/production-timer-control.ts, evals/proactive/**"
verified_at: a0f2206a344b39eaf527a74fef8720def92a5d8a
implementation: implemented
---

# ADR 0341：Himawari 按自己定的时刻回顾你的整体情况，主动不再只靠外来的事叫醒

<a id="contents"></a>

## 阅读导航

- [两个问题的回答](#answers)
- [前提](#premises)
- [根因](#root-cause)
- [决定](#decision)
- [实现对照](#implementation-map)
- [上线顺序](#delivery-order)
- [放弃的做法](#options)
- [后果](#consequences)

本文的“主对话”是你和 Himawari 直接说话的那个对话。“收件箱”是所有新发生的事先写进去、再交给主对话处理的那张表（[ADR 0285](0285-one-main-thread-subthreads-and-one-inbox.md)）。“外来事件轮”是收件箱为一件外来的事（新邮件等）在主对话里另起的一次运行。“回顾”是本文新加的一种叫醒：没有新事发生，Himawari 按她自己定的时刻，把你的整体情况看一遍，决定要不要开口。“跟进”是带具体对象的回顾，例如“开售那天看一眼火车票”。“开口”指她用 `user_notify` 在主对话说一句话（推不推手机她定）。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。**

- ChatGPT Pulse：每天夜里替你做一轮异步调研，读你的记忆、聊天记录和你给过的反馈，接了 Gmail、日历的也读，第二天早上给几张卡片（OpenAI 原话“Each night, it synthesizes information from your memory, chat history, and direct feedback”，<https://openai.com/index/introducing-chatgpt-pulse/>）。一天只刷新一次，不做无限信息流。用户看到的是早上一叠卡片，能点赞、点踩、告诉它多看什么。
- ChatGPT 定时任务、Claude Cowork 定时任务：用户自己定“每天几点做什么”，到点跑完通知用户（<https://help.openai.com/en/articles/10291617-scheduled-tasks-in-chatgpt>，<https://support.claude.com/en/articles/13854387-schedule-recurring-tasks-in-claude-cowork>）。Himawari 已经有这一种。
- Anthropic 的《Building always-on agents》：叫醒 agent 的除了外来事件和定时任务，还有 agent 给自己定的跟进，原话“A follow-up is a deadline that the agent sets for itself, such as checking in on a reply”，并且“it's better for the agent to start quiet and then earn more of the user's attention over time”（<https://claude.com/resources/articles/building-always-on-agents>）。
- 开源个人 agent OpenClaw：在主会话里定期跑一轮“主动检查”，默认每 30 分钟一次，没有要说的就回 NO_REPLY，可限定只在白天跑（<https://docs.openclaw.ai/heartbeat>）。
- Claude Duet（Anthropic，2026-10 发布，12-10 结束预览）：原话“Claude Duet checks your connected accounts every few hours”“Each morning, it sends you a short brief on the most important items across your connected apps”“Throughout the day, it keeps tabs on those apps and messages you only when something needs your attention”，用户能“tell it what you want to hear about and how often”（<https://claude.com/resources/articles/claude-duet>）。正式版写着它“interrupts you less often”，并加了一个 Tasks 页集中列出进行中、存着和做过的任务（<https://claude.com/resources/articles/claude-duet-waitlist-lifted>）。用户看到的：早上一份简报，白天只有要他注意的事才来消息，所有任务在一处。
- Meta Muse（2026-09 发布）：官方原话“Muse keeps working after people close the app, and comes back when something changes or when it needs approval”“it can make suggestions unprompted and act on details that person only mentioned once”（<https://about.fb.com/news/2026/09/introducing-muse-personal-ai-agent/>）。第三方报道补充：它按时间和相关事件起来做事，自己判断新结果值不值得通知；会不经提问主动发消息，用户能调少、调多或关掉（<https://www.testingcatalog.com/meta-introduces-muse-as-a-proactive-personal-agent/>，不是 Meta 原文）。
- Manus 2.0（2026-09）：主动靠用户自己设的自动化，按时间或按接入应用里的事件（新邮件、日历、Slack 等）开工，原话“Scheduled Tasks used to let Manus start work only at a set time”，现在也能在事情发生时开工（<https://manus.im/blog/introducing-manus-2-0>）；能设“Approval required”在发出前等用户确认（<https://manus.im/blog/introducing-automations>）。官方资料里没有找到它不经设置、自己起来看用户情况的做法；这一类 Himawari 已有（定时任务和条件任务）。

共同点：做得出“主动”的产品，都有一种不靠外来事件、按时间起来把用户整体情况看一遍的机会（Duet 每隔几小时一次加早上简报、Pulse 的夜里一轮、Muse 的后台、OpenClaw 的定期检查），以及 agent 自己定的跟进；而且用户能用一句话调它说什么、多久说一次（Duet、Muse）。Himawari 这几样都没有。用户在本方案下看到的：平时没事她不出声；到了她判断该说的时候（例如截止日前、开售那天、一件事拖了几天没回），主对话里出现一句话，说清为什么告诉你，下面挂可点的下一步。

**根因还是表面。** 根因。Himawari 的知识和判断够用（你一问“今天有啥要注意的”，她能列出好几件她早就知道的事），缺的是一个“没人问时也去想”的时机：现在叫醒她的只有外来的事和你定的任务，而外来事件轮的问法是“这件事值不值得打扰”，只看这一件事。只改提示词让她“更主动一点”是表面修补，没有叫醒，她就没有机会主动。

<a id="premises"></a>

## 前提

代码在 main `17714ba5` 上核过；生产数据来自只读运维查询（GitHub Actions 的 Production ops 工作流），窗口是 2026-12-03 到 12-17（日本时间）。数据里的邮件和聊天内容只在本地解密查看，这里只写条数和去掉个人信息的描述。

1. 叫醒主对话的来源只有这些：新邮件、提醒到点、主对话以外存下的记忆、手机感知的一段经历、子线程的消息和结果、同意卡片的回答、“试着撤回”（各自的 `registry.register` / `sources.register`：`apps/agent-service/src/production-http-composition.ts` 第 1247 行 `kind: MAIL_INBOX_SOURCE_KIND`、`production-reminder-inbox.ts` 第 80 行、`production-memory-inbox.ts` 第 43 行、`production-perception-inbox.ts` 第 46 行、`production-subthreads.ts` 第 717–749 行、`production-approval-answers.ts` 第 25 行、`production-action-control.ts` 第 61 行）。没有一种来源是“到了某个时刻，没事也看一看”。
2. [ADR 0319](0319-proactive-proposals-and-conditional-tasks.md) 决定 1 原话：“不加新的定时器去‘想提案’。主对话本来就会被主人的消息、新记忆、新邮件、感知叫醒，每一轮都可以顺手提案”。
3. 外来事件轮的开头原话（`packages/prompt-catalog/src/inbox.ts` 第 10 行）：“只在真有新东西、或者需要用户拿主意时才开口；不值得打扰的就不出声。”`user_notify` 的说明（同文件第 85 行）：“推不推由你判断，先少推”。
4. 定时器到点一律叫醒一个子线程，不叫醒主对话（`apps/agent-service/src/production-subthreads.ts` 第 2105–2111 行 `kind: TIMER_EVENT_KIND` 提交到 `threadId: subthread.threadId`）。子线程是干净的上下文，看不到主对话。`scheduled_task_create` 的 `created_by` 有 `self`（“你自己想到的”，`packages/prompt-catalog/src/subthreads.ts` 第 386 行）。生产上 11 个子线程的定时：`owner` 3 个、`agreed` 1 个、`self` 0 个（运维 task-tree，运行 49939826176）。
5. App 的任务清单已经会显示“Himawari 想到的”和“跟进”这两类（`clients/apple/Sources/HimawariManage/Timers/TimersStrings.swift` 第 64 行 `case .her: text("Himawari 想到的"`；`apps/agent-service/src/production-timer-control.ts` 第 124 行一次性定时算 `follow_up`），能暂停、撤销。
6. 收件箱事件失败一次就记一次尝试，满 3 次永久标成失败，不管模型是不是根本没连上（`apps/agent-service/src/production-inbox-worker.ts` 第 133–137 行 `putBack(true, …)` 与 `entry.attempts >= maxAttempts`；默认值 `packages/application/src/ports/configuration.ts` 第 375 行 `maxAttempts … defaultValue: 3`）。记忆整理已经改成“只有真花了钱的失败才算次数”（`apps/agent-service/src/model-charge-watch.ts`，提交 [6be1411c](https://github.com/sixianli/himawari-agent/commit/6be1411c)），收件箱没有跟着改。失败的事件放回队列后立刻再取，中间不等（同文件第 291 行 `if (!yielded) this.wake()`）；标成失败的事件不再有人看，也没有放回队列的办法。模型那边是否连得上，程序已经按真实调用判断红绿（`apps/agent-service/src/model-route-monitor.ts` 的 `ModelRouteMonitor`，PR 1229）。
17. 业界处理“下游服务不通”和“这件事本身处理不了”是分开的两套：微软架构中心的熔断器模式原话“Temporarily block access to a remote service or resource after failures reach a threshold, instead of repeatedly retrying an operation that's likely to fail”，并说熔断打开时可以把请求记下来，等服务恢复再重放（https://learn.microsoft.com/en-us/azure/architecture/patterns/circuit-breaker）；Temporal 的重试默认两次之间从 1 秒起按 2 倍拉长、最长 100 秒（https://docs.temporal.io/encyclopedia/retry-policies）；Amazon SQS 对反复处理失败的消息按最多处理次数（maxReceiveCount）转进死信队列（专门存放处理不了的消息的队列），留着供排查，并能“Move messages out of the dead-letter queue using dead-letter queue redrive”（https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-dead-letter-queues.html）。
7. 生产：12-03 到 12-16 这 14 天，主对话共 260 轮，其中外来事件轮 127 轮（运维 task-tree，运行 49939826176 的 `OPS_TREE_MAIN_RUNS_BY_DAY`）。
8. 生产：同 14 天里，按消息先后近似统计（她的一条消息前面紧挨着的也是她的消息，而不是你的），她没被你问就说的话有 21 条：8 条是你定的或同意过的定时任务和提醒（早间简报、带伞、睡前、到点提醒，其中一个提醒在 5 分钟内说了两遍），2 条是子线程交回你交代的事，11 条是把一封通知类邮件转述给你（账单、收据、登录提醒、发货）。由她自己从对你的了解出发、没有外来事件也没有你定的任务而说的：0 条（运维 eval-chats，运行 49939625985）。
9. 生产：12-13 09:18 到 12-17 09:18 的 43 个外来事件轮里，32 个一个工具都没调（只看了事件摘要就写下想法），11 个调了工具（运维 run-steps，运行 49940072394）。抽查 4 段各 3 小时的逐轮记录（运维 run-trace，运行 49940245908、49940340895、49940561177、49940609148），外来事件轮都是新邮件叫醒的；除前提 10 那一批外，她选择不出声的 11 次是广告、条款更新、自己发版的通知、一次 7 分钟的服务掉线恢复，以及一批刚回答过你的信，判断是对的。
10. 生产：12-09 10:35 一批 20 封邮件（大半是自己发版的通知）进来，她判断“这一批邮件里没有需要主人拿主意的事”；1 分钟后你问“读一下我今天的邮件，看一下有没有什么重要的事情”，同一个模型列出“真正要动手的有两件”，其中一件当天截止（运行 49940561177）。同一批信，问法从“值不值得打扰”换成“有什么重要的”，结论就变了。
11. 生产：12-15 你问“今天有啥注意事项”，她列出 5 件她早已知道的事（一个 12-20 截止的账单调整、当晚到的快递、天气、睡眠、一趟出行的日期和车票你还没回复）（运行 49939625985）。这些事在你问之前都没有被主动提起。另外 12-07 她告诉你火车票“开售就抢”的日子，没给自己定跟进，开售那几天没有提起；学校请假手续 11-28 起一直没有下文，只在你问到时提过。
12. 生产：12-10 18:27 到 12-11 22:23 模型连不上的约 28 小时里，外来事件轮全部失败；抽查 12-11 21:37–21:38 同一封邮件 3 次尝试都失败后永久标成失败，之后没有再看（运行 49940609148）。同一类问题在记忆整理上是事故 [I-261212-hijf](../incidents/I-261212-hijf.md)，当时只改了记忆整理；收件箱这一处由编码 PR 按事故规则记到那一行。
13. 生产：12-09 那批邮件里有一封“用 Google 登录了一个陌生站点”的提醒，她的想法写着你之前对“Google 账号安全类的主动提醒明确打过‘不该做’，所以这次同样不再提”；12-14、12-15 两封同类登录提醒她又说了。“不该做”记录（`packages/prompt-catalog/src/inbox.ts` 的 `unneeded.board.header`）只给原话和她当时的理由，“同一类”由她判断，这类判断前后不一致。
14. 每轮会变的内容只放在最后一条用户消息里（`.agents/instructions/prompt-prefix.md`）。工具定义变一次，只在上线后新开或第一轮变一次（ADR 0319 后果一节）。
15. 反馈只有一个方向：你能给她说过的话打“不该做”，最近打过的放进她每轮的上下文（`packages/prompt-catalog/src/inbox.ts` 第 244 行 `unneeded.board.header`）；没有任何地方记“该说没说”，提示词里也没有这一类记录（在 `packages/prompt-catalog/src` 里找不到）。
16. 外来事件轮改、删你已有的文件要先放草稿层、发卡片等你同意（[ADR 0338](0338-himawari-asks-before-touching-your-files-it-was-not-asked-to.md) 决定 2）。读过外来内容后，改你外面的账号和设备、发出去、删东西先问（ADR 0285 决定 7）。

<a id="root-cause"></a>

## 根因

从你要的东西往上推：你要的主动是三件事。第一，要紧的事不漏：截止日、钱、安全、你答应过还没办的事，到该办的时候有人提你一句。第二，替你想到下一步：她知道的够多，能提出替你做的事。第三，不吵：没把握、不要紧的不说。

前提 11 说明第一、二件她做得到：一问就答得出。前提 8、9 说明她从没在没人问的时候去做：

1. **没有“没事也想一想”的时机。** 叫醒她的只有外来的事（14 天 127 次，大多是邮件，大多是不用理的邮件）和你定的任务（前提 1、7、9）。截止日临近、你一件事拖了几天，这些都不是“事件”，没有任何东西叫醒她去看。ADR 0319 决定 1 赌的是“被别的事叫醒时顺手提”，生产上 14 天顺手提了 0 次（前提 2、8）。
2. **被叫醒时的问法太窄。** 外来事件轮问的是“这件事值不值得打扰”（前提 3），她只看那封信本身；32/43 轮连工具都没调（前提 9）。同一批信换个问法，结论就不同（前提 10）。
3. **她给自己定的跟进叫醒的是看不到上下文的子线程。** 跟进工具设计给“你要的周期任务”，到点开的是干净的子线程（前提 4），她从来没用来给自己定跟进（`self` 0 次），说了“开售就抢”也没盯（前提 11）。
4. **模型连不上时，事件被直接丢掉。** 3 次尝试 1 分钟内用完，之后不再看（前提 6、12）。根子是一个计数管了两件事：“这件事本身处理不了”和“模型整个不通”。前者该限次数，后者不是这件事的错，该等。这是送达问题，不是判断问题。

5. **反馈只教她闭嘴。** 她只看得到“不该做”，看不到“该说没说”（前提 15），所以每次校准都只会往更安静的方向走；漏说完全看不见，也没法量。

第 1 条是主因，没有它，后几条改好了她也只会在外来事件时开口。第 3、5 条决定了只加时机还不够：要紧的事得在它出现的那一刻挂上，漏说得和多说一样被记下。

<a id="decision"></a>

## 决定

分工照 Andy 2026-11-24 定的原则：要看情况判断的给主模型，规则固定的给程序。不加数量上限，不加只看一小块信息的小模型筛选。

1. **加一种叫醒：回顾。** 收件箱新加来源 review（描述“你给自己定的回顾到了”，不是外来内容，不是主人发起）。回顾在主对话里跑，看得到主对话的全部历史和每轮照常附上的记忆、安排、等待清单、提案记录、“不该做”记录。事件正文的问法是：“现在没有新事。把你对用户的整体了解过一遍：接下来几天有什么要发生、有什么截止、有什么用户说过还没下文、有什么你能替他做的。有用户现在该知道、该拿主意、或你有把握能替他办的，先把能做的准备做完（查清楚、写好草稿、她自己这边能撤回的先做），再用 `user_notify` 说，带上为什么现在说，下一步用 `reply_options_create` 做成点一下就办；没有就不出声，最后写一句你这次看了什么、为什么不说。”“宁可闭嘴”的门槛照 ADR 0319 决定 7 不变。
2. **回顾的时刻由她自己定，跟进也是回顾。** 新工具 review_schedule：at（时刻，带时区）、about（这次回顾专门看什么，可空；空就是整体看一遍）、basis（凭什么定这个时刻，引用哪几句话或哪几条记忆）。跟进在事情出现的那一轮就定，不管那一轮是你发起的还是外来的：她告诉你火车票开售日，同一轮就给开售那天定一个 about 写着这件事的回顾；你说“回头再说”的事、有截止的事、她答应盯着的事都一样。这样要紧的事不靠之后的回顾从长对话里重新翻出来（对话压缩后可能已经翻不到）。程序只检查格式、时刻在未来；不写死间隔、不写死次数。每次回顾结束前她要定下一次（问法里写明，下一次定在多久由她按接下来的安排判断）。你用一句话说想听什么、不想听什么、多久一次、什么时候别来（例如“早上给我一份今天的要紧事”“白天别超过两三次”“夜里别说”），照现有的“一句话立规矩”存成规则；回顾的问法里附上这些规则，排时刻和开不开口都照它们办（对应 Duet 的“tell it what you want to hear about and how often”、Muse 的调少调多）。
3. **回顾存成主对话的定时，出现在现有任务清单里。** 定时加一个目标“主对话”，到点往收件箱交一件 review 事件，而不是叫醒子线程。清单里显示成已有的“Himawari 想到的 · 跟进”（前提 5），你能看到她打算什么时候看什么、凭什么，能撤销；全部撤销就等于让她不再主动回顾。等待清单里附上排着的回顾；一个都没有时，附一句“你现在没有给自己排回顾”（程序只陈述事实，排不排她定）。上线时程序交一件回顾事件，让第一次回顾马上发生。
4. **`scheduled_task_create` 去掉 `self`。** 她自己想到的跟进一律用 review_schedule，在主对话里看全上下文再决定；`scheduled_task_create` 只留给你要的、你同意的、要在子线程里办的周期任务。生产上 `self` 用过 0 次（前提 4），去掉不影响现有任务。
5. **外来事件轮换问法。** 开头那句改成：“这件事来了，结合你对用户的整体了解看：有没有用户该知道、该拿主意、或你能替他办的。宁可闭嘴：拿不准、不要紧的不出声。”一批多件事时，问的是“这一批里有没有要紧的”，不是“这一批值不值得打扰”。
6. **回顾和外来事件轮一样不算你发起的轮。** 回顾里读、说、提案、记记忆、给自己定回顾照常做；改或删你已有的文件按 ADR 0338 决定 2 先放草稿、发卡片；改你外面的账号和设备、发出去、删东西按 ADR 0285 决定 7 先问。程序按运行来源判断，不靠她自觉。
7. **模型连不上时事件不丢，处理不了的也不悄悄扔。** 照业界把两种失败分开（前提 17）：
   - 模型整个不通（`ModelRouteMonitor` 判红，或这次调用模型那边根本没接、没花钱）：收件箱整体暂停取件，事件原样留在队列，不计次数，不反复空打模型；模型恢复（真实调用或探测成功，监视器变绿）后按原顺序接着处理。积压的事过没过时由她判断，程序不按时间丢。
   - 这件事本身失败（花了钱还失败、结果不明）：计次数，但两次之间等待，从 1 分钟起翻倍、加随机抖动；次数上限照旧是配置项。
   - 次数用完不再是“扔掉”：事件和内容留着，标成“没处理成”，写明原因。主对话每轮附上的等待清单里列出没处理成的件数、来源和原因（程序只陈述事实），她判断要不要告诉你；运维加一条把它们放回队列的命令，放回后重新计次数。
   - 记忆整理已有的“没花钱不计次数”（前提 6）并到同一套里，不留两种做法。
8. **漏说也记下来。** 新工具 missed_record：你问到一件事，她回答时发现这件事她早就知道、本该早点主动说（例如你问“今天有啥要注意的”，她列出的事里有几件几天前就知道），就记一条：是哪件事、她最早从哪句话或哪条记忆知道的、本该什么时候说。是不是“本该早说”由她判断，程序只核对引用的原话和记忆真实存在。最近的漏说记录和“不该做”记录一起放进每轮最后一条消息，她开口前两边都对照；漏说和不该做的条数一起进评测和读回。
9. **用真实情况做评测。** 在 `evals/proactive` 里加去掉个人信息的复刻题：正向有“一批噪音邮件里夹着一封当天截止的”（前提 10）、“之前说过开售日，到那天该提”（前提 11）、“一件事拖了几天没回”；反向有“全是广告的一批”“没有新东西的回顾”“同一件事已经说过”。量四个数：该说的说了几成、不该说的说了几次、拒绝过又提的次数、漏说的次数。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/integration/inbox-main-thread.test.ts`「[ADR-0341] wakes her in the main conversation when a review she set comes due, with what to look at, why and the owner's rules, as a run the owner did not start」；`apps/agent-service/test/prompt-catalog.unit.test.ts`「[ADR-0341] lists the review and missed-record prompts in the catalog and trusts their fixed text」 | |
| 2 | 已做 | `test/integration/inbox-main-thread.test.ts`「[ADR-0341] wakes her in the main conversation when a review she set comes due, with what to look at, why and the owner's rules, as a run the owner did not start」；`packages/persistence-sqlite/test/main-thread-reviews-migration.contract.test.ts`「[ADR-0341] REVERSE: a new install with no main conversation gets no review, and a review she sets needs a reason」 | |
| 3 | 已做 | `test/integration/subthreads.test.ts`「[ADR-0341] lists the reviews she set herself in the task list as her own follow-ups, with why, and lets the owner pause, resume and cancel them」；`test/integration/inbox-main-thread.test.ts`「[ADR-0341] tells her each round in the main conversation which reviews are waiting, and says so plainly when there are none」；`packages/persistence-sqlite/test/main-thread-reviews-migration.contract.test.ts`「[ADR-0341] sets one first review, due now and marked as set by the upgrade, for each existing main conversation」 | |
| 4 | 已做 | `test/integration/subthreads.test.ts`「[ADR-0341] lets scheduled_task_create take only what the owner asked for or agreed to, and points her own follow-ups to review_schedule」 | |
| 5 | 已做 | `test/integration/inbox-main-thread.test.ts`「[ADR-0341] asks about one outside event against everything she knows of the owner, and keeps quiet when unsure」；`test/integration/inbox-main-thread.test.ts`「[ADR-0341] asks about a batch whether any one item in it matters, not whether the whole batch is worth a word」 | |
| 6 | 已做 | `test/integration/inbox-main-thread.test.ts`「[ADR-0341] wakes her in the main conversation when a review she set comes due, with what to look at, why and the owner's rules, as a run the owner did not start」 | |
| 7 | 已做 | `test/integration/inbox-main-thread.test.ts`「[I-261212-hijf] keeps an outside event through a model outage instead of giving up after three refused tries, then handles it once the model answers」；`test/integration/inbox-main-thread.test.ts`「REVERSE: counts a failure the model was paid for, waits longer each time, and keeps the event and its reason when the tries run out」；`test/tooling/production-ops.test.mjs`「inbox-requeue puts unhandled events whose content is still kept, and mails that can be read again, back in the queue with their tries reset, and leaves the rest alone」；`apps/agent-service/test/production-memory-background.unit.test.ts`「[I-261212-hijf] makes no memory model calls while the model refuses, tries again when the outage's wait is over, and runs as soon as the model answers」 | |
| 8 | 已做 | `test/integration/inbox-main-thread.test.ts`「[ADR-0341] records something she should have said sooner, quoting the owner's real words and a real memory, and shows it each round」；答话时忘了记的由回顾补：`test/integration/inbox-main-thread.test.ts`「[I-261231-v2kz] a review can write down what she should have said before the owner asked, citing his earlier words」 | |
| 9 | 已做 | 题目在 `test/fixtures/proactive-eval/dataset.json`（review- 开头 12 题）：`scripts/evals/proactive-live.eval.ts`「条件任务认对满足与否、建对类型，提案有依据、拒绝过的不再提，回顾该说才说、漏说记下」 | |

<a id="delivery-order"></a>

## 上线顺序

1. 决定 7：模型不通时暂停取件、失败之间等待、没处理成的留着能放回（单独一个 PR，先修送达；按事故规则记到 I-261212-hijf 那一行）。
2. 决定 1–4、6：review 来源、review_schedule 工具、主对话定时、任务清单接上、等待清单那一句、上线时第一次回顾、去掉 `self`；工具定义只变这一次，编码前读 `.agents/instructions/prompt-prefix.md` 全文核对。
3. 决定 5、8：外来事件轮的开头换问法；加漏说记录。
4. 决定 9：加评测题，先报预计花费再跑；上线后 3 天用运维查询读回：回顾跑了几次、开口几次、你打了几个“不该做”、她记了几条漏说、事件有没有丢。

界面不加新组件：任务清单已有“Himawari 想到的 · 跟进”这一类（前提 5），她开口的话就是主对话里的普通消息，带“为什么告诉你”和“做对了 / 不该做”。

<a id="options"></a>

## 放弃的做法

- **只改提示词，让她“更主动”。** 没有叫醒就没有机会主动（前提 1、8）；这是表面修补。
- **照 Pulse 固定每天夜里一次，或照 Duet 固定每隔几小时一次加早上简报。** 简单，但时刻写死；开售日、截止日这种事要在当天或前几小时说，一天一次赶不上，而每隔几小时一次大多空转。时刻交给她按事情定；你想要固定的早上简报，一句话就能定成规矩或定时任务，她也可以照 [ADR 0319](0319-proactive-proposals-and-conditional-tasks.md) 主动提议。
- **照 OpenClaw 固定每 30 分钟检查一次。** 写死频率，大多数检查是空转，每次都是一轮完整的主对话费用。
- **模型不通时只是不计次数，其他不变。** 失败后立刻再取（前提 6），模型断 28 小时就要空打 28 小时；次数用完照样悄悄扔。所以改成暂停取件加等待加留着能放回。
- **跟进继续用子线程。** 子线程看不到主对话（前提 4），到点只能把结果交回再让主对话判断，多一轮、还丢上下文。
- **程序按日期扫记忆，找到“快到期”的就提醒。** 什么算截止、要不要提，是理解意思的事，程序只做校验（`.claude/rules/owner-standing-rules.md` 的“理解用户的意思交给模型”）。
- **在主模型前加小模型筛“要不要回顾”。** Andy 2026-11-24 已删掉这类设计（ADR 0285 决定 4）。
- **把“不该做”的范围改成程序判断。** 前提 13 的不一致只有一个例子；回顾时她看得到说过的话和打过的分，同一类不同一类仍由她判断，回顾上线后看读回数据再定要不要改。

<a id="consequences"></a>

## 后果

- 你会比现在多收到一些她主动说的话，来源是回顾；每条都能打“做对了 / 不该做”，打过的进她的上下文。觉得多了，可以直接说一句规矩，或在任务清单里撤掉回顾。
- 决定 2 的“每次回顾结束前她要定下一次”由程序兜底（事故 I-261224-dl9g）：回顾那一轮结束后，一个排着的都没有、而你也没有撤销或暂停，程序就立刻补一次，带上原来要看的事，并写明是系统补的；她再漏，就照她以前自己排的平均间隔补，不写死时长。时刻仍由她定，你撤掉最后一条就不再有，和决定 3 一致。回顾也不和别的事并成一轮，因为“这一轮的回答直接给用户看”和“没有就不出声”不能同时照做。
- 费用：每次回顾是一轮完整的主对话。按 [ADR 0339](0339-the-main-thread-keeps-its-prompt-cache-warm-and-sent-history-stays-put.md) 前提 1、4 的数（主对话平均每次约 11 万 token 输入，Sonnet 5.5 输入每百万 2 美元、缓存读 0.10 美元），缓存没命中时一次约 0.22 美元，命中时约 0.01 美元加输出。频率由她定，按一天 4 到 8 次、多数不命中估，每天约 1 到 2 美元；上线后 3 天读回实际数。
- 工具定义变一次（加 review_schedule、missed_record，改 `scheduled_task_create` 的 `created_by`），按“发给模型的内容只追加”的规则只在新开或第一轮变。
- 修改 ADR 0319 决定 1（“不加新的定时器去‘想提案’”）：改为她自己定回顾时刻；ADR 0319 其余决定不变。修改 ADR 0285 来源清单：加 review。
- 2026-12-22 起，回顾多看一样：上次回顾以来有没有说过“办不到”却没记进欠着的事的，有就补记；上线后的第一次回顾把以前的对话过一遍，只补现在还差那样本事的（[ADR 0377](0377-what-himawari-cannot-do-yet-is-owed-and-asked-again-once-it-can.md) 决定 5、7，做在 `apps/agent-service/src/production-reviews.ts` 和 `apps/agent-service/src/production-owed.ts`）。
