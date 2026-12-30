---
status: active
document_type: adr
decision_status: accepted
approved_version: "a5057b8bbda6"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrLnkVScy6YbTLxKSRjgEMgg"
approved_at: "2026-12-21T23:31:54Z"
approved_choice: "同意，记忆默认一起忘"
supersedes: ""
superseded_by: ""
amends: "docs/adr/0304-data-and-chat-export.md"
date: "2026-12-22"
covers: "apps/agent-service/src/production-data-export.ts, packages/persistence-sqlite/src/data-export/**, packages/persistence-sqlite/src/sqlite-governed-deletion.ts, packages/persistence-sqlite/src/sqlite-thread-operations.ts, clients/apple/Sources/HimawariManage/Transfer/**, clients/apple/Sources/HimawariManage/HerHubPages.swift, clients/apple/Sources/HimawariChat/MessageActions.swift, scripts/operations/backup/pins.json"
verified_at: "598b2ec9cdfc929f61814e18b0f889492e08c996"
---

# ADR 0375：点一下全部带走；删掉的聊天翻不出来；账号也能删

<a id="contents"></a>

## 阅读导航

- [要 Andy 定什么](#ask)
- [两个问题的回答](#answers)
- [前提](#premises)
- [入口放哪、为什么](#architecture)
- [决定](#decision)
- [实现对照](#implementation-map)
- [删不掉的](#limits)
- [放弃的做法](#options)
- [上线顺序和验收](#delivery-order)

可点原型：<https://claude.ai/artifact/6f7tm9zJMpmzuFbFFMWQ96>。

<a id="ask"></a>

## 要 Andy 定什么

**删一段聊天时，由它记住的事默认一起忘掉；聊天和账号删了都先留 7 天能放回，到期彻底删。** 同意就照下面的[决定](#decision)做。

```mermaid
flowchart LR
  A[点“删除”并刷脸] --> B[立刻：聊天里没了<br/>Himawari 翻不到、记不得]
  B --> C[回收站 7 天<br/>可以放回]
  C -->|放回| D[聊天和记忆都回来]
  C -->|到期，或点“现在彻底删除”| E[服务器上清掉]
  E --> F[备份最多再留 30 天]
```

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。**

| | 删聊天 | 由它记住的事 | 能放回吗 | 后台多久清完 |
| --- | --- | --- | --- | --- |
| [ChatGPT](https://help.openai.com/en/articles/8809935-deleting-and-archiving-chats-in-chatgpt) | 删整个对话 | [留着](https://help.openai.com/en/articles/8590148-memory-faq)，要另删 | 不能 | 30 天内 |
| [Claude](https://support.claude.com/en/articles/8230524-delete-or-rename-a-conversation) | 删整个对话 | [留着](https://support.claude.com/en/articles/11817273-how-does-claude-s-memory-work)，要另删 | 不能 | 30 天内 |
| [Muse](https://www.meta.com/help/superintelligence/2225571704857152/)（也只有一个主对话；只看到搜索摘要，原页没打开） | 长按删一条，或整个清空 | 留着，要再叫它忘 | 不能 | 没写 |
| [iPhone“信息”](https://support.apple.com/guide/iphone/recover-deleted-messages-iph16ecebf48/ios) | 删一条或整个对话 | 没有 | “最近删除”里留 30 天 | 没写 |
| **本方案** | 删一轮、几轮、几天或全部 | **默认一起忘** | 7 天 | 到期就清，备份最多再留 30 天 |

导出：[ChatGPT](https://help.openai.com/en/articles/7260999-exporting-your-chatgpt-history-and-data) 和 [Claude](https://support.claude.com/en/articles/9450526-export-your-claude-data) 都给一个限时 24 小时的压缩包；Claude 的不含上传的原件。删账号：[ChatGPT](https://help.openai.com/en/articles/6378407-how-to-delete-your-account) 要再输一遍邮箱并打 DELETE，删了不能恢复；[苹果](https://developer.apple.com/support/offering-account-deletion-in-your-app)要求在 App 里容易找到，只给“停用”不算，要说清多久删完。

**是根因还是表面。** 给现有接口加个按钮是表面，做出来也没用：主对话不许删，能删的那种对话删了也只是打个标记（前提 1、2）。根因是同一句话在库里留了好多份，没有一处知道它们都在哪。所以要做的是一张“这句话留在哪”的登记表，删除照表清，漏登记的 CI 拦下。

<a id="premises"></a>

## 前提

都读自 main 2f0f9f24，没有在真机或生产上试。

1. 主对话删不了：`packages/persistence-sqlite/src/sqlite-thread-operations.ts` 的 `requestDeletion` 先查 `assertNotMain`，报“The main conversation cannot be archived, trashed or deleted”。[ADR 0285](0285-one-main-thread-subthreads-and-one-inbox.md) 之后你看到的只有这一个对话。
2. 别的对话“永久删除”在线上只改状态、删两张搜索表：你和 Himawari 翻不到了，但正文还在库里，由它记住的事也还记得。真正清正文的 `SqliteGovernedDeletionAdapter` 只有停服时的管理命令会调用。
3. 现有清理不忘记忆：它只把出处标成“来源已删”，记忆照留。
4. 能做到一起忘：主模型存记忆时，出处里带着那条消息的编号（`apps/agent-service/src/production-memory-write.ts` 的 `sourceRefs` 含 `ownerMessage`）。更早由后台抽取的没核实是否都有，对不上的靠保存的原话逐字找。
5. App 只能导出记忆和规则：[那时的导出页](https://github.com/sixianli/himawari-agent/blob/2f0f9f248a3a71295db329d8919a2e182c27e8a9/clients/apple/Sources/HimawariManage/Transfer/DataTransferPage.swift)。聊天导出只有服务器命令，附件“不带文件本体”（[ADR 0304](0304-data-and-chat-export.md)）。压缩包整个放在内存里，上限 512 MB，10 分钟过期（`apps/agent-service/src/production-data-export.ts`）。
6. 备份：每小时 24 份、每天 7 份、每周 4 份；上线前和手动的各留最近 5 份，按份数不按天数（`scripts/operations/backup/pins.json`）。
7. “做过的事”只许追加、不许删（[ADR 0322](0322-one-list-of-what-himawari-did-and-how-to-undo.md) 决定 4）。
8. 记忆的回收站已经是 7 天（`packages/gateway-contracts/src/contracts-v2.ts` 的 `MEMORY_TRASH_RETENTION_DAYS`）。
9. 技能：和做 [ADR 0368](0368-himawari-writes-its-own-skills-and-keeps-only-the-ones-that-prove-better.md) 的线程说好，“一个技能变成标准文件夹”的函数由它做，整包由这里做。技能的依据里存着你的原话，加密成一整段，要逐个解开才能去掉。

<a id="architecture"></a>

## 入口放哪、为什么

| 要做的事 | 放哪 | 为什么 |
| --- | --- | --- |
| 删刚看到的一轮 | 长按消息的菜单最后一项 | 看着哪句想删哪句；同“信息”和 Muse |
| 删几天或全部、回收站 | 你的数据 | 不用长按也能找到；同 Muse 的 Data Controls |
| 全部带走 | 你的数据，换掉“导出记忆和规则” | 现在就在这里；一个入口装下全部，不分两种导出 |
| 删除账号 | 你的数据最下面，单独一组红字 | ChatGPT、Claude 放在“账号”设置，我们没有账号页；“设备”页的“退出登录”只断开一台设备，放一起容易点错；先看到导出、再看到删除 |

不加新的顶层入口，在 `clients/apple/information-architecture.json` 的 `yourData` 一项更新理由和对标。

<a id="decision"></a>

## 决定

**带走**

1. **一个按钮，一个压缩包。** “导出我的数据”取代“导出记忆和规则”，不让你勾选。包里有：聊天、“照片和文件”里的原件、技能、做过的事、记忆、规则。双击 `打开看.html` 就能在浏览器里看和搜，不联网、不装东西；另附给别的程序用的数据，记忆和规则那份照旧能导回 Himawari。技能放当前版本，旧版本和改动原因另放一个文件夹。
2. **包里没有密码和密钥。** 密码保险箱整个不碰；聊天、技能、做过的事里的密码和密钥换成占位符。能读出文字的文件逐个查，查到就放一份遮好的，并写进包里的“没放进去的”。照片、扫描件里拍到的密码查不出来，导出页和包里都写明。
3. **后台打包，大小不限。** 边打包边写到服务器的磁盘上，手机分段下载，好了发一条通知。24 小时后或你点删除时从服务器删掉。开始导出要刷脸。

**删聊天**

4. **删的单位是一轮**：你的一句加它的回答，和这一轮派出去的任务过程。长按选“删除”，能接着多选几轮；“你的数据”里能按天选或全选。也可以直接跟 Himawari 说“把昨天聊体检的删掉”，它找好以后摆出同一张单子，由你点删除，它自己删不了。
5. **点删除前看得到会带走什么。** 一张单子写着：几轮、一起忘掉几条记忆、一起删几个文件，每项点开能看。记忆和文件各有一个开关，默认开。后面别处又说到同一件事的，由模型找出来列在单子里，你勾了才删。点“删除”直接刷脸，不再问第二遍。
6. **删了立刻翻不出来。** 刷完脸，这几轮从聊天、检索、对话总结和发给模型的历史里一起拿掉；只由它们得来的记忆进回收站，还有别的出处的只去掉这一处；由这些记忆推出来的，照 [ADR 0318](0318-memory-corrections-cascade-and-memory-import.md) 跟着改。含有它们的总结，用剩下的原话重写；写好之前先不带总结。正在回答的那一轮先停下再删。
7. **7 天能放回，到期彻底删。** 原位留一行“删掉了 1 轮 · 放回”，离开聊天页后去回收站找。一次删除在回收站占一行，放回时聊天、记忆、文件一起回来。到期或点“现在彻底删除”，正文、步骤记录、文件（含它电脑里的那份）、手机缓存一起清。
8. **已经办成的事不撤。** 建好的提醒、日程、发出去的邮件照留，单子里写明。做过的事只留“哪天做了哪类事”，内容清掉。后来又改过的文件、技能本身也留，技能依据里引的那几句去掉。
9. **漏一处就拦下。** 每张会存聊天内容的表都要登记“删除时怎么处理”，没登记的 CI 报错。测试在一轮聊天里放一个独一无二的词，让它走遍记忆、总结、技能、文件和步骤记录，删掉后整库解密查找，除回收站外一处都不许有；彻底删以后回收站里也不许有。
10. **备份最多留 30 天。** 所有备份和本机恢复点都加一条“超过 30 天就删”，包括现在按份数留的。删除名单（只有编号和时间）单独存一份最新的；从旧备份恢复时先照名单再删一遍，删掉的不会跟着回来。
11. **发给模型的历史只为删除破例一次。** 平时发过的内容只追加（[ADR 0303](0303-what-the-model-is-sent.md)）；删除必须改掉开头，所以每删一次重新开一代，缓存失效一次。放回时不塞回开头，只恢复可检索。

**删账号**

12. **一页说清，刷脸就办。** 页面写会删什么、什么时候删完，上面放一个“先导出一份”。刷脸后所有设备退出，提醒、感知、后台任务、应用连接全停。不用打字确认，因为 7 天内登录就能恢复。
13. **7 天后全部清空。** 断开并撤销连着的应用，删掉数据库、文件、它的电脑、加密钥匙和全部备份。服务器回到刚装好、等人设置的样子。用过的手机下次打开 App 时清掉本机缓存和密码钥匙，并告诉你“已经删完”。中途哪步没成就接着重试，不报成功。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/integration/data-pack.test.ts`「[P1-6] 聊天、文件、做过的事、记忆和规则都在一个包里，记忆那份还能导回来」；`test/integration/data-pack.test.ts`「[ADR-0375] 自己写的技能按标准文件夹放，旧版本和改动原因另放一个文件夹，密码遮掉，读不出来的写明」；`test/tooling/data-pack-reader-page.test.mjs`「每一类都看得到，长聊天分段显示，照片和文件点得开」；`clients/apple/App/UITests/SettingsPagesTests.swift`「testExportingPacksEverythingThenOffersToSaveItOrDeleteItFromTheServer」 | |
| 2 | 已做 | `test/integration/data-pack.test.ts`「[P1-6] 假密码放在聊天、文本文件、文档和做过的事里，整个包里一处都搜不到，也写明了换过哪些」；`apps/agent-service/test/data-pack-files.unit.test.ts`「没有密钥的文字原样放，有密钥的换成占位符，读不出文字的说读不出」 | |
| 3 | 已做 | `test/integration/data-export-jobs.test.ts`「[iOS] 服务重启：没打完的包接着用同一个编号重新打，打好的包还能下载，到点照样删」；`clients/apple/Tests/HimawariManageTests/DataTransferTests.swift`「testAnInterruptedDownloadContinuesFromWhereItStopped」；`test/integration/push-channels.test.ts`「tells the iPhone when the data export is ready or failed, even while Himawari is on screen, and tapping opens the export page」；`clients/apple/Tests/HimawariManageTests/DataTransferTests.swift`「testExportStartsWithFaceIdFollowsThePackingAndSavesTheCheckedFileInParts」 | |
| 4 | 已做 | `packages/persistence-sqlite/test/chat-deletion-store.contract.test.ts`「finds the round's messages and the task it sent out from either of its two messages」；`clients/apple/App/UITests/ChatRoundDeletionTests.swift`「testPickingMoreRoundsCountsWholeRoundsAndCancellingDeletesNothing」；`clients/apple/App/UITests/SettingsPagesTests.swift`「testChosenDaysAreDeletedTogetherAndEndUpInTheTrash」；`clients/apple/App/UITests/ChatRoundDeletionTests.swift`「testAskingToDeleteOpensTheSameSheetAndOnlyTheOwnersTapDeletes」 | |
| 5 | 已做 | `clients/apple/Tests/HimawariManageTests/ChatDeletionStoreTests.swift`「testTheSheetForgetsMemoriesAndDeletesFilesUnlessToldNotTo」；`clients/apple/Tests/HimawariManageTests/ChatDeletionStoreTests.swift`「testLaterMentionsAreOnlyDeletedOnceTicked」；`test/integration/chat-deletion-rebuild.test.ts`「lists the round the model names, with words that were really said」 | |
| 6 | 已做 | `packages/persistence-sqlite/test/chat-deletion-store.contract.test.ts`「makes the next round start from the history before the deleted one」；`test/integration/chat-deletion-memories.test.ts`「stops a round that is still running before deleting it」；`test/integration/chat-deletion-memories.test.ts`「goes back to what was known before when only the change came from the deleted round」；`test/integration/chat-deletion-rebuild.test.ts`「rewrites only the day that lost a round, from what is left」 | |
| 7 | 已做 | `clients/apple/App/UITests/ChatRoundDeletionTests.swift`「testDeletingARoundTakesBothMessagesAwayAndPuttingItBackBringsThemBack」；`clients/apple/App/UITests/SettingsPagesTests.swift`「testATrashedChatCanBePutBackOrDeletedForGoodAndLeavesTheList」；`test/integration/chat-deletion-memories.test.ts`「empties the trash by itself once the seven days are over」；`test/integration/chat-deletion-files.test.ts`「leaves the word nowhere once it is purged, sent files and project history included」；`clients/apple/Tests/HimawariChatTests/HeldMessagesTests.swift`「roundsDeletedOnTheServerLeaveThePhoneToo」 | |
| 8 | 已做 | `packages/persistence-sqlite/test/chat-deletion-store.contract.test.ts`「keeps what was done and spent, without the words」；`packages/persistence-sqlite/test/chat-deletion-store.contract.test.ts`「keeps a timer the round set up, without the owner's words, and takes only its own report」；`test/integration/chat-deletion-files.test.ts`「leaves a file changed later, and one that was there before the round」；`test/integration/chat-deletion-memories.test.ts`「go with the round and come back with it, and the skill stays」 | |
| 9 | 已做 | `packages/persistence-sqlite/test/chat-content-registry.contract.test.ts`「stops a new table that nobody registered」；`packages/persistence-sqlite/test/chat-deletion-store.contract.test.ts`「leaves the deleted word nowhere but in the trash, and keeps the other rounds」；`packages/persistence-sqlite/test/chat-deletion-store.contract.test.ts`「leaves nothing after purging, and cannot be put back」；`test/integration/chat-deletion-real-flow.test.ts`「事件、回执和没开口的理由都不再留着这句话，手机要读的新进展没有断；放回来原样接上，彻底删掉就没了」 | |
| 10 | 已做 | `test/tooling/himawari-backup-replica.test.mjs`「deletes older backups and copies on the machine under the shipped limits, and the app says the same number of days」；`test/tooling/himawari-backup-replica.test.mjs`「deletes local copies too once they have a limit, but never the newest backup or the list」；`test/integration/chat-deletion-memories.test.ts`「deletes again after an older backup is put back, and purges what was already purged」 | |
| 11 | 已做 | `packages/persistence-sqlite/test/chat-deletion-store.contract.test.ts`「takes a later round's shortened history with it, gives it back, and purges it」；`packages/persistence-sqlite/test/chat-deletion-store.contract.test.ts`「does not bring back a history that still holds another deleted round」；`test/integration/chat-deletion-memories.test.ts`「throws away the prompt kept for the next model call when rounds go or come back」 | |
| 12 | 已做 | `clients/apple/App/UITests/SettingsPagesTests.swift`「testDeletingTheAccountSaysWhatGoesWhenAndLetsYouExportFirst」；`test/integration/account-closing.test.ts`「says when it would be gone, closes only with Face ID, and changes nothing before that」；`test/integration/account-closing.test.ts`「signs every device out, answers nothing but sign-in, and a passkey brings it all back」 | |
| 13 | 已做 | `test/integration/account-closing.test.ts`「after seven days takes no more sign-ins and hands over only once the apps are revoked」；`test/tooling/account-erase.test.mjs`「到期就把库、文件、电脑、备份全删掉，只留服务器自己的东西，钥匙换新，服务重新可用」；`test/tooling/account-erase.test.mjs`「没到期不动；文件上写着已到期、但这台机器自己还没等满七天，也不动」；`test/tooling/account-erase.test.mjs`「备份删不掉就不报成功：聊天服务照常开着，备份停下不再写新的，下一次接着删」；`clients/apple/App/UITests/SignInTests.swift`「testAnErasedAccountSaysSoAndAnOrdinarySignInPageDoesNot」 | |

<a id="limits"></a>

## 删不掉的

App 里照实写这几样：

- 模型服务方自己的日志。留多久由它们定，没核实。
- 你已经导出或分享出去的文件，已经发给别人的内容。
- 备份，最多再留 30 天。

还没核实：从真实对话挑出来的私有评测题里会不会有要删的话。做第 2 步前先查清，有就一起删。

<a id="options"></a>

## 放弃的做法

- **只删聊天，记忆留着**（ChatGPT、Claude、Muse 都这样）：删完再问它，还是答得出来，过不了“再问也翻不出来”。想留的可以关掉开关。
- **删了就没，不给放回**：误点一次就永远没了，只能靠多弹几层确认来防，每次都多点几下。
- **打字确认删账号**：7 天能反悔已经挡住误点，再打字只是多一步。
- **每轮聊天一把钥匙，删钥匙让备份立刻失效**：能省掉那 30 天，但钥匙坏了聊天全没；ChatGPT、Claude 也是 30 天。
- **导出时让你勾选要哪些**：每次多点几下，还可能漏。

<a id="delivery-order"></a>

## 上线顺序和验收

每步一个 PR：导出整包；登记表、删几轮、回收站、备份上限；按天删、开口让它删；删账号。

| | 该成的 | 不该成的 |
| --- | --- | --- |
| 导出 | 传到另一台电脑，双击能看能搜，文件打得开 | 事先存一个假密码在保险箱、聊天和文本文件里，解包全文找，一处都没有 |
| 删聊天 | 7 天内放回，聊天和记忆都在 | 删后换三种问法问它、搜、翻旧对话，都没有；没删的那几轮照样答得出来 |
| 删账号 | 7 天内登录，一切照旧 | 用测试实例删空后，库、文件、电脑磁盘、备份里都找不到；只点进页面又返回，什么都没变 |

都在 TestFlight 真机上试。删账号只在测试实例上试，不碰你的生产数据。

[返回目录](#contents)
