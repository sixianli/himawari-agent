---
status: active
document_type: adr
decision_status: accepted
supersedes: "https://github.com/sixianli/himawari-agent/blob/bd353ae3b7c62538a9b4de4e40519e9a62d8d934/docs/adr/0310-adopt-product-vision-v2-4.md"
superseded_by: ""
date: "2026-12-02"
covers: ""
verified_at: "bd353ae3b7c62538a9b4de4e40519e9a62d8d934"
---

# ADR 0317：采纳产品愿景 v2.5，删掉 Jarvis Test

<a id="contents"></a>

## 阅读导航

- [背景](#context)
- [决定](#decision)
- [比较过的方案](#options)
- [后果](#consequences)
- [关联文档](#references)

<a id="context"></a>

## 背景

愿景 v2.4 的 3.7 节是“判定标准：Jarvis Test”：12 个场景、一组配套量化指标和一条判定规则，规定全部通过才算“比通用产品更像贾维斯”。这一节是 2026-10 写的，当时 Himawari 要做成什么样还没想清楚。

2026-12-02（日本时间）重新讨论 PRD v0.3 和评测体系时，Andy 说：

> 至于那个 Jarvis Test，我觉得不要受 Jarvis Test 的影响，应该把它删掉。因为之前想出 Jarvis Test 的时候，对产品要做成什么样还不是很清楚

愿景正文只有 Andy 能改，这句话就是他对这次改动的授权。PRD v0.3（`docs/prd-v0.3.md`）当天已经按新的五项核心功能重写，评测题集也改按这五项来定，不再以 Jarvis Test 为依据。

<a id="decision"></a>

## 决定

1. 采纳愿景 v2.5：`docs/product-vision.md` 删掉 3.7 整节（12 个场景、配套量化指标、判定规则），目录里的 3.7 一项和“用法”里“判定标准”的提法一并去掉，附录加第 21 条。其余正文不变。
2. 多用户的形状仍是**每人一份、互相隔离**，不是一个 Agent 服务一群人（原样沿用 ADR 0310 第 2 条）：每个人有自己那一份 Himawari，只服务这一个人；不同人的对话、记忆、规则、工具和决策记录互相隔离，读不到、用不到别人的。愿景正文里的“我”读作每一份的主人。
3. 愿景里依赖“只服务一个人”的论证（为一个人过拟合、忠诚没有第二个对象、四样护城河资产）对每一份照样成立，只改主语、不改论证（原样沿用 ADR 0310 第 3 条）。
4. 本 ADR 取代 [ADR 0310](https://github.com/sixianli/himawari-agent/blob/bd353ae3b7c62538a9b4de4e40519e9a62d8d934/docs/adr/0310-adopt-product-vision-v2-4.md)，并按[文档治理](../../.agents/instructions/document-governance.md)在同一个改动里删掉 0310。0310 和更早的 0153、0134 里关于愿景地位的决定（愿景是最上层产品文档、正文只由 Andy 修改、新版本整篇替换并由新 ADR 取代旧 ADR、不再称“本地优先”）原样沿用。
5. 只依据 Jarvis Test 存在的待办 [BL-20261028-005](https://github.com/sixianli/himawari-agent/blob/bd353ae3b7c62538a9b4de4e40519e9a62d8d934/docs/backlog/BL-20261028-005-jarvis-test-remaining-seven.md)（等能力具备后把其余七条加进评测）随之删掉。

<a id="options"></a>

## 比较过的方案

- **保留 3.7，改写成跟得上现状的场景**：Andy 明确说不要受它影响、应该删掉；评测体系已经改按 PRD v0.3 的五项核心功能出题，再保留一套平行的判定标准，两边会对不上。不采用。
- **只删 12 个场景，保留配套量化指标**：配套指标是这一节的一部分，Andy 说删的是整个 Jarvis Test；要不要在 PRD 或评测体系里跟踪某个指标，由那边自己定。不采用。
- **整节删除**：采用。

<a id="consequences"></a>

## 后果

- 愿景不再有“判定标准”，第 3 章只讲差异化的论证和护城河。产品要做到什么程度、怎么验收，由 PRD 和评测体系定。
- 已有的 Jarvis 评测代码和题（`evals/answer-graders`、`test/fixtures/answer-eval/cases.json`）这次不动；评测体系搭建时把还用得上的题改名、并进各功能的题集，用不上的删掉。描述它的 ADR 0103 和待办 BL-20261028-006 到那时一起处理（待办 BL-20261028-003 已做完，条目已删），这次只把它们指向 3.7 的链接改成指向删除前的版本。
- 多用户的决定不变，只是采纳记录从 0310 移到本 ADR。
- 不涉及代码、数据库和接口。

<a id="references"></a>

## 关联文档

- [SOURCE: docs/product-vision.md]
- [SOURCE: docs/prd-v0.3.md]
- [SOURCE: https://github.com/sixianli/himawari-agent/blob/bd353ae3b7c62538a9b4de4e40519e9a62d8d934/docs/adr/0310-adopt-product-vision-v2-4.md]
