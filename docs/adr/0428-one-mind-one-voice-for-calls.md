---
status: active
document_type: adr
decision_status: accepted
approved_version: "61f1998b3be0"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgr5SRcoUigV9tfyE7jXDWP5v"
approved_at: "2026-12-30T12:46:13Z"
approved_choice: "照原型做"
implementation: in_progress
supersedes: "https://github.com/sixianli/himawari-agent/blob/0d6ab8dd11f0c97a3e5f2dffa5cc17c57e792929/docs/adr/0393-voice-app-work-starts-now-and-the-five-gates-guard-testflight.md, https://github.com/sixianli/himawari-agent/blob/0d6ab8dd11f0c97a3e5f2dffa5cc17c57e792929/docs/adr/0404-a-second-graphics-card-may-come-from-farther-away.md, https://github.com/sixianli/himawari-agent/blob/0d6ab8dd11f0c97a3e5f2dffa5cc17c57e792929/docs/adr/0408-voice-calls-may-answer-from-farther-away.md, https://github.com/sixianli/himawari-agent/blob/0d6ab8dd11f0c97a3e5f2dffa5cc17c57e792929/docs/adr/0423-a-voice-call-answers-at-once-while-the-graphics-card-starts.md"
superseded_by: ""
amends: "docs/adr/0365-talk-with-himawari-in-full-duplex-voice-through-an-open-voice-front.md, docs/adr/0390-say-one-true-sentence-before-the-first-tool.md, docs/adr/0401-himawari-sees-what-you-show-it-during-a-voice-call.md, docs/adr/0424-the-chat-himawari-stays-large-at-the-latest-message.md, docs/adr/0426-answer-in-time-when-thinking-runs-long.md"
date: "2026-12-30"
covers: ""
verified_at: 352699d972fe7b2f848af97d00179c55d4806e15
---

# ADR 0428：打电话时只有一个脑子、一张嘴、一份状态

<a id="contents"></a>

## 阅读导航

