---
status: active
document_type: adr
decision_status: accepted
approved_version: "07165e896d6e"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrRC9p7nn2abZbvhtp4i43zi"
approved_at: "2027-01-01T15:41:22Z"
approved_choice: "同意，照方案做"
implementation: in_progress
supersedes: ""
superseded_by: ""
amends: ""
date: "2027-01-02"
covers: "apps/agent-service/src/production-app-tools.ts, packages/platform-node/src/app-connections.ts, apps/agent-service/src/production-runtime-tools.ts, apps/agent-service/src/owner-scope-authorization.ts, apps/agent-service/src/production-message-options.ts, clients/apple/Sources/HimawariChat/HeldActionsBar.swift"
verified_at: 5a0963d62e4cfaeb709b081edd18f96e8354721a
---

# ADR 0450：接入的应用：有没有后果只判一次，问不问、等不等、卡上写什么都跟它走

**要你定：你亲手接上的应用，只是看的不再问、不再等；改你自己东西的问一次、点完马上做；发给别人和删除的问一次、再留 10 秒反悔。要问的卡一律写成人话。** 所有接入的应用都一样，不只 Notion。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。**

- ChatGPT：应用的工具标了只读就直接用，没标的当成会改东西；会改东西的默认先问（[开发者模式](https://developers.openai.com/api/docs/guides/developer-mode)：“We respect the `readOnlyHint` tool annotation”“Tools without this hint are treated as write actions.”“Write actions by default require confirmation.”）。
- Claude：上架的应用必须给每个工具标明只读还是会删改，“Read-only tools can run without per-call confirmation, and destructive tools can require it.”（[上架要求](https://claude.com/docs/connectors/building/review-criteria)）；设置里按“只读”和“会写会删”分组。
- 两家都不在你点了同意之后再等。等几秒是 Gmail 发信的做法，只用在收不回来的事上。

**根因还是表面。** 根因。现在“这一步有没有后果”有两处各说各的：问不问看应用是不是我们配置里信任的，等不等看一张把所有应用操作都写成“撤不回”的登记表；卡上的字又是第三处，直接印应用给程序看的名字和参数。只把 Notion 加进信任名单，或者只翻译这一张卡，下一个应用还会这样。

<a id="premises"></a>

## 前提

1. 你自己加的应用，连自称只读的也先问：[ADR 0311](0311-connecting-apps-through-remote-mcp.md#ask) 决定 7 写“以及没标信任的应用（Andy 自己填网址加的）里的所有工具，包括它自称只读的”。代码是 `apps/agent-service/src/production-app-tools.ts` 的 `#asksOwner`。
2. 凡是应用操作都等：`apps/agent-service/src/production-tool-actions.ts` 的 `app_action` 一行写死 `sideEffect: "irreversible"`，`apps/agent-service/src/owner-scope-authorization.ts` 的 `#holdUntil` 只看这个字段。[ADR 0322](0322-one-list-of-what-himawari-did-and-how-to-undo.md) 决定 8 定的。
3. 生产记录（2027-01-02 只读查）：接好 Notion 后真正执行的 9 次应用操作，每次都等了约 10 秒；问一个数据库里有什么，弹了 3 张卡，3 分 11 秒才答完。
4. 卡上的字：`apps/agent-service/src/production-runtime-tools.ts` 的 `appApproval` 标题是应用名加应用给的英文工具标题，正文是 `JSON.stringify(arguments)`；选项按钮（`apps/agent-service/src/production-message-options.ts` 的 `#appWords`）同一个来源。
5. MCP（让模型调用外部工具的公开协议）规范写“clients MUST consider tool annotations to be untrusted unless they come from trusted servers”，也就是来自可信服务器的标注可以用（[工具规范](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)）。它定了 `readOnlyHint`（只读）和 `destructiveHint`（会删改）两个标注，没标时按不只读、会删改算。
6. Notion 官方远程服务器会给工具写标注：官方文档说 `notion-resolve-suggested-edit`“is marked destructive (`destructiveHint: true`), so MCP clients that honor tool annotations ask before running it”（[评论类工具](https://developers.notion.com/guides/mcp/tools-comments-reference)）；别的开源项目 2026-10-23 连真服务器列过一次，69 个工具里 40 个标了只读（[gentle-dot PR 100](https://github.com/Gentleman-Programming/gentle-dot/pull/100)，它没有列出全部名字）。**未核实**：我们生产上这条连接里，读页面、列页面、查数据库三个各标了什么；现有的只读运维查询看不到标注。决定 2 不靠这个答案也成立。
7. 标注会缺也会错：Notion 自己的开源版把“查数据库”标成会删改，因为它按网络请求的方式机械地标（[notion-mcp-server issue 368](https://github.com/makenotion/notion-mcp-server/issues/368)）。所以只信标注，会有“只是看也一直问”的工具。
8. 应用操作现在不查参数里有没有密码：`production-runtime-tools.ts` 里 `carriesSecret` 只用在浏览器和对外发送上。

<a id="decisions"></a>

## 决定

1. **每次应用操作由程序先得出一个后果，共三种，只在一个地方算。** 问不问、等不等、进不进“做过的事”、卡上写什么，都只读这一个结果，不再各查各的。直接操作、一段代码里的多步操作、消息下面的选项按钮都走同一个函数。

   | 后果 | 怎么认 | 先问 | 点完等 | 进“做过的事” |
   | --- | --- | --- | --- | --- |
   | 只是看 | 决定 2 判成只看 | 不问 | 不等 | 不进 |
   | 改你自己的东西 | 决定 2 判成会改，而且只动你自己的东西、不删 | 问 | 不等 | 进 |
   | 发给别人、公开、删除，或说不准 | 其余全部 | 问 | 等，默认 10 秒 | 进 |

2. **是不是只看，标注和工具说明一起判，不落回“每次都问”。** 每个工具在接上时判一次（第 5 条），结果存下来：

   | 应用怎么标 | 工具说明读出来 | 结果 |
   | --- | --- | --- |
   | 标了只读 | 只看，或读不出来 | 只看，不问 |
   | 没标 | 只看 | 只看，不问 |
   | 标了会改或会删 | 只看 | 第一次问，卡上写明“只是看”；你同意后，这个工具以后不问 |
   | 怎么标都一样 | 会改、会发、会删 | 照会改的问；标了只读也不信 |
   | 没标，或标了会改 | 读不出来 | 照第三种问 |

   一个工具既能看又能改的（例如“执行一条查询语句”），每次连同参数再判一次，拿不准就问。程序不按工具名字猜。
3. **你接上并登录，就算你信任这个应用的标注。** 信任在你登录那一刻给出，不再另设一份信任名单，配置里的 `trustsReadOnlyLabels` 删掉。应用要是谎报，它本来就能直接动你存在它那里的东西，多问一次拦不住；拦得住的是下一条。
4. **密码和密钥永远不许进应用。** 只读的操作不问以后，每次操作的参数都先过 `carriesSecret`，查到就不发。
5. **应用的工具说明只读一次，读成人话存下来。** 接上应用、或者它改了某个工具的定义时，由模型读一遍定义，写出：是不是只看、中英日三种说法的动作（“新建页面”）、哪个参数是对象、哪些参数要给你看和叫什么、会不会让别人看到或删掉东西。按定义的内容存，没变就不再读。它只读应用给的定义，不读对话，对话里的模型改不了卡上的字。
6. **对象写真名。** 应用返回过的内容里有编号对应的名字和类型，程序记下来，卡上写“数据库‘旅行清单’”，不写编号和网址。没见过的就写“一个页面”，并给“在 Notion 里打开”。名字不写死，也不让对话里的模型代填。
7. **每张卡都答三件事：做什么、对哪样东西、点了会怎样。** 例：标题“在 Notion 里新建页面”，下面“标题：周末采购”，再一句“点了马上建好，不要了可以在 Notion 里删掉”。第三种后果写“点了 10 秒后发出，这段时间能撤回”。一次几件的卡，每行也是这样一句话。说明还没读好时写“在 Notion 里做一个改动”，下面列能看懂的内容，不退回英文和参数原文。
8. **同一份文字，到处都用。** 同意卡、选项按钮、推送、“等你同意的”页、“允许的事”页、“做过的事”、语音播报，都取第 5、6 条的结果。
9. **倒计时写清是哪件事。** 一件时写“8 秒后发出：回复小林的评论”，几件时写第一件加“等 3 件”，旁边还是“撤回”。只有第三种后果才会出现这一条。
10. **所有同意卡过同一道检查，不只接入的应用。** 每张卡存下来之前，程序检查标题和说明里有没有参数原文、编号、内部工具名；有就换成第 7 条那种说法，并记一笔。你自己写的正文（信、评论）不检查。测试逐个走所有会出卡的入口，用这次那张真实的卡的形状证明会拦。没有标题时退回内部名字的写法全部删掉。

本决定取代 [ADR 0311](0311-connecting-apps-through-remote-mcp.md#ask) 决定 6、7，[ADR 0312](0312-add-any-mcp-app-by-url.md) 决定 9 里关于应用操作的部分，和 [ADR 0322](0322-one-list-of-what-himawari-did-and-how-to-undo.md) 决定 6、8 对应用操作一律等待的部分。发信、打电话、付钱、浏览器提交不变，照旧先问。

<a id="implementation"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 没做 | 先做了一部分：问、等、进“做过的事”都读同一个后果：`test/integration/app-call-consequence.test.ts`「[ADR-0450] looking at an app the owner added themselves shows no card, waits for nothing and is not listed as something done, whether or not the app labels the tool」；`test/integration/app-call-consequence.test.ts`「[ADR-0450] changing only the owner's own things asks once, then goes out at once after the yes」；`test/integration/app-call-consequence.test.ts`「[ADR-0450][reverse] what reaches other people, deletes, or cannot be read is asked and still waits, even when the app labels it read-only」；`test/integration/app-call-consequence.test.ts`「[ADR-0450] calls inside code follow the same rule: looks run, and one card covers changes that then wait only when they reach others」。卡上的字和选项按钮也读它：`test/integration/app-call-words.test.ts`「[ADR-0450] the card says what is done, to which thing by its real name, and what the tap does」。还没做：在真 App 连真 Notion 上核对，由提出方案的线程做。被问了第一次、你也同意了的“只是看”，那一次会进“做过的事” | 2027-01-16 |
| 2 | 没做 | 先做了一部分：五行都照表做：`test/integration/app-call-consequence.test.ts`「[ADR-0450] a tool the app labels as changing but that only looks asks the first time and never again」；`test/integration/app-call-consequence.test.ts`「[ADR-0450][reverse] a no to that first ask keeps asking the next time」；`test/integration/app-call-consequence.test.ts`「[ADR-0450] a tool that can both look and change is judged each time together with what it is given」；`test/integration/app-call-consequence.test.ts`「[ADR-0450][reverse] when the reading cannot be made, only what the app labels read-only goes without asking, and the reading is made again next time」；`test/integration/app-call-consequence.test.ts`「[ADR-0450][reverse] with no model to read tools, an unlabelled tool still asks and a labelled look does not」。还没做：生产上还没打开读工具说明的判断，题集 `app-tool-check` 要等 2027-01-04 09:00 JST 每周额度重算才能考，考过再打开，在那之前照“读不出来”那几行；第一次问的卡上已写明“只是看”。由提出方案的线程做 | 2027-01-16 |
| 3 | 没做 | 先做了一部分：代码不再看信任名单：`test/integration/app-call-consequence.test.ts`「[ADR-0450] looking at an app the owner added themselves shows no card, waits for nothing and is not listed as something done, whether or not the app labels the tool」。还没做：上线配置里这个字段暂时留着、读到就忽略，因为换版本和退回旧版本时旧程序还要它；这一版在生产上稳定后删，由提出方案的线程做 | 2027-01-16 |
| 4 | 已做 | `test/integration/app-call-consequence.test.ts`「[ADR-0450][reverse] a password or key in what would be sent stops the call before any reading or card, and a page id or address does not」 | |
| 5 | 没做 | 先做了一部分：一列出工具就读，按定义存，没变不再读：`test/integration/app-call-consequence.test.ts`「[ADR-0450] once an app's tools are listed every one of them is read by itself and kept, and the next listing reads nothing again」；三种语言的动作和参数叫法也读一次存下来：`test/integration/app-call-words.test.ts`「[ADR-0450] the same card reads in Japanese and English」。还没做：上线后核对生产上每个工具写出来的话，由提出方案的线程做 | 2027-01-16 |
| 6 | 已做 | `test/integration/app-call-words.test.ts`「[ADR-0450] the card says what is done, to which thing by its real name, and what the tap does」；`test/integration/app-call-words.test.ts`「[ADR-0450] names the app gave are kept sealed, and a new start still knows them」；`test/integration/app-call-words.test.ts`「[ADR-0450][reverse] a thing the app never named is called by its kind, never by its number」；`test/integration/app-call-words.test.ts`「[ADR-0450] a page the app never named can be opened from the card, and one it named or only numbered offers no link」。应用只给编号、没给网址时拼不出地址，不给打开，只写是哪一类 | |
| 7 | 已做 | `test/integration/app-call-words.test.ts`「[ADR-0450] the card says what is done, to which thing by its real name, and what the tap does」；`test/integration/app-call-words.test.ts`「[ADR-0450] the same card reads in Japanese and English」；`test/integration/app-call-words.test.ts`「[ADR-0450][reverse] with no description written yet the card still says something readable, never the program's own words」 | |
| 8 | 没做 | 先做了一部分：选项按钮、推送、“等你同意的”页、“允许的事”页、“做过的事”的标题和语音播报都取同一张卡的标题：`test/integration/message-options.test.ts`「[I-261229-wbcy] a button for a device or a connected app says what it does, without any program name」；`test/integration/app-code-mode.test.ts`「[ADR-0313][ADR-0322] choosing this task on the code card allows each app tool on it, for later code and for direct calls」。还没做：上线后在真 App 上逐页核对，由提出方案的线程做 | 2027-01-16 |
| 9 | 没做 | App 里的字已改：标题自己带着动词（发、删、改），所以写“8 秒后：给田中发邀请信，等 3 件”，不再统一写“发出”，免得删东西也写成发出；`clients/apple/App/UITests/ChatOptionsTests.swift`。还没做：模拟器截图和真机验收；由提出方案的线程做 | 2027-01-16 |
| 10 | 没做 | 先做了一部分：服务器上每张卡存之前都检查，不合格就换说法并记一笔：`test/integration/app-call-words.test.ts`「[ADR-0450][reverse] a card built the old way, from the tool's title and its raw arguments, is put into words before it is kept」；`apps/agent-service/test/action-button-label.unit.test.ts`「finds the tools that can ask」；App 里没有标题时不再退回内部名字：`clients/apple/Tests/HimawariCoreTests/ApprovalAllowanceTests.swift`。还没做：真 App 上逐张核对，由提出方案的线程做 | 2027-01-16 |

<a id="options"></a>

## 放弃的做法

- **把 Notion 加进信任名单。** 下一个你自己加的应用还是每次都问，每次都等。
- **所有应用操作点完都不等。** 评论发出去、页面删掉都收不回来，10 秒反悔有用，只是不该用在看和新建上。
- **让对话里的模型顺手写卡上的字。** 它可能把“删除”写成“整理”；卡是给你把关用的，不能由要做这件事的一方来写。
- **没标注就一律当成会改（ChatGPT 的做法）。** 最稳，但你接上一个没写标注的应用，看什么都要问，又回到今天这样。代价是模型可能把会改的工具读成只看；所以每个工具只在接上时判一次、读不出来就问、说明里说会改就不信只读的标注，编码时用已接应用的全部工具核一遍判得对不对。

<a id="delivery-order"></a>

## 先后

1. 生产上记下每个已接应用各工具的标注和判断结果并核对（前提 6），后果判断和密码检查，只看的不问不等。
2. 读工具说明、对象真名、卡上的字和检查，选项按钮和其他几处一起换。
3. iPhone 和 Mac 的倒计时那一句。等 [PR 2251](https://github.com/sixianli/himawari-agent/pull/2251) 合进 main 再动。

验收在真实 App 连真实服务器上做：问一个 Notion 数据库里有什么，一张卡都不出、不等；新建页面只点一次、马上建好；写评论有倒计时；没写标注的测试应用，读也不问；标了只读、说明里却写会删的工具，照样先问。
