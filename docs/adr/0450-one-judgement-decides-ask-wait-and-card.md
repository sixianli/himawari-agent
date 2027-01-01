---
status: active
document_type: adr
decision_status: proposed
implementation: not_started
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
6. Notion 官方远程服务器会给工具写标注：官方文档说 `notion-resolve-suggested-edit`“is marked destructive (`destructiveHint: true`), so MCP clients that honor tool annotations ask before running it”（[评论类工具](https://developers.notion.com/guides/mcp/tools-comments-reference)）。**未核实**：读页面、列页面、查数据库这三个是否标了只读。编码第一步在生产上只读核对；没标就照决定 2 仍然先问，并在报告里写明。
7. 应用操作现在不查参数里有没有密码：`production-runtime-tools.ts` 里 `carriesSecret` 只用在浏览器和对外发送上。

<a id="decisions"></a>

## 决定

1. **每次应用操作由程序先得出一个后果，共三种，只在一个地方算。** 问不问、等不等、进不进“做过的事”、卡上写什么，都只读这一个结果，不再各查各的。直接操作、一段代码里的多步操作、消息下面的选项按钮都走同一个函数。

   | 后果 | 怎么认 | 先问 | 点完等 | 进“做过的事” |
   | --- | --- | --- | --- | --- |
   | 只是看 | 应用标了只读，又没标会删改，读说明的结果也不反对 | 不问 | 不等 | 不进 |
   | 改你自己的东西 | 应用标了不会删改，读说明的结果是只动你自己的东西 | 问 | 不等 | 进 |
   | 发给别人、公开、删除，或说不准 | 其余全部 | 问 | 等，默认 10 秒 | 进 |

2. **说不准的一律往严里算。** 没有标注、标注互相矛盾、读说明的结果和标注对不上，都按第三种。程序不按工具名字猜。
3. **你接上并登录，就算你信任这个应用的标注。** 信任在你登录那一刻给出，不再另设一份信任名单，配置里的 `trustsReadOnlyLabels` 删掉。应用要是谎报，它本来就能直接动你存在它那里的东西，多问一次拦不住；拦得住的是下一条。
4. **密码和密钥永远不许进应用。** 只读的操作不问以后，每次操作的参数都先过 `carriesSecret`，查到就不发。
5. **应用的工具说明只读一次，读成人话存下来。** 接上应用、或者它改了某个工具的定义时，由便宜的小模型读一遍定义，写出：中英日三种说法的动作（“新建页面”）、哪个参数是对象、哪些参数要给你看和叫什么、会不会让别人看到或删掉东西。按定义的内容存，没变就不再读。它只读应用给的定义，不读对话，对话里的模型改不了卡上的字。
6. **对象写真名。** 应用返回过的内容里有编号对应的名字和类型，程序记下来，卡上写“数据库‘旅行清单’”，不写编号和网址。没见过的就写“一个页面”，并给“在 Notion 里打开”。名字不写死，也不让对话里的模型代填。
7. **每张卡都答三件事：做什么、对哪样东西、点了会怎样。** 例：标题“在 Notion 里新建页面”，下面“标题：周末采购”，再一句“点了马上建好，不要了可以在 Notion 里删掉”。第三种后果写“点了 10 秒后发出，这段时间能撤回”。一次几件的卡，每行也是这样一句话。说明还没读好时写“在 Notion 里做一个改动”，下面列能看懂的内容，不退回英文和参数原文。
8. **同一份文字，到处都用。** 同意卡、选项按钮、推送、“等你同意的”页、“允许的事”页、“做过的事”、语音播报，都取第 5、6 条的结果。
9. **倒计时写清是哪件事。** 一件时写“8 秒后发出：回复小林的评论”，几件时写第一件加“等 3 件”，旁边还是“撤回”。只有第三种后果才会出现这一条。
10. **所有同意卡过同一道检查，不只接入的应用。** 每张卡存下来之前，程序检查标题和说明里有没有参数原文、编号、内部工具名；有就换成第 7 条那种说法，并记一笔。你自己写的正文（信、评论）不检查。测试逐个走所有会出卡的入口，用这次那张真实的卡的形状证明会拦。没有标题时退回内部名字的写法全部删掉。

本决定取代 [ADR 0311](0311-connecting-apps-through-remote-mcp.md#ask) 决定 6、7，[ADR 0312](0312-add-any-mcp-app-by-url.md) 决定 9 里关于应用操作的部分，和 [ADR 0322](0322-one-list-of-what-himawari-did-and-how-to-undo.md) 决定 6、8 对应用操作一律等待的部分。发信、打电话、付钱、浏览器提交不变，照旧先问。

<a id="options"></a>

## 放弃的做法

- **把 Notion 加进信任名单。** 下一个你自己加的应用还是每次都问，每次都等。
- **所有应用操作点完都不等。** 评论发出去、页面删掉都收不回来，10 秒反悔有用，只是不该用在看和新建上。
- **让对话里的模型顺手写卡上的字。** 它可能把“删除”写成“整理”；卡是给你把关用的，不能由要做这件事的一方来写。
- **没标注的工具，靠模型判断成只读就不问。** ChatGPT 也把没标的当成会改东西。判断错一次就是没问就改。这种应用可以在卡上选“以后都行”。

<a id="delivery-order"></a>

## 先后

1. 生产上核对已接应用的标注（前提 6），后果判断和密码检查，只看的不问不等。
2. 读工具说明、对象真名、卡上的字和检查，选项按钮和其他几处一起换。
3. iPhone 和 Mac 的倒计时那一句。等 [PR 2251](https://github.com/sixianli/himawari-agent/pull/2251) 合进 main 再动。

验收在真实 App 连真实服务器上做：问一个 Notion 数据库里有什么，一张卡都不出、不等；新建页面只点一次、马上建好；写评论有倒计时；没标注的测试应用，读也照样先问。
