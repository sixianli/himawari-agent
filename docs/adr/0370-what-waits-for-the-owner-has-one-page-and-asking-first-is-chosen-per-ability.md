---
status: active
document_type: adr
decision_status: accepted
approved_version: "7c6d5dfd80be"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrJkoNwfkdVGq6rymwejuxSz"
approved_at: "2026-12-21T21:38:52Z"
approved_choice: "同意，两处都做"
implementation: in_progress
supersedes: ""
superseded_by: ""
amends: "docs/adr/0307-external-agents-and-the-memory-hub.md, docs/adr/0257-consequential-tool-calls-go-through-one-authorization-exit.md"
date: "2026-12-22"
covers: "apps/agent-service/src/production-home.ts, apps/agent-service/src/production-mcp-sync.ts, apps/agent-service/src/owner-allowances.ts, apps/agent-service/src/owner-scope-authorization.ts, apps/agent-service/src/production-device-control.ts, packages/application/src/rules/action-rules.ts, packages/application/src/services/device-abilities.ts, packages/application/src/services/device-action-service.ts, clients/apple/Sources/HimawariManage/DeviceActions/**, clients/apple/Sources/HimawariManage/Agents/**, clients/apple/Sources/HimawariManage/Memory/MemoryModels.swift"
verified_at: d983b7394ddbe3b8b34cf5085c9b99776e09d8e5
---

# ADR 0370：等你点头的事只有“等你同意”一页，要不要先问按每样能力选

<a id="contents"></a>

## 阅读导航

