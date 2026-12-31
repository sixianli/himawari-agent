---
status: active
document_type: adr
decision_status: accepted
supersedes: "https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0200-portable-export-of-memories-and-decisions.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0233-rule-book-joins-the-data-export.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0235-chat-history-export.md, https://github.com/sixianli/himawari-agent/blob/7d0ffcd52cbb69d4941871cf9bf08d93f3843da8/docs/adr/0289-data-export-v5-drops-owner-proposals.md"
superseded_by: ""
date: "2026-11-26"
covers: "packages/persistence-sqlite/src/data-export/export.ts, apps/admin-cli/src/data-command.ts"
verified_at: "beb5effee578a7074cb9d57f1f225a89f5269b40"
---

# ADR 0304：记忆、规则和聊天记录的导出

<a id="contents"></a>

## 阅读导航

- [背景](#context)
- [决定](#decision)
  - [记忆、规则和决策记录：能导出也能导入](#data-export)
  - [聊天记录：只导出](#chat-export)
  - [机密怎样处理](#secrets)
- [实现对照](#implementation-map)
- [放弃的做法](#rejected)
- [后果](#consequences)

<a id="context"></a>

## 背景

愿景要求主人的数据“拿得走”。导出的格式和规矩原来分散在四份 ADR 里（0200、0233、0235、0289），每次加一类数据就升一次格式版本。这份 ADR 只写现在为真的做法。旧文全文在 `supersedes` 列的固定提交链接里。

<a id="decision"></a>

## 决定

每条的细节在下面各小节。

1. **记忆、规则和决策记录能导出，也能导入。** 只往空库里导，全部在一个事务里原样写入，旧格式和被改过的文件整份拒绝。
2. **聊天记录只导出。** 附件只导出清单，不带文件本体；加 `--live` 时只读打开正在用的库。
3. **导出的明文里没有密码、密钥，也没有银行卡号和证件号。** 原文只进口令加密的封存文件；没设口令时扣留的原文不导出。文件会离开 Himawari，所以这里比发给模型时遮得多（[ADR 0305](0305-recognizing-and-masking-secrets.md) 第 5 条）。

<a id="data-export"></a>

### 记忆、规则和决策记录：能导出也能导入

- 格式 `himawari.data-export.v11`（v6 起不再含 Muse 对照条目，v7 起记忆不再带敏感话题标签，v8 起每台设备的能力写成“直接做、先问我、不许”三选一，v9 起每条记忆和它的每个历史版本写明从哪来，取代“待确认”那一项，v10 起不再带模型预评和旧的提醒反馈，v11 起不再带已停掉的每日回看对话留下的旧记录），一个文件夹：`manifest.json`（格式、迁移序号、每个文件的字节数、行数、SHA-256、各类条数、扣留数和没导出的项）；`data/*.jsonl`（键排序的规范 JSON，一行一条：记忆连同它的历史、来源、人物和置顶，人物，导入批次，整理记录，决策记录，规则和规则的全部历史版本）；`schema/*.schema.json`；给人读的 `MEMORY.md`、`memory/<类别>.md` 和 `RULES.md`。
- 导出范围：在用、已归档、回收站里的记忆；正在删除和已验证删除的不导出，只在清单里计数。
- 导入只往空库里导：目标库的记忆和规则表必须为空，全部在同一个事务里原样写入。旧版本格式的文件整份拒绝（`DATA_IMPORT_FORMAT_UNSUPPORTED`），不做半套导入。
- 导入前校验清单、字节数、哈希、每行对照 JSON Schema、规则编号不重复、历史修订号递增等。
- App 里的入口是“导出我的数据”：一个压缩包里有聊天、照片和文件原件、做过的事（连同项目清单）、Himawari 自己邮箱里的信和附件、记忆和规则，附一个断网也能看能搜的 `打开看.html`。包由 `apps/agent-service/src/data-pack/build-data-pack.ts` 边读边写到服务器磁盘，不限大小，留 24 小时；手机分段下载。包里的 `记忆和规则/` 就是上面的格式，能原样导回来。

<a id="chat-export"></a>

### 聊天记录：只导出

- 格式 `himawari.chat-export.v1`，和记忆导出并列、互不改动：`data/threads.jsonl`（一个对话一行，消息嵌在里面）、每个对话一个给人读的 Markdown 文件、索引 `CHATS.md`。
- 进行中、已归档、回收站里的对话都导出；用命令行导出时，附件只导出清单（名字、大小、类型），不带文件本体；App 导出的包里带原件，清单多一项 `path` 指向它。
- 命令行 `himawari data export-chats` 和其他数据命令一样默认要求服务已停；加 `--live` 时只读打开数据库，不用停服务。`--live` 只对 `export-chats` 和 `export-browser-use` 生效。`export-browser-use` 只读最近一段时间浏览器的用法（开过哪些网站、你当时说的话、有没有打开），给[浏览器走查](0392-one-browser-shared-by-you-and-himawari-that-shows-up-and-answers-your-touch.md#implementation-notes)取考题，结果不出生产机，要传出的部分先加密。`export-chats --live` 用在运维动作 `eval-chats` 上：评测从真实对话挑题时，导出结果在生产机上用 `scripts/operations/eval-export.pub.pem` 加密后才传出，见 `scripts/operations/production-ops.sh`。

<a id="secrets"></a>

### 机密怎样处理

- 一段文字认出密码、密钥、证件号这类值时，明文层放遮盖后的文字；遮盖后仍像机密就放占位符，标为扣留，原文只进口令加密的封存文件 `sealed/sealed.enc`（scrypt 派生密钥加 AES-256-GCM）。没设口令时，扣留的原文不导出。
- 决策记录里模型的输入输出等证据默认不导出，只在 `--with-evidence` 并设了口令时进封存文件。

[返回目录](#contents)

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/integration/data-export.test.ts`「[P1-6] exports, imports into an empty database and exports again with identical data」；`test/integration/data-cli.test.ts`「[P1-6][reverse] import needs the confirmation phrase and inspect rejects a tampered export」；`test/integration/data-export-rules.test.ts`「[P1-6] exports every stored rule with its full history and imports it byte for byte」；`clients/apple/Tests/HimawariManageTests/DataTransferTests.swift`「testExportStartsWithFaceIdFollowsThePackingAndSavesTheCheckedFileInParts」 | |
| 2 | 已做 | `test/integration/chat-export.test.ts`「[多人7] exports threads and messages one-to-one with the database」；`test/integration/chat-export.test.ts`「[多人7] attachment tags become a list of name, size and kind, with no payload reference」；`test/integration/data-cli.test.ts`「[EVAL-CHATS] export-chats --live reads a running deployment read-only and keeps passwords out」 | |
| 3 | 已做 | `test/integration/data-export.test.ts`「data export: no plaintext secrets outside the sealed file」；`test/integration/chat-export.test.ts`「[多人7] secrets never appear in the readable files, and the sealed file keeps the originals (negative case)」；`test/integration/data-cli.test.ts`「[P1-6][reverse] refuses an unsealed export that would lose withheld text, and an unsafe passphrase file」 | |

<a id="rejected"></a>

## 放弃的做法

- 往已有数据的库里合并导入：重复和冲突无法确定地处理，宁可只导入空库。
- 兼容读取旧格式：旧格式缺规则等数据，导入后会悄悄少一块。
- 聊天记录也做导入：没有需求，导入会牵出对话历史和模型历史的一致性问题。

[返回目录](#contents)

<a id="consequences"></a>

## 后果

- 主人随时能把记忆、规则和聊天记录整份拿走，人能读，程序能校验。
- 每加一类要导出的数据，格式版本加一，旧版本的导出文件不能再导入。

[返回目录](#contents)
