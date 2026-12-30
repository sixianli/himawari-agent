---
status: active
supersedes: ""
superseded_by: ""
date: "2026-11-13"
covers: "packages/application/src/services/thread-prompt-bundle-service.ts, packages/memory-engine/src/segmentation.ts, packages/runtime-pi/src/provider-refusal.ts, packages/sensitive-capture/src/external.ts, packages/sensitive-capture/src/identifiers.ts, packages/sensitive-capture/src/machine-secrets.ts, packages/sensitive-capture/src/mail-codes.ts, packages/sensitive-capture/src/redaction.ts, packages/sensitive-capture/src/secret-labels.ts, packages/sensitive-capture/src/secret-like.ts, scripts/check-meaning-word-lists.mjs, packages/application/src/services/phone-call-run.ts"
verified_at: "f01a76013ecd1f8c89cf8177430f9cb928701b40"
---

# 词表登记表

<a id="contents"></a>

## 阅读导航

- [这份登记表管什么](#scope)
- [登记表](#register)
- [没有进来的地方](#outside)
- [怎么登记或删除](#how-to-change)

<a id="scope"></a>
## 这份登记表管什么

Andy 在 2026-11-12 定的原则（[ADR 0249](adr/0249-the-model-judges-meaning-where-word-lists-guessed-it.md)）：理解用户的意思（意图、时效、是否明说等）一律交给模型判断，不用关键词表、正则或写死的词典。这条原则已经被违反过三次（涉钱词、ADR 0249 的 T1 到 T6、规则管多久的词表），所以做成门槛：`npm run check:meaning-word-lists`（[`scripts/check-meaning-word-lists.mjs`](../scripts/check-meaning-word-lists.mjs)）在 `apps`、`packages`、`clients` 的非测试源码里找三种形状：名字带 MARKERS、KEYWORDS、PHRASES、STOPWORDS、LEXICON、WORDS 的列表或正则；含三个以上并列词的正则；连续四条以上中日英自然语言字符串的数组。每个命中必须在下面登记；没登记，检查失败。

这张表是检查脚本的唯一数据来源，改表不改脚本。类别只有这几种，没有“理解用户的意思”这一类：

| 类别 | 意思 |
| --- | --- |
| 格式解析 | 解析固定格式或我们自己生成的文字，不判断用户想说什么 |
| 安全底线 | 在模型看见内容之前必须由程序确定地遮盖或标记，只会多遮、多标，不会降低敏感级别 |
| 检索分词 | 搜索分词或排序用，不做任何决定 |
| 主人自定义规则 | 词是主人自己给的，匹配就是规则本身的含义 |
| 待删除 | 已经确定要改成模型判断，写明期限；期限过了词表还在，检查失败 |

[返回阅读导航](#contents)

<a id="register"></a>
## 登记表

| 文件 | 名字 | 类别 | 理由 | 期限 |
| --- | --- | --- | --- | --- |
| `packages/sensitive-capture/src/external.ts` | `PLACEHOLDER` | 格式解析 | 认出我们自己生成的占位符 | |
| `packages/sensitive-capture/src/secret-like.ts` | `PLACEHOLDER` | 格式解析 | 同上 | |
| `packages/sensitive-capture/src/redaction.ts` | `EGRESS_PLACEHOLDER_PATTERN` | 格式解析 | 同上 | |
| `packages/sensitive-capture/src/redaction.ts` | `LOCATED_PLACEHOLDER` | 格式解析 | 同上 | |
| `packages/sensitive-capture/src/secret-labels.ts` | `VERIFICATION_CODE_KEYWORD` | 安全底线 | 发给模型之前遮盖验证码；必须每次得出同样字节（.claude/rules/prompt-prefix.md 第 11 条） | |
| `packages/sensitive-capture/src/mail-codes.ts` | `CODE_WORD` | 安全底线 | 寄到网站专用地址的信，发给模型之前遮盖注册用的验证码（ADR 0382 决定 11）；比上一行多认带字母的码，只会多遮 | |
| `packages/sensitive-capture/src/picture-secrets.ts` | `PICTURE_LABEL` | 安全底线 | 画面离开手机前把密码涂黑（ADR 0401 决定 9）；密码表之外、贴纸和卡片上常见的叫法，只会多涂 | |
| `packages/sensitive-capture/src/redaction.ts` | `JP_MY_NUMBER_KEYWORD` | 安全底线 | 同上，日本个人番号 | |
| `packages/memory-engine/src/segmentation.ts` | `STOPWORDS` | 检索分词 | 检索分词时丢掉“的、了、什么”，只影响召回，和向量检索并用 | |
| `packages/application/src/services/thread-prompt-bundle-service.ts` | `SCHEMA_TEXT_KEYWORDS` | 格式解析 | JSON Schema 的关键字，不是自然语言 | |
| `packages/application/src/services/thread-prompt-bundle-service.ts` | `SCHEMA_VALUE_KEYWORDS` | 格式解析 | 同上 | |
| `packages/application/src/services/thread-prompt-bundle-service.ts` | `SCHEMA_MAP_KEYWORDS` | 格式解析 | 同上 | |
| `packages/runtime-pi/src/turn-material.ts` | `METADATA_MARKERS` | 格式解析 | 认出我们自己写进资料块的标记行，取出里面的种类，判断这份资料以前附过没有（ADR 0361） | |
| `apps/agent-service/src/production-chat-files.ts` | `CARD_PLACES` | 格式解析 | 从我们自己写的附件说明里取出文件在电脑里的位置，删聊天时照着删（ADR 0375） | |
| `packages/runtime-pi/src/provider-refusal.ts` | `GATEWAY_NAME_BEFORE_WORDS` | 格式解析 | 认出 Magpie 在供应商报错前面加的“名字: ”，去掉后再和同文件 `UNTYPED_QUOTA_OPENINGS` 里供应商固定的额度用完回执比开头；读的是机器回执，不是用户的话（ADR 0363 第 1 条） | |
| `packages/application/src/services/phone-call-run.ts` | `FIXED_PHRASES` | 格式解析 | 电话里由程序放出来的几句固定日语（道谢、道歉、请再说一遍），开打前先合成好声音；只往外说，不拿来比对任何人的话（ADR 0402） | |
| `clients/apple/scripts/check-swift-names.mjs` | `SWIFT_KEYWORDS` | 格式解析 | Swift 语言的保留字，读我们自己的源代码时跳过它们，不是用户的话 | |
| `clients/apple/App/UITests/RealModelRounds.swift` | `earlier` | 格式解析 | 界面测试先放进去的一段编的旧对话，一问一答；只往里放，不拿来比对任何人的话（ADR 0412 的上线后验收） | |

[返回阅读导航](#contents)

<a id="outside"></a>
## 没有进来的地方

- 脚本不扫 `scripts/`、`evals/`、测试和 `packages/prompt-catalog`（给模型的提示词）。
- 脚本也不扫 [apps/control-center/src/i18n/](https://github.com/sixianli/himawari-agent/tree/4a019e2a2ebb37e9d8554ee4e86fb4ac315f1d34/apps/control-center/src/i18n)（界面文案）。并列词正则只在里面有中日文字符，或有少数几个常见英文词时才算命中，所以只写英文单词的并列正则（例如 `always|never|sometimes`）抓不到（Andy 2026-11-14 定暂不补）。
- 脚本是静态扫描，看不到运行时拼出来的词表，也看不到写在数据文件里的词。它拦的是最常见的写法，不是证明；评审时仍要问一句“这里是不是在猜用户的意思”。
- 唤醒名（例如苹果端主人叫 Himawari 才唤醒）只比主人配置的名字，不是词表；设备常开监听不能每句话送模型。

[返回阅读导航](#contents)

<a id="how-to-change"></a>
## 怎么登记或删除

- 新增命中：先问这是不是在判断用户话里的意思。是，就改成交给模型判断（照 [ADR 0249](adr/0249-the-model-judges-meaning-where-word-lists-guessed-it.md) 的做法：模型给结构化答案，程序严格解析、失败走安全默认、校验原话出处）。不是，就在上表加一行，写类别和理由。
- 要新增类别，必须 Andy 同意，同时改本文件的类别表和脚本里的 `ALLOWED_KINDS`。
- 登记的词表被删掉或改名后，同一个提交里删掉对应的行；“待删除”行可以提前登记，用来让还没合并的分支不被拦。

[返回阅读导航](#contents)
