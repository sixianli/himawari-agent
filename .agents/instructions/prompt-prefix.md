<a id="prompt-prefix"></a>
# 发给模型的内容：怎样最大化 KV 缓存命中

组装或修改发给模型的内容（系统提示、工具定义、历史、资料块、遮盖、压缩）之前读这份。服务方按请求开头逐字节缓存：开头任何一处变了，从那里往后全部按全价重算。每条做法的理由、一手来源和本项目的现状在 [KV 缓存规范](../../docs/kv-cache-guide.md) 和 [ADR 0303](../../docs/adr/0303-what-the-model-is-sent.md)。

<a id="contents"></a>
<a id="order"></a>
## 一、请求怎样排

1. 顺序是工具定义 → 系统提示 → 历史 → 最后一条用户消息，固定的在前、会变的在后。
2. 每轮会变的值（时间、本轮记忆、本轮资料、工具状态、运行环境说明）只放在最后一条用户消息里；系统提示和工具定义里不出现时间、路径、服务商名、额度、版本号、哈希这类值。时间每轮都附；其余每种资料在这一代（两次压缩之间）里附过、内容没变就不再附（运行环境说明按【】小节比，只附变了的小节），说明这条规矩的文字放在系统提示里，不在每轮的资料块里重复；例外只有一条：对话里还看得见没说话就先调工具的轮次时，每轮附一句“先说一句再动手”（[ADR 0410](../../docs/adr/0410-say-first-and-never-stop-to-compact.md)）（[ADR 0361](../../docs/adr/0361-each-round-attaches-only-new-or-changed-material-and-old-recalled-conversations-shrink-at-clearing.md)）。
3. 要告诉模型新情况，追加一条消息，不改系统提示。设备感知到的内容只作为 `perception_read` 的工具结果追加在末尾。

<a id="rules"></a>
<a id="append-only"></a>
## 二、已经发出的内容

4. 发过的内容（系统提示、工具定义、每一条历史消息）不改、不重排、不删，只在末尾追加。例外只有 [ADR 0303](../../docs/adr/0303-what-the-model-is-sent.md) 写明的换新、压缩和成批清理旧工具结果，用户在聊天软件里撤回消息后删掉原文（[ADR 0388](../../docs/adr/0388-ask-himawari-one-to-one-from-wechat-and-line.md) 决定 14），以及通话画面：图和手机从图里认出的字只排在那条消息最后，存历史前拿掉，前面一字不变（[ADR 0401](../../docs/adr/0401-himawari-sees-what-you-show-it-during-a-voice-call.md) 决定 12）。
5. 存历史时存实际发出的那一条，不在存之前换版本；出口遮盖是唯一例外，遮法必须确定，只取决于这条消息、它前面的内容和以前遮过的密码。

<a id="stable"></a>
## 三、同一对话里保持不变的东西

6. 系统提示和工具按对话冻结，只在 ADR 0303 列出的条件下换新一次并留记录；改了提示词文字只对新对话和压缩之后的第一轮生效（[ADR 0321](../../docs/adr/0321-prompt-changes-reach-the-main-thread-and-get-evaluated.md)）。
7. 开头的工具列表按一代冻结；一代内新加的工具（找工具搜到的、授权句柄带来的）在能追加的接口上只追加在对话末尾（`tool_addition`），在不能追加的接口上并进列表、只增不减，代价按 [ADR 0360](../../docs/adr/0360-the-main-thread-carries-only-the-tools-it-keeps-using-and-loads-the-rest-on-demand.md) 决定 1 算。不能用的工具由执行端拒绝，不从开头列表里删。`device_action`、`perception_read`、`app_action`、`skill` 的定义是固定文字，能做什么由它们的 `describe` 或 `read` 结果告诉模型；加设备动作、接新应用、加技能都不改这些定义，也不另加工具。要改这个取舍先出方案。
8. 同一对话中途不换模型、`tool_choice`，也不改变提示里有没有图片（通话画面除外，见第 4 条）。推理强度只有在模型能逐条消息带它时才中途换（ADR 0396），否则也不换；例外只有一处：想满上限收住以后，同一轮里再问的那一次关掉思考（[ADR 0426](../../docs/adr/0426-answer-in-time-when-thinking-runs-long.md) 决定 4）。换路时另一版收到的是逐字相同的请求，不算换。
9. 同一对话的请求送到同一个服务方。

<a id="deterministic"></a>
## 四、字节必须确定

10. 同样的内容每次序列化成同样的字节：JSON 键、工具、列表的顺序都固定，不依赖对象遍历顺序或数据库返回顺序。

<a id="compaction"></a>
## 五、压缩和清理

11. 必须缩短历史时集中做、少做，并在 ADR 里写明；值不值得压缩比较总输入费用，不只看命中率。
12. 压缩请求沿用原对话的系统提示和工具，只在末尾追加总结指令。
13. 清理旧工具结果要成批、少做、能取回原文；旧轮自动找回的以前对话随同一次清理换成短条，不单独清（[ADR 0361](../../docs/adr/0361-each-round-attaches-only-new-or-changed-material-and-old-recalled-conversations-shrink-at-clearing.md)）。模型还没读过的结果不清。

<a id="side-calls"></a>
## 六、后台调用

14. 整理记忆、判断邮件、起标题这类调用也是固定指令在前、本次数据在后、当前时间这类值最后。要读整段对话的辅助调用尽量沿用父对话的开头；开头相同的并发请求，等第一个开始返回再发后面的。

<a id="gate"></a>
## 七、检查

`npm run check:prompt-prefix` 用真实的 Pi 适配器和出口遮盖跑多轮对话，查每次请求是否以前一次请求开头，并带反向用例。新加的组装路径要在 `packages/runtime-pi/test/prompt-prefix.compat.test.ts` 里加用例。生产上命中率低时服务日志写 `cache.follow_up_low_hit`。

<a id="before-you-change"></a>
## 八、改动前先问自己

- 这个改动会不会让模型已经见过的请求开头变化？会，就停下来出方案，Andy 同意才动工。
- 我加的值每轮都一样吗？不一样，它只能放在最后一条消息里。
- 我是不是在存历史之前处理了消息？处理后的结果必须和发出去的完全一样。
- 我加进去的列表或 JSON，顺序是不是固定的？
- 这个改动会不会让同一对话换模型、换服务方，或者增删工具？
