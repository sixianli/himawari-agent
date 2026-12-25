---
status: active
document_type: adr
decision_status: accepted
approved_version: "56b7738531d7"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrKWzVw9jKJ7gCTqcSpEmcoF"
approved_at: "2026-12-13T03:22:44Z"
approved_choice: "同意(版本 56b7738531d7)"
supersedes: ""
superseded_by: ""
date: "2026-12-13"
covers: "packages/application/src/services/model-visibility.ts, packages/runtime-pi/src/pi-runtime-adapter.ts, packages/application/src/services/thread-execution-projection.ts, apps/agent-service/src/production-mcp-memory-writer.ts, packages/persistence-sqlite/src/sqlite-external-memory-proposal-operations.ts, scripts/check-classification-gates.mjs"
verified_at: "1c168149e0efbcf2edca10611c3ae38dd9b01641"
implementation: implemented
---

# ADR 0331：只剩“密码密钥不给模型”一条，其余数据等级删掉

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

1. ChatGPT 和 Claude 怎么做：它们在“要不要记下来”这一步由模型判断敏感话题，记下来以后不再给每条数据挂等级，也不会因为等级让回答、步骤或工具表现不一样。Claude 默认不把健康、宗教、政治等话题写进记忆，可以在设置里打开，证件号这类永远不存；ChatGPT 说过会避免主动记健康信息，除非用户明说。用户看到的永远是“记了什么、能删”，看不到“敏感”这种标签。
2. 根因还是表面：步骤页的修复（PR 1240）是让读取侧能读“敏感”的载荷，属于修症状。根因是系统里还留着一个已经不决定任何事情的“敏感”等级：它不再挡模型，却还会在数据里一路往上传（这一轮带进一条“敏感”，之后存的回答也是“敏感”，下一轮又带进来），每个按等级比较的地方都可能再出同类错误。I-129（2026-11-28 主模型被“敏感”拦下不回复）和 I-261213-riye（步骤页全空）是同一个原因的两次。

<a id="premises"></a>

## 前提

