---
status: active
document_type: adr
decision_status: accepted
approved_version: "e557b35ee8e8"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrAe9uuErFE2mEsuSJXmx2w8"
approved_at: "2026-12-30T16:37:13Z"
approved_choice: "两样都照推荐做"
supersedes: ""
superseded_by: ""
amends: "docs/adr/0419-tasks-get-their-own-door.md, docs/adr/0395-each-job-stays-under-the-message-that-asked-for-it.md, docs/adr/0384-the-chat-input-is-one-thin-bar-whose-buttons-appear-only-when-they-can-act.md"
date: "2026-12-30"
covers: "clients/apple/Sources/HimawariManage/HerTasksPage.swift, clients/apple/Sources/HimawariManage/HerAheadPage.swift, clients/apple/Sources/HimawariManage/HerPastPage.swift, clients/apple/Sources/HimawariChat/JobCards.swift, clients/apple/Sources/HimawariChat/TasksButton.swift, clients/apple/Sources/HimawariCore/Timers.swift"
verified_at: 4ce438cbe45ec15bf32d345d5be483b34504cd86
---

# ADR 0434：任务页按到点会发生什么来排，入口放到输入框左边

<a id="ask"></a>

## 要你定什么

**两件事：任务页换成原型右边那样；它的入口从聊天页右上角挪到输入框左边。** 可点原型：<https://claude.ai/artifact/2UnjAuE54gDRK5A76avprc>，忙、等你、没事、很多提醒、全空五种情况和深浅色都能切，入口的四种放法都能点。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。** ChatGPT 把定时的事单独放一页，在那里看结果、看时间、暂停或删掉（<https://help.openai.com/en/articles/10291617-tasks-in-chatgpt>）。Things 把今天、以后、办完的分开，办完的归进“日志”（<https://culturedcode.com/things/support/articles/4001304/>）。苹果说控件“in the middle or bottom area of the display”更容易够到（<https://developer.apple.com/design/human-interface-guidelines/designing-for-ios>），列表的字要短、少截断（<https://developer.apple.com/design/human-interface-guidelines/lists-and-tables>）。Claude 手机上这类页面怎么排，没有查到一手说明。

