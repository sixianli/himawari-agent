<a id="owners-standing-rules"></a>
# Andy 定的长期规则

这些规则原先只写在 claude.ai 项目的项目指令（项目设置里写给每个新线程的一段说明）或项目记忆里。只有项目里新开的线程能读到项目指令，Andy 在 Mac 终端直接开的 Claude Code 会话读不到，所以写进仓库。它们在快速模式和完整模式下都适用，约束所有代理。

- [钱和模型](#money-and-models)
- [修 bug 和做新功能](#fixing-bugs-and-new-features)
- [界面上的数字和验收](#numbers-and-acceptance-in-the-ui)
- [授权、上线和合并](#authorization-deploys-and-merges)
- [模型上下文的排列](#prompt-layout-for-the-kv-cache)
- [独立判断，不盲从](#independent-judgment)
- [理解用户的意思交给模型，不写词表](#meaning-goes-to-the-model)
- [苹果客户端照苹果最新规范做](#apple-clients-follow-the-hig)

<a id="money-and-models"></a>
## 钱和模型

- 花钱先问：任何评测、测试、实验或批量模型调用，预计要花 Andy 的钱超过 0.5 美元时，先在项目聊天报出预计费用和用途，等 Andy 明确同意再开跑；费用说不准时，按会超过处理。例外：用 OpenCode 做的合并前代码复核和方案说法核对（`plan-claims`，把方案里关于代码现状的每句话对着代码核一遍），一个 PR 或一件方案的已花的加上这一轮预计的不超过 1 美元、全项目当天合计不超过 5 美元时不用问，超了才问；费用说不准时同样按会超过处理（Andy 2026-11-14 同意；见[代码复核](../../.agents/instructions/model-review.md#code-review)）。脚本只拦一个 PR 或一件方案的 1 美元，拦不了全项目每天 5 美元：每天的复核和核对花费由协调者用 `node scripts/model-review/opencode-review.mjs --spend-day` 汇总报给 Andy（只算这个工作区里已有的账本，别的分支上还没合进来的不在内，所以先合最新 `main` 再看），当天合计会超过 5 美元时由协调者先问。
- 评测用哪个 key（API 密钥），评测之前先问 Andy。评测和测试绝不和生产共用预算：曾有一次评测花光了 Vercel 账号的预算，生产因此中断。
- 禁用贵模型：任何场景（生产、评测、裁判、测试、实验、后台任务）都不得通过按 token 付费的渠道（例如 Vercel、OpenRouter）调用 Claude、OpenAI 或同价位的模型；按量付费只用 DeepSeek V4.1 Flash 这类低价模型或免费额度。代码和评测脚本里不得写死 `anthropic/`、`openai/` 开头的模型名。
- Andy 已付费套餐里的 token（例如 Claude Max 附带的 API 额度、OpenCode Go）不在禁用之列，而且要优先用。生产经 Magpie（装在生产机上的模型路由程序）调用模型，顺序是套餐内 token、免费额度、最后才是 Vercel 上的低价模型。

<a id="fixing-bugs-and-new-features"></a>
## 修 bug 和做新功能

- 修 bug 先查根因，不许只修表面。修法要先上网查当前的做法（官方文档、成熟开源项目，附一手来源），已有成熟方案就采用，拿不准的拿出来和 Andy 讨论；不得凭记忆或过时的训练数据决定修法。PR 和案例里写清“业界怎么做、我们为什么这样做、放弃了什么”。
- 大改动先出方案、讨论后再动工：
  - 什么算大改动：改动较大的模块或功能，或者动到项目的核心特性，例如记忆系统、模型调用和路由、Agent 循环（模型一步步调用工具的那套流程）、权限和授权、系统主动提醒、数据存储结构；新增 Andy 不熟悉的功能、改机制或规则也算。拿不准算不算的，按大改动处理，先问 Andy。修小 bug 不用走这条。
  - 写方案时，先上网搜最新资料，参考各大 AI 公司（例如 Anthropic、OpenAI、Google）公开的做法，以及 GitHub 上成熟的开源实现，附一手来源；不从零写。
  - 方案先和 Andy 讨论，他同意之后才能改代码、改文件或开 PR。

<a id="numbers-and-acceptance-in-the-ui"></a>
## 界面上的数字和验收

- 界面上给 Andy 看的每个数字和判断词（例如“找到 3 条相关记忆”“命中”“推荐”“成功 N 条”）都要有可以验证的定义和门槛，没有就不显示（起因是界面上“找到 3 条相关记忆”永远凑满 3 条）。
- 线程说一个界面功能“做完了”时，要附上在真实 App 上（TestFlight 装的 iPhone 或 Mac，或 GitHub macOS 机器上模拟器跑出的截图）的正向和反向两种验收结果（网页已决定删除，ADR 0309）。反向验收是给一个不该命中、不该触发的输入，期望结果为空或不触发。没有反向验收的不算完成。判断类功能的发布验收必须有反向用例。
- UI/UX 意见攒批：Andy 在项目聊天一条条提界面问题时，协调者每条只回“记下了”，等 Andy 说“提完了”，再把全部意见打包交给对应线程。Andy 明说“不是 UI 问题”的，不进攒批。

<a id="authorization-deploys-and-merges"></a>
## 授权、上线和合并

- Andy 尽量只和协调者沟通。所以他在项目聊天里对协调者说的话，由协调者附上他那条原话转给对应线程，就算他的授权。上线、回滚、停服、改配置、合并 PR 都是这样，不要让他再去别的线程重说一遍。上线和回滚的细节见[交付模式](../../.agents/instructions/delivery-mode.md#fast-mode)。
- 唯一的例外是删除 Andy 的 Mac 上的文件：只认他在 Mac 线程（通过 Remote Control 在他 MacBook 上运行的那个线程）里亲手打的字。需要时，协调者在项目聊天里直接告诉他“去 Mac 线程打什么”和为什么，不说“在这里说也行”。
- 会删东西的上线，所有要 Andy 选的选项先选完，再上线。
- 上线生产不再需要 Andy 授权（Andy 2026-11-26 原话：“把这个限制去掉以后，你也可以自己上线，不要老是来问我”）：出包、部署、重启、读回验证、失败后的回滚，由线程自己做并报告结果。仍要先问他的只有：删除或不可逆地改动生产数据，以及花钱超过上面“钱和模型”一节的预算。
- 合并 PR 一律由做这个 PR 的线程执行，不让 Andy 自己去 GitHub 操作。过了[交付模式](../../.agents/instructions/delivery-mode.md#fast-mode)写的合并条件，线程就自己合并，不等 Andy 说“合并”，也不问他要不要合。这包括改模型调用、提示词和工具、权限和授权、数据库表、设计文档和规则的 PR（Andy 2026-11-24 原话：“为什么都要让我说合并啊？合并你就让他们合就行了，老是让我介入。我很忙的，我没那么多时间”）。这一条只放开合并这一步：合并本身不再需要 Andy 点头；上线生产、动生产数据、花钱超过上面“钱和模型”一节的先问线仍要先问 Andy，本文件和其他规则里别的先问要求（例如大改动先出方案、删 Mac 上的文件）也照旧。Andy 点名说某个 PR 要他过目时，那个 PR 等他看过再合。线程把 PR 标成准备合并后立刻给它加 `merge-queue` 标签，不等 CI 变绿：这个标签是“绿了就自动进队列”的声明，合并队列自己等 `ci/required`、`apple/iphone`、`eval-integrity` 在 PR 最新提交上都过了，再在最新 `main` 上重测后合并，不靠线程收到“变绿”通知（事故 I-261207-9kyl）；要等人先看的 PR 加 `hold` 标签、不加 `merge-queue`；改了 CI 自身文件的 PR 不进队列，照交付模式直接合并（[ADR 0292](../../docs/adr/0292-how-ci-runs-now.md#merge-queue)）；Andy 临时放宽 CI 门禁期间怎么合，见交付模式。
- 评测题和裁判的例外（Andy 2026-12-03 同意）：PR 删题、改已有题、放宽门槛或基线、改裁判提示词或判分脚本、删题集，或者改评测保护检查本身时，必过检查 `eval-integrity`（`scripts/evals/integrity.mjs`，由 `.github/workflows/eval-integrity.yml` 用 main 上的版本运行）会失败，并在 PR 里列出清单，等 Andy 本人在 PR 里回复一行 `/eval-ok`。加题、加题集、调严门槛直接放行。线程遇到它失败时，给协调者发一句话和 PR 链接，然后先做别的；线程不得自己在 PR 里发 `/eval-ok`，也不得为了让它通过而改它的范围。
- 合并前的 OpenCode 模型复核已暂停：方案讨论、方案说法核对和代码复核都不跑，合并只看测试和 CI（Andy 2026-11-25 原话：“把 opencode 的审核给它暂停掉。无论是方案的审核还是 Code Review，都不需要 opencode 来审核了”“我觉得 opencode 的审核太浪费 token 和时间了”；见 [AGENTS.md](../../AGENTS.md#working-with-opencode)）。恢复后：合并前的模型复核由 Andy 控制：他说跳过就跳过（不论复核了几轮），说停就停，说这次用哪家服务方就用哪家；线程怎么做见[Andy 怎样控制复核](../../.agents/instructions/model-review.md#owner-control)。

<a id="prompt-layout-for-the-kv-cache"></a>
## 模型上下文的排列

- KV 缓存最大化是原则。KV 缓存是模型服务方对重复出现的开头内容做的缓存，开头完全一样的部分不用重新计算，更快也更便宜。组装发给模型的上下文时，固定不变的内容放前面，会变的内容（例如时间戳、本轮输入）放后面；不得以“收益小”为由不这样排。

<a id="independent-judgment"></a>
## 独立判断，不盲从

- 每个线程和协调者都要有自己的判断，不得盲从 Andy 的指示、决定，或他已经同意的方案。动手之前先核对它和现有功能、测试、已有规则有没有冲突。
- 判断 Andy 的决定不对，或者有更好的做法时，必须明确指出：哪里不对、会出什么问题、建议怎样做，然后等他定；不得默默照做。
- 例：让“结果未知”的轮次提前收尾，会抢掉“迟到结果恢复”。实施前只要问一句“会不会抢掉恢复”并跑一遍相关测试就能发现，却没有人问。

<a id="meaning-goes-to-the-model"></a>
## 理解用户的意思交给模型，不写词表

- Andy 2026-11-12 定、2026-11-13 补充（[ADR 0249](../../docs/adr/0249-the-model-judges-meaning-where-word-lists-guessed-it.md)）：判断用户一句话的意图、时效、是否明说、两句话是不是同一件事，一律交给模型，程序只做校验（原话是否逐字出自主人、格式、额度、白名单）。不得用关键词表、正则、停用词表或写死的词典去猜用户的意思，也不得“先放词表，以后再改”。
- 门槛：`npm run check:meaning-word-lists` 找出新增的词表形状，每一处必须在 [词表登记表](../../docs/meaning-word-lists.md) 登记类别和理由。登记表里没有“理解用户意思”这一类；要加新类别，先问 Andy。
- 做法参考 PR 423、467 和 ADR 0249、ADR 0252：独立裁判提示词、严格解析、失败走安全默认、用本机回环模型桩写自动测试，再用真模型小批量评测（花钱先按本文件“钱和模型”一节问）。
- 起因：[I-104](../../docs/incidents-and-gates.md#incidents)，这类词表已经出现三次。

<a id="apple-clients-follow-the-hig"></a>
## 苹果客户端照苹果最新规范做

- Andy 2026-11-26 定（原话：“iOS watchOS macOS 的 app 的 ui 和 ux 必须遵守和践行 apple 最新的开发规范，包括不限于各种组件的设计，页面的设计，各用户的交互方式等等”）：iPhone、Apple Watch、Mac 三个 App 的组件、页面和交互方式，都按苹果当前版本的《Human Interface Guidelines》（苹果官方的界面设计规范，<https://developer.apple.com/design/human-interface-guidelines>）做。
- 能用系统组件就用系统组件：导航用系统导航栏（返回钮、标题、边缘右滑返回），搜索用 `.searchable`，分段切换用 `Picker(.segmented)`，列表、开关、菜单、弹层、左滑操作都用系统的。只有系统组件做不出已经定稿的设计时才自绘，并写明原因；自绘的组件在点击区域（至少 44×44 点、整块可点）、按下反馈、动态字体和 VoiceOver 上要和系统组件一样好。细则见 [界面设计规范第 70 条](../../docs/ui-ux-design-guide.md)。
- 视觉风格和设计语言照 Claude iOS App 做（Andy 2026-12-05 原话：“请你固定住这个风格……Claude 的这个设计风格，还有它的设计语言，以后不要再改了……不要再改着改着又改回去了”）：中性为主，细线图标和正文同色、不加底色块，设置页是系统大圆角卡片分组。这是定稿，只有 Andy 亲口能改；细则见[设计语言（定稿）](../../docs/ui-ux-design-guide.md#design-language)。
- 设计稿和规划与这条冲突时，以这条为准，并告诉规划线程改设计稿。
- 门槛：`npm run check:apple-design` 拦下页面代码里只有字能点的按钮样式（`.plain`、`.borderless`）。
