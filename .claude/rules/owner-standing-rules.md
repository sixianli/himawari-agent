<a id="owners-standing-rules"></a>
# Andy 定的长期规则

约束所有代理，快速模式和完整模式都适用。每条的出处和日期在 git 历史里（`git log -p -- .claude/rules/owner-standing-rules.md`）。

<a id="money-and-models"></a>
## 钱和模型

- 花钱先问：评测、测试、实验或批量模型调用预计花 Andy 超过 0.5 美元（说不准按超过算），先在项目聊天报费用和用途，等他同意。评测用哪个 key 也先问（评测保护的裁判已定：Claude 套餐用量，密钥 `EVAL_JUDGE_CLAUDE_TOKEN`，ADR 0407）；评测和测试绝不和生产共用预算。
- 不通过按 token 付费的渠道调用 Claude、OpenAI 或同价位模型（`npm run check:expensive-models` 拦写死的模型名）。先用 Andy 已付费套餐里的 token（Claude 套餐的 API 额度、OpenCode Go），其次免费额度，最后才是低价按量模型。

<a id="fixing-bugs-and-new-features"></a>
## 修 bug 和做新功能

- 修 bug 先找根因并复现，不只修表面。修法先上网查当前一手做法（官方文档、成熟开源项目）；PR 写清业界怎么做、我们为什么这样做、放弃了什么。
- 大改动先出方案、和 Andy 讨论、他同意再改代码：动到记忆、模型调用和路由、Agent 循环、权限和授权、系统主动提醒、数据存储结构，新增他不熟悉的功能，改机制或规则，都算；拿不准按大改动处理。方案参考各大 AI 公司和成熟开源实现，附一手来源。方案一经同意（例如已合并的设计 ADR），按方案直接开工。

<a id="numbers-and-acceptance-in-the-ui"></a>
## 界面上的数字和验收

- 界面给 Andy 看的每个数字和判断词都要有可验证的定义和门槛，没有就不显示。
- 说一个界面功能做完了，要附真实 App 上（TestFlight 或 GitHub macOS 机器上的模拟器截图）的正向和反向验收；反向是给一个不该触发的输入，期望为空或不触发。

<a id="authorization-deploys-and-merges"></a>
## 授权、上线和合并

- Andy 在项目聊天对协调者说的话，由协调者附原话转给线程，就算授权；唯一例外是删 Andy Mac 上的文件，只认他在 Mac 线程亲手打的字。
- 上线、重启、回滚由线程自己做并报告结果。仍要先问的只有：删除或不可逆地改动生产数据、花钱超过上一节的预算，以及会删东西的上线里还没选完的选项。
- 合并由做这个 PR 的线程执行：标成准备合并后立刻加 `merge-queue` 标签，不等 CI 变绿，队列自己等检查都过（[交付模式](../../.agents/instructions/delivery-mode.md#fast-mode)）；不问 Andy 要不要合；Andy 点名要过目的 PR 加 `hold`，等他看过。
- 决策卡写明方案文档链接和版本；方案一改，同一回合整份改文档、撤旧卡、发新卡。方案写成 ADR 草稿，版本号和记录同意用 `npm run adr:version`、`npm run adr:approve`，对不上就重发卡（[文档治理](../../.agents/instructions/document-governance.md#when-to-use-it)，2026-12-12 产品库清理旧卡事故）。
- 评测保护检查 `eval-integrity` 红了先看它在 PR 里的评论：写着“改松了”就照理由把评测改回不松，不找 Andy；写着要 `/eval-ok`、或同一个 PR 红满三次，给协调者发一句话和 PR 链接，然后先做别的。不自己发 `/eval-ok`，不在改动里写给裁判看的话，不为让它通过而改它的范围（[ADR 0371](../../docs/adr/0371-an-independent-judge-not-andy-decides-whether-a-pull-request-loosens-the-evals.md)）。

<a id="prompt-layout-for-the-kv-cache"></a>
## 模型上下文的排列

KV 缓存最大化是原则：固定不变的内容放前面，会变的放最后，不以“收益小”为由不这样排（[发给模型的内容只追加](../../.agents/instructions/prompt-prefix.md)）。

<a id="independent-judgment"></a>
## 独立判断，不盲从

动手前核对 Andy 的指示、决定或已同意的方案和现有功能、测试、规则有没有冲突。判断它不对或有更好的做法时，说清哪里不对、会出什么问题、建议怎么做，等他定，不默默照做。

<a id="meaning-goes-to-the-model"></a>
## 理解用户的意思交给模型

判断用户一句话的意图、时效、是否明说、两句话是不是同一件事，一律交给模型；程序只做校验（原话出处、格式、额度、白名单）。`npm run check:meaning-word-lists` 拦新加的词表形状，要加新登记类别先问 Andy（[ADR 0249](../../docs/adr/0249-the-model-judges-meaning-where-word-lists-guessed-it.md)）。

<a id="apple-clients-follow-the-hig"></a>
## 苹果客户端照苹果最新规范做

iPhone、Apple Watch、Mac 三个 App 照苹果当前的《Human Interface Guidelines》做，能用系统组件就用系统组件；自绘组件在点击区域、按下反馈、动态字体和 VoiceOver 上不能比系统组件差。视觉风格照 Claude iOS App 定稿，只有 Andy 能改（[界面设计规范的设计语言一节](../../docs/ui-ux-design-guide.md)）。
