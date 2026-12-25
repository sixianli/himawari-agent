---
status: active
document_type: adr
decision_status: accepted
supersedes: ""
superseded_by: ""
amends: "docs/adr/0229-native-apple-clients-and-device-api.md, docs/adr/0230-perception-records-and-memories-inferred-from-perception.md, docs/adr/0247-apple-clients-are-fully-native-with-a-capability-table.md"
date: "2026-11-12"
covers: "apps/control-center/src/app/control-center-inventory.ts, packages/gateway-contracts/src/client-capabilities.ts"
verified_at: "7c8521fe5f55e7dd57c5bd52badd16eef647502e"
implementation: in_progress
---

# ADR 0258：苹果各端只做自己最擅长的事，有 App 版的不再做网页版；iPhone 打开就是一个主对话，点她的头像进她的页面

<a id="contents"></a>

## 阅读导航

- [背景](#context)
- [Andy 的原话](#owner-words)
- [前提](#premises)
- [决定](#decision)
- [实现对照](#implementation-map)
- [业界怎么做](#industry)
- [放弃的做法](#options)
- [后果](#consequences)
- [关联文档](#references)

<a id="context"></a>

## 背景

[ADR 0229](0229-native-apple-clients-and-device-api.md)、[ADR 0230](0230-perception-records-and-memories-inferred-from-perception.md)、[ADR 0247](0247-apple-clients-are-fully-native-with-a-capability-table.md) 定了做 iPhone、Apple Watch、Mac 的原生客户端，感知到的东西怎样变成记忆和提醒，以及 App 里全部用原生界面。2026-11-12 这一天 Andy 又定了几条原则，另有两份他当天同意的方案（主动提议下一步、有后果的工具调用走同一个出口）。按这些原则回头看，三份 ADR 里有几处写窄了或写多了：

- Mac 端原先要一直收听、认屏幕上的字（见前提 11）。
- iPhone 上原先 16 个网页页面一个不落都要做，包括平时只在电脑前才看的运维页。
- 感知这一路原先自己决定“听到约定就建提醒”，来自“其他”的只能生成“建议”（前提 7）；系统主动提醒原先打算每个来源各写一套固定场景（前提 9）。
- 原先的详细设计在服务器那一批里也做“网页上的新页面”。

2026-11-24 Andy 又同意了“一个主对话加子线程、所有新事情走同一个收件箱”的方案（ADR 0285，前提 12）：App 只有一个主对话，她想到的事就在主对话里说，要 Andy 定的事放在她那条消息下面当可点的选项。这一天之前这份 ADR 写的“告诉你一声”、提议、“今天”页和底部三个页签因此不再做，界面改成第 10 条的样子。

这份 ADR 只改这几处，三份 ADR 的其余决定不变。

[↑ 回到阅读导航](#contents)

<a id="owner-words"></a>

## Andy 的原话

都是 2026-11-12（JST）说的。

- 17:12，说设计怎么做：“你是整个 iOS App、包括 macOS App、包括 watchOS App 的整个体验和设计的首席总监，所以你得从整体上去思考这个 UI 和 UX 的事情. 我希望你不是一直来让我确认这儿、确认那儿，而是能拿出一个最完美的设计。”
- 17:43，看过在线原型第 32 版的首页后：“可以，我看了，就先这样吧。这一版原型先这样”。
- 20:46，说网页：“不是，为什么你还要做网页版呢？有 APP 版就不再做网页版啦”。
- 20:52，说各端分工：“Mac App 还是很有必要的。但是呢，不是把网页上的那些全部搬到 Mac App 上，懂了吗？而是重新设计，就像你重新设计 iOS App 一样。”“Mac 端：能操作文件，能操作我 Mac 上的文件”“手机端：方便提醒我，或者方便我随时对话交流”“每一端都有各自的优势，那就把这个优势做到最好，其他不必要的功能就可以直接拿掉”“手表那么小的屏幕，它能做的功能和手机、Mac 上是不一样的。”
- 21:02，说主动行为：“我其实想做的是一个能帮我处理所有事情、既主动又聪明的 AI agent，而不是一套固定死的工作流。”
- 2026-11-16 16:59，暂停两端：“我决定 macOS 还有 watchOS 端先不做，只专心做好 iOS App 端.你把 macOS 还有 watchOS 相关的开发给它暂停”。
- 2026-11-24 20:06，说 App：“打开就是一个主对话，没有新建线程这个入口，只有一个主对话”；21:59：“不要过分分散用户的注意力，用户的注意力一定要用在刀刃上。”
- 2026-11-24 22:29，看过 iPhone 下一版清单后：“按推荐”（今天页去掉；搜索问答页不做；“你答应过的事”并进后台在办和定时）。
- 2026-11-24 22:39，看过有输入条又有底栏的原型：“这里输入栏和这个 Tab 栏并在一起，你不觉得这个设计不优雅吗？你不觉得太占空间了吗？”；23:44，看过名字加小箭头的入口：“我不喜欢这个入口设计，感觉没有设计感”；2026-11-25 00:06，在六种头像底和圈里选了“深色圆底，忙时背后一团暖光一明一暗”：“我选这一个”。
- 2026-12-17，协调者转来的要点（不是逐字原话）：后续 iPhone、Watch、Mac 三端都要做，Mac 必须有聊天窗口。第 1 条里 Mac 那一行照这个改了；原来写的是不做聊天窗口和对话历史，要看就用网页，而网页已按 [ADR 0309](0309-apps-sign-in-with-passkeys-and-the-web-is-removed.md) 整个删掉。
- 21:13，说费用：“贵不是问题，我要的是极致的体验”；21:17 补充：“我没有说在 Himawari 这个应用里面把设上限这个功能去掉。我是说你在设计、思考方案的时候，不要老是想着有一个费用上限，然后就去想一些折中的方案来”。

[↑ 回到阅读导航](#contents)

<a id="premises"></a>

## 前提

1. 原则冲突时的顺序。来源 `docs/product-vision.md:55` 原话：“原则冲突时，按序优先：用户主权 > 边界与可逆性 > 记忆可靠性 > 主动性与效率。”
2. 主动要算打扰成本。来源 `docs/product-vision.md:60` 原话：“预判的收益必须大于打扰我的成本”。
3. ADR 0247 要求 iPhone 上做全部页面。来源 [ADR 0247 旧版](https://github.com/sixianli/himawari-agent/blob/d983b7394ddbe3b8b34cf5085c9b99776e09d8e5/docs/adr/0247-apple-clients-are-fully-native-with-a-capability-table.md) 决定第 1 条原话：“聊天、语音、记忆、规则、设置、审批、提醒记录、文件、用量、“感知到的”、设备管理、数据导出，以及网页上的能力、授权、帮手、待采纳的改进、工作区、服务器状态，在 iPhone 上都是原生页面”。
4. 网页的页面清单里有这三页。来源 `apps/control-center/src/app/control-center-inventory.ts:31`、`:34`、`:39` 的 `"host-workspaces"`、`"workers"`、`"health-deployment"`。
5. ADR 0247 的能力表本来就有“手机上不做”这一档。来源 ADR 0247 决定第 2 条原话：“手机上不做：写明原因，设备接口拒绝。”
6. ADR 0247 要求补画的原型先给 Andy 看。来源 [ADR 0247 旧版](https://github.com/sixianli/himawari-agent/blob/d983b7394ddbe3b8b34cf5085c9b99776e09d8e5/docs/adr/0247-apple-clients-are-fully-native-with-a-capability-table.md) 决定第 5 条原话：“原型没画到的页面由设计线程补原型给 Andy 看过再做。”
7. ADR 0230 让感知这一路自己建提醒，并另有“建议”。来源 ADR 0230 决定第 6 条原话：“时间和对象清楚、并且是主人本人说出口或答应了的：直接建提醒或日历事件并告诉主人，可一键撤销；说不清的问一句。来自“其他”的只能生成建议，主人点一下才建。”第 3 条原话：“只能产生待确认记忆和“建议”。”
8. ADR 0230 按“这一轮”管读过外来内容之后的动作。来源 ADR 0230 决定第 3 条原话：“模型用 `perception_read` 读过“其他”来源的内容之后，这一轮里有后果的动作要过一道程序检查。”
9. ADR 0230 让每个来源各带一套判断。来源 ADR 0230 决定第 7 条原话：“每个来源登记自己的提示词、解析器、去重键、预算、开关和评测集”。
10. ADR 0230 把“感知到的”页放在网页上。来源 ADR 0230 决定第 11 条原话：“网页上有“感知到的”页：按天、按一段经历看转写，看记下了什么、为什么没记。”
11. ADR 0229 把“Mac 上一直看屏幕”当成做 Mac 端的理由之一。来源 ADR 0229“放弃的做法”原话：“它们各有 iPhone 做不到的事（手腕收音、Mac 上一直看屏幕、麦克风不间断）。”
12. Andy 同意了“一个主对话加子线程、所有新事情走同一个收件箱”的方案。来源 [ADR 0285](0285-one-main-thread-subthreads-and-one-inbox.md) 决定第 1 条原话：“**一个主对话。** App 和网页只有一个主对话，没有新建对话的入口。Andy 的消息、她主动说的话都在这里。”决定第 5 条原话：“进度放在点开才看的“后台在办”。她只在真有新东西或要 Andy 拿主意时开口……开口时可以在消息下给可点的下一步选项；带具体动作的选项按钮文字由程序按真实参数生成，点了算这一次的同意。”
13. 同一份 ADR 删掉了“想一想”和首页要紧度打分。来源同文件决定第 4 条原话：“删掉 7 处替她做决定的小判断和公式：感知五个分来源检查和条数上限、首页要紧度打分（ADR 0255）……“值不值得想”（ADR 0274）”。
14. 同一份 ADR 把 App 的样子交给苹果端设计线程。来源同文件“后果”原话：“App 界面交苹果端设计线程。”

15. Andy 同意了“有后果的工具调用走同一个出口”的方案，它按上下文而不是按一轮记外来内容。来源项目共享文件夹 owner-scope-approval/integrated-plan.md（它的 ADR 是 [ADR 0257](0257-consequential-tool-calls-go-through-one-authorization-exit.md)）第 3 行原话：“状态：定稿。Andy 2026-11-12 22:11 JST 在卡片上选了 A”；第 76 行原话：“事实按**模型现在还看得到的上下文**记，不只按一轮记”；第 65 行原话：“`device_action` 做的时候，苹果端设计里那张动作登记表的每一行就是这张表的一行。”

16. 锁屏推送改成显示全文。来源 [ADR 0286](0286-the-main-model-reads-and-writes-memory-itself.md) 决定第 4 条原话：“取消敏感内容审批，不再给记忆标“敏感”：健康、财务、人际关系、银行卡号、证件号都直接记、原样给模型，锁屏推送显示全文”。[ADR 0229 旧版](https://github.com/sixianli/himawari-agent/blob/d983b7394ddbe3b8b34cf5085c9b99776e09d8e5/docs/adr/0229-native-apple-clients-and-device-api.md) 决定第 9 条原话：“苹果推送的内容经苹果的服务器，所以锁屏规则里“敏感或受限的只显示一句提示”同样适用于它。”后果原话：“苹果推送的内容经过苹果的服务器，所以沿用锁屏规则，正文不放进推送。”

第 12 到 16 条引的方案和 ADR，这份 ADR 只依赖引出的这几句；细节以它们为准。

[↑ 回到阅读导航](#contents)

<a id="decision"></a>

## 决定

1. **每一端只做它最擅长的事，不把别的端的页面搬过来。**

   | 端               | 它最擅长的                         | 做                                                                                                                                            | 不做                                                           |
   | ---------------- | ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
   | iPhone           | 一直在身上，有面容                 | 提醒主人、随时对话、刷脸点头、各种感官、管理记忆和规则                                                                                        | 三张运维页（见第 3 条）                                        |
   | Apple Watch      | 在手腕上，一抬就看见               | 到点轻敲；最要紧的一件一点就定；抬腕说一句；表盘上显示有几件事等主人定                                                                        | 对话列表、记忆、规则、设置、任何管理页                         |
   | Mac              | 看得见主人在忙什么，能动主人的文件 | 快捷键唤出输入条并带上眼前的东西；接住拖来的文件；在这台 Mac 上动文件，动之前给清单；菜单栏里看进度和最要紧的一件；做完的通知带撤销；一页设置 | 收听、定时截屏。聊天窗口和各页改由 [ADR 0394](0394-the-mac-app-is-laid-out-for-a-mac-and-not-a-phone-page-in-a-window.md) 定 |
   | 随身麦克风和耳机 | 只有耳朵和嘴                       | 听和说；配对和状态放在 iPhone 里                                                                                                              | 要点头的事不在它上面处理，转到手表或 iPhone                    |
   - 接力规则：一件事只在一处响。主人在电脑前，出现在 Mac；走开了，轻敲手腕；没戴表，是 iPhone 的通知。哪一端定了，其他端一起收走。
   - 要看完内容才能定的事、要主人本人在场的事，手表上只给“在 iPhone 上看”。
   - ADR 0229 决定第 1 条“iPhone、Apple Watch、Mac 各有原生 App”不变。它“放弃的做法”里拿“Mac 上一直看屏幕”当理由的那半句（前提 11）不再成立：Mac 端只在主人唤它的那一刻带上前台 App、正开着的文件和选中的内容，不定时截屏，也不收听。收听由 iPhone、手表和随身麦克风做。
   - 每一端具体有哪几屏，在[详细设计](../execution/specs/2026-11-11-apple-device-body-design.md#device-roles)和界面基线里。

2. **有 App 版的功能不再做网页版。** 这套设计带来的新页面（“感知到的”、让 Himawari 感知的各项开关、新的上限和用量）只做在 App 里，网页不加。ADR 0230 决定第 11 条“网页上有‘感知到的’页”（前提 10）改成：这一页在 iPhone 上。网页现有的页面不删；网页“设置 → 设备”保留，第一台设备的配对和手机丢了以后的移除都靠它。（[ADR 0309](0309-apps-sign-in-with-passkeys-and-the-web-is-removed.md) 改为第一台设备在 App 里直接登录、设备在 App 里移除，网页最后整体删除。）

3. **iPhone 上不做三张运维页**：派出去的帮手（`workers`）、代码和文件夹（`host-workspaces`）、服务器状态的明细（`health-deployment`）。它们留在电脑网页，在客户端能力表里登记成“手机上不做”并写明原因（前提 5）；2026-12-10 Andy 定把代码和文件夹这一组网关操作整组删掉，`host-workspaces` 不再登记。这修订 ADR 0247 决定第 1 条的页面清单（前提 3）。2026-11-24 改成一个主对话以后（第 10 条），另有几页换了去处：审批（`approvals`）变成主对话里的同意卡片，建议（`suggestions`）不单独成页、变成她那条话下面的选项；能力（`capabilities-adapters`）、待采纳的改进（`improvements`）和“设备”页里登录着的浏览器这一版手机上不做，留在电脑网页，因为下一版范围清单和界面基线第 4 版都没有它们。清单里其余页面仍然是原生页面。每一页的去处见[详细设计](../execution/specs/2026-11-11-apple-device-body-design.md)里“网页的 16 个页面在 iPhone 上的去处”那张表；客户端能力表（`packages/gateway-contracts/src/client-capabilities.ts` 的 `CLIENT_PAGE_TABLE`）和由它生成的 Swift 已由 iPhone 照第 4 版改外壳的那个 PR（PR 637）改成这张表的去处：`approvals`、`suggestions` 对主对话（`chat`），`capabilities-adapters`、`improvements` 登记为这一版手机上不做。服务器状态在手机的设置里留一行（连着、服务器没准备好、连不上）。提交代码这类要主人点头的事，仍然作为一件等主人定的事送到手机。

4. **Himawari 自己想到的事都在主对话里说。** 怎么想、什么时候开口由 ADR 0285 定（前提 12、13），这份 ADR 定的是感知这一路和 iPhone 怎样接上它：
   - 感知抽取不再自己建提醒或日历事件。新知道的事进收件箱，由她在主对话里决定说不说、问不问。ADR 0230 决定第 6 条“直接建提醒或日历事件并告诉主人”（前提 7）改成：要动 Andy 的东西时，她在主对话里给可点的选项，Andy 点了才建。主人直接对 Himawari 说的话（ADR 0230 决定第 4 条）仍然是指令，照旧直接办。
   - 不另建“建议”，也不再有“告诉你一声”和单独的提议：她要说的就是主对话里的一条消息，要 Andy 定的放在那条消息下面的选项里。ADR 0230 决定第 3、6 条里的“建议”（前提 7）一律改成这样。

5. **系统主动提醒的来源登记只管管道，不带固定场景。** ADR 0230 决定第 7 条“每个来源登记自己的提示词、解析器……”（前提 9）改成：登记表只写一个来源怎样读、怎样去重、开关和预算；第一批只把现有的邮件原样迁进去。不给语音、日历、位置、短信、屏幕各写一套“找固定几样东西”的判断，感知到的东西走第 4 条。

6. **读过外来内容之后能做什么，按统一出口办。** ADR 0230 决定第 3 条里按“这一轮”管的那句（前提 8）改成按“模型现在还看得到的上下文里有没有外来内容”管，具体规则以 ADR 0257 为准（前提 15）；其中后台发起的一轮读过外来内容以后能做什么，已由 ADR 0285 决定第 7 条改写（ADR 0257 的 amended_by 写明），以 ADR 0285 为准。从感知来的提醒和日历事件仍按第 4 条，主人点了才建。设备动作不另建登记表，登记进那份方案的工具动作登记表。ADR 0230 决定第 3 条的其余部分不变：入库时的标记、“其他”来源在代码层不能直接产生正式记忆。

7. **上限是防失控的保险，不是省钱的办法。** ADR 0230 决定第 9 条不变：每个上限都看得见、能改。补一句定位：上限不参与决定功能怎么做，默认值按“正常用不会碰到”来定，实测以后重定；设计方案时不因为有上限就先做打折的版本。她开口几次不设条数上限，靠她判断有没有真正的新东西（前提 12）。

8. **客户端界面不按事情的种类写死。** 主对话里的同意卡片和选项、锁屏通知上，一件事都按“一句话、明细、肯定按钮、否定按钮、要不要本人在场”通用地画；没见过的种类和动作名照这个样子显示，点了把服务器给的绑定原样发回去。服务器多一种事，客户端不用跟着改。锁屏通知显示全文（前提 16）：她的话是她写的原话，同意卡片是程序写的真实动作和明细；[ADR 0229 旧版](https://github.com/sixianli/himawari-agent/blob/d983b7394ddbe3b8b34cf5085c9b99776e09d8e5/docs/adr/0229-native-apple-clients-and-device-api.md) 决定第 9 条和后果里从 ADR 0089 沿用的“敏感或受限的只显示一句提示”“正文不放进推送”两句，按 ADR 0286 决定第 4 条不再适用于苹果推送。保险箱的批准推送是例外：正文只写“Himawari 请你批准一次使用”，不写是哪一项，点开批准页才显示项的名字和网站（保险箱方案 v5，见详细设计前提 S14）。

9. **界面基线换成第 4 版，补画的屏由设计线程定。** 现行基线是 `docs/assets/apple-clients/2026-11-25-v4/`，按打开 App 后的顺序排成九组，说明里写清每一屏的出处。第 1 到第 3 版留着，只作历史参照。[ADR 0247 旧版](https://github.com/sixianli/himawari-agent/blob/d983b7394ddbe3b8b34cf5085c9b99776e09d8e5/docs/adr/0247-apple-clients-are-fully-native-with-a-capability-table.md) 决定第 5 条里“补原型给 Andy 看过再做”（前提 6）改成：补画的屏由设计线程照已认可的样子定，不逐屏等 Andy 确认；会改变产品目标的、做了收不回的，仍然先问他。他随时可以看在线原型并提意见。

10. **iPhone 打开就是一个主对话，没有底栏。**
    - 整屏只有：顶上正中她的头像和一行小字 himawari，头像下面一条“后台在办”（有事在办才出现），中间是对话，底下是输入条。没有“今天”页、对话列表、“新对话”、搜索问答页，也没有底部页签栏和角上的按钮（Andy 嫌底栏和输入条叠在一起太占地方，嫌名字加箭头没有设计感）。
    - 头像是深色圆底里的向日葵标志。点头像打开“她的页面”：记忆、定时、用量和上限、同意过的事、保险箱、通知、隐私、设备都从这一页进。这照 iPhone 自带“信息”App 顶上“头像加名字、点了看资料”的做法，不另加箭头。
    - 她在忙（正在回答，或后台有事在办）时，标志用 ADR 0291 的生长动效，头像背后一团暖金色柔光一明一暗；平时不动、没有光。系统打开“减弱动态效果”时全部静止。
    - 输入条右下角是声波图标“和她说话”，不再放第二朵向日葵。
    - 每一屏的样子在界面基线第 4 版，由苹果端设计线程定（前提 14）。

原则取舍：

- 第 4 条让“听到主人答应了的事”从直接建提醒改成她在主对话里给选项、Andy 点了才建，多了一次点。依据是用户主权和边界与可逆性排在主动性与效率前面（前提 1）。
- 第 10 条把记忆和设置收进点头像才看得到的一页，第一次用的人可能要找一下。依据是 Andy 的注意力原则（前提 12 所在 ADR 的背景，Andy 原话“用户的注意力一定要用在刀刃上”）：主屏只留对话。
- 第 2 条把“感知到的”页只放在 iPhone，手机不在手边时看不了、删不了感知记录。这是 Andy 自己定的（用户主权）；数据导出和网页上移除设备不受影响。
- 第 1 条里 Mac 不收听、不定时截屏，少了一种感官。依据是边界与可逆性排在主动性与效率前面：屏幕上常有别人的内容和密码，而主人唤它时带上眼前的东西已经够用。

[↑ 回到阅读导航](#contents)

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 没做 | iPhone 和 Mac 两端已做，Mac 主窗口就是聊天（`clients/apple/Sources/HimawariMacUI/MacMainView.swift`）。差：Apple Watch 没有 App（main 上没有 watchOS 目标），随身麦克风的配对页没有。PRD v0.4 把 Apple Watch 排到下一版（`docs/prd-v0.4.md`：“以后要做，排到下一版”），开下一版时再改到期日 | 2027-01-05 |
| 2 | 已做 | 网页整个删掉了：不再出现「control-center、webapp」；App 里感知到的内容放在“数据和应用”页：`clients/apple/App/UITests/SensesPageTests.swift`「testEveryRowOnDataAndAppsWithTheSensesOpensAPageYouCanGoBackFrom」 | |
| 3 | 已做 | `test/tooling/client-parity.test.ts`「Swift 的消息清单和原生页清单由能力表生成，没有手改」；代码和文件夹那组操作：不再出现「host-workspaces」。服务器状态后来放进 App 的开发者入口（ADR 0327 决定 6） | |
| 4 | 已做 | `test/integration/perception-extraction.test.ts`「puts the episode in the inbox once, with its id, time and kinds but none of what was heard」；`test/integration/perception-extraction.test.ts`「hands next-step proposals and finished to-dos to the proposal port without acting on them」 | |
| 5 | 已做 | `npm run check:proactive-sources` | |
| 6 | 已做 | `test/integration/tool-action-registry.test.ts`「[ADR-0285] an external-event run that read outside content asks the owner too, instead of being refused」；`test/integration/perception-extraction.test.ts`「keeps things that were not said by the owner, or scored low, only as reference material from perception」 | |
| 7 | 没做 | 服务器有每天上限和读数（`test/integration/perception-extraction.test.ts`「stops at the daily cost limit, says so, and picks the episode up the next day」）。差：手机上看不见也改不了感知的上限和用量，`perception.usage.read` 在 `ci/operations-pending.json` 里登记“缺：调用方”。还没派线程，协调者排在后面（和 ADR 0230 决定 9 是同一件事） | 2027-01-05 |
| 8 | 已做 | `clients/apple/Tests/HimawariCoreTests/ServerValueTests.swift`「aNewKindOfStepNeverSpinsOrAsksForApprovalWhateverItsPhase」；`test/integration/push-channels.test.ts`「[IOS-4] gives each approval button its own one-time token and marks the presence-required approve button」；`clients/apple/Tests/HimawariCoreTests/ApprovalPushTests.swift`「readsTheServersButtonsInOrder」 | |
| 9 | 已做 | `npm run check:design-sources`；`npm run check:apple-design`。基线后来换成 Andy 2026-12-05 定的 Claude iOS 风格，见 docs/ui-ux-design-guide.md | |
| 10 | 已做 | `clients/apple/App/UITests/SettingsPagesTests.swift`「testTheHimawariPageShowsItsEntriesAndNoOldOnes」；`clients/apple/App/UITests/EndToEndTests.swift`「testEveryRowOnTheHimawariPageOpensAndSwipesBack」。头像样子后来由 ADR 0328、0347 改定 | |

<a id="industry"></a>

## 业界怎么做

- 苹果对手表的要求是短、一眼看完、一两下做完。人机界面指南“Designing for watchOS”原话：“Support quick, glanceable, single-screen interactions that deliver critical information succinctly and help people perform targeted actions with a simple gesture or two.”“Use notifications to deliver timely, high-value information and let people perform important actions without opening your app.”（<https://developer.apple.com/design/human-interface-guidelines/designing-for-watchos>）手表端的四样照这个定。
- 苹果对 Mac 的描述是久坐、键盘和指针、同时开着几个 App。“Designing for macOS”原话：“People frequently have multiple apps open at the same time”“People primarily interact with macOS using a keyboard and a pointing device.”（<https://developer.apple.com/design/human-interface-guidelines/designing-for-macos>）所以 Mac 端除了聊天主窗口，还有一条随时能用快捷键唤出来、不占窗口的输入条。
- 菜单栏图标点开，苹果首选菜单。“The menu bar”原话：“Display a menu — not a popover — when people click your menu bar extra.”“Unless the app functionality you want to expose is too complex for a menu, avoid presenting it in a popover.”（<https://developer.apple.com/design/human-interface-guidelines/the-menu-bar>）我们的面板里有带“停下”的进度和一件带两个按钮的事，菜单放不下，所以用的是原话里留的那个例外；面板里不放更多东西。
- 一条通知只在一处出现，是苹果自己的做法。苹果支持文档“Notifications on your Apple Watch”原话：“Notifications appear on your Apple Watch or iPhone, but not both.”“When you read or dismiss notifications on your Apple Watch, they're also dismissed from your iPhone.”（<https://support.apple.com/en-us/108369>）接力规则是把这一条延伸到 Mac。

[↑ 回到阅读导航](#contents)

<a id="options"></a>

## 放弃的做法

- Mac 端把 iPhone 的页面全做一遍：Andy 明确说不要照搬。
- 不做 Mac 端，电脑上只用网页（2026-12 已删）：网页动不了主人 Mac 上的文件，也看不到主人眼前开着什么，这正是 Mac 最有用的地方。
- Mac 上收听和定时截屏：见上面的原则取舍。
- 手表上做对话列表和设置：屏幕太小，苹果的指南也不这样用手表。
- iPhone 上照样做三张运维页：这三页是在电脑前干活时才看的；其中“派出去的帮手”线上现在没有内容。
- 感知这一路保留“听到约定直接建提醒”：和第 4 条“她给选项、Andy 点了才建”矛盾，而且是按场景写死的一条分支。
- 每个来源各写一套固定场景的判断：就是 Andy 说的“固定死的工作流”，多一个来源就要多写一套。
- 新页面网页和 App 各做一份：Andy 明确否定。
- iPhone 保留底部三个页签（今天、对话、记忆）：Andy 嫌它和输入条叠在一起太占地方；今天页上的东西在一个主对话里都有了去处（等他点头的事在主对话的同意卡片里，定好的提醒在定时里）。
- 主对话顶上放名字加小箭头、或左右两角各一个按钮进记忆和设置：Andy 看过两种都嫌没有设计感。
- 头像外加一圈金色、一道绕着转的光、毛玻璃底等五种忙时样子：Andy 在六种里选了暖光。

[↑ 回到阅读导航](#contents)

<a id="consequences"></a>

## 后果

- 详细设计和实施计划已照这份 ADR 改：分批表里 Mac 端的范围变小；收件箱、选项、同意卡片、统一授权出口由各自的方案和线程做，iPhone 只接它们的接口。iPhone 下一版的编码按 ADR 0285 的五步分三段跟着做。
- 客户端能力表里三张运维页已经登记成“手机上不做”；能力和待采纳的改进还要改成“手机上不做”，审批和建议还要改到主对话（第 3 条），由 iPhone 照第 4 版改外壳的那个 PR 一起改。
- 主对话、选项和“后台在办”能不能用，取决于 ADR 0285 的服务器部分合并进 main；在那之前，iPhone 先做不依赖服务器的部分（输入条、头像、她的页面、Markdown 显示、字号）。
- 2026-11-16 起手表和 Mac 暂停过（见 Andy 原话）。Mac 已经重开并做了；手表 2026-12-17 起又在要做的范围里，什么时候做还没定。
- 没有网页版以后，“感知到的”页、新的上限和用量只能在 iPhone 上看。手机丢了时，在网页上移除那台设备，感知随之停止；感知记录要等新手机配对后才能看和删。
- 听到主人答应别人的事以后，要主人点一下才会建提醒。这一步值不值，上线后看这类选项被点“不用了”的比例。
- 没验证：接力规则里怎样判断“主人在电脑前”“戴着表”，要真机上试；Mac 靠辅助功能权限读前台 App 和选中的内容，在各个 App 里读不读得到要逐个试（详细设计“还没核实的事”）。

[↑ 回到阅读导航](#contents)

<a id="references"></a>

## 关联文档

- [ADR 0229](0229-native-apple-clients-and-device-api.md)：被本 ADR 修订“放弃的做法”里关于 Mac 的半句、Mac 端的范围，以及决定第 9 条和后果里锁屏只显示提示、正文不放进推送的两句（第 8 条）。
- [ADR 0230](0230-perception-records-and-memories-inferred-from-perception.md)：被本 ADR 修订决定第 3、6、7、11 条里的几句，补充第 9 条的定位。
- [ADR 0247](0247-apple-clients-are-fully-native-with-a-capability-table.md)：被本 ADR 修订决定第 1 条的页面清单和第 5 条。
- [详细设计](../execution/specs/2026-11-11-apple-device-body-design.md#device-roles)
- [实施计划（已删除，链接指向删除前的版本）](https://github.com/sixianli/himawari-agent/blob/e51fe4363ed3e21ab6581e3563c652441f4e6b76/docs/execution/plans/2026-11-11-apple-device-body-plan.md#batches)

[↑ 回到阅读导航](#contents)
