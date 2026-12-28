---
status: active
document_type: adr
decision_status: accepted
approved_version: "290a91e89fd4"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrG8wEntPr8E9BTBD9VrgBc6"
approved_at: "2026-12-22T04:15:36Z"
approved_choice: "同意，留 30 天备用"
supersedes: ""
superseded_by: ""
amends: "docs/adr/0230-perception-records-and-memories-inferred-from-perception.md"
date: "2026-12-22"
covers: "clients/apple/Sources/HimawariSenses/HealthCollector.swift, clients/apple/Sources/HimawariSenses/HealthDetailView.swift, clients/apple/Sources/HimawariActions/HealthActions.swift, clients/apple/Sources/HimawariCore/HealthDays.swift, clients/apple/Sources/HimawariCore/HealthFallback.swift, clients/apple/Sources/HimawariCore/HealthFigures.swift, clients/apple/Sources/HimawariHealth/HealthReader.swift, clients/apple/scripts/make-health-catalog.mjs, packages/persistence-sqlite/src/sqlite-perception-operations.ts, apps/agent-service/src/production-perception-tools.ts, packages/platform-node/src/perception-service.ts, packages/prompt-catalog/src/perception.ts"
verified_at: "598b2ec9cdfc929f61814e18b0f889492e08c996"
implementation: implemented
---

# ADR 0380：健康数据当场从手机读，服务器只留一份读不到手机时用的备用

<a id="contents"></a>

## 阅读导航