- [要 Andy 定什么](#ask)
- [两个问题的回答](#answers)
- [前提](#premises)
- [根因](#root-cause)
- [入口放哪、为什么](#architecture)
- [决定](#decision)
- [实现对照](#implementation-map)
- [放弃的做法](#options)
- [后果](#consequences)

本文的“接入的 agent”指经你批准、能往 Himawari 送记忆的别家 AI 程序，例如 Claude Code。“项目笔记”是它为某个项目留的资料，只给别的 agent 查，不进你的记忆。“内置规则”是代码里写好的几条判断，决定一个动作直接做还是先问你。“角标”是 App 图标右上角的红色数字。可点原型：<https://claude.ai/artifact/KdPHJMdBL2bBVJgUx7XWQf>。

<a id="ask"></a>

## 要 Andy 定什么

同意下面的[决定](#decision)：送来等你确认的记忆和项目笔记放进现有的“等你同意”页；日历、提醒这类能力每样三选一（直接做、先问我、不许）；不做内置规则清单。

<a id="answers"></a>

## 两个问题的回答

**ChatGPT 和 Claude 怎么做、用户看到什么。**

- 要不要先问：Claude 的连接器（接外部应用的功能）按工具设权限，三个选项是 Always allow、Always ask、Blocked（<https://support.claude.com/en/articles/11176164-use-connectors-to-extend-claude-s-capabilities>，这一页讲的是团队管理员的设置）。ChatGPT 按应用设，在 Settings 的 Permissions 里选总是问、只读直接做、低风险直接做、全部直接做；存下的选择不代替服务商对每笔交易的确认（<https://help.openai.com/en/articles/20001495-managing-app-permissions-in-chatgpt>）。两家都不给用户看内部判断规则。
- 别处来的记忆：Claude 导入别家记忆时，点一次 Add to memory 就存成一条条，存完再去记忆面板里看和改（<https://support.claude.com/en/articles/12123587-import-and-export-your-memory-from-claude>）。两家都没找到“外面的程序不断送记忆、逐条等确认”的做法。

**是根因还是表面。** 只补一页是表面。根因有两个，见[下文](#root-cause)：选了“直接存”却没有真的直接存，所以才会积下一堆等确认的；开关按程序内部的规则分，不按你认得的事分。

<a id="premises"></a>

## 前提

1. 角标按条数算：`apps/agent-service/src/production-home.ts` 的 `external_proposals` 来源 `awaitsOwner: true`，每条提议一件。项目笔记的批准不在里面。App 里没有任何一页读这些提议：`ci/operations-pending.json` 写着 `memory.external.respond`、`memory.external.undo`、`memory.mcpSync.projectDecide`“没有客户端再调用”。
2. “直接存”没有生效：`apps/agent-service/src/production-mcp-sync.ts:308` 写死 `pushPolicy: "ask"`，所以用 `sync_memories`（同步整批记忆的工具）送来的一律等确认；只有 `propose_memory`、`propose_memories` 会走 `keepDirect`（`apps/agent-service/src/production-mcp-read.ts:1256`、`:1319`）。这是读代码得出的，没有在生产上复现，因为生产上还没有接入的 agent。批准接入时默认选的正是“直接存”（ADR 0307 决定 7）。
3. 选项写着“直接存（随时可撤销）”（`clients/apple/Sources/HimawariManage/Agents/AgentsStrings.swift`），但 agent 页上没有撤销，也看不到它存了什么。
4. 别的 agent 存的记忆在 App 里写成“你说的”：`clients/apple/Sources/HimawariManage/Memory/MemoryModels.swift:239` 的 `provenance` 只认导入批次和推断，其余都算 `.toldBy`。
5. 删除刹车（一天删得太多就停下问你）现在碰不到：`packages/persistence-sqlite/src/sqlite-mcp-memory-sync-operations.ts:383` 只收 `service_token` 进门的删除，而没有任何入口给出这个值，助手程序也还没做。
6. 日历、提醒事项这些能力现在每样一个开关，只有开和关，放在“设备”里这台设备的页面和提醒事项页（日历页、通讯录页只管 Himawari 能看到什么）：`clients/apple/Sources/HimawariManage/DeviceActions/DeviceActionViews.swift:582` 的 `AbilityToggle`，存在服务端的 `blockedActions`。
7. 服务端已有的“每次都问”开关按内置规则分（[action-rule-switches.ts](https://github.com/sixianli/himawari-agent/blob/d983b7394ddbe3b8b34cf5085c9b99776e09d8e5/apps/agent-service/src/action-rule-switches.ts)）。把 `action_preauthorize_owner_data` 这条打开，连建提醒都要等你同意（`test/integration/tool-action-registry.test.ts` 的“lets the owner switch a just-do-it built-in rule to ask every time and back”，本次跑过，通过）。开子线程、记待办、给你选项这些 Himawari 自己的步骤在 `apps/agent-service/src/production-tool-actions.ts` 里和建提醒是同一种登记，照规则表达式也会一起变成先问；这一句是读代码的推断。
8. 花钱、发给别人、删外部数据先问，由 [ADR 0285](0285-one-main-thread-subthreads-and-one-inbox.md) 决定 7 定，PR 1510 正在补齐。读过外来内容（网页、邮件）后，改动也先问，同一条决定。
9. 生产事实（`production-ops` 的 `db-size`，运行 50903038041，2026-12-22 06:29 JST）：`mcp_connections`、`external_memory_proposals`、`mcp_project_approvals`、`mcp_sync_entries`、`mcp_sync_attention` 都是 0 行。所以现在没有东西卡着，这份方案是在第一个 agent 接进来之前补好路。

<a id="root-cause"></a>

## 根因

- **等确认的东西没有去处。** 网页删掉时（ADR 0309），确认页跟着没了，角标还在数。再加上“直接存”没生效，接进来一个 agent，角标就会一直涨，而你在 App 里找不到它们。
- **问不问的开关分错了对象。** 你会想的是“改我的日历前先问我”，服务端给的是“`action_preauthorize_owner_data` 每次都问”。把后者照搬上屏，就是一页你看不懂、开了又会误伤 Himawari 日常工作的开关。

<a id="architecture"></a>

## 入口放哪、为什么

| 内容 | 放哪 | 为什么 |
| --- | --- | --- |
| 等确认的记忆、项目笔记 | Himawari 页顶上的“等你同意” | 角标把你叫来，就该只有一处要看；同意卡片已经在这页 |
| 某个 agent 直接存下的记忆、它的项目笔记 | 数据和应用 › 那个 agent | 问的是“它往里放了什么”，和暂停、撤销接入在一起 |
| 每样能力要不要先问 | 日历、提醒事项、通讯录各自的页，以及“设备”里这台设备的能力列表 | 想管日历的人会去日历页找；提醒事项页和“设备”里已经列着每样能力，把开关换成三选一，日历页、通讯录页补上同一组；同 Claude 的连接器 |
| 收回“以后都行” | 不用再问 | 不变 |

不加新的顶层入口，`clients/apple/information-architecture.json` 不用新登记。

<a id="decision"></a>

## 决定

1. **等你点头的事只有一页。** 别的 agent 送来等确认的记忆、第一次放某个项目的笔记，都作为卡片放进“等你同意”，和现有的同意卡片同一个样子。取代 ADR 0307 决定 23 里“记忆页最上面一节”的放法。
2. **一个 agent 一张卡。** 卡上写它的名字和条数，按钮是“不要”“存下”，一次处理整批。点卡片进去是全选好的列表，可以去掉其中几条再存。这里不改字，存下以后在记忆页改。
3. **处理过的能撤销。** 这批留在“处理过的”，写存下几条、没要几条；撤销就把存下的从记忆里拿掉，整张卡回到“等你同意”。
4. **角标等于卡片数。** 一个 agent 送来的一批只算一件，项目笔记也算一件；角标、Himawari 页那一行和“等你同意”页的数字由服务端同一处算出。
5. **“直接存”真的直接存。** `sync_memories` 照这个接入的设置办，设成直接存的走和 `propose_memory` 同一套保存。
6. **agent 页能看能撤。** 加一行“它存下的记忆”，按送来的批次列，每批能撤销，每条能点进记忆详情。在这里撤销等于“不要”，同样的内容再送来也不再问。批准过的项目笔记列在同一页，每个项目一个开关。
7. **来源写真名。** 别的 agent 存的记忆，来源写“<它的名字> 存进来的”，不再写“你说的”。
8. **每样能力三选一。** 日历、提醒事项、通讯录、闹钟、家居等每样能力的开关换成“直接做”“先问我”“不许”。有哪些能力、每样能选什么，由服务端按能力登记表给出，App 不写死。现有的开变成直接做，关变成不许；现在本来就先问的，显示先问我。数据和应用里的日历页、通讯录页现在没有这组能力，补上和提醒事项页一样的一组。
9. **花钱、发给别人、删外部数据没有“直接做”。** 只能选先问我或不许。读过网页或邮件后，改动照样先问，页上用一句小字写明。
10. **同一样能力只有一个答案。** 选“先问我”时，收回这样能力还在生效的“以后都行”“几天内”；你在同意卡片上选了“以后都行”，这一行就跟着显示不用再问。
11. **不做内置规则清单，删掉按内置规则分的“每次都问”开关**和它的接口。每次为什么问你，照旧写在同意卡片的“为什么问你”里。取代 ADR 0257 决定 5 的“规则页加一块只读的内置规则”。
12. **删除刹车的卡片和助手程序一起做。** 现在没有东西能触发它，先不放。到时也进“等你同意”。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `clients/apple/App/UITests/ApprovalsTests.swift`「testAnAgentsMemoriesAreOneCardThatCanBeSavedInPartAndAskedAgain」；`clients/apple/App/UITests/ApprovalsTests.swift`「testAProjectsFirstNotesAreOneCardAndTheAnswerIsUnderHandled」；`clients/apple/App/UITests/ApprovalsTests.swift`「testWithoutAnythingFromAgentsOnlyHimawarisOwnRequestsWait」 | |
| 2 | 已做 | `test/integration/mcp-write.test.ts`「[P5-3][ADR 0370] one agent's waiting memories are one card the owner saves with some left out, and can undo」；`clients/apple/Tests/HimawariManageTests/WaitingStoreTests.swift`「testSavingPartOfABatchNamesWhatWasLeftOutAndAsksForFaceID」；`test/integration/mcp-write.test.ts`「[ADR 0370] a first project note is one card, and the owner can take the approval back on the agent's page」 | |
| 3 | 已做 | `test/integration/mcp-write.test.ts`「[P5-3][ADR 0370] one agent's waiting memories are one card the owner saves with some left out, and can undo」；`clients/apple/Tests/HimawariManageTests/WaitingStoreTests.swift`「testUndoingFromHandledAsksAgain」 | |
| 4 | 已做 | `test/integration/home-feed.test.ts`「[ADR 0370] counts one agent's waiting memories as one, the same on every surface, and leaves them out of the list」；`test/integration/push-channels.test.ts`「[ADR 0370] the badge on the iPhone follows the count up and down without an alert, once for each change」 | |
| 5 | 已做 | `test/integration/mcp-write.test.ts`「[direct][ADR 0370] saves synced memories at once on a connection set to direct save」；`test/integration/mcp-write.test.ts`「[direct][ADR 0370] saves what was still waiting when the owner switches the connection to direct save and it is sent again」 | |
| 6 | 已做 | `clients/apple/App/UITests/ApprovalsTests.swift`「testAnAgentsPageLeadsToWhatItSavedAndUndoingABatchEmptiesIt」；`clients/apple/App/UITests/ApprovalsTests.swift`「testAnAgentsPageSwitchesOnlyProjectsAlreadyAnswered」；`test/integration/mcp-write.test.ts`「[ADR 0370] undoing from the agent's page counts as declined, so the same text does not ask again」 | |
| 7 | 已做 | `clients/apple/Tests/HimawariManageTests/MemoryBasisTests.swift`「testWhatAnAgentSavedNamesThatAgentInsteadOfTheOwner」 | |
| 8 | 已做 | `test/integration/device-actions.test.ts`「[ADR 0370] every ability has one of three answers, the choices come from the registry, and nothing that deletes offers doing it directly」；`test/integration/device-action-approval.test.ts`「[ADR 0370] an ability set to ask first asks even for what never asked before, and the card says the owner set it that way」；`packages/persistence-sqlite/test/device-ability-choices-migration.contract.test.ts`「[ADR 0370] carries every ability the owner had turned off over as not allowed, and leaves the rest unanswered」；`clients/apple/App/UITests/SettingsPagesTests.swift`「testTheCalendarPageOffersThreeAnswersPerAbilityAndKeepsTheOneChosen」；`clients/apple/App/UITests/SettingsPagesTests.swift`「testTheRemindersPageOffersTheSameThreeAnswers」 | |
| 9 | 已做 | `test/integration/device-action-approval.test.ts`「[ADR 0370] doing it directly still asks after outside content, for a delete, for sending to people and for owner presence」；`clients/apple/App/UITests/SettingsPagesTests.swift`「testDeletingCalendarEventsCanNeverBeDoneWithoutAsking」 | |
| 10 | 已做 | `test/integration/device-action-approval.test.ts`「[ADR 0370] saying from now on on a card answers for the whole ability, and setting it back to ask first takes that back」；`test/integration/device-action-approval.test.ts`「[ADR 0370] a few days on a card counts for the ability until it ends」 | |
| 11 | 已做 | `packages/gateway-contracts/test/gateway-v2.contract.test.ts`「[ADR-0374] takes no answer to a rule, the per-rule ask-every-time switch included」；`test/integration/tool-action-registry.test.ts`「[ADR-0370] a new revision of a built-in rule renews its standing authorization, and an off switch left by the deleted per-rule switches no longer asks」 | |
| 12 | 没做 | 照原文先不放：删除刹车的卡片和助手程序一起做，现在没有东西能触发它。2026-12-28 核对：助手程序（装在 Andy 电脑上、把别的 agent 的记忆推过来的小程序）还没排，要用 Mac；Andy 2026-12-28 起按清单挑着做，这件还没挑到 | 2027-01-31 |

<a id="options"></a>

## 放弃的做法

- **只在记忆页顶上加一节待确认**（ADR 0307 原来的写法）：等你点头的事分在两页，角标数字对不上任何一页。
- **每条记忆一张卡**：一次送来几十条，就要点几十次。
- **把 5 条内置规则列出来各配一个开关**：你没说过这些话，看不懂；打开会让 Himawari 自己的步骤也来问你。规则页刚因为“按程序内部的分法摆东西”并掉（ADR 0357）。
- **一个总开关“所有改动都先问我”**：最省事，但只想管日历的人会连提醒一起被问。ChatGPT 按应用设，Claude 按工具设，都不是全局一个。

<a id="consequences"></a>

## 后果

- 服务端要改：待确认按 agent 合成一件；批次带上 agent 名字和正文；同步工具照接入设置保存；设备能力设置从“不许名单”变成每样一个选择（要一次产品库迁移，现有设置原样带过去）。
- App 要改“等你同意”、agent 页、能力行和记忆来源，iPhone 和 Mac 共用同一套页面。
- ADR 0307 决定 23、ADR 0257 决定 5 里过期的几句，在编码的 PR 里换成指向本 ADR 的话。
- 分两个 PR：先做记忆那一半（决定 1 到 7），再做能力那一半（决定 8 到 11）。
- 验收：用真的 MCP 客户端推一批记忆，看角标、卡片、存下、撤销；再推一批设成直接存的，等你同意里不出现。能力设成先问我后让 Himawari 建日程，要出卡片；反过来设回直接做，不出卡片，而开子线程、记待办始终不出卡片。
