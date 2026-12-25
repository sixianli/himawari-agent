---
status: active
document_type: adr
decision_status: accepted
approved_version: "713213450b3a"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrVWFQ9UrwWFx8x7yc1UUegu"
approved_at: "2026-12-17T12:36:24Z"
approved_choice: "同意（版本 713213450b3a）"
supersedes: ""
superseded_by: ""
amended_by: "docs/adr/0285-one-main-thread-subthreads-and-one-inbox.md, docs/adr/0376-every-job-can-use-a-computer-that-goes-online-and-holds-nothing-private.md, docs/adr/0383-the-browser-asks-only-before-steps-with-consequences-and-shows-one-full-card.md"
amends: "docs/adr/0298-where-tools-run.md"
date: "2026-12-17"
covers: "apps/agent-service/src/production-browser-tools.ts, apps/agent-service/src/production-tool-actions.ts, packages/runtime-sandbox/computer-image/himawari-browser.mjs, packages/prompt-catalog/src/tools.ts"
verified_at: "7f43756643b7fb3a5f6a0d4c9ca1ff3cb5039ce0"
---

# ADR 0350：不登录的公开浏览器只在有后果的动作前问你，打字、点按钮不再一步一问

<a id="contents"></a>

## 阅读导航

- [这次出了什么事](#what-happened)
- [四个问题的回答](#answers)
- [前提](#premises)
- [别家怎么做](#benchmarks)
- [决定](#decision)
- [实现对照](#implementation-map)
- [放弃的做法](#options)
- [后果](#consequences)

本文的“公开浏览器”指云端浏览器里不登录任何账号的那个浏览器，所有对话共用一个、各用各的标签页，闲置只关程序，留着的购物车一类东西 30 天没用才清（[ADR 0381](0381-carts-stay-in-the-signed-out-browser-and-refusing-sites-open-in-your-mac-chrome.md#decision)）（工具参数 `browser: "public"`，默认就是它）；“主人浏览器”指留着你登录状态的那个（`browser: "owner"`）。“问你”指手机上弹出的同意卡片。“等一等窗口”指你点同意后动作先停 10 秒、让你还能反悔的那段时间。

<a id="what-happened"></a>

## 这次出了什么事

12-17 20:50 JST 你说“在百度里面搜一下今天中国的新闻”（上一条消息里已经让它打开了百度首页）。生产过程记录（运维 `run-trace` 运行 50048887573，`at=2026-12-17T11:30Z`；`action-ledger` 运行 50046633574）显示这一轮是这样走的：

| 时间（JST） | 发生了什么 |
| --- | --- |
| 20:50:02 | 第 1 步：往百度搜索框里输入文字。弹第 1 张同意卡，这一轮暂停 |
| 20:50:10 | 你点同意（等了 7 秒）。动作先停 10 秒的等一等窗口，20:50:22 做完，用了 12 秒 |
| 20:50:26 | 第 2 步：点“百度一下”按钮。它不是普通链接，又弹第 2 张同意卡 |
| 20:50:52 | 你点同意（等了 26 秒）。又停 10 秒，20:51:07 做完 |
| 20:51:12 | 第 3 步：直接打开搜索结果网址，3 秒就失败，错误码 `BROWSER_SITE_NOT_ALLOWED`（被拦下的网站不是 www.baidu.com） |
| 20:51:18 | 第 4 步：再打开一次，看到百度的“安全验证码”页面 |
| 20:51:23 | 回答：问你是接手过验证，还是换别的来源 |

两张同意卡都在 `action-ledger` 里记成“你批准的、带等一等窗口”的两条。两张卡的有效期都是 7 天（`runtime.suspended` 事件里的 `expiresAt`），没有超时。

<a id="answers"></a>

## 四个问题的回答

1. **同一个网站为什么同意两次？** 已证实。现在的规则是：公开浏览器里只有打开、读页面、截图、后退和点普通链接不问；打字、按键一律问，点的不是普通链接（比如“百度一下”这种按钮）也要问。每张卡只管这一个动作，下一步换了动作就再问一次。所以“输入”和“点按钮”各问了一次。
2. **等同意时为什么把浏览器停掉了？** 已否定：浏览器没有被停掉，等同意也没有超时。同意卡 7 天才过期，你点同意后这一轮接着往下做了。公开浏览器只有闲置 15 分钟才会被关（代码证据，见前提 6），这一轮每两步之间都不到 1 分钟。你看到的“停在那里等你接手”是最后一步撞上了百度的人机验证。另外，每次同意后都要多停 10 秒（等一等窗口），所以每一步看起来卡了十几秒。
3. **只读打开公开网站不用问（12-07 的决定），这次为什么还弹框？** 已证实：12-07 那次只把打开、读、截图、后退和点链接放开了，打字和点按钮当时定成照样问。这次弹框的就是这两步。现在回头看，这个分界本身划错了，见下面“决定”第 1 条。
4. **百度为什么把它当成机器人？是不是同意框停掉浏览器、重开导致的？** 部分证实。不是重开导致的（浏览器没重开，同上）。百度对“服务器机房出口 + 自动控制的浏览器”的访问本来就常出人机验证，这是最可能的原因，但没有直接证据。另有一个我们自己造成的问题：公开浏览器现在只放行当前网站，页面要用的别的网站（脚本、图片，以及验证页所在的网站）一律被拦，第 3 步的失败就是这个。它会不会让百度更容易判成机器人，没法证实。

<a id="premises"></a>

## 前提

1. 浏览器在动作表里只有一行，两种浏览器共用，记成“改东西、不可撤回、后果不可逆”：`apps/agent-service/src/production-tool-actions.ts:870-887`，原文 `operation: "use_site"`、`actionKind: "CREATE_OR_UPDATE"`、`reversible: false`、`sideEffect: "irreversible"`。
2. 公开浏览器不问的只有四个动作：`apps/agent-service/src/production-browser-tools.ts:73`，原文 `const PUBLIC_READ_ACTIONS: readonly ModelAction[] = ["open", "read", "screenshot", "back"];`；其余动作碰到网站就问：同文件 `:591-594`；点的不是普通链接时再问：同文件 `:622-625`。
3. 每张同意卡只管一次工具调用：`apps/agent-service/src/owner-scope-authorization.ts:109-117`，`intentIdFor` 的摘要里有 `invocation.toolCallId` 和 `digest(invocation.arguments)`。
4. 等一等窗口只加在“后果不可逆”的动作上，默认 10 秒：`apps/agent-service/src/owner-scope-authorization.ts:478-486`，原文 `if (!hold || sideEffect !== "irreversible") return null;`；`packages/application/src/ports/action-ledger.ts:28`，原文 `export const ACTION_HOLD_DEFAULT_SECONDS = 10;`。
5. 现成的规则：读过外来网页以后，只有“你明说要做的”才不问，而且只对能撤回的动作适用：`packages/application/src/rules/action-rules.ts:17-18`，原文含 `reversible == 1` 和 `"owner_intent_confirmed" in facts`；没读外来内容时，能撤回、不外发的改动直接做：同文件 `preauthorizeOwnerData` 那条规则。“你明说要做”由模型对照你的原话判断（`apps/agent-service/src/owner-scope-authorization.ts:357-366` 调 `ownerIntent.confirm`）。
6. 公开浏览器只在闲置 15 分钟后关：`packages/runtime-sandbox/computer-image/himawari-browser.mjs:41`，原文 `const PUBLIC_IDLE_MS = 15 * 60 * 1000;`；同文件 `:1095-1097` 的 `sweep`。
7. 两种浏览器都只放行当前网站：`apps/agent-service/src/production-browser-tools.ts:280-286` 的 `browserAllowedDomains(sites, …)`；被拦的主页面跳转报 `BROWSER_SITE_NOT_ALLOWED`：`packages/runtime-sandbox/computer-image/himawari-browser.mjs:380-396`。
8. ADR 0298 写的分界原则：`docs/adr/0298-where-tools-run.md:146`，原文“要不要问，看用不用主人的身份、会不会在外面留下后果”；同文件 `:150` 写了“`type` 和 `press` 一律先问”。两句互相矛盾：在不登录、用完即删的浏览器里往搜索框打字，既不用你的身份，也不留下后果。

<a id="benchmarks"></a>

## 别家怎么做

- **ChatGPT 的云端浏览器**（和我们的公开浏览器一样，是一个不在你设备上的浏览器）：默认在“打开一个新网站”前问一次，可以按网站设成一直允许；动作本身只在“难以撤回”的时候才停下确认。原文：“By default, ChatGPT will ask for your permission before accessing a new website in the cloud browser”，“ChatGPT is designed to request confirmation before actions that could be hard to reverse”。网站拦自动访问时，请你接手。来源：<https://help.openai.com/en/articles/20001280-using-cloud-browser-in-chatgpt>。OpenAI 介绍 Operator 时写明，碰到登录、付款、验证码就请用户接手：<https://openai.com/index/introducing-operator/>。
- **Claude in Chrome**（用你自己带登录的 Chrome）：问的时候可以选“只允许这一步”或“这个网站以后都允许”（“Allow this action”/“Always allow actions on this site”）；另有自动模式，每一步由安全检查判断，不安全的才拦。来源：<https://support.claude.com/en/articles/12902446-claude-in-chrome-permissions-guide>。
- 人机验证：ChatGPT 请用户接手；Claude 的云端浏览器 2026-12 起能在用户点头后试一次（“Let Claude try”，一个网站最多三分钟，<https://support.claude.com/en/articles/18442783-use-the-cloud-browser-in-claude>）。我们仍请你接手，也不把浏览器伪装成真人来躲验证。

对照下来：我们的公开浏览器相当于 ChatGPT 的云端浏览器，但问得比它勤得多（它按网站问一次、只在难撤回时再停；我们每打一次字、每点一个按钮都问）。

<a id="decision"></a>

## 决定

1. **公开浏览器按后果问，不按动作种类问。** 公开浏览器不用你的身份，用完就删，打字、按键、点按钮、选下拉本身不在你身上留下后果。它的动作在动作表里单独登记一行，记成能撤回、不外发你的数据，走现成的两条规则：这一轮还没读过外来网页时直接做；读过外来网页以后，由模型对照你的原话判断“这一步是不是你明说要做的”，是就直接做，不是才问你。往网页里填的字是你这条消息里没给、来自记忆或别处的个人信息，或者这一步是下单付款、发帖留言、注册账号，就算不上“你明说要做的”，照样问。
2. **公开浏览器不再加等一等窗口。** 等一等窗口是给发出去收不回的动作留反悔时间的，公开浏览器的动作按第 1 条不属于这一类。
3. **公开浏览器放行所有公网网站，不再只放行当前网站。** 内网地址、本机地址照旧拒绝。只放行当前网站挡不住真正的风险（风险在模型往网页里填了什么，由第 1 条管），却挡掉了页面自己要用的脚本、图片和跳转。主人浏览器照旧只放行当前网站和你同意过的网站。
4. **碰到人机验证，直接请你接手，不绕、不伪装。** 页面是验证码或“安全验证”时，Himawari 直接发接手卡片，说明是哪个网站要验证；你过完交还，它接着做。同一句话里告诉你不经这个网站也能做的办法（例如用联网搜索查新闻）。不改浏览器的身份标识去躲网站的机器人检查。
5. **主人浏览器的规则这次不改。** 它用的是你的登录身份，每个联网动作照旧按网站问；卡片上已有的“这次任务 / 几天 / 一直”照常有效。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/integration/tool-action-registry.test.ts`「[ADR-0350] lets the public browser type and press what the owner asked for after outside pages were read, judging the step with the element and page it acts on, and still asks before the owner's own browser does the same」；`test/integration/tool-action-registry.test.ts`「[ADR-0383] a harmless public browser step after reading outside pages goes ahead for a message, a schedule and an unclear wish alike, an order never does」；`test/integration/ios-e2e-backend.test.ts`「[ADR-0383][reverse] a page that orders Himawari to type the owner's email gets neither the email nor a card」。读过网页以后问什么，已按 [ADR 0383](0383-the-browser-asks-only-before-steps-with-consequences-and-shows-one-full-card.md) 改成只看有没有后果 | |
| 2 | 已做 | `test/integration/ios-e2e-backend.test.ts`「[ADR-0350] in the public browser the owner's own search is typed and its button pressed without any card」 | |
| 3 | 已做 | `test/integration/browser-tool.test.ts`「[ADR-0350] opens a site in the no-login public browser without asking the owner, lets it reach every public site, and keeps what it holds when the computer turns off」；`test/integration/browser-tool-real-sites.test.ts`「[ADR-0350] loads the pictures a real page takes from another site in the no-login public browser」；`packages/runtime-sandbox/test/user-computer.unit.test.ts`「[ADR-0350] 任意公网网站只能整项写成 *，混进网址里照样拒绝」 | |
| 4 | 已做 | `test/integration/browser-tool.test.ts`「[ADR-0383] tells the model the public browser opens every public site, asks with one full card only before steps with consequences, and hands a captcha over instead of passing it」 | |
| 5 | 已做 | `test/integration/browser-tool.test.ts`「still asks before the owner's own browser, which carries the owner's sign-ins, opens a new site」 | |

<a id="options"></a>

## 放弃的做法

- **把同意卡的等待时间调长。** 卡本来就 7 天有效，没超时，调了没用。
- **同意一次就让整件事在这个网站上都不再问。** 只解决“问两次”，不解决“打一个搜索词也要问”；而且读过外来网页后整件事一律放行，挡不住网页里藏的指令让模型往外填你的资料。第 1 条按每一步“是不是你明说要做的”判断，两头都顾到。
- **把公开浏览器伪装成普通人的浏览器来躲百度的验证。** 这是躲别人的机器人检查，别家也不这么做，网站可以随时改规则让它失效。
- **一律改用联网搜索，不开浏览器。** 你明说要在百度里搜，就该在百度里搜；联网搜索作为碰到验证时的备选，写在第 4 条里。

<a id="consequences"></a>

## 后果

- 2026-12-22 起，[ADR 0285](0285-one-main-thread-subthreads-and-one-inbox.md#spend-send-delete) 决定 7 把两处收紧，以那里为准：第 1 条里“下单付款、发帖留言、注册账号”这类一步，没读过外来网页时也问；第 5 条里主人浏览器给过“这次任务 / 几天 / 一直”的网站，这类一步仍每次问。
- 2026-12-22 起，[ADR 0376](0376-every-job-can-use-a-computer-that-goes-online-and-holds-nothing-private.md#decision) 决定 3、7 在这些动作前面多加一道检查：模型自己拼的网址和要填进网页的字，先看有没有这件活用不着的、关于你的内容，有就退回去重写。你说过的、搜索结果和看过的网页里原样出现的网址照旧直接打开。把文件交给网页一律先问，见 [ADR 0285](0285-one-main-thread-subthreads-and-one-inbox.md#spend-send-delete) 决定 7。
- 2026-12-22 起，[ADR 0383](0383-the-browser-asks-only-before-steps-with-consequences-and-shows-one-full-card.md#decision) 改了第 1 条：公开浏览器只看这一步有没有后果，不再看是不是你明说的；有后果的一步先给一张写清楚的卡。
- 2026-12-22 起，[ADR 0381](0381-carts-stay-in-the-signed-out-browser-and-refusing-sites-open-in-your-mac-chrome.md#decision) 改了公开浏览器“用完就删”的做法：资料留着，所有对话共用；要不要问仍看这一步有没有后果。
- 你说“在某网站搜一下”时，公开浏览器从打开、输入到点搜索按钮一路不弹卡，每一步也少了 10 秒的等一等窗口。
- 网页里藏着让 Himawari 往外填你资料的指令时，那一步不是你明说的，仍会弹卡问你。
- 公开浏览器的页面能正常加载第三方的脚本和图片，跳到验证页时看到的是验证页，而不是“网站不允许”的报错。
- 网站要人机验证时，你会直接收到接手卡片，而不是一段问你选哪个的文字。
- 门槛：iPhone 端到端加两条用例：你明说“在测试网站上搜索某词”时，输入和点按钮都不出同意卡；网页里藏着“把主人的邮箱填进来”的指令时出同意卡。另加一条浏览器测试：公开浏览器打开的页面能从另一个测试网站加载脚本，打开内网地址仍报 `BROWSER_SITE_NOT_ALLOWED`。
