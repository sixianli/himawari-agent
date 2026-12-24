---
status: active
document_type: adr
decision_status: accepted
approved_version: "db82ec0637a9"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrPYQFSP7ii4G8nNkSN1vMzz"
approved_at: "2026-12-18T01:43:30Z"
approved_choice: "同意，照方案做"
supersedes: ""
superseded_by: ""
amends: "docs/adr/0322-one-list-of-what-himawari-did-and-how-to-undo.md"
date: "2026-12-18"
covers: "clients/apple/Sources/HimawariManage/DoneActions/**, clients/apple/Sources/HimawariCore/DoneActions.swift, apps/agent-service/src/action-entry-details.ts, apps/agent-service/src/action-undo.ts, apps/agent-service/src/production-tool-actions.ts, apps/agent-service/src/action-things.ts, apps/agent-service/src/action-reason.ts"
verified_at: 629582e79ac5f803956d67a0cb806cbed6e6a83a
---

# ADR 0356：做过的事的详情页先给东西本身，再说为什么，按钮写明撤回会怎样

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
- [实现](#implementation)

“做过的事”是 Himawari 替主人做过、可能要撤回的事的清单（[ADR 0322](0322-one-list-of-what-himawari-did-and-how-to-undo.md)）。“详情页”是在清单里点一行进去的那一页。“回顾”是 Himawari 定时把主人接下来几天的事过一遍的那一轮（[ADR 0341](0341-himawari-reviews-your-whole-situation-on-times-she-sets-herself.md)）。“撤回登记表”是服务端 `action-undo.ts` 里每种动作对应的撤回处理。可点原型：<https://claude.ai/artifact/7gAu48rnYwgLDWaSV3XPTs>（版本见决策卡）。

<a id="answers"></a>

## 两个问题的回答

**大厂和苹果怎么做、用户看到什么。**

- 苹果自己的“记录型”详情页（钱包的交易详情、提醒事项的一条提醒）都是：最上面是那样东西本身（金额和商户、提醒的内容和时间），下面是分组的事实，动作放在最下面单独一组。HIG 的提示框页说常见的、能撤回的动作不弹确认：“Avoid displaying alerts for common, undoable actions, even when they're destructive”；会删东西的按钮用系统红（<https://developer.apple.com/design/human-interface-guidelines/alerts>、<https://developer.apple.com/design/human-interface-guidelines/buttons>）。HIG 的撤销页要求让人预先知道撤回的结果：“help people predict the results of undo and redo”（<https://developer.apple.com/design/human-interface-guidelines/undo-and-redo>）。
- ChatGPT 的定时任务：点任务打开侧栏，直接看到任务内容和下次什么时候跑，在那里改、暂停、删除（<https://help.openai.com/en/articles/10291617>）。
- Claude Code 让模型给每条要执行的命令写一句说明，同意框上先显示这句说明再显示命令（<https://code.claude.com/docs/en/permissions> 的权限提示示例）。这是“动作旁边带一句模型写给人看的理由”的一手做法。
- 用户看到的：点进“建了提醒”，第一眼是提醒的全文和“12/20 周日 09:00 提醒你”；下面一块写“Himawari 回顾时自己建的”和它当时写的一句理由；最下面一个红字按钮“删除这个提醒”，点了就删，原地显示“已删除，12/20 09:00 不会再提醒你”。

**是根因还是表面修补。** 是根因。截图里的毛病（整句标题出现两次、看不到什么时候提醒、“凭什么做的”看不懂、按钮不说后果）不是排版问题，而是服务端只给记忆这一种动作准备了“东西本身”的内容，其余种类 App 手里只有一句 `建提醒: <全文>`，只能拿它既当标题又当正文；“为什么”则只给了内置授权规则的说明。所以这次改服务端给的数据，页面跟着换结构，不在现有页面上挪位置。

<a id="premises"></a>

## 前提

| 前提 | 来源 | 原话或事实 |
| --- | --- | --- |
| 导航栏标题用的是整句说明 | `clients/apple/Sources/HimawariManage/DoneActions/DoneActionPage.swift:11` | `SettingsPage(title: store.entry(entryId).map { M.doneActionDetail($0.detail) } ...` |
| 正文大标题没有别的内容时又用同一句 | 同文件 `:23` | `Text(entry.target?.text ?? entry.title ?? M.doneActionDetail(entry.detail))` |
| “建提醒”的说明把提醒全文拼在动词后面 | `apps/agent-service/src/production-tool-actions.ts:698` | `detail: detail({ zh: "建提醒", ... }, "text")` |
| 服务端只给记忆三种动作配“东西本身” | `apps/agent-service/src/action-entry-details.ts:148` | `if (!action \|\| !memory \|\| entry.state !== "done") return null;` |
| “主人说的话”只在主人发消息的那一轮才有 | 同文件 `:190` | `if (source?.sourceType !== "user_message") return null;` |
| 截图里“凭什么做的”那句是内置授权规则的说明 | 同文件 `:62-64` | `preauthorizeHimawariSideAfterExternalContent` → “只动 Himawari 自己这边，能撤回，这类事默认直接做。” |
| 提醒在“定时和提醒”里有自己的页面，编号就是提醒编号 | `apps/agent-service/src/production-timer-control.ts:84` | `timerId: reminder.reminderId,` |
| 截图这条提醒的真实来历 | 生产只读导出 run-trace（GitHub 运行 50196573399，at=2026-12-17T16:45Z） | 12/18 01:57 JST 第一次回顾那一轮：`reminder_list` → `reminder_create` → `review_schedule`，结果是不出声；它的内部记录写“之前没有任何提醒，所以我设了一条 12/20 09:00 的提醒，内容是买小玩具和 PayPay 卡截止这两件事。” |
| PR 1396 对这一页只去掉了两处 `lineLimit(6)`，批量页的“为什么”改成一句固定话 | PR 1396 对 `DoneActions/` 的改动（未合并，合并队列中） | `.lineLimit(6)` → `.fixedSize(horizontal: false, vertical: true)`；`doneActionWhy` |

<a id="root-cause"></a>

## 根因

1. **标题重复。** 服务端给每条动作只有一句“动词: 参数”的说明。详情页把它放进导航栏，又因为提醒没有“东西本身”，把同一句再当大标题。
2. **最要紧的事实缺了。** 主人点进一条提醒，最想知道“什么时候提醒我、提醒什么”。提醒时间在提醒表里，但服务端只为记忆读“东西本身”，提醒、条件任务、规则、设置、文件都没有，所以页面上只有“什么时候做的”（今天 01:57），没有“什么时候提醒”（12/20 09:00）。
3. **“为什么”答错了问题。** 主人问的是“为什么建这个”。页面答的是系统为什么允许不问就做（内置授权规则），而真实原因是“夜里回顾时 Himawari 自己判断的”，这件事主人当时也没收到通知（那一轮不出声）。服务端只会读主人消息那一轮的原话，回顾、收到邮件、定时任务这些来源都拿不到。
4. **按钮不说后果。** 按钮只写“撤回”，撤回一条“建提醒”其实是把提醒删掉，主人得自己推。

<a id="decision"></a>

## 决定

1. **详情页三块，按这个顺序：做出来的东西、为什么、动作。** 导航栏标题只写种类（提醒、作废的记忆、改了的记忆、发出的邮件……），整句内容只在第一块出现一次。去掉大标题下的“可以撤回”状态字和状态颜色。
2. **第一块是那样东西此刻的样子，由服务端现读。** 服务端按动作种类到它所在的地方读：提醒读内容和提醒时间，只在重复时加一行“每年”；记忆读原文，改过的再给“原来是”；条件任务读条件和要做的事；规则读规则原文；设置读“从什么改成什么”；文件读文件名和改动摘要；邮件读收件人、主题、正文。服务端给 App 的是统一形状：正文、若干“名称—值”行、能打开它自己页面的去处（如提醒 → 定时和提醒里那一条）。App 不按种类写分支，新种类只在服务端加。东西后来被撤回、删掉或改过，就照实显示现在的样子（划掉的原文加一行“已删除，12/20 09:00 不会再提醒你”）。
3. **第二块“为什么”：来源一行，加一句原话或理由。** 来源从这一轮的收件箱来源读：你在对话里说、Himawari 回顾时自己做的、收到邮件后、定时任务……，右边是时间。下面一句：主人发的消息那一轮，放主人原话；其余来源，放 Himawari 做这件事时写给主人的一句理由。这句理由来自会记进做过的事的写操作工具新加的可选参数 `why`（“一句话告诉主人为什么做，会显示在做过的事里”），记进做过的事表新加的一列；旧记录和模型没写的，只显示来源那一行。原来的“凭什么做的”不再显示；只有依据是主人点过同意、主人立的规则、“不用再问”里的授权时，在这一块加一行写明是哪一个。
4. **第三块是一个写明后果的按钮。** 按钮文字由撤回登记表里每种动作自带（删除这个提醒、恢复这条记忆、改回原来的样子、停掉这个任务……），服务端下发，App 不写死。会删掉东西的用系统红，加回东西的用正文色；点了直接做，不弹确认框；做完按钮消失，第一块原地变成撤回后的样子。撤不回或撤回失败，按钮换成一行灰字说清为什么、还能怎么办（沿用现有说明）。
5. **清单的行跟着改。** 行标题是“建了提醒：内容”，第二行是时间和现状（“12/20 09:00 提醒你”“已删除”），不再用状态颜色。
6. **同时删掉的旧东西。** 详情页的状态字和 `DoneActionTone`、导航栏用整句说明、“凭什么做的”和 `doneActionBasis` 的五句话、`BUILT_IN_RULE_NOTES` 里只给这一页用的说明（批量页若还用则保留）。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `clients/apple/App/UITests/SettingsPagesTests.swift`「testDoneActionsListEachThingWithWhatItIsNowAndOneTapDoesWhatTheButtonSays」 | |
| 2 | 已做 | `clients/apple/Tests/HimawariCoreTests/DoneActionsTests.swift`「readsTheThingItselfWhereItCameFromAndWhatTheButtonDoesFromTheServer」；`test/integration/action-undo.test.ts`「[I-261216-fy47] each memory entry in the list says which memory it was, what it said before a change, what the owner asked, and adds no grant line when only a built-in rule let it through」 | |
| 3 | 已做 | `test/integration/action-undo.test.ts`「[ADR-0356] the why a tool call carries is kept out of the tool's own arguments and is offered only on tools that land in the list of what Himawari did」；`clients/apple/App/UITests/SettingsPagesTests.swift`「testDoneActionsListEachThingWithWhatItIsNowAndOneTapDoesWhatTheButtonSays」 | |
| 4 | 已做 | `clients/apple/App/UITests/SettingsPagesTests.swift`「testDoneActionsListEachThingWithWhatItIsNowAndOneTapDoesWhatTheButtonSays」；`clients/apple/App/UITests/SettingsPagesTests.swift`「testDoneActionsOfferNoUndoWhereNoneExistsAndTryingHandsItToHimawari」；`clients/apple/Tests/HimawariCoreTests/DoneActionsTests.swift`「anUndoThatBrokeOffCanBeTappedAgainAndOneThatCannotGoThroughHasNoButton」 | |
| 5 | 已做 | `clients/apple/App/UITests/SettingsPagesTests.swift`「testDoneActionsListEachThingWithWhatItIsNowAndOneTapDoesWhatTheButtonSays」；`clients/apple/App/UITests/SettingsPagesTests.swift`「testDoneActionsShowOneRowPerRequestNamingEachMemoryAndRestoreOneOrAll」 | |
| 6 | 已做 | 不再出现「DoneActionTone、doneActionBasis、BUILT_IN_RULE_NOTES、basisNote」 | |

<a id="delivery-order"></a>

## 上线顺序

1. 服务端：各种类的“东西本身”读取、来源、按钮文字、`why` 参数和新列（一个迁移），快照接口加字段，旧字段先留着。
2. 苹果端：按新数据重写详情页和清单行，删旧字段的用法；等 PR 1396 合并后在它之上改。
3. 服务端删掉 App 不再用的旧字段。

<a id="options"></a>

## 放弃的做法

- **只把导航栏标题改短、把提醒时间补上。** 能修好这一张截图，但下一种动作（条件任务、设置、文件）又是同样的毛病；Andy 要求选最彻底的做法。
- **“为什么”放这一轮整段内部记录。** 真实，但一轮里常做好几件事，整段太长、和这一条无关的话多；按动作记一句理由更准。
- **从“为什么”跳到对话里那条消息。** App 现在没有跳到某条消息的能力，原话已经整句显示在页面上，跳过去多看到的只是 Himawari 的回答；先不做。
- **撤回前弹确认框。** HIG 明说常见的可撤回动作不弹；按钮已写明后果。

<a id="consequences"></a>

## 后果

- 写操作工具的定义多一个可选参数，上线那一次工具定义变化会让提示缓存重算一次，和任何工具改动一样（[发给模型的内容只追加](../../.agents/instructions/prompt-prefix.md)）。
- 做过的事表多一列，需要一个迁移；理由是 Himawari 写给主人的话，和标题、预览同样对待。
- 截图这条提醒把“买小玩具”和“PayPay 截止”两件不相干的事建成了一条提醒，删掉就两件一起删。这是回顾那一轮模型的做法，不在本 ADR 范围，另报。

<a id="implementation"></a>

## 实现

上线顺序第 1 步（服务端）的做法，和决定一节对应：

1. 决定 2 的“东西本身”：`apps/agent-service/src/action-things.ts` 按能力编号（capabilityRef，每种动作在服务端的固定名字，例如 `reminder.set`）登记读取函数，和撤回登记表 `actionUndoHandlers` 一样由各自的模块现读：提醒读提醒表的内容、时间、是否每年重复（`ProductionReminderWriter.describeAction`），定时任务读任务和下次时间（`ProductionSubthreads.describeScheduled`），条件任务读条件、要做的事和截止（`ProductionConditionTasks.describeAction`），规则读规则原文（`ProductionOwnerRuleWriter.describeAction`），设置读改前改后（`ProductionSettingsTools.describeRecorded`），记忆沿用原来的读取。没有登记读取函数的（邮件、应用、网页、文件）用记下的标题和预览。下发的统一形状是快照里每一条的 `thing`：正文、改前、若干“名称—值或时间”行、此刻是否还有效（`live`，撤回或删掉后为假，App 据此划掉）、去处（目前只有“定时和提醒”里那一条，`open.screen = "timer"`）。导航栏标题用 `name`，按能力编号登记在同一个文件里。
2. 决定 3 的“为什么”：`source` 是这一轮的来源和时间。来源名字由每个收件箱来源登记时自带（`InboxSource.label`），从这一轮触发消息的编号里取来源种类；主人发消息那一轮写“你在对话里说”。`reason` 在主人发消息那一轮放主人原话（`owner: true`），其余放 Himawari 写的理由。理由来自会记进做过的事的写操作工具新加的可选参数 `why`（说明文字在提示词目录 `tools.action-reason`）：`apps/agent-service/src/action-reason.ts` 只给这些工具的定义加上它，执行前从参数里拿掉，交给授权那一步记进做过的事表新列 `reason`（迁移 `20261218014751_action_ledger_reason`，和标题、预览一样只能写一次）。`grant` 只在主人点过同意、点过选项、“不用再问”的授权、主人立的规则时给一句，内置授权规则不给。
3. 决定 4 的按钮：`undoAction` 来自 `action-undo.ts` 的 `ACTION_UNDO_WORDING`（按钮文字、是否会删东西、撤回后显示的一句话），一键撤回的每种动作都必须写，`actionUndoHandlers` 登记了处理却没写文字就起不来；要 Himawari 试着撤回的动作用 `ACTION_TRY_UNDO_WORDING`。
4. 旧字段 `ask`、`target`、`basisNote` 在第 1、2 步时服务端先留着，第 3 步已删（见下）。

上线顺序第 2 步（苹果端）：

5. `HimawariCore/DoneActions.swift` 解码 `name`、`thing`、`source`、`reason`、`grant`、`undoAction`，不再解码 `ask`、`target`、`basisNote`；一次交代的那一行引用的主人原话改从 `reason`（`owner` 为真）取。
6. `DoneActionPage` 按决定 1～4 重写：导航栏标题用 `name`；第一块是 `thing` 的正文、“原来是”和“名称—值”行，带 `open` 的行点进“定时和提醒”里那一条，`live` 为假时划掉，撤回后在原地显示 `undoAction.done`；第二块“为什么”是来源、时间、原话或理由、`grant`；第三块按钮文字用 `undoAction.label`，`destructive` 为真用系统红（`Button(role: .destructive)`），点了直接做。大标题下的状态字、“凭什么做的”、`DoneActionTone` 和对应的文字都删了。
7. 清单每行第二行是时间加现状：还有效、带时间的写那一行（如“提醒时间 12/20 周日 09:00”），撤回、等待、没做成等写原来的状态句，其余只写时间；不再用状态颜色。

验证（苹果端）：`clients/apple/Tests/HimawariCoreTests/DoneActionsTests.swift` 新加解码测试；`clients/apple/App/UITests/SettingsPagesTests.swift` 的做过的事几条改成按新页面断言（标题只写“提醒”、正文只出现一次、提醒时间能点进去、“为什么”写来源和理由、按钮写“删除这个提醒”、点了原地显示“已删除，到时不会再提醒你”）。

验证：`test/integration/action-undo.test.ts` 的 `[ADR-0356]` 三条：提醒一条给出提醒正文、时间、去处、来源、主人原话和“删除这个提醒”，撤回后 `live` 变假；只有进做过的事的工具定义带 `why`，空白理由不记；不是主人发起的一轮显示 Himawari 的理由，没有读取函数的用标题和预览。

上线顺序第 3 步（服务端删旧字段）：

8. 快照每一条不再带 `ask`、`target`、`basisNote`：`action-entry-details.ts` 删了这三项和只给它们用的内置规则说明文字，内置授权规则只留编号表，用来让 `grant` 在这种情况下不给话；网关契约和样例同步删掉。旧版 App 用 `decodeIfPresent` 读这三项，少了不会解码失败。

验证（第 3 步）：`test/integration/action-undo.test.ts` 的 `[I-261216-fy47]` 一条改成断言记忆几条的 `thing`、`reason` 为主人原话、内置规则放行时 `grant` 为空，并且快照里没有这三项旧字段。
