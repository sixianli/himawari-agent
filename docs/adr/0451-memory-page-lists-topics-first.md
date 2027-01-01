---
status: active
document_type: adr
decision_status: accepted
approved_version: "8e14afa6099c"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrWcsrxRSS7sGDGxnVHAuMrm"
approved_at: "2027-01-01T16:15:48Z"
approved_choice: "先看分类，开关在最上面"
implementation: implemented
supersedes: ""
superseded_by: ""
amends: "docs/adr/0357-your-standing-rules-live-in-the-memory-page-not-a-separate-rules-page.md"
date: "2027-01-01"
covers: "clients/apple/Sources/HimawariManage/MemoryRootView.swift, clients/apple/Sources/HimawariManage/MemoryTrashPage.swift, clients/apple/Sources/HimawariManage/Memory/MemoryModels.swift, clients/apple/Sources/HimawariManage/Mac/MacMemoryPage.swift"
verified_at: 775146cdfeab2b3081b9225a30ff89c0743870ad
---

# ADR 0451：记忆页先列分类，开关、整理和回收站不再排在所有记忆后面

<a id="ask"></a>

## 要你定什么

**记忆页第一层只列分类，点进一类再看记忆；“记住新的事”开关放在最上面，回收站和“最近的整理”跟在分类后面。** 可点原型（从聊天页点头像开始，能切“现在”和另一种做法，记忆全是编的）：<https://claude.ai/artifact/3kSz9Kn5D1HLY2N7LNevWW>。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。**

- Claude：记忆按主题列出，点进一个再看、再改：“Everything Claude remembers is listed under **Topics** … Select any topic to read it, then use the edit icon to change it or select "Delete" to remove it”（<https://support.claude.com/en/articles/11817273-use-claude-s-chat-search-and-memory-to-build-on-previous-context>）。
- ChatGPT：记忆在 Settings → Personalization → Memory，开关和管理入口在同一层（<https://help.openai.com/en/articles/8590148-memory-faq>）。手机上列表的具体排法，官方说明没写。
- 苹果备忘录：“最近删除”在文件夹那一层：“In the folder list, tap Recently Deleted”（<https://support.apple.com/guide/iphone/delete-and-recover-notes-iph904eee369/ios>）。照片也把它放在“精选集”的“实用工具”里，不接在照片后面（<https://support.apple.com/en-us/104967>）。

**根因还是表面。** 根因是所有记忆平铺在第一层，页面长度跟着记忆条数涨，排在后面的东西就越来越远，找记忆也一样要一直滑。只把三项搬到顶上，或只收进菜单，是表面：三项近了，记忆还是难找。

<a id="premises"></a>

## 前提

第 2、3、6 条写的是改之前的代码，链接固定在改之前的提交。

