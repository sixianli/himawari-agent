---
status: active
document_type: adr
decision_status: accepted
approved_version: "4b9cf9622bb2"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrCbuSWZvqxPiRYbWd31M3PD"
approved_at: "2026-12-13T22:49:49Z"
approved_choice: "同意(版本 4b9cf9622bb2)"
supersedes: ""
superseded_by: ""
date: "2026-12-13"
covers: "packages/application/src/services/attachment-tags.ts, packages/application/src/services/context-projection-service.ts, apps/agent-service/src/production-owner-steering.ts, apps/agent-service/src/production-uploaded-files.ts, packages/platform-node/src/device-api-routes.ts, packages/gateway-contracts/src/chat-attachments.ts, clients/apple/Sources/HimawariCore/ChatAttachments.swift, clients/apple/Sources/HimawariCore/MessageAttachments.swift, clients/apple/Sources/HimawariChat/Attach/AttachSources.swift"
verified_at: "1c168149e0efbcf2edca10611c3ae38dd9b01641"
implementation: implemented
---

# ADR 0332：发给 Himawari 的文件原样完整放进你的电脑，它按需去读，不再把全文塞进消息

<a id="contents"></a>

## 阅读导航

- [两个问题的回答](#answers)
- [前提](#premises)
- [决定](#decision)
- [实现对照](#implementation-map)
- [上线顺序](#delivery-order)
- [放弃的做法](#options)
- [后果](#consequences)

<a id="answers"></a>

## 两个问题的回答

**大厂遇到同样情况怎么做、用户看到什么。**

- **Claude。** 对话里单个文件最大 500 MB（<https://support.claude.com/en/articles/8241126-what-kinds-of-documents-can-i-upload-to-claude>）。项目里的资料接近或超过上下文窗口时自动改成检索：不再一次全部载入，而是用“project knowledge search tool”只取相关部分，界面上有标记（<https://support.claude.com/en/articles/11473015-retrieval-augmented-generation-rag-for-projects>）。Anthropic 自己写的做法是“just in time”：agent 只拿着文件路径这类轻量的指引，“use these references to dynamically load data into context at runtime using tools”，例如用 head、tail 看大量数据（<https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents>）。
- **ChatGPT。** 单个文件最大 512 MB，文本和文档每个文件上限 200 万 token（<https://help.openai.com/en/articles/8555545-file-uploads-faq>）；读文件用 file search，按语义和关键词检索已上传的文件（<https://developers.openai.com/api/docs/guides/tools-file-search>）。
- **用户看到什么。** 两家都是：文件要么完整收下，要么上传前就说超过上限；不会悄悄只收前四分之一。问到文件里任何一段，它都去文件里找。

**这是根因还是表面修补。** 根因。2.54 MB 的文件不管上限调到多大都塞不进一次对话（这轮只收了四分之一，第一次调用就是 27 万 token），所以问题不在上限的数字，而在“附件 = 把全文贴进消息”这个做法。本方案换掉这个做法；只调大上限是表面修补，见[放弃的做法](#options)。

<a id="premises"></a>

## 前提

1. 生产实测（2026-12-13 22:40 JST 这一轮，production-ops eval-chats 运行 49117322873，导出里的附件信息，不含内容）：文件 `andy-memory-export-2026-12-12.md`，2,537,652 字节，`truncated: true`。
2. 截断发生在 iPhone 上传之前：`clients/apple/Sources/HimawariCore/ChatAttachments.swift` 第 193 行 `let clipped = MessageAttachments.clip(body, characters: limits.textCharacters)`；上限来自 `packages/platform-node/src/device-api-routes.ts` 第 605 行 `textCharacters: Math.min(CHAT_ATTACHMENT_TEXT_CHARACTERS, …)`，`packages/gateway-contracts/src/chat-attachments.ts` 第 1 行写死 `CHAT_ATTACHMENT_TEXT_CHARACTERS = 256 * 1024`。
3. 截断标记到了服务端就丢了：`packages/application/src/services/attachment-tags.ts` 第 33 行只输出 `<file name="${name}">\n${content}\n</file>`，不带 `truncated`；App 上也没有提示。所以 Himawari 是从内容断在半句猜出来的。
4. 全文贴进消息，而且之后每一轮都再贴一遍：`packages/application/src/services/context-projection-service.ts` 第 366 行起，历史里主人的消息每轮都经 [`expandAttachments`](https://github.com/sixianli/himawari-agent/blob/261b368ca79a6093018d5e5ee908d92c1e90f715/packages/application/src/services/context-projection-service.ts) 展开。生产实测（run-timeline 运行 49117515584）：这一轮第一次调用输入 271,123 token；下一轮两次调用 239,781 和 217,930 token，两轮都触发了压缩（`runtime.compaction_proposed`）；压缩上限 `packages/runtime-pi/src/compaction-prefix.ts` 第 90 行 `COMPACTION_TRIGGER_CAP_TOKENS = 150_000`。
5. 每人一台电脑已经在用，主对话的编程工具都在电脑里跑：`apps/agent-service/src/production-computer-tools.ts` 第 25 行 `COMPUTER_TOOLS = ["read", "write", "edit", "bash", "find", "grep", "ls"]`；电脑镜像装了 pandoc、pdfminer、python-docx、openpyxl、python-pptx、pypdf、ripgrep（`packages/runtime-sandbox/computer-image/Dockerfile` 第 7–16 行）。
6. iPhone 上 Word、Excel、PowerPoint 根本加不进来：`clients/apple/Sources/HimawariChat/Attach/AttachSources.swift` 除了图片和 PDF，其余都按 UTF-8 文本解（第 45 行），docx/xlsx/pptx 是压缩包，解不出就报“读不了”；不是 UTF-8 的文本（GBK、Shift-JIS）同样报错。
7. “照片和文件”里只留转出的文字，不留原件：`apps/agent-service/src/production-uploaded-files.ts` 第 47 行把 PDF/Word 记成 `${file.name}.txt`。
8. 上传在 App 内存里进行，最多 90 秒：`clients/apple/Sources/HimawariChat/ChatStore.swift` 第 641 行 `uploadLimit = .seconds(90)`，准备中的消息只存在内存（第 99 行 `preparingWork`），App 被关掉就丢。
9. 服务端已有设备大文件上传的上限配置 `device.upload.file_bytes`（默认 200 MB，`packages/application/src/ports/device-limits.ts` 第 41–47 行），可以在配置里改，App 能从服务端读到。

<a id="decision"></a>

## 决定

1. **原样完整上传，不截断。** iPhone、Mac、分享面板把文件原件分块上传，能断点续传，App 关掉重开接着传；上限从服务端配置读（`device.upload.file_bytes`），超过上限在发出前就说清“这个文件 X MB，上限 Y MB”，不发。手机上不再转文字、不再截断。图片保持现在的做法（按模型能收的大小压缩后给模型看），另外也保存原图。
2. **文件放进你的电脑。** 服务端收下消息时（不是开跑时，所以中途追加的消息一样处理），把原件写进你的电脑 `/home/himawari/workspace/uploads/<对话>/<文件名>`；PDF、Word、Excel、PowerPoint 在电脑里用现成的工具转出一份文字版放在旁边。“照片和文件”里登记原件，能下载原样文件。
3. **模型看到一张文件卡，需要时去读。** 消息里放文件卡：名字、大小、类型、在电脑里的路径、总行数，加文本开头一段和 Markdown 标题目录（带行号）。整个文件够小时直接把全文放进消息（和现在一样快），“够小”按这轮所用模型的上下文窗口现算：不超过这个模型触发压缩的量的 1/20（现在的模型是 7,500 token），换模型自动跟着变。大文件由模型用电脑里的 read（按行号分段）和 grep 去读。之后的轮次历史里只带文件卡，不再每轮重贴全文。
4. **说实话。** 文件读不了、转不出、电脑还没准备好，文件卡上照实写，App 上照实显示；不再有任何“悄悄只收一部分”的路径。
5. **删掉过时的部分。** `MessageAttachments.clip`、标签里的 `truncated`、`CHAT_ATTACHMENT_TEXT_CHARACTERS`、配置里的 `textCharacters`、iPhone 上的 PDF 转文字，以及网页端留下的 `/api/payload/v1/attachment`、`/api/payload/v1/image` 两个没人调用的接口。
6. **门槛。** 端到端测试：发一个 2.5 MB 的文件，模型能用 read 读到最后一行，这轮第一次调用的输入 token 不超过上面算出的量加系统提示；反向：一个几 KB 的文件仍然全文直接进消息、不调工具。另加检查：源码里不许再出现按字符数截断附件的写法。事故 I-261213-bbux 以这道门槛关闭。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `clients/apple/Tests/HimawariCoreTests/ChatAttachmentTests.swift`「aLongFileGoesUpWholeInServerSizedPiecesAndTheTagIsTheServersAnswer」；`clients/apple/Tests/HimawariCoreTests/ChatAttachmentTests.swift`「anUploadThatWasCutOffPicksUpFromWhereTheServerSaysItGot」；`clients/apple/Tests/HimawariCoreTests/ChatAttachmentTests.swift`「aFileOverTheServerLimitIsRefusedWithBothSizesBeforeAnythingIsUploaded」；`clients/apple/Tests/HimawariCoreTests/ChatAttachmentTests.swift`「aPhotoKeepsItsOriginalAlongsideTheShrunkCopyTheModelSees」 | |
| 2 | 已做 | `test/qualification/user-computer-qualification.ts`「Word、Excel、PowerPoint、PDF 在电脑里转出文字版；旧版 .doc 照实说读不了」；`apps/agent-service/test/production-chat-files.unit.test.ts`「同名文件不覆盖前一个，后一个加编号」；`apps/agent-service/test/production-chat-files.unit.test.ts`「新的文件标签带着原件，登记成原来的类型、能下载原样文件」 | |
| 3 | 已做 | `apps/agent-service/test/production-chat-files.unit.test.ts`「2.5 MB 的长文件不整份给模型：给行数、开头和带行号的标题目录，文件卡远小于直接放全文的上限」；`apps/agent-service/test/production-chat-files.unit.test.ts`「反向：几 KB 的小文件全文直接进消息，不用再去读」；`apps/agent-service/test/production-chat-files.unit.test.ts`「够小就直接放全文的上限按模型现算：百万上下文的模型是 7,500 token，没有上下文窗口时一律给文件卡」 | |
| 4 | 已做 | `apps/agent-service/test/production-chat-files.unit.test.ts`「不是文字的文件照实说读不了，不编内容」；`apps/agent-service/test/production-chat-files.unit.test.ts`「超过保存上限没留原件的，照实登记成没有副本」 | |
| 5 | 已做 | `npm run check:attachment-clipping`；不再出现「CHAT_ATTACHMENT_TEXT_CHARACTERS、textCharacters」 | |
| 6 | 已做 | `test/qualification/user-computer-qualification.ts`「用户发来的 2.5 MB 文件完整放进电脑，模型看文件卡，用 read 按行号读到最后一行」；`apps/agent-service/test/production-chat-files.unit.test.ts`「反向：几 KB 的小文件全文直接进消息，不用再去读」；`npm run check:attachment-clipping` | |

<a id="delivery-order"></a>

## 上线顺序

1. 服务端：分块上传接口（上限读配置）、存原件、收消息时写进电脑并转文字、文件卡和“够小直接放”的现算、历史只带文件卡、“照片和文件”登记原件。已存的旧附件（最多 26 万字）照同样办法当文件处理。端到端门槛跟这个 PR 一起进。
2. iPhone、Mac、分享面板：分块续传、上限提示、上传进度，删掉截断和手机上转文字。附真机正向（2.5 MB 文件读到最后一段）和反向（超上限的文件发不出、提示清楚）截图。
3. 删掉第 5 条列的过时代码和接口。

<a id="options"></a>

## 放弃的做法

- **把 256K 调大。** 2.54 MB 的中文文件远超一次对话能放的量；就算放得下，之后每一轮都要重贴、每轮触发压缩，又慢又贵，压缩还会把它摘要掉。
- **服务端先把大文件摘要再给模型。** 摘要会丢细节，问到具体一天的记录就答不上，和 Andy 要的“读全”相反。
- **向量检索（Claude 项目、ChatGPT file search 的做法）。** 适合几十上百份资料组成的资料库；对话里发的单个文件，按行号读和 grep 拿到的是原文，比检索片段更准，而且不用新建索引。以后要做“资料库”时再加。
- **另做一个只读附件的专用工具，不经电脑。** 会和电脑里的 read、grep 重复，而且读不了 Excel、跑不了 Python；电脑已经是每人一台、一直在用。

<a id="consequences"></a>

## 后果

- 任何大小（上限以内）的文本、PDF、Office 文件都能完整读到；iPhone 终于能发 Word、Excel、PowerPoint 和非 UTF-8 文本。
- 大文件那一轮第一次调用从 27 万 token 降到文件卡的几千 token，之后每轮不再重贴，首字更快、花费更低、不再每轮压缩。
- 读大文件要多几次工具调用，每次约 0.5 秒（这轮生产里每次工具调用从发出到拿到结果约 0.5 秒）。
- 依赖你的电脑：电脑起不来时文件卡照实说“还没准备好”，这一轮读不到文件内容。
