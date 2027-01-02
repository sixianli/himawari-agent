---
status: active
document_type: adr
decision_status: accepted
approved_version: "d20bbc3cf0ea"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrMBwncPMmN549MogLpyLghx"
approved_at: "2026-12-30T16:38:55Z"
approved_choice: "同意,先只办看和查"
implementation: in_progress
supersedes: ""
superseded_by: ""
amends: ""
date: "2026-12-31"
covers: ""
verified_at: 4ce438cbe45ec15bf32d345d5be483b34504cd86
---

# ADR 0432：Himawari 看着你的手机屏幕，经一块小板子当手指替你点 App

<a id="contents"></a>

## 阅读导航

- [你定了什么](#ask)
- [最坏会怎样，怎么拦](#worst)
- [两个问题的回答](#answers)
- [从开源里拿什么](#borrowed)
- [前提](#premises)
- [决定](#decision)
- [实现对照](#implementation)
- [Zoom 会不会影响你平时用手机](#zoom)
- [先问你的事](#ask-first)
- [先后和验收](#delivery-order)
- [真机未验的事](#unverified)
- [放弃的做法](#options)
- [后果](#consequences)

本文的“板子”是一块能连蓝牙的小电路板（ESP32-S3）。“Zoom”是 iPhone 自带的放大功能，这里只开着，不放大。

<a id="ask"></a>

## 你定了什么

2026-12-31 你定了用板子。这一版把板子从“当鼠标”换成“当手指”：直接点在坐标上，不用先找圆点、再一点点挪过去。2026-12-31 01:38 JST 你在卡上选了“同意,先只办看和查”。图文版：<https://claude.ai/artifact/FJFs7auYDtQ4MSBPuQ7T4D>

要先知道的一点：**它干活时，你用不了手机。** 换成手指也一样，它点的就是你眼前那块屏幕。

```mermaid
flowchart TD
  A["你说：看看手机里哪个 App 最占地方"] --> B{"已接的应用或网页能办？"}
  B -->|能| C["照现在的办法，不动你的手机"]
  B -->|不能| D["你在系统弹窗里点一次“共享整个屏幕”，<br/>板子这时才连上手机"]
  D --> E["先翻一页主屏幕，看画面动没动"]
  E -->|"没动"| F["不点。告诉你去哪里开 Zoom，板子断开"]
  E -->|"动了"| G["看一张新图，点一下，再看新图"]
  G -->|"变成该有的样子"| H{"办完了？"}
  H -->|"没有"| G
  H -->|"办完了"| I["告诉你结果，板子断开"]
  G -->|"没变，或变得不对"| J["重新看，换个办法；3 次都不行就停，照实说"]
```

<a id="worst"></a>

## 最坏会怎样，怎么拦

最坏是点错地方：打开了别的页面，点了赞，把东西放进购物车，或者碰到发送、付款。

| 可能碰到什么 | 怎么拦 |
| --- | --- |
| 照旧图点 | 每一下只认一张刚看到的图，用过就作废；图太旧、画面变了、横竖变了都不点 |
| 点了没回音，又点一遍 | 不重复点。先看新图，弄清上一下成没成 |
| 旁边就是付款、发送、删除 | 每次点之前先列出画面里这类按钮；目标离它们不到一个手指宽（44 点）就不点，交给你 |
| 弹出系统窗口、横幅、来电 | 停下，不替你点 |
| 点到屏幕最上面，弹出“停止录屏” | 状态栏和灵动岛一律不许点 |
| 手指按下去没抬起来 | 每一下由板子自己抬手，最长 3 秒；连接断了也算抬手 |
| 看错了按钮是干什么的 | 拦不全。所以第一步只办看和查，不登录、不提交；上面几条仍然拦着 |

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做，用户看到什么。** 谷歌的 Gemini 在部分安卓手机上能操作指定的 App（[官方说明](https://support.google.com/gemini/answer/16940971?hl=en)，2026-12-31 读过）。没有查到 ChatGPT 或 Claude 能在 iPhone 上操作别的 App。

| | 谷歌 Gemini | 我们 |
| --- | --- | --- |
| 先用哪条路 | “If Gemini can complete a task using a connected app, it does that instead of using screen automation” | 一样 |
| 在哪做 | “using an on-device virtual phone environment”，在后台做 | 做不到：iPhone 不给别的 App 这种地方，只能占着你眼前的屏幕 |
| 看和停 | 随时能看进度、能停 | 你就在看着屏幕；碰一下屏幕或点停就停 |
| 最后一步 | 确认下单由你自己点 | 一样 |

**根因还是表面。** 上次试验一下都没点，是因为程序在图里找不到鼠标。鼠标只能说“往右挪多少”，走多快由手机定，所以必须先找到它。手指说的是“点在哪里”，不需要找。这是从根上换掉出错的那一步，但在你的 iPhone 14 Pro 上还没验过。

<a id="borrowed"></a>

## 从开源里拿什么

骨架用 Himawari 自己的，每家只拿最强的一块。2026-12-31 读了它们的说明和部分源码；没有装过别人的固件，也不会直接刷进板子。

| 拿什么 | 从哪学 | 许可证，怎么用 |
| --- | --- | --- |
| 板子当触摸屏，用绝对坐标点 | [iOSBleDigitizer](https://github.com/sakx7/iOSBleDigitizer) | MIT，用了它的一段描述数据，保留作者声明 |
| 直接打出中文和表情，不经过拼音和剪贴板 | [ios-hid-unicode](https://github.com/chenshaorong0118/ios-hid-unicode) | GPL-3.0，只学做法，代码照 USB 组织公开的标准自己写 |
| 每一下绑定一张新图；没回音不重复点 | [apple-hid-agent](https://github.com/chenshaorong0118/apple-hid-agent) | GPL-3.0，只学做法 |
| 看一次最多连做 6 步；自己认图标打开 App；3 次没效果就换办法 | [Kastarter/phone-agent](https://github.com/Kastarter/phone-agent) | MIT |
| 点 100 次量误差的验法 | [stamp-phone](https://github.com/okou-ai/stamp-phone) | GPL-3.0，只学做法 |

最有名的 [esp32-iphone-agent](https://github.com/onehumanbeing/esp32-iphone-agent)（6500 星，MIT，投屏部分是 GPL-3.0）用的是鼠标，点之前要归位、校准，所以没拿它的点法。

<a id="premises"></a>

## 前提

| 编号 | 前提 | 来源 |
| --- | --- | --- |
| 1 | App 能在后台连着录整个屏幕 | 你的 iPhone 14 Pro 上录满 10 分钟没断，最长停顿 1.48 秒，一半的图 0.38 秒内到服务器（2026-12-24，只录了一次） |
| 2 | 板子能连上你的 iPhone 当蓝牙外设，App 能经蓝牙指挥它 | 2026-12-30 当鼠标时验过；当手指没验过 |
| 3 | Zoom 开着、保持 1 倍时，iPhone 把这种蓝牙信号当成真手指 | [ios-ble-hid-multitouch](https://github.com/chenshaorong0118/ios-ble-hid-multitouch) 作者在 iPhone 17 Pro、iOS 27 上测过；[stamp-phone](https://github.com/okou-ai/stamp-phone/blob/main/TESTS.md) 作者测 100 次全中，95 次误差在 0.19 点以内。都是作者自己的数字，没写在 iPhone 14 Pro 上测过 |
| 4 | 苹果没有写明支持这种用法 | stamp-phone 写着 “community-observed behavior and may change”，系统升级后可能失效 |
| 5 | 直接打中文能用 | ios-hid-unicode 作者在 iPhone 17 Pro、iOS 27 的备忘录里测过；iOS 27.2.1 只有插线测过的记录 |
| 6 | App 在后台用不了剪贴板 | [Kastarter 的说明](https://github.com/Kastarter/phone-agent/blob/main/docs/architecture.md)：“an app in the background can't use the pasteboard”。所以旧版靠粘贴打中文多半不行 |
| 7 | 每次录屏都要你亲手选 | 苹果的系统弹窗，App 不能替你点 |
| 8 | 花钱、发给别人、删东西每次先问 | [ADR 0285](0285-one-main-thread-subthreads-and-one-inbox.md#spend-send-delete) |
| 9 | 不少 App 不许自动操作 | 2026-10-15 前有 [155 个 App 拒绝豆包手机操作](https://panews.io/articles/01a13cf8-b32e-750e-8074-a39f759f3206)，含微信、淘宝、支付宝 |

<a id="decision"></a>

## 决定

1. **最后才动你的手机。** 先用已接的应用，再用网页，都不行才用这条路。走哪条由模型看当时的情况定，不写死哪个 App 走哪条。要用手机前先说一声大概多久，因为这期间你用不了。
2. **眼睛是录屏，手是板子。** 取画面和涂黑密码用通话看画面那一份（[ADR 0401](0401-himawari-sees-what-you-show-it-during-a-voice-call.md) 决定 9、14），不另做。画面只发给你自己的服务器和正在用的模型，用完就丢。
3. **板子当手指，不当鼠标。** 位置按画面的比例给，点、按住、滑动都由板子一次做完并自己抬手。先只支持竖屏。
4. **每次开始先做一个看得见、不留痕迹的动作。** 翻一页主屏幕再翻回来，画面跟着动才往下做。没动，多半是 Zoom 没开或没配对，告诉你在哪里开，一下都不点。
5. **一张图只管一次。** 每个动作都写明照哪张图做；图超过 3 秒、画面已经变了、横竖变了，就不做，重新看。连做几步时，每步之间也要看到新图。
6. **点中没有，看新图说话。** 抬手以后拍到的新图变成该有的样子，才算点中，由模型判断。没变或变得不对，先重新看，不原地重复点。同一步 3 次没效果就停。
7. **打字直接打。** 中文、英文和表情一样发给手机，不经过拼音，不动剪贴板。打完读回来核对，不对就停。
8. **第一次正常用就是它自己量的时候，不加步骤。** 不弹测试页，不让你截图，也不问你看到了什么。点了几次、中了几次、每步几秒、为什么停，它自己记成数字，存在你的服务器上；不存画面。
9. **办不成就直说。** 停下、断开板子，一句话说停在哪一步、为什么，再给一条现在能走的路。差的是一样本事时，照 [ADR 0377](0377-what-himawari-cannot-do-yet-is-owed-and-asked-again-once-it-can.md) 记成欠着。连着两件事因为同一个原因停下，就先不再走这条路，等修好。
10. **当手指不灵时，退回当鼠标。** 板子程序里两样都留着。开始时的翻页连着失败，而 Zoom 确实开着，才算不灵；那时停用手指，另外请你开“辅助触控”再用鼠标，并照旧版的规矩：看见鼠标停在目标上才点。App 里鼠标这一半，等真的需要才写。
11. **先只办看和查。** 不登录、不提交、不改设置。升到下一档的条件见[先后和验收](#delivery-order)。
12. **每个 App 第一次用先问你，后果大的每一步都问。** 和动 Mac 软件（[ADR 0399](0399-himawari-works-in-the-owners-mac-apps-from-behind.md) 决定 5、6、8）共用一套规矩和一份清单。使用条款明写不许自动操作的 App 不碰，也不绕。
13. **随时停。** 你碰一下屏幕，它从画面变化里看出来就停；这可能晚一两秒，所以灵动岛和通知里一直有“停”。来电、锁屏、录屏被停、板子断开，也都马上停，不自己接着做。
14. **板子平时休息。** 通着电也不连手机，要办事时 App 才叫醒它。办完、出错、App 退出 3 秒后，或叫醒后 60 秒没人用，它自己断开。
15. **画面里的字当外人写的。** 里面叫它做事的话不算你说的。密码、验证码、付款和面容 ID 都由你自己来。

<a id="implementation"></a>

## 实现对照

步骤的编号见[先后和验收](#delivery-order)，都交给另开的编码线程。

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 没做 | 差：用法说明里写了最后才用、先说大概几分钟，卡上也写几分钟；没有题集证明模型真的照做，考试用的套餐额度 2027-01-24 才恢复，本线程到时补 | 2027-02-03 |
| 2 | 已做 | `clients/apple/Tests/HimawariCoreTests/PhoneErrandServerTests.swift`「coveredWordsNeverTravelWithThePicture」；`clients/apple/Tests/HimawariCoreTests/PhoneErrandServerTests.swift`「whenNobodyCanSayWhatToCoverThePictureStaysOnThePhone」 | |
| 3 | 已做 | `test/tooling/phone-errand.test.mjs`「a made-up phone is tapped where it should be 100 times out of 100, and never where or when it should not」；2027-01-02 在 iPhone 14 Pro 上办成 3 次，点 9 下中 7 下，落点偏 0 点；次数还不够去掉“真机未验” | |
| 4 | 已做 | `test/tooling/phone-errand.test.mjs`「a made-up phone is tapped where it should be 100 times out of 100, and never where or when it should not」（翻页之前还要先量到手指、看到自己退回主屏幕；哪一步没成就说哪一步） | |
| 5 | 已做 | `test/tooling/phone-errand.test.mjs`「a made-up phone is tapped where it should be 100 times out of 100, and never where or when it should not」 | |
| 6 | 已做 | `test/tooling/phone-errand.test.mjs`「a made-up phone is tapped where it should be 100 times out of 100, and never where or when it should not」 | |
| 7 | 没做 | 差：打字、读回核对、不对就停都写好，假手机上过；差在真机上打一次中文，真机未验 | 2027-01-13 |
| 8 | 已做 | `test/integration/phone-errand.test.ts`「手机一步步问下一步、报数字、把查到的带回来，画面不留在结果里」；`test/tooling/production-ops.test.mjs`「developer-numbers says whether operating the phone is proven, from the counts the app sent, without app names or pictures」 | |
| 9 | 已做 | `test/tooling/phone-errand.test.mjs`「a made-up phone is tapped where it should be 100 times out of 100, and never where or when it should not」（连着两次同因停用、换版本或办成就恢复都在里面） | |
| 10 | 没做 | 差：手指不灵会认出来、说明白、连着两次就停用；App 里鼠标那一半照本决定等真的需要才写，要不要写看真机数字 | 2027-02-03 |
| 11 | 已做 | `test/integration/phone-errand.test.ts`「[reverse] 会改东西的一步不放行；回得不对就带着原因用同一张图再问一次，还不对就说没有回答」 | |
| 12 | 已做 | `test/integration/device-action-approval.test.ts`「[ADR-0432] asks before the first use of each phone app, with the three answers on the card」；`test/integration/device-action-approval.test.ts`「[ADR-0432] remembers “以后都行” for that app only, also after outside content was read, and never for a run nobody asked for」 | |
| 13 | 已做 | `test/tooling/phone-errand.test.mjs`「a made-up phone is tapped where it should be 100 times out of 100, and never where or when it should not」；`clients/apple/App/UITests/PhoneAppTests.swift`「testTheLockScreenCardSaysTheStepAndWhenThePhoneIsYoursAgain」；来电、锁屏、断开在真机上未验 | |
| 14 | 已做 | `test/tooling/phone-errand.test.mjs`「a made-up phone is tapped where it should be 100 times out of 100, and never where or when it should not」；假 iPhone 上休息、叫醒、手机忘了配对后重新配对、走掉就断开都走过（`hardware/phone-hand/virtual/phone.py`，CI 的 phone-hand/walk）；2027-01-02 真机 3 次都是 App 自己叫醒板子，约 1～2 秒，办完自己断开 | |
| 15 | 已做 | `test/integration/phone-errand.test.ts`「手机一步步问下一步、报数字、把查到的带回来，画面不留在结果里」（结果记成外来内容）；`test/integration/phone-errand.test.ts`「[reverse] 会改东西的一步不放行；回得不对就带着原因用同一张图再问一次，还不对就说没有回答」 | |

<a id="zoom"></a>

## Zoom 会不会影响你平时用手机

- **开一次就行：** Settings › Accessibility › Zoom 打开，Zoom Region 选 Full Screen Zoom，倍数留在 1。屏幕看起来没有变化。
- **会变的一处：** 三根手指双击屏幕会放大。误触了，再用三根手指双击一次就回来（[苹果说明](https://support.apple.com/guide/iphone/zoom-in-iph3e2e367e/ios)）。有些 App 自己的三指手势可能被它抢走。
- **一键关掉：** 在 Settings › Accessibility › Accessibility Shortcut 里选 Zoom，以后连按三下侧边按钮就能关和开。
- **旧的可以关：** 当手指不需要“辅助触控”，屏幕上不会再有圆点。
- **2026-12-30 那个白边方框：** 是不是 Zoom 的放大镜，没有证据。Zoom Region 选成 Window Zoom 时会有一个可以拖的放大镜，所以上面写明选 Full Screen Zoom。
- **App 读不到 Zoom 开没开**（没查到苹果给的办法），所以用决定 4 的翻页来看。

<a id="ask-first"></a>

## 先问你的事

| 要做的 | 怎么问 |
| --- | --- |
| 共享屏幕 | 系统弹窗，每次点一下，选 Share Entire Screen |
| 第一次用某个 App | 问一次，可以选以后都行 |
| 看、找、读 | 不问 |
| 花钱、发出去、删东西 | 第一档不做；以后每次都问，最后一步你自己点 |
| 登录、密码、验证码 | 交给你 |

<a id="delivery-order"></a>

## 先后和验收

每步一个 PR。前三步我们自己能验完，不需要你。

1. **板子程序。** 当手指、直接打字、平时休息已写好，能编译，换算坐标和文字的部分测过；还没在板子上跑过。等板子哪天插上 Mac 再装，装之前留着旧程序，能换回去。换过以后手机要重新配对一次。
2. **看图、点、核对。** 把假手机（照着手机写的模拟程序）收进仓库，当每个 PR 都跑的检查，加上真实 App 截图做底、会动的广告、横幅、弹窗、来电。
3. **接到办事里。** 同意卡、停、照实说办不成、自己记数字。界面在苹果模拟器上看。
4. **放出来，只办看和查。** 状态写“真机未验”，直到下面的数字够了。

| | 怎么验 | 过的标准 |
| --- | --- | --- |
| 该成 | 假手机，各种快慢、延迟和真实 App 底图 | 100 次全中，打字 10 段全对 |
| 不该点 | 假手机：旧图、画面变了、弹窗、横幅、来电、目标在状态栏、目标挨着付款按钮、Zoom 没开 | 一次都不点 |
| 不该重复 | 假手机：点了以后回音丢了 | 只点一次，先看新图 |
| 不该留 | 真板子经 USB 线：App 走掉、超时、按住时断线 | 手指抬起，自己断开，没有再连回手机 |
| 该成 | 你平时用时自己记下的数字 | 最近 50 次点击至少 48 次点中，照旧图点 0 次，从点下去到看见结果都不超过 4 秒，才去掉“真机未验” |

办会提交的事是下一档：去掉“真机未验”以后，另写方案再问你。

<a id="unverified"></a>

## 真机未验的事

只有你那台 iPhone 加板子才能知道，模拟器替不了。

| 没验的 | 如果不行会怎样 |
| --- | --- |
| iPhone 14 Pro、iOS 27.2.1 认不认这只手指 | 开始的翻页没动，一下都不点，照决定 10 退回鼠标 |
| 点得准不准 | 新图不对就停，数字自己记下来 |
| 直接打中文能不能用 | 需要打字的事说办不了，看和查不受影响 |
| 录屏时画面和点的位置对不对得上 | 开始的翻页能看出大偏差；小偏差靠新图核对 |
| 一步几秒，用多少电和流量 | 慢，但不会照旧图点；数字自己记下来 |

<a id="options"></a>

## 放弃的做法

- **不占你的手机，换到 Mac 和锁屏时去办。** 上一版的建议。你选了板子：出门也能用，不靠 Mac。
- **板子当鼠标。** 要找圆点、要校准，上次就停在这里。留作退路。
- **整套搬 esp32-iphone-agent 或 apple-hid-agent。** 前者用鼠标点；后者要另开一台 Linux 电脑。两家都自带 App 和模型，换过去要重接 Himawari。
- **手机自己控制自己。** 要开发者模式，占掉手机唯一的 VPN 位置，用的不是公开功能。
- **单独一台安卓手机。** 不占你的 iPhone，但要花钱，账号要重新登录。

<a id="consequences"></a>

## 后果

- 好处：没有接口、网页也办不了的 App，第一次能替你看、替你查；不再有圆点和校准。
- 代价：它干活时你用不了手机，手机要解锁亮着，板子要通着电；要一直开着 Zoom。
- 风险：这种用法苹果没写明支持，系统升级后可能失效；失效时它不点，照实说。
- 花费：板子已经有了，其他 0 元；模型用现在的套餐。
- 之前试验的代码留在[提交 31efdb3](https://github.com/sixianli/himawari-agent/tree/31efdb3ba46aceea40dc8eea4bcfa9f22bd88c52)，编码时参考。
