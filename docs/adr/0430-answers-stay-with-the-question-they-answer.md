---
status: active
document_type: adr
decision_status: accepted
approved_version: "fb0c02b094e5"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgr1ud5QuzBF2nnX6t6Htdkf7"
approved_at: "2026-12-30T00:39:58Z"
approved_choice: "同意，照原型改"
implementation: implemented
supersedes: ""
superseded_by: ""
amends: "docs/adr/0395-each-job-stays-under-the-message-that-asked-for-it.md, docs/adr/0418-your-words-reach-the-job-at-once.md, docs/adr/0338-himawari-asks-before-touching-your-files-it-was-not-asked-to.md"
date: "2026-12-30"
covers: "clients/apple/Sources/HimawariCore/TranscriptLayout.swift, clients/apple/Sources/HimawariCore/BubbleLayout.swift"
verified_at: e905600fe55aa35325906a7a5b54e7eef161d8c7
---

# ADR 0430：答案跟着自己的问题，隔多远看是不是同一件事

<a id="ask"></a>

## 要定什么

**连着问两件事时，答案直接接在自己的问题下面；两件事之间隔得开，同一件事靠得近。** 可点原型：<https://claude.ai/artifact/WAeJfCWXWGN7Bjb3caeEkT>。三种情况（连问两件、先问的后答完、中途补一句）都能放一遍，能在“现在”和“改后”之间切换，能显示每处距离、换最大字号和深浅色。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。** 苹果“信息”能对某一条单独回复（<https://support.apple.com/en-ng/104974>），官方页没有写回复排在哪里。ChatGPT 和 Claude 的手机 App 在“连问两件、两件同时答”时怎么排，没有找到官方说明，所以没有可以照搬的样子。距离照苹果《Human Interface Guidelines》：“you might use negative space, container shapes, or separator lines to show which elements are related and which are unrelated”（<https://developer.apple.com/design/human-interface-guidelines/layout>）。

**为什么不照“信息”那样一律按时间往下排。** 那是两个人各说各的，谁也不欠谁一个答案。这里每个问题都在等自己的答案，读的人要找的是“这句答了什么”，不是“哪句先到”。

**根因还是表面。** 根因有两个，不是把 2 调大：

1. 距离只看“谁说的”，不看“是不是同一件事”。
2. 答案的位置只看“什么时候写完”，不看它的问题后面有没有答过别的。原处只剩一行“做完了 · 看结果”，答案另靠引用条说明答的是谁，回执再说明这句没有接进上一件。三样东西都在补同一个位置错误。

<a id="premises"></a>

## 前提

