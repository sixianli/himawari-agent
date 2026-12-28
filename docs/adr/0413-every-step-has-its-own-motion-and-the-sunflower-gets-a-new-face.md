---
status: active
document_type: adr
decision_status: accepted
approved_version: "4f38b810cc27"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrWYKZUVfT8odw3yED6Bx4aR"
approved_at: "2026-12-25T07:07:49Z"
approved_choice: "同意"
supersedes: ""
superseded_by: ""
amends: "docs/adr/0347-the-chat-top-himawari-becomes-a-truer-sunflower-that-shows-its-state-with-light.md"
date: "2026-12-25"
covers: "clients/apple/Sources/HimawariDesign/Avatar/**, clients/apple/Sources/HimawariChat/ChatPuck.swift, clients/apple/Tests/HimawariChatTests/AvatarTests.swift, packages/gateway-contracts/src/process-step.ts, scripts/check-step-motions.mjs, test/tooling/step-motions.test.mjs"
verified_at: d18df2a81e93774bf84e3b922665958aecacb83b
---

# ADR 0413：每个步骤都有自己的动效，向日葵换成新造型

<a id="contents"></a>

## 阅读导航

- [两个问题的回答](#answers)
- [前提](#premises)
- [决定](#decision)
- [实现对照](#implementation-map)
- [步骤和动效的对应表](#motion-table)
- [放弃的做法](#options)
- [后果](#consequences)

可点原型：<https://claude.ai/artifact/212Ykzt93uxfpM1gFb8PKo>（第 4 版，`1798180773-683e`）。样子和动作以原型为准，这里只写原型上看不出来的规则。

本文的“形象”是聊天页顶部小圆里的 3D 向日葵。“步骤”是 Himawari 用一次工具做的一件事，例如搜网页、发邮件。“动效”是形象为这个步骤演的动作。“登记表”是 `packages/gateway-contracts/src/process-step.ts` 里的 `PROCESS_STEPS`，每个工具在过程行上写什么字、用什么图标都登记在那里。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。** ChatGPT 和 Claude 用文字和小图标写出正在做哪一步，没有角色。给角色按动作配动画的先例是微软的 Office 助手：搜索、打印、发邮件、清空回收站各有一段动画（[Animation 属性](<https://learn.microsoft.com/en-us/previous-versions/office/developer/office-2003/aa210131(v=office.11)>)）。我们的形象只待在小圆里，不弹出、不挡内容、不出声；文字的过程行照旧在。

**根因还是表面修补。** 根因。现在只有网页、邮件、文件三类步骤有自己的东西，其余都叼花粉球，是因为对应关系写在 App 里，和登记表分开，新工具不登记也能过。这次把动效放进登记表，成为每个步骤必填的一项，不是在 App 里再多写几个。

<a id="premises"></a>

## 前提

1. Andy 2026-12-25 15:29 JST 看过第 3 版后的原话：“定住这一版，还可以。所有的动作都要有对应的动效，现在只有三个完全不够”“我要的是每个步骤或是动作都有对应的动效！”。15:47 在第 4 版的卡上选了“动效可以，照原图”。
2. 做这件事之前，App 里叼什么只分四种：[那时的 ChatPuck.swift](https://github.com/sixianli/himawari-agent/blob/5258c20748d2ffed4ba165e62991782dc613e8a7/clients/apple/Sources/HimawariChat/ChatPuck.swift#L39-L64) 里，网页、邮件、文件各一种，`default` 是花粉球。
3. 登记表现在有 90 种步骤（工具，加上同一个工具里分开写字的动作），在 main 的 `5258c2074` 上用程序数出来。
4. 服务器发给 App 的每条工具记录已经带文字和图标：`packages/application/src/services/thread-execution-projection.ts` 的 `shownToolActivity`。图标可以由模型自己挑（同一文件的 `modelToolActivity`），所以动效不能跟着图标走。
5. 做这件事之前，你点停下以后形象直接回到平时的样子（同一份旧文件的第 6～34 行）。
6. 只用向日葵和小蜜蜂、蜜蜂叼不同的东西、不要锤子：[ADR 0347](0347-the-chat-top-himawari-becomes-a-truer-sunflower-that-shows-its-state-with-light.md#working-is-a-bee) 记的 Andy 2026-12-22 的决定。
7. 未核实：真 iPhone 上的流畅度、耗电和颜色。原型只在网页里量过。

<a id="decision"></a>

## 决定

1. **造型换成原型第 4 版的“照原图”**，取代 ADR 0347 决定第 1 条：黄色圆脸、蓝眼睛、粗眉毛、19 片长短和朝向各不相同的厚花瓣、粗茎和两片大叶。平时头微微转向左边。“女娃娃”那一档（长睫毛、粉腮、蝴蝶结）不做进 App。Andy 给的参考图不进仓库，也不进 App。
2. **每个步骤的动效 = 蜜蜂叼来的东西 × 花的动作。** 东西说明在碰什么，动作说明在做什么。现有 90 种步骤用 34 样东西和 15 种动作配成 90 对，没有两种步骤一样，见[对应表](#motion-table)。动效不表示做到几成。
3. **动效登记在登记表里，每个步骤必填。** 少填就编译不过；和别的步骤重样，或者填了 App 不会画的东西或动作，`npm run check` 报红。服务器把动效随每条工具记录发给 App，只看工具和它的动作，不看模型写的话和挑的图标。App 里原来那份对应关系删掉。App 收到不认识的动效时叼花粉球，旧版 App 遇到新步骤也不会出错。
4. **不用工具的状态保留 ADR 0347 的九个状态和白色小图标，另加一个“你点了停下”**：点点头、安静下来，图标是圆圈里一个方块，停 4 秒后回到平时。
5. **步骤一换，动效马上换**：手上的东西在 0.2 秒内收走，蜜蜂去叼新的，不等上一段演完。系统开了“减弱动态效果”时不飞，停在花托着这一步的东西、低头看的那一帧，换步骤只换那一帧。
6. **不比现在费。** 同一时刻只建一样东西的模型，不在屏幕上就停。“在办事”时的三角形数不超过现在的版本，绘制次数最多比现在多四分之一；上限写进测试。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `clients/apple/Tests/HimawariChatTests/AvatarTests.swift`「theRestingFlowerHasNineteenUnevenPetalsTwoLeavesAndTurnsALittleToTheLeft」；用 App 的代码在 Linux 上出图，十种状态逐张对过原型第 4 版 |  |
| 2 | 已做 | `test/tooling/step-motions.test.mjs`「passes on the real list and the real App」；`clients/apple/Tests/HimawariChatTests/AvatarTests.swift`「everyDeedMovesTheFlowerInItsOwnWay」 |  |
| 3 | 已做 | 登记和重样由 `npm run check:step-motions` 拦，少填由 `npm run typecheck` 拦；`packages/application/test/thread-execution-state.unit.test.ts`「turns a streamed file write into a step that names the file, has the write icon, and the bytes written so far」；`clients/apple/Tests/HimawariChatTests/AvatarTests.swift`「aStepTheAppDoesNotKnowIsCarriedAsPollen」 |  |
| 4 | 已做 | `clients/apple/Tests/HimawariChatTests/AvatarTests.swift`「pressingStopNodsQuietlyWithoutTheBee」；`clients/apple/App/UITests/ChatComposerTests.swift`「testTheAvatarFollowsEachStepThenNodsAtAStopAndRests」 |  |
| 5 | 已做 | `clients/apple/Tests/HimawariChatTests/AvatarTests.swift`「aNewStepPutsAwayTheOldThingAtOnceAndFetchesTheNewOne」；`clients/apple/Tests/HimawariChatTests/AvatarTests.swift`「aStillFlowerShowsTheThingInItsLeavesForEveryStep」 |  |
| 6 | 已做 | `clients/apple/Tests/HimawariChatTests/AvatarTests.swift`「theFlowerAndItsWorkStayWithinWhatTheFlowerBeforeCost」；`clients/apple/Tests/HimawariChatTests/AvatarTests.swift`「onlyTheThingInUseIsBuiltAndNothingIsKeptAfterwards」；真 iPhone 上的流畅度和耗电还没量，进 TestFlight 后看 |  |

<a id="motion-table"></a>

## 步骤和动效的对应表

最后一列是“步骤：花的动作”。做进代码以后以登记表为准，加新步骤改登记表，不改这张表。

| 在碰什么 | 蜜蜂叼来的东西 | 步骤和动作 |
| --- | --- | --- |
| 文件 | 一张纸 | 读取文件：看；搜索文件内容：找；写入文件：新做；修改文件：改 |
| 文件夹 | 文件夹 | 查看文件夹：一个个数；查找文件：找；把改动收进你的文件：新做 |
| 命令 | 命令窗口 | 运行命令：跑起来 |
| 网页 | 地球 | 搜索网页：找；打开网页：看；把内容发给网站：送出去 |
| 浏览器 | 浏览器窗口 | 用浏览器：看；填网页上的表：改；请你看过再提交：请你看；请你接手浏览器：告诉你 |
| 授权 | 钥匙 | 执行已授权的操作：跑起来 |
| 后台任务 | 风车 | 启动后台任务：跑起来；查看后台任务：瞧一眼；读取后台任务输出：看；停止后台任务：停下 |
| 记忆 | 紫色日记本 | 翻看记忆：找；打开一条记忆：看；记住一件事：新做；改一条记忆：改；作废一条记忆：作废 |
| 对话 | 对话气泡 | 搜以前的对话：找；打开以前的对话：看；先告诉你已有的结果：告诉你；给你发消息：送出去 |
| 邮件 | 信封 | 读邮件：看；发邮件：送出去 |
| 电话 | 电话听筒 | 准备打电话：跑起来；停下电话：停下 |
| 选项 | 三张卡片 | 给你选项：请你看；记下你对提案的回应：记好 |
| 能上网的电脑 | 笔记本电脑 | 用能上网的电脑：跑起来；给能上网的电脑补一句话：改 |
| 项目 | 三块积木 | 改项目：改；写开工单：新做；退回旧版本：退回去；查看项目：瞧一眼 |
| 项目预算 | 硬币 | 给项目加钱：新做 |
| 子任务 | 小小的蜜蜂帮手 | 派出子任务：送出去；给子任务补充要求：改；把你的话带给还在办的那件事：告诉你；停下子任务：停下；查看子任务：瞧一眼 |
| 子任务的结果 | 夹板上的图表 | 向主对话报告：送出去；交回结果：告诉你；记下一条结果：新做；查看子任务结果：看；等一条结果：等着 |
| 回顾 | 小镜子 | 给自己定回顾：新做 |
| 欠着的事 | 便利贴 | 记下一件本该早说的事：改；记下一件欠着的事：新做；更新欠着的事：记好 |
| 跟进任务 | 日历 | 定一个跟进任务：新做 |
| 条件任务 | 铃铛 | 设一个条件任务：新做；更新条件任务：改；停掉条件任务：停下 |
| 待办 | 打勾的清单 | 建待办：新做；更新待办：记好；列出待办：一个个数；查看待办：看 |
| 提醒 | 闹钟 | 设提醒：新做；查看提醒：一个个数；取消提醒：停下 |
| 长期规则 | 卷轴 | 立一条长期规则：新做；查看长期规则：看；撤销长期规则：作废 |
| 工具 | 工具箱 | 找工具：找 |
| 以前的结果 | 纸箱 | 取回之前的结果：看 |
| 感知记录 | 手表 | 查看感知记录：看 |
| 设备 | 手机 | 让设备做一件事：跑起来 |
| 连接的应用 | 两块拼图 | 用连接的应用做事：跑起来 |
| 设置 | 两个开关 | 查看设置：一个个数；修改设置：改；撤销设置改动：退回去 |
| 技能 | 灯泡 | 读技能：看；答会先读哪个技能：一个个数；重写技能的简介：改；存技能：记好；总结一个技能：新做；改技能：跑起来；停用技能：停下；启用技能：请你看；换回技能的旧版本：退回去 |
| 试跑 | 烧瓶 | 打开试跑做出来的东西：看 |
| 验收 | 奖章 | 记一条验收结果：记好 |
| 保险箱 | 保险箱 | 查看保险箱：看 |

十五种动作的样子：

- 找：放大镜在东西上来回照。看：东西打开，花低头读。一个个数：东西跳过三个位置，花跟着数。瞧一眼：东西转一圈，花歪头看。
- 新做：东西一截一截长出来。改：铅笔在上面写，花吐着舌头。记好：盖一个绿色的勾。作废：东西被吹走。退回去：东西倒着转，外面一圈回头的箭头。
- 送出去：蜜蜂叼着飞走，花挥手。告诉你：东西朝你飞过来。请你看：花把东西举到你面前。
- 跑起来：东西一下一下跳，花跟着一起晃。停下：叶子按住，东西不动了。等着：花托着腮，东西慢慢晃。

<a id="options"></a>

## 放弃的做法

- **按类别配动效（网页、文件、消息各一种）**：只是从三种变成十来种，搜网页和打开网页还是一样，Andy 要的是每个步骤都有。
- **给 90 种步骤各画一段独立动画**：以后每加一个工具都要重画一段，合不进来的多半就是新工具。拆成东西和动作以后，多数新步骤只要挑一对。
- **动效跟着图标走**：图标可以由模型挑，同一步每次可能不同，也只有 40 种，分不开 90 种步骤。
- **让 App 按工具名自己配**：就是现在的做法，服务器加了工具、App 没更新就掉回花粉球，也没有东西拦。
- **“女娃娃”那一档**：两种都做了开关给 Andy 看，他选“照原图”。

<a id="consequences"></a>

## 后果

- 登记表的每一条、发给 App 的工具记录、App 的形象模型和动作都要改；[原来那份 App 里的对应关系检查](https://github.com/sixianli/himawari-agent/blob/5258c20748d2ffed4ba165e62991782dc613e8a7/test/tooling/apple-avatar-cargo.test.ts) 换成 `test/tooling/step-motions.test.mjs`，查登记表和 App 会画的东西、动作是否对得上。
- 网页原型在小圆大小上量到：“在办事”最重的一样东西是 159398 个三角形、124 次绘制，现在 App 用的那版原型是 162266 和 103；平时是 91896 和 71，原来是 90224 和 67。真 iPhone 上要在 TestFlight 再量，明显更卡或更费电就先减面，不减步骤。
- 原型的源文件在项目文件夹 /mnt/project-files/avatar-girl/sunflower-2026-12-25/v4/src/（东西、动作、对应表分三个文件）。照它移植，不加图片素材。
- 带小圆的界面截图要重新生成；`docs/ui-ux-design-guide.md` 第 35 条和第 63 条里形象的样子、状态数，在编码的 PR 里一起改。
