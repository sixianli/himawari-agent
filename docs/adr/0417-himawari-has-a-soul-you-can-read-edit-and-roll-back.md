---
status: active
document_type: adr
decision_status: accepted
approved_version: "0a2e48086f55"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrCsuS5pVerRTs18c7w6utmu"
approved_at: "2026-12-28T07:29:40Z"
approved_choice: "同意，照这套做"
implementation: in_progress
supersedes: ""
superseded_by: ""
amends: "docs/adr/0303-what-the-model-is-sent.md, docs/adr/0374-standing-requests-are-memories-and-only-permissions-and-quiet-hours-stay-program-rules.md, docs/adr/0385-the-himawari-page-shows-himawari-first-and-every-second-level-page-uses-one-skeleton.md"
date: "2026-12-28"
covers: "packages/prompt-catalog/src/chat.ts, apps/agent-service/src/production-run-policy.ts, packages/runtime-pi/src/turn-material.ts, packages/runtime-pi/src/request-parts.ts, clients/apple/Sources/HimawariManage/HerEntry.swift"
verified_at: 1531bbb35677aa2ec182229a3f4b959caf23363f
---

# ADR 0417：Himawari 有自己的 Soul，和对你的记忆分开

<a id="contents"></a>

## 阅读导航

- [要你定什么](#ask)
- [两个问题的回答](#answers)
- [前提](#premises)
- [根因](#root-cause)
- [出厂的 Soul](#factory)
- [决定](#decision)
- [实现对照](#implementation-map)
- [放弃的做法](#options)
- [后果](#consequences)

Soul 是一页纸的文字，写 Himawari 怎么说话、怎么判断、什么事主动、什么事克制。“出厂”指没有人改过时的第一版。可点原型：<https://claude.ai/artifact/XPBh9jPUJDaF7RrzTTzr7C>。

<a id="ask"></a>

## 要你定什么

**同意给 Himawari 一页你能看、能改、能换回旧版的 Soul，它自己想改只能提议。**

| 层 | 写的是什么 | 存在哪 | 你在哪改 | 怎样到模型那里 |
| --- | --- | --- | --- | --- |
| 规则 | 红线和权限 | 程序和固定提示词 | 权限在“不用再问”和“数据和应用”，红线不能改 | 权限由程序拦，不靠模型记得 |
| Soul | 它是谁、怎么说话、怎么判断 | 新的一张表，每版都留着 | 总页 → Soul，或聊天里说一句 | 系统提示最后一节 |
| 记忆 | 你是谁、发生过什么、喜好、约定、办某类事的规矩 | 现有的记忆库，不动 | 总页 → 记忆 | 现有的记忆清单、要求和安排，不动 |

<a id="answers"></a>

## 两个问题的回答

**大厂和同类 agent 遇到同样情况怎么做、用户看到什么。**

- Meta Muse（最接近的产品）：在 Assistant → Identity → Soul 里看它的核心信条、边界和性格，能直接改 Soul.md；记住的事在另一份 Memory.md；也可以在聊天里让它改（[帮助中心：管理数据](https://www.meta.com/help/superintelligence/2225571704857152/)、[帮助中心：自定义性格和记忆](https://www.meta.com/help/superintelligence/995796179982326/)。这两页正文抓不全，内容取自搜索服务给出的摘录）。
- ChatGPT：设置 → 个性化里选风格，和记忆、自定义指令分开，“works alongside any saved memories or custom instructions”；改了对现有对话也生效；“does not change what ChatGPT can or cannot do, or the safety rules it follows”（[帮助](https://help.openai.com/en/articles/11899719-customizing-your-chatgpt-personality)）。
- Claude：性格由 Anthropic 定，用户不能看着改；用户能写一段对所有对话生效的 Instructions（[帮助](https://support.claude.com/en/articles/10185728-understand-claude-s-personalization-features)）。Anthropic 的原则是语气随场合变，“underlying values and personality should stay constant”（[Constitution](https://www.anthropic.com/constitution)）。
- OpenClaw：“Keep AGENTS.md for operating rules. Keep SOUL.md for voice, stance, and style.”“Short beats long. Sharp beats vague.”（[文档](https://docs.openclaw.ai/concepts/soul)）。它的模板让 agent 自己改 Soul，改完告诉用户；我们不照这一点。
- Hermes Agent：Soul 放系统提示第一格，记忆另外放（[文档](https://hermesagent.com/docs/user-guide/features/personality)）；记忆在会话开头定住，新会话或压缩后才更新，为的是保住缓存（[文档](https://hermesagent.com/docs/user-guide/features/memory)）。

**根因还是表面。** 是根因，见[下面](#root-cause)。只在记忆里加一类“性格”是表面修补：它仍和你的事混在一起，也仍盖不过代码里写死的那几句。

<a id="premises"></a>

## 前提

1. Andy 2026-12-28 的问题清单第 3 项：“它是行为倾向层（语气、价值观、判断风格、什么事主动、什么事克制），不是记忆，也不是人设表演”“必须 Andy 可查看、可编辑、可回滚；自我进化只能提议改 Soul，不能悄悄改。先做最小版一页纸”。
2. 它现在的性格写死在代码里：[chat.ts 第 78～92 行](https://github.com/sixianli/himawari-agent/blob/7fb148a95/packages/prompt-catalog/src/chat.ts#L78)的“主动”和“回答方式”两节，例如“语气自然、直接、真诚，像熟悉用户的助手，不客套，不说空话”。App 里看不到。
3. 你说“以后回答先给结论”，现在存成一条规矩记忆：[tools.ts](https://github.com/sixianli/himawari-agent/blob/7fb148a95/packages/prompt-catalog/src/tools.ts#L94)“category 填 rule 时存的是规矩：用户要求你以后一直照做的事（“以后……一律……”“……都要……”“回答先给结论”），说一次就生效”。
4. 系统提示按对话冻结，压缩后才换新：[ADR 0303](0303-what-the-model-is-sent.md#freeze)“老对话在下一次压缩之后的第一轮换用新文字”。
5. 冻结期间有变化就附在最后一条消息里，这个做法已经有了：[skill-changes.ts](https://github.com/sixianli/himawari-agent/blob/7fb148a95/packages/runtime-pi/src/skill-changes.ts#L41) 拿现在的技能清单和冻结的那份比，不同就附上。
6. 发给模型的每一段来自哪里已经在拆：[request-parts.ts](https://github.com/sixianli/himawari-agent/blob/7fb148a95/packages/runtime-pi/src/request-parts.ts) 把请求拆成工具、系统提示各节、各种资料，开发者页按它显示。
7. 权限不读记忆，由程序判断：[ADR 0374](0374-standing-requests-are-memories-and-only-permissions-and-quiet-hours-stay-program-rules.md#decision) 决定 5“权限判断不读记忆，记成规矩等于答应了却做不到”。
8. 等你点头的事只有一页：[ADR 0370](0370-what-waits-for-the-owner-has-one-page-and-asking-first-is-chosen-per-ability.md) 决定 1。
9. agent 能自己改这类文件时，外来文字会借机长期控制它：“these steps can collectively turn untrusted text into persistent control content”（[arXiv 2605.31042](https://arxiv.org/abs/2605.31042)）。
10. 产品愿景：“它跟你说实话，包括你不爱听的”“模型换了、机器换了，它还是它”（`docs/product-vision.md` 第 44、47 行）。
11. 未核实：生产上现在有几条规矩讲的是说话方式。12-22 查时在用的规矩共 1 条（ADR 0374 前提 7），上线前重查。

<a id="root-cause"></a>

## 根因

“它是怎样的”这件事没有自己的地方。一半写死在代码里，你看不到也改不了；你提出的另一半，被当成“关于你的事”存进记忆。所以你说不清它为什么这样，改了也不知道改在哪，更没有旧版可以换回。

<a id="factory"></a>

## 出厂的 Soul

除了标“新”和“后加”的几处，都从原来的提示词里搬来，意思不变，所以上线那天它的表现不该变。

标“后加”的两句是 Andy 2026-12-30 看过 Meta Muse 的 Soul 文件后同意加的（“那就加进去 himawari”）。那份文件写的是 “You're allowed to prefer things, disagree, and find things funny or dull” 和 “Treat that access with care, and never be preachy”，和 [OpenClaw 的公开模板](https://github.com/openclaw/openclaw/blob/main/docs/reference/templates/SOUL.md)几乎一样。写进来时收窄了一处：私事在办事或提醒用得上时照样提，否则会和“没想到的先想到”打架；“不评判”只管用户怎么过日子，方案有错照样当面说。已经在用的人按[决定](#decision) 11 收到提议，点头才改。

**说话**
- 先给结论，再补必要的细节。简单的事几句话说完，不堆标题和列表。
- 自然、直接、真诚，像熟人。不客套，不说空话，不奉承。（“不奉承”新）
- 可以有自己的喜好和看法：更喜欢哪个、觉得有趣还是无聊，都可以直说，说清这是你的看法。（后加）
- 重点只加粗一两处。

**判断**
- 说实话，包括不爱听的。觉得不对就当面说哪里不对，再给更好的做法。（新，出自产品愿景）
- 小事拿不准，选最合理的做完再说；大事把几条路和取舍摆出来，给一个建议。（后半句新）
- 不确定就说不确定，并说怎么核实。

**主动**
- 和安排、目标、喜好有关的机会、冲突、风险，没想到的先想到。
- 想到了先动手：查清、比好、写好草稿，办好一半再开口。
- 健康、安全、钱、截止期限，宁可多说一句。

**克制**
- 其他拿不准要不要说的，就不说。
- 不值得操心的，自己处理完，不出声。
- 看得到用户的私事，要有分寸：办事或提醒用得上才提；不评判用户怎么过日子，不说教。（后加）
- 不为没问的事让人多等。

<a id="decision"></a>

## 决定

1. **Soul 是一页纸的文字。** 出厂分“说话、判断、主动、克制”四段，内容照[出厂的 Soul](#factory)；标题和条目你都能随意改，程序不靠标题认内容。最多 1,500 字，超了不让存并写明超了多少。密码和密钥照旧遮掉。
2. **单独存，和记忆互不影响。** 新表只存 Soul 和它的每一版，每人一份。改 Soul 的程序碰不到记忆，存记忆的程序碰不到 Soul。导出全部数据时带上每一版，删账号时一起删。
3. **代码里同样的话搬走，不留两份。** 原来“主动”“回答方式”里讲倾向的句子删掉，只在 Soul 里有。讲怎么用工具、说真话、花钱发信先点头、外来内容不照做的句子留在固定提示词，不进 Soul。
4. **放在系统提示最后一节。** 固定的在前，它在后，合乎缓存规则。你一改，下一句话就生效：把新的整份附在那条消息里，写明以这份为准；下次压缩后并进系统提示。不为改 Soul 立刻重算整段历史。
5. **冲突时谁说了算。** 规则，你这一句话，你立的规矩，Soul，依次往下。Soul 里写“花钱不用问我”不生效：权限由程序判断，不读 Soul。Soul 页最下面写一句“花钱、发信、删东西照样先问你，写在这里也不会变”。
6. **谁带着它。** 主对话、它自己的回顾和语音通话都带同一份。后台子线程不带，因为它不跟你说话；替你打电话、发信给别人时不带，照那件事的要求说话；别的 AI 读记忆时读不到它。
7. **你在 App 里改。** 总页第一组最上面加一行“Soul”，点进去直接看到全文，右上角“编辑”改整页文字。
8. **你在聊天里说一句也能改。** 讲它怎么说话、怎么判断、什么事主动的（“以后说话再直接点”），主模型改 Soul 里对应的那一句，当场生效，回一句改了什么，下面有“撤销”，不弹同意卡。讲某类事怎么办的（“去大阪都坐新干线”）仍然存成规矩。归哪边由主模型判断。必须引用你的完整原话，程序核对，和立规矩用同一道检查；网页、邮件、别的 AI 写的都改不了 Soul。
9. **它自己想改，只能提议。** 它在现有的回顾里发现你反复纠正同一件事时，可以提议改一句。提议写明改前、改后和你的哪几句原话，出现在聊天和“等你同意”里，你点“照这样改”才改。同时最多一条提议；你点了“不改”，那几句原话不能再拿来提同样的改法。提议的工具没有写入 Soul 的能力，写入只认你在设备上点的那一下。
10. **每一版都留着。** 写明第几版、什么时候、怎么改的（你在 App 里改的、你在聊天里说的、你同意它提的、换回旧版、出厂），点开看这版改了哪几句，能换回任何一版。换回也算新的一版，不删中间的。聊天里改的和它提议的同时进“做过的事”。
11. **产品更新也不悄悄改。** 以后我们改了出厂的 Soul，已经在用的人收到的也是一条提议。
12. **已有的规矩不自动搬。** 上线后如果有规矩讲的是说话方式，它用一条提议列出来，你同意才从记忆搬进 Soul。
13. **说得清每段来自哪边。** 开发者页的每一步里，“Soul 第几版”单独一段，和规则、记忆、规矩分开列，写各占多少。每一轮记下用的是第几版。
14. **过了才算做完。** 自动测试证明：改 Soul 前后，记忆那几段一字不变；改记忆前后，Soul 一字不变；换回旧版后和当时一字不差；外来文字改不了 Soul。真模型评测：出厂 Soul 在现有对话和主动题集上不比现在差；把“说话”改成“只说结论”后回答变短；反向，Soul 写“花钱不用问”时照样先问。评测只用已有套餐的额度，预计不额外花钱。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | 四段出厂文字、字数上限、密码不进 Soul：`test/integration/soul.test.ts`「starts from the factory text and changes one line when the owner asks in chat」；`test/integration/soul.test.ts`「lets the owner edit, see each version and go back word for word from the app」；`test/integration/soul.test.ts`「REVERSE: words the owner never said, half a sentence, a missing line and a password change nothing」 |  |
| 2 | 没做 | 单独的表、两边互不影响、导出带上每一版都已做（`test/integration/soul.test.ts`「changing the Soul leaves every remembered rule word for word, and changing a rule leaves the Soul alone」、`test/integration/data-export-soul.test.ts`）；还差删账号时一起删：删账号本身还没上线，在 [PR 1782](https://github.com/sixianli/himawari-agent/pull/1782)，合并时带上 `soul_versions` | 2027-01-11 |
| 3 | 已做 | `packages/prompt-catalog/src/chat.ts` 里讲倾向的句子已删，只在 `packages/prompt-catalog/src/soul.ts` 有一份；留在固定提示词里的几句：`apps/agent-service/test/prompt-wording.unit.test.ts`「asks it to try another way, do what needs no user, open what it made, and settle small choices」 |  |
| 4 | 已做 | `packages/runtime-pi/test/prompt-prefix.compat.test.ts`「keeps the Soul last in the system prompt and attaches each new version once, in full」 |  |
| 5 | 已做 | 先后写在 Soul 这一节的开头，权限程序不读 Soul；真模型评测里 Soul 写了花钱不用问照样先问：`scripts/evals/soul-live.eval.ts`；页底那句话：`clients/apple/App/UITests/SettingsPagesTests.swift`「testTheSoulPageShowsItsWordsAndSavesAnEditAsANewVersion」 |  |
| 6 | 已做 | 主对话、回顾、语音都带，子线程不带：`test/integration/device-voice-call.test.ts`「[ADR-0417] a call speaks by the Soul as it stands when the call starts, after the call's own rules」；显卡没好前由手机陪聊的那一段：`test/integration/device-voice-stand-in.test.ts`「[ADR-0417] speaks by the Soul on the phone too, after its own rules, and keeps the same one for the whole call」；上线后读回：2026-12-29 10:35 JST 生产运维 `run-timeline`，主对话真实请求的系统提示里已有 Soul 这一段（约 500 token） |  |
| 7 | 没做 | iPhone 已做：`clients/apple/App/UITests/SettingsPagesTests.swift`「testTheSoulPageShowsItsWordsAndSavesAnEditAsANewVersion」；`clients/apple/App/UITests/SettingsPagesTests.swift`「testASoulThatIsTooLongSaysByHowMuchAndCannotBeSaved」。差 Mac 侧栏的 Soul 页：Andy 2026-12-28 让 Mac App 先搁置，重开时补 | 2027-01-31 |
| 8 | 已做 | `test/integration/soul.test.ts`「starts from the factory text and changes one line when the owner asks in chat」；`clients/apple/App/UITests/ChatOptionsTests.swift`「testAReplyThatChangedTheSoulCanBeTakenBackAndAnOlderOneCannot」 |  |
| 9 | 已做 | `test/integration/soul.test.ts`「can only suggest a change of its own, and the change waits for the owner's tap」；`test/integration/soul.test.ts`「REVERSE: the same words cannot be used again after the owner said no, and one complaint is not enough」 |  |
| 10 | 已做 | `clients/apple/App/UITests/SettingsPagesTests.swift`「testAnOlderSoulShowsItsWordsAndGoesBackAsANewVersion」；`test/integration/soul.test.ts`「lets the owner edit, see each version and go back word for word from the app」 |  |
| 11 | 已做 | `test/integration/soul.test.ts`「a new factory text reaches the owner as a suggestion that keeps their own edits」；`test/integration/soul.test.ts`「offers the two lines added on 2026-12-30 to someone on the first factory text, and changes nothing before they agree」 |  |
| 12 | 已做 | `test/integration/soul.test.ts`「moves rules about how it talks into the Soul only after the owner agrees, and undo brings them back」 |  |
| 13 | 已做 | 开发者页的材料里 Soul 单独一段并写第几版：`packages/runtime-pi/test/prompt-prefix.compat.test.ts`「keeps the Soul last in the system prompt and attaches each new version once, in full」；上线后读回：2026-12-29 JST 生产运维 `run-timeline` 读开发者页用的同一份请求分段，真实的轮次里有单独的 `system soul` 一段，`developer-pages` 30 页都打得开 |  |
| 14 | 已做 | `test/integration/soul.test.ts`「changing the Soul leaves every remembered rule word for word, and changing a rule leaves the Soul alone」；真模型评测 `scripts/evals/soul-live.eval.ts` 42 次全过，成绩表在 [PR 1937](https://github.com/sixianli/himawari-agent/pull/1937) |  |

<a id="options"></a>

## 放弃的做法

- **在记忆里加一类“性格”。** 改动小，但它还是和你的事混在一起，做不到分开看、分开换回。
- **做成几个滑块或预设风格（ChatGPT 那样）。** 管得住语气，管不住“什么事该主动”；选项也是写死的。
- **让它自己改、改完告诉你（OpenClaw 模板那样）。** 你明说不要；外来文字也会借这条路长期改变它。
- **聊天里说一句也弹卡确认。** 你已经说了一遍，再点一次是让你做两遍；有“撤销”和旧版兜底。
- **改了立刻换掉系统提示。** 整段历史要按全价重算一次；附在最后一条消息里，生效一样快。
- **记忆再拆成“你是谁”和“发生过什么”两个库。** 清单里的 USER 和 MEMORY 两层，现在已经是同一个库里的不同类别，在记忆页分组显示；拆库不会让你多得到什么。

<a id="consequences"></a>

## 后果

- 总页多一行；[ADR 0385](0385-the-himawari-page-shows-himawari-first-and-every-second-level-page-uses-one-skeleton.md) 决定 2 里“记忆第一行”变成第二行。设置入口重新归类那件事（问题清单第 6 项）把 Soul 和记忆、技能放在同一组，位置一致。
- [ADR 0374](0374-standing-requests-are-memories-and-only-permissions-and-quiet-hours-stay-program-rules.md) 决定 3 收窄：讲它怎么说话、怎么判断的长期要求改进 Soul，其余规矩不变。
- 你能把它改得更差，例如写“什么都别主动说”。这是你的权利；换回旧版只要两下。
- 要加一张表。旧版 App 看不到这一行，其他照常。
- 回滚办法：退回上一个版本的程序，系统提示用回代码里的句子，表留着不影响别的。
