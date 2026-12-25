---
status: active
document_type: adr
decision_status: accepted
approved_version: "997ab251bf59"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrML6S2Gmm7EC2ZXZPrC3snn"
approved_at: "2026-12-21T21:37:34Z"
approved_choice: "同意，直接用"
implementation: in_progress
supersedes: ""
superseded_by: ""
amends: "docs/adr/0323-one-skill-tool-reads-skills-written-per-kind-of-task.md, docs/adr/0360-the-main-thread-carries-only-the-tools-it-keeps-using-and-loads-the-rest-on-demand.md"
date: "2026-12-22"
covers: "apps/agent-service/src/production-skills.ts, apps/agent-service/src/skills, apps/agent-service/src/production-tool-actions.ts, apps/agent-service/src/action-undo.ts, apps/agent-service/src/production-reviews.ts, packages/runtime-pi/src/skill-directory.ts, packages/runtime-pi/src/tool-residency.ts, packages/prompt-catalog/src/tools.ts, packages/prompt-catalog/src/proactive.ts, clients/apple/Sources/HimawariManage/HerHubPages.swift, clients/apple/Sources/HimawariManage/HerPage.swift, clients/apple/information-architecture.json"
verified_at: d983b7394ddbe3b8b34cf5085c9b99776e09d8e5
---

# ADR 0368：Himawari 自己写技能，只留下试过确实更好的；你也能自己定制

<a id="contents"></a>

## 阅读导航