| 编号 | 前提 | 来源 |
| --- | --- | --- |
| 1 | Andy 嫌两个回答挤在一起 | 2026-12-30 09:25 JST：“气泡之间的距离太小了！” |
| 2 | 他觉得整页有问题 | 2026-12-30 09:26 JST：“这个页面你看出什么问题了吗？”，截图是 08:21 连着问的“我在哪里？”和“今天我恢复得咋样？” |
| 3 | 同一方连着的两条就隔 2 点 | `clients/apple/Sources/HimawariCore/BubbleLayout.swift`：`gap = entry.speaker == entries[index - 1].speaker ? .inGroup : .newSpeaker`；`tokens.json` 里同一方的距离是 2，换人 14，过程行上下 6 |
| 4 | 答案不在问题后面时，原处补一行“做完了 · 看结果” | `clients/apple/Sources/HimawariCore/TranscriptLayout.swift` 的 `close()`：答案离得远（`far`）时，做完的过程行也留着 |
| 5 | 旧任务的结果一律放最下面 | [ADR 0395](0395-each-job-stays-under-the-message-that-asked-for-it.md) 决定 7：“作为新消息出现在最下面，上面引用原话”。做它的线程 2026-12-30 核对：理由是做了几分钟的结果插回上面会看不到，写好的历史也不能改；没有找到答案放在原处出过事故的记录，“第一句其实先答”当时没有单独想过 |
| 6 | 现有的“第一个字是几点写的”不能拿来定位置 | `apps/agent-service/src/production-run-observations.ts` 写的 `first_text_at` 给统计用，写失败会跳过，而且“我先查一下”也算第一个字（同一条线程核对） |
| 7 | 回执“另一件事，单独答”没有事故依据，但它是改判的入口 | [ADR 0418](0418-your-words-reach-the-job-at-once.md) 决定 5、6；做它的线程 2026-12-30 核对。真出过的毛病只有一个：12-27 补一句后 47 秒才读到，屏幕上没说听没听到 |
| 8 | 文件只要有过上一版，就在卡片下面挂“看改动” | `clients/apple/Sources/HimawariChat/MessageFilesView.swift`：`if file.hasEarlierVersions, let changes, let openChanges` |
| 9 | 开场白写在过程行，不进气泡 | ADR 0429 决定 4（[PR 2071](https://github.com/sixianli/himawari-agent/pull/2071)，另一张卡等 Andy 定）。它没定下来时，本文照样成立 |

<a id="decisions"></a>

## 决定

1. **答案接在自己的问题下面。** 过程行原地变成答案，不带引用条，也没有“做完了 · 看结果”。两件同时在写，就各写各的。
2. **只有后面的问题已经先答了，它才作为新消息出现在最下面，带着你当时那句话。** 原处留一行小字“答在下面”，点了跳过去。这样做了很久的结果不会埋在你已经翻过去的地方。
3. **位置在正式的答案开始写时定，之后不再挪。** 由服务器定，随进度发给 App，并和答案一起存下来，手机、Mac、重新打开都一样。“我先查一下”这类开场白不算。以前的消息没有这个记录，就按先后顺序照同一条规则算。只改显示，发给模型的历史和消息的先后都不动。
4. **答好时没在屏幕上，输入框上方出一个小按钮：「我在哪里？」答好了，带箭头。** 点了跳过去；答案露出来就消失。你正在看的内容不会因为上面或下面多了字而跳动。
5. **距离只有三种，看是不是同一件事。** 同一件事里连着的几条、过程行、小字、文件：8 点。你的问题和它的回答：16 点。换了一件事，包括时间那一行之前：28 点。同一条规则也管 Mac 和正在写的回答。跟着系统字号放大，最多 1.5 倍。
6. **你补的那句，只在需要时写回执。** 正在送过去、“这一步停不下来，做完就改”“那件刚做完，正在照这句改”，照旧写。那件读到以后写“听到了”，到它照着写出新的字为止；没做成或被停，就一直留着。同时在做的不止一件时，写明是哪件。“另一件事，单独答”不写，它自己的过程行和答案就在下面。
7. **判错了，长按那句话改。** 菜单里列出当时能改的每一件和“这是另一件事”，读屏软件里有同样的操作；没改成时在那句话下面说明。现在回执点开那一页的“从哪一步起、之前做好了什么”，从同一个菜单打开。
8. **“看改动 +74 −…”不再挂在聊天里。** 点开文件，在里面看改了什么。写代码的项目照旧在项目页看。没说一声就改了文件时那一行“顺手改了……”，和改动能撤回，都不变。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `clients/apple/Tests/HimawariCoreTests/TranscriptLayoutTests.swift`「bothAnswersOf20261230StandUnderTheirOwnQuestions」；`clients/apple/App/UITests/AnswersUnderTheirQuestionTests.swift`「testAnAnswerThatStartedFirstStaysUnderItsOwnQuestionAndNothingPointsAtItWhileItIsVisible」 | |
| 2 | 已做 | `clients/apple/Tests/HimawariCoreTests/TranscriptLayoutTests.swift`「aResultThatComesBackLateQuotesTheOldQuestionAndTheOldPlacePointsToIt」；`clients/apple/App/UITests/AnswersUnderTheirQuestionTests.swift`「testAnAnswerThatStartedAfterALaterOneComesLastWithItsQuestionAndItsOldPlacePointsToIt」 | |
| 3 | 已做 | `test/integration/answers-stay-with-their-question.test.ts`「keeps both answers of 2026-12-30 08:21 under their questions, though the second question came before either was written」；`test/integration/answers-stay-with-their-question.test.ts`「does not move an answer that had begun when a later one is finished first」；`test/integration/answers-stay-with-their-question.test.ts`「holds in any order of asking, joining, setting out, writing and finishing」；`clients/apple/Tests/HimawariCoreTests/TranscriptLayoutTests.swift`「whatTheServerDecidedHoldsWhateverOrderTheAnswersWereStoredIn」 | |
| 4 | 已做 | `clients/apple/App/UITests/AnswersUnderTheirQuestionTests.swift`「testAnAnswerFinishedOutOfSightIsPointedAtAndOneTapGoesThereWithoutMovingWhatIsRead」；`clients/apple/Tests/HimawariChatTests/ChatRowsTests.swift`「anAnswerCountsAsSeenOnceAFingerWidthOfItShows」 | |
| 5 | 已做 | `clients/apple/Tests/HimawariCoreTests/BubbleLayoutTests.swift`「howFarApartTwoRowsStandDependsOnWhetherTheyAreAboutTheSameThing」；`clients/apple/Tests/HimawariCoreTests/BubbleLayoutTests.swift`「twoAnswersInARowToDifferentQuestionsNeverTouch」 | |
| 6 | 已做 | `clients/apple/Tests/HimawariChatTests/ChatRowsTests.swift`「heardStaysUntilTheJobWritesNewWordsAndForeverIfItFailed」；`clients/apple/Tests/HimawariChatTests/ChatRowsTests.swift`「heardNamesTheJobOnlyWhenMoreThanOneIsGoingOn」；`clients/apple/App/UITests/WordsReceiptTests.swift`「testAnotherMatterCarriesNoReceiptAndCanBeMovedIntoTheJob」；`clients/apple/App/UITests/WordsReceiptTests.swift`「testWordsNotHeardYetSayWhyAndNeverSayTheyWereHeard」 | |
| 7 | 已做 | `clients/apple/Tests/HimawariChatTests/ChatRowsTests.swift`「theMenuOffersEveryJobItCouldHaveBeenAndSettingItApart」；`clients/apple/App/UITests/WordsReceiptTests.swift`「testAChangeSaidMidJobSaysItWasHeardAndTheMenuSaysWhereItWentAndSetsItApart」 | |
| 8 | 已做 | `clients/apple/App/UITests/ChatComposerTests.swift`「testAChangedFileShowsItsChangesOnceOpenedAndTheChatKeepsOnlyTheCard」 | |

<a id="split"></a>

## 谁改哪里

- 过程行的样子、字和更换时机：ADR 0429 的线程。本文只管它放在哪句话下面、上下隔多远。
- 向日葵、通话条、通话字幕的内容：ADR 0428 的线程。还没变成消息的字幕一律在最下面。通话里不是对 Himawari 说的话不会有答案，过一会儿会消失，排位置时不能假定每句都有答案。

<a id="acceptance"></a>

## 怎么算做好

- 照 12-30 08:21 的真实顺序放一遍：旧代码失败，新代码里每个答案都紧跟自己的问题。
- 随机排几百种先后：答案开始写以后位置不变；后面已经答过别的，就一定在最下面；同样的记录重新打开，位置一样。
- 答案写到一半又来新问题；旧的已转到后台、后面的先答完；三句连发、中间那句没做成再试。三种都单独测。
- 反向：没读到不许写“听到了”；问天气不许算成补一句；答案已经在屏幕上时不出小按钮；改了文件没说时那一行还在。
- iPhone 和 Mac，深色、浅色，默认和最大字号，各截真 App 的图。

<a id="options"></a>

## 放弃的做法

- **只把 2 点调大：** 答案还是排在别的问题下面，看不出各答哪句。
- **一律放在自己的问题下面，再久也插回去：** 两小时后做完的行程会落在两小时前的地方，你接着说“第二天改一下”时，两句话离得很远。
- **一律放最下面、每条都带引用（现在的做法加上补全引用）：** 连问两件时，眼睛要在引用和问题之间来回对。
- **等前一个答完再答后一个：** 顺序是整齐了，但 12-23 那次新问题干等 3 分 43 秒，就是这样来的。

<a id="consequences"></a>

## 后果

- 取代 ADR 0395 决定 7 里“一律出现在最下面”和“原处写‘做完了 · 看结果’”，其余不变；取代 ADR 0418 决定 5、6 里回执写什么、从哪里改判；ADR 0338 决定 6 的改动页不变，只换入口。
- 服务器要多存一样东西，要加一次数据库迁移。App 要出新包。
- [界面设计规范](../ui-ux-design-guide.md)第 57、85 条和“同一人连着说的隔 2 点，换人隔 14 点”那条跟着改。