- [要定什么](#ask)
- [两个问题的回答](#answers)
- [根因和证据](#root-cause)
- [决定](#decision)
- [从说完到听见，几秒](#seconds)
- [质量、额度和钱](#cost)
- [慢了、断了、没答上](#failures)
- [找到的 30 个问题](#problems)
- [删掉什么、推翻什么](#removed)
- [先后和验收](#acceptance)
- [实现对照](#implementation)
- [前提](#premises)
- [放弃的做法](#options)

<a id="ask"></a>

## 要定什么

**把现在的语音拆掉重做，接电话的就是聊天里的 Himawari 本人：这条 Andy 12-30 09:12 JST 已同意（版本 937ddac0bf4b，选“用手机自带的声音”）。这一版只改通话问哪一版模型、什么时候上线，要再同意一次。**

- **为什么要改：** 上一版写“通话到 1 月 24 日最多占每月额度的 9%”，算错了，照同样的打法最多约 45%。快速版的每月上限是 20 美元，不是和普通版一样的 100 美元，见[质量、额度和钱](#cost)。
- **改成什么：** 1 月 24 日每月额度重算以前，通话只问普通版。代价是从说完到听见约 3.6 秒，不是上一版说的 1.9 秒。
- **要定的：** 现在上线，还是等 1 月 4 日每周额度重算、用普通版考过再上线。

| | 现在上线 | 等 1 月 4 日考过再上线 |
| --- | --- | --- |
| 得到什么 | 今天就不再乱开任务、不再两个人抢着说，真答案从约 6.4 秒到约 3.6 秒 | 上线时普通版也考过，随口说的事会不会谎称记住了也考过 |
| 冒什么险 | 普通版没单独考过这两场，可能有一两种说法判错；它可能说“记住了”却没记 | 这 5 天接着用现在这套 |
| 两边都一样 | 1 月 4 日后用普通版补考，没过就修 | 考不过就修好再上线 |

| 你说 | 现在 | 改后 |
| --- | --- | --- |
| “好吧你退下” | 应一句“我看看”，再显示“在准备、在办事” | 响一声挂断，什么也不说 |
| 任何一个问题 | 先冒一句“好，我去看看”，几秒后才答 | 直接答。真要去查，才说一句查什么 |
| “那打车要多久”，它刚说过车程 | 又开一个任务去办 | 接着刚才的话直接答 |
| 看聊天 | 向日葵盖住字 | 向日葵一直在顶上，只有它身后一圈淡开，两边的字看得见 |

能点的原型：<https://claude.ai/artifact/VLzhhkG1NYKwXk8NHVA8bj>

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、你会看到什么。**

- ChatGPT 的 Live：听、说、决定要不要去查的是同一个模型。官方教开发者：能从对话或还没过时的结果里答的，不要转交；用户说停或要结束，立刻停，不补一句应答（<https://developers.openai.com/api/docs/guides/live-prompting>）。要深想时才转给后台，并且把这通对话先交给后台，让两个模型“feel like one system”（<https://openai.com/index/continuous-voice-interaction-with-gpt-live/>）。
- Claude 的语音：和打字用同样的模型，“can use the same Claude models you use in text chat”；它在做事时你能接着说（<https://support.claude.com/en/articles/11101966-use-voice-mode>）。
- 用户看到的是：只有一个人在跟你说话，它记得刚才说的，叫停就停。

**根因还是表面。** 根因。这次不改任何一句提示词去迁就某一句话，而是把“替它接话的那一层”拿掉。拿掉以后，[30 个问题](#problems)里有 22 个（1 到 7、9、12、13、15、16、19 到 21、23 到 29）就没有地方再发生。

<a id="root-cause"></a>

## 根因和证据

**接电话的不是 Himawari 本人，而是一个不知道你们聊过什么、也办不了事的替身。** 替身接不住，就只能猜；猜不准时，程序里五处都写着“当成一件事去办”。

```text
现在：你说话 → 替身抢先应一句 → 判断模型猜你要什么 → 没把握就开任务 → 主对话重新准备 → 答案交回替身念
改后：你说话 → 主对话里的 Himawari → 它写什么就念什么
```

当初分两层，是因为主对话答第一个字要约 10 秒（[ADR 0365](0365-talk-with-himawari-in-full-duplex-voice-through-an-open-voice-front.md#answers)）。现在普通版写出第一句约 2.7 秒，快速版约 1 秒，这个理由没有了。

**今早那通（12-30 07:43 JST，100 秒）逐句核对过生产记录，不是推断**（只读导出，运行 52630414758、52634299878）：

- 你说了 5 句，5 句都变成了新任务。
- 主对话 5 句全判对了：听到“退下”，它选择一个字不说；问打车，它没用工具，照上一句的结果直接答了；你说不够好，它问哪里不够好。
- 错的都是替身：三句“我看看”“好，我去看看”“好，我查一下”是它抢着说的；把话当成新活的，是它和判断模型。
- “退下”那句由租来的显卡语音接的。12-29 晚上刚上线的“分清要办、闲聊、安静”，新写法只装在手机那个替身里，显卡这个没有。这就是打补丁的代价：两个替身要改两遍。
- 判断模型当时没有出错记录，所以它是选了“转交”或者没把握，两种里是哪一种，程序没有记下来。

**让主对话的快速版直接接电话，考了一场**（12-30 08:11 JST，运行 52634219790，36 句自编的话各 3 遍，带约 4.2 万 token 的长对话；token 是模型计长度的单位，一个汉字约半个到一个；用掉套餐额度 0.05 美元）：

| 考什么 | 成绩 | 考前写死的线 |
| --- | --- | --- |
| “退下”“先这样” 18 次 | 挂断 18，没有一次当成任务 | 过 |
| 不该挂断的 90 次 | 误挂 0 | 过 |
| 该去办的 24 次 | 去办 24 | 过 |
| 应一声、道谢 12 次 | 12 次都没当成任务 | 过 |
| 能直接答的 24 次 | 答对 22，去查 2（线是最多 1） | **没过** |
| 该安静的 30 次 | 开口 4（线是最多 1），去查 1（线是 0） | **没过** |
| 第一句写完 | 中位 0.64 秒，九成在 0.95 秒内 | 过 |

没过的两条：叫它别念了，12 次里 2 次它应了一句“好，停了”；杂音被听写成“海鲜”两个字，3 次都没安静：2 次接话，1 次去搜。前一种改通话规则，后一种光看文字分不出来，要在手机上先挡住。**两条不过线，不上线。**

<a id="decision"></a>

## 决定

**谁来听懂、谁来定**

1. **一个脑子。** 你在通话里说的每一句，直接交给主对话：和打字同一个模型、同一段对话、记忆、规矩和工具，是同一条路。先接话的小模型、租来的语音模型都拿掉；通话里也不再用判断模型猜你的意思。
2. **它做什么，就是它的决定。** 写出字，就是说话；用工具，就是去办；选安静，就一个字不说；选挂断，就挂断。安静已有现成的工具，挂断新加一个。程序不再有任何“拿不准就去办”的默认。
3. **不说空话。** 固定的“我看看”全部去掉，每轮催它先说一句的提醒在通话里也不加。真要查、要等时，它自己用一句话说这次去做什么，说了就必须真的去做。

**谁来说**

4. **一张嘴。** 只有 iPhone 出声，念的只能是主对话正在写的字，边写边念。一通电话从头到尾一个声音，中途不换。聊天里朗读也用这个声音。
5. **你一开口它就停**，念到哪记到哪，和现在一样。

**看到什么**

6. **一份状态。** 服务器只算一份：没连上、在听、在想、在说、在办（写着在办哪件）、等你同意。手机照着画，不自己推断。真的用了办事的工具，才出现“在办”。
7. **说退下就退下。** 意思是不聊了（退下、先这样、拜拜），挂断，响一声；手上在办的事接着办，结果写进聊天。意思是别说了（闭嘴、别念了），只停声，电话不断。听不出是哪种，就不出声。都不补一句“好的”。
8. **不是对它说的话，不答，也不显示在聊天里。** 旁边人的声音照 [ADR 0425](0425-a-call-listens-only-to-you-by-your-voiceprint.md) 在手机上挡住。苹果听写自己也没把握的词，不送上去，看的是把握不是长短，“停”“好”一个字照样送。界线用真实录音量过再定。
9. **通话时，向日葵留在顶上原来的位置，和平时一模一样。** 打电话、挂断，它都不挪地方：停在最新消息时大，往上翻时缩小，脸跟着在听、在想、在说、在办变；只有它身后一圈淡开，两边的字照常看得见。通话条里只留打字、声波和一句状态、静音、挂断。原来定的是放进通话条，Andy 12-30 21:36 JST 看了说：“为什么要把它放到语音输入框的最左边？不觉得丑吗？”能点的原型：<https://claude.ai/artifact/Fok4qbnZmxWHuc7C8LXKkX>。

**快、慢和出错**

10. **下一句要用的东西提前备好。** 上一句刚答完，就把对话、记忆、工具备好；你说完，只剩把这句接在最后发出去。你停顿 0.4 秒，先悄悄问一次；满 0.9 秒你没接着说，才放出来。你接着说，那次作废，作废的那次不许动工具。
11. **没答上，绝不开任务。** 怎么做见[慢了、断了、没答上](#failures)。
12. **要做很久的事**照 [ADR 0369](0369-long-jobs-move-to-one-background-layer-with-the-whole-conversation.md)、[0395](0395-each-job-stays-under-the-message-that-asked-for-it.md)、[0418](0418-your-words-reach-the-job-at-once.md) 已有的办法转到旁边，电话照聊；做完了，等你们都没在说话时说一句结果。

**规矩和把关**

13. **通话的规矩只写一份**，接通时加在对话最后，之后每句只往后加，不改前面，模型的缓存就一直有效。
14. **1 月 24 日每月额度重算以前，通话只问普通版，** 卡住时再问的那一次也是。快速版同一句话占的套餐额度是普通版的 10 倍，会把打字聊天要用的额度吃掉。重算以后按真实用量算清楚，再请你定要不要换成快速版。
15. **通话由自己的题把关。** 最近真实通话的每一句都改写成题，放行线考前写死。快速版 12-30 已过线。普通版，还有“随口说一件事，没记却说记住了”，1 月 4 日每周额度重算后考，没过就修；等不等这一场再上线，由你在卡上选。
16. **自己仍付 0 美元。** 通话不再租显卡。
17. **开镜头给它看的功能**（现在关着）打开前改成主对话的一个工具，由它决定要不要看一眼，不再由判断模型先分三种。

<a id="seconds"></a>

## 从说完到听见，几秒

| 段 | 现在 | 改后（普通版） | 以后换快速版 | 哪来的 |
| --- | --- | --- | --- | --- |
| 等你停顿，确认说完 | 0.9 | 0.4 | 0.4 | 设定值；改后剩下的 0.5 秒和下面几段同时走 |
| 判断模型猜意思 | 0.5 | 0 | 0 | 实测，1701 次中位 |
| 准备对话、记忆、工具 | 2.0 | 约 0.2 | 约 0.2 | 现在是实测，12-30 早上 5 句；改后是推算 |
| 等模型写出第一句 | 2.7 | 2.7 | 约 1.0 | 普通版是实测，12-30 早上 5 句，那段对话约 9.5 万 token；快速版是推算，实测 4.2 万 token 时 0.64、6.8 万时 0.82 |
| 手机念出第一个字 | 约 0.3 | 约 0.05 | 约 0.05 | 真 Mac 上量到：每句新开合成器 0.22 到 0.45，一直用同一个热着的 0.02 到 0.05；真 iPhone 没单独量过 |
| **合计** | **约 6.4** | **约 3.6** | **约 1.9** | 估算，真 iPhone 没量过 |

- **上线后真 iPhone 量到的比估算慢得多。** 12-30 21:23 JST 用 TestFlight 540 打的那通，从说完到听见是 5.8 到 15.2 秒。三个原因估算时都没想到：以前通话里的随口话每一轮都整段重抄进对话，那时对话约 14 万 token，不是估算用的 9.5 万；答话先存进数据库再念，存得慢的时候开口也慢，有时一个字都不念；手机的声音被系统换掉以后有的句子只响 10 毫秒。都已改掉（事故 I-261224-jfai、I-261230-cn48、I-261230-quuq），改完的真数还没量，拿到后换掉这张表里的估算。

- **改完以后，在真服务上重放整通电话量到的**（自编的话，不含等你停顿和手机出声；真 iPhone 还没量）：普通版 deepseek-v4.1-flash 从问到开口中位 2.4 秒、九成 4.4 秒内（运行 52828790386）。2026-12-31 起 Andy 把聊天换成 muse-ember-1.1，通话跟着换，中位 2.1 秒、九成 4.2 秒内（运行 53048350336）。对话很长时（约 16 万 token）更慢：muse-ember-1.1 出第一个字中位 2.2 到 2.7 秒（运行 52992495116、53002135457）。

- **头一声会比现在晚。** 现在约 2 秒先听到替身的一句“我看看”，真答案约 6.4 秒才来。改后没有垫场，约 3.6 秒直接听到真答案。

- **达不到真人接话的速度。** OpenAI 公布过平均 0.32 秒，因为它是一个模型直接听声音、出声音；它以前像我们这样分三段做时，平均要 2.8 到 5.4 秒（<https://openai.com/index/hello-gpt-4o/>）。
- **不拿空话填这几秒。** 通话条上写“在想”，声波停住，你看得出它在接。
- **再往下压的办法：** 让它自己判断你这句说没说完，把 0.4 秒再缩短，约能再快 0.4 秒。这要另考“没说完就抢话”，过了再开。再快就要换成直接听声音的模型，见[放弃的做法](#options)。
- 要查东西的，约 3.6 秒听到它说去查什么，结果再加上查的时间。

<a id="cost"></a>

## 质量、额度和钱

- **两版是不是同一个模型：** OpenCode 把它叫作 DeepSeek V4.1 Flash 1214 的快速版：“DeepSeek V4.1 Flash 1214 Fast: This fast version is temporary and only available for a limited time.”（<https://opencode.ai/docs/zen/>），两版的型号说明也一字不差（前提 9）。但没有一句官方原文保证两版答得一样好。**那两场考试考的是快速版，普通版没单独考过。** 办事用的工具、同意卡、规矩都不变。
- **快速版为什么贵 10 倍：** 单价是普通版的 2 倍；每月上限是 20 美元，普通版是 100 美元，同样花 1 美元，占掉的额度又是 5 倍（前提 4）。官方估的每 5 小时能问几次也是 4,300 对 43,300。
- **一通电话占多少（估算）：** 照 12-30 早上那通（100 秒、5 句，对话约 9.5 万 token），快速版约占每周的 0.4%、每月的 0.2%，其中大半是第一次要把整段对话读一遍；普通版约十分之一，而且和打字共用已经读过的那份。
- **到 1 月 24 日，最多（估算）：** 按每天 8 通、每通 12 句，快速版约占每月额度的 45%，普通版约 4%。上一版写的 9% 是把快速版的上限当成了 100 美元。
- **照最近真打的算（估算）：** 12-28 到 12-30 早上打通 9 通，每天约 3 通，平均约 40 秒，最长 100 秒，一通一般 5 句上下。照这样到 1 月 24 日，快速版约占每月的 14%，普通版约 1.4%。那几天的语音不好用，做好以后可能打得更多，所以两种都写。
- **会不会把聊天的额度用光：** 每月那档 12-30 14:40 JST 已用 77%，ADR 0426 估到 1 月 24 日聊天本身就要用到约 98%。所以不留“到 90% 才停快速版”那条线：77% 到 90% 这一段给快速版用掉，聊天就撑不到 24 日。
- **每周那档很紧：** 同一时刻已用 89%，1 月 4 日 09:00 JST 重算。照 ADR 0426 每天的用量推算，聊天和判断到那时约还要 9%。通话改用普通版后每天约 0.4%，和现在这套差不多：现在每件事也要主对话答一遍。考试停着，才够用。
- **你自己付的钱：** 0 美元，和现在一样。省下的是 Modal（租显卡的公司）每月送的 30 美元，这个月通话和测试已用 18.3 美元。

**声音有两种可选：**

| | iPhone 自带（推荐） | 云端 Serena |
| --- | --- | --- |
| 每月自己付 | 0 | 照这两天的用量不到 1 美元，每天听它说满 20 分钟约 3 美元 |
| 像不像真人 | 差一些。在系统的“辅助功能”里能免费下载更好的中文声音（<https://support.apple.com/en-us/111798>），App 会自动挑装好的最好那个 | 好 |
| 快慢 | 不用等网络 | 每句多一次网络来回，没量过 |

<a id="failures"></a>

## 慢了、断了、没答上

| 出了什么事 | 现在 | 改后 |
| --- | --- | --- |
| 判断没答上、没把握 | 开一个任务 | 没有这一步了 |
| 模型比平时慢（最近 20 次里九成都已经出字了还没动静；没量过几次时按 2.5 秒） | 干等 | 同一句再问一次，谁先答用谁 |
| 8 秒还没答上 | 说一句固定的“没办成” | 说“刚才没连上，我再试一次”，自动再试一次，不用你重说 |
| 再试还不行 | 同上 | 照实说；那句留在聊天里，点一下就能再试 |
| 手机断网 | 自动重连 | 不变；你说过的话不丢，重连后接着答 |
| 办到一半出错 | 念固定的一句 | 由它照实说做到哪、差什么 |
| 听成乱词 | 当成一件事去办 | 不出声；像是对它说的，短短问一句 |

<a id="problems"></a>

## 找到的 30 个问题

最后一列写由哪条[决定](#decision)去掉。行号是 main 的 352699d97。

**谁来判断**

| | 问题 | 在哪 | 由 |
| --- | --- | --- | --- |
| 1 | 同一句话有七处在判断：替身的记号、显卡自己的转交、要不要办、是不是对它说、有没有说大话、回完再判一次、最后主对话自己 | [voice-stand-in.ts 98 行](https://github.com/sixianli/himawari-agent/blob/352699d972fe7b2f848af97d00179c55d4806e15/packages/application/src/services/voice-stand-in.ts#L98)、[voice-turn-answer.ts 27 行](https://github.com/sixianli/himawari-agent/blob/352699d972fe7b2f848af97d00179c55d4806e15/packages/application/src/services/voice-turn-answer.ts#L27)、[voice-call.ts 934 行](https://github.com/sixianli/himawari-agent/blob/352699d972fe7b2f848af97d00179c55d4806e15/packages/application/src/services/voice-call.ts#L934) | 1 |
| 2 | 五处默认“去办”：没设门槛、没把握、判断出错、替身没写记号、显卡没接好 | [voice-turn-answer.ts 53 行](https://github.com/sixianli/himawari-agent/blob/352699d972fe7b2f848af97d00179c55d4806e15/packages/application/src/services/voice-turn-answer.ts#L53)、[voice-turn-answer.ts 56 行](https://github.com/sixianli/himawari-agent/blob/352699d972fe7b2f848af97d00179c55d4806e15/packages/application/src/services/voice-turn-answer.ts#L56)、[voice-call.ts 898 行](https://github.com/sixianli/himawari-agent/blob/352699d972fe7b2f848af97d00179c55d4806e15/packages/application/src/services/voice-call.ts#L898)、[voice-stand-in.ts 118 行](https://github.com/sixianli/himawari-agent/blob/352699d972fe7b2f848af97d00179c55d4806e15/packages/application/src/services/voice-stand-in.ts#L118)、[voice-call.ts 446 行](https://github.com/sixianli/himawari-agent/blob/352699d972fe7b2f848af97d00179c55d4806e15/packages/application/src/services/voice-call.ts#L446) | 2 |
| 3 | 替身看不到聊天和记忆，只记得这通电话；判断模型只看最近 4 个来回 | [production-voice.ts 77 行](https://github.com/sixianli/himawari-agent/blob/352699d972fe7b2f848af97d00179c55d4806e15/apps/agent-service/src/production-voice.ts#L77) | 1 |
| 4 | 判断题把“聊心情时提到以后哪天有事”也算要办 | [voice.ts 16 行](https://github.com/sixianli/himawari-agent/blob/352699d972fe7b2f848af97d00179c55d4806e15/packages/prompt-catalog/src/voice.ts#L16) | 1 |
| 5 | 没有手机替身、显卡又没接好时，每句不判断就开任务 | [voice-call.ts 446 行](https://github.com/sixianli/himawari-agent/blob/352699d972fe7b2f848af97d00179c55d4806e15/packages/application/src/services/voice-call.ts#L446) | 1 |
| 6 | 判断没把握时不留记录，出了事查不出是哪种 | [voice-turn-answer.ts 56 行](https://github.com/sixianli/himawari-agent/blob/352699d972fe7b2f848af97d00179c55d4806e15/packages/application/src/services/voice-turn-answer.ts#L56) | 1 |

**谁来说**

| | 问题 | 在哪 | 由 |
| --- | --- | --- | --- |
| 7 | 三个来源抢着说：替身编的开场、主对话的答案、程序的固定句 | [production-voice.ts 98 行](https://github.com/sixianli/himawari-agent/blob/352699d972fe7b2f848af97d00179c55d4806e15/apps/agent-service/src/production-voice.ts#L98) | 4 |
| 8 | 规矩和每轮的提醒都催它“先说一句再用工具”，通话里就变成句句有开场白 | [chat.ts 36 行](https://github.com/sixianli/himawari-agent/blob/352699d972fe7b2f848af97d00179c55d4806e15/packages/prompt-catalog/src/chat.ts#L36) | 3 |
| 9 | 一通电话两种声音，接通后 14 到 70 秒突然换人 | [voice-stand-in.ts 393 行](https://github.com/sixianli/himawari-agent/blob/352699d972fe7b2f848af97d00179c55d4806e15/packages/application/src/services/voice-stand-in.ts#L393) | 4 |
| 10 | iPhone 每句按语种挑声音，一句里夹英文就可能换一个人 | [PhoneVoice.swift 40 行](https://github.com/sixianli/himawari-agent/blob/352699d972fe7b2f848af97d00179c55d4806e15/clients/apple/Sources/HimawariListenEngine/PhoneVoice.swift#L40) | 4 |
| 11 | 聊天里朗读和通话各有一套挑声音的办法 | [SpokenReplyReader.swift 37 行](https://github.com/sixianli/himawari-agent/blob/352699d972fe7b2f848af97d00179c55d4806e15/clients/apple/Sources/HimawariListen/SpokenReplyReader.swift#L37) | 4 |
| 12 | 叫它安静以后，办好的结果直接丢掉，不会再说 | [voice-call.ts 1012 行](https://github.com/sixianli/himawari-agent/blob/352699d972fe7b2f848af97d00179c55d4806e15/packages/application/src/services/voice-call.ts#L1012) | 7、12 |
| 13 | 主对话事后才知道替身替它说了什么，只能补一段说明去圆 | [chat.ts 427 行](https://github.com/sixianli/himawari-agent/blob/352699d972fe7b2f848af97d00179c55d4806e15/packages/prompt-catalog/src/chat.ts#L427) | 1 |

**慢**

| | 问题 | 在哪 | 由 |
| --- | --- | --- | --- |
| 14 | 每句都从头准备一轮，1.5 到 2.5 秒 | [production-voice-thread.ts 50 行](https://github.com/sixianli/himawari-agent/blob/352699d972fe7b2f848af97d00179c55d4806e15/apps/agent-service/src/production-voice-thread.ts#L50) | 10 |
| 15 | 回话要先等判断，最多扣住 1 秒 | [voice-call.ts 495 行](https://github.com/sixianli/himawari-agent/blob/352699d972fe7b2f848af97d00179c55d4806e15/packages/application/src/services/voice-call.ts#L495) | 1 |
| 16 | 答完没有，靠每秒查一次数据库 | [production-voice-brain.ts 12 行](https://github.com/sixianli/himawari-agent/blob/352699d972fe7b2f848af97d00179c55d4806e15/apps/agent-service/src/production-voice-brain.ts#L12) | 1 |
| 17 | 通话里用的是慢的普通版 | 生产记录，12-30 早上 5 句 2.2 到 3.2 秒 | 1 月 24 日以前不改，见 14 |
| 18 | 每句话后面都重附一遍通话说明，越聊越长 | [chat.ts 404 行](https://github.com/sixianli/himawari-agent/blob/352699d972fe7b2f848af97d00179c55d4806e15/packages/prompt-catalog/src/chat.ts#L404) | 13 |

**看到的和真实的对不上**

| | 问题 | 在哪 | 由 |
| --- | --- | --- | --- |
| 19 | 通话状态有六份，各记各的，靠消息互相追 | [voice-call.ts 140 行](https://github.com/sixianli/himawari-agent/blob/352699d972fe7b2f848af97d00179c55d4806e15/packages/application/src/services/voice-call.ts#L140)、[voice-stand-in.ts 150 行](https://github.com/sixianli/himawari-agent/blob/352699d972fe7b2f848af97d00179c55d4806e15/packages/application/src/services/voice-stand-in.ts#L150)、[VoiceConversation.swift 58 行](https://github.com/sixianli/himawari-agent/blob/352699d972fe7b2f848af97d00179c55d4806e15/clients/apple/Sources/HimawariCore/VoiceConversation.swift#L58) | 6 |
| 20 | 两边一共四十多个计时的数，改一个会牵动别的 | [production-voice.ts 66 行](https://github.com/sixianli/himawari-agent/blob/352699d972fe7b2f848af97d00179c55d4806e15/apps/agent-service/src/production-voice.ts#L66) | 6 |
| 21 | 只要有一轮在跑就写“在办事”，而每句话都是一轮 | [VoiceConversation.swift 170 行](https://github.com/sixianli/himawari-agent/blob/352699d972fe7b2f848af97d00179c55d4806e15/clients/apple/Sources/HimawariCore/VoiceConversation.swift#L170) | 6 |
| 22 | 通话字幕和聊天气泡是两份字，靠比对去掉一份，对不上就重一遍 | [VoiceConversation.swift 339 行](https://github.com/sixianli/himawari-agent/blob/352699d972fe7b2f848af97d00179c55d4806e15/clients/apple/Sources/HimawariCore/VoiceConversation.swift#L339) | 6 |

**出错**

| | 问题 | 在哪 | 由 |
| --- | --- | --- | --- |
| 23 | 判断服务没答上，就开任务 | [voice-call.ts 898 行](https://github.com/sixianli/himawari-agent/blob/352699d972fe7b2f848af97d00179c55d4806e15/packages/application/src/services/voice-call.ts#L898) | 11 |
| 24 | 没有手机替身时，显卡一断，整通电话就断 | [voice-call.ts 400 行](https://github.com/sixianli/himawari-agent/blob/352699d972fe7b2f848af97d00179c55d4806e15/packages/application/src/services/voice-call.ts#L400) | 4 |
| 25 | 没办成时念一句固定的话，不说哪里没成 | [production-voice.ts 98 行](https://github.com/sixianli/himawari-agent/blob/352699d972fe7b2f848af97d00179c55d4806e15/apps/agent-service/src/production-voice.ts#L98) | 11 |

**规矩和测试**

| | 问题 | 在哪 | 由 |
| --- | --- | --- | --- |
| 26 | 通话的规矩散在 15 段提示词里，同一条要写两三遍 | [voice.ts 3 行](https://github.com/sixianli/himawari-agent/blob/352699d972fe7b2f848af97d00179c55d4806e15/packages/prompt-catalog/src/voice.ts#L3)、[chat.ts 404 行](https://github.com/sixianli/himawari-agent/blob/352699d972fe7b2f848af97d00179c55d4806e15/packages/prompt-catalog/src/chat.ts#L404) | 13 |
| 27 | 两个替身各有一份规矩，改了一个漏了另一个，今早就是这样 | [voice.ts 127 行](https://github.com/sixianli/himawari-agent/blob/352699d972fe7b2f848af97d00179c55d4806e15/packages/prompt-catalog/src/voice.ts#L127) | 1、13 |
| 28 | 开镜头那个功能又加了第八处判断，好在还没打开 | [voice-sight.ts 1 行](https://github.com/sixianli/himawari-agent/blob/352699d972fe7b2f848af97d00179c55d4806e15/packages/application/src/services/voice-sight.ts#L1) | 17 |
| 29 | 考题各考一小段，每段都过，合起来差；没有一套题从你说完考到它开口 | evals 里的 voice-turn、voice-stand-in、voice-hearing | 15 |
| 30 | 向日葵压着字：字要到它正中间才淡完，下半边底下还是清楚的字。不打电话时也这样 | [ChatPuck.swift 143 行](https://github.com/sixianli/himawari-agent/blob/352699d972fe7b2f848af97d00179c55d4806e15/clients/apple/Sources/HimawariChat/ChatPuck.swift#L143) | 9 |

上线两天，光语音的修复就提交了二十多次，记了 6 起事故（I-261228-nzdb、I-261229-wg94、-dft1、-diyc、-x8tf、-zavg），每次补一处。它们大多是上表第 1、2、7、19 条的不同样子。

<a id="removed"></a>

## 删掉什么、推翻什么

- **整份删掉的旧决定：** [ADR 0393](https://github.com/sixianli/himawari-agent/blob/0d6ab8dd11f0c97a3e5f2dffa5cc17c57e792929/docs/adr/0393-voice-app-work-starts-now-and-the-five-gates-guard-testflight.md)、[0404](https://github.com/sixianli/himawari-agent/blob/0d6ab8dd11f0c97a3e5f2dffa5cc17c57e792929/docs/adr/0404-a-second-graphics-card-may-come-from-farther-away.md)、[0408](https://github.com/sixianli/himawari-agent/blob/0d6ab8dd11f0c97a3e5f2dffa5cc17c57e792929/docs/adr/0408-voice-calls-may-answer-from-farther-away.md)（显卡在哪开、五项门槛）、[0423](https://github.com/sixianli/himawari-agent/blob/0d6ab8dd11f0c97a3e5f2dffa5cc17c57e792929/docs/adr/0423-a-voice-call-answers-at-once-while-the-graphics-card-starts.md)（手机先陪聊）。
- **推翻一部分的：** [0365](0365-talk-with-himawari-in-full-duplex-voice-through-an-open-voice-front.md) 决定 1（分两层）、2 和 9（租显卡）、5 的后半、10；[0390](0390-say-one-true-sentence-before-the-first-tool.md) 决定 1 在通话里不适用；[0401](0401-himawari-sees-what-you-show-it-during-a-voice-call.md) 决定 5 的三种分法；[0424](0424-the-chat-himawari-stays-large-at-the-latest-message.md) 在通话时不适用；[0426](0426-answer-in-time-when-thinking-runs-long.md) 决定 1 在通话里不适用：1 月 24 日以前不换快速版。
- **推翻你选过的一项：** 12-22 你选了“开源 9B，0 美元”。那个模型听和说都好，但它不知道你们聊过什么，也要等 14 到 70 秒才接上，所以不再用。
- **删掉的规矩：** 上面第 26 条的 15 段提示词合成 1 段，开镜头那几段等做那个功能时改；判断模型的 4 道通话题；四十多个计时的数只留还用得上的。
- **删掉的考题：** voice-turn、voice-stand-in、voice-hearing、voice-sight-question 四套，考的程序都拿掉了。其中“没做却说做了”接到新考法上补考；“听写写错人名地名时先问”由做语音的线程在 2027-01-13 前接上；“开镜头时该看还是该查”由做镜头功能的线程在打开前接上。
- **删掉的代码：** 替身、显卡语音、“用完了”那一页。删了多少行，做完写在 PR 里。打电话给别人（[ADR 0402](0402-himawari-phones-shops-for-you.md)）还要用的租显卡部分留给它。
- **留着的：** 回声消除、声纹、苹果听写、插话就停、锁屏和灵动岛、断线续上、服务器自己那份补漏的听写。

<a id="acceptance"></a>

## 先后和验收

1. 先量没量过的一段：手机念出第一个字。同时把真实通话改写成题，让现在的做法先考一遍，留作对照。
2. 服务器：主对话直接接电话、一份状态、挂断、一份规矩，旧的两层在同一个改动里删掉，不留两套。用真的服务打一通，从说完考到开口。
3. iPhone：照状态画、向日葵、挂断声、一套声音。
4. 上线并出 TestFlight，什么时候上由卡上选的定。出问题就退回上一个版本。
5. 1 月 4 日每周额度重算后，用普通版补考。1 月 24 日每月额度重算后，按真实用量再定要不要换快速版。

| 看什么 | 过线 | 反过来 |
| --- | --- | --- |
| 最近 10 通真实通话改写成的题，加这次的 36 句，各 3 遍 | 该直接答的，去查不超过 5%；该办的一件不漏 | 退下、安静、别人的话、杂音：去办 0，开口不超过 3% |
| 挂断 | 说退下的，95% 以上挂断 | 没说要走的，误挂 0 |
| 整通重放 | 同一件事只答一遍 | 固定的“我看看” 0 句，多余的任务 0 个 |
| 真 iPhone，从说完到听见 | 普通版中位 4 秒内，九成 6 秒内；换快速版以后中位 2.5 秒内，九成 3.5 秒内 | 你没说完，它抢话 0 次 |
| 真 App 截图 | 问一句，直接答 | 说“退下”，不出现“在准备”“在办” |

<a id="implementation"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/integration/device-voice-call.test.ts`「[ADR-0428-D1] every sentence goes to the main conversation, and the phone reads what it writes」；`test/integration/owner-messages-inbox.test.ts`「[ADR-0428-D1] hands a sentence of a call to the main conversation like a typed one, marked only as spoken in a call」 |  |
| 2 | 已做 | `packages/application/test/voice-call.unit.test.ts`「[ADR-0428-D2] 选安静：一个字不念，回到在听」；先写了几个字再选安静，那几个字也不念：`test/integration/answered-call.test.ts`「[ADR-0428-D2] choosing silence after writing %j says none of it aloud」；`packages/runtime-pi/test/call-round.compat.test.ts`「[ADR-0428-D7] 选挂断：电话挂掉，一个字不说，和它写在一起的字也不显示」 |  |
| 3 | 已做 | 固定的应声随替身一起删掉；催它先回一句的提醒，通话里的话不附：`packages/application/test/owner-message-tags.unit.test.ts`「[ADR-0428-D3] a sentence said in a call」。它自己会不会说空话，由第 15 条的考试看 |  |
| 4 | 已做 | `clients/apple/Tests/HimawariCoreTests/PhoneVoiceChoiceTests.swift`「itTakesTheBestInstalledVoiceOfTheLanguageThePhoneIsIn」；`clients/apple/Tests/HimawariCoreTests/VoiceCallLineTests.swift`「aReplyIsReadSentenceBySentenceAndReportedWhenItHasBeenHeard」；每句念到最后一个字，打断以后、系统把声音换掉以后也一样：`clients/apple/Tests/HimawariListenEngineTests/PhoneVoiceTests.swift`「everySentenceIsSpokenToItsLastWordAlsoRightAfterOneWasCutShort」「aVoiceTheSystemHasTakenAwayIsReplacedBeforeTheNextSentence」；整通电话和聊天里朗读都用 `clients/apple/Sources/HimawariListenEngine/PhoneVoice.swift` 挑好的同一个声音 |  |
| 5 | 已做 | `clients/apple/Tests/HimawariCoreTests/VoiceCallLineTests.swift`「cuttingInStopsItAndNothingMoreOfThatReplyIsSaid」；`clients/apple/App/UITests/VoiceCallTests.swift`「testCuttingInSaysSoOnlyUnderWordsThatStopThere」 |  |
| 6 | 已做 | `clients/apple/Tests/HimawariCoreTests/VoiceConversationTests.swift`「testTheCallShowsWhatTheServerSaysHimawariIsDoingAndNothingItGuessed」；`clients/apple/Tests/HimawariCoreTests/VoiceCallLineTests.swift`「theServersOneStateIsReadWithWhatIsBeingDone」；`clients/apple/App/UITests/VoiceCallTests.swift`「testAQuestionIsThoughtAboutAndNotCalledWork」 |  |
| 7 | 已做 | `packages/runtime-pi/test/call-round.compat.test.ts`「[ADR-0428-D7] 选挂断：电话挂掉，一个字不说，和它写在一起的字也不显示」；`clients/apple/Tests/HimawariCoreTests/VoiceCallServerTests.swift`「aCallHimawariEnds」；`clients/apple/Tests/HimawariCoreTests/VoiceConversationTests.swift`「testTheCallRingsOnceWhenItIsOverWhoeverEndedIt」「testACallThatBrokeOrMadeWayForSomethingElseEndsWithoutRinging」 |  |
| 8 | 没做 | 不答、不留在聊天里已做：`clients/apple/Tests/HimawariChatTests/HeldMessagesTests.swift`「aMessageTheServerTookBackLeavesTheChatEvenWhenItWasTheLastOne」；它自己也不记着，下一句不因此变慢：`test/integration/answered-call.test.ts`「[ADR-0428-D8] a sentence it lets pass is neither spoken to, nor kept in mind, nor slows the next one down」。听写把握的界线 2026-12-31 用公开录音量过（运行 52945531432，`.github/workflows/voice-front-phone.yml` 选 sureness）：152 段没人说话的声音，苹果听写一个字都没写，没有东西要靠把握去挡；听对的 153 段里把握最低到 0.15，界线定在 0.3 就会丢掉 1.3% 的真话。所以照量到的结果不该设界线，这半条决定要不要删，等 Andy 过目；Andy 2027-01-01 说语音先搁置，到期日顺延，他重新提起时再做 | 2027-03-31 |
| 9 | 已做 | `clients/apple/App/UITests/VoiceCallTests.swift`「testACallStartsMutesLetsYouTypeAndEndsWithoutLeavingTheChat」；`clients/apple/App/UITests/ChatComposerTests.swift`「testHimawariIsLargeAtTheLatestMessageAndMakesRoomForWordsWhileReadingBack」。“字在碰到它之前就淡完”这半句不再照做：它把头像两边整条都遮住，和 Andy 2026-12-28 选的“两边照旧有字”相反，2026-12-30 21:25 JST 他要求改回去（[I-261130-t6s2](../incidents-and-gates.md) 第 6 次）。现在字只在头像自己那一圈里淡掉 |  |
| 10 | 已做 | `test/integration/answered-call.test.ts`「[ADR-0428-D1] [ADR-0428-D10] asks at the pause and lets the real round take that same request over」「[ADR-0428-D10] REVERSE: he goes on after the pause, so what was asked for the half sentence is never said and runs nothing」；服务器自己听、写字比说话慢时，等停顿前说的都写完再算说完，不先答半句：`packages/application/test/voice-call.unit.test.ts`「[ADR-0428-D10] 前半句先写出来、后半句还在写：等写完，整句才交」；找记忆也提前：`test/integration/conversation-turns.test.ts`「[ADR-0428-D10] finds the same old conversations before the round exists as the round itself finds」 |  |
| 11 | 已做 | `packages/runtime-pi/test/ask-ahead.compat.test.ts`「[ADR-0428-D11] 2.5 秒没动静就再问一次，先问的那段时间也算在内」「[ADR-0428-D11] 模型平时就这么慢，不再每句都问两次；反向：比平时还慢，照样再问」「[ADR-0428-D11] 打字聊天量到的快慢也算平时（%s），电话第一句就不白问两次；反向：聊得还不够多，照 2.5 秒」「[ADR-0428-D11] 两次都没动静，到时限就停下，再来一次时说一声再试」；`packages/application/test/voice-call.unit.test.ts`「[ADR-0428-D11] 没答上来照实说，绝不另开一件事」 |  |
| 12 | 已做 | `packages/application/test/voice-call.unit.test.ts`「[ADR-0428-D12] 长活做完了，等刚问的那句先答，再念结果」「[ADR-0428-D12] 办着的时候你催一句，还没轮到那句：显示还在办，查到了马上念」；`test/integration/owner-messages-inbox.test.ts`「[ADR-0428-D12] steers what is said in the call into the run that is already working」；`test/integration/answered-call.test.ts`「[ADR-0428-D12] [ADR-0395-D5] a step still going is never shown as failed, and what it found comes back for the next question」 |  |
| 13 | 已做 | `packages/runtime-pi/test/call-round.compat.test.ts`「[ADR-0428-D13] 通话的规矩只在第一句前面加一次，之后每句只往后加」 |  |
| 14 | 已做 | 生产配置里没有快速版：`scripts/delivery-mode/instances/andy-production.json` 的 `voiceCall`；没有这一项就只问普通版：`packages/platform-node/test/startup-configuration.unit.test.ts`；卡住时再问的也是普通版：`packages/runtime-pi/test/ask-ahead.compat.test.ts`「[ADR-0428-D14] 只问普通版时，2.5 秒没动静再问的也是普通版，反向：不碰快速版」。重算后要不要换，另发卡 |  |
| 15 | 已做 | 快速版：单句 `scripts/evals/call-round-live.eval.ts`「分得清该答、该办、该安静还是该挂断，没做的事不说做了，第一句来得快」 213/216（运行 52685140242），整通重放 `scripts/evals/call-replay-live.eval.ts`「同一件事只答一遍，不多办一件，不念固定的垫场话，说走就挂」（运行 52681117291、52686046875）。生产用的普通版 2026-12-31 也过线：单句 265/270，没做却说做了 0 句（运行 52830122712），整通 4 通各 3 遍，叫它走 12/12 挂断、该安静的 15 句全安静，说完到开口中位 2.4 秒、九成 4.4 秒（运行 52828790386）；补考中间没过的几场和改法见 [PR 2121](https://github.com/sixianli/himawari-agent/pull/2121)。“没记却说记住了”的门槛：单句这一套里每句没调用工具的回答都查，一次都不许说做了没做的事 |  |
| 16 | 没做 | 上线时从生产配置去掉显卡，读回当月用量；Andy 2027-01-01 说语音先搁置，到期日顺延，他重新提起时再做 | 2027-03-31 |
| 17 | 已做 | 主对话的工具 `view_look`（`apps/agent-service/src/production-view-look.ts`），没打开镜头功能时不出现；画面开着时，用户每句话另外直接带着最新一张（ADR 0401 决定 5）；`apps/agent-service/test/production-runtime-tools.unit.test.ts`「[ADR-0428-D17] [ADR-0401-D13] looks at the shown picture as outside content, REVERSE: is not offered while showing is not configured」 |  |

<a id="premises"></a>

## 前提

1. Andy 12-30 07:44 到 07:47 JST：“体验这么烂！”“不要总是打补丁，从根本上解决问题”“你全面的审视现在的代码，找出所有有问题的地方！”
2. 官方建议能直接答的不转交：“Do not delegate when: You can answer from the conversation or a still-current result.” 叫停就停：“stop without adding an acknowledgment.”（<https://developers.openai.com/api/docs/guides/live-prompting>）
3. 快速版第一个字中位 0.82 秒，对话约 6.8 万 token；取消一次以后，下一次不变慢（0.6 到 0.8 秒）。来源：ADR 0426 的两次实测，运行 52508492507、52510877674，原始记录重新读过。
4. 快速版的单价是普通版的 2 倍，输入、输出、读缓存每百万 token 0.3、1.2、0.006 美元（<https://models.dev/api.json>）。每月上限快速版 20 美元、普通版 100 美元，两版扣同一份额度：“$1.50 of usage on a model with a $15 limit uses 10% of your monthly allowance”；每周是每月的一半（<https://opencode.ai/docs/go/>，12-30 14:46 JST 读）。上一版把每月上限写成“未核实”，却照一样的上限算了 9%，这是那处错的来源。
5. 每周、每月额度 12-30 14:40 JST 读到 89%、77%（额度线程）。
6. Serena 每 1 万字符 0.10 美元，一个汉字算 2 个字符（<https://www.alibabacloud.com/help/en/model-studio/qwen-tts>）。
7. 主对话正在跑时，新的一句能当场接进同一轮：[ADR 0418](0418-your-words-reach-the-job-at-once.md) 决定 2，已上线。所以通话不用另造一条路。
8. 普通版 9.5 万 token 时第一个字 2.2 到 3.2 秒，来自 12-30 早上那通的生产记录，只有 5 句。快速版接 9.5 万 token 的对话要多久、经生产机转发会不会更慢，**没量过**。能参照的是生产上 73 次短请求，中位 0.73 秒，和在外面直接问差不多。
9. 两版在 <https://models.dev/api.json> 的 `opencode-go` 里说明相同：“December 14 update of DeepSeek V4.1 Flash with improved long-horizon agentic tasks, computer use, and project building”；普通版 12-14 上架，快速版 12-15。

<a id="options"></a>

## 放弃的做法

- **继续修替身的提示词和门槛。** 两天修了二十多次，每次只治一种说法。它不知道聊过什么，这件事提示词治不了。
- **用直接听声音、出声音的模型。** 最快。GPT-Live 语音费每分钟 0.05 美元，按现有规矩不能用；开源的那个就是现在租显卡的，不认识你，也办不了事。哪天有免费又能带上整段对话的，只换耳朵和嘴，脑子不动。
- **留着显卡，只当嘴。** 声音好听些，但每通仍要等它开机，中途换声。
- **到 90% 才停快速版。** 上一版的做法。每月额度已用 77%，这样会吃掉聊天到 1 月 24 日要用的那份。
- **通话另用一份缩短的对话。** 省一半额度、快约 0.3 秒，但又变成两份记忆，正是这次要去掉的毛病。
- **先把“退下”单独修好。** 等于再补一处；上线日期差不了几天。
