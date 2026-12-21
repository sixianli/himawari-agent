---
status: active
document_type: adr
decision_status: proposed
supersedes: ""
superseded_by: ""
amends: "docs/adr/0301-the-owners-rule-book.md, docs/adr/0357-your-standing-rules-live-in-the-memory-page-not-a-separate-rules-page.md"
date: "2026-12-22"
covers: "packages/application/src/rules/**, packages/application/src/services/proactive-rules.ts, packages/application/src/services/owner-rule-replay.ts, packages/application/src/services/rule-review-service.ts, apps/agent-service/src/production-owner-rules.ts, apps/agent-service/src/production-mcp-rule-writer.ts, apps/agent-service/src/production-quiet-hours-control.ts"
verified_at: "f84bec09d539f99169fd4319a51e42651a2c751e"
---

# ADR 0374：你说的规矩直接记成记忆，程序只留权限规则和安静时段

<a id="contents"></a>

## 阅读导航

- [要你定什么](#ask)
- [两个问题的回答](#answers)
- [前提](#premises)
- [根因](#root-cause)
- [决定](#decision)
- [放弃的做法](#options)
- [后果](#consequences)

本文的“规矩”指你说的“以后一律怎样”。“规则手册”指 [ADR 0301](0301-the-owners-rule-book.md) 那套把规矩翻成程序条件、存进 `rule_book_rules` 表的机制。

<a id="ask"></a>

## 要你定什么

规则手册要不要简化：留下每天在用的权限规则和安静时段，删掉从没用上的“一句话立规则”，你说的规矩改成直接记进记忆。

<a id="answers"></a>

## 两个问题的回答

**ChatGPT 和 Claude 怎么做、用户看到什么。** 都没有把用户的一句话翻成程序规则这一层。ChatGPT 是自定义指令（“direct guidance that you provide”）加记忆（<https://help.openai.com/en/articles/8590148-memory-faq>）；Claude 是在对话里说“remember this”，在 Settings 的记忆里看和改（<https://support.claude.com/en/articles/11817273-use-claude-s-chat-search-and-memory-to-build-on-previous-context>）。程序硬拦的只有权限：“Permission rules are enforced by Claude Code, not by the model”（<https://code.claude.com/docs/en/permissions>）。这个 ADR 之后 Himawari 也是这样分。

**是根因还是表面。** 根因见[下面](#root-cause)：规矩多数要看懂内容才能照做，程序条件做不到。只藏起入口、代码留着，是表面修补。

<a id="premises"></a>

## 前提

生产数字来自两次只读查询：`rule-book`（运行 50914127595，2026-12-22 07:26 JST）和 `action-ledger`（运行 50902891597，同日 06:28 JST）。

1. **一句话立的规则：0 条，从来没有过。** 规则表和历史表里唯一一条主人规则来源是通知设置页的开关（来源开头是 `settings`，代码里写入它的只有 [通知设置的安静时段](https://github.com/sixianli/himawari-agent/blob/f84bec09d539f99169fd4319a51e42651a2c751e/apps/agent-service/src/production-owner-rules.ts#L386)），不是对话。规则只作废、不删行，所以历史是全的，从 2026-11-26 起。
2. **规则工具：0 次。** 工具调用记录从 2026-12-07 起共 521 次，`rule_create`、`rule_list`、`rule_revoke` 一次都没有。
3. **安静时段：开过一次。** 2026-11-26 17:42 打开，11-30 01:33 关掉（JST），现在关着。
4. **程序自带的权限规则：天天在用。** 2026-12-05 到 12-21，留了记录的操作 52 次（不算撤回记录），其中 36 次是这 6 条规则直接放行的，依据记作 `rule`。它们在 [action-rules.ts](https://github.com/sixianli/himawari-agent/blob/f84bec09d539f99169fd4319a51e42651a2c751e/packages/application/src/rules/action-rules.ts)，是代码自带的，不是你立的。
5. **邮件规则本来就不由程序执行。** `rule_create` 的说明原话：“这两种邮件规则不由程序执行，新邮件交给你时，命中的规则会写在……”（[tools.ts](https://github.com/sixianli/himawari-agent/blob/f84bec09d539f99169fd4319a51e42651a2c751e/packages/prompt-catalog/src/tools.ts#L378)）。命中的规则只是写在新邮件旁边给模型看（[proactive-mail-check-service.ts](https://github.com/sixianli/himawari-agent/blob/f84bec09d539f99169fd4319a51e42651a2c751e/packages/application/src/services/proactive-mail-check-service.ts#L603)）。
6. **规矩记忆每轮都带着。** `owner-profile-service.ts` 把分类为 `rule` 的有效记忆放进“用户的要求”，排在档案前面。生产上有 1 条在用，它没有对应的程序规则，也照样生效。
7. **存着没人读的旧设置：2 行。** 重要发件人和旧版勿扰时段（2026-11-29 写入）。读它们的只剩概览的显示、给外部 agent 看的清单，和一个产品里没有任何地方调用的入口（`recordEntry`）。但对话里还能改“主动提醒总设置”，改了不起作用。
8. **产品愿景。** 现行 v2.5 写着“规则本身写进程序、必定执行”（[product-vision.md](../product-vision.md) 核心原则第 3 条），和本 ADR 冲突。ADR 0372 草稿（愿景 v3.0，等 Andy 定）已把这句移出愿景，交给 ADR 定。

没测到的：安静时段打开的那三天多里实际推迟了几条推送。不影响结论，因为安静时段保留。

<a id="root-cause"></a>

## 根因

规矩分两种。一种不看内容就能判断，例如“夜里别推送”“删东西先问”，程序能保证。另一种要看懂内容，例如“银行的邮件都告诉我”，只能由模型判断。规则手册想用同一套程序条件管两种，结果第二种在 2026-11-25 之后已经退回给模型判断，只剩下翻译、试算、重审这些外围步骤还在，既不保证执行，也没人用到。

<a id="decision"></a>

## 决定

1. **不动：程序自带的 6 条权限规则。** 判断它们的程序、条件写法和测试都留着；要不要先问由管权限的 ADR 定，本 ADR 不改。
2. **不动：安静时段。** 通知页的开关和对话里改勿扰时段照旧，照旧由程序执行。打开开关时不再另写一条规矩记忆，因为它是设置，不是记忆。
3. **改：你说“以后一律……”，直接记成一条规矩记忆。** 主模型用记忆工具写，带你的原话，当场生效，记进“做过的事”，可以撤回。它出现在记忆页的“规矩”里，每一轮都带给模型看，邮件到了也一样。规矩不参与记忆字数的挤占，不会因为放不下而漏掉。模型推断出来、你没明说的，照旧先问你。
4. **说实话：规矩是模型照着做，不保证每次必定执行。** 要保证的事只有两种：权限和安静时段。App 和对话里都不把规矩说成必定执行。
5. **删：一句话立规则的整套机制。** 包括三个规则工具、两种邮件规则、立规则前拿近 30 天邮件试算、来源记忆改了之后的重审（含它的后台模型调用）、外部 agent 提议立邮件规则。
6. **删：没人读的旧东西。** 重要发件人、旧版勿扰时段、公共机构域名和钱相关词这几条邮件规则，以及对话里还能改它们的入口。
7. **数据。** 上线时删掉生产上那 2 行旧设置，和已经作废的那 1 条安静时段规则及其历史。删之前先有一份机外备份。
8. **先后。** 等愿景 v3.0（ADR 0372）定了再写代码。它没通过的话，本 ADR 和现行愿景冲突，不开工，回来重谈。

<a id="options"></a>

## 放弃的做法

- **什么都不改。** 不花力气，但留着一套从没用上的机制：工具清单里多三个没人用的工具，改一条规矩记忆就多一道后台重审，而且叫“规则”却不保证执行。
- **把邮件规矩做成真的必定执行。** 程序只会比对域名和词语，“重要的”“催我付钱的”这类话比不出来，会漏也会误报；[ADR 0249](0249-the-model-judges-meaning-where-word-lists-guessed-it.md) 已定理解意思交给模型。
- **整本规则手册都删。** 权限规则在 52 次操作里管着 36 次，删了就变成每次都问你，或者什么都不问。

<a id="consequences"></a>

## 后果

- 你看到的变化：说“以后一律……”之后，不再弹出“近 30 天命中几封”的回执，改成和记忆一样的一行“记下了”。
- 为一句话立规则写的 7 个源文件共 2,328 行，大部分可以删；其中安静时段还要用的部分留下。
- [ADR 0301](0301-the-owners-rule-book.md) 剩下的有效部分只有权限规则、安静时段和决策记录指向规则版本；编码的 PR 里改写它，并改掉 [ADR 0357](0357-your-standing-rules-live-in-the-memory-page-not-a-separate-rules-page.md) 里讲规则和记忆合成一行的部分。ADR 0357 前提第 6 条说那条勿扰规则是“你说过的”，不准确，它来自设置页开关。
- 验收：正向是说“以后银行的邮件都告诉我”，规矩里出现这一条，来一封银行邮件时那一轮的“用户的要求”里带着它；反向是说“这封先不用管”，规矩里不多出东西。
- 两个评测题集（主人规则、规则重审）考的东西没了，要换成考“规矩有没有记下、有没有照做”，走评测改动的审查。

[返回目录](#contents)