1. Andy 2027-01-02 看记忆页截图：“如果有很多记忆的话，我得我得滑到最下边，我才看得到这一个。”
2. 三项排在全部记忆之后：[改之前的 MemoryRootView.swift](https://github.com/sixianli/himawari-agent/blob/775146cdfeab2b3081b9225a30ff89c0743870ad/clients/apple/Sources/HimawariManage/MemoryRootView.swift) 先放全部记忆，再放那一组；每条记忆最多三行（`MemoryRowLabel` 的 `shownLines`）。
3. 改之前按细分类分组，没有细分类才用大分类，组数没有上限：[改之前的 MemoryModels.swift](https://github.com/sixianli/himawari-agent/blob/775146cdfeab2b3081b9225a30ff89c0743870ad/clients/apple/Sources/HimawariManage/Memory/MemoryModels.swift) 的 `MemoryOrganizer.groups`。大分类只有十种：`packages/application/src/ports/memory-projection.ts` 的 `MEMORY_CATEGORIES`。服务端每条记忆两样都给了 App，不用改接口。
4. 组内没有按时间排：`packages/persistence-sqlite/src/sqlite-memory-operations.ts` 的 `listActive` 按编号排。
5. “最近的整理”只有 7 天内的（`apps/agent-service/src/production-memory-control.ts` 的 `CHANGE_BATCHES_SHOWN_MS`）；回收站留多少天由 `ClientCapabilities.memoryTrashDays` 给。
6. Mac 的开关已在工具栏，“最近的整理”和“回收站”同样排在全部记忆后面：[改之前的 MacMemoryPage.swift](https://github.com/sixianli/himawari-agent/blob/775146cdfeab2b3081b9225a30ff89c0743870ad/clients/apple/Sources/HimawariManage/Mac/MacMemoryPage.swift)。
7. 从哪进来：聊天页点头像，进 Himawari 页，点第一组里的“记忆”；它不在“设置”里（`clients/apple/Sources/HimawariManage/HerEntry.swift` 的 `onHerPage`）。这次不改入口。
8. Andy 2027-01-02 看第 2 版原型问：“为什么分类那一页的开关还是放在最下面？”
9. 入口归属不变：三项都属于 `clients/apple/information-architecture.json` 里 `memory` 这个入口的目标 G2，“看和改它记住了我什么，或让它别再记”。

在原型里量（393 点宽的手机，编的记忆）：现在 56 条要滑 6.3 屏才看到这三项，200 条要滑 21.6 屏；改后两种一样长：开关在最上面，不用滑；十类全有时，最后两行要再滑一点。这是网页原型的数，不是真机的数；生产里有多少条没有查。

三项各自什么时候用（这是推断，没有使用次数的数据）：

| 项 | 什么时候用 | 要多快 |
| --- | --- | --- |
| 记住新的事 | 很少动 | 关着时要一眼看到 |
| 回收站 | 刚删错一条 | 马上 |
| 最近的整理 | 发现记忆变了、少了 | 7 天内 |

<a id="decisions"></a>

## 决定

1. iPhone 记忆页第一层每个大分类一行，右边写条数，用系统列表行。没有记忆的分类不出现；“规矩”在最前，其余照服务端分类的固定次序。认不出的分类归到“其他”，所以行数有上限，不跟着记忆条数涨。
2. “记住新的事”开关单独一组，放在分类上面：它管的是整页，关着时一进来就要看到。分类下面一组：“回收站”（右边写条数）、“最近的整理”。回收站提到整理前面，因为删错最急。没有内容的照旧不出现。
3. 点进一类是这一类的全部记忆，新记下的在前；有细分类的按细分类分组。每条的样子和详情页不变。
4. 搜索留在第一层，一次搜全部分类；结果点开直接到那条记忆。
5. 从聊天、做过的事等处打开某条记忆或某次整理，仍然直接到那一页，不经过分类。
6. Mac 不加一层：“最近的整理”收成一行，和“回收站”一起固定在列表底边，不跟着记忆滚；开关留在工具栏。

<a id="implementation"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `clients/apple/Tests/HimawariManageTests/MemoryRuleGroupTests.swift`「testTopicsFollowTheServersOrderWithRulesFirstAndLeaveOutEmptyOnes」、`clients/apple/Tests/HimawariManageTests/MemoryRuleGroupTests.swift`「testACategoryTheAppDoesNotKnowCountsAsOtherSoTheListStaysBounded」；连真服务器比 56 条和 200 条的行数和位置：`clients/apple/App/UITests/EndToEndTests.swift`「testTheMemoryPageStaysAsLongWithTwoHundredMemoriesAndEveryRowStillLeadsSomewhere」 |  |
| 2 | 已做 | `clients/apple/App/UITests/SettingsPagesTests.swift`「testTheMemoryPageListsOnlyTopicsThatHoldSomethingUnderTheSwitchAndEachOpensItsMemoriesNewestFirst」（开关、分类、回收站的先后，空回收站不出现）、`clients/apple/App/UITests/SettingsPagesTests.swift`「testRecentTidyUpsOpenABatchWithItsUndoAndThePlainMemoryPageHasNone」 |  |
| 3 | 已做 | `clients/apple/Tests/HimawariManageTests/MemoryRuleGroupTests.swift`「testATopicListsTheNewestFirstAndUngroupedMemoriesBeforeTheGroups」；`clients/apple/App/UITests/SettingsPagesTests.swift`「testTheMemoryPageListsOnlyTopicsThatHoldSomethingUnderTheSwitchAndEachOpensItsMemoriesNewestFirst」 |  |
| 4 | 已做 | `clients/apple/App/UITests/SettingsPagesTests.swift`「testSearchingTheMemoryPageLooksThroughEveryTopicAndOpensTheMemoryItself」 |  |
| 5 | 已做 | 从记忆的来源、聊天里的整理和服务器状态打开：`clients/apple/App/UITests/SettingsPagesTests.swift`「testAMemoryFromAFileOpensThatFilesMemoriesWithAnUndo」、`clients/apple/App/UITests/SettingsPagesTests.swift`「testServerStatusShowsBackgroundMemoryUpkeepAndOpensWhatWaitsRetriesAndTheTidyUps」 |  |
| 6 | 已做 | `clients/apple/Tests/HimawariMacUITests/MacPageUseTests.swift`「whatIsKeptAtTheFootOfAListStaysInTheWindowHoweverManyRowsAreAbove」 |  |

<a id="options"></a>

## 放弃的做法

- **三项收进右上角一个入口，记忆照旧平铺**：点右上角的设置图标进一页“管理记忆”，里面是同样的开关和行。看记忆少点一下，三项随时够得到；但记忆还是要滑着找，开关关着时在外面看不出来。原型里能点来比。第 1 版用的是下拉菜单，开关在系统菜单里只能显示成打勾，和 App 别处的开关不一样，Andy 2027-01-02 说不喜欢，已去掉。
- **开关也放在分类下面**（第 2 版）：十类全有时它贴着屏幕底边，关没关不显眼，放弃。
- **记忆照旧平铺，三项整组搬到顶上**：三项近了，但记忆还是要一直滑着找，滑下去以后也还要滑回来。
- **先列分类，三项全放在分类上面**：回收站和整理只在出错时用，却每次都把分类往下推两行。
- **搬到“设置”或“你的数据”**：发现记忆不对时人在记忆页，不会去那里找。

<a id="consequences"></a>

## 后果

- 看一条记忆多点一下，记忆很少时也一样；搜索不受影响。
- 字号调得很大时第一层也要滑，但长度仍然有上限。
- 只改 App，不改服务端、不动数据。
- 编码时要有的验收：同一台模拟器上 56 条和 200 条假记忆，第一层一样长、三项位置一样；反向：空分类和空回收站不出现。
