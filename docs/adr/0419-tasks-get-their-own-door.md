---
status: active
document_type: adr
decision_status: accepted
approved_version: "8aa1dafbf772"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrH6R1x86A2iGDbrn8tEhosB"
approved_at: "2026-12-28T06:35:58Z"
approved_choice: "同意，照原型做"
implementation: in_progress
supersedes: ""
superseded_by: ""
amends: "docs/adr/0385-the-himawari-page-shows-himawari-first-and-every-second-level-page-uses-one-skeleton.md, docs/adr/0395-each-job-stays-under-the-message-that-asked-for-it.md"
date: "2026-12-28"
covers: "clients/apple/Sources/HimawariManage/HerPage.swift, clients/apple/Sources/HimawariManage/HerEntry.swift, clients/apple/Sources/HimawariChat/ChatView.swift, clients/apple/Sources/HimawariChat/BackgroundWorkView.swift, clients/apple/Sources/HimawariChat/TasksView.swift, clients/apple/information-architecture.json, clients/apple/scripts/check-information-architecture.mjs"
verified_at: 7fb148a959238813cf0a5a83e344b0e6027d6df9
---

# ADR 0419：事有自己的门，头像页只放它是谁

<a id="contents"></a>

## 阅读导航

- [要你定什么](#ask)
- [两个问题的回答](#answers)
- [前提](#premises)
- [根因](#root-cause)
- [决定](#decision)
- [实现对照](#implementation)
- [放弃的做法](#options)
- [后果](#consequences)

“头像页”指点聊天顶部的形象进去的那一页（代码里叫 `HerPage`）。可点原型：<https://claude.ai/artifact/6Q6im5ENbADW9M9yax8W9c>。

<a id="ask"></a>

## 要你定什么

**同意把头像页里的入口分成三处：每天看的“事”放到聊天页右上角一个“任务”按钮，“它是谁、收着什么”留在头像页，开发者收进设置。**

| 入口 | 现在 | 改后 | 为什么在这里 |
| --- | --- | --- | --- |
| 等你同意 | 头像页第一行 | 任务页第一行 | 你不点头，事情不往下走 |
| 正在做 | 聊天顶部小条点开的“后台在办” | 任务页 | 和“接下来”是同一个问题：现在在忙什么 |
| 定时提醒 | 头像页 | 任务页的“接下来” | 以后才做的事，也是事 |
| 任务 | 头像页 | 任务页的“全部任务” | 你交代过的每一件 |
| 做过的事 | 头像页 | 任务页最后一行 | 事办完以后，查它改过什么，能撤的撤回 |
| Soul | 还没有 | 头像页第一组 | 它怎么说话、怎么判断；[PR 1931](https://github.com/sixianli/himawari-agent/pull/1931) 同意后才有 |
| 记忆、技能 | 头像页 | 头像页第一组 | 它记住的你和它会的，最要紧的内容 |
| 照片和文件 | 头像页，带三个预览 | 头像页第二组，只有一行 | 找东西时才来；预览占两行高，标题还显示不全 |
| 项目 | 头像页，有才显示 | 头像页第二组，有才显示 | 它替你做出来的软件 |
| Himawari 的邮箱 | 头像页 | 头像页第二组 | 它自己的地址和收到的信，不是要做的事 |
| 设置 | 头像页 | 头像页最后一行 | 不常改的都在里面 |
| 开发者 | 头像页最后一行 | 设置最后一行 | 看服务用的，和你用 Himawari 办事无关 |

<a id="answers"></a>

## 两个问题的回答

**ChatGPT 和 Claude 遇到同样情况怎么做、用户看到什么。**

- ChatGPT：定时任务在侧栏里单独一页，“On the web, open **Scheduled** in the sidebar”（[帮助](https://help.openai.com/en/articles/10291617-tasks-in-chatgpt)）；设置里的通知那一页只留一个跳过去的链接。文件在侧栏的 Library（[帮助](https://help.openai.com/en/articles/20001052-using-library-to-manage-files-in-chatgpt)）。
- Claude：侧栏里有 Projects、Your library 和 Explore，定时任务在 Explore 的 Scheduled，做出来的东西在 library（[帮助](https://support.claude.com/en/articles/18694317-get-started-with-the-new-look-in-claude)）。
- 两家都把“事”“东西”“设置”分在不同的门里。它们的帮助没有写 iPhone 上具体在哪一行，这一点没有核实。Himawari 只有一个对话，没有对话列表要放，所以不加侧栏，用一个按钮。
- 苹果：“Prioritize only the most important items for inclusion in the main toolbar area”“Group toolbar items logically by function and frequency of use”（[Toolbars](https://developer.apple.com/design/human-interface-guidelines/toolbars)）；“Put general, infrequently changed settings in your custom settings area”（[Settings](https://developer.apple.com/design/human-interface-guidelines/settings)）。

**根因还是表面。** 是根因，见[下面](#root-cause)。只给现在的列表加分组标题是表面修补。

<a id="premises"></a>

## 前提

1. Andy 2026-12-28 的问题清单第 6 项原话：“我觉得这个设置入口太杂乱了，有些东西不应该放到这里，有的东西是需要独立一个入口的”。清单的建议：“任务和定时提醒是每天要看的，应提到主界面一级入口”“开发者收进设置”“头像页定位应是 Himawari 的主页/身份页，不是杂物抽屉”；验收：“高频项不超过两次点击可达”。
2. 现在的分组：第一组 `own` 有八个入口，第二组是设置和开发者，“等你同意”另外画在最上面。来源：`clients/apple/Sources/HimawariManage/HerEntry.swift` 的 `group`、`clients/apple/Sources/HimawariManage/HerPage.swift` 的 `body`。
3. 12-22 同意的那版规定“记忆、照片和文件、任务、做过的事、定时提醒”放一组，预览和“开发者”留在头像页。来源：[ADR 0385](0385-the-himawari-page-shows-himawari-first-and-every-second-level-page-uses-one-skeleton.md#decision) 决定 2 和 4。
4. 聊天页要干净：Andy 2026-12-03“我其实是想保持整个对话界面简洁，符合用户的交互直觉”。来源：`docs/ui-ux-design-guide.md` 第 57 条。
5. 聊天顶部的小条点开是另一页“后台在办”，能当场同意、停掉、跳回原话。来源：[ADR 0395](0395-each-job-stays-under-the-message-that-asked-for-it.md) 决定 8、`clients/apple/Sources/HimawariChat/BackgroundWorkView.swift` 的 `BackgroundWorkSheet`。
6. 任务页要的内容 App 都已经读得到：手上的事和今天做完的（`BackgroundWorkSheet`）、定时提醒（`TimersPage`）、每一轮（`TasksPage`）、做过的事（`DoneActionsPage`）、等你同意（`ApprovalsView`）。所以不用改服务端。
7. 规则页的入口正在去掉（[PR 1928](https://github.com/sixianli/himawari-agent/pull/1928)）；“欠着的事”会多一行（[PR 1904](https://github.com/sixianli/himawari-agent/pull/1904)，还没合并）。
8. 聊天排版正由另一个线程重排，头像的位置和大小以它的方案为准，右上角的位置已和它说好。

<a id="root-cause"></a>

## 根因

头像是全 App 唯一的门。Himawari 每多一样本事，就只能往这一页或设置里加一行：入口登记表 2026-11-29 建的时候有 10 个入口，现在 19 个。同一件“事”还按数据存在哪张表拆成了四个入口：没做的在定时提醒，在做的在小条里，做完的在任务，改过的在做过的事。

现有的检查只要求新入口写出“属于哪一组、为什么”，不管那一组是不是已经装了两类东西，所以拦不住。

<a id="decision"></a>

## 决定

1. **聊天页右上角加一个“任务”按钮。** 系统的圆形玻璃按钮，图标用现有的清单图标，点击区域不小于 44 点。头像不动，仍是头像页的门。聊天页以后不再加别的常驻按钮。
2. **按钮只在等你同意时带红色数字，** 数的是此刻等你点头的件数，0 件不显示。头像下面的小条已经写了“几件等你同意”时，按钮不再重复。
3. **任务页从上到下是一件事的先后：** 等你同意；正在做；接下来；今天做完的；做过的事。没有内容的那一段不出现；全都没有时写一句“现在没有事”，仍能进全部任务和全部定时提醒。
   - “正在做”就是现在“后台在办”的内容，当场同意、停掉、跳回原话都保留。小条点开也到这一页，原来那一页删掉。
   - “接下来”列今天和明天到点的定时提醒；这两天都没有时列最近的一个。下面一行“全部定时提醒”。
   - “今天做完的”照“后台在办”现在的算法，下面一行“全部任务”。
   - “做过的事”是一行，写明“改过、发过、删过什么，能撤的在这里撤”。
   - “欠着的事”合进来以后，放在“做过的事”下面，有才显示。
4. **头像页只有三组：** Soul、记忆、技能；照片和文件、项目、Himawari 的邮箱；设置。没接通或没内容的行照旧不显示。
5. **照片和文件只留一行，** 去掉三个预览，连同只给它用的代码一起删。
6. **开发者放在设置最后一行，** 仍只有服务器认定的运营者看得到。
7. **每样东西只有一个入口。** 搬走的行不在头像页留影子。通知、聊天里的卡片和链接照旧直接打开对应的那一页。
8. **Mac 不加这个按钮。** Mac 的侧栏一直在屏幕上，每样都是点一次就到（[ADR 0394](0394-the-mac-app-is-laid-out-for-a-mac-and-not-a-phone-page-in-a-window.md)）；侧栏里的先后按这里的三类排，“开发者”留在侧栏最后。
9. **门槛。** `clients/apple/information-architecture.json` 的每一组登记它回答哪一个问题（现在有什么事、它是谁和收着什么、怎么设），每个入口登记它回答的问题；两边不一致，或者一个入口出现在两组，`npm run check:information-architecture` 就报错。用改之前的登记表做反例。界面测试量：从聊天到任务页一下，到定时提醒、全部任务、做过的事、记忆、文件都不超过两下；头像页在默认字号下不用滑就看全。
10. **验收。** 附 GitHub Mac 模拟器的浅色、深色和最大字号截图。反向：没有等你同意的事时按钮没有红点；没有任何事时任务页没有空的分组；普通用户的设置里没有“开发者”。

<a id="implementation"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `clients/apple/App/UITests/JobsUnderTheirQuestionTests.swift`「testTheTasksButtonOpensWhatIsUnderWayNextAndDone」 |  |
| 2 | 已做 | `clients/apple/App/UITests/JobsUnderTheirQuestionTests.swift`「testWithNothingGoingTheTasksPageSaysSoAndTheButtonShowsNoNumber」；小条已经写了时不重复：`clients/apple/App/UITests/JobsUnderTheirQuestionTests.swift`「testTheTasksButtonOpensWhatIsUnderWayNextAndDone」 |  |
| 3 | 没做 | 五段和空的时候都做了（`clients/apple/App/UITests/JobsUnderTheirQuestionTests.swift`「testTheTasksPageListsMattersInTheOrderTheyHappen」，`clients/apple/Tests/HimawariCoreTests/TimersTests.swift`「comingUpIsTodayAndTomorrowOrTheNearestOneAfterThat」）。差“欠着的事”那一行，跟 [PR 1904](https://github.com/sixianli/himawari-agent/pull/1904) 一起合进来 | 2027-01-11 |
| 4 | 没做 | 记忆、技能、照片和文件、项目、邮箱、设置都照这样排了（`clients/apple/App/UITests/SettingsPagesTests.swift`「testTheHimawariPageShowsItsEntriesAndNoOldOnes」）。差 Soul 那一行，在 [PR 1931](https://github.com/sixianli/himawari-agent/pull/1931) | 2027-01-11 |
| 5 | 已做 | 不再出现「LatestFilesStrip」；不再出现「her.latestFile」 |  |
| 6 | 已做 | `clients/apple/App/UITests/SettingsPagesTests.swift`「testTheSettingsPageHoldsTheRarelyChangedEntries」 |  |
| 7 | 已做 | `npm run check:information-architecture`；`clients/apple/App/UITests/SettingsPagesTests.swift`「testTheHimawariPageShowsItsEntriesAndNoOldOnes」 |  |
| 8 | 没做 | 手机上的按钮不在 Mac 上出现，侧栏已按三类排，“开发者”在最后。差：Mac 点小条还是打开原来那一页，等 [PR 1901](https://github.com/sixianli/himawari-agent/pull/1901) 换成右边栏时删 | 2027-01-11 |
| 9 | 已做 | `npm run check:information-architecture`；`clients/apple/App/UITests/JobsUnderTheirQuestionTests.swift`「testTheTasksButtonOpensWhatIsUnderWayNextAndDone」；`clients/apple/App/UITests/SettingsPagesTests.swift`「testTheHimawariPageShowsItsEntriesAndNoOldOnes」 |  |
| 10 | 已做 | 反向：`clients/apple/App/UITests/JobsUnderTheirQuestionTests.swift`「testWithNothingGoingTheTasksPageSaysSoAndTheButtonShowsNoNumber」；`clients/apple/App/UITests/SettingsPagesTests.swift`「testTheDeveloperEntryShowsOnlyWhenTheServerAnswersAndOpensTheOverviewAndStatus」；浅色、深色和最大字号截图在 [PR 1933](https://github.com/sixianli/himawari-agent/pull/1933) |  |

<a id="options"></a>

## 放弃的做法

- **只给现在的列表加四个分组标题。** 点击次数没变，下一样新本事还是加在这里。
- **底部放一排标签页（对话、任务、记忆、设置）。** 每一屏都少一条高度，输入框也要往上挪；Himawari 的主角是对话，不是四个并列的地方。
- **加左侧栏，照 ChatGPT 和 Claude。** 它们的侧栏主要放一长串对话；Himawari 只有一个对话，侧栏里只剩几行，还多一次滑动。
- **任务和定时提醒各做一个按钮。** 想知道“现在和接下来有什么事”要看两处，聊天页也多一个按钮。
- **邮箱放进任务页（问题清单的建议）。** 它是收着信的地方，和文件一样是找东西时才去。
- **记忆也放到聊天页。** 每天不需要看；放在头像页第一组，两下就到。

<a id="consequences"></a>

## 后果

- 聊天页多了一个常驻按钮，比前提 4 说的“简洁”退了一点；换来每天看的事从两下变一下。
- 开发者从两下变三下（头像、设置、开发者）。
- 去掉预览后，刚做好的文件要多点一下；聊天里那条回答下的文件卡不变。
- [ADR 0385](0385-the-himawari-page-shows-himawari-first-and-every-second-level-page-uses-one-skeleton.md) 决定 2、3 和决定 4 里“开发者”那句改成照这份；其余不变。`docs/ui-ux-design-guide.md` 第 57、88 条在编码的 PR 里一起改。
- 只改 iPhone 界面，不动服务端、数据库和发给模型的内容；要退回，退回上一版 App 就行。
- 不花钱。