**根因还是表面。** 是根因，见[前提](#premises)第 2 到第 5 条：名字没有存、种类没有画、内容和入口共用一种行。换颜色、加图标都不解决。

<a id="premises"></a>

## 前提

1. Andy 2026-12-31 看任务页截图：“突不出重点，乱糟糟的”“一眼看上去看不出区别”；又问：“还有那个入口的位置，你确定放在右上角是最佳的吗？”
2. 一次性提醒没有名字：`apps/agent-service/src/production-timer-control.ts` 给每条提醒固定交出 `title: null`，模型用的 `reminder_create` 只有 `text`，没有标题参数（`docs/prompts/main-thread-tools.json`）。周期任务和条件任务有标题。
3. 没有名字时，`clients/apple/Sources/HimawariCore/Timers.swift` 的 `name` 取正文前 20 个字加省略号，和屏幕还剩多宽无关。
4. 数据里有种类（同一个文件的 `OwnerTimer`：提醒、周期、跟进、条件），任务页的行只用了名字和时间（`clients/apple/Sources/HimawariManage/HerTasksPage.swift`）。
5. 任务页里，提醒、“全部定时提醒”“全部任务”“欠着的事”都用 `HerLinkLabel` 画，长得一样。
6. 入口现在的位置来自 [ADR 0419](0419-tasks-get-their-own-door.md)，理由是“每天看的事从两下变一下”，没有讨论单手够不够得到，也没有讨论压住聊天的字。聊天顶上只留形象、两边有字，是 Andy 2026-12-28 选的（“头像两边照旧有字”）。
7. 没量过的：他一天打开任务页几次。没有找到现成的读数，这份方案不依赖这个数。

<a id="decisions"></a>

## 决定

1. **每件事都有短名字。** 设提醒时由模型起名（和周期任务同一个长度上限），存下来，三端都用它。以前没名字的，显示原话，最多两行，放不下才由系统截断；数 20 个字的截法删掉。
2. **页面从上到下是四种事，四种样子。** 没有内容的那段不出现。
   - 等你点头：卡片，写清是什么事，当场能点同意或不要；点文字看完整内容。欠着的事里现在能办的，也在这里问。
   - 正在做：卡片，一行正在做的那一步，会动；右边一个停止键。花费和第几步放进详情。
   - 接下来：不套卡片，按天分，左边一列是钟点；名字下面写到点会发生什么：“提醒你”“Himawari 去办”或“Himawari 接着办”，有周期的带上周期。列今天和明天的，都没有就列最近一个。
   - 今天办完的：灰一档，写结果；改过东西又撤得回的写“能撤回”。
3. **四个只当门的行去掉，并成两个，放在标题右边。** “接下来”右边是“全部”：到点的、等条件的、暂停的、还差本事办不到的（原来的“欠着的事”）。“今天办完的”右边是“以前的”：两栏，“交代的事”（原来的“全部任务”）和“改动”（原来的“做过的事”，撤回在这里）。只有等条件的、暂停的或欠着的时，“接下来”写“这两天没有”，门还在；当天没有办完的事时，“以前办的”是页尾一行灰字。
4. **入口放到输入框左边，** 44 点的圆形玻璃按钮，一直在。有事在做时外面一圈在转，角上是件数；有事等你时是红色件数；没事时只有图标。系统开了减少动态效果时圈不转。读屏念出件数。
5. **打字时按钮收起，** 输入框宽度还回来；键盘收下去再出现。
6. **聊天顶上只留形象。** 右上角按钮和形象下面写“几件在办”的小条都去掉，断线提示不动。头像页、设置、Mac 侧栏不改。
7. **门槛。** 入口登记表改成两个门，`npm run check:information-architecture` 照旧核对。测试：没名字的提醒不再按字数截断；四种事各自的组件；没有事时没有空的分组；按钮在输入框左边、点击区域不小于 44 点；打字时收起。
8. **验收。** 附 GitHub Mac 模拟器上五种情况的浅色、深色和最大字号截图。反向：没有等你的事时没有红色；没有在做的事时圈不出现。

<a id="implementation"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | 以前没名字的显示原话、不再数 20 个字：`clients/apple/Tests/HimawariCoreTests/TimersTests.swift`「aTimerWithoutATitleShowsTheWholeFirstLineOfItsTaskAndIsNotCutByCounting」；`clients/apple/App/UITests/JobsUnderTheirQuestionTests.swift`「testAReminderWithoutANameShowsItsWordsInsteadOfBeingCutByCounting」；设提醒时起名并存下来：`test/integration/memory-page-and-rules.test.ts`「[ADR-0434] a reminder keeps the short name it was set with, one from an older call has none, and deleting its memory clears the name」 |  |
| 2 | 已做 | `clients/apple/App/UITests/JobsUnderTheirQuestionTests.swift`「testTheTasksPageListsMattersInTheOrderTheyHappenAndEachKindLooksItsOwnWay」；`clients/apple/Tests/HimawariCoreTests/TimersTests.swift`「timersAreListedDayByDayInTheOrderTheyHappen」；欠着的事里现在能办的在这里问：`clients/apple/App/UITests/SettingsPagesTests.swift`「testWhatBecamePossibleIsAskedOnTheTasksPageAndWhatIsStillMissingIsNot」 |  |
| 3 | 已做 | `clients/apple/App/UITests/JobsUnderTheirQuestionTests.swift`「testTheTasksButtonOpensWhatIsUnderWayNextAndDone」；`clients/apple/App/UITests/SettingsPagesTests.swift`「testOwedThingsAreGroupedByWhatIsMissingAndReadyOnesAreNoLongerAmongThem」 |  |
| 4 | 已做 | `clients/apple/App/UITests/JobsUnderTheirQuestionTests.swift`「testTheTasksButtonStandsLeftOfTheInputAndLeavesWhileTyping」；`clients/apple/App/UITests/JobsUnderTheirQuestionTests.swift`「testAnEarlierJobWaitingForYouStaysUnderItsOwnQuestionAndTheTasksButtonCountsIt」；一问一答不算在做的事：`clients/apple/Tests/HimawariCoreTests/OngoingWorkTests.swift`「aQuestionBeingAnsweredInTheChatIsNotAJob」；`clients/apple/Tests/HimawariCoreTests/OngoingWorkTests.swift`「anAnswerThatOnlyTalksIsNotAJobEvenAfterYouSaySomethingElse」 |  |
| 5 | 已做 | `clients/apple/App/UITests/JobsUnderTheirQuestionTests.swift`「testTheTasksButtonStandsLeftOfTheInputAndLeavesWhileTyping」 |  |
| 6 | 已做 | `clients/apple/App/UITests/ChatComposerTests.swift`「testNothingStandsAtTheTopButHimawariWhileWorkGoesOn」；不再出现「BackgroundWorkCapsule」 |  |
| 7 | 已做 | `npm run check:information-architecture`；`clients/apple/App/UITests/JobsUnderTheirQuestionTests.swift`「testWithNothingGoingTheTasksPageSaysSoAndTheButtonShowsNoNumber」 |  |
| 8 | 已做 | 五种情况的浅色、深色和最大字号截图：`clients/apple/App/UITests/JobsUnderTheirQuestionTests.swift`「testTheFiveKindsOfDayInLightDarkAndTheLargestText」；反向：`clients/apple/App/UITests/JobsUnderTheirQuestionTests.swift`「testWithNothingGoingTheTasksPageSaysSoAndTheButtonShowsNoNumber」 |  |

<a id="options"></a>

## 放弃的做法

- **留在右上角、写出件数。** 看得出状态了，还是不好够，而且更宽，压住更多字。
- **有事才出现，浮在输入框上面。** 没事时想看以后的提醒，得另找一个地方进，一样东西就有了两个门。
- **并进头像页。** 每次多点一下，又把“有什么事”和“它是谁”混回一页，正是 ADR 0419 改掉的。
- **放进输入框的加号里。** 加号是“给这句话加东西”，看任务不是；也显示不出状态。

<a id="consequences"></a>

## 后果

- 没打字时输入框窄 54 点。
- 给 `reminder_create` 加标题参数会改一次发给模型的工具定义，上线后第一轮缓存要重建一次。
- 改动 Andy 2026-12-28 同意的 ADR 0419 决定 1、2、3，ADR 0395 的小条，和 ADR 0384 的输入框宽度；编码时在同一个 PR 里改那三份和 `docs/ui-ux-design-guide.md` 第 63、88 条。
- 要退回，退回上一版 App 就行；已存的名字留着不碍事。