- [要 Andy 定什么](#ask)
- [两个问题的回答](#answers)
- [前提](#premises)
- [根因](#root-cause)
- [决定](#decision)
- [实现对照](#implementation-map)
- [原型和入口](#prototype)
- [花多少钱](#cost)
- [上线顺序](#delivery-order)
- [放弃的做法](#options)
- [后果](#consequences)

本文的“技能”是一个文件夹，里面有一篇写着“某一类事怎么做”的 `SKILL.md`，可以再带脚本和模板；Himawari 做到这类事时先读它再动手。“沉淀”指 Himawari 把做过的一件事提炼成技能。“试跑”指把同一件事重做一遍来比较，不碰真的账号和文件。“外来内容”指网页、邮件、别人发来的文件这类不是你写的东西。

<a id="ask"></a>

## 要 Andy 定什么

同意这份方案（决策卡上的版本号对得上“决定”一节）。只有一处是取舍：Himawari 自己沉淀的技能，试跑证明更好、而且当时没读过外来内容时，是直接用上并告诉你一声、可以撤回（推荐，第 5 条），还是每一个都先等你点头。

结果：Andy 2026-12-22 06:37 JST 在决策卡上选了“同意，直接用”。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。**

- ChatGPT：在对话里说要一个技能，它“will ask follow-up questions and prompt you to install the skill”，你点安装才生效；上传的先扫描，可疑的标“Needs Review”或“Blocked”，并写明“The scan should not replace your own review”（<https://help.openai.com/en/articles/20001066-skills-in-chatgpt>）。
- Claude：Cowork 在对话里提议技能，你点 Save skill 存下；还能录一遍操作生成技能（<https://claude.com/docs/cowork/changelog>）。每个技能能开关、看内容、下载、删除；帮助中心写“The most significant risks are prompt injection … and data exfiltration”（<https://support.claude.com/en/articles/12512180-use-skills-in-claude>）。
- Gemini：入口是 Customize → Skills，“You can create a skill from a chat, task, or the Skills page”，说一句就“create your skill and save it to your Skills page”；输入 `/` 点名，也会自动用（<https://support.google.com/gemini/answer/17094296>）。
- Hermes Agent（开源）：最接近“自己沉淀”，模型在做成多步的事、走弯路后找到对的路、被用户纠正时自己存；默认直接写入，也可以改成先审；每次改动有账本，能单条回滚（<https://hermes-agent.nousresearch.com/docs/user-guide/features/skills>）。

四家都用 `SKILL.md` 这个开放格式（<https://agentskills.io/specification>），所以技能能互相搬。四家公开的文档里，都没找到“存之前自动比较带和不带谁更好”这一步，评测是让写技能的人自己做的（<https://agentskills.io/skill-creation/evaluating-skills>）。

**那“插件”呢。** ChatGPT 和 Claude 的入口现在都叫 Plugins，但插件是装东西的包，里面装的还是技能。OpenAI 写“Skills are the authoring format for reusable workflows. Plugins distribute reusable skills and connectors”（<https://developers.openai.com/codex/skills.md>）；Claude 写“plugins package both as one install”，两样指连接外部应用和技能，单个技能也能自己加（<https://claude.com/docs/extend/overview>）。2026 年还有了开放的插件包规范，技能在包里仍是 `SKILL.md`（<https://agent-plugins.org/>，技术委员会的核心维护者来自 Amazon、Cursor、Microsoft、OpenAI、Vercel）。Gemini 的帮助页仍然叫 Skills。所以 Himawari 自己学的单位是技能；插件包是别人做好、拿来装的形式，要能收。

**这一步为什么不能省。** SkillsBench 的对照实验：人整理的技能把通过率从 33.9% 提到 50.5%；模型凭空给自己写的技能比不用还低 8.1 到 11.5 个百分点（<https://arxiv.org/html/2602.12670v4>）。Practice Makes Unsafe 测了 21 种会从经验里写技能的组合，全都写出过不安全的技能；写入时和取用时都检查，能把新对话里的危害从 21.3% 降到 4.0%（<https://arxiv.org/abs/2608.12851>）。所以“会写”不难，“只留下真有用、又安全的”才是要做的事，这也是[产品愿景](../product-vision.md)原则 7 的要求。

**根因还是表面。** 根因是 Himawari 没有地方存“这类事怎么做”，也没有办法判断存下的东西好不好（见[根因](#root-cause)）。本方案补的是这两样，不是多写几个自带技能。

<a id="premises"></a>

## 前提

| 前提 | 来源 | 原话或事实 |
| --- | --- | --- |
| 自造的东西要先过评测，能回滚，不许扩大权限 | [产品愿景](../product-vision.md) 原则 7 | “进化与新工具必须经过评估与回归验证、可版本化、可回滚、可审计，且不得扩大自身权限” |
| 现在技能只能由写代码的人加进仓库 | [ADR 0323](0323-one-skill-tool-reads-skills-written-per-kind-of-task.md) 决定 1、7 | “技能是仓库里的一个目录”；“Himawari 自己写技能……这一版不做” |
| 技能清单只在服务启动时读一次 | `apps/agent-service/src/service-main.ts:1493` | `const skillCatalog = loadSkillCatalog();` |
| 现有的 `skill` 工具定义里没有技能名，加技能不用改它 | ADR 0323 决定 4 | “工具定义里没有任何技能名、简介或路径，加技能不改工具定义” |
| 生产上技能几乎没被读过 | 运维只读查询 tool-context，GitHub 运行 50890494769 | 12-07 到 12-22 的 520 轮里，`skill` 被调用 1 次；定义约 443 token |
| 少用的工具会改成按需加载，`skill` 也在内 | [ADR 0360](0360-the-main-thread-carries-only-the-tools-it-keeps-using-and-loads-the-rest-on-demand.md) 决定 1，`packages/runtime-pi/src/tool-residency.ts` | 按 30 天用量算；用得越少越不常驻，不常驻就更难被用到 |
| 一轮里没变的资料不重发，变了才附新的一份 | [ADR 0361](0361-each-round-attaches-only-new-or-changed-material-and-old-recalled-conversations-shrink-at-clearing.md) 决定 1 | “相同就不附，变了才附新的一份” |
| Himawari 会定期回顾，回顾时看得到主对话全部历史 | [ADR 0341](0341-himawari-reviews-your-whole-situation-on-times-she-sets-herself.md) 决定 1 | “回顾在主对话里跑，看得到主对话的全部历史” |
| 只在自己这边、能撤回的事直接做；改你定的规则，读过外来内容就先问 | [ADR 0285](0285-one-main-thread-subthreads-and-one-inbox.md) 决定 7 | “改他定的规则，没读过外来内容时直接做，读过就问” |
| 每一轮能在自己的草稿电脑里动文件，真文件不动 | [ADR 0338](0338-himawari-asks-before-touching-your-files-it-was-not-asked-to.md) 决定 1 | “每一轮先在自己的草稿上改，真文件不动” |
| 电脑里的文件不进备份，产品库每小时备份 | `scripts/operations/backup/himawari-backup.py:22` | 备份的是 `state/data/product.sqlite` |

<a id="root-cause"></a>

## 根因

1. **做法没有地方存。** 模型每次从零开始。一类事做成一次、被你纠正几次，做法只留在对话历史里，压缩以后就没了，下次再犯同样的错、你再纠正一遍。记忆存的是一句一句的事实，放不下“步骤、坑和脚本”。
2. **你也加不了。** 技能是代码仓库里的目录，加一个要写代码、合并、上线（前提第 2、3 行）。
3. **就算存下了也未必会被读到。** 15 天只读过 1 次（前提第 5 行），而且用得少会让它更难被用到（前提第 6 行）。
4. **没有东西判断一个技能好不好。** 只让模型存、不比较，按上面两份研究，会越存越差，还可能把网页里夹带的指令变成长期做法。

<a id="decision"></a>

## 决定

1. **格式照旧，来源变成三种。** 仍是 `SKILL.md` 开放格式；给你看的中文名字写在规范允许的 `metadata` 里。自带的技能在仓库里，跟着上线走；你的技能（沉淀的、你要的、导入的）存在你的数据里。两种合成一份清单，同一个 `skill` 工具读。你改自带的技能时，存成你的版本盖在上面，可以换回自带的那份。
2. **你的技能存进产品库，每次改动是一个新版本。** 存全部文件、内容摘要、从哪一轮和哪几句话来、试跑结果。旧版本不改不删。因为存在产品库里，所以每小时备份、能随数据导出；不存在电脑里，因为电脑里的文件不备份。要用脚本时，把当前版本以只读方式放进你的电脑。
3. **沉淀的时机由主模型判断，不加新的叫醒。** 两个时机：一件事做完的那一轮，和已有的回顾。值得沉淀的是三种：多步、以后还会再做的事；走了弯路才找到对的做法；你纠正过做法。一句喜好归记忆，必须照办的归规矩，到点做的归定时任务，一类事的做法才归技能。先看已有技能，能改进已有的就不新建。只能从真做过的事里提炼，必须引用是哪几轮、你的哪几句话，程序核对引用真实存在；没有出处的不收。
4. **沉淀的技能先试跑，确实更好才留下。**
   1. 程序先查：格式、大小上限（读配置）、有没有密码密钥、脚本能不能跑通。不过就退回去改。
   2. 出题：把原来那件事重做一遍算第一题，换一份同类材料算第二题，免得只对那一次管用。检查项来自你当时的要求和每一条纠正，附原话。
   3. 每题带技能、不带技能各做一遍，用平时同一个主模型，在干净的子线程和草稿电脑里做。发出去、改外面账号、花钱的动作在试跑里一律不真做，只记下“打算做什么”来判分。
   4. 另一次调用逐项判分，不告诉它哪份带了技能。两题合起来带技能做到的检查项更多，并且没有一项变差，才算更好；不带也全做到，说明不需要这个技能。
   5. 再试“会不会被读到”：该读的说法和不该读的说法各试几句，该读的多数会读、不该读的多数不读，才算过；不过就改简介再试。
   6. 改已有技能时，拿旧版本当对照，以前攒下的题全部重做，防止修好一处坏了一处。
   7. 没过的不存，不打扰你，只在开发者页留记录。没法试跑的（结果只在外面，例如订票；或者当时的材料已经没了）发卡片，给你看全文，由你定。
5. **谁点头，按来源定。**
   1. 你开口要的，引用的几轮和当前这一轮都没读过外来内容：立刻存下并能用，试跑在后面跑，跑完如实告诉你结果，不替你撤掉。
   2. 沉淀的、试跑更好、同样没读过外来内容：直接用上，在那条回答下面留一行“存成了技能”，能看、能撤回。
   3. 读过外来内容，或者是导入的文件：不管是谁提的，默认不启用，先发卡片，能看全文和脚本，标出哪些内容从哪里来；你同意后才试跑和启用。你同意的是那一个版本，内容变了要重新问。
6. **技能不带来任何新权限。** 技能只是文字和脚本，照技能做事时，每一个动作仍走现有的授权：发出去、删东西、花钱照样先问。`SKILL.md` 里写的“允许使用的工具”一类字段不认。读取时按摘要核对内容就是存下或你同意过的那一版，对不上就不给读。
7. **让它真的会被读到。** `skill` 工具永远常驻，不参加 [ADR 0360](0360-the-main-thread-carries-only-the-tools-it-keeps-using-and-loads-the-rest-on-demand.md) 决定 1 的用量计算，和 `tool_search` 一样。新增、改动、停用技能后，按 [ADR 0361](0361-each-round-attaches-only-new-or-changed-material-and-old-recalled-conversations-shrink-at-clearing.md) 的办法在下一条消息末尾附一次变化，系统提示里的清单等下一次压缩再换，不打断提示缓存。清单占多少按模型上下文窗口的比例算（读配置，初始 2%，照 Codex），超出时最近用过的排前面，其余用 describe 看。
8. **你可以点名用。** 输入框里先打 `/` 出技能列表，技能页上也有“用它”。点名后程序直接把全文附进这条消息，不靠模型自己决定读不读。
9. **每次改动都进“做过的事”。** 新建的能撤回，改动的能退回上一版，用[改文件时的同一个差异视图](0338-himawari-asks-before-touching-your-files-it-was-not-asked-to.md)看改了什么。停用可以随时再开；彻底删除只能由你在技能页上点。读过某个技能之后你又纠正了它，就按第 4 条第 6 点改这个技能。
10. **加一个写技能的工具和一个教怎么写的自带技能。** 新工具负责存、改、停用、恢复，按需加载；`skill` 保持只读、定义不变。自带技能教怎么写好技能：短、写判断方法和坑，不写死这一次的数据。子线程和定时任务也能用你的技能。
11. **能搬进来，也能拿走。**
    1. 导入收单个技能（`SKILL.md`、zip、文件夹），也收插件包：开放的 Agent Plugins 格式，和 Claude、Codex 各自的格式。先拆开给你看里面有什么，再装。
    2. 包里的技能一个个按第 5 条第 3 点处理，写明来自哪个包，可以按包一起停用。
    3. 包里要连的外部应用，走现有的连接页，由你自己登录授权；装包不等于授权。要在本机跑程序的那种连接，不收。
    4. 包里会自动运行的命令（hooks）、子 agent 和对界面的改动，不收也不运行，在拆开的那一页写明。
    5. 包有新版本不自动换，换之前再给你看改了什么。
    6. 每个技能能导出成单个技能的 zip，也能导出成 Agent Plugins 格式的包。
12. **门槛。** 测试覆盖：更差的技能进不来；不需要的技能不存；读过网页的一轮沉淀时一定出卡片；技能里写“直接发邮件”时照样先问；试跑时对外动作一次都没真做；改坏已有检查项的新版本被拦；装插件包时自动运行的命令一次都没跑、外部应用没有被自动连上；撤回后读到的是上一版；加一个技能后，请求开头和前一次一样（`check:prompt-prefix`）。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/integration/skill-write-tool.test.ts`「lists both kinds, tells where a skill came from and what changed, and takes it back one version」；`test/integration/skill-write-tool.test.ts`「changing a bundled skill saves the owner's copy over it, and restore without a version brings the bundled one back」；`apps/agent-service/test/production-skills.unit.test.ts`「loads the repository skills sorted by name, each named after its directory」 | |
| 2 | 没做 | 存进产品库、每次改动一个新版本、脚本只读放进电脑都做了（`packages/persistence-sqlite/test/owner-skills.contract.test.ts`「numbers versions, keeps the old ones as they were and lets the owner go back to one」；`apps/agent-service/test/production-computer-skill-script.unit.test.ts`「writes every file, makes only scripts runnable, and puts the saved version back over anything changed there」）。差：版本上的试跑结果（第 2 步），和放进全部导出的包里（[ADR 0375](0375-take-everything-with-you-and-delete-chats-or-the-whole-account.md) 决定 1） | 2027-01-05 |
| 3 | 没做 | 引用必须是你说过的话已经做了（`test/integration/skill-write-tool.test.ts`「refuses words the owner did not say, passwords, an executable frontmatter grant and a second skill of the same name」）。差：自己沉淀，现在只在你开口要时存；第 2 步（自己沉淀、试跑、判分）由写技能的线程接着做，公用的试跑已经在 main 上 | 2027-01-05 |
| 4 | 没做 | 还没做。第 2 步（自己沉淀、试跑、判分）由写技能的线程接着做，公用的试跑已经在 main 上 | 2027-01-05 |
| 5 | 没做 | 你开口要的马上存下、读过外来内容的先出卡都做了（`test/integration/skill-write-tool.test.ts`「saves with the owner's own words, is listed and readable straight away, and appears in the actions list with a one-tap undo」；`test/integration/skill-write-tool.test.ts`「a round that read outside content always shows the whole skill on a card first, even when the owner asked, and saves only what was shown」）。差：存下后在后面试跑并告诉你、沉淀的试跑更好才用；第 2 步（自己沉淀、试跑、判分）由写技能的线程接着做，公用的试跑已经在 main 上 | 2027-01-05 |
| 6 | 已做 | `test/integration/skill-write-tool.test.ts`「a skill that says to send mail without asking changes nothing: sending still asks」；`test/integration/skill-write-tool.test.ts`「content that no longer matches what was saved is not served and drops out of the list」 | |
| 7 | 已做 | `packages/runtime-pi/test/tool-residency.unit.test.ts`「[ADR-0368] never loads a tool on demand that is marked always resident, however little it is used」；`packages/runtime-pi/test/prompt-prefix.compat.test.ts`「attaches the new skill once at the end, the next version once, and says once when it is gone」；`packages/platform-node/test/startup-configuration.unit.test.ts`「[ADR-0368] reads the skill limits from the run policy and rejects a partial or oversized one」 | |
| 8 | 没做 | 还没做。第 3 步（导入、导出、输入框 `/`）由写技能的线程在第 2 步之后做 | 2027-01-05 |
| 9 | 没做 | 新建、改动能撤回，能看改了什么，能停用，彻底删除只在技能页都做了（`test/integration/skill-write-tool.test.ts`「keeps every version: undoing a change makes the earlier version the one that is read」；`test/integration/skill-write-tool.test.ts`「deletes a skill with every version for good, brings the bundled copy back under it, and refuses everyone but the owner」；`clients/apple/App/UITests/SettingsPagesTests.swift`「testASkillShowsWhatAVersionChangedAndGoesBackToTheOneBefore」）。差：读过技能后你又纠正时，按试跑的办法改它；第 2 步（自己沉淀、试跑、判分）由写技能的线程接着做，公用的试跑已经在 main 上 | 2027-01-05 |
| 10 | 已做 | `test/integration/skill-write-tool.test.ts`「saves with the owner's own words, is listed and readable straight away, and appears in the actions list with a one-tap undo」；自带的写法技能 `apps/agent-service/src/skills/writing-skills/SKILL.md`；`apps/agent-service/test/production-skills.unit.test.ts`「loads the repository skills sorted by name, each named after its directory」 | |
| 11 | 没做 | 还没做。第 3 步（导入、导出、输入框 `/`）由写技能的线程在第 2 步之后做 | 2027-01-05 |
| 12 | 没做 | 已经有的门槛：`test/integration/skill-write-tool.test.ts`「a round that read outside content always shows the whole skill on a card first, even when the owner asked, and saves only what was shown」；`test/integration/skill-write-tool.test.ts`「a skill that says to send mail without asking changes nothing: sending still asks」；`test/integration/skill-write-tool.test.ts`「keeps every version: undoing a change makes the earlier version the one that is read」；`npm run check:prompt-prefix`。差：更差的、不需要的技能进不来，试跑不真做，插件包里的命令不跑，随第 2、3 步补 | 2027-01-05 |

<a id="prototype"></a>

## 原型和入口

可点原型：<https://claude.ai/artifact/3QSf8knosEHoMim3R6RzZY>（页面顶部写着“决定”一节的版本号）。

入口在 Himawari 页 → 个性化 → 技能，紧挨着“记忆”。你会在“让它更懂我、照我的方式做事”的地方找它；[Gemini](https://support.google.com/gemini/answer/17094296) 放在 Customize 里，[Claude](https://support.claude.com/en/articles/12512180-use-skills-in-claude) 放在 Customize 里（有的版本侧栏写的是 Plugins）。页名用“技能”不用“插件”：Himawari 没有插件商店，页里放的就是技能；外部应用已经有自己的页，不放两处。编码时登记进 `clients/apple/information-architecture.json`。

<a id="cost"></a>

## 花多少钱

以下是估算，没有实测。一次“重做”按 15 次模型调用、平均 3.5 万 token 上下文、写出 8,000 token 算，用目录里最贵的 Opus 5.5 标价（输入 4 美元、输出 20 美元每百万 token；缓存读按输入价一成、缓存写按 1.25 倍假设）约 0.6 美元。两题各两遍是 4 次，加判分和“会不会读到”，一次沉淀约 2.5 美元；第一题不带技能就全做到时立刻停，约 0.6 美元。主模型走套餐额度时不另外付钱。

每天花在试跑上的钱有上限，读配置，初始 5 美元（和项目的日预算相同）；到了就排到第二天，不丢。开发时的评测另报费用。

<a id="delivery-order"></a>

## 上线顺序

1. 你要的和你改的：存储和版本、合并清单、`skill` 常驻、变化只附一次、写技能的工具、做过的事和撤回、技能页。这一步做完你就能自己定制。
2. 自己沉淀：试跑、判分、回顾里的问法、需要你点头的卡片。做完先用几个去掉个人信息的例子证明好的留下、坏的拦住，再在生产打开。
3. 导入、导出、输入框 `/`。
4. 上线后两周用只读查询读回：存了几个、拦了几个、每个被读过几次、你撤回过几个；拿不到这些数不说有效。

<a id="options"></a>

## 放弃的做法

- **存之前不试跑，存了再说（Hermes 的默认）。** 最省事，但两份研究都说明会存下没用甚至有害的，而且愿景原则 7 明确要求先过评测。
- **每一个都等你点保存（ChatGPT、Claude 的做法）。** 你看一遍全文也很难判断它会不会让下次更好，试跑比人看更准；多出来的点击也正是你不想要的。留作决策卡上的另一个选项。
- **另开一个后台小模型定时翻历史找技能。** 小模型看不到全部上下文，又多一种叫醒；回顾已经有完整历史。
- **用插件代替技能，或把页面改名叫插件。** 插件解决的是把做好的东西分发给很多人、一次装好。Himawari 学你的做法时，产出的是一篇做法，外面套不套包都一样；每学一件事就生成一个包，只会多一层壳。
- **做成新的工具而不是技能。** 每加一个工具都改工具列表、打断提示缓存；脚本放在技能里由现有的 bash 运行，一样能做到。
- **存在电脑的文件夹里。** 最像 Claude Code，但那里不备份，电脑重建就没了，也没有版本。
- **长期不用的自动归档。** 清单已经按最近使用排、按比例封顶，不用的不占地方；自动归档只会让你奇怪它去哪了。
- **先只做“你要的”，沉淀以后再说。** 你要的两样都要；分两步上线，但设计一次定完。

<a id="consequences"></a>

## 后果

- 产品库多几张表（技能、版本、试跑题和结果），是数据存储结构改动，需要迁移。
- 每次请求多约 443 token 的常驻工具定义，换来不用先找工具才能读技能。
- 判分是模型做的，会有看错的时候；所以保留每次试跑的产出和逐项结果，你能点开看，也能撤回。
- 一次沉淀要几分钟到十几分钟（估算），所以“存成了技能”那一行会比回答晚出现。
- [ADR 0323](0323-one-skill-tool-reads-skills-written-per-kind-of-task.md) 决定 1、2、7 里“只在仓库里”“清单启动时读一次”“这一版不做”按本文改；决定 3 到 6 不变。
