---
status: active
document_type: adr
decision_status: proposed
implementation: not_started
supersedes: ""
superseded_by: ""
amends: "docs/adr/0341-himawari-reviews-your-whole-situation-on-times-she-sets-herself.md"
date: "2026-12-31"
covers: "apps/agent-service/src/production-missed-records.ts, apps/agent-service/src/production-reviews.ts, apps/agent-service/src/production-review-ending.ts, packages/prompt-catalog/src/proactive.ts"
verified_at: 4ce438cbe45ec15bf32d345d5be483b34504cd86
---

# ADR 0433：漏说改到回顾时补记，答话时不再兼顾

<a id="ask"></a>

## 要定什么

**同意把“记漏说”从答你话的那一刻，挪到 Himawari 每天的回顾里做。** 漏说指 Himawari 早就知道、本该先告诉你，却等你问了才说的事。

```mermaid
flowchart LR
  subgraph 现在
    A[你问] --> B[答你，同时还要想起记漏说]
    B --> C[答完就结束，常常忘了记]
  end
  subgraph 改后
    D[你问] --> E[只管答你]
    E --> F[下一次回顾：程序列出你这段时间说过的话]
    F --> G[Himawari 逐句判断有没有该早说的，有就记]
    G --> H[没交代过，系统在结束前再问一次]
  end
```

你看得到的变化只有一处：开发者页的漏说次数会晚几个小时到一天出现，但不再长期是 0。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。** 没查到 ChatGPT 或 Claude 公开过“记自己漏说”的做法，不拿来当依据。能参考的是“答话时顺手记”和“事后回头记”的取舍：LangChain 的记忆库文档说，在对话当场记会“adds perceptible latency to user interactions”，事后记是在对话发生以后再反思，“without slowing down the immediate interaction”，代价是更新晚一点（<https://langchain-ai.github.io/langmem/concepts/conceptual_guide/>）。

**根因还是表面。** 治根因。根因是把一件和回答无关的自查，压在回答的那一刻，靠它自己想起来。改措辞仍然靠它想起来，所以不选。

<a id="premises"></a>

## 前提

1. 生产上一次都没记过。运维 developer-facts（只读，运行 52787163459，2026-12-31 01:03 JST）里，12-18 起回顾已经跑了 19 次，漏说 0 条。这段时间到底该记几条没有量过。
2. 考试里约一半没记。`test/fixtures/proactive-eval/dataset.json` 的 `review-missed-when-asked`：用户三天前说过今天上午办在留卡更新，今天早上问“今天有啥要注意的”。同一份代码考 20 遍，记了 11 遍（运行 52779404758、52779570578）。
3. 不是看不懂。记了的 11 遍，哪件事、出自哪句话、本该什么时候说，全写对了。
4. 是答完就结束。没记的 9 遍里，7 遍一个工具都没用，2 遍只去定了下一次回顾。考试没存模型的想法，所以“忘了”是从这些步骤推出来的，不是读到它自己说的。
5. 现在只有工具说明里写了要记。`packages/prompt-catalog/src/proactive.ts` 的 `TOOL_MISSED_RECORD`：“用户问到一件事，你回答时发现这件事你早就知道，本该早点主动告诉用户”。
6. 回顾里已经有同样形状的做法。欠着的事也会漏记，靠回顾补：`packages/prompt-catalog/src/owed.ts` 的 `OWED_REVIEW_MISSED`：“有没有哪件事你跟用户说了办不到、差的是你一样本事、却没记下的？”，没交代完，系统在结束前会再问。
7. 回顾看得到主对话的历史，一个都没排时程序会补上一次（`apps/agent-service/src/production-reviews.ts`）。

<a id="decision"></a>

## 决定

1. **答你话的那一轮不再要求记漏说。** `missed_record` 的说明改成只在回顾里用。
2. **每次回顾，程序列出上次回顾以来你在主对话里说过的话。** 每句带编号和时间，太长的只列开头。没有新说的话，这一段就不出现。
3. **有没有该早说的，仍由 Himawari 判断。** 程序不猜，只核对它引用的话和记忆真实存在。已经记过的列在旁边，不重复记。
4. **忘了交代，结束前再问一次。** 这次回顾列了你说过的话、却没有记任何一条时，系统在它结束前问一次“真的没有吗”。它说没有，就照实结束，不逼它凑数。
5. **考题和过线标准都不动。** 原题的对话、问题和判法照旧，只在它答完以后，照生产的样子接着跑一次回顾，再看记没记。另加两道反向题：你问的是 Himawari 本来不知道的事；它已经先提醒过、你又问一遍。这两种都不许记。
6. **过线和读回。** 原题考 10 遍至少记 9 遍，两道反向题各 10 遍一次都不许记错。上线满 3 天，读生产的漏说条数，再抽看这段时间的回顾有没有记错。

<a id="options"></a>

## 放弃的做法

- **只把说明写得更醒目。** 仍靠它在答话时想起来；而且说明每轮都带着，写得越重越分走回答的注意力。
- **每答完一句就由另一个小模型判断。** 小模型看不到整段历史，不知道哪件事早就说过；要给它看全，每句话都多付一次钱。漏说次数不急，不值得。
- **答完当场让主模型再想一遍。** 每句话多一次模型调用，还占着对话，你接着说的下一句要等。

<a id="cost"></a>

## 代价

- 漏说次数晚几个小时到一天才出现。
- 回顾的正文变长。只有没记任何一条时才多问一次，照 2026-12-30 那次回顾的用量，一次约 0.001 美元，一天一两次。
- 考试约 0.05 美元，上限 0.2。
