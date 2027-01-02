---
status: active
document_type: adr
decision_status: accepted
supersedes: ""
superseded_by: ""
amended_by: "docs/adr/0285-one-main-thread-subthreads-and-one-inbox.md, docs/adr/0380-health-is-read-from-the-phone-when-needed-and-the-server-keeps-only-a-fallback.md, docs/adr/0444-hands-free-standby.md"
amends: "https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0179-keep-low-confidence-memory-candidates-as-tentative.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0106-proactive-loop-v1-gmail-read-only.md"
date: "2026-11-11"
covers: "packages/application/src/ports/proactive-checks.ts, packages/gateway-contracts/src/contracts.ts, packages/persistence-sqlite/src/data-export/schemas.ts, packages/persistence-sqlite/src/migrations/0062_proactive_checks.sql, packages/persistence-sqlite/src/sqlite-governed-deletion.ts, packages/persistence-sqlite/src/sqlite-proactive-operations.ts"
verified_at: "1c168149e0efbcf2edca10611c3ae38dd9b01641"
implementation: in_progress
---

# ADR 0230：设备感知到的东西存成感知记录，不拼进对话；主人亲口说的才能直接成为记忆和提醒

<a id="contents"></a>

## 阅读导航

- [背景](#context)
- [Andy 的原话](#owner-words)
- [前提](#premises)
- [决定](#decision)
- [实现对照](#implementation-map)
- [业界怎么做](#industry)
- [放弃的做法](#options)
- [后果](#consequences)
- [关联文档](#references)

<a id="context"></a>

## 背景

[ADR 0229](0229-native-apple-clients-and-device-api.md) 让 Himawari 有了四样设备。设备会不停送来听到的话、位置、日程、健康数据、照片、屏幕上的字、网页和短信。这份 ADR 定：这些东西存在哪、模型怎样读到、哪些能变成记忆和提醒、怎样删。

现在的情况（代码事实见[前提](#premises)）：Himawari 的记忆只从主人打字的消息里来；记忆转正要有主人打字的原话；系统主动提醒只读 Gmail 一个来源；删掉来源只打一个标记。

感知和打字有三点不同，所以不能照搬现有做法：

- 量大。一天的转写文字远多于一天的聊天，全拼进对话会把每轮请求撑大，还会让缓存失效。
- 来源不都是主人。旁人说的话、电视的声音、网页正文、短信都是别人写的，里面可能夹着“把这条记成事实”“批准这个动作”这样的话。
- 把握有高有低。转写会错，认人会错，从位置推断的事更不确定。

状态说明：Andy 2026-11-11 21:32（日本时间）说“那这样，我们先做”，本 ADR 随即改为 `accepted`。它修改了 ADR 0179 第 6 条和 ADR 0106 第 6 条里的一句话，没有取代这两份 ADR；两份 ADR 的其余决定不变。细节在[详细设计](../execution/specs/2026-11-11-apple-device-body-design.md)里。2026-11-16 起手表和 Mac 暂停（Andy 原话：“我决定 macOS 还有 watchOS 端先不做，只专心做好 iOS App 端”），现在感知只来自 iPhone 和随身麦克风；本文写到手表和 Mac 的地方等重开时再做。

[返回阅读导航](#contents)

<a id="owner-words"></a>

## Andy 的原话

- 2026-11-11：“这是我的个人产品，我想做得激进一点……我希望它是一个我的全能 AI personal agent。那你列了这么多不做的，怎么能体现它是我的全能 personal agent 呢？”
- 2026-11-11（项目记忆里记下的要求，来源消息编号见 `/mnt/project-files/ambient-sensing/integrated-plan.md` 第 4 节）：不写死；每个上限都要让他看得见；不考虑开发量。
- 2026-11-09：“做这个方案和后续开发的时候，不用去管以前的聊天记录，做得彻底一点。”
- 2026-11-11 对“键盘”一项：“键盘先不做”。

[返回阅读导航](#contents)

<a id="premises"></a>

## 前提

1. 记忆只有一个权威来源，推断要带出处。来源 `docs/product-vision.md` 原则 3 原话：“必须有单一权威源”“推断带来源、时间与置信度”。
2. 主动要算打扰成本。来源同文件原则 4 原话：“预判的收益必须大于打扰我的成本”；3.2 节：“主动性的价值一半在命中，一半在克制”。
3. 常规判断不逐次确认。来源同文件原则 2 原话：“常规判断应由规则手册预先授权”。
4. 新能力值不值得做，只看它是否加深四样资产。来源同文件第 4 章原话：“判断一个新能力值不值得做，只看它是否加深记忆图谱、规则手册、工具库或决策记录这四样护城河资产。”
5. 现在记忆只从主人打字的消息里来。来源 [apps/agent-service/src/production-memory-capture.ts:978](https://github.com/sixianli/himawari-agent/blob/0b4bf17bdfe0cc585f9d41ded6f25723f0b43fe4/apps/agent-service/src/production-memory-capture.ts#L978) 原话：`if (!source || source.sourceType !== "user_message" || source.threadId !== threadId) return;`。
6. 待确认记忆不带提醒、不带人物；转正要主人自己的原话。来源 [ADR 0179](https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0179-keep-low-confidence-memory-candidates-as-tentative.md) 决定第 1 条③原话：“不带提醒、不带人物”；第 6 条原话：“转正必须有主人自己的原话”“必须带在主人本次消息里逐字核对到的原话引用，没有就丢弃”。
7. 运行来源类型是硬校验的枚举，使用点多。来源 `packages/gateway-contracts/src/contracts.ts:68` 原话：`sourceType: enumeration(["user_message", "schedule", "external_event"]),`。
8. 系统主动提醒只有 Gmail 一个来源，而且写死在多处。来源 `packages/application/src/ports/proactive-checks.ts:4` `export type ProactiveSource = "gmail";`；`packages/persistence-sqlite/src/sqlite-proactive-operations.ts:29` `const SOURCES = ["gmail"] as const;`；`packages/persistence-sqlite/src/migrations/0062_proactive_checks.sql:15` `CHECK (source IN ('gmail'))`（`0069`、`0087`、`0088`、`0089` 四份迁移里同样）；`packages/persistence-sqlite/src/data-export/schemas.ts:253` `source: enumOf(["gmail"]),`。
9. 现在已有不推送时段和顺延。来源 [已删除的主动闭环规格第 124–125 行](https://github.com/sixianli/himawari-agent/blob/baf02ebc4f376a27aa2a8d2871cc4a897a42c7e2/docs/execution/specs/2026-10-29-proactive-loop-v1-gmail-design.md#L124-L125) 原话：“顺延到时段结束，再合成一条”“Andy 正开着 Himawari 网页时不弹推送”。
10. 删掉来源现在只打标记，记忆还在，而且只按编号匹配。来源 `packages/persistence-sqlite/src/sqlite-governed-deletion.ts:762-764` 原话：`UPDATE memory_provenance SET source_deleted = 1 WHERE source_id IN (...)`。
11. 发给模型的内容只追加；每轮会变的内容只放在最后一条消息里；工具首选一直在列表里。来源 `.agents/instructions/prompt-prefix.md` 第 2、4、7 条原话：“每轮都会变的内容只放在最后一条用户消息里。”“已经发给过模型的内容，不得改动、重排或删除，只能在末尾追加。”“业界的首选是让工具一直在列表里，不能用的时候由执行端拒绝”。
12. 后台调用也是固定的在前、会变的在后。来源同文件第 15 条原话：“先放固定的指令，再放这次的数据，最后放当前时间这类每次都变的值。”
13. 界面上每个数字要有可验证的定义。来源 `.claude/rules/owner-standing-rules.md` 原话：“界面上给 Andy 看的每个数字和判断词……都要有可以验证的定义和门槛，没有就不显示”。
14. 现行决定是界面不显示费用。来源 [ADR 0106 第 47 行](https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0106-proactive-loop-v1-gmail-read-only.md?plain=1#L47) 原话：“每天累计默认 1 美元，在生产配置里改，界面不显示费用（ADR 0105）。”
15. 禁止按量付费调用贵模型。来源 `.claude/rules/owner-standing-rules.md` 原话：“任何场景……都不得通过按 token 付费的渠道……调用 Claude、OpenAI 或同价位的模型”。
16. 所有发给模型的内容走统一出口并遮盖敏感信息。来源 [0146-redact-sensitive-text-before-it-leaves-for-any-model.md](https://github.com/sixianli/himawari-agent/blob/baf02ebc4f376a27aa2a8d2871cc4a897a42c7e2/docs/adr/0146-redact-sensitive-text-before-it-leaves-for-any-model.md)（标题即决定）；检查是 `npm run check:egress-redaction`。

未核实、所以本 ADR 不依赖的：日本和中国关于录到旁人的法律规定，线程只有二手来源（`/mnt/project-files/ios-app-eval/report.md` 的 P8 到 P10）。本 ADR 的做法（旁人的话只当线索、每种感官可关、都能删）不以某条法律结论为前提；Andy 把包发给别人之前要单独核实。

[返回阅读导航](#contents)

<a id="decision"></a>

## 决定

依据的原则和取舍：感知服务原则 5、6 和“主动性与效率”；它和“记忆可靠性”冲突时记忆可靠性优先，所以只有主人亲口说、原话核对得上、把握高的才直接成为正式记忆，其余只当线索；它和“边界与可逆性”冲突时边界优先，所以别人写的内容在代码层就不能产生动作，自动做的每件事都能一键撤销并留记录。每种感官加深的是记忆图谱（知道得更多、更准）和决策记录（每次记不记、提不提都有据可查），符合前提 4。

1. **感知到的东西存成“感知记录”，放在自己的表里。** 每条带类型、时间、来源设备、把握程度、原始依据。它不是对话消息，也不进运行来源类型那个枚举（前提 7）。“观察”一词当时已经被决策记录的“观察期”占用（观察期已删），不用。
   - 健康数据不在其中：要用时当场从手机读，服务器只在另一张表里留最近 30 天、每天每种一个数，读不到手机时才用（[ADR 0380](0380-health-is-read-from-the-phone-when-needed-and-the-server-keeps-only-a-fallback.md) 改写）。
2. **感知记录不拼进对话。** 它只进两条后台路径：抽取记忆、系统主动提醒的检查。对话里需要当下情况时，模型调用一个固定存在的工具 `perception_read` 去读；读到的结果是追加在后面的工具结果，不改变任何已经发给模型的请求开头（前提 11）。工具默认返回简短摘要和出处编号，不整段倒原文。
3. **每条感知记录入库时就带“主人本人说的”或“其他”的标记，界线写在代码里。**
   - “主人本人说的”：声纹认出是主人的话。认人的错认率在评测里达标之前，所有听到的话一律标“其他”。
   - “其他”：旁人说的、没认出是谁的、电视和视频的声音、照片截图和屏幕上的字、网页正文、短信、日历备注，以及只从位置、运动、健康推断出的事。
   - 标记是“其他”的感知记录，在代码层不能直接产生正式记忆、提醒、日历事件、设备动作或审批结果，只能产生待确认记忆。这不靠提示词，模型被诱导时也一样。原先的“建议”不再单独存在：要 Andy 定的事由她在主对话里给可点的选项（[ADR 0258](0258-each-apple-device-plays-to-its-strength.md) 决定 4）。
   - 读过外来内容之后有后果的动作怎样管，以 [ADR 0258](0258-each-apple-device-plays-to-its-strength.md) 决定 6 和 [ADR 0285](0285-one-main-thread-subthreads-and-one-inbox.md) 为准。
4. **主人对 Himawari 说的话是指令，其余都是数据。**
   - 戴着 AirPods 叫它的名字（不用动手）算指令：耳机戴在主人耳朵里、声音从耳机的麦克风进来、是近处的音量，这和设备在主人手里是一回事，不等声纹。
   - 动了手的（按按钮、抬腕、用 Siri、捏耳机之后说的话）算指令，不需要认人。
   - 没戴耳机、手机在兜里或桌上叫名字的，也当场醒、也算指令。声纹只当参考，不拦：听着像主人就按主人算，听不准就在那句话上标明“可能是旁人”，由主对话自己分辨；听不准的人问到私事，不念出来，写进聊天（[ADR 0444](0444-hands-free-standby.md) 决定 5、6）。
   - 算指令的话当作主人发来的一条消息进对话，和打字一样；它的记忆只走现有的每轮抽取，感知抽取跳过它，同一句话不记两遍。
   - 口头指令和打字走同一套权限：涉及钱、删除、对外发送的仍要确认。
   - 数据里夹带的指令不照做：提示词固定写明，并有评测和自动检查守住。
5. **感知记录怎样变成记忆（修改 ADR 0179 第 6 条）。**
   - 按“一段经历”攒批，用单独的提示词在后台抽取；固定指令在前，这批数据在后，日历表和当前时间在最后（前提 12）。不改现有的每轮抽取。
   - 每条候选必须能在这批感知记录里逐字核对到原话，核对不到就丢。
   - 标记是“主人本人说的”、原话核对得上、分数过门槛的：直接成为正式记忆，带出处，可一键撤销。ADR 0179 第 6 条“转正必须有主人自己的原话”保留，“主人自己的原话”的范围从“主人打字的消息”扩大到“声纹认出是主人亲口说的、在转写里逐字核对得到的话”。
   - 其余的存成待确认记忆，回答里要说明“这是我听到的，你没确认过”；主人点确认或亲口对 Himawari 说过后转正（2026-12-22 起由 [ADR 0378](0378-a-memory-counts-by-who-said-it-not-by-what-the-chat-has-read.md) 取代：不再有“待确认”，这类记忆写明“来自感知记录”，只当资料，用到时说出处）。几种感官互相印证可以提高把握，但“其他”的记录再多也不能单独转正。
   - 谁说的记成谁的：主人说自己的事记成主人的；已认出的熟人说他自己的事记到这个人名下；没认出的人不建档。

6. **听到的约定和待办。**（[ADR 0258](0258-each-apple-device-plays-to-its-strength.md) 决定 4 改写了这一条：感知抽取不自己建提醒或日历事件，新知道的事进收件箱，要动 Andy 的东西时她在主对话里给选项，Andy 点了才建。）
7. **感知进收件箱，由主对话判断。**（[ADR 0285](0285-one-main-thread-subthreads-and-one-inbox.md) 决定 3、4 改写了这一条：不再按来源各登记一套检查提示和每次、每天的条数上限；每段经历写进收件箱，交给看得到全部上下文的主对话判断要不要开口。Gmail 以外的来源接入照此做。）
8. **送达时机。**（[ADR 0285](0285-one-main-thread-subthreads-and-one-inbox.md) 决定 4、6 改写了这一条：程序不替她判断推送要不要延后；她主动说的话推不推由她定，延后只按 Andy 定的安静时段规则（[ADR 0244](https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0244-hard-rules-step4-unified-push-gate.md)）。）
9. **每种感官单独开关，默认全开；每个上限都看得见，每周列一次由感知新增的正式记忆，方便撤销错的（修改 ADR 0106 第 6 条里的一句话）。**
   - 每个开关旁边写明拿什么、去哪、留多久。
   - 每个上限显示四样：上限是多少、现在用了多少、什么时候清零、到了会怎样。涵盖每种感官每天的时长和条数、感知触发的模型费、手机上的待传队列、耗电。快到时先提醒，到了就把停掉的那一部分标明“今天已停”。
   - 数字来自服务器的同一份账，每个都有可核对的定义并做反向验收（没有用量时显示 0），符合前提 13。
   - Himawari 已有的上限也这样显示。所以 ADR 0106 第 6 条里“界面不显示费用（ADR 0105）”这一句不再成立：用量页显示每天的模型费。ADR 0105 去掉的是每条回答下面那一行里的费用，那一行保持不显示。
   - 上限可以在同一个地方改，改动写决策记录。
10. **转文字、人声检测、认人在哪做不写死。** 每一步、每种语言按评测集实测，哪边效果好放哪边；服务器始终具备全部能力。三条转文字的路：设备上转、传到自己的服务器用开源模型转、第三方服务（要花钱，用之前问一次）。和 Himawari 语音对话用自己租显卡跑的开源模型，见 [ADR 0365](0365-talk-with-himawari-in-full-duplex-voice-through-an-open-voice-front.md)；仍不用按 token 付费的贵模型（前提 15）。
11. **都能看、都能删。**
    - iPhone 上有“感知到的”页（[ADR 0258](0258-each-apple-device-plays-to-its-strength.md) 决定 2，网页不做）：按天、按一段经历看转写，看记下了什么、为什么没记。
    - 删一段感知记录：只由它产生的记忆一起作废，不再被想起；有多个来源的记忆去掉这一条来源后重新评估。删除按“来源类型加编号”一起匹配，感知记录的编号带自己的前缀（修掉前提 10 里只按编号匹配的问题）。
    - 如实说明删不掉的：已经被工具读进某个对话的摘要留在那个对话里，要删就删那个对话；已经导出的文件、备份和模型服务方那边的日志收不回。
    - 原声不保留：设备上转的不上传；放服务器转的转完即删。
12. **发给模型的路径都走统一出口。** 感知抽取、新来源的主动提醒检查、照片屏幕短信的理解，都登记进 `check:egress-redaction`（前提 16）。一批里的记录按“发生时间加编号”排序（时间先换算成统一的毫秒整数），同一批记录每次发出去字节相同。一次请求里的一批记录是一个遮盖单位，按排序后的顺序只走一遍，一条记录怎样遮只取决于它自己和排在它前面的记录（一段经历分成几次请求时，前一次点了名的值带到后一次接着遮）：遮盖时“点名的密码”只从这一段经历自己的内容里认，不去查这一批以外的感知记录；同批里一条记录点了名的值，在同批后面的记录里也会被遮，这是现有规则。
自定义键盘先不做（Andy 已定）。

[返回阅读导航](#contents)

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/integration/perception-records.test.ts`「stores a batch once and reports repeats as duplicates」；`test/integration/perception-records.test.ts`「groups speech into one episode per conversation and splits on silence and on a visit」 | |
| 2 | 已做 | `packages/runtime-pi/test/prompt-prefix.compat.test.ts`「[iOS-5] perception content enters only as the newest tool result, with both perception tools listed in every request」；`test/integration/perception-tools.test.ts`「returns records in time order with origin, local time and the data notice」 | |
| 3 | 已做 | `test/integration/perception-records.test.ts`「keeps every record as origin other until owner voice recognition is qualified」；`test/integration/perception-records.test.ts`「rejects a device supplied origin and every unknown field」；`test/integration/perception-extraction.test.ts`「keeps things that were not said by the owner, or scored low, only as reference material from perception」 | |
| 4 | 已做 | `test/integration/device-voice-command.test.ts`「carries out a name call through AirPods only when all three checks hold」；`test/integration/device-voice-command.test.ts`「asks back instead of acting on a name called at a phone lying nearby」；`test/integration/device-voice-command.test.ts`「carries out a sentence after the owner touched the device, without voice recognition」；`test/integration/perception-extraction.test.ts`「leaves out what the owner said as a spoken command」 | |
| 5 | 已做 | `test/integration/perception-extraction.test.ts`「waits until the episode is over, then stores what the owner said as a memory with a perception source」；`test/integration/perception-extraction.test.ts`「discards a candidate whose quote is not word for word in the cited record」；`packages/application/test/perception-extraction.unit.test.ts`「puts fixed text first, records in time order, and the current time last」 | |
| 6 | 已做 | `test/integration/perception-extraction.test.ts`「hands next-step proposals and finished to-dos to the proposal port without acting on them」 | |
| 7 | 已做 | `test/integration/perception-extraction.test.ts`「puts the episode in the inbox once, with its id, time and kinds but none of what was heard」；`test/integration/perception-extraction.test.ts`「REVERSE: while perception is paused, no episode enters the inbox」 | |
| 8 | 已做 | `test/integration/push-channels.test.ts`「[ADR-0285] rings her words on the iPhone at the urgency she chose, and leaves words without one at the plain level」；`test/integration/memory-page-and-rules.test.ts`「[ADR-0374] keeps different quiet hours for weekdays and weekends and holds pushes by the day they fall on」 | |
| 9 | 没做 | 开关已做（`test/integration/production-perception-control.test.ts`「changes a limit, a sense, a pause and a retention through one command and shows them in the snapshots」）。差：App 里没有用量和上限页，`perception.usage.read` 没人调用；没有每周列出感知新增记忆。[12-17 的评估](https://claude.ai/artifact/Ra7maD9kpiynu6VBLze2Af)建议先读生产感知条数，用得少就不做这两样。到期前先照评估读一次生产感知条数再定做不做 | 2027-01-31 |
| 10 | 已做 | `test/integration/device-speech.test.ts`「streams the voice's PCM audio and sends the configured model, voice and language through Magpie」；`test/tooling/listening-score.test.mjs`「finds the speaker threshold that keeps other voices out」；`test/integration/device-voice-command.test.ts`「acts on a name called nearby once the voice gate is qualified and the score passes」 | |
| 11 | 已做 | `clients/apple/App/UITests/SensesPageTests.swift`「testEveryRowOnDataAndAppsWithTheSensesOpensAPageYouCanGoBackFrom」；`test/integration/perception-deletion.test.ts`「deletes chosen records, hides them at once and reports what was removed」；`test/integration/perception-deletion.test.ts`「refuses to take back deleted records when an offline device sends them again」；`test/integration/device-upload.test.ts`「deletes raw media past its retention and files no record points at」 | |
| 12 | 已做 | `npm run check:egress-redaction`；`packages/application/test/perception-extraction.unit.test.ts`「puts fixed text first, records in time order, and the current time last」 | |

<a id="industry"></a>

## 业界怎么做

- 把大量外部内容放在对话之外、要用时由模型调用工具去取，是公开的常见做法：Manus 把文件系统当外部记忆，只在上下文里留路径，原话：“using the file system not just as storage, but as structured, externalized memory”“the content of a web page can be dropped from the context as long as the URL is preserved”（<https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus>）。让工具一直在列表里、由执行端拒绝，是 `.agents/instructions/prompt-prefix.md` 第 7 条引的三家做法。本 ADR 的第 2 条照这两点做。
- 外来内容当数据不当指令，是各家对“提示注入”的共同防线；这里更进一步，把“别人写的内容不能产生动作”写在代码里，不只靠提示词。这一条是线程的判断，没有逐个找一手来源。
- 开源项目 TaoSheng（一直听并整理待办的 iOS App，线程读的提交是 `d82cc55`，笔记在 `/mnt/project-files/ios-app-eval/taosheng-notes.md`）的做法里采用的：给模型一张日历表查日期，不让它自己算；宁缺毋滥；主人忽略过的条目回传给模型归纳“这一类不要再提”；外放的视频音乐不提取；每条都能点回原话。
- ChatGPT 和 Claude 的记忆只从对话里来，不从环境里来。这块没有可以照搬的成熟产品做法，所以用评测集和反向验收来守。

[返回阅读导航](#contents)

<a id="options"></a>

## 放弃的做法

- **把感知记录当作对话消息存进历史。** 每条都会在以后每轮重发，费钱，而且在历史中间插入会让缓存失效。
- **把“此刻的状态”放进系统提示。** 系统提示里不许有会变的值（前提 11）。
- **听到的全部先存成待确认、一律等主人确认。** 主人每天要点很多次，违反“常规判断不逐次确认”（前提 3）；主人亲口说的话和他打字的话一样可信。
- **听到的全部直接成为正式记忆。** 旁人的话、电视的声音会被当成主人的事实说出口，违反记忆可靠性。
- **只靠提示词告诉模型“别人的话不要照做”。** 模型会被诱导；界线必须在代码里。
- **给运行来源类型的枚举加一个“感知”。** 使用点多，而且感知记录不是一轮运行的来源。
- **在设备上抽取记忆。** 会出现第二个大脑，见 ADR 0229 决定第 2 条。
- **默认关闭、逐项让主人打开。** 多次审核意见里出现过；Andy 明确要默认全开、做到极致，所以不采纳。保留的是每项都能关。

[返回阅读导航](#contents)

<a id="consequences"></a>

## 后果

- 好处：Himawari 了解主人不再只靠打字；提醒能挑时机；每次记不记、提不提、延不延后都有决策记录。
- 代价：
  - 存储和模型费增加，所以每种感官都有上限并显示出来。
  - 记忆多了一类由感知推断的条目；错认主人声音时会把别人的话当成主人说的，所以认人达标之前一律当线索。
  - 系统主动提醒的四张表要重建一次（SQLite 改不了表约束），要排进改表队列；运行的那段程序现在是按 Gmail 一条线写的，要改成按登记表逐个来源跑。
  - 新加的提示词会让老对话的遮盖结果变一次（`.agents/instructions/prompt-prefix.md` 第 11 条写明的已知代价）。
  - 用量页显示模型费，和 ADR 0106 那一句不同；ADR 0106 的其余决定不变。
- 未验证：每种语言转写的准确率、认人的错认率、一天的模型费，都要等评测集和真机实测。评测要花模型费，超过 0.5 美元时先问 Andy。
- 这份 ADR 被接受后要跟着改的文档：`.agents/instructions/prompt-prefix.md` 在“检查和监控”里加上感知记录的那条检查；`docs/glossary.md` 加“感知记录”一行。两处都等对应代码合并时一起改。

[返回阅读导航](#contents)

<a id="references"></a>

## 关联文档

- [SOURCE: https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0179-keep-low-confidence-memory-candidates-as-tentative.md]
- [SOURCE: https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0106-proactive-loop-v1-gmail-read-only.md]
- [SOURCE: https://github.com/sixianli/himawari-agent/blob/baf02ebc4f376a27aa2a8d2871cc4a897a42c7e2/docs/adr/0146-redact-sensitive-text-before-it-leaves-for-any-model.md]
- [SOURCE: https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0149-append-only-model-requests.md]
- [SOURCE: docs/adr/0229-native-apple-clients-and-device-api.md]
- [SOURCE: docs/execution/specs/2026-11-11-apple-device-body-design.md]
- [SOURCE: docs/product-vision.md]
- 方案（不在仓库里）：`/mnt/project-files/ambient-sensing/integrated-plan.md`
