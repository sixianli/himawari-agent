---
status: active
document_type: adr
decision_status: accepted
approved_version: "04cfe0bf2ba9"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrRefPks7LhbMponvzq6rDbf"
approved_at: "2026-12-14T13:01:06Z"
approved_choice: "同意(版本 04cfe0bf2ba9)"
supersedes: ""
superseded_by: ""
date: "2026-12-14"
covers: "apps/agent-service/src/production-http-composition.ts, packages/platform-node/src/http-gateway-server.ts, packages/platform-node/src/strict-configuration.ts, packages/application/src/ports/configuration.ts, scripts/deploy/configuration.py"
verified_at: "409377c44c6792ea22e4f23ac90e7f4b2ea914ec"
implementation: implemented
---

# ADR 0334：生产服务端不再用 Cloudflare Access 认主人，改成内置登录，网页登录那套全部删掉

<a id="contents"></a>

## 阅读导航

- [两个问题的回答](#answers)
- [前提](#premises)
- [决定](#decision)
- [实现对照](#implementation-map)
- [上线顺序](#delivery-order)
- [实现说明](#implementation-notes)
- [放弃的做法](#options)
- [后果](#consequences)

<a id="answers"></a>

## 两个问题的回答

**大厂遇到同样情况怎么做、用户看到什么。**

- **Cloudflare 自己的说法。** Access 是挡在服务前面的边缘访问控制（<https://developers.cloudflare.com/cloudflare-one/policies/access/>）。用了它，源站要自己校验每个请求头里的 `Cf-Access-Jwt-Assertion` 令牌，因为光看到请求头不能证明请求真的经过了 Access（<https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/>）。我们的服务端现在只在网页登录那几个地址校验这个令牌；App 走的 `/api/device/v1` 在边缘是“所有人放行”（`scripts/delivery-mode/cloudflare-public-paths.json`），本来就没有这个令牌，靠的是设备签名。网页地址删光以后，服务端已经没有任何要它校验的请求，所以这条分支是可以整个删掉的死代码，删掉不会降低安全性。
- **怎么安全地换。** 不兼容的接口或格式改动，通行做法是“先扩展、再迁移、最后收缩”：先让新旧两种都能用，切过去，确认没问题再删旧的（Martin Fowler，Parallel Change：<https://martinfowler.com/bliki/ParallelChange.html>）。本方案上线顺序就是这个做法：第 1 步新版本两种配置形状都认、上线时切换、回滚能恢复；第 2 步才删旧代码。
- **用户看到什么。** 什么都不变，App 不用重新登录。

**这是根因还是表面修补。** 根因。网页 11 月 26 日删了，可生产服务端认主人的方式还是给网页设计的 Cloudflare Access 登录（网页先在 Cloudflare 登录，再拿 Cloudflare 的身份令牌换服务端会话）。App 从来不走这条路，它用设置码和通行密钥登录。只删网页地址、留着 Cloudflare 身份分支，就是把半套没人用的登录永远留在生产里。

<a id="premises"></a>

## 前提

1. 排查清单 A1 写“生产配置是 `built-in`，这条分支走不到”，这句是错的。生产配置（production-ops deploy-host 运行 49102403750 打印的配置键）有 `identity.issuer`、`identity.jwksUrl`、`identity.audience`、`identity.bootstrap.*`，而 `packages/platform-node/src/strict-configuration.ts` 第 841–872 行的内置分支只许 `kind`、`sessionIdleMilliseconds`、`sessionAbsoluteMilliseconds`、`recentAuthentication`、`csrf` 这几个键。所以生产走的是 Cloudflare Access 分支（第 873 行起）。Andy 12-13 同意删 A1，依据的就是那句错话，所以这次要重新问。
2. 生产配置还有 `publicMode`，`apps/agent-service/src/production-http-composition.ts` 第 962–967 行：非 publicMode 时必须是内置登录。所以生产是 publicMode 加 Cloudflare 分支。
3. App 不走服务端的 Cloudflare 登录：iPhone 和 Mac 用设置码和通行密钥登录（`packages/platform-node/src/device-sign-in.ts`，装配在 `production-http-composition.ts` 第 2035 行，不看登录方式）。App 的请求代码还能带 Cloudflare 服务令牌（`clients/apple/Sources/HimawariCore/DeviceAPIClient.swift` 第 252–256 行），但现在登录存的令牌是空的（见前提 10）；边缘放行的路径列在 `scripts/delivery-mode/cloudflare-public-paths.json`。
4. 生产里 Cloudflare 分支还在起作用的只有两处，都在 `production-http-composition.ts`：第 1588–1592 行设备请求要求主人的 Cloudflare 绑定是 active（内置登录直接放行）；第 1593–1597 行设备“确认过的请求”带的近期验证证明，用的是这条绑定里的外部身份。
5. 内置登录现在漏了第 4 条的第二处：新装的实例（内置登录）没有 Cloudflare 绑定，`ownerSubject` 返回空，设备确认过的请求就拿不到近期验证证明，`apps/agent-service/src/production-message-options.ts` 第 428–436 行这类“要主人在场”的操作会被拒。生产因为有旧绑定才没出事。绑定只在 Cloudflare 首次绑定时写（[identity-gateway.ts](https://github.com/sixianli/himawari-agent/blob/409377c44c6792ea22e4f23ac90e7f4b2ea914ec/packages/platform-node/src/identity-gateway.ts#L554) 的 `bindFirstOwner`，当时全仓库唯一写入处）。这条是代码证据，还没在运行中复现，第 1 步先写复现测试。
6. 对话搜索的密钥从 CSRF 密钥派生：`production-http-composition.ts` 第 1319 行 `createHmac("sha256", csrfKey).update("himawari.search.key.v2")`。换了这把密钥，搜索索引要整个重建。
7. 生产配置里要退役的键（deploy-host 运行 49102403750）：`http.previewOrigin`、`http.maximumStaticAssetBytes`、`http.sessionCookieName`、`identity.issuer`、`identity.audience`、`identity.jwks*`、`identity.clockToleranceSeconds`、`identity.identityLookup*`、`identity.bootstrap.*`、`memory.adapter`。严格配置对未知键报错，所以要分两步：先让新版本在上线时删键、允许缺，上线成功后下一版再拒（照网页删除阶段 B2 的做法，提交 a31b2a7c3）。
8. 上线包改配置的现有做法只能删键：[scripts/delivery-mode/make-packet.py](https://github.com/sixianli/himawari-agent/blob/df23db950a/scripts/delivery-mode/make-packet.py) 第 30 行 `RETIRED_CONFIGURATION`。把 `identity` 从 Cloudflare 形状换成内置形状要新增一步配置变换，回滚时整份恢复原配置。

9. App 现在实际只有一种登录方式：通行密钥。登录和加新设备都要求面容 ID 这类本人验证（`packages/platform-node/src/device-sign-in.ts` 第 385、452 行 `userVerification: "required"`）；登录后每个请求用存在安全隔区里、拿不出来的设备钥匙签名（`clients/apple/Sources/HimawariCore/SecureEnclaveKeys.swift`）。设置码不是第二种登录方式，只在还没有任何通行密钥时用一次，用来建第一把；由服务器上的管理命令发，15 分钟过期（`device-sign-in.ts` 第 30 行）。
10. App 里还留着旧的扫码配对代码：`clients/apple/Sources/HimawariCore/DeviceAPI.swift` 第 42 行 `pair(invitation:…)` 和随配对码带的 Cloudflare 服务令牌（[Pairing.swift](https://github.com/sixianli/himawari-agent/blob/409377c44c6792ea22e4f23ac90e7f4b2ea914ec/clients/apple/Sources/HimawariCore/Pairing.swift) 的 ServiceAccessToken）。服务端早没有配对地址，现在登录写的令牌是空的（`clients/apple/Sources/HimawariShell/AppModel.swift` 第 260 行 `access: nil`），所以这些是死代码。
11. 设置码输错 5 次锁 15 分钟，但计数只放在内存里（`device-sign-in.ts` 第 356–361 行 `#wrongAttempts`），服务重启就清零。

<a id="decision"></a>

## 决定

1. 生产服务端认主人只用内置方式。Cloudflare Access 身份分支整个删掉，包括配置形状、令牌校验、身份查询、首次绑定（bootstrap）、应急登录（break-glass）和它们的测试。
2. 网页用的 cookie 会话、防跨站令牌（CSRF）和这套登录地址一起删，因为没有任何客户端用。
3. App 只留一种登录方式：通行密钥加本人验证，登录后每个请求用安全隔区里的设备钥匙签名。设置码只用来在一把通行密钥都没有时建第一把。App 里旧的扫码配对代码和 Cloudflare 服务令牌一起删。
4. 设置码的输错次数和锁定时间存进库里，服务重启不清零。
5. 设备“确认过的请求”的近期验证证明改成不依赖外部身份：内置登录下证明直接指向主人自己。新装实例因此和生产行为一致（修前提 5 的漏洞）。
6. 对话搜索继续用同一把密钥材料，只把配置里的名字从 CSRF 改成搜索专用，索引不重建。
7. 换登录方式不能让 App 掉线：已配对的设备、它们的会话、通行密钥原样保留。
8. 边缘的 Cloudflare Access（域名前面那层和它的放行路径清单 `scripts/delivery-mode/cloudflare-public-paths.json`）不在本决定范围内，不动。
9. 库里 Cloudflare 留下的主人绑定那一行不再使用；删这行和删相关表属于删生产数据，另外问 Andy，不随本决定执行。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `packages/platform-node/test/startup-configuration.unit.test.ts`「[ADR 0334] accepts only the built-in way and exactly one named search key」；`packages/platform-node/test/startup-configuration.unit.test.ts`「[ADR 0334] refuses the retired login and web keys as unknown fields」 | |
| 2 | 已做 | 不再出现「CSRF、CSRF_REJECTED」；`packages/platform-node/test/startup-configuration.unit.test.ts`「[ADR 0334] refuses the retired login and web keys as unknown fields」 | |
| 3 | 已做 | App 里扫码配对的代码 2026-12-23 前已删（提交 15ac813c6）。`test/integration/device-sign-in.test.ts`「creates a passkey with a setup code, registers the device as usable and uses the code up」；`test/integration/device-sign-in.test.ts`「no longer offers the QR pairing routes」；`clients/apple/Tests/HimawariCoreTests/PairingDecisionTests.swift`「aRevokedDeviceIsToldApartFromANetworkFailure」 | |
| 4 | 已做 | `test/integration/device-sign-in.test.ts`「[ADR 0334] keeps counting wrong codes and the lock after the service restarts」；`packages/persistence-sqlite/test/sign-in-setup-code-attempts.contract.test.ts`「locks on the limit across reopening, clears on a right code and goes with the agent」 | |
| 5 | 已做 | `apps/agent-service/test/production-http-composition.unit.test.ts`「lets a device request confirmed with Face ID prove the owner is present」 | |
| 6 | 已做 | `apps/agent-service/test/production-http-composition.unit.test.ts`「reads the conversation search key from the one thread-search secret」 | |
| 7 | 已做 | `test/integration/device-sign-in.test.ts`「lets a device signed in before passkeys add one, which then signs the next device in」 | |
| 8 | 已做 | `test/tooling/cloudflare-public-paths.test.mjs`「creates one bypass policy and one application, then opens the paths and keeps the site gated」 | |
| 9 | 已做 | `packages/persistence-sqlite/test/schema-contract.contract.test.ts`「catalogues exactly the tables the migrations leave behind, so a dropped table leaves the catalogue too」 | |

<a id="delivery-order"></a>

## 上线顺序

每步一个 PR，上一步上线并读回后再合下一步。

1. 服务端两种形状都认：加内置登录下的近期验证证明（决定 5）、搜索密钥新名字（决定 6，旧名字也认）、设置码计数进库（决定 4）。上线包新增配置变换：上线时把 `identity` 换成内置形状、删掉第 7 条前提里的键，回滚时整份恢复。在“旧版本到新版本”上线演练（`deploy-rehearsal.yml`）里用生产形状的 Cloudflare 配置加一台已配对设备演一遍：切换后设备照常收发、确认过的操作照常通过。上线后读回：配置里 `identity.kind` 是 `built-in`、服务 active、App 能发消息。
2. 删代码：Cloudflare 分支、网页 cookie 会话和 CSRF、登录地址、App 里的扫码配对代码和服务令牌；测试改成内置登录加设备签名请求。严格配置开始拒绝退役的键。

<a id="implementation-notes"></a>

## 实现说明

这一节记录编码时查到的事实和做法细节，不改上面的决定。

- **前提 5 已复现。** `apps/agent-service/test/production-http-composition.unit.test.ts` 的“[ADR 0334]”测试：内置登录下，用 Face ID 确认过的“移除别的登录设备”请求，改前返回 403 `PORT_NOT_AUTHORITATIVE`。修法是内置登录下主人的身份绑定由服务端直接给出，外部身份写成 `built-in:<主人编号>`，和原来内置网页登录发的近期验证证明用同一个写法。
- **内置登录原来要求有密码账号才能启动。** 启动时检查身份是否就绪，内置分支读的是网页密码账号（built-in-identity.ts 的 [`assertReady`](https://github.com/sixianli/himawari-agent/blob/409377c44c6792ea22e4f23ac90e7f4b2ea914ec/packages/platform-node/src/built-in-identity.ts)）。生产没有密码账号，直接切过去会启动失败、上线退回。第 1 步因此让内置登录的配置可以只写 `recentAuthentication`：这时不注册网页登录地址、不要求密码账号。会话时长和 `csrf` 三个键要么都写要么都不写，第 2 步删掉写的那种。
- **换后的配置形状。** `identity` 只剩 `{kind: "built-in", recentAuthentication}`；对话搜索密钥那条密钥条目的 `purpose` 从 `identity-csrf` 改成 `thread-search`，条目名字和密钥文件不动，所以索引不重建；首次绑定用的密钥条目删掉，密钥文件留在机器上。第 2 步要拒绝的键在前提 7 的基础上，多了 `identity` 里原来的会话时长和 `csrf`。
- **演练和计划的差别。** 计划写的是“在上线演练里用生产形状的 Cloudflare 配置加一台已配对设备演一遍”。上线演练先装旧版本再升级，而旧版本用 Cloudflare 配置启动时要去 Cloudflare 取公钥清单，演练机上没有 Cloudflare Access，旧版本起不来。所以分成三处验证：
  1. 配置变换在当时上线包的样本检查里用生产的 Cloudflare 形状算一遍，和预期逐项一致。
  2. 已配对设备不掉线由组合层测试证明：先用 Cloudflare 形状登录两台设备，再换成内置形状重开，设备照常读取和做确认过的操作。
  3. 上线演练照常跑，验证新版本在换后的形状下、没有密码账号时能起来。
- **设置码计数。** 新表 `sign_in_setup_code_attempts`，每个主人和 Agent 一行，存连续输错次数和锁到几点，输对就删行。
- **第 2 步删了什么。** 服务端：Cloudflare 令牌校验和身份查询、网页 cookie 会话和 CSRF、首次绑定地址、网页密码账号和它的管理命令 `himawari account`、网页版 Gmail 授权入口（只留 App 授权回调）、Cloudflare 服务令牌的两条密钥用途检查；绑定表的读写函数一起删，`owner_identity_bindings` 和 `built_in_*` 几张表先留着（决定 9）：Andy 12-22 同意删，等停用它们的版本上线后，由后一个迁移删掉（上线时新旧两个版本会同时用一个库，[ADR 0351](0351-deploys-hand-over-to-the-new-version-without-the-app-noticing.md) 决定 4）。App：扫码配对、配对码解析、配对号码和 Cloudflare 服务令牌，存在钥匙串里的旧登录记录多出的令牌字段读时直接忽略，所以已登录的设备不用重登。首装脚本不再搬旧绑定行。`jose`（解 Cloudflare 令牌的库）从 `platform-node` 的依赖里拿掉；网页推送删掉后根目录也不再直接依赖它。
- **严格配置的样子。** `http` 只认 `listenHost`、`listenPort`、`maximumBodyBytes`、`heartbeatMilliseconds`；`identity` 只认 `kind: "built-in"` 和 `recentAuthentication`；`memory` 不再认 `adapter`；必须正好一条 `purpose` 是 `thread-search` 的密钥条目。前提 7 的键和会话时长、`csrf` 都按未知字段拒绝，测试在 `packages/platform-node/test/startup-configuration.unit.test.ts`。
- **配置变换已经删掉。** 它只为从 Cloudflare 形状换过来用一次。生产早已是内置形状，能切回的上一版也是，旧上线包连同这一步在 2027-01-02 一起删了（[ADR 0447](0447-deploy-is-one-folder-and-one-pointer.md#decisions)）。
- **第 1 步“设备不掉线”的组合层测试随 Cloudflare 分支删掉。** 它要先用 Cloudflare 形状登录，这条路已经没有了。生产上第 1 步在 2026-12-16 09:47 JST 上线后，App 用设备签名打开事件流 18 次、全部成功（production-ops diagnose 运行 49699981887 的 `device.stream_opened`），已登录的设备没有掉线。

<a id="options"></a>

## 放弃的做法

- **留着 Cloudflare 分支，只删网页地址。** 生产会一直跑一套半废弃的登录，配置里一直挂着 Cloudflare 的令牌地址；新装实例和生产走两条不同的认证路，测出来的不代表生产。
- **一步到位：同一次上线换形状又删代码。** 上线失败退回旧版本时，旧版本读不了只剩内置形状的配置。分两步才能安全回滚。
- **顺便换掉搜索密钥。** 要整个重建搜索索引，换来的只是名字好看，不做。

<a id="consequences"></a>

## 后果

- 生产少一整套登录代码和一组外部依赖（Cloudflare 令牌校验、身份查询），配置少十几个键。
- 新装实例和生产走同一条认证路，前提 5 的漏洞一起修掉。
- 第 1 步要改上线包的配置变换，按规则先在上线演练里过一遍再合。
- 换登录方式在第 1 步上线那一刻发生，有一次正常的上线停服（约 3 分钟），其余无感。
