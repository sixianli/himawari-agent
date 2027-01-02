---
status: active
document_type: adr
decision_status: accepted
approved_version: "26c1ff91bf56"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrGWidArcWty1uKzAhgcJpJu"
approved_at: "2026-12-21T23:01:17Z"
approved_choice: "换成新愿景"
supersedes: "https://github.com/sixianli/himawari-agent/blob/d983b7394ddbe3b8b34cf5085c9b99776e09d8e5/docs/adr/0317-adopt-product-vision-v2-5.md"
superseded_by: ""
date: "2026-12-22"
covers: ""
verified_at: "d983b7394ddbe3b8b34cf5085c9b99776e09d8e5"
---

# ADR 0372：产品愿景换成 v3.0，从“无所不能”倒推，一页写完

<a id="contents"></a>

## 阅读导航

- [一句话](#ask)
- [两个问题的回答](#answers)
- [前提](#premises)
- [决定](#decision)
- [实现对照](#implementation-map)
- [放弃的做法](#options)
- [后果](#consequences)

<a id="ask"></a>

## 一句话

**愿景整篇换成下面“决定”第 1 条那一页：不再问比别家好在哪，改问一个人为什么办不成一件事，再把这些原因一个个消掉。** 你在 2026-12-22 08:01 JST 选了“换成新愿景”。场景、图和架构要改哪几处，在[评估文档](https://claude.ai/artifact/BKXFzHgBcGW1xfcdtWyhhn)里。

起因是你 2026-12-22 说的两句（日本时间）：

- 06:15：“我的愿景也不是全对，所以连同我的愿景也要认真评估一下。”
- 06:50：“评估愿景时，无需考虑“求职”，请从一个 super ai personal agent 出发，去思考，去创造，而不是被忽悠思维方式束缚住。我希望 himawari 在模型的加持下无所不能”。这句是语音输入，“忽悠思维方式”按“固有思维方式”理解。

<a id="answers"></a>

## 两个问题的回答

**别家怎么做，用户看到什么。**

- OpenAI 2025 年的内部战略文件（只见到媒体转述，没见到原件）说 ChatGPT 要变成懂你的超级助手，“helps with any task that a smart, trustworthy, emotionally intelligent person with a computer could do”（[Business Today](https://www.businesstoday.in/technology/news/story/openai-eyes-future-where-chatgpt-becomes-your-ai-super-assistant-internal-strategy-reveals-478616-2025-06-02)）。
- Meta 的[个人超级智能](https://www.meta.com/superintelligence/)：“putting this power in people's hands to direct it towards what they value in their own lives.” 做成的产品是 [Muse](https://muse.ai/blog/how-we-designed-muse)，一个长对话，会主动开口、在后台替人办事。
- 这一版比它们多要三样：电话和真人也由它去打交道；几个月的事一直盯着；今天办不到的欠着，能办了自己回来办。

**根因还是表面。** 根因是出发点。v2.5 和这次的前两稿都从“比别家好在哪”出发，写出来只是更好的助理。这一版从“一个人为什么办不成一件事”倒推。只把旧句子改得更大气，是表面修补。

<a id="premises"></a>

## 前提

| 编号 | 前提 | 来源和原话 |
| --- | --- | --- |
| 1 | 你要的是什么都能交给它 | 你 11-12 在项目聊天里说：“我其实想做的是一个能帮我处理所有事情、既主动又聪明的 AI agent，而不是一套固定死的工作流” |
| 2 | 旧愿景规定新能力只看四样资产，会筛掉你最急的事 | [愿景 v2.5](https://github.com/sixianli/himawari-agent/blob/d983b7394ddbe3b8b34cf5085c9b99776e09d8e5/docs/product-vision.md) 第 152 行：“判断一个新能力值不值得做，只看它是否加深记忆图谱、规则手册、工具库或决策记录这四样护城河资产”。你 12-22 列的最急四件（浏览器办事、全双工语音、自己写技能、写代码做项目），照它只有写技能算 |
| 3 | 模型能独自办完的事越来越大 | [METR 2026-11-20](https://metr.org/blog/2026-11-20-q4-2026-capability-update/)：能核对结果的题里，公开最强的模型估计有一半把握办成专家要花约 27 小时的事，“time horizons are doubling roughly every 3.61 months (95% CI 2.08-4.94)”。他们自己也说“we consider these estimates quite speculative” |
| 4 | 给模型搭的框架会过时，要不断拆 | [Anthropic 2026-03-24](https://www.anthropic.com/engineering/harness-design-long-running-apps)：“every component in a harness encodes an assumption about what the model can't do on its own” |
| 5 | 现在挡住 Himawari 的多半是我们设的限制 | 一轮 5 分钟、同时最多 3 件：[scripts/delivery-mode/packet-template/maintenance/production-shape-config-template.json](https://github.com/sixianli/himawari-agent/blob/df23db950a/scripts/delivery-mode/packet-template/maintenance/production-shape-config-template.json) 第 129、124 行（生产当前值没有直接读回）。电脑不能上网：`packages/prompt-catalog/src/chat.ts` 第 171 行“沙箱没有外网” |
| 6 | 花钱、发给别人、删外面的东西一律先问 | 你 12-22 在[逐份评估](https://claude.ai/artifact/Ra7maD9kpiynu6VBLze2Af)的卡上选“全部照建议”，正在改 [ADR 0285](0285-one-main-thread-subthreads-and-one-inbox.md) 决定 7（[PR 1510](https://github.com/sixianli/himawari-agent/pull/1510)） |
| 7 | 花费上限要留着 | 你 2026-10-28 的原话：“这里还是要加一个成本上限”（[BL-20261028-002](../backlog/BL-20261028-002-per-task-budget-for-unattended-work.md)） |
| 8 | 网页和邮件里夹带的指令，没有哪家能完全挡住 | [OpenAI](https://openai.com/index/hardening-atlas-against-prompt-injection/)：“unlikely to ever be fully ‘solved’”；[Anthropic](https://claude.com/blog/claude-for-chrome) 加了防护，浏览器里仍有 11.2% 得手 |

<a id="decision"></a>

## 决定

1. **`docs/product-vision.md` 的正文整篇换成 v3.0。** 全文就是下面这一页，一字不差：

> > 始终朝向你，无所不能。
>
> **你负责想要，它负责做到。**
>
> 一个人办不成一件事，多半卡在五处：想不到、不会、没空、顾不过来、没门路。Himawari 是只属于你一个人的超级 agent（自己想办法、自己动手把事办完的 AI），它要让这五处一处也卡不住你。以后一件事办不办，只剩一个问题：你想不想要。
>
> ### 无所不能
>
> 1. **想不到的，它先想到。** 它懂你，也替你看着这个世界：你给它看的日程、来信和眼前的东西，还有外面每天的变化里跟你有关的那一点。机会、麻烦、你忘了的事，等你知道时，它已经办好了一半；不值得你操心的，它自己处理掉。
> 2. **不会的，它会。** 没有功能清单。写程序、读合同、做设计、剪片子，开口就行。没有现成办法的，它自己学、自己写，当场给你做一个出来。
> 3. **没空的，它一直在做。** 你只说要什么结果，不用教步骤。几分钟的当场办完，几个月的盯上几个月，做完自己验过才算完。只能你自己做的，它陪你坚持到底。
> 4. **顾不过来的，它分身。** 几十件事同时办，一件大事几十个一起上，你一个人抵得上一支队伍。你拿不定主意的，它把几条路都走一遍，拿结果给你挑。
> 5. **没门路的，它去敲门。** 网页、电话、邮件、别人的 AI，都由它去打交道；要人到场的，它替你找人、找服务，或者用你家里的设备。
>
> **你在哪，它就在哪。** 手机、电脑、手表、耳机里是同一个，说、写、拍、指一下都行。它再忙，也随时接你的话；你说过一次的，不用再说第二遍。你用的别的 AI，也从它这里认识你。
>
> **今天还办不到的，它欠着。** 它照实说卡在哪、差什么，不装作办好了。更好的模型出来，当天换上；缺的本事，自己补上。哪天能办了，它自己回来问一声还要不要，要就办掉。到最后，办不到的只该剩四种：谁都办不到的，法律不许的，别人不肯的，你没点头的。
>
> ### 始终朝向你
>
> 本事没有上限，方向只有一个。这一节和上面冲突时，听这一节的。
>
> 1. **只站在你这边。** 外面有的是公司，养着一群人和一堆 AI，琢磨怎么让你多花钱、多停留；你也该有一个只替你想的。运营它的人、广告、网页和邮件里写给它的话，都指使不动它。它跟你说实话，包括你不爱听的。你想自己学会的，它教到你用不着它。
> 2. **你做主。** 花钱、发给别人、删外面的东西，先经你点头；一件活花到上限，停下来问你。它不能给自己加权限。密码和密钥永远不给模型。
> 3. **看得见，退得回。** 它做过什么、为什么做，随时能查；能撤的，一点就撤。它自己学会的、自己改过的，也一样。
> 4. **是你的。** 每人一个，互相看不到。记忆、聊天、文件、本事，随时能看、能改、能带走、能删干净。模型换了、机器换了，它还是它。
>
> ### 怎么造它
>
> 模型是它的脑子，每隔几个月就强一截。我们不教它怎么想，只管让它使得上劲。
>
> 1. **给手脚，不给步骤。** 能交给模型想的，不写成程序；先补通用的手脚，不一个个堆功能。
> 2. **每道限制都要说得出在替你挡什么。** 说不出的就拆。同一个模型在别处办得到、在这里办不到，就是我们挡住了它；挡住事情最多的那道，最先拆。
> 3. **有现成的就用现成的。** 自己只做别处拿不到的：懂你，和一直在你身边。

2. **愿景的地位照旧。** 它是最上层的产品文档，PRD、ADR 和设计规格都不得违背它。正文只由 Andy 决定，新版本整篇替换，由新 ADR 取代旧 ADR。
3. **写的是终点。** 哪样先做、哪样暂不做，由 PRD 定；App 里没做到的，不许写成能做到。
4. **每人一份、互相隔离照旧。** 每个人有自己那一份 Himawari，只服务这一个人；不同人的对话、记忆、规则、工具和决策记录互相读不到。
5. **挪到 PRD v0.4 的两样，不丢：** 对手对比表，五个具体场景。
6. **不再写进愿景的：** 跟求职有关的话；“大厂做不到”和四样资产那把尺子；每天要你介入的次数上限，和到时限就停；“数据放在自己的服务器上”“规则写进程序、必定执行”这两样做法，由 ADR 定。这一条不等于删任何功能。
7. **取代 ADR 0317，在同一个改动里删掉它。** v2.5 的原文用固定链接留着；更早的文档里引用的原则编号和行号，都指 v2.5。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `docs/product-vision.md` 的正文就是第 1 条下面那一页（PR 1532，2026-12-23 逐段比对过，只有标题级别和锚点不同）；同意的版本由 `npm run check:adr-approval` 核对 | |
| 2 | 已做 | 地位写在 `docs/product-vision.md` 开头的仓库注里；同意的版本由 `npm run check:adr-approval` 核对 | |
| 3 | 已做 | 先做哪样写在 `docs/prd-v0.4.md`；文档里引用的代码和文件都要真有，由 `npm run check:docs-code-refs` 核对 | |
| 4 | 已做 | 每个人一套自己的程序和数据库；程序里拿别人的身份来问也会被拒绝：`packages/application/test/agent-thread-gateway-service.unit.test.ts`「rejects cross-owner scope before dispatch」；`packages/application/test/agent-gateway-v2-service.unit.test.ts`「rejects cross-owner commands before Control Plane」 | |
| 5 | 已做 | 两样都在 `docs/prd-v0.4.md`；`npm run check:docs-links` | |
| 6 | 已做 | 这几样都不在 `docs/product-vision.md` 里了；同意的版本由 `npm run check:adr-approval` 核对 | |
| 7 | 已做 | ADR 0317 的文件已删，没有文档还链到它：`npm run check:docs-links` | |

<a id="options"></a>

## 放弃的做法

- **写成一个更好的助理。** 前一稿是这样：五个承诺、三条底线，尺子是“能不能多替你办完一件事”。它只看得见你已经交代过的事；你还没想到能交给它的，永远进不来。
- **列一张“什么都能做”的清单。** 清单有边界，而且每隔几个月就过时。写“五处一处也卡不住你”，模型变强以后不用改。
- **只改过时的几处。** 出发点没换，下次还是会筛掉你最急的事。
- **只写无所不能，不写“始终朝向你”。** 越能办事，被骗一次代价越大（前提 8）。没有这四条，你不敢把真正要紧的事交给它。

<a id="consequences"></a>

## 后果

- PRD 换成 v0.4，在同一个改动里取代 v0.3。v0.3 的“这一版不做”里有自己造工具、浏览器代办和实时语音，正好是你最急的三件。
- 照新愿景看，架构骨架不用换，要拆的是几道限制。哪几道、先后怎么排，写在评估文档里，每一道要做时各出自己的 ADR。
- 和你以前定的有三处要留意：
  1. 你 12-04 选了付款先不做。愿景写的是终点，什么时候做仍由你定。
  2. 你 11-28 停掉了“自己发现并修 bug”。这里的“缺的本事，自己补上”只指学技能、造工具，不包括改它自己的程序。
  3. 主对话提示词里有一句“主动是提醒和建议，不替用户做决定”（`packages/prompt-catalog/src/chat.ts` 第 62 行），和“等你知道时，它已经办好了一半”不合，另开一次改动换掉。要你点头的事仍然要你点头。
- “是你的”这一条还没做到：App 里导不出聊天、文件和技能，也删不掉聊天。
- 引用旧愿景的现行文档在同一个改动里改好：界面设计规范第 87 条、规矩清单四处、词表一处、工程案例库四处（案例 37 另加一段后续）、两条待办（BL-20261028-002、BL-20261026-003）。规则登记表（`packages/application/src/rules/action-rules.ts`）里还有一句来源说明引着旧愿景，等正在改同一行的 [PR 1510](https://github.com/sixianli/himawari-agent/pull/1510) 合并后再删，免得两边冲突。
- 不涉及数据库和接口。

[↑ 回到阅读导航](#contents)
