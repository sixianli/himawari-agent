---
status: active
document_type: adr
decision_status: accepted
approved_version: "a11e38698b90"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrW7U8z6yGrgnAStEQmhRnK5"
approved_at: "2026-12-28T04:36:21Z"
approved_choice: "只收网页，登录留着"
supersedes: ""
superseded_by: ""
amends: "docs/adr/0392-one-browser-shared-by-you-and-himawari-that-shows-up-and-answers-your-touch.md"
date: "2026-12-28"
covers: "packages/runtime-sandbox/computer-image/himawari-browser.mjs, apps/agent-service/src/production-browser-tools.ts"
verified_at: 06c50ca3607bb4f18ce6bfcc870b043ba56c1c81
---

# ADR 0415：网页用完就收起，登录留着

<a id="contents"></a>

## 阅读导航

- [定了什么](#ask)
- [现在是怎样](#now)
- [两个问题的回答](#answers)
- [前提](#premises)
- [几条路比一比](#options)
- [决定](#decisions)
- [实现对照](#implementation-map)
- [实现说明](#implementation-notes)
- [代价和验收](#consequences)

<a id="ask"></a>

## 定了什么

办完事、没人看也没人用 15 分钟后，把最后那个网页也收起来，聊天里的画面卡跟着消失；登录照样留着。Andy 2026-12-28 13:36 JST 同意。

```mermaid
flowchart LR
  A[Himawari 办完事] --> B{还在等你登录、<br/>付款或点同意吗}
  B -- 在等 --> C[网页一直留着]
  B -- 不等 --> D{15 分钟里<br/>有人看或有人用吗}
  D -- 有 --> E[重新算 15 分钟]
  D -- 没有 --> F[网页收起，画面卡消失]
  F --> G[登录、购物车还在；<br/>再说一声就重新打开]
```

<a id="now"></a>

## 现在是怎样

你看到“一直开着”的不是任务电脑，是你和 Himawari 共用的那个浏览器。

```mermaid
flowchart TB
  subgraph T[跑命令、写文件的任务电脑]
    T1[要用时开] --> T2[闲 15 分钟就关]
  end
  subgraph W[共用的浏览器]
    W1[上线后就热好] --> W2[网页闲 15 分钟收起]
    W2 --> W3[但最后用的那个网页<br/>从来不收]
    W3 --> W4[整台闲 3 天才关]
  end
```

| | 任务电脑 | 共用的浏览器 |
| --- | --- | --- |
| 什么时候关 | 闲 15 分钟 | 闲 3 天，而且最后一个网页一直开着 |
| 12-28 生产上 | 5 台都已经关了 | 开着 2 台：你的，和每天自动走查用的 |
| 最多占多少 | 内存 2 GB、处理器 2 个核 | 一样 |
| 多花的钱 | 0 | 0 |
| 登录 | 不放登录 | 存在磁盘上，网站让留多久就留多久 |

和你预期差在两处。一，最后一个网页没有任何规则会收起它，画面卡就一直挂在聊天里。二，手机悄悄断线时，服务器以为你还在看，计时一直不开始；这一处是 bug，已经在事故 I-261228-mjnl 里修了。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做，用户看到什么。** ChatGPT 的云端浏览器把登录留给以后的任务，原话 “The authentication will persist for future tasks until it expires, so you do not need to sign in each time.”（[官方说明](https://help.openai.com/en/articles/20001280-using-cloud-browser-in-chatgpt)）；那一页没有写闲多久会关。Chrome 的省内存模式把闲着的标签页收掉、浏览器不关，原话 “Chrome will proactively discard tabs that have been unused in the background for some time”，再点开就自动重新载入（[官方博客](https://developer.chrome.com/blog/memory-and-energy-saver-mode)）。我们照这个分法：收网页，不关浏览器。

**根因还是表面。** 根因。收网页的规则里特地跳过了最后用的那一个，没有别的规则接手。

<a id="premises"></a>

## 前提

1. 两种电脑的时限：`scripts/operations/computers/settings.json` 的 `stopAfterMs` 是 900000（15 分钟），`browserStopAfterMs` 是 259200000（3 天）。
2. 最后一个网页不收：`packages/runtime-sandbox/computer-image/himawari-browser.mjs` 的 `tend`，原文 `const idle = name !== latest && now - entry.usedAt > IDLE_TAB_MS;`。
3. 浏览器“一直热着”是 [ADR 0392](0392-one-browser-shared-by-you-and-himawari-that-shows-up-and-answers-your-touch.md) 决定 8，原话“你常用时浏览器不因闲置 15 分钟关掉”。购物车留着是 [ADR 0381](0381-carts-stay-in-the-signed-out-browser-and-refusing-sites-open-in-your-mac-chrome.md)。本方案两条都不改。
4. 整台关掉不会掉登录。Chromium 自己会丢掉没设有效期的登录，但 `packages/runtime-sandbox/computer-image/browser-place.mjs` 在关之前存下它们，再开时放回去（`test/tooling/browser-place.test.mjs` 守着）。Andy 同意时看到的卡和一页图写成“一部分网站要重新登录”，是错的，2026-12-28 已更正并告诉他；整台关的代价只剩下次打开要等启动。
5. 生产上开着几台：运维只读核对，2026-12-28（运行 52207348466），开着 2 台、关着 5 台。
6. 没量的：生产机上从关着到能用要几秒，空着的浏览器实际占多少内存。做的时候量，写进实现说明。

<a id="options"></a>

## 几条路比一比

| 做法 | 你看到什么 | 登录 | 下次打开 |
| --- | --- | --- | --- |
| **收网页，浏览器空着留 3 天（推荐）** | 15 分钟后画面卡消失 | 都在 | 和现在一样快 |
| 整台 15 分钟后关 | 一样消失 | 都在 | 要先等电脑和浏览器启动 |
| 不改 | 最后那个网页一直挂着 | 都在 | 一样快 |

<a id="decisions"></a>

## 决定

1. **最后一个网页也收。** 没人看、没人操作、Himawari 也没在用，满 15 分钟就收起，和别的网页一样。聊天里的画面卡随着消失。
2. **在等你的不收。** 等你登录、过人机验证、付款或点同意的网页留着，直到你办完，或者那件事取消了。
3. **登录和购物车不动。** 浏览器本身空着留 3 天，照旧。ADR 0392 的“一直热着”和 ADR 0381 的“购物车留着”都不改。
4. **回来能接上。** 再让它用那个网站，或者接着办那件事，就重新打开原来的网址。
5. **任务电脑不改。** 照旧闲 15 分钟关。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/integration/browser-idle-page.test.ts`「puts the last page away after 15 minutes, and comes back to it still signed in」；`test/integration/browser-idle-page.test.ts`「keeps a page the owner still has to act on or is watching, and counts 15 minutes from when that ends」；断线的手机不算在看：`packages/platform-node/test/device-browser-live-silent.contract.test.ts`「lets go of the browser once the phone no longer answers」 |  |
| 2 | 已做 | `test/integration/browser-idle-page.test.ts`「keeps a page the owner still has to act on or is watching, and counts 15 minutes from when that ends」；`test/integration/browser-wait-across-restart.test.ts`「[ADR-0415] tells the browser to keep the page while a card waits, and lets it go once the owner %s」 |  |
| 3 | 已做 | `test/integration/browser-idle-page.test.ts`「puts the last page away after 15 minutes, and comes back to it still signed in」；`test/integration/browser-kept.test.ts`「[ADR-0381] still has the cart after the computer was turned off, even one the shop kept only until the browser closes」 |  |
| 4 | 已做 | `test/integration/browser-idle-page.test.ts`「puts the last page away after 15 minutes, and comes back to it still signed in」 |  |
| 5 | 已做 | 没有改时限：`test/tooling/install-computers.test.mjs`「写出的电脑配置能被电脑管理读进去，数值来自 settings.json」，`scripts/operations/computers/settings.json` 的 `stopAfterMs` 仍是 900000 |  |

<a id="implementation-notes"></a>

## 实现说明

- **谁知道你在忙。** 等你登录或过人机验证，浏览器程序本来就知道。等你在卡上点同意，以前只有服务器知道；现在这一步停下来等卡时，服务器告诉浏览器程序留着那个网页，点了同意、点了不要、停掉这件事，或者这一轮结束，就再告诉它一次。
- **15 分钟从哪里算。** 从最后一次有人看、有人操作或 Himawari 用它的那一刻算。看了半小时再离开，是离开后再过 15 分钟才收。聊天开着、画面卡还连着，就算在看。
- **两个例外。** 电脑内存剩不到 15% 时，从最久没用的网页开始收，等你的网页也可能被收，这条是 ADR 0392 就有的，不收会让整个浏览器崩掉；最近用的那一个不为省内存收，因为事情正办到一半，收了马上又要打开（事故 I-261229-fev8）。服务器在等你点同意时重启过、那件事后来又没再用浏览器的，网页会多留到下次用它或整台关机。
- **还没量的。** 生产机上从关着到能用要几秒、空着的浏览器占多少内存，上线后读回时量。

<a id="consequences"></a>

## 代价和验收

代价：收起的网页上填了一半、没提交的内容会没了，因为网址能重新打开，框里的字不能。

验收：最后一个网页闲满 15 分钟会收、卡会消失；反过来，正在等你登录的、你正看着的，满 15 分钟也不收；收起以后再打开，两种登录都还在；断线的手机不算在看。
