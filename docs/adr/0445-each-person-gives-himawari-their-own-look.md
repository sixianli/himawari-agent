---
status: active
document_type: adr
decision_status: proposed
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

**同不同意让每个人用一句话或一张照片给 Himawari 做自己的样子：先画一张，再画它的 10 个表情动作，轮着换就活了。向日葵还是默认。**

可点原型和实拍对比：<https://claude.ai/artifact/YFF4ZK2KLh2TmPWbrqXNNQ>。这份方案只管“样子”；“上架给很多人用”是另一件事，[最后一节](#many-people)列出这里靠它的地方。

- [两个问题的回答](#answers)
- [前提](#premises)
- [从头想一遍](#first-principles)
- [四种做法的实测](#samples)
- [决定](#decisions)
- [现在写死成向日葵的地方](#hard-coded)
- [代价和没核实的](#costs)
- [放弃的做法](#rejected)
- [靠“多人上架”的地方](#many-people)

<a id="answers"></a>

## 两个问题的回答

**别家怎么做，用户看到什么。** ChatGPT 和 Claude 的聊天里没有形象，没有可照搬的。最接近的是这几家：

- Meta 的 Muse：点聊天顶部的形象，或在聊天里直接说；先看候选图，说“确认”才换，随时能换回默认（[用户实测记录](https://note.com/yutanarikawa/n/nb974da8114c7?hl=en)；Meta 自己的帮助页正文抓不全）。同一篇提到全身像缩成小图标后看不清，所以我们一律画半身。
- OpenAI Codex 的宠物：在设置里选内置的或自己做的（[官方文档](https://developers.openai.com/codex/app/settings)）。
- 苹果 Memoji：挑肤色、发型、眼睛这些零件（[官方说明](https://support.apple.com/en-us/111115)）。
- Bitmoji 在 2023 年把所有人的形象改成 3D，用户反对，2025 年 11 月又把 2D 加了回来（[报道](https://9to5mac.com/2025/11/11/snapchat-reintroduces-2d-avatars-after-users-rejected-3d-ones/)）。教训：不擅自改别人的形象。
- Ready Player Me 被收购后 2026 年 1 月 31 日停服（[报道](https://techcrunch.com/2025/12/19/netflix-acquires-gaming-avatar-maker-ready-player-me/)）。教训：做好的样子要存在自己这里，画图的公司没了也照样能用。

**根因还是表面。** 根因是“它现在是什么状态、在做什么”和“它长什么样”只分开了一半：状态和步骤已经是通用的词，画的时候却只会画一朵花，提示词里也写死了“向日葵”。多做几个现成形象是表面修补，第五个人要的还是没有。

<a id="premises"></a>

## 前提

| 前提 | 来源 |
| --- | --- |
| 状态是通用的 11 种，和花无关 | `clients/apple/Sources/HimawariDesign/Avatar/` 里的 `AvatarMood` |
| 每种步骤登记成一对“东西.动作”，蜜蜂送东西和造型无关 | `packages/gateway-contracts/src/process-step.ts` 的 `PROCESS_STEPS` |
| 提示词写死“你是 Himawari（向日葵）” | `packages/prompt-catalog/src/chat.ts` 第 5 行 |
| 产品文档写着这一版不做“生成图片的模型” | [PRD v0.4](../prd-v0.4.md#excluded)。同意本方案就是改这一条，只用在形象上 |
| 苹果对会生成内容的 App 有四条硬要求 | [审核指南 1.2](https://developer.apple.com/app-store/review/guidelines/)：“A method for filtering objectionable material”“A mechanism to report offensive content and timely responses”“The ability to block abusive users”“Published contact information” |
| 把照片发给别家的 AI 要先说清并得到同意 | 同上 5.1.2：“clearly disclose where personal data will be shared with third parties, including with third-party AI, and obtain explicit permission before doing so” |
| Meta 的画图模型 `muse-image-2.0` 每张 0.01 美元，没画出来的不收 | [Meta 价目页](https://dev.meta.ai/docs/pricing-rate-limits)（不收费那句写在上一代 Muse Image 1 下面） |
| 苹果自带的画图接口 ImageCreator 在系统 27 停用 | [苹果文档](https://developer.apple.com/documentation/imageplayground/imagecreator)的可用版本写到 27.0.0 为止 |
| 自动绑骨只适合四肢清楚的人形和四足动物 | [Meshy 文档](https://docs.meshy.ai/en/api/rigging) |
| App 图标只能换成事先打包好的 | 未核实：苹果文档正文没抓到。编码前再查 |

<a id="first-principles"></a>

## 从头想一遍

人要自己的形象，是要“这是我的那一个”。所以第一条是像他要的，第二条是一眼看出它在听、在想、在干活，第三条才是能不能转着看。

- **头几秒**：新用户还不认识它，不该先考他审美。默认已经选好，点一下就走；想做自己的再往里走。
- **以后**：想换的那一刻，眼睛正看着它，所以入口就是它自己。
- **画面只有 67 到 100 点大**：这个大小下，脸和手势看得清，背面没人看。

<a id="samples"></a>

## 四种做法的实测

2027-01-01 做的小样，全部在云端跑，真 iPhone 没验。共画图 75 次，花约 0.75 美元，用的是 Vercel 账号里剩的余额；生产不走 Vercel（[ADR 0403](0403-judgments-leave-vercel-and-use-the-claude-plan.md)）。

| | 挑零件拼、骨架换皮 | 图片变 3D 模型 | 画 11 张图 |
| --- | --- | --- | --- |
| 怎么试的 | 改现在的花：换颜色、耳朵、身体、眼镜、围巾，出了 4 个 | 开源的 TripoSR（2024 年的老模型）在 4 核电脑上跑；更新的几个免费试用额度当天用完，没跑成 | `muse-image-2.0`，5 个角色各 11 张 |
| 好不好看 | 谁都是同一张脸 | 表面糊 | 最好 |
| 脸和手会动吗 | 会，最顺 | 不会，是一整块 | 会，一张换一张；看不到背面 |
| 多久 | 当场 | 12 秒出模型，不算绑骨 | 第一张约 6 秒，其余 10 张同时画，最慢的 9.5 秒 |
| 一个多少钱 | 0 | Meshy 公布价：模型 20 积分、绑骨 5 积分，每个动作 3 积分 | 0.11 美元 |
| 多大 | 约 5 万个三角形，不占下载 | 1.4 MB，约 7 万个三角形 | 0.2 到 0.45 MB |
| 成功率 | 4 个都画出来 | 1 个，能认出来 | 75 次都出了图；白狐狸画在白底上，好几张抠图抠掉了手，换蓝底重画后 11 张都好 |

图生视频也想试，代理不放行那个接口，没试成。

<a id="decisions"></a>

## 决定

**做法**

1. **一个样子是 11 张同机位的半身图**：平时、眨眼、说话两张、想、接东西、听、有事问你、办完了、没办成、连不上。先画“平时”，用户点头后，再以它为底图同时画其余 10 张。
2. **向日葵不动，还是现在的 3D 花。** 其他样子在同一个场景里换成一张会换表情的立体纸片：身体的摇晃、呼吸、压扁弹起用现在同一套弹簧；蜜蜂和它叼来的 34 样东西仍是 3D，落到“接东西”那张图的手里。状态、步骤、90 对“东西.动作”都不改。
3. **画在和主体反差大的纯色底上，再抠图。** 程序核对 11 张的主体位置和大小一致、没有抠破；不合格的那张自动重画一次，还不行就用“平时”那张代替，不显示坏图。
4. **做好的图存在自己这里，以后换画图的模型也不动旧的。** 画图走可换的接口，地址、钥匙、型号都在配置里；先直接接 Meta 的 `muse-image-2.0`。

**在哪里用**

5. **第一次打开：一屏，默认已选向日葵，点一下就走。** 现成的有向日葵和另外几个事先画好的，由服务器给清单，加新的不用发版。“做一个自己的”在第二个按钮。
6. **以后换：点头像进 Himawari 页，再点它自己或“换样子”。** 入口登记在总页头像上，回答“它长什么样”；设置里不再放第二个。聊天里说一句也能改，改完说一声，不喜欢能换回去。
7. **先给看一张，点了才换；换上立刻能用**，其余表情在后台补齐，没补齐的先用“平时”。不喜欢就再画一张，或者说一句怎么改。做过的都留着，能删。
8. **跟着变的**：聊天顶部、Himawari 页、空聊天页、锁屏、灵动岛、Mac 菜单栏，和登录以后的启动画面。**不变的**：桌面图标、登录页，那是产品的标志。
9. **提示词不再写死“向日葵”。** 换成一句由画图时那句话得来的长相描述，和 Soul 一样放在系统提示末尾，改了附在最后一条消息，不打断缓存。挂断判断里的称呼也照当前样子来。
10. **只管样子。** 性格归 [Soul](0417-himawari-has-a-soul-you-can-read-edit-and-roll-back.md)，声音归语音设置，名字这一版不改。换样子不改性格。

**不做什么，照片去哪**

11. **照片里有人脸就不发出去。** 在手机上用系统自带的人脸检测先查，查到就说明原因，请他用一句话描述。这样不会有明星、别人或未成年人的照片。宠物、玩具、自己画的画都可以。
12. **不画别人的角色、色情、血腥。** 要求先由模型判断，画出来的图再由能看图的模型看一遍；不用词表。拒绝时说清原因，给一个相近的原创主意。
13. **第一次用照片时问一次**，写明发给哪家公司；原照片画完就从我们这边删掉。
14. **每张图都能“告诉我们有问题”**，删掉就真删。样子跟着账号存在自己的库和文件里，进备份、进导出，删账号一起删。
15. **每次画图的花费记进现有的花费页。**

**顺序和验收**

16. 分三步：先让形象能换（现成的几个，11 张图进场景，写死的地方全改）；再做一句话和照片；最后做聊天里改、举报和长相进提示词。每一步在模拟器截深浅两色，反向验收是：没换过的用户看到的和现在一模一样，有人脸的照片和别人的角色不会开始画。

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
- 未核实：真 iPhone 的流畅和耗电；Meta 把照片留多久、自己拦哪些内容（文档里没写，第二步开工前查清，写进同意那一屏）；灵动岛对图片大小的限制；生产上能看图的模型可不可靠。

<a id="rejected"></a>

## 放弃的做法

- **只给零件挑**：选项是写死的，加多少都不够，脸还是一张。
- **图片变 3D 模型再绑骨**：脸不会动，自动绑骨又只认人形和四足，茶壶、云朵、机器人都不行。等它能出会动的脸，再把图换成模型，别处不用改。
- **每个状态生成一段视频**：包更大，状态之间接不上，也没有试成。
- **用苹果自带的画图接口**：不花钱，但系统 27 起停用。

<a id="many-people"></a>

## 靠“多人上架”的地方

- 每人能画多少张、谁出钱：要有每人的额度才能定，现在只有一个用户，只记账不设上限。
- 举报之后谁来看、怎么拉黑、联系方式写哪：苹果要求，随上架一起做。
- 样子存在每人自己的库里，照每人一个库的方案走。
- 名字能不能改：商店里的产品名和每个人给它起的名字要一起想。