1. Andy 2026-11-28 定：只保留“密码、密钥永远不给模型”这一条硬规则，其他都可以给主模型看（项目记忆；`docs/incidents-and-gates.md` 的 I-129 行：“根上改为只有密码、密钥不给模型（Andy 2026-11-28 定）”）。
2. 模型能看的范围是 public、private、sensitive 三级，只有 restricted 不给：`packages/application/src/services/model-visibility.ts` 的 `MODEL_VISIBLE = ["public", "private", "sensitive"]`。
3. 运行时会把一轮的等级往上抬：`packages/runtime-pi/src/pi-runtime-adapter.ts` 的 `#raiseVisible` 在上下文或工具结果带进更高等级时，把这一轮之后写的消息和工具载荷都升级；过程记录事件仍按这一轮原来的等级记（`run-coordinator.ts` 的 `traceScope` 用 `input.context.dataClassification`）。
4. 生产实测：2026-12-12 23:30–23:41Z 主对话里主人消息都是 private，回答全是 sensitive（production-ops run-timeline，运行 49043104501）；2026-12-12 16:14Z 和 2026-12-10 00:14Z、01:04Z 的回答也都是 sensitive（run-timeline 运行 49043175219、49043273137），所以至少从 12-10 起主对话每一轮都被抬成 sensitive。
5. 11-28 的清理没做完：`ci/classification-gates-pending.json` 里还登记着 3 个文件“记忆仍按‘敏感’分流，第二个 PR 删”（`production-mcp-memory-writer.ts`、[`automatic-memory-service.ts`](https://github.com/sixianli/himawari-agent/blob/f84bec09d539f99169fd4319a51e42651a2c751e/packages/application/src/services/automatic-memory-service.ts)、`sqlite-external-memory-proposal-operations.ts`）。
6. 记忆早已不再判断“敏感”：`docs/adr/0300-how-memory-works-now.md` 第 145 行，“2026-11-28 起（I-129），手动添加、导入、提醒、外部 agent 推送和同步也一样，不再判断‘敏感’、不再要主人批准；改动前已经存成 sensitive 的记录照旧可读”。外部接入也一样：`docs/adr/0307-external-agents-and-the-memory-hub.md` 第 82 行。
7. 模型配置里的 `allowedDataClassifications` 只在 `packages/platform-node/src/strict-configuration.ts` 里被允许出现，全仓库没有读它的地方（I-129 门槛：“线上旧配置里留着这一栏也不再起作用”）。
8. 工具权限只在等级不给模型看时才查范围：`packages/application/src/services/action-policy-service.ts` 的 `!isModelVisible(intent.dataClassification) && !…includes(…)`。
9. 现有检查 `scripts/check-classification-gates.mjs` 只拦“等级和某个字面值比较”，拦不到两个等级互相比较（`payload.dataClassification !== event.dataClassification`），所以没拦下这次的 bug。
10. 载荷的等级写在加密的认证数据里：`packages/platform-node/src/payload-protector.ts` 的 `canonicalPayloadAad` 含 `classification`，改一条已存载荷的等级要重新加密。
11. 业界来源：<https://support.claude.com/en/articles/11817273-use-claude-s-chat-search-and-memory-to-build-on-previous-context>（“By default, Claude does not store topics related to personal or sensitive subject matter, like your health”，可在设置里打开；证件号、金融账号永远不存）、<https://openai.com/index/memory-and-new-controls-for-chatgpt/>（“steer ChatGPT away from proactively remembering sensitive information, like your health details – unless you explicitly ask it to”）。

<a id="decision"></a>

## 决定

1. 数据只分两种：能给模型看的（统一叫 private），和密码、密钥这类永远不给模型的（restricted）。public 和 sensitive 不再写入：运行时、记忆、提醒、外部接入、导入、设备接口新写的数据只用这两个值，类型里也只留这两个值，写别的值类型检查不通过。
2. 删掉“往上抬”：`#raiseVisible` 和它的比较去掉，一轮带进什么内容都不改这一轮写入的等级；带进 restricted 的内容本来就不会进模型。
3. 删掉所有按 public、private、sensitive 区分的逻辑：记忆里“敏感”的批准和重新抽取流程、外部记忆提议的“升级”、MCP 记忆写入的等级比较、步骤页带进记忆列表按等级过滤、各处排名表（`CLASSIFICATION_RANK`）、模型配置里不再读的 `allowedDataClassifications` 一栏（配置里出现就报错，生产配置同一个 PR 里删掉）。只留一个判断：是不是 restricted。
4. 已经存成 public、sensitive 的旧数据不改写：等级写在加密认证数据里，改写要整库重新加密。读取时这两个旧值一律按 private 处理（只在一个读取函数里折算），ADR 0329 第 4、5 步重写过程记录、对话记录时顺带按新值存。
5. 门槛：`scripts/check-classification-gates.mjs` 改成拦下源码里出现 `"public"`、`"sensitive"` 作为等级值的任何写法（折算旧值的那一个函数除外），以及两个等级之间的比较；`ci/classification-gates-pending.json` 清空后删掉。另加一条端到端测试：主对话历史里有旧的 sensitive 回答时，新一轮写下的回答和步骤都是 private，步骤页读得到。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `packages/domain/test/data-classification.unit.test.ts`「[ADR 0331] only private and restricted remain」；`npm run check:classification-gates` | |
| 2 | 已做 | 不再出现「raiseVisible」 | |
| 3 | 已做 | 不再出现「CLASSIFICATION_RANK、SENSITIVE_MEMORY_TOPICS」；`packages/platform-node/test/startup-configuration.unit.test.ts`「[ADR-0331] refuses a model that still lists data classifications」 | |
| 4 | 已做 | `test/integration/runtime-history.test.ts`「[ADR 0331] loads a history saved as sensitive before under the private ceiling and still keeps restricted history out」；`packages/platform-node/test/payload-protector.unit.test.ts`「[ADR 0331] still opens a payload stored in the frozen uncompressed v1 envelope under the old sensitive label」 | |
| 5 | 已做 | `npm run check:classification-gates`；`test/integration/memory-model-visible.test.ts`「keeps the next model call and the saved history private when recall returns an old sensitive memory」；`test/integration/ios-e2e-backend.test.ts`「shows the steps of rounds that sensitive content was brought into」 | |

<a id="delivery-order"></a>

## 上线顺序

1. 第 1 个 PR（PR 1245）：读取时把旧值折算成 private（`packages/domain/src/data-classification.ts` 的 `storedClassification`、`sameClassification`），删掉“往上抬”，新写入只用两个值，应用层的等级互比改用 `sameClassification`；门槛脚本加两个等级互比的规则。这一步上线后主对话新回答回到 private。存储层（`packages/persistence-sqlite`）的等级互比和 `production-memory-control.ts` 暂时登记在 `ci/classification-gates-pending.json`，因为 CI 的核心改动检查要把每个改过的核心文件逐个退回再跑测试，一起改要跑 3 小时，超过 60 分钟上限。
1. 第 1 个 PR 之二：存储层的等级互比改用 `sameClassification`，每个文件带一条新旧等级混合的测试。
2. 第 2 个 PR：删掉记忆、外部接入、MCP 写入里按“敏感”分流的代码（pending 清单里的 3 个文件）和排名表；类型收窄成两个值，删掉模型配置里的 `allowedDataClassifications` 并改生产配置。
3. 第 3 个 PR：门槛改成拦下任何 `"public"`、`"sensitive"` 等级写法，删掉 pending 清单；App 里写死的 `"private"` 默认值不变（本来就是两值之一）。
4. 实际交付（2026-12-16 全部合并）：第 2 步拆成删配置栏（PR 1263）、删敏感记忆批准（PR 1265）、外部提议（PR 1273）、排名表和应用层顺序表（PR 1276、1281、1295、1297）、存储层读出折算（PR 1300、1301、1307、1308）、写入类型收窄（PR 1314）。第 3 步的门槛规则在 `scripts/check-classification-gates.mjs`：等级值的列表或联合类型里混着 public、sensitive（`CLASSIFICATION_LEGACY_LIST`），等级字段或等级函数用了这两个值（`CLASSIFICATION_LEGACY_VALUE`），SQL 里写这两个值（`CLASSIFICATION_LEGACY_SQL`）；只有 `packages/domain/src/data-classification.ts` 可以写旧值。端到端测试是 `test/integration/ios-e2e-backend.test.ts` 的“shows the steps of rounds that sensitive content was brought into”。

<a id="options"></a>

## 放弃的做法

- 保留四级，只修步骤页（PR 1240 已做）：每个按等级比较的地方都还可能再出一次，I-129 和这次已经是两次。
- 连 restricted 也删掉，靠钥匙串和遮盖来保证密码不进模型：密码、验证码在对话和工具结果里出现时，还要有一个标记让运行时和导出跳过它（`docs/adr/0305-recognizing-and-masking-secrets.md`），这一级是 Andy 唯一保留的规则的落点，不能删。
- 一次迁移把库里所有旧 public、sensitive 改写成 private：要对全部载荷重新加密（前提 10），库 2 GB，停服时间和出错面都大；折算读取加上 ADR 0329 的重写能达到同样效果。

<a id="consequences"></a>

## 后果

- 主对话的回答、步骤、记忆不再因为“带进过一次健康话题”而换等级，显示和模型看到的一致。
- 数据导出、外部接入读到的范围不变（本来就是除 restricted 都给）。
- 库里旧的 public、sensitive 值在 ADR 0329 重写完之前还在，只是不再有任何代码按它们做不同的事。
