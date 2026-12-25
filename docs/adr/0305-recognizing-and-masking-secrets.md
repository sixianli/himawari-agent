---
status: active
document_type: adr
decision_status: accepted
supersedes: "https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0167-sensitive-capture-package.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0183-mask-only-when-data-leaves-and-keep-the-original-inside.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0188-recognize-passwords-without-a-separator.md"
superseded_by: ""
date: "2026-11-26"
covers: "packages/sensitive-capture/src/redaction.ts, packages/sensitive-capture/src/machine-secrets.ts, packages/sensitive-capture/src/identifiers.ts, packages/sensitive-capture/src/restoration.ts, packages/sensitive-capture/src/secret-labels.ts, packages/sensitive-capture/src/json-text.ts, packages/application/src/services/model-egress.ts, packages/application/src/services/sensitive-interception-recorder.ts"
verified_at: "f01a76013ecd1f8c89cf8177430f9cb928701b40"
---

# ADR 0305：认出密码和密钥，只在数据出门时遮盖

<a id="contents"></a>

## 阅读导航

- [背景](#context)
- [决定](#decision)
- [实现对照](#implementation-map)
- [和 ADR 0286 的关系](#adr-0286)
- [放弃的做法](#rejected)
- [后果](#consequences)

<a id="context"></a>

## 背景

怎样认出密码、验证码、卡号、证件号、密钥，以及什么时候遮盖，原来分散在三份 ADR 里（0167、0183、0188）。这份 ADR 只写现在为真的做法。旧文全文在 `supersedes` 列的固定提交链接里。

遮盖指把认出的值换成“[密码]”这类占位文字。

<a id="decision"></a>

## 决定

1. 识别和遮盖的规则全部放在独立的包 `packages/sensitive-capture`：不依赖 Himawari 的其他包，不读写文件、数据库和网络，浏览器里也能用。散在别处的同类规则（受限证件号、诊断日志和追踪记录的字段名打码、网页抓取内容里的密钥）一律搬进这个包。
2. 只在数据发往外部时遮盖（发给模型、搜索服务等）。内部存储和给主人看的界面用原文，不整段拦下或丢弃。
3. 模型回复里抄回来的占位符，写库前按本次的对照表还原成原值；还原不了的原样保留，不猜。
4. 密码的认法：关键词（含中、英、日、韩）后接冒号、等号、“是/为/は”，或英文 is、中文“改成/设为”、韩文“는/은”，再接一个不含空白的值；关键词后直接空一格接 6 个字符以上的值也算。值是日期、版本号、网址、路径或命令重定向时不算，免得误遮普通句子。
5. 自遮盖规则第 3 版（2026-11-28，Andy 选“不换，只换密码和密钥”）起，发往外部只遮密码、验证码和密钥；银行卡号、证件号原样发出，它们的数字也不会被当成验证码遮掉。还停在第 1、2 版的对话（包括主对话）在下一轮自动换到第 3 版，只换这一次：这一轮的请求开头和上一轮不同，模型服务方的提示缓存在这一轮失效一次（按没有缓存的价格算一轮），之后照常命中。之所以不保留旧版本，是因为 iPhone 上只有一个主对话，不换就等于这条规则对 Andy 不生效。主人自己的数据导出固定用第 2 版，明文层照旧遮卡号和证件号。
6. “密码：”和密码不在一起时也要认（2026-12-24，事故 I-261224-jhvy）。请模型来判断就已经把密码给出去了，所以这一处只能由程序判断；程序不猜意思，只看位置和样子，宁可多遮。样子指不含空格、同时有字母和数字或带符号的一串字符。规则分四处：
   - 两条消息：前面几句里 Himawari 或主人提到密码，主人接着发来的短句里长得像密码的那一串遮掉；前一句以“密码：”结尾时，单独一个英文词或一串数字也遮。
   - 两行、两个字段：标签后面几行、几个字段里第一个长得像密码的遮掉；字段名本身是 `password` 这类词时，值直接遮。
   - 工具：命令里提到密码、输出又只有短短几行时，长得像密码的行遮掉。
   - 以前见过的密码：遮过一次的密码，以后任何请求里再出现都遮，旁边没有“密码”两个字也一样。程序只存带密钥算出的指纹（从指纹推不回密码），用的是已有的拦截记录表，不存密码。读不到这张表时不发请求。
7. 文字里夹着 JSON（带字段名的数据格式，整理记忆和自动复核的提示都是）时，按字段拆开遮，再按 JSON 的写法放回去，遮完仍是完整的 JSON。
8. 给对话起标题时，提示里只有主人的一句话，看不到前文。这句话不超过 80 个字、又含有长得像密码的词时，不请模型，直接用开头的字当标题。
9. 这些规则对所有对话立刻生效，不另设规则版本：旧版本的对话继续漏密码不可接受。只有原来会漏密码、或把正文遮坏的那几条历史消息会变，这样的对话缓存失效一次。

建记忆检索词表之前的遮盖见 [ADR 0300](0300-how-memory-works-now.md#model-view)。

[返回目录](#contents)

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `npm run check:boundaries`；`npm run check:egress-redaction` | |
| 2 | 已做 | `packages/sensitive-capture/test/redaction.unit.test.ts`「never leaves the original sensitive value behind」；`npm run check:egress-redaction` | |
| 3 | 已做 | `packages/sensitive-capture/test/restoration.unit.test.ts`「[mask-not-block] restores a placeholder the model copied into its answer」；`packages/sensitive-capture/test/restoration.unit.test.ts`「leaves a placeholder it cannot find, and leaves the unnumbered machine secret as is」 | |
| 4 | 已做 | `packages/sensitive-capture/test/redaction.unit.test.ts`「applies the looser password forms only from ruleset 2 and keeps the strict form in both」；`packages/sensitive-capture/test/redaction.unit.test.ts`「leaves benign text untouched: %s」 | |
| 5 | 已做 | `packages/sensitive-capture/test/redaction.unit.test.ts`「[I-129] keeps card and identity numbers from ruleset 3, and still masks passwords and codes next to them」；`test/integration/thread-prompt-bundles.test.ts`「[I-129] moves a conversation still masking card and identity numbers to the current ruleset on its next turn, once」 | |
| 6 | 已做 | `packages/runtime-pi/test/prompt-prefix.compat.test.ts`「[I-261224-jhvy] masks a password sent after its label in the message before, append-only from the first request」；`packages/sensitive-capture/test/split-secrets.unit.test.ts`「finds the password in a quoted conversation with a reply between」；`packages/application/test/model-egress-split-passwords.unit.test.ts`「masks a password whose label is in the field before it」；`packages/application/test/model-egress-split-passwords.unit.test.ts`「masks what a password command printed」；`test/integration/sensitive-interceptions.test.ts`「[I-261224-jhvy] still hides a password named before a restart when it comes back with no label near it」；`packages/application/test/model-egress-split-passwords.unit.test.ts`「sends nothing while the earlier ones cannot be read, and sends once they can」 | |
| 7 | 已做 | `packages/sensitive-capture/test/split-secrets.unit.test.ts`「masks %s and nothing around it」；`packages/application/test/model-egress-split-passwords.unit.test.ts`「keeps a prompt's JSON readable when a value inside it is masked」 | |
| 8 | 已做 | `apps/agent-service/test/production-thread-titles.unit.test.ts`「[I-261224-jhvy] names the thread by its opening words, with no model request, after %s」；`test/integration/subthreads.test.ts`「[I-261224-jhvy] titles a round that may be only a password by its own words, without a model」 | |
| 9 | 已做 | `packages/sensitive-capture/test/split-secrets.unit.test.ts`「also covers conversations still on masking ruleset %i」；`packages/application/test/model-egress-split-passwords.unit.test.ts`「sends the same bytes for earlier messages as the conversation grows」 | |

<a id="adr-0286"></a>

## 和 ADR 0286 的关系

[ADR 0286](0286-the-main-model-reads-and-writes-memory-itself.md) 决定以后不再给记忆标“敏感”、取消敏感审批，只有密码、密钥由程序拒存，发出前的出口遮盖保留。那一步编码完成后，这份 ADR 的识别规则改为用来拒存密码和密钥，出口遮盖不变。

[返回目录](#contents)

<a id="rejected"></a>

## 放弃的做法

- 存储时就把含机密的整段拦下：主人自己的数据在自己机器上，拦下只会让记忆和记录残缺。
- 宽泛地把“关键词后面的任何词”都当密码：会把普通句子遮得看不懂。

[返回目录](#contents)

<a id="consequences"></a>

## 后果

- 主人在自己的界面里看到的都是原文；发出去的请求里认得出的机密都被遮住。
- 认不出的写法仍会原样发出：密码本身像普通词的（中文词一概认不出；英文词只有紧跟在“密码：”“密码是：”这类标签后面才认得出，“密码是多少？”后面单独一个 `sunflower` 认不出），以及先发密码、后说“这是密码”的，第一次会漏，说了之后才遮。
- 会多遮：聊密码的那几句里，长得像密码的型号、订单号也会变成占位符。模型把占位符抄进回答时，程序换回原文，所以主人看到的是原文；抄进工具参数时不换回，工具收到的还是占位符。
- 主人清空拦截记录、服务又重启之后，以前的密码要重新见到一次才认得。

[返回目录](#contents)
