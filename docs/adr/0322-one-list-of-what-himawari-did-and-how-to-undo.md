---
status: active
document_type: adr
decision_status: accepted
supersedes: ""
superseded_by: ""
amended_by: "docs/adr/0285-one-main-thread-subthreads-and-one-inbox.md"
amends: "docs/adr/0313-app-code-mode.md"
date: "2026-12-04"
covers: ""
verified_at: "d983b7394ddbe3b8b34cf5085c9b99776e09d8e5"
implementation: in_progress
---

# ADR 0322：做过的事记在一本账上，按程序登记的方式撤回

<a id="contents"></a>

## 阅读导航

- [两个问题的回答](#answers)
- [前提](#premises)
- [决定](#decision)
  - [记什么、在哪里记](#record)
  - [能不能撤回、怎么撤](#undo)
  - [代码一次发 20 封信](#batch)
  - [主人在哪里看到](#owner-view)
  - [程序关卡和回归测试](#gates)
- [实现对照](#implementation-map)
- [放弃的做法](#options)
- [后果](#consequences)

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做，用户看到什么。** 没有一家能撤回所有对外做过的事，做法都是“事前问 + 事后看得见 + 能撤的才给撤”。Gemini 发消息、删数据、付钱、提交表单之前一定先问，做的时候列出计划、进度和用到的应用，随时能停（前提 1）。ChatGPT 在屏幕上逐件批准重要动作（前提 2）。Claude Code 的“回退”只恢复它用编辑工具改过的文件，别的叫用户自己用 Git（前提 3）。Gmail 发信后给 5 到 30 秒的“撤销发送”（前提 4）。微软的补偿事务做法是每做一步就记下这一步和怎么撤，并明说外部副作用有的撤不了（前提 5）。用户看到的是：发出去之前被问，发出后有几秒能反悔，能撤的点一下撤，撤不了的写明撤不了。

**这是根因还是表面。** 根因。现在每类动作各记各的：设备动作有自己的表和撤回，设置、规则各有撤回工具，代码里的调用只记在那次运行里，发信在 `production-mail-send.ts` 里没有留任何记录（前提 7 到 10）。没有一处能看全，也没有规则要求“有后果的动作必须留记录”，新加一个工具就可能漏记。这次把记账放进所有有后果的调用都要经过的那个权限出口（前提 6），由登记表在启动时检查每个有后果的工具都写明了撤回方式，漏写就起不来。

<a id="premises"></a>

## 前提

1. Gemini：“Gemini is designed to always ask for your review and confirmation before it completes certain actions, such as: Sending communications, deleting your data, sharing sensitive info, making purchases…”；“show you what it's planning to do after you submit a prompt, its progress as it works on your task, and any relevant Skills, Connected Apps, and files used or created.”（<https://support.google.com/gemini/answer/16596215>）
2. ChatGPT：“if an action needs your approval, review and approve or decline it using the on-screen controls.”（<https://help.openai.com/en/articles/11752874-chatgpt-agent>）OpenAI Agents SDK 把要批准的调用作为一个列表（`interruptions`）交回，逐条 approve 或 reject（<https://openai.github.io/openai-agents-js/guides/human-in-the-loop>）。
3. Claude Code：“A file that only Bash commands changed isn't tracked and stays as it is. To revert it, use version control, such as Git.”（<https://code.claude.com/docs/en/checkpointing>）
4. Gmail：“select a Send cancellation period of 5, 10, 20, or 30 seconds.”（<https://support.google.com/mail/answer/2819488>）
5. 微软：“As the original operation runs, the system records information about each step and how to undo it.”；“A compensating transaction doesn't necessarily return the system data to its state at the start”；“you can't safely or meaningfully undo some operations, such as external side effects or legally binding actions.”（<https://learn.microsoft.com/azure/architecture/patterns/compensating-transaction>）
6. 有后果的工具都走同一个出口（[ADR 0257 决定 3](0257-consequential-tool-calls-go-through-one-authorization-exit.md#decision-exit)：“所有登记为‘有后果’的工具调用，执行前走同一个函数”）；登记表每行已有 `reversible` 和 `sideEffect`，构造时逐行检查（`packages/application/src/services/tool-action-registry.ts` 第 43–44、66–76 行）。
7. 设备动作已有撤回：登记时给 `undo`，从改之前的快照算出反操作（`packages/application/src/services/device-action-registry.ts` 第 74–82、104–106 行；日历、通讯录在第 635、662、698、765 行）。
8. 设置改动记 `undoable`，不能撤的报 `SETTINGS_NOT_UNDOABLE`（`apps/agent-service/src/production-settings-tools.ts` 第 122、361–371 行）；当时规则有专门的撤销工具（[当时的登记表](https://github.com/sixianli/himawari-agent/blob/2f0f9f248a3a71295db329d8919a2e182c27e8a9/apps/agent-service/src/production-tool-actions.ts)），规矩改记成记忆后和别的记忆一样撤回（[ADR 0374](0374-standing-requests-are-memories-and-only-permissions-and-quiet-hours-stay-program-rules.md)）。
9. 发信和连接应用的调用登记为撤不回：`mail_send`、`app_action` 都是 `reversible: false`、`sideEffect: "irreversible"`（同文件第 346–352、723–731 行）。
10. Code Mode 里每次调用单独一张确认卡，拒绝时不撤销之前做过的调用（`docs/adr/0313-app-code-mode.md` 第 76、83 行）。
11. 预先授权、“这几天都行”的授权被用到时已写审计记录 `authorization.owner_allowance.used`（`apps/agent-service/src/owner-scope-authorization.ts` 第 350–362 行）。
12. MCP 工具规范对标注只写了“Optional properties describing tool behavior”，并要求“clients MUST consider tool annotations to be untrusted unless they come from trusted servers”，没有任何撤回字段（<https://modelcontextprotocol.io/specification/2025-11-25/server/tools>）。
13. PRD 要求：“做过的事清单：Himawari 替主人发过的信、改过的日历、建过的任务、用过的权限都列在一处，能撤回的有一键撤回”；验收“只读过的东西不进清单”（[PRD v0.3](https://github.com/sixianli/himawari-agent/blob/2f0f9f248a3a71295db329d8919a2e182c27e8a9/docs/prd-v0.3.md#apps)）。愿景：“能可逆、先验证的，不直接做成不可逆”（`docs/product-vision.md` 第 62 行）。

<a id="decision"></a>

## 决定

2026-12-21 起：查清为什么撤回一次都没用过之前，本 ADR 不再加功能（[ADR 0364](0364-adjust-seven-accepted-decisions-after-the-december-review.md) 决定 7）。

本 ADR 依据愿景原则“边界与可逆性”优先于“主动性与效率”：多等几秒换来能反悔。

<a id="record"></a>

### 记什么、在哪里记

1. **一本账，记在权限出口。** 每个登记为有后果的调用（登记表里 `actionKind` 不是只读或 `sideEffect` 不是 `none`），放行后、真正执行前先写一条“准备做”，执行完改成“做好了 / 没做成 / 结果不明”。结果不明按 [ADR 0299](0299-tool-calls-and-command-lifecycle.md#approval) 只对账不重发。只读的不进账。
2. **每条写清**：做了什么（登记表的明细函数现算，不另写文案）、对谁（应用、日历、收件人）、哪一轮哪个任务、凭什么做的（你点了同意 / 哪条规则预先授权 / 哪个授权，引用前提 11 的审计记录）、撤回方式和状态。设备动作、设置、规则等已有的记录不复制，账里只存指向它们的引用。
3. **Code Mode 里的每一次调用各记一条**，同一段代码的几条挂在同一个批次下（前提 10）。
4. 账只追加：数据库触发器禁止删除，只允许改状态列。数据跟主人走，和其他数据一样导出、随账号删除。

<a id="undo"></a>

### 能不能撤回、怎么撤

5. **撤回方式由程序登记，不由模型说。** 登记表每个有后果的行必须写 `undo`，取下面四种之一。设备动作按它自己的 `undo` 现算（前提 7），连接应用的调用按这次调用现算。

| 方式 | 适用 | 主人看到 |
| --- | --- | --- |
| 一键撤回 | Himawari 自己的数据（记忆、规则、设置、提醒、定时、待办）；登记了反操作的设备动作（日历、通讯录、提醒） | “撤回”，点了程序做反操作并读回核对 |
| 等几秒再发 | 所有 `sideEffect: "irreversible"` 的动作：发信、连接应用的写操作 | “N 秒后发出 · 撤回”，窗口内撤回就根本没发出去 |
| 请 Himawari 补救 | 窗口过后的连接应用写操作（例如建了 issue、加了日程） | “试着撤回”：模型写出补救调用，照常过权限出口、给你一张卡看清要调什么，同意才做 |
| 撤不回 | 窗口过后的已发信息、付款等 | 写明“撤不回”，不放按钮 |

登记表里的 `undo` 取四个值：`program`（一键撤回）、`assisted`（请 Himawari 补救）、`none`（撤不回）、`not_listed`（对话本身的动作，例如告诉主人、开子任务、建待办，以及编程和受管流程这类另有记录的动作，都不进清单）。“等几秒再发”不是登记值：凡是 `sideEffect: "irreversible"` 的动作，程序一律先进等待窗口，窗口过后再按它登记的 `assisted` 或 `none` 显示。撤不回的动作登记成 `program`，登记表构造时报错。

6. **等几秒再发**照 Gmail（前提 4）：放行之后先排队，窗口到了才真正执行；窗口长度是设置项，起始值 10 秒（Gmail 可选 5 到 30 秒，10 秒够在手机上看到再点），主人可改。设成 0 只对他刚点了同意或选项的那一次有效；靠以前给的长期同意放行、这次没有问他的，至少等 5 秒（[ADR 0285](0285-one-main-thread-subthreads-and-one-inbox.md#spend-send-delete) 决定 7）。排队期间服务重启不丢，重启后照常到点执行。应用里只动用户自己东西的操作不等（[ADR 0450](0450-one-judgement-decides-ask-wait-and-card.md#decisions) 决定 1）。
7. **一键撤回前先核对现状**：目标在那之后被别人改过（例如日历事件又被你手动改了），不盲目覆盖，停下告诉主人。撤回本身也是一条有后果的动作，同样过出口、同样记账，并标明撤的是哪一条。
8. 不信应用自己的说法：MCP 没有撤回字段，标注也不可信（前提 12），所以连接应用的写操作一律按上表第二、三行处理，不因为应用自称“可撤销”就给一键撤回。
9. 停任务（[ADR 0320](0320-subthreads-form-a-task-tree-that-stops-together.md)）时从账里读出这棵任务树做过的事，还在窗口里的直接取消，其余照实说“已做了哪些、哪些撤不回”（[PRD v0.3](https://github.com/sixianli/himawari-agent/blob/2f0f9f248a3a71295db329d8919a2e182c27e8a9/docs/prd-v0.3.md#conversation)）。

<a id="batch"></a>

### 代码一次发 20 封信

**建议：一张卡列出全部，批一次；可以去掉其中几封。** 取代 ADR 0313 决定 7 的“每次调用一张卡”。

10. **先预演。** `run` 第一次运行时，要先问的调用不执行，只记下（应用、工具、参数），并给代码一个“尚未执行”的结果；不用问的读操作照常做。代码跑完，得到一张完整的待办清单。
11. **一张卡。** 卡上写“要做 20 件事”，逐行列出“应用 · 工具 · 参数摘要”（行数多时折叠，展开可看全部），每行可取消勾选；按钮“全部同意”和“不做”。
12. **同意绑定到具体每一行。** 每行按序号和参数摘要算编号，同意的是这 20 个编号。真正运行时，第 n 次调用和卡上那一行对不上（例如后一封信用到了前一封的返回值，预演时拿不到），这一次不执行，停下来给新卡，已做的不重做。不会出现“批了一封、发了另一封”。
13. 同意之后这一批一起进第 6 条的等待窗口，窗口内一键撤回整批或其中几封；账里记 20 条，挂在同一批次下。
14. 理由：20 张卡要点 20 次，确认多了人就不看直接点，反而不安全；批整段代码则主人看不懂代码、也看不到真正的参数。一张列明细的卡兼顾两头，OpenAI 也是把待批准的调用作为列表交回（前提 2）。

<a id="owner-view"></a>

### 主人在哪里看到

15. **Himawari 页加一行“做过的事”**，放在“Himawari 能替你做的”一组（入口登记进信息架构表）。按时间倒序，最新在上；每条一句话加撤回状态；点进去看“凭什么做的”和属于哪个任务，可跳到那一轮的步骤页。“用过的权限”就是每条的“凭什么做的”，要收回某个长期授权，跳到已有的“允许的事”页。
16. 对话里保持干净：只在等待窗口期间，对话底部出一条系统横条“N 秒后发出 · 撤回”（照 Gmail），窗口过了自动消失。
17. 列表、方式、按钮全由服务器给，App 不写死任何工具或应用的名单。界面细节编码前先出可点原型。

<a id="gates"></a>

### 程序关卡和回归测试

18. **登记表关卡**：有后果的行没写 `undo`，或写了“一键撤回”却没有对应的撤回处理，`ToolActionRegistryError`，服务起不来。单元测试逐行遍历登记表，不手写名单。
19. **出口记账关卡**：集成测试从登记表里动态取出所有有后果的工具，各走一遍真实入口，断言执行前已有“准备做”、执行后恰好一条记录；只读工具断言一条都没有（PRD 反向验收）。
20. **Code Mode**：本机回环 MCP 测试服务器上跑一段发 3 封信的代码，断言一张卡 3 行、3 条记录同一批次；预演后改了参数的那一封不执行并出新卡；取消勾选的那封服务器收不到。
21. **等待窗口**：窗口内撤回，测试服务器一次调用都收不到；窗口过后恰好收到一次；窗口中途重启服务，到点照常执行且不重发。
22. **撤回**：改日历后一键撤回，读回和改之前一致（PRD 正向验收）；目标被改过时撤回停下；撤回本身记一条并指向原记录。
23. 账表的触发器禁止删除，测试直接尝试删除断言失败。账的写入代码加进 `ci/core-areas.json`。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/integration/tool-action-registry.test.ts`「[ADR-0322] writes what Himawari is about to do before it runs and how it ended after, and leaves reads out」；`test/integration/tool-action-registry.test.ts`「[ADR-0322] a failed action is written down as not done with its error」；`test/integration/mail-send-tool.test.ts`「[ADR-0322] REVERSE: a restart after the hold window ended does not send again, and the entry says the result is unknown」 | |
| 2 | 已做 | `test/integration/tool-action-registry.test.ts`「[ADR-0322] an action waiting for the owner stays out of the list until it is approved, then shows who allowed it」；`test/integration/device-action-approval.test.ts`「[ADR-0322] a device action approved later is written down as asked, then started by the owner's yes, with its own way to undo」 | |
| 3 | 已做 | `test/integration/app-code-mode.test.ts`「[ADR-0322] each listed call is its own entry under the same code run, written down when the card is approved, and a refused card leaves none」 | |
| 4 | 已做 | `test/integration/tool-action-registry.test.ts`「[ADR-0322] the list cannot be deleted or rewritten, only moved forward」；导出里有这份清单：`test/integration/data-pack.test.ts`「[P1-6] 聊天、文件、做过的事、记忆和规则都在一个包里，记忆那份还能导回来」 | |
| 5 | 已做 | `test/integration/tool-action-registry.test.ts`「[ADR-0322] every one-tap undo in the registry has an undo handler, and a row claiming one without a handler stops the service from starting」；`packages/application/test/policy-fact-registry.unit.test.ts`「[ADR-0322] accepts every way to undo that the action allows and leaves reads out」；`test/integration/action-undo.test.ts`「[ADR-0322] trying to undo an app action asks Himawari in the main conversation to work out a fix, and an entry with a one-tap undo is refused」 | |
| 6 | 已做 | `test/integration/mail-send-tool.test.ts`「[ADR-0322] a letter waits the owner's hold seconds after the yes and then goes out exactly once」；`test/integration/mail-send-tool.test.ts`「[ADR-0322] a restart in the middle of the hold window still sends at the end of the window, once」；`test/integration/action-undo.test.ts`「[ADR-0322] the seconds to wait before sending are saved for the owner and refused past the maximum」 | |
| 7 | 已做 | `test/integration/action-undo.test.ts`「[ADR-0322] undo stops when the target was changed after Himawari did it, and leaves the owner's change alone」；`test/integration/action-undo.test.ts`「[ADR-0322] undoing a saved memory puts it in the trash, writes the undo as its own entry pointing back, and a second tap does nothing more」 | |
| 8 | 已做 | `test/integration/action-undo.test.ts`「[ADR-0322] only finished one-tap entries can be undone: unknown ids, undo entries and app actions are refused」；`test/integration/action-undo.test.ts`「[ADR-0322] trying to undo an app action asks Himawari in the main conversation to work out a fix, and an entry with a one-tap undo is refused」 | |
| 9 | 已做 | `test/integration/subthreads.test.ts`「[ADR-0322] stopping a task tree cancels what is still waiting to be sent and says which done actions can be undone」 | |
| 10 | 已做 | `test/integration/app-code-mode.test.ts`「[CODE-1][ADR-0322] runs model-written code in the computer with no network, first runs it as a rehearsal, asks once on one card that lists every call, and after the yes runs each listed call once」 | |
| 11 | 没做 | 一张卡列出全部已做：`test/integration/app-code-mode.test.ts`「[CODE-1][ADR-0322] runs model-written code in the computer with no network, first runs it as a rehearsal, asks once on one card that lists every call, and after the yes runs each listed call once」。差：卡上不能去掉其中几行（同意命令 `approval.respond` 只有同意或拒绝，不带行）。先不做，见[后果](#consequences)：生产上还没出现过真实的批量同意卡，出现第一张时再做 | 2027-01-31 |
| 12 | 已做 | `test/integration/app-code-mode.test.ts`「[ADR-0322] a call whose arguments only become known after an earlier listed call does not ride on the card: it stops and asks on its own card」；`test/integration/app-code-mode.test.ts`「[CODE-3][reverse] code that calls with different arguments on replay is stopped, and a changing call never goes out without a yes」 | |
| 13 | 已做 | `test/integration/app-code-mode.test.ts`「[ADR-0322] the approved calls wait out one hold window together, and taking one back inside it keeps only that one from going out」 | |
| 14 | 已做 | 说明理由，做法见第 11 条：`test/integration/app-code-mode.test.ts`「[CODE-1][ADR-0322] runs model-written code in the computer with no network, first runs it as a rehearsal, asks once on one card that lists every call, and after the yes runs each listed call once」 | |
| 15 | 已做 | `clients/apple/App/UITests/SettingsPagesTests.swift`「testDoneActionsListEachThingWithWhatItIsNowAndOneTapDoesWhatTheButtonSays」；`test/integration/device-gateway.test.ts`「[ADR-0322] 手机“做过的事”经设备通道」 | |
| 16 | 已做 | `clients/apple/App/UITests/ChatOptionsTests.swift`「testWaitingMailsShowACountdownAboveTheComposerAndCanBeTakenBackInPartOrOneTap」 | |
| 17 | 已做 | `test/integration/action-undo.test.ts`「[ADR-0322] the list of what Himawari did shows each entry once with whether it can be undone, and a tap undoes it」；`clients/apple/App/UITests/SettingsPagesTests.swift`「testDoneActionsOfferNoUndoWhereNoneExistsAndTryingHandsItToHimawari」 | |
| 18 | 已做 | `test/integration/tool-action-registry.test.ts`「[ADR-0322] every one-tap undo in the registry has an undo handler, and a row claiming one without a handler stops the service from starting」 | |
| 19 | 已做 | `test/integration/tool-action-registry.test.ts`「[ADR-0322] every registered action with consequences gets exactly one entry at the exit, and nothing else does」 | |
| 20 | 没做 | 一张卡、同一批次、预演后改了参数的不执行都有测试（`test/integration/app-code-mode.test.ts`「[CODE-1][ADR-0322] runs model-written code in the computer with no network, first runs it as a rehearsal, asks once on one card that lists every call, and after the yes runs each listed call once」；`test/integration/app-code-mode.test.ts`「[CODE-3][reverse] code that calls with different arguments on replay is stopped, and a changing call never goes out without a yes」）。差：“取消勾选的那封服务器收不到”，随第 11 条，出现第一张真实的批量同意卡时再做 | 2027-01-31 |
| 21 | 已做 | `test/integration/mail-send-tool.test.ts`「[ADR-0322] taking a letter back inside the hold window means Gmail never sees it, and it cannot be taken back once sent」；`test/integration/mail-send-tool.test.ts`「[ADR-0322] a letter waits the owner's hold seconds after the yes and then goes out exactly once」；`test/integration/mail-send-tool.test.ts`「[ADR-0322] a restart in the middle of the hold window still sends at the end of the window, once」 | |
| 22 | 已做 | `test/integration/device-actions.test.ts`「[ADR-0322] one tap in the list undoes a device change: the undo stays in progress until the device reports the reverse action, and a change with no before-image is not undone」；`test/integration/action-undo.test.ts`「[ADR-0322] undo stops when the target was changed after Himawari did it, and leaves the owner's change alone」 | |
| 23 | 已做 | `test/integration/tool-action-registry.test.ts`「[ADR-0322] the list cannot be deleted or rewritten, only moved forward」；`packages/persistence-sqlite/test/schema-contract.contract.test.ts`「[ADR-0322] catalogues the list of what Himawari did as a store of its own that only moves forward」 | |

<a id="options"></a>

## 放弃的做法

- **每类动作各记各的，App 拼起来**：现在就是这样，新工具一漏就看不到，没有关卡能拦。
- **20 封信 20 张卡**：ADR 0313 原做法，安全但点得太多，确认疲劳反而让人不看。
- **整段代码批一次**：主人看不到真实参数，参数在运行时才算出来，等于空白支票。
- **让模型判断能不能撤**：同一件事两次可能给出不同说法，撤回方式必须由程序定。
- **所有连接应用都给一键撤回**：MCP 没有撤回信息，补救调用可能失败或不对，只能写成“试着撤回”并让主人确认。

<a id="consequences"></a>

## 后果

- 好处：做过的事只在一处看全，漏记会被关卡拦下；发信等撤不回的事多了一个反悔窗口；20 封信只点一次。
- 代价：撤不回的动作都晚 N 秒才真正发出（主人可设 0，只对他当场同意的那一次有效）；Code Mode 多预演一遍；新增一张表和一次迁移。
- 改动范围：权限出口、登记表、Code Mode 运行器、发信、iPhone 的 Himawari 页和对话底部横条。
- Andy 2026-12-04 11:49 JST 在决策卡上选“同意，开工编码”；ADR 0313 决定 7 已改成指向本 ADR。
- 2026-12-22 查过生产用量后：第 11、20 条里“去掉其中几条”先不做，因为还没有出现过真实的批量同意卡，出现第一张时再做；同意后的等待窗口里已经能只撤其中几封。第 4 条的导出要做，和聊天、文件、技能的导出一起补。依据见[查用量的报告](https://claude.ai/artifact/VT94wwZ1B8vQmqiM7eLpPu)。
