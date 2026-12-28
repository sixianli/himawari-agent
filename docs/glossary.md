---
status: active
supersedes: ""
superseded_by: ""
date: "2026-11-02"
covers: ".agents/instructions/prompt-prefix.md, scripts/check-glossary.mjs"
verified_at: "7c8521fe5f55e7dd57c5bd52badd16eef647502e"
---

# Himawari 词表

<a id="contents"></a>

## 阅读导航

- [这份词表管什么](#scope)
- [词表](#terms)
- [不改的地方](#not-renamed)
- [怎么加新词或改名](#how-to-change)

<a id="scope"></a>
## 这份词表管什么

同一个东西，整个系统只用一个名字。名字是 Andy 在 2026-11-02 定的（来源：项目聊天里他对 9 个称呼的确认，以及他同意的调整：第 1 条改成“系统没存下的记忆”，主动提醒的统计加上限定词，Gmail 检查那一栏改叫“提醒检查记录”）。

这份词表是 `npm run check:glossary` 的唯一数据来源：检查脚本读下面表格的“旧叫法”一列，在三种语言的界面文案、`AGENTS.md`、`.claude/rules/`、`.agents/instructions/` 和现行文档里搜这些词，搜到就失败。检查的范围和例外写在 `scripts/check-glossary.mjs` 开头；新词表项不用改脚本。

[↑ 回到阅读导航](#contents)

<a id="terms"></a>
## 词表

“新名”一列的反引号里是三种语言（中文、英文、日文）的名字；“旧叫法”一列反引号里的写法一旦在检查范围内出现就报错。“检查范围”写“全部”表示扫描检查范围内的所有文件，写“仅界面”表示只扫描三种语言的界面文案（这些词在历史规格里是工程上“候选改动”的意思，不改）。

| 编号 | 新名 | 旧叫法 | 含义 | 检查范围 |
| --- | --- | --- | --- | --- |
| 1 | `系统没存下的记忆` `Memories the system chose not to save` `システムが保存しないと判断した記憶` | `捕获候选` `记忆候选` `候选记忆` `被放弃的记忆` `想存但没存的记忆` | 系统自己判断后不存的记忆。你亲手点了拒绝的不算在内，因为那是你自己的决定 | 全部 |
| 2 | `待你确认的记忆` `Memories awaiting your confirmation` `確認待ちの記憶` | `等你确认的记忆` `待审批候选` | 系统想存、等你点头的记忆 | 全部 |
| 3 | `决策记录` `Decision record` `判断の記録` `提醒检查记录` `Reminder check record` `リマインダー確認の記録` | `决策账本` `决策日志` `Decision log` | 决策记录是 Himawari 每次拿主意（提醒还是沉默、记还是不记、合并还是作废）留下的一行。提醒页里原来只列 Gmail 检查的那一栏，叫提醒检查记录 | 全部 |
| 4 | `每天打分` `Daily rating` `毎日の採点` | `待评价区` `每日审阅清单` | 你每天花约 2 分钟给 Himawari 的决定打分的区域 | 全部 |
| 5 | `做对了` `不该做` `该做没做` `Right call` `Shouldn’t have done it` `Should have done it` `正しかった` `やるべきではなかった` `やるべきだった` | `没必要` `该说没说` `Not needed` `Should have told me` `useful {Useful}` `役立った` `不要だった` `知らせてほしかった` | 打分的三个选项。数据库里存的值 `useful`、`unneeded`、`missed` 不变 | 全部 |
| 6 | `没提醒的邮件` `Emails with no reminder` `通知しなかったメール` | `筛掉的邮件` `最近 7 天筛掉` `抽查清单` `抽查记录` `"抽查"` `“抽查”` `邮件审计` `リマインドから外した` | Himawari 判断不用提醒、没放进提醒页的邮件 | 全部 |
| 7 | `整理记忆` `Memory tidy-up` `記憶の整理` | `每日整理` `Daily tidy-up` `毎日の整理` | Himawari 每天合并、作废、归档记忆的那件事，也是记忆页里对应的筛选名 | 全部 |
| 8 | `主动提醒总次数` `恰当的提醒` `多余的提醒` `漏提醒（你查过的邮件里）` `Total proactive reminders` `Appropriate reminders` `Unneeded reminders` `Reminders it missed (in emails you checked)` `自発的なリマインダーの総数` `適切なリマインダー` `余計なリマインダー` `見逃し（確認したメールの中）` | `已审样本内漏报` `漏报` `误扰` `没开口` `"开口"` `“开口”` `Spoke up` `Unwanted` `Missed (in reviewed sample)` `確認済みの中の見逃し` | 主动提醒的四个统计。恰当 = 你打了“做对了”；多余 = 你打了“不该做”；没打分的两边都不算；漏提醒只算你查过的邮件 | 全部 |
| 9 | `系统主动提醒` `Proactive reminders` `自発的なリマインダー` | `主动提醒` `主动检查` `主动闭环` | Himawari 读邮件后自己发现并发出的提醒，与你让它设的定时提醒（叫“提醒”）区分。新名里带“主动提醒”的写法（系统主动提醒、主动提醒总次数）不算旧叫法，单独写的“主动提醒”才算 | 全部 |
| 10 | `遮盖` `Redaction` `マスキング` | `脱敏` | 把敏感信息换成固定占位的动作 | 全部 |
| 11 | `待采纳的改进` `Improvements awaiting adoption` `採用待ちの改善` | `自我改进候选` `Self-improvement candidates` `自己改善候補` | 自我改进里等你决定采不采纳的那一项 | 仅界面 |
| 12 | `草稿未发布` `the draft was not published` `下書きは公開されませんでした` | `候选未发布` `the candidate was not published` `候補は公開されませんでした` | 文件版本冲突时，已写好但没有发布的修改 | 仅界面 |
| 13 | `拆成一条条` `Split into items` `項目に分ける` | `整理成一条条` | 记忆页里把一段话拆成多条记忆的按钮 | 全部 |
| 16 | `提醒得对` `不该提醒` `不提醒是对的` `该提醒没提醒` `不存是对的` `该存没存` `存对了` `不该存` `整理得对` `不该整理` `Right to remind` `Shouldn’t have reminded` `Right to stay silent` `Should have reminded` `Right not to save` `Should have saved` `Saved correctly` `Shouldn’t have saved` `Right tidy-up` `Shouldn’t have tidied` `通知は正しかった` `通知すべきではなかった` `通知しないのが正しかった` `通知すべきだった` `保存しないのが正しかった` `保存すべきだった` `正しく保存した` `保存すべきではなかった` `整理は正しかった` `整理すべきではなかった` | `做对了的比例` `不该做的比例` `该做没做的比例` | 每一类决策的对错用自己的说法：读完邮件提醒了你是“提醒得对 / 不该提醒”，读完邮件没提醒是“不提醒是对的 / 该提醒没提醒”，系统没存下的记忆是“不存是对的 / 该存没存”，已存的记忆是“存对了 / 不该存”，整理记忆是“整理得对 / 不该整理”。分母都是你评过的条数，评过的少于 5 条写“样本不足” | 全部 |
| 18 | `读完邮件提醒了你` `读完邮件没提醒` `Read mail and reminded you` `Read mail, no reminder` `メールを読んで通知した` `メールを読んで通知しなかった` | `这次检查没提醒` `Check with no reminder` `リマインドしなかった確認` | Himawari 每 15 分钟读一次新邮件；读完后提醒了你的那几次，和读完觉得都不用提醒的那几次。用在每天打分的标签上，单位是“一次读邮件”，不是一封邮件 | 全部 |
| 19 | `记忆体检` `Memory checkup` `記憶の点検` | | 每天打分区里的一组：每周一挑出可能有问题的记忆（两条说法不一样、很久没用过、系统把握不大、来源已不可查），你可以确认、删除或合并，处理后能撤销 | 全部 |
| 20 | `模型预评` `一致率` `Model pre-rating` `Agreement rate` `モデルの事前採点` `一致率` | | 每天打分的条目，Himawari 先让一个低价模型按同样的选项（加一个“拿不准”）评一遍，单独存放，不写进你的评价；和你的评价意见一致的比例叫一致率。一致率够高、你又打开了减量时，模型评“有用”且有把握的条目可以不再给你看 | 全部 |
| 21 | `回看对话` `Conversation review` `会話の振り返り` | `做梦记忆` `记忆做梦` `Memory dreaming` | Himawari 在后台重读过去的对话，补记当时漏记的事、标出已被新说法取代的旧记忆、把记歪了的照原话改正；每回看一段对话算一次，记忆页“整理记忆”筛选里能看到并整批撤销 | 全部 |
| 22 | `感知记录` `Perception record` `感知の記録` | | 设备替你感知到的一件事：听到的一句话、到过的一个地方、屏幕上或网页上的一段文字、一条短信、当时的电量和网络等。它不属于任何对话，Himawari 要用时通过 `perception_read` 工具去读；同一段时间里的几条感知记录合成“一段经历” | 全部 |
| 23 | `主对话` `Main conversation` `メインの会話` | | App 和网页里唯一的那个对话：你的话和她的话都在这里，没有新建对话的入口。她主动说的话也在这里，有可点的下一步时写在那句话下面，叫选项；她和后台子线程之间的往来不显示 | 全部 |
| 24 | `后台在办` `In the background` `バックグラウンドで対応中` | | 主对话顶上那一条：她开的子线程里还没做完的有几件。手机上点开是“任务”页，“正在做”那一段看每件大事的计划、做到第几步、花了多少（ADR 0419）；子线程只能看，不能打字 | 全部 |
| 25 | `同意卡片` `要你同意` `Approval card` `Needs your OK` `承認カード` `確認が必要です` | | 主对话里要你点头的那张卡片：写明来源、程序写的真实动作和明细，可选这次同意管多久（只这一次、这件事里、几天内、以后都行），花钱只能“只这一次”。界面上它取代了原先的审批卡和提议 | 全部 |
| 26 | `她的页面` `Her page` `彼女のページ` | | 点主对话顶上她的头像打开的那一页：她记得的、定时、用量和上限、同意过的事、通知、隐私、设备都从这里进 | 全部 |
| 27 | `收件箱` `Inbox` `受信箱` | `想一想收件箱` `想一想入口` `Think inbox` | 所有新发生的事（主人的消息、邮件、提醒、对话之间的消息）先写进的那一张表，由一个工人按对话分批交给 Himawari 处理；数据库表名是 `inbox_events` | 全部 |
| 28 | `欠着的事` `Still owed to you` `まだできていないこと` | | 你要过、Himawari 当时差一样本事（一个工具、一项技能、一个接上的应用或一台设备）才没办成的事。有了那样本事，Himawari 回来问你一次还要不要；数据库表名是 `owed_things` | 全部 |
| 29 | `聊天软件` `Chat Apps` `チャットアプリ` | | 能一对一找 Himawari 的别家聊天软件，现在只有 LINE。在“数据和应用”里连上；在那边说的话进主对话，回答发回那边，要点头的只在 App 里点（[ADR 0388](adr/0388-ask-himawari-one-to-one-from-wechat-and-line.md)）。库里的表叫 `chat_app_connections`、`chat_app_messages`、`chat_app_turns`、`chat_app_deliveries` | 全部 |
| 30 | `在等工具恢复的事` `Waiting for a tool` `ツールの復旧待ち` | | 你要的事卡在一个一时坏掉的工具上、又没有别的路。程序隔一阵替它把失败的那一步再试一次，好了就带着你的原话回主对话接着办，过了没用的时间就不再试（[ADR 0400](adr/0400-a-job-is-over-only-when-something-real-shows-how-it-ended.md)）。和“欠着的事”的分别：那边是还没有这样本事，这边是本事有、一时用不了；数据库表名是 `tool_recovery_waits` | 全部 |

[↑ 回到阅读导航](#contents)

<a id="not-renamed"></a>
## 不改的地方

- 数据库列和存的值（例如 `discarded`、`memory_candidate`、`owner_rating`）、接口操作名、代码标识符：改它们要迁移，会让旧数据对不上，而且用户看不到。
- 已经通过的 ADR 正文和归档文档：历史记录不重写，在这里记“旧叫法 → 新叫法”即可。
- `docs/product-vision.md`：只有 Andy 能改愿景正文，他的原话不受词表约束，所以这个文件不在检查范围内。
- 已冻结的设计原型（`docs/assets/`）、照着操作的 Runbook（`docs/runbooks/`）和已做完的实施计划（`docs/execution/plans/`）：原型是定稿截图的源文件，Runbook 改文字前要对照它的 `Authoritative Sources` 核对步骤，计划是还没删掉的旧任务清单，不再新建，做完就删除。
- 发给模型的提示词和工具结果文字：已发出的内容只能往后追加（见 [prompt-prefix.md](../.agents/instructions/prompt-prefix.md)），不为改名而改动。

[↑ 回到阅读导航](#contents)

<a id="how-to-change"></a>
## 怎么加新词或改名

1. 在上面的表格加一行或改一行：新名写进“新名”列，不再用的写法写进“旧叫法”列。旧叫法要写完整的词，不要写“候选”“整理”这样会误伤别的意思的单字词。
2. 改掉检查范围内所有出现旧叫法的地方，运行 `npm run check:glossary`。
3. 改界面文案时，中、英、日三份一起改。

[↑ 回到阅读导航](#contents)
