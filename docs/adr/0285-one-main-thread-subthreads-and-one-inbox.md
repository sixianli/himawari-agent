---
status: active
document_type: adr
decision_status: accepted
supersedes: ""
superseded_by: ""
amended_by: "docs/adr/0374-standing-requests-are-memories-and-only-permissions-and-quiet-hours-stay-program-rules.md"
amends: "docs/adr/0230-perception-records-and-memories-inferred-from-perception.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0244-hard-rules-step4-unified-push-gate.md, docs/adr/0257-consequential-tool-calls-go-through-one-authorization-exit.md, docs/adr/0322-one-list-of-what-himawari-did-and-how-to-undo.md, docs/adr/0350-the-signed-out-browser-asks-only-before-actions-with-consequences.md"
date: "2026-11-24"
covers: ""
verified_at: "d983b7394ddbe3b8b34cf5085c9b99776e09d8e5"
implementation: implemented
---

# ADR 0285：一个主对话加她自己开的子线程，所有新事情走同一个收件箱

<a id="contents"></a>

## 阅读导航

- [背景](#context)
- [决定](#decision)
- [放弃的做法](#options)
- [实现对照](#implementation-map)
- [后果](#consequences)
- [出处](#links)

<a id="context"></a>

## 背景

Andy 要 Himawari 像 Anthropic 文章《Building always-on agents》（<https://claude.com/resources/articles/building-always-on-agents>）说的那样一直在线：所有来源先写进一个收件箱（inbox，存新发生的事的表），由一个工人取出处理。现状是：收件箱表 `think_inbox` 已建，但除了测试没有来源往里写；Andy 的每条消息各自建一次运行；邮件、手机感知、推送延后、首页排序、语音“是不是在叫她”各有一个只看一小块信息的小判断或固定公式；Andy 同意过的“去办一件事”会新开一个对话，散在对话列表里。

Andy 2026-11-24（JST）在设计线程里定了方向，原话包括：“我其实想做的是一个能帮我处理所有事情、既主动又聪明的 AI agent”（11-12）；“把‘判断模型值不值得想’这部分逻辑全部删掉。我要的是让主模型能看得到所有必要的上下文”；“打开就是一个主对话，没有新建线程这个入口”；“需要灵活判断的，都要交给模型；机械式、流水线式的……就留给程序”；“不要过分分散用户的注意力，用户的注意力一定要用在刀刃上”。这些决定改动 Agent 循环、权限、推送和数据结构，改回去代价大，所以记成 ADR。详细设计在[规格](https://github.com/sixianli/himawari-agent/blob/b6fa2255f19243ffdc9ba2c762a9131756a57654/docs/execution/specs/2026-11-24-main-thread-subthreads-inbox-design.md)。

<a id="decision"></a>

## 决定

1. **一个主对话。** App 和网页只有一个主对话，没有新建对话的入口。唯一的例外是每个写代码的项目有一个自己的对话，跟着项目来，不能另外新建（[ADR 0414](0414-one-coordinator-runs-a-whole-project-until-the-final-check.md) 决定 1）。Andy 的消息、她主动说的话都在这里。上线时删掉以前的全部对话（Andy 22:03 定，22:04 在看过“记忆出处会变空、记忆片段跟着删”的后果后仍选删）。
2. **她自己开子线程。** 主对话里的她判断一件事要不要放到后台的子线程（干净上下文的对话）去办、开几个；几件重活的子线程同时跑。任务说明照 Anthropic 多代理研究系统的几项写全。子线程用照搬 Claude Code 的四个待办工具（建、改、列、看）管计划；Andy 中途的新要求由主对话转给对应子线程。写代码的项目由它自己的统筹拆活、派活，不由主对话派（[ADR 0414](0414-one-coordinator-runs-a-whole-project-until-the-final-check.md) 决定 2）。子线程的层数、预算和停止改按任务树来定，见 [ADR 0320](0320-subthreads-form-a-task-tree-that-stops-together.md)；全部花费受产品的花费上限管，到了停下等 Andy（合愿景原则 8）。
3. **一个收件箱、一个工人。** Andy 的消息、同意卡片的回答、邮件、提醒、子线程消息、感知、新记忆都写进收件箱，按对话分组交给一次运行；一次运行只处理一类来源（Andy 的，或外来的），因为权限按运行来源判断。表 `think_inbox` 改名 `inbox_events`，删掉每天计数的列和 `think_inbox_declined` 表。Andy 的消息从 2026-12-17 起也走收件箱（[规格第 2 步](https://github.com/sixianli/himawari-agent/blob/b6fa2255f19243ffdc9ba2c762a9131756a57654/docs/execution/specs/2026-11-24-main-thread-subthreads-inbox-design.md#steps)），“试着撤回”同日起交给主对话一次运行；Andy 的各类事件一批只取同一类，不和同意卡片的回答混在一批。
4. **判断交给她，固定规则交给程序。** 删掉 7 处替她做决定的小判断和公式：感知五个分来源检查和条数上限、首页要紧度打分（ADR 0255）、推送延后判断（ADR 0273）、自动降频（ADR 0184）、邮件推送公式、“值不值得想”（ADR 0274）、语音“是不是在叫她”（ADR 0264；认声音那道保留）。程序只做去重、排先后、按 Andy 定的规矩延后推送、核对格式和出处、执行 Andy 点过的具体动作。
5. **Andy 的聊天记录保持干净。** 主对话和子线程之间的往来、收件箱事件都存为内部消息：模型看得到，聊天记录不显示。进度放在点开才看的“后台在办”。她只在真有新东西或要 Andy 拿主意时开口（照 Meta Muse 的“only when something is meaningfully new or needs your input”），开口时可以在消息下给可点的下一步选项；带具体动作的选项按钮文字由程序按真实参数生成，点了算这一次的同意。子线程交回结果时例外（2026-12-10，事故 I-261210-simu）：子线程办的是 Andy 交代的事，主对话那一轮是这件事的后续，送进去的事件仍存为内部消息，但这一轮的回答和做好的文件直接显示给 Andy，并像回他的话一样推送；新邮件、提醒、感知、新记忆这类外来事件照旧只在 `user_notify` 时开口。
6. **她说的话是聊天消息；她主动说的推不推她定，回 Andy 的话推出去。** 新加“她的话”推送，内容是她写的原话；Andy 的消息叫起的运行跑完不再推“已完成”，改推她回的那句话，Andy 正在 App 里看主对话时由 App 不弹出（Andy 22:35 定）；子线程跑完不再自动推；同一条推送用来源编号当推送表主键，防重放；安静时段规则（ADR 0244）加管“她的话”。提醒到点一定在主对话留一条消息，她那次运行失败时程序按原话准时推。
7. **权限照 Meta Muse。** 按动作和“有没有读过外来内容”定，不按是谁想到的：只读直接做；只在 Himawari 自己这边、能撤回的（记住、改、作废一条记忆，定提醒和跟进、改计划、开子线程）直接做，读过外来内容时记下出处；记忆算不算数看这句话是谁说的，不看对话读没读过外来内容，见 [ADR 0378](0378-a-memory-counts-by-who-said-it-not-by-what-the-chat-has-read.md)（Andy 12-22 12:31 JST 同意，取代 12-09 定的“标成待核对”），作废的能撤回；改 Andy 外面的账号和设备上能改回来的东西（记日历、动家里设备），没读过外来内容时直接做，读过就问（Andy 23:43 定，依据 Meta 的 Agents Rule of Two：读过外来内容、又要改外面的东西或往外发，才必须有人点头）；他亲口立、改、撤的规矩不走这一条，也不标成待核对，看话是谁说的：读过外来内容的，再由判断模型核对一次，没过或没答上来就先不动、当场问（[ADR 0374](0374-standing-requests-are-memories-and-only-permissions-and-quiet-hours-stay-program-rules.md) 决定 4，Andy 2026-12-22 同意）；系统提示让 Himawari 识别并报告夹带的指令，但不靠识别代替询问。**花钱、发给别人、删外部数据，不管这一轮读没读过外来内容，都先问，或者先等几秒、这几秒里能撤回**（Andy 2026-12-22 05:22 JST 在 ADR 评估卡上选“全部照建议”，05:33 又定“那就和大厂对齐”），细则和三家做法见[花钱、发给别人、删外部数据](#spend-send-delete)；Andy 给过的长期同意在读过外来内容后不算数；只有一样例外：他对某个登录着的网站选过“以后都行”，他自己发的消息叫起的那一轮再用这个网站时照样算数（Andy 2026-12-25 10:40 JST 在卡上选“从今往后不再问”，做法见 [ADR 0392 第 3 步](0392-one-browser-shared-by-you-and-himawari-that-shows-up-and-answers-your-touch.md)）。读过外来内容后的写操作对所有运行都不再直接拒绝，按上面分成直接做和问。“外来”按内容是谁写的判断，不按用了哪个工具：Himawari 工作区里的命令和读文件，只有命令能上网（运行时读沙箱的联网设置，读不到按能上网算），或工作区里有外来内容时才算读过外来内容；对话读过外来内容后写进工作区的文件、能上网的命令改过的工作区，都给工作区记上外来出处，之后在工作区里读文件、跑命令都算读过外来内容（照 Meta、微软 FIDES、Google CaMeL 按来源打标签、标签跟着数据走，12-09 Andy 同意）。同意卡片可选“只这一次、这件事里、几天内、以后都行”，花钱只有“只这一次”。替换 Andy 11-24 早先定的“她自己想到的只能查”。
8. **上下文管理照搬 Anthropic 默认值。** 压缩在 15 万 token 时做（什么时候做、线是多少已由 [ADR 0387](0387-the-main-thread-compacts-while-you-are-away-and-not-while-you-wait.md) 改成你歇下来时先做、聊天中途到 30 万才做）；两次压缩之间成批清理旧工具结果：10 万 token 开始清、保留最近 3 次、每次至少清 5000、能按编号取回；计划、子线程结果、同意卡片和记忆快照不清。不做评测（Andy 20:50 定：“直接照搬人家就行了”）。清理是“发给模型的内容只追加”规则事先留出的例外。

<a id="spend-send-delete"></a>

### 花钱、发给别人、删外部数据（决定 7 的细则）

| 动作 | 怎么做 |
| --- | --- |
| 发邮件、在连接的应用里做有后果的操作、删日历和联系人 | 每次先问。Andy 选过“几天内”或“以后都行”、又没读过外来内容的，不再弹卡，但真正发出前至少等 5 秒，这几秒里能撤回；“发出前等几秒”设成 0 时也等 |
| 替 Andy 打电话给店家 | 每次都问，没有“几天内”和“以后都行”：每一通打给谁、说什么、能答应到哪里都不一样（[ADR 0402](0402-himawari-phones-shops-for-you.md)） |
| 发邮件，收件人和抄送全是 Andy 自己验证过的邮箱（连上的 Gmail） | 不问，直接发，发出前同样至少等 5 秒、能撤回。名单由程序查，模型改不了；外面来的信或事件引起的那一轮照旧先问（[ADR 0382](0382-himawari-has-its-own-mailbox.md) 决定 6、9） |
| 浏览器里的一步会花钱、发给别人、注册账号，或者会删改网站上的东西，或者要交出个人资料 | 每次先问，用一张写清楚时间、人数、价钱、交出哪些资料的卡，只能同意这一次。Andy 明说过要做、这个网站给过“这件事里”或“以后都行”，都照样问；不登录的公开浏览器和登录着的浏览器一样 |
| 把 Himawari 电脑里的文件交给网站 | 每次先问，只能同意这一次。这一步带着文件，程序直接认定会发给别人，不经过判断模型 |
| 浏览器里的一步只是看内容、搜索、翻页、填不涉及个人资料的字 | 公开浏览器直接做；登录着的浏览器照原来的规则，不因为本条多问（[ADR 0383](0383-the-browser-asks-only-before-steps-with-consequences-and-shows-one-full-card.md)） |
| Himawari 用自己的名义、自己的邮箱地址注册一个不花钱的账号 | 一张卡点一次：写清哪个网站、用哪个地址、交出什么、条款链接、不花钱；点头后手机刷一次脸生成密码，Himawari 填完、收验证码、注册完（[ADR 0382 决定 10](0382-himawari-has-its-own-mailbox.md)）。要付款、绑卡、手机收码、证件或过人机验证的，照下一行交给 Andy |
| 最后付款 | 每一笔出一张卡，Andy 点一次、刷一次脸后由 Himawari 付；付不了的才请 Andy 接手，见 [ADR 0398](0398-himawari-pays-after-you-approve-each-purchase.md) |
| 用 Andy 的名义单独注册账号或接受服务条款 | 交给 Andy：Himawari 停在那一步，请他在 iPhone 上接手自己点。订位、预约顺带注册会员或接受条款的，写在提交前的卡上，Andy 点了就由 Himawari 完成（[ADR 0383](0383-the-browser-asks-only-before-steps-with-consequences-and-shows-one-full-card.md)） |

浏览器的一步会不会留下这类后果，由判断模型看这一步点的元素、填的字和当前网页来判断（题目是 `authorization.outside-effect-question`），把握不到门槛、超时、出错都按“会”算，照样问。登记表在启动时检查：撤不回的动作不进“做过的事”就起不来，所以新加的工具漏不掉这几秒。

**三家怎么做（2026-12-22 核对原文）。** 三家都不看读没读过外来内容，只看这一步的后果；允许过一个网站，也不等于允许在上面花钱。

- **ChatGPT 云端浏览器**：难撤回的动作，以及会产生“financial, legal, account, or other real-world commitment, such as confirming a booking or making a payment”的动作，都先在聊天里确认；“Allowing a site does not remove the need to review an important action before it happens.”（<https://help.openai.com/en/articles/20001280-using-cloud-browser-in-chatgpt>）。输入付款信息时请用户接手（<https://openai.com/index/introducing-operator/>）。
- **Claude in Chrome**：不管选哪种权限，永久删除、授权、往网站填敏感信息都要用户明确同意；购买和注册账号根本不替用户做（<https://support.claude.com/en/articles/12902446-claude-in-chrome-permissions-guide>）。
- **Gemini in Chrome**：发消息、改用户的数据、提交网页表单之前先确认；付款的最后一步、接受服务条款、注册账号请用户接手（<https://support.google.com/chrome/answer/16821166?hl=en>）。“Even if you update your permission preferences, very sensitive actions require your permission each time.”（<https://support.google.com/gemini/answer/17094507?hl=en>）。

和三家的一处不同：发邮件给过长期同意后我们不再弹卡，改成几秒可撤回，因为 Andy 定的是“先问，或等几秒可撤回”。

<a id="options"></a>

## 放弃的做法

- **每件外来的事先开一个子线程判断，再报给主对话**：主对话更短，但判断时看不到 Andy 最近在聊什么。Andy 选了主对话直接判断。
- **保留旧对话、只从界面去掉**：线程推荐这个，因为记忆出处不会变空；Andy 看过后果后选了全部删掉。
- **子线程“跑满几次就停”**：Anthropic、OpenAI、Google 的官方资料都没有这种规则；改用费用预算。
- **按评测定压缩和清理的时机**：Andy 要求直接用 Anthropic 的默认值。
- **先查再写防重复推送**：两次运行同时查会漏，改由数据库主键拒绝。
- **按“谁想到的”分权限**：Muse 不这样分，且自己想到的事被一律拒绝，等于做不了。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/integration/main-thread.test.ts`「claims one main conversation per agent and keeps the first claim」 | |
| 2 | 已做 | `apps/agent-service/test/production-runtime-tools.unit.test.ts`「[ADR-0285] gives the main conversation the subthread tools and a subthread its own, without user_notify」；`test/integration/subthreads.test.ts`「[I-261210-simu] keeps a plan, refuses to hand back while a to-do is open, then wakes the main conversation and shows its answer to the owner」；`test/integration/subthreads.test.ts`「[ADR-0285] stops a subthread at its budget, tells the main conversation once, and lets it carry on only when the main conversation raises the budget」 | |
| 3 | 已做 | 主人的消息 2026-12-17 由 PR 1379 补上：`test/integration/owner-messages-inbox.test.ts`「[ADR-0285] writes the message and its inbox row together, and her run waits for the inbox」；`test/integration/inbox-main-thread.test.ts`「[ADR-0285] hands your 试着撤回 tap to her as its own run that answers you, never batched with a card answer」；每天计数删掉：不再出现「THINK_DAILY_LIMIT、ThinkInboxStorePort」 | |
| 4 | 已做 | 首页打分、自动降频、推送延后、“值不值得想”、语音判断和感知分来源检查：不再出现「HomeUrgencyStorePort、ProactiveBackoffClass、ProductionDeliveryTimingControl、ThinkWorthDecision、VoiceAddresseeConfiguration、buildPerceptionSourceCheckPrompt、parsePerceptionSourceCheck」；邮件推送公式：`test/integration/proactive-production.test.ts`「[PG-12] connects Gmail through Google, checks the inbox and hands the new mail to her without pushing anything itself」；感知整段进收件箱：`test/integration/perception-extraction.test.ts`「puts the episode in the inbox once, with its id, time and kinds but none of what was heard」 | |
| 5 | 已做 | `test/integration/main-thread.test.ts`「keeps internal messages out of the owner's view but in the model's context」；`test/integration/message-options.test.ts`「[OPTIONS-3] labels an action from its real arguments, runs it once for two taps, and lets exactly those arguments through」；`test/integration/production-push-outbox.test.ts`「[I-261210-simu] pushes the main conversation's answer after a subthread hands its result back, as her own words, and nothing when that run failed」 | |
| 6 | 已做 | `test/integration/production-push-outbox.test.ts`「[SAID-1] pushes her reply to the owner's message as her own words, once, and never the canned done line」；`test/integration/production-push-outbox.test.ts`「[SAID-2] holds her words through the owner's quiet hours by default and sends them once when the hours end」；`test/integration/inbox-main-thread.test.ts`「REVERSE: writes the reminder's own words into the main conversation and pushes them when her run fails」；`test/integration/push-channels.test.ts`「[ADR-0285] rings her words on the iPhone at the urgency she chose, and leaves words without one at the plain level」 | |
| 7 | 已做 | `packages/application/test/policy-fact-registry.unit.test.ts`「[ADR-0285] never lets a step that may spend, send or change something outside go ahead on its own, whether or not outside content was read and even when the owner asked for it」；`test/integration/tool-action-registry.test.ts`「[ADR-0285] an external-event run that read outside content asks the owner too, instead of being refused」；`test/integration/device-action-approval.test.ts`「[ADR-0322] an irreversible device action approved by the owner waits out the hold window, and taking it back inside the window stops it」 | |
| 8 | 已做 | `packages/runtime-pi/test/runtime-event-contract.unit.test.ts`「[COMPACT-4] gives the Pi session a compaction trigger of 300K for a 1M window, using the bound model's provider/id key」；`packages/runtime-pi/test/cache-keepalive.compat.test.ts`「summarizes from the cached conversation, and the next turn reads exactly what was cached afterwards」；`packages/runtime-pi/test/tool-result-clearing.unit.test.ts`「REVERSE: clears the older results at the start of a turn once the one-hour cache has expired」 | |

<a id="consequences"></a>

## 后果

- 好处：Andy 只看一个地方；判断都由看得到全部上下文的主模型做；几件事并行，回复不被后台挤住；每次开口或不开口都有记录。
- 代价：主对话上下文更长，靠子线程分走重活、外来事件只放简要、压缩和清理控制；子线程同时跑得越多，运行位越不够，要在生产机实测后调大；删旧对话后，上线前的记忆没有出处，记忆线程“翻原话”查不到上线前的内容。
- 被取代：ADR 0184、0255、0264、0273、0274、0277、0278。ADR 0230 的感知分来源检查和条数上限、ADR 0244 的推送种类清单、ADR 0257 决定 3 里“后台发起的一轮读过外来内容后不做”那一行（改成问）按本决定修改，其余不变。
- 后续：分五步上线，每步一个 PR，顺序和验收见[规格的分步上线](https://github.com/sixianli/himawari-agent/blob/b6fa2255f19243ffdc9ba2c762a9131756a57654/docs/execution/specs/2026-11-24-main-thread-subthreads-inbox-design.md#steps)；编码由单独的线程做；App 界面交苹果端设计线程。

<a id="links"></a>

## 出处

- [SOURCE: https://github.com/sixianli/himawari-agent/blob/b6fa2255f19243ffdc9ba2c762a9131756a57654/docs/execution/specs/2026-11-24-main-thread-subthreads-inbox-design.md]
- [SOURCE: docs/product-vision.md]
- 一手资料：Anthropic always-on agents、多代理研究系统、上下文编辑和压缩文档，Claude Code 待办工具和 agent teams 文档，Meta Muse 两篇公开文章，OpenAI 定时任务帮助页；网址和原话见规格的[业界怎么做](https://github.com/sixianli/himawari-agent/blob/b6fa2255f19243ffdc9ba2c762a9131756a57654/docs/execution/specs/2026-11-24-main-thread-subthreads-inbox-design.md#industry)和各节。
