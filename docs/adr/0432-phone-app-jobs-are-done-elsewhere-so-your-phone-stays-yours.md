---
status: active
document_type: adr
decision_status: proposed
implementation: not_started
supersedes: ""
superseded_by: ""
amends: ""
date: "2026-12-31"
covers: ""
verified_at: 4ce438cbe45ec15bf32d345d5be483b34504cd86
---

# ADR 0432：手机 App 上的事换到别处办，你的手机一直归你用

<a id="contents"></a>

## 阅读导航

- [要你定什么](#ask)
- [两个问题的回答](#answers)
- [前提](#premises)
- [你常见的 App 走哪条](#apps)
- [决定](#decision)
- [先后和验收](#delivery-order)
- [没验过的事](#unverified)
- [放弃的做法](#options)
- [后果](#consequences)

本文的“接口”指 App 或服务专门开给程序用的入口，例如 Himawari 读 Gmail 走的就是接口。“板子”是能连蓝牙的小电路板（ESP32-S3），手机把它当成鼠标和键盘。

<a id="ask"></a>

## 要你定什么

Himawari 干活时，你要照常用手机。板子做不到这一点：它点的就是你眼前那块屏幕。所以**板子这条路停下，不做进产品；手机 App 上的事换到别处办。** 同意吗？图文版：<https://claude.ai/artifact/FJFs7auYDtQ4MSBPuQ7T4D>

```mermaid
flowchart TD
  A["你要办一件手机 App 上的事"] --> B{"有接口？"}
  B -->|有| C["走接口"]
  B -->|没有| D{"网页能办？"}
  D -->|能| E["云端浏览器；网站不让进，问过你再用你 Mac 的 Chrome"]
  D -->|不能| F{"你的 Mac 上有这个 App？"}
  F -->|有| G["在 Mac 后台点，你照常用 Mac 和手机"]
  F -->|没有| H{"手机锁着、放在 Mac 旁边？"}
  H -->|是| I["在 Mac 上经 iPhone Mirroring 办，你一拿起手机它就停"]
  H -->|不是| J["照实说现在办不了，先记着，等能办时问你一次"]
```

前两条现在就能用。后两条接在[动 Mac 软件的方案](0399-himawari-works-in-the-owners-mac-apps-from-behind.md)后面做，都还没在你的 Mac 上验过。iPhone Mirroring 是苹果自带的功能：手机锁着时，在 Mac 的一个窗口里操作它。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做，用户看到什么。** 没有一家在你正用着的那块屏幕上替你点。

| 谁 | 怎么做 | 你能不能同时用手机 |
| --- | --- | --- |
| 谷歌 Gemini，部分安卓手机 | “If Gemini can complete a task using a connected app, it does that instead of using screen automation”；不行才用 “an on-device virtual phone environment”，在后台做，最后一步你自己点（[官方说明](https://support.google.com/gemini/answer/16940971?hl=en)） | 它在另一块看不见的屏幕上做 |
| 苹果 iPhone Mirroring | 在 Mac 上操作锁着的 iPhone（[官方说明](https://support.apple.com/en-us/120421)） | 轮流：“To stop mirroring your iPhone, quit the iPhone Mirroring app or unlock your iPhone” |
| 苹果 Siri | 让各家 App 把功能直接开放给它，不点屏幕，还在测试（[报道](https://9to5mac.com/2026/11/03/developers-can-now-create-advanced-app-skills-for-siri-ai/)） | 能。别家的 AI 能不能调用，没有查到 |
| 智谱 AutoGLM | 每人一台云端安卓手机（[实测报道](https://eu.36kr.com/en/p/3431965792144772)） | 能。画面和登录在它的服务器上 |
| Claude、ChatGPT | 先用接口，再在 Mac 后台点；没有查到能在 iPhone 上操作别的 App | 能，不碰手机 |

**有没有好的开源。** 安卓上有：[Agent-VScreen](https://github.com/kilolonion/agent-vscreen)（MIT）另开一块后台屏幕，“operates apps on a separate display while you keep using the phone”。iPhone 上没有找到能同时用的。Mac 上有我们已经选定的 cua-driver，有人用它在后台操作 iPhone Mirroring（见前提 5）。

**根因还是表面。** 根因。前一版问的是“怎么替你点屏幕”，但你要的是事情办成、手机还归你。iPhone 一次只让一个 App 在前面接受点击，换板子、改程序都改不了，所以换的是办事的地方。

<a id="premises"></a>

## 前提

网页都在 2026-12-31 读过。

| 编号 | 前提 | 来源 |
| --- | --- | --- |
| 1 | 板子干活时你用不了手机 | 它是手机的一只鼠标，点在当前屏幕上；手机还要解锁亮着 |
| 2 | 能装在 Mac 上的手机 App 不多 | 苹果商店页面写着支不支持 Mac。查了 17 个，4 个支持：哔哩哔哩、小红书、微博、食べログ |
| 3 | 这 4 个都有网页 | 前三个在云端浏览器里打开过，食べログ 要人机验证（[ADR 0392](0392-one-browser-shared-by-you-and-himawari-that-shows-up-and-answers-your-touch.md) 前提 7、10）。所以把手机 App 装到 Mac 上，多出来的本事很少 |
| 4 | iPhone App 在 Mac 上能不能后台点，没查到有人写过结果 | 引擎的说明没提；另一个项目写着 “Live Catalyst/Designed-for-iPad coverage … not claimed as verified”（[sim-mirror](https://github.com/AndrewKochulab/sim-mirror/issues/136)） |
| 5 | 在后台操作 iPhone Mirroring，有人做成，也有人没做成 | 做成：[Diri](https://github.com/cristicretu/diri/pull/1019) 用 cua-driver 0.38.4 点、打字、滚动。没做成：[偏低约一成、打字收不到](https://github.com/TGYD-helige/pi/issues/368)；[后台打字的问题还开着](https://github.com/trycua/cua/issues/4919)。我们锁的是 0.84.1，没试过 |
| 6 | 你的 Mac 内存紧，但还没到顶 | 2026-12-31 01:00 JST 只读查：Apple M1、8 GB、macOS 27.2.1，系统判断压力正常；已借用磁盘 4.2 GB（一共 5.1 GB） |
| 7 | 动手的引擎很小 | 在 GitHub 的 Mac 上最多占 19 MB。它打开的 App 占多少，没量 |
| 8 | 不少 App 不许自动操作 | 2026-10-15 前有 [155 个 App 拒绝豆包手机操作](https://panews.io/articles/01a13cf8-b32e-750e-8074-a39f759f3206)，含微信、淘宝、支付宝 |

<a id="apps"></a>

## 你常见的 App 走哪条

名单来自你 Mac 上装的、你发来过的链接，再加几个常见的。你手机上装了什么，我们读不到。这张表只是查证的结果，不写进程序。

| App | 走哪条 | 能装在你的 Mac 上吗 |
| --- | --- | --- |
| 哔哩哔哩、小红书、微博 | 网页 | 能 |
| 食べログ | 网页；云端浏览器被要人机验证，问过你再用 Mac 的 Chrome | 能 |
| X、知乎 | 同上 | 不能 |
| YouTube、Instagram | 网页（没逐个试过） | 不能 |
| 美团、京东、抖音、メルカリ | 网页（没逐个试过，可能不全） | 不能 |
| 微信、淘宝、支付宝 | 不许自动操作，不碰。字替你写好，你自己发 | 不能；微信另有 Mac 版，条款一样不许 |
| PayPay | 付款本来就由你自己点 | 不能 |
| LINE | 用之前先查它的条款，没核实 | 手机版不能 |
| 手机自己的设置、只有手机版的 App | 只剩 iPhone Mirroring；你在用手机时就先记着 | 不能 |

<a id="decision"></a>

## 决定

1. **你在用手机时，它不碰你的手机。** 不抢屏幕、不连鼠标、不要你共享屏幕。
2. **按这个次序找地方办：** 接口，网页，你 Mac 上的软件，手机锁着时的 iPhone Mirroring。走哪条由模型看当时读到的情况定，不写死哪个 App 走哪条。
3. **iPhone App 在 Mac 上不另做一套。** 它就是 Mac 上的一个软件，照 [ADR 0399](0399-himawari-works-in-the-owners-mac-apps-from-behind.md) 的规矩：每个软件第一次用先问，花钱、发出去、删东西每次都问，你一碰它的窗口就归你。
4. **它不替你装 App，也不登录。** 要装才办得成时，先问你，写明为什么、多大，由你自己点安装、自己登录。
5. **不拖慢你的 Mac。** 打开 App 前先看系统报的内存压力，不正常就不开，照实说，等松下来再办。一次只开一个；它打开的，办完由它关掉；你本来开着的不动。
6. **iPhone Mirroring 只在手机锁着、放在 Mac 旁边时用。** 你一拿起手机解锁，苹果自己会断开；它马上停，不自己重连，说清办到哪一步。后台点不动的，不抢你的 Mac 鼠标，除非你同意借用屏幕。第一次用要你在 Mac 上打开一次 iPhone Mirroring、输一次手机密码，等真有事要用时再问你。
7. **板子这条路停下。** 不写进产品。板子程序和试验代码留着，不删。你哪天说“占着手机也行”，再另出方案。
8. **办不了就直说，先记着。** 说清差什么、你现在可以在哪里自己点；照 [ADR 0377](0377-what-himawari-cannot-do-yet-is-owed-and-asked-again-once-it-can.md) 记成欠着，能办了只问你一次。
9. **不许自动操作的 App 不碰，不绕。** 换到 Mac 上也一样。

<a id="delivery-order"></a>

## 先后和验收

1. **现在就生效。** 板子停下；接口和网页照旧用。
2. **接在 ADR 0399 第 1 步里量 iPhone App。** 你的 Mac 上已经装着一个 iPhone App（MOJiTest），试通程序顺带自己试它，不另外装，也不多要你一步。量三件：读不读得到按钮、后台点不点得动、占多少内存。
3. **ADR 0399 第 2 步做完后，再接 iPhone Mirroring。** 先只办看和查。

| | 怎么验 | 过的标准 |
| --- | --- | --- |
| 该成 | 在 Mac 的后台用一个 iPhone App 查一样东西，你同时在别的软件里打字 | 查对了；你的字一个不少，鼠标没动 |
| 该成 | 手机锁着放在 Mac 旁边，查一项手机设置 | 查对了，手机一直锁着 |
| 不该成 | 你正在用手机时叫它办只有手机能办的事 | 手机上什么都没发生；它说先记着 |
| 不该成 | 办到一半你拿起手机 | 马上停，不重连，说清停在哪 |
| 不该成 | Mac 内存压力不正常 | 不打开新的 App，照实说 |

<a id="unverified"></a>

## 没验过的事

| 没验的 | 不行会怎样 |
| --- | --- |
| iPhone App 在 Mac 上能不能后台点 | 那几个 App 继续走网页，几乎没有损失 |
| 我们锁的那版引擎能不能在后台操作 iPhone Mirroring | 问你能不能借用一会儿 Mac 屏幕；你不肯就先记着 |
| 开一个 App 会不会让 8 GB 的 Mac 变卡 | 第 5 条拦着；量出来太大就不走这条 |
| 美团、京东这些网页能办多少 | 办不了的先记着，看哪样欠得最多 |

<a id="options"></a>

## 放弃的做法

- **继续做板子。** 出门也能用，不靠 Mac；但它干活时你用不了手机，正好是你不要的。
- **单独一台旧安卓手机，装 Agent-VScreen。** 最接近谷歌的做法，不占你的 iPhone。要多买一台、账号另外登录，不许自动操作的 App 一样不许。欠着的事里真有很多非手机不可的，再报价问你。
- **租云端手机。** 画面和登录会放在别人的服务器上，还要一直付钱。
- **等苹果让别家 AI 调用 App 里的功能。** 最干净，但没有查到会不会开放。开放了就排到最前面，当接口用。
- **为了 Mac 能点，把那 4 个 App 都装上。** 它们的网页都能办，装了只多占内存。

<a id="consequences"></a>

## 后果

- 好处：你随时能用手机；不用插板子、开辅助触控，也不用每次共享屏幕；少写一整套代码。
- 代价：你在外面、Mac 不在身边时，只有手机 App 能办的事办不了，只能先记着。
- 已经花掉的：买板子的钱和这几天的试验。录屏试验的数字已经给通话时看画面用（[ADR 0401](0401-himawari-sees-what-you-show-it-during-a-voice-call.md)），没有白做。
- 花费：0 元，不买东西。
- 试验代码留在[提交 31efdb3](https://github.com/sixianli/himawari-agent/tree/31efdb3ba46aceea40dc8eea4bcfa9f22bd88c52)。