- [定了什么](#ask)
- [两个问题的回答](#answers)
- [前提](#premises)
- [根因](#root-cause)
- [决定](#decision)
- [实现对照](#implementation-map)
- [放弃的做法](#options)
- [后果和验收](#consequences)

本文的“健康”指 iPhone 自带的“健康”App，数据存在手机里。HealthKit 是苹果给 App 读这些数据的接口。

<a id="ask"></a>

## 定了什么

健康改成当场读手机，服务器只留一份备用（Andy 2026-12-22 同意）。可点原型：<https://claude.ai/artifact/73ERHSbJSEdeeg2miguCyx>。健康页里“以前”只列最近 7 天，更早的点进单独一页看（Andy 2026-12-25 同意，原型：<https://claude.ai/artifact/TpakByGFSYhM9ap34WiBnT>）

```mermaid
flowchart LR
  A[你打开健康页] --> P[(iPhone 的健康)]
  B[你在聊天里问] --> P
  C[Himawari 自己想事情] --> P
  P -- 读到了 --> D[最新的]
  P -- 锁屏或离线，读不到 --> E[备用的那份，写明截至几点]
```

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。** Claude 的 iPhone App 在你问健康问题时读，列了六类：活动、锻炼、心率血压血氧等、身体数据、睡眠、营养，默认不把健康信息记进记忆（[官方说明](https://support.claude.com/en/articles/11869619-using-claude-with-ios-apps)）。Muse（Meta 的个人 agent）能连苹果“健康”，权限在手机设置里管（[官方说明](https://www.meta.com/help/artificial-intelligence/1687253048996149/)）；它读哪些种类、存不存，官方没有写。

**是根因还是表面。** 是根因，见[下面](#root-cause)。只把“等一天过完”改成“每小时存一次”是表面修补：页面和回答仍然是服务器上的旧数，只是旧得少一点。

<a id="premises"></a>

## 前提

代码行指 main 的 `598b2ec9`。

1. **当天的数据要到第二天早上 6 点以后才有。** [`HealthDays.due`](https://github.com/sixianli/himawari-agent/blob/598b2ec9cdfc929f61814e18b0f889492e08c996/clients/apple/Sources/HimawariCore/HealthDays.swift) 只取已经过完、又过了 [`settleHours`](https://github.com/sixianli/himawari-agent/blob/598b2ec9cdfc929f61814e18b0f889492e08c996/clients/apple/Sources/HimawariCore/HealthDays.swift) 小时的日子；`packages/application/src/ports/perception.ts:475` 原文 `healthSettleHours: 6`。
2. **健康页不读手机。** `HealthDetailView` 显示的是服务器 `perception.health.read` 返回的每日摘要。
3. **只向苹果要了四种。** [`HealthCollector.sampleTypes`](https://github.com/sixianli/himawari-agent/blob/598b2ec9cdfc929f61814e18b0f889492e08c996/clients/apple/Sources/HimawariSenses/HealthCollector.swift) 和 [`HealthPermission.readTypes`](https://github.com/sixianli/himawari-agent/blob/598b2ec9cdfc929f61814e18b0f889492e08c996/clients/apple/Sources/HimawariActions/HealthActions.swift) 都写着步数、静息心率、睡眠、锻炼。
4. **聊天里已经能当场读，但有两个入口。** 设备动作 `health.read` 当场读、读完不存；`perception_read` 也能翻出服务器上的旧摘要。用哪个由模型选，运行环境说明里“现在的状态要现读”那一句只提了位置、电量、联网、耳机，没有提健康。
5. **手机锁着时可能读不到。** 苹果原文：“the device encrypts the HealthKit store when the user locks the device. As a result, your app may not be able to read data from the store when it runs in the background.”（[Protecting user privacy](https://developer.apple.com/documentation/healthkit/protecting-user-privacy)）。
6. **苹果不告诉 App 你有没有关掉读取。** 关掉的种类看起来就是没有数据，所以界面只能说“没读到”。
7. **单位和算法能从系统取。** 苹果有接口给出你在“健康”里用的单位（[preferredUnits](https://developer.apple.com/documentation/healthkit/hkhealthstore/preferredunits(for:completion:))），也标明每一种该加总还是取平均（[aggregationStyle](https://developer.apple.com/documentation/healthkit/hkquantitytype/aggregationstyle)）。

<a id="root-cause"></a>

## 根因

数据本来就在你手里的手机上，设计却让服务器先存一份，页面和回答都看这份。存的理由（锁屏、离线时读不到）只适用于少数时候，却决定了所有时候。

<a id="decision"></a>

## 决定

1. **健康页直接读手机。** 打开、回到前台、下拉时，App 当场从苹果“健康”读，今天的放最上面，写明读到的时间。不经过服务器，没网也能看。以前的日子也从手机读。
2. **聊天里问健康，也当场读手机。** 只留 `health.read` 一个入口，`perception_read` 不再给健康数据，模型没有机会拿到旧的。可以先问“有哪些种类有数据”，再读任意种类、任意一段时间。
3. **服务器只留一份备用，只在读不到手机时用。** 先试手机，锁屏或离线才用备用，回答里必须说截至几点。Himawari 自己想事情时也一样。
   - 备用是最近 30 天、每天每种一个数，今天的也在里面。手机解锁，或苹果通知有新数据时，用新的盖掉旧的。
   - 超过 30 天的自动删。上线时，服务器上现有的健康摘要里超过 30 天的也删掉；苹果“健康”里的原始数据不受影响。
   - 健康页能看到备用截至几点，能一键删掉。关掉开关就不再更新。
4. **苹果允许读的种类都申请，由你在苹果的授权页上逐项勾。** 医院的就诊记录除外，它要另一种苹果授权。种类清单从苹果的开发包自动生成，单位和加总还是平均从系统取，不手抄；页面只显示有数据的种类。
5. **读不到就照实说。** 分清三种：手机读不到（用备用，说截至几点）、读了但没有数据（只说没读到，不说你没走路）、开关关着（说关着）。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `clients/apple/App/UITests/SensesPageTests.swift`「testTheHealthPageShowsTodayFromThePhoneThenEarlierDaysAndOnlyKindsWithData」；`clients/apple/Tests/HimawariSensesTests/HealthPageModelTests.swift`「readingThePhoneKeepsWhatWasReadAndSharesOnlyTheNewestDaysWithTheServer」；`clients/apple/Tests/HimawariSensesTests/HealthPageModelTests.swift`「aFailedReadKeepsTheEarlierNumbersWithTheirTimeAndSaysItFailed」 | |
| 2 | 已做 | `test/integration/health-fallback.test.ts`「answers from the phone when it can be read, never mixing in the copy」；`test/integration/health-fallback.test.ts`「leaves no other way to read health: perception records hold no health type」；`test/integration/health-fallback.test.ts`「tells the model in every round to read health from the phone, not from what was sensed」；`clients/apple/Tests/HimawariCoreTests/HealthReadingTests.swift`「theAnswerSaysWhatWasAskedButNotFoundAndFitsTheLimit」 | |
| 3 | 已做 | `test/integration/health-fallback.test.ts`「replaces a day when it is read again, keeps 30 days counting today, and drops older ones」；`test/integration/health-fallback.test.ts`「uses the copy with its time when the phone is locked, only for the days and kinds asked」；`test/integration/health-fallback.test.ts`「stops updating when the switch goes off, and keeps what it has until the owner deletes it」；`packages/persistence-sqlite/test/health-fallback-migration.contract.test.ts`「moves the last 30 days into one figure per kind per day, removes every stored health record, and leaves other records alone」；`clients/apple/App/UITests/SensesPageTests.swift`「testTheCopyForWhenThePhoneCannotBeReadSaysHowOldItIsAndCanBeDeleted」 | |
| 4 | 已做 | `clients/apple/App/UITests/SensesPageTests.swift`「testTheSystemAcceptsEveryKindInOnePermissionPage」；`clients/apple/Tests/HimawariHealthTests/HealthTypesTests.swift`「everyKindInTheListIsKnownToTheSystem」；`clients/apple/Tests/HimawariHealthTests/HealthTypesTests.swift`「nothingThatNeedsItsOwnPermissionPageIsAskedFor」；`test/tooling/health-catalog.test.mjs`「[reverse] a kind Apple adds shows up as soon as it is in the header, a retired one does not」 | |
| 5 | 已做 | `clients/apple/Tests/HimawariHealthTests/HealthTypesTests.swift`「aLockedPhoneIsToldApartFromOtherFailures」；`test/integration/health-fallback.test.ts`「[reverse] says the phone could not be read, without figures, when there is no copy」；`test/integration/health-fallback.test.ts`「[reverse] says the switch is off, whether the phone says so, the server knows, or the sense is off」；`clients/apple/Tests/HimawariCoreTests/HealthReadingTests.swift`「theAnswerSaysWhatWasAskedButNotFoundAndFitsTheLimit」 | |

<a id="options"></a>

## 放弃的做法

- **服务器一点都不存。** 最干净，但手机锁在口袋里时，你在 Mac 上问，或者 Himawari 早上自己想事情，都只能说不知道。
- **照旧每天存一条，再加上当天的。** 改动最小，但打开页面看到的还是服务器上的数，会一直比手机旧。
- **把原始数据全部传到服务器。** 离线时最全，但存得最多，而手机上本来就有一份。
- **只加 Claude 列的那六类。** 以后苹果多一种就要再改一次代码；不想给的在授权页上不勾就行。

<a id="consequences"></a>

## 后果和验收

- 当场读靠手机和服务器连着。2026-12-22 中午的连接每隔几十秒断一次，由“为什么读不到位置”那条线修；这份方案不重复修，但上线验收要在它修好以后做。
- 种类变多后，更新 App 会弹一次苹果的授权页。
- 编码时一起改：[ADR 0230](0230-perception-records-and-memories-inferred-from-perception.md) 里健康数据的存法、手机授权页上那句用途说明（现在写的是“每天读一次”）。
- **该成的（真机）：** 走几步后打开健康页，步数和苹果“健康”一致；在聊天里问，答的也是这个数；锁上手机从 Mac 问，回答写明截至几点。
- **不该成的（真机）：** 在授权页上不勾体重，页面没有体重这一行，问它也只说没读到；关掉开关，备用不再更新，问它就说开关关着。
