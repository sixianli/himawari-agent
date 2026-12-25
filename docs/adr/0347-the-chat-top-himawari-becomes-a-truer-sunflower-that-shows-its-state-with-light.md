---
status: active
document_type: adr
decision_status: accepted
approved_version: "6fe40306dbee"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrTXbP9eJvL56w2e6Aq6z8bL"
approved_at: "2026-12-17T12:43:02Z"
approved_choice: "可以，同意这一版原型"
supersedes: ""
superseded_by: ""
amends: "docs/adr/0328-the-chat-top-shows-a-3d-himawari-that-moves-with-what-it-is-doing.md"
date: "2026-12-17"
covers: "clients/apple/Sources/HimawariDesign/Avatar/**, clients/apple/Tests/HimawariChatTests/AvatarTests.swift, docs/assets/apple-clients/2026-11-25-v4/tokens.json"
verified_at: 5ac1c5c5c1182c3b6183e9fd261b0fdd12b566d4
implementation: implemented
---

# ADR 0347：聊天顶部的 Himawari 改成更像向日葵、小圆放大、用光和白色小图标表达状态

<a id="contents"></a>

## 阅读导航

- [两个问题的回答](#answers)
- [前提](#premises)
- [背景](#context)
- [同意之后改掉的一处：在办事换成小蜜蜂](#working-is-a-bee)
- [决定](#decision)
- [实现对照](#implementation-map)
- [放弃的做法](#options)
- [后果](#consequences)

本文的“小圆”是聊天页顶部的毛玻璃圆钮（现在默认字号下 67 点），里面是 [ADR 0328](0328-the-chat-top-shows-a-3d-himawari-that-moves-with-what-it-is-doing.md) 定的 3D 向日葵形象。“花盘”是脸外那一圈深棕色的种子。“花粉”是身后飘的小金色光点。“小图标”是小圆右上角表示状态的白色图形。“点”是苹果界面的长度单位，不是屏幕像素。“阻尼比”是弹簧减速力和“刚好不回弹”所需减速力的比值，小于 1 就会冲过头再弹回来。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。** ChatGPT 和 Claude 的 App 都没有拟人角色：打字时没有形象，语音时是一团会动的光。做了角色的产品在设备上实时画、按状态变表情，例如多邻国的角色按说话的口型实时动嘴（<https://blog.duolingo.com/world-character-visemes>）。皮克斯这类 3D 动画角色的眼睛是一颗有虹膜、瞳孔和反光的眼球；皮克斯介绍《头脑特工队 2》角色绑定时，专门讲了大眼睛的视线和上下眼皮怎么控制（<https://graphics.pixar.com/library/InsideOut2Rig/paper.pdf>）。本 ADR 沿用 0328 的实时 3D，只改形象本身和表达状态的方式。

**根因还是表面修补。** Andy 嫌“一抖一抖”，根因在代码里：`clients/apple/Sources/HimawariDesign/Avatar/AvatarMotion.swift` 的表情和姿势弹簧阻尼比大多在 0.4～0.7，换状态时冲过头再弹回来；另外“在准备”写死了每秒跳一下（同一文件里 `sin(t * 6.2) > 0.96` 那一行），空闲的小动作和“做完了”也带定时小跳。本 ADR 把弹簧改到刚好不回弹、删掉定时小跳，不是只把幅度调小。其余各条是对着 Andy 逐条指出的问题改的。

<a id="premises"></a>

## 前提

- 现在的形象和动作：0328 [决定](0328-the-chat-top-shows-a-3d-himawari-that-moves-with-what-it-is-doing.md#decision)第 1 条“奶油色釉面圆脸、两圈金色釉面花瓣、立体眼珠”，第 3 条“除‘做完了’的星星和各状态的小符号外，不加别的装饰；任何状态都不变灰”。
- 弹簧参数：`clients/apple/Sources/HimawariDesign/Avatar/AvatarMotion.swift` 第 136 行起，例如 `open = AvatarSpring(0, 260, 18)`（阻尼比 18 ÷ (2×√260) ≈ 0.56）。
- 小符号和星星的画法：`clients/apple/Sources/HimawariDesign/Avatar/AvatarPainter.swift` 的 `symbol(for:time:moodTime:side:)` 和 `star(side:)`。
- 测试里和符号、星星有关的断言：`clients/apple/Tests/HimawariChatTests/AvatarTests.swift` 第 50、57、62、64 行。
- 小圆大小、不变灰：`docs/ui-ux-design-guide.md` 第 79、90 行；第 90 行原话“默认字号下直径 67 点，跟着系统字号变大、最大 100 点”。
- 小圆大小的数值：`docs/assets/apple-clients/2026-11-25-v4/tokens.json` 的 `puck` 一组，`"size": 67`、`"largestSize": 100`、`"mark": 55`；生成 `clients/apple/Sources/HimawariDesign/Generated/DesignTokens.swift` 的 `puckSize`、`puckLargestSize`、`puckMark`。`clients/apple/Sources/HimawariDesign/PuckSide.swift` 按系统字号放大、封顶到 `puckLargestSize`；聊天页让出顶部高度（`clients/apple/Sources/HimawariChat/ChatView.swift`）和开屏动画（`clients/apple/Sources/HimawariShell/LaunchCover.swift`）都按这个边长算，不写死。

<a id="context"></a>

## 背景

2026-12-17 17:21 JST Andy 说现在的形象“不够可爱、不够灵动、不够真实”，想要像“皮克斯动画里的人物”。另画的新造型两轮都被否（17:47“你就在现有的这一个的基础上进行优化修改吧”），之后在同一份原型上改了四轮（<https://claude.ai/artifact/4njYY9EfRXVatgWWryazWY>，左边是现在 App 里的样子，右边是改后）。20:36 Andy 定了最后几个选项：动效“不用图标，用光和花粉”，眼睛保持现在的珠子样式，眼珠用暖棕，脸外那一圈保持现在的厚度。20:55 Andy 改主意：小圆在手机上很小，只靠表情看不出是哪个状态，要在这一版上加回小图标，要求贴合状态的意思、尽量灵动、不要花哨的颜色，白色就好。20:58 又要求小圆和形象放大 30%。21:29～21:30 Andy 看了图标：“在听你”像 Wi-Fi，“在准备”的三个点看不懂，“在办事”的清单要换，铅笔要画得更像，“等你同意”不该是勾；这几个已按下面第 2 条换掉。

<a id="working-is-a-bee"></a>

## 同意之后改掉的一处：在办事换成小蜜蜂

2026-12-25 又定了新造型和每个步骤各自的动效：下面[决定](#decision)第 1 条的样子，和这一节的四种东西，由 [ADR 0413](0413-every-step-has-its-own-motion-and-the-sunflower-gets-a-new-face.md) 取代；它做进 App 之前，App 里还是本文写的样子。

[决定](#decision)第 2 条里“在办事”那一项已经不算数，其余各项照旧。2026-12-22 Andy 嫌锤子丑，15:29 JST 看过第 5 版原型（<https://claude.ai/artifact/QEry8CqvirLkfkMQs6c1Qb>，版本 `1797920860-b94c`）后选了“就这版，素底”（确认卡 cmsg_01EE1hey9cboYNfwFnBv5dgrG8w6iTobw44nAWcYk36haE）。下面的“决定”一节保留他 2026-12-17 同意时的原文，因为那一节的版本号绑着那次同意；现在“在办事”是这样：

- 右上角没有图标，花瓣不起波浪，也没有沿外圈跑的亮光；身后的光调暗，花缩小一点，给蜜蜂让出地方。
- 一只小蜜蜂从花背后叼着东西飞出来，抛给花；下面的花瓣托住，花低头看，收下后笑，蜜蜂坐到花瓣上跟着蹦，再飞回花背后。一圈 7.4 秒，动作在 `clients/apple/Sources/HimawariDesign/Avatar/AvatarErrand.swift`，模型在 `clients/apple/Sources/HimawariDesign/Avatar/AvatarCourier.swift`。
- 叼什么由当时真在用的工具定，不看模型写的那句话和它挑的图标：搜网页、打开网页、用浏览器是地球，读邮件是信封，写或改文件是纸，其他都是花粉球（`clients/apple/Sources/HimawariChat/ChatPuck.swift` 的 `AvatarCargo`）。换了工具，蜜蜂飞下一趟时才换，不在半空变。`test/tooling/apple-avatar-cargo.test.ts` 拿它和服务器的工具表对，新工具忘了配就报红。
- 动作只说明在用哪类工具，不表示做到几成。
- 减弱动态效果时停在蜜蜂叼着东西、花看着它的那一帧。

<a id="decision"></a>

## 决定

1. **形象**（取代 0328 第 1 条里“两圈金色釉面花瓣”的样子，其余照旧）：
   - 花瓣照真向日葵：前圈 21 片细长、尖头、中间一道纵向折痕和几条叶脉的舌状花瓣，三种长宽，每片的长度、角度、扭转各不相同；后圈 21 片错开、颜色深一档；最外露 13 片绿色花托小叶。
   - 脸：奶油色不变，两颊微鼓、下巴略收，反光调柔；脸外一圈深棕种子花盘，半径比脸大 0.13（脸的半宽是 1.2）。
   - 眼睛：大小和现在一样的深色珠子，珠子里加一层暖棕虹膜（带黑瞳孔）和一大一小两个白色高光。
   - 鼻子：小圆鼻，比现在大约一倍；笑时往上提、大笑时皱起、难过时往下沉，跟着看的方向和撅嘴的方向走。
   - 眉毛：一直画，粗、两头圆、里粗外细的弯眉；开心时弯得更高，难过时里头往上皱，专心时压低，说话时随嘴开合上下动，眨眼时轻轻一沉，两边各有一点浮动，空闲时偶尔挑一边。
   - 嘴：没有牙齿；平时是微张的笑；说话的口型、吐舌、撅嘴照旧。没有头发。
2. **光和花粉之外，每个状态右上角加一个会动的白色小图标**（取代 0328 第 3 条的“星星和各状态的小符号”）。图标只用白色，外面一圈很窄的深棕描边和一层柔和投影，好在金色花瓣和深色背景上都看得清；进入状态时从小弹到原大，整体轻轻上下浮。空闲没有图标、没有光。任何状态脸和花都不变灰（0328 第 3 条照旧）。各状态：
   - 在听你：歪头看着你、抿嘴笑，约每 2.6 秒轻轻点一下头像说“嗯”，点头时眉毛一扬、眨一下眼；朝你一侧的花瓣往前拢；身后一圈圈往外扩散暖光。图标是一只耳朵，左边几道声波一道道往耳朵里传，耳朵隔一会儿轻轻一动。
   - 在准备：往前凑、往上看，花瓣慢慢张开又收拢；花粉从四周往花心聚拢，身后的光慢慢亮起。图标是沙漏，沙子往下漏，漏完翻过来再漏。
   - 在想：歪头往上看、嘴撅到一边；三粒花粉绕着头慢慢转。图标是带两个小泡泡的想法云，云里三个点一个一个出现。
   - 在办事：专心的脸，花瓣一圈圈波浪起伏；一粒亮光带小尾巴沿花瓣外圈跑。图标是一把羊角锤，抬起来再敲下去，敲到时冒出几道小线。
   - 在写回答：说话口型；身后的光随嘴开合一明一暗，几粒花粉往上飘。图标是一支铅笔（笔尖、削过的木头和锯齿边、带棱的笔杆、金属箍、橡皮头），边动边写出一行波浪线。
   - 等你同意：歪头、睁大眼看着你，一片花瓣举起来摇。图标是举起的一只手，轻轻摇，像在请示你。
   - 做完了：眯眼大笑、跳一下；身后放出一圈慢慢转的阳光，光点往下飘。图标是圆圈里一个勾自己画出来，画完弹一下。
   - 出错了：花瓣耷拉、皱眉；身后一层淡蓝的光。图标是一个感叹号，轻轻左右摇。
   - 连不上：闭眼睡着，花瓣往里合起来；身后一层淡淡的月光。图标是无线信号的三道弧一格格亮起，上面一道斜杠。
3. **动作不抖**：表情和姿势的弹簧阻尼比改成 0.95（嘴开合 0.8，眉毛 0.7～0.8；做跳、眨眼和花瓣转速的三个弹簧不变）；删掉“在准备”的每秒小跳和进入时的跳、空闲小动作的跳、“做完了”的连跳、“出错了”嘴唇每秒两三下的抖；只留“做完了”刚进来时跳一下。
4. **小圆放大 30%**：默认字号下边长 67 点改成 87 点，跟着系统字号放大的上限 100 点改成 130 点，开屏动画里的标志 55 点改成 72 点（和小圆的比例不变）。只改 `tokens.json` 的这三个数，聊天页顶部让出的高度、开屏动画都跟着这三个数走；形象在小圆里占的比例不变，所以形象一起放大 30%。上限一起放大，是为了大字号下小圆和字一样变大，不会大字号反而比默认字号放大得少；130 点在最小的 iPhone（高 667 点）上约占屏高五分之一。
5. **依据**：几何、材质、颜色、动作参数、小图标的画法照定稿原型的引擎一一移植（/mnt/project-files/avatar-girl/final/after.js，原型页上右边那一朵）；不加图片素材，形象全由代码生成。0328 第 2、4、5 条（十种状态怎么算、不在屏幕就停、减弱动态时静止、用 SceneKit）不变。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `clients/apple/Tests/HimawariChatTests/AvatarTests.swift`「anOpenMouthPaintsDifferentlyFromAClosedOne」；`clients/apple/Tests/HimawariChatTests/AvatarTests.swift`「theFaceIsRepaintedOnlyWhenItVisiblyChanges」。前后各 21 片花瓣、13 片小叶是 `AvatarMotion.petalCount`、`bractCount` | |
| 2 | 已做 | `clients/apple/Tests/HimawariChatTests/AvatarTests.swift`「iconsUseOnlyWhiteAndTheirDarkOutline」；`clients/apple/Tests/HimawariChatTests/AvatarTests.swift`「everyBusyStateLightsUpBehindTheFlower」；`clients/apple/Tests/HimawariChatTests/AvatarTests.swift`「sleepingClosesTheEyesFoldsThePetalsAndShowsTheIcon」；“在办事”[后来换成小蜜蜂](#working-is-a-bee)：`clients/apple/Tests/HimawariChatTests/AvatarTests.swift`「workingShowsABeeInsteadOfAnIcon」 | |
| 3 | 已做 | `clients/apple/Tests/HimawariChatTests/AvatarTests.swift`「expressionsSettleWithoutOvershooting」；`clients/apple/Tests/HimawariChatTests/AvatarTests.swift`「preparingNoLongerHopsOnATimer」；`clients/apple/Tests/HimawariChatTests/AvatarTests.swift`「finishingHopsOnceAndThrowsSunlight」 | |
| 4 | 已做 | `clients/apple/App/UITests/ChatComposerTests.swift`「testTheChatAvatarGrowsWithTheTextSizeAndStopsShortOfCrowdingTheChat」 | |
| 5 | 已做 | `clients/apple/Tests/HimawariChatTests/AvatarTests.swift`「theSameSeedMovesTheSameWay」；`clients/apple/Tests/HimawariChatTests/AvatarTests.swift`「theChatPicksTheMoodFromWhatIsHappening」；`clients/apple/Tests/HimawariChatTests/AvatarTests.swift`「drawingStopsOnlyAfterTheStillFrameIsOnScreen」 | |

<a id="options"></a>

## 放弃的做法

- **另画新造型**（原创小女孩、四种新的向日葵拟人）：Andy 两轮都否了。
- **更大的眼睛、眼白式眼睛、带睫毛**：眼睛放大到脸宽 18% 时 Andy 说“有点恐怖”；眼白、大虹膜、睫毛三种都做了，他选了保持珠子眼。
- **头发、牙齿、线条鼻**：都做过，Andy 说去掉。
- **只用光和花粉、不加小图标**：Andy 20:36 先选了这个，20:55 发现手机上小圆太小，只看表情和光分不出状态，改成加白色小图标。
- **彩色小图标、齿轮、消息气泡、问号、星星**：Andy 说齿轮和消息气泡丑，等你同意用问号意思不对，做完了该是阳光不是星星，颜色不要花哨；现在的图标全白。
- **听用声波弧、准备用三个点、办事用清单、等你同意用勾**：Andy 21:29～21:30 否了。声波弧像 Wi-Fi，还会和“连不上”混；三个点看不出是在准备；勾会和“做完了”撞，等你同意的意思是请示，所以用举手。办事不用手，免得和举手撞，用锤子。
- **只靠花和表情不加光**：三种做法并排给 Andy 看过，他选了光和花粉。
- **只放大形象、小圆不变**：形象会被小圆的圆边裁掉；Andy 说的是小圆和形象一起放大。
- **只把弹簧幅度调小**：冲过头的问题还在，只是更不明显，不改根因。

<a id="consequences"></a>

## 后果

- 每帧多画 42 片带叶脉的花瓣、13 片小叶、花盘、身后的光和至多 8 粒光点；照 0328 的帧率和贴图上限，真机耗电进 TestFlight 后再量。光和光点只在非空闲状态出现，空闲时和现在一样。
- `AvatarPainter` 里的 `symbol(for:time:moodTime:side:)` 改画上面的白色图标（现在是八个，“在办事”的[换成了小蜜蜂](#working-is-a-bee)），`star(side:)` 删掉；`AvatarTests.swift` 里“睡觉带 Zzz”“做完了有星星”“空闲没有符号”的断言改成：睡觉时花瓣合起、连不上有图标、做完了身后有阳光、空闲没有光也没有图标、图标只用白色和描边色；“写回答时 3 秒内嘴开合至少 12 次”在改成临界阻尼后要重新确认，达不到就按原型的口型节奏调，不放宽门槛。
- 蜜蜂只在“在办事”时才建模型、才画，比不带蜜蜂时最多多画四成的部件和三角形，`AvatarTests.swift` 有上限；真 iPhone 上的耗电和流畅度还没量，进 TestFlight 后看。
- 读屏和小圆的点击行为不变（小圆的读屏名仍是“Himawari 的页面”）。
- 小圆变大后，`clients/apple/Tests/Snapshots/` 下带小圆的界面截图（聊天、聊天状态、配对几页）要重新生成；`docs/ui-ux-design-guide.md` 第 63 条的“67 点”“100 点”改成 87 点、130 点。
