---
status: active
document_type: adr
decision_status: accepted
approved_version: "1e669a9ef335"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrQVcKtKC9QxoYErsjWhFUkp"
approved_at: "2027-01-01T07:24:55Z"
approved_choice: "同意,照这套做"
implementation: in_progress
supersedes: ""
superseded_by: ""
amends: ""
date: "2027-01-01"
covers: ""
verified_at: 2fd608c4d5f3c7067fc5926a01bfb975b81c082b
---

# ADR 0445：每个人给 Himawari 做自己的样子

<a id="ask"></a>

## 要定什么

**同不同意让每个人给 Himawari 做自己的样子：拍一样身边的东西，它当场活过来；也可以在聊天里说一句来改；有事时它会自己备一身来问。换上以后照样会听、会想、会干活。向日葵还是默认。**

可点原型和实拍对比：<https://claude.ai/artifact/YFF4ZK2KLh2TmPWbrqXNNQ>。这份方案只管“样子”；“上架给很多人用”是另一件事，[最后一节](#many-people)列出这里靠它的地方。

- [两个问题的回答](#answers)
- [照 Muse 学了什么](#muse)
- [前提](#premises)
- [从头想一遍](#first-principles)
- [四种做法的实测](#samples)
- [决定](#decisions)
- [实现对照](#implementation)
- [现在写死成向日葵的地方](#hard-coded)
- [代价和没核实的](#costs)
- [放弃的做法](#rejected)
- [靠“多人上架”的地方](#many-people)

<a id="answers"></a>

## 两个问题的回答

**别家怎么做，用户看到什么。** ChatGPT 和 Claude 的聊天里没有形象，没有可照搬的。最接近的是这几家：

- **Meta 的 Muse，照它的做法来**，[下一节](#muse)逐条对照。
- PopLab：把玩偶、物件的照片变成能聊天的角色（[商店介绍](https://apps.apple.com/np/app/poplab-character-ai-creator/id6752865504)，没有试用）。它是单独的玩具，我们活过来的是替你办事的 Himawari。
- OpenAI Codex 的宠物：在设置里选内置的或自己做的（[官方文档](https://developers.openai.com/codex/app/settings)）。
- 苹果 Memoji：挑肤色、发型、眼睛这些零件（[官方说明](https://support.apple.com/en-us/111115)）。
- Bitmoji 在 2023 年把所有人的形象改成 3D，用户反对，2025 年 11 月又把 2D 加了回来（[报道](https://9to5mac.com/2025/11/11/snapchat-reintroduces-2d-avatars-after-users-rejected-3d-ones/)）。教训：不擅自改别人的形象。
- Ready Player Me 被收购后 2026 年 1 月 31 日停服（[报道](https://techcrunch.com/2025/12/19/netflix-acquires-gaming-avatar-maker-ready-player-me/)）。教训：做好的样子要存在自己这里，画图的公司没了也照样能用。

**根因还是表面。** 根因是“它现在是什么状态、在做什么”和“它长什么样”只分开了一半：状态和步骤已经是通用的词，画的时候却只会画一朵花，提示词里也写死了“向日葵”。多做几个现成形象是表面修补，第五个人要的还是没有。

<a id="muse"></a>

## 照 Muse 学了什么

Muse 是 Meta 的个人助手。Meta 的[帮助页](https://www.meta.com/help/artificial-intelligence/995796179982326/)正文抓不全，下面靠三篇用户实测：[甲](https://note.com/yutanarikawa/n/nb974da8114c7?hl=en)、[乙](https://note.com/tsuwami/n/n09c28f4a799a?hl=en)、[丙](https://en.kocpc.com.tw/archives/29046)。

| Muse 怎么做 | 我们 |
| --- | --- |
| 形象右下角有一支铅笔，点开是“换形象”和“改名”（甲） | 照做铅笔。名字这一版不改：[免提待命](0444-hands-free-standby.md)要靠喊“Himawari”这个名字醒来 |
| 选“换形象”后不开新页面，聊天输入框里先填好“Change avatar to”，后半句用户自己写（丙） | 照做，填的是“把样子换成”。不再做单独的捏脸页 |
| 平时在聊天里说“戴副墨镜”也行（甲） | 照做，两个入口走同一条路 |
| 全新的样子给了四张候选，戴墨镜只给了一张预览（甲） | 照做：从头做的四张，只改打扮的一张 |
| 预览还不是正式头像，说“就用这个”才换（甲）；但有人建议补一句“先别换上”，免得它直接换掉（丙） | 没点“就它”一律不换 |
| 用加号附一张参考图（丙） | 更进一步：对准一样东西拍一下，它就在原来的位置活过来 |
| 每改一次整张重画，改衣服时耳机也跟着变样；从较早的好图重新改起才稳住（乙，只是一个人的经历） | 每次都从定下来的那张改起，旧的都留着 |
| 全身像缩成小图标后脸太小（甲） | 一律画半身 |
| 视频通话里形象实时动表情和手势（[TechCrunch](https://techcrunch.com/2026/11/05/meta-says-us-users-can-now-video-chat-with-their-muse-ai-avatar/)） | 学不了：[Meta 价目页](https://dev.meta.ai/docs/pricing-rate-limits)里没有这个模型。用 11 张图轮着换；等它开放，拿“平时”那张接上去 |

<a id="premises"></a>

## 前提

| 前提 | 来源 |
| --- | --- |
| 状态是通用的 11 种，和花无关 | `clients/apple/Sources/HimawariDesign/Avatar/` 里的 `AvatarMood` |
| 每种步骤登记成一对“东西.动作”，蜜蜂送东西和造型无关 | `packages/gateway-contracts/src/process-step.ts` 的 `PROCESS_STEPS` |
| 提示词原来写死“你是 Himawari（向日葵）” | 定方案时 `packages/prompt-catalog/src/chat.ts` 第 5 行，第三步已去掉 |
| 产品文档原来写着这一版不做“生成图片的模型” | [PRD v0.4](../prd-v0.4.md#excluded)。同意本方案就是改这一条，只用在形象上；2027-01-01 已随本方案改掉 |
| 苹果对会生成内容的 App 有四条硬要求 | [审核指南 1.2](https://developer.apple.com/app-store/review/guidelines/)：“A method for filtering objectionable material”“A mechanism to report offensive content and timely responses”“The ability to block abusive users”“Published contact information” |
| 把照片发给别家的 AI 要先说清并得到同意 | 同上 5.1.2：“clearly disclose where personal data will be shared with third parties, including with third-party AI, and obtain explicit permission before doing so” |
| Meta 的画图模型 `muse-image-2.0` 每张 0.01 美元，没画出来的不收 | [Meta 价目页](https://dev.meta.ai/docs/pricing-rate-limits)（不收费那句写在上一代 Muse Image 1 下面） |
| 苹果自带的画图接口 ImageCreator 在系统 27 停用 | [苹果文档](https://developer.apple.com/documentation/imageplayground/imagecreator)的可用版本写到 27.0.0 为止 |
| 自动绑骨只适合四肢清楚的人形和四足动物 | [Meshy 文档](https://docs.meshy.ai/en/api/rigging) |
| iPhone 自带把主体从照片里抠出来的本事 | [苹果文档](https://developer.apple.com/documentation/vision/generateforegroundinstancemaskrequest)：“generates an instance mask of noticeable objects to separate from the background”，iOS 18 起；我们最低 iOS 26（`clients/apple/Package.swift`） |
| Himawari 自己想到的事，由主对话判断值不值得说，不设每天几件的上限 | [ADR 0341](0341-himawari-reviews-your-whole-situation-on-times-she-sets-herself.md#decision) 和 [ADR 0379](0379-himawari-prepares-its-own-ideas-in-the-background-and-stays-quiet-when-nothing-matters.md) 决定 4、7 |
| App 图标只能换成事先打包好的 | 未核实：苹果文档正文没抓到。编码前再查 |

<a id="first-principles"></a>

## 从头想一遍

人要自己的形象，是要“这是我的那一个”。所以第一条是像他要的，第二条是一眼看出它在听、在想、在干活，第三条才是能不能转着看。

- **头几秒**：新用户还不认识它，不该先考他审美。默认已经选好，点一下就走；想做自己的再往里走。
- **以后**：想换的那一刻，眼睛正看着它，所以铅笔挂在它自己身上。
- **多数人说不出想要什么样**。挑和说都要先想好，拍不用想：喜欢的东西就在手边，而且是世上只有一件的那一件。
- **它记得你的事**，所以它也能先想，你只要说行不行。
- **说得出的时候，用说的最快**，而聊天框本来就是说话的地方，所以不另造一个输入的地方。
- **话里没说清的，要看了才知道**：“一只橘猫”有无数种画法，给四张挑比猜一张再返工省事；“戴副眼镜”和眼前这只杯子只有一种意思，给一张就够。
- **画面只有 67 到 100 点大**：这个大小下，脸和手势看得清，背面没人看。

<a id="samples"></a>

## 四种做法的实测

2027-01-01 做的小样，全部在云端跑，真 iPhone 没验。共画图 91 次，花约 0.91 美元，用的是 Vercel 账号里剩的余额；生产不走 Vercel（[ADR 0403](0403-judgments-leave-vercel-and-use-the-claude-plan.md)）。

| | 挑零件拼、骨架换皮 | 图片变 3D 模型 | 画 11 张图 |
| --- | --- | --- | --- |
| 怎么试的 | 改现在的花：换颜色、耳朵、身体、眼镜、围巾，出了 4 个 | 开源的 TripoSR（2024 年的老模型）在 4 核电脑上跑；更新的几个免费试用额度当天用完，没跑成 | `muse-image-2.0`，5 个角色各 11 张 |
| 好不好看 | 谁都是同一张脸 | 表面糊 | 最好 |
| 脸和手会动吗 | 会，最顺 | 不会，是一整块 | 会，一张换一张；看不到背面 |
| 多久 | 当场 | 12 秒出模型，不算绑骨 | 四张一起出来要 5 到 11 秒，其余 10 张同时画，最慢的 9.5 秒 |
| 一个多少钱 | 0 | Meshy 公布价：模型 20 积分、绑骨 5 积分，每个动作 3 积分 | 拍出来的 0.11 美元，打字做的 0.14 美元，换一身打扮 0.11 美元 |
| 多大 | 约 5 万个三角形，不占下载 | 1.4 MB，约 7 万个三角形 | 0.2 到 0.45 MB |
| 成功率 | 4 个都画出来 | 1 个，能认出来 | 91 次都出了图；白狐狸画在白底上，好几张抠图抠掉了手，换蓝底重画后 11 张都好 |

又试了“活过来”：一只缺了口的杯子画了 5 张，缺口和花纹都留着，长出了眼睛和手；一张蜡笔画的恐龙画了 1 张。杯子又先抠掉背景再画了 1 张，一样好。抠图用的是电脑上的开源模型，不是 iPhone 自带的。源照片也是生成的。

同一只杯子又比了三家：FLUX 3 Klein 每张 0.009 美元，表情呆；Seedream 5.5 每张 0.043 美元，好看，换表情也稳，但要 19 秒；FLUX 3.1 标价 0.03 美元，没限定尺寸，实际扣了 0.28 美元。所以先用 Meta，调用时必须写死图片尺寸。GPT Image 没试：不按用量付费调用 OpenAI。连同这几张，累计花约 1.29 美元。

图生视频也想试，代理不放行那个接口，没试成。

<a id="decisions"></a>

## 决定

**做法**

1. **一个样子是 11 张同机位的半身图**：平时、眨眼、说话两张、想、接东西、听、有事问你、办完了、没办成、连不上。先画“平时”，用户点“就它”以后，再以它为底图同时画其余 10 张。
2. **向日葵不动，还是现在的 3D 花。** 其他样子在同一个场景里换成一张会换表情的立体纸片：身体的摇晃、呼吸、压扁弹起用现在同一套弹簧；蜜蜂和它叼来的 34 样东西仍是 3D，落到“接东西”那张图的手里。状态、步骤、90 对“东西.动作”都不改。
3. **画在和主体反差大的纯色底上，再抠图。** 程序核对 11 张的主体位置和大小一致、没有抠破；不合格的那张自动重画一次，还不行就用“平时”那张代替，不显示坏图。
4. **做好的图存在自己这里，以后换画图的模型也不动旧的。** 画图走可换的接口，地址、钥匙、型号都在配置里；先直接接 Meta 的 `muse-image-2.0`。

**在哪里用**

5. **第一次打开：一屏，默认已选向日葵，点一下就走。** 现成的有向日葵和另外几个事先画好的，由服务器给清单，加新的不用发版。第二个按钮是“拍一样东西，让它活过来”。
6. **拍一下，它活过来，这是主打。** 打开相机对准一样东西，按快门；东西在照片里原来的位置长出眼睛、嘴和手，打个招呼，点“就它”才换，不喜欢换一样再拍。也能从相册选。颜色、花纹、磨损照原样留着。只画一张。
7. **以后换：总页上它的右下角挂一支铅笔。** 点开是半屏，横着排现成的和做过的，点一下就换；下面两个按钮：“拍一样东西，让它活过来”和“说一句，换个新的”，后一个进聊天，输入框先填好“把样子换成”。平时在聊天里直接说也一样。入口登记在总页头像上，回答“它长什么样”；不做单独的捏脸页，设置里不放第二个。
   - 候选图出现在聊天里：从头做的四张，只改打扮的一张，属于哪一种由模型判断。点哪张，顶上的头像就先变成哪张，并写明“先试试，还没换”；点“就它”或者说一声才算换，离开就还是原来的。
   - 点了以后才画其余 10 张，没补齐的先用“平时”。每次修改都以定下来的那张为底图；做过的都留着，能删。
8. **它自己备一身来问你。** 走现有的主动那一套，由主对话判断值不值得说，不另设定时。
   - 要有一件具体的事当由头，例如出门、下雨、过节；同一件事只问一次。画好一张附在话里，只有“换上”和“不用”两个按钮。
   - 只加穿戴和手里的东西，不换掉用户选的样子。换上时说好到哪天，到了自己换回来，不再来问。
   - 健康、家事、钱这些私事不拿来做打扮。发给画图公司的只有长相描述，不带行程、地名、人名。
   - 说了“不用”就记进提案记录，以后少提。
9. **跟着变的**：聊天顶部、Himawari 页、空聊天页、锁屏、灵动岛、Mac 菜单栏，和登录以后的启动画面。**不变的**：桌面图标、登录页，那是产品的标志。
10. **提示词不再写死“向日葵”。** 换成一句由画图时那句话得来的长相描述，和 Soul 一样放在系统提示末尾，改了附在最后一条消息，不打断缓存。挂断判断里的称呼也照当前样子来。
11. **只管样子。** 性格归 [Soul](0417-himawari-has-a-soul-you-can-read-edit-and-roll-back.md)，声音归语音设置，名字这一版不改。换样子不改性格。

**不做什么，照片去哪**

12. **照片里有人脸就不发出去。** 在手机上用系统自带的人脸检测先查，查到就说明原因，请他用一句话描述。这样不会有明星、别人或未成年人的照片。宠物、玩具、自己画的画都可以。
13. **不画别人的角色、色情、血腥。** 要求先由模型判断，画出来的图再由能看图的模型看一遍；不用词表。拒绝时说清原因，给一个相近的原创主意。
14. **只发那一样东西，不发背景。** 手机先把它从照片里抠出来，再查有没有人脸。第一次用照片时问一次，写明发给哪家公司；原照片画完就从我们这边删掉。
15. **每张图都能“告诉我们有问题”**，删掉就真删。样子跟着账号存在自己的库和文件里，进备份、进导出，删账号一起删。
16. **每次画图的花费记进现有的花费页。**

**顺序和验收**

17. 分四步：先让形象能换（现成的几个，11 张图进场景，写死的地方全改）；再做拍一下活过来；再做聊天里说一句来改、举报和长相进提示词；最后做它自己来问。每一步在模拟器截深浅两色。反向验收：没换过的用户看到的和现在一模一样；没点“就它”就离开的还是原来的样子；有人脸的照片和别人的角色不会开始画；没有由头的日子、看病这样的私事，它不来问换打扮。

<a id="implementation"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 没做 | 做了一半：先画“平时”，点“就它”才画其余 10 张，`test/integration/made-looks.test.ts`「draws one picture, changes nothing until it is chosen, then draws the other ten」；代码已有，生产还没装画图公司的钥匙、没打开，真画一次走通后再改成已做；由编码线程做 | 2027-01-31 |
| 2 | 已做 | `clients/apple/Tests/HimawariChatTests/AvatarPaperTests.swift`「wearingALookHidesTheFlowerKeepsTheBeeAndComesBack」；`clients/apple/Tests/HimawariChatTests/AvatarPaperTests.swift`「someoneWhoChangedNothingSeesTheSameFlower」；`clients/apple/Tests/HimawariChatTests/AvatarPaperTests.swift`「theHandsOpenOnlyWhileTheBeeHasLetGoOfTheThing」 | |
| 3 | 没做 | 做了一半：纯色底上画再抠图、程序核对、画坏了重画一次，`packages/platform-node/test/look-cutting.unit.test.ts`「refuses a backdrop that is not flat, an empty picture, a full one and a moved body」、`test/integration/made-looks.test.ts`「redraws a mood that came out wrong once, and shows the calm picture when it fails again」；代码已有，生产还没装画图公司的钥匙、没打开，真画一次走通后再改成已做；由编码线程做 | 2027-01-31 |
| 4 | 没做 | 做了一半：图存在自己这里，地址、钥匙、型号都在配置里，没配就不显示入口，`test/integration/made-looks.test.ts`「offers nothing to make when no maker is set up」；代码已有，生产还没装画图公司的钥匙、没打开，真画一次走通后再改成已做；由编码线程做 | 2027-01-31 |
| 5 | 没做 | 做了一半：第一次打开一屏，默认向日葵，清单由服务器给，`clients/apple/App/UITests/LooksTests.swift`「testTheFirstLookPageStartsWithTheSunflowerAndOneTapOpensTheChat」、`test/integration/owner-looks.test.ts`「does not introduce itself to someone who has already talked to it」；“拍一样东西”的按钮，`clients/apple/App/UITests/LooksTests.swift`「testSomeoneNewCanStartWithAPhoto」；代码已有，生产还没装画图公司的钥匙、没打开，真画一次走通后再改成已做；由编码线程做 | 2027-01-31 |
| 6 | 没做 | 做了一半：`clients/apple/App/UITests/LooksTests.swift`「testAMugComesAliveAndOnlyKeepingItChangesTheLook」；相册里有好几样东西时点一下选，`clients/apple/Tests/HimawariCoreTests/LookStudioTests.swift`「aPhotoFromTheAlbumWaitsForTheRightThing」；代码已有，生产还没装画图公司的钥匙、没打开，真画一次走通后再改成已做；由编码线程做 | 2027-01-31 |
| 7 | 没做 | 做了一半：铅笔和半屏，点一下就换，`clients/apple/App/UITests/LooksTests.swift`「testThePencilOpensTheLooksAndOneTapChangesIt」、`clients/apple/App/UITests/EndToEndTests.swift`「testChoosingALookReachesTheServerAndStaysAfterTheAppStartsAgain」；聊天里说一句、四张候选在第三步；由编码线程做 | 2027-01-31 |
| 8 | 没做 | 它自己备一身来问；第四步；由编码线程做 | 2027-01-31 |
| 9 | 已做 | `clients/apple/Tests/HimawariCoreTests/LooksTests.swift`「choosingShowsItAtOnceAndKeepsItWithoutTheServer」；`clients/apple/Tests/HimawariCoreTests/LooksTests.swift`「aChangeOnAnotherDeviceArrives」；`clients/apple/App/UITests/EndToEndTests.swift`「testChoosingALookReachesTheServerAndStaysAfterTheAppStartsAgain」 | |
| 10 | 没做 | 做了一半：现成的样子已写进系统提示末尾，换了就在最新一条消息里附一次，`packages/runtime-pi/test/prompt-prefix.compat.test.ts`「keeps the look near the end, before the Soul, and attaches each new look once」、`test/integration/owner-looks.test.ts`「knows what it looks like now, also as something the owner made, and is the sunflower again when that is gone」；自己做的样子还没有长相描述，随聊天里说一句就改一起做；挂断判断的称呼要重新考试，等 2027-01-24 考试额度恢复；由编码线程做 | 2027-01-31 |
| 11 | 没做 | 只管样子，不碰性格、声音、名字；各步都守；由编码线程做 | 2027-01-31 |
| 12 | 没做 | 做了一半：`clients/apple/Tests/HimawariCoreTests/SystemLookFinderTests.swift`「aPhotoWithAFaceStopsBeforeAnythingIsCut」、`clients/apple/App/UITests/LooksTests.swift`「testAPhotoWithAFaceIsNotSentAndSaysWhy」；代码已有，生产还没装画图公司的钥匙、没打开，真画一次走通后再改成已做；由编码线程做 | 2027-01-31 |
| 13 | 没做 | 做了一半：画前画后各看一遍，`test/integration/made-looks.test.ts`「does not draw what may not be used, and says why」、「looks at the drawing too, and keeps nothing when it turns out wrong twice」；模型判得准不准还没试；代码已有，生产还没装画图公司的钥匙、没打开，真画一次走通后再改成已做；由编码线程做 | 2027-01-31 |
| 14 | 没做 | 做了一半：`clients/apple/Tests/HimawariCoreTests/SystemLookFinderTests.swift`「onlyTheMugLeavesTheDeskAndItsPlaceIsKnown」、`clients/apple/Tests/HimawariCoreTests/LookStudioTests.swift`「nothingIsSentBeforeTheFirstYesAndItIsAskedOnce」；代码已有，生产还没装画图公司的钥匙、没打开，真画一次走通后再改成已做；由编码线程做 | 2027-01-31 |
| 15 | 没做 | 做了一半：真删，`test/integration/made-looks.test.ts`「really deletes a look with every picture of it and goes back to the sunflower」；随备份和导出；“告诉我们有问题”在第三步；代码已有，生产还没装画图公司的钥匙、没打开，真画一次走通后再改成已做；由编码线程做 | 2027-01-31 |
| 16 | 没做 | 做了一半：每次画图记花费，到每月上限就停，`test/integration/made-looks.test.ts`「stops at the month's money and refuses what is not a picture」；代码已有，生产还没装画图公司的钥匙、没打开，真画一次走通后再改成已做；由编码线程做 | 2027-01-31 |
| 17 | 没做 | 第一步（现成的能换）已做，反向验收：没换过的人看到的和以前一样，`clients/apple/Tests/HimawariCoreTests/LooksTests.swift`「nothingChangesForSomeoneWhoNeverChose」；后三步由编码线程照顺序开 PR | 2027-01-31 |

<a id="hard-coded"></a>

## 现在写死成向日葵的地方

| 哪里 | 代码 | 换成别人的样子会怎样 |
| --- | --- | --- |
| 聊天顶部、总页、启动 | `GlassAvatar`，在 `ChatPuck.swift`、`HerPortrait.swift`、`RootView.swift` | 只会画花 |
| 锁屏、灵动岛 | `SunflowerMark`，在 `HimawariListenUI` 各文件 | 聊天里是小猫，锁屏还是花 |
| Mac 菜单栏、设置页 | `MenuBarController.swift`、`MacComponents.swift`、`MacChromeGuide.swift` | 同上 |
| 空聊天页 | `ChatPuck.swift` | 同上 |
| 登录、启动封面、App 图标 | `SignInView.swift`、`LaunchCover.swift`、`App/Brand.xcassets` | 产品标志，不跟着变 |
| 它怎么说自己 | `packages/prompt-catalog/src/chat.ts`、`runtime.ts` | 长得像小猫，却说自己是向日葵 |

动作里只有花瓣和茎的几项是花专用的，换成纸片后不用。

<a id="costs"></a>

## 代价和没核实的

- 生成的样子不能转过去看背面；眼睛不会跟着手指转；说话时嘴只有闭、半开、全开三档。
- 要 Andy 开一个 Meta 接口的钥匙。不挡第一步。
- 它自己来问，问一次先花约 0.01 美元，用户说不用就白花了。
- 四张候选里有三张用不上，每做一个新样子多花 0.03 美元。
- 未核实：iPhone 自带抠图抠得干不干净；真 iPhone 的流畅和耗电；Meta 把照片留多久、自己拦哪些内容（文档里没写，第二步开工前查清，写进同意那一屏）；灵动岛对图片大小的限制；生产上能看图的模型可不可靠。

<a id="rejected"></a>

## 放弃的做法

- **单独的“样子”页，里面自己带一个输入框**（上一版）：和聊天框做的是同一件事，多一个地方要学，所以照 Muse 并进聊天。
- **只给一张，不满意再画**（上一版）：每次都要等一轮，四张一起画等的时间差不多。
- **跟着天气每天换装**：天天变就不像同一个它，也天天花钱。
- **养大、升级、解锁**：要用户去“玩”它才有好看的，是多余的事。
- **只给零件挑**：选项是写死的，加多少都不够，脸还是一张。
- **图片变 3D 模型再绑骨**：脸不会动，自动绑骨又只认人形和四足，茶壶、云朵、机器人都不行。等它能出会动的脸，再把图换成模型，别处不用改。
- **每个状态生成一段视频**：包更大，状态之间接不上，也没有试成。
- **用苹果自带的画图接口**：不花钱，但系统 27 起停用。

<a id="many-people"></a>

## 靠“多人上架”的地方

- 每人能画多少张、谁出钱：要有每人的额度才能定，现在只有一个用户，只记账不设上限。
- 举报之后谁来看、怎么拉黑、联系方式写哪：苹果要求，随上架一起做。
- 样子存在每人自己的库里，照每人一个库的方案走。
- 两个人的形象合成一个：要先有很多用户。
- 名字能不能改：喊名字叫醒要跟着换，商店里的产品名和每个人给它起的名字要一起想。
