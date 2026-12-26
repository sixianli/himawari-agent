---
status: active
document_type: adr
decision_status: accepted
approved_version: "b3f9424d19e2"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrPiiT7Q5etmMEE5mBkBbkLi"
approved_at: "2026-12-18T01:40:59Z"
approved_choice: "并进记忆页，删掉规则页"
supersedes: ""
superseded_by: ""
amends: ""
amended_by: "docs/adr/0374-standing-requests-are-memories-and-only-permissions-and-quiet-hours-stay-program-rules.md"
date: "2026-12-18"
covers: "clients/apple/Sources/HimawariManage/Memory/**, clients/apple/Sources/HimawariManage/MemoryRootView.swift, clients/apple/Sources/HimawariManage/HerHubPages.swift, clients/apple/Sources/HimawariManage/HerPage.swift, clients/apple/Sources/HimawariManage/HerSections.swift, clients/apple/Sources/HimawariManage/ManageStrings.swift, apps/agent-service/src/production-memory-control.ts"
verified_at: "2f0f9f248a3a71295db329d8919a2e182c27e8a9"
implementation: in_progress
---

# ADR 0357：你立的规矩放进记忆页，去掉单独的“规则”页

<a id="contents"></a>

## 阅读导航

- [两个问题的回答](#answers)
- [前提](#premises)
- [根因](#root-cause)
- [决定](#decision)
- [实现对照](#implementation-map)
- [放弃的做法](#options)
- [后果](#consequences)

本文的“规则”指 Himawari 程序里一定照做的那种设定（代码里叫 owner rule，存在 `rule_book_rules` 表）；“规矩”是记忆页里已有的一个分组名，放分类为 `rule` 的记忆。“记忆页”是 App 里 个性化 → 记忆 那一页。原型：<https://claude.ai/artifact/KBLKtPQFDxR6msYtZMdvkb（v1，版本 1797555897-3c2c）>。

> 2026-12-22 起有一部分被 [ADR 0374](0374-standing-requests-are-memories-and-only-permissions-and-quiet-hours-stay-program-rules.md) 改掉：规矩只是一条记忆，不再有对应的程序规则，所以[决定](#decision)第 2 条里“规则和它的记忆合成一行”、规则详情页，和第 4、5 条都没有对象了。仍然有效的是：规矩排在记忆页最前面，没有规矩时不出这一组，勿扰时段只在 通知 页。

<a id="answers"></a>

## 两个问题的回答

**ChatGPT 和 Claude 怎么做、用户看到什么。** 两家都没有单独一张“规则列表”。ChatGPT 把“自定义指令”和“记忆”放在同一个 Settings → Personalization 下，自定义指令是一段你自己写的话，记忆是它从对话里记下的事（<https://help.openai.com/en/articles/8096356-chatgpt-custom-instructions>、<https://help.openai.com/en/articles/8590148-memory-faq>）。Claude 也一样：Settings → Your Claude 下面是“给 Claude 的指令”和“Your memory → Manage”，也可以在对话里直接说“记住/改掉/忘了”（<https://support.claude.com/en/articles/11817273-use-claude-s-chat-search-and-memory-to-build-on-previous-context>）。用户只去一个地方看“它记得我什么、我让它一直怎么做”。

**是根因还是表面。** 根因是这页按程序的执行方式分，不按用户说过的话分（见[根因](#root-cause)）。只删掉那段说明字是表面修补，页面仍然永远是空的。

<a id="premises"></a>

## 前提

1. 规则页只列程序执行的规则，并且去掉了勿扰时段那几条：[`clients/apple/Sources/HimawariManage/Memory/RulesPage.swift` 的 `ownPageRules`](https://github.com/sixianli/himawari-agent/blob/97d9e732d37e580bcd0e646225168f7d018b2181/clients/apple/Sources/HimawariManage/Memory/RulesPage.swift)（本 ADR 实施时已删，链接指向删之前的 main），“`rules.filter { !shownInSettings.contains($0.ruleId) }`”。
2. 程序执行的规则只有三种：[当时的 rule-types.ts](https://github.com/sixianli/himawari-agent/blob/2f0f9f248a3a71295db329d8919a2e182c27e8a9/packages/application/src/rules/rule-types.ts) 里是“一定提醒的邮件”“先读完整个邮件串的邮件”和 `push_quiet_hours`。语气、格式、回答长短这类要求记成偏好记忆：[立规则工具的说明](https://github.com/sixianli/himawari-agent/blob/2f0f9f248a3a71295db329d8919a2e182c27e8a9/packages/prompt-catalog/src/tools.ts)原话“都不合适或者是语气、格式、回答长短这类偏好时填 soft，只记成给你参考的偏好”，[立规则工具的代码](https://github.com/sixianli/himawari-agent/blob/2f0f9f248a3a71295db329d8919a2e182c27e8a9/apps/agent-service/src/production-owner-rules.ts)在这一支写 `category: "preference"`。
3. 每条程序执行的规则生效时，同时写一条分类为 `rule` 的记忆：同一份代码生效那一步写 `category: "rule"`。记忆页已经把这类记忆列在“规矩”分组：`ManageStrings.swift` `case "rule": text("规矩", ...)`。所以同一条规则现在出现在两页。
4. 勿扰时段的规则已经在 通知 页列出：`clients/apple/Sources/HimawariManage/Settings/NotificationsPage.swift` `ForEach(hours.rules, ...)`。
5. 产品愿景：“规则不是记忆，是硬性设定……规则本身写进程序、必定执行”（`docs/product-vision.md:63`），“Agent 规则手册”是四样护城河资产之一（`docs/product-vision.md:126`）。愿景只有 Andy 能改，本 ADR 不动规则的执行方式，只改它在 App 里放在哪。
6. 生产事实：`production-ops` 的 `eval-chats`（运行 50196688993，2026-12-18）导出的主对话里，11-25 以来你发了 274 条消息，没有一条是“以后……一律……”这类长期要求；唯一一条“记住，我爱喝美式咖啡”是偏好。只读动作 `rule-book`（PR 1406，运行 50204325579，2026-12-18）：规则表里没有一条你在对话里立的规则；唯一一条勿扰规则来自 通知 页的开关，不是你在对话里说的，11-26 开、11-30 01:33（JST）关了；另外两条是设置页存的勿扰时段和重要发件人，不在规则页显示。记忆里分类为规矩的有 1 条在用。`rule_` 开头的工具从有记录（12-07）起一次都没被调过。

<a id="root-cause"></a>

## 根因

规则页是照程序的执行方式切出来的：只放程序硬执行的邮件规则，勿扰时段去了通知页，语气格式之类去了记忆的“喜好”，规则自己的原话又在记忆的“规矩”里。对一个不用邮件规则的人，这页永远是空的，只剩一段解释“规则不是记忆”的说明字。用户要的是“我让它一直怎么做，在哪看、在哪改”，答案却散在四处，其中一处还是空页。

<a id="decision"></a>

## 决定

1. 去掉 个性化 页的“规则”一行，删掉单独的规则页（`RulesPage`、`RuleList`、空页文字“还没有规则”和底部那段说明）。
2. 记忆页的“规矩”分组成为看规矩的唯一地方，排在所有分组最前面。程序执行的规则也列在这里：一条规则和它写下的那条规矩记忆只出一行，行上写规则的一句话说明，右边小字写状态（“在执行”“停用中”“等你看”，都是现有文字），点进去是现有的规则详情页（PR 1396 的 `RuleDetailPage`，有停用、重新确认、改一改）。只是记忆、没有规则的规矩照现在的样子显示，点进去是记忆详情。勿扰时段的规则照旧只在 通知 页。
3. 没有规矩时，记忆页不出“规矩”分组，不放空页和说明字。加规矩照 ChatGPT 和 Claude 的做法，在对话里说一句。
4. 服务端 `memory.rules.snapshot` 每条规则多给一个 `sourceMemoryId`（规则写下的那条记忆的编号），App 靠它把规则和记忆合成一行，不在 App 里比对文字。
5. 别处打开某条规则的入口（例如“做过的事”里“照你立的规则”点进去）改成打开记忆页并推入那条规则的详情页。
6. 用不到的代码一起删：`HerPage.Page.rules`、演示场景里的规则页、`RulesPageTests`、`noRules`、`rulesFooter`、`rules` 这三条文字。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `clients/apple/Tests/HimawariManageTests/MemoryRuleGroupTests.swift`「testARuleAndTheMemoryItWroteShowAsOneRowInTheFirstGroup」；页面登记里已没有规则页，`npm run check:information-architecture` 会拦没登记的页面 | |
| 2 | 已做 | `clients/apple/Tests/HimawariManageTests/MemoryRuleGroupTests.swift`「testARuleAndTheMemoryItWroteShowAsOneRowInTheFirstGroup」；`clients/apple/Tests/HimawariManageTests/MemoryRuleGroupTests.swift`「testARuleShownOnItsOwnSettingsPageIsLeftOutOfTheMemoryPage」；`clients/apple/Tests/HimawariManageTests/RuleFactsTests.swift`「testPausedOrUnreviewedRulesSayWhereTheyStand」 | |
| 3 | 已做 | `clients/apple/Tests/HimawariManageTests/MemoryRuleGroupTests.swift`「testWithoutAnyRuleOrRuleMemoryThereIsNoRulesGroup」 | |
| 4 | 已做 | 由 [ADR 0374](0374-standing-requests-are-memories-and-only-permissions-and-quiet-hours-stay-program-rules.md) 改掉，规矩只是一条记忆，不再有要合成一行的规则：`test/integration/memory-page-and-rules.test.ts`「[SAID-5][ADR-0374] turns quiet hours on, moves them and turns them off as one setting that never writes a memory」 | |
| 5 | 没做 | 一句话立的规则已由 [ADR 0374](0374-standing-requests-are-memories-and-only-permissions-and-quiet-hours-stay-program-rules.md) 删掉，没有能点进去的规则了。差：App 里规则详情页和它的打开入口还没删，由 ADR 0374 的手机 PR 一起删，排在 PR 1526 和 PR 1552 合入之后 | 2027-01-05 |
| 6 | 已做 | `clients/apple/Tests/HimawariManageTests/MemoryRuleGroupTests.swift`「testARuleWhoseMemoryIsNotListedStillShowsUnderTheRulesGroup」；`RulesPage`、`RulesPageTests`、`noRules`、`rulesFooter` 在 `clients/apple` 里已搜不到（PR 1410） | |

<a id="options"></a>

## 放弃的做法

- **只删掉说明字、空页换成灰字**：表面修补，页面仍然永远是空的，同一条规则仍然出现在两页。
- **保留规则页，把勿扰时段、偏好、不用再问都汇进去**：又造一个和记忆页、通知页重复的地方；ChatGPT 和 Claude 都没有这种页。
- **连程序执行的规则一起删掉**：和产品愿景第 3 条、“Agent 规则手册”冲突，只有 Andy 能改愿景；而且邮件规则还在被执行（`RULE_TYPES`）。

<a id="consequences"></a>

## 后果

- 个性化 页少一行；看规矩只去记忆页一处。
- 这份 ADR 本身不动规则的执行、测试和导出；之后的改动见 [ADR 0374](0374-standing-requests-are-memories-and-only-permissions-and-quiet-hours-stay-program-rules.md)。
- 要改的只有 App 的记忆页、个性化页和一处服务端快照字段，没有数据迁移。
