---
status: active
document_type: adr
decision_status: accepted
approved_version: "cfe485951d6e"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrMBoBLwi8rQcL65hnwSiMiK"
approved_at: "2026-12-13T11:49:34Z"
approved_choice: "同意,A 免费自己加载"
supersedes: ""
superseded_by: ""
date: "2026-12-13"
covers: "apps/agent-service/src/production-browser-tools.ts, packages/platform-node/src/device-browser-live.ts, packages/runtime-sandbox/src/user-computer/manager.ts, clients/apple/Sources/HimawariChat/BrowserLiveModel.swift, packages/runtime-sandbox/computer-image/himawari-browser.mjs, packages/runtime-sandbox/src/user-computer/client.ts, packages/gateway-contracts/src/process-step.ts, packages/prompt-catalog/src/tools.ts, packages/platform-node/src/device-api-routes.ts, clients/apple/Sources/HimawariManage/Vault/BrowserSitesSection.swift, clients/apple/Sources/HimawariManage/Vault/BrowserSignInSheet.swift, clients/chrome-extension/worker.js, clients/chrome-extension/page-guard.js, packages/platform-node/src/device-browser-chrome.ts, apps/agent-service/src/production-mac-chrome.ts, clients/apple/Sources/HimawariMacUI/MacChromeExtension.swift, clients/apple/Sources/HimawariCore/ChromeExtension.swift"
verified_at: "5462c47d974b0ba61ca237a160f09a9f98871a49"
implementation: implemented
---

# ADR 0330：Himawari 用浏览器时你看得到画面、卡住时由你接手，浏览器和跑命令的电脑分开，Mac 上用你自己的浏览器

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

- **Claude Duet（Anthropic 的个人 agent，2026-12 正式发布）。** 浏览器“跑在它自己专用的云端虚拟机里”，和模型分开，“agent 的任何命令都读不到浏览器里的 cookie”；你能打开画面看，点“Take control”接手，“你在操作时 Claude 不看页面、不截图”；要密码时用 1Password，或者“在 Claude App 里的表单里输入”，“这个表单设计成模型看不到密码”；接手到时限或关掉画面就自动交还（<https://claude.com/resources/articles/claude-duet-safety-privacy-and-security>、<https://support.claude.com/en/articles/18442783-use-the-cloud-browser-in-claude>）。
- **Meta Muse。** 跑在每人一台的 Muse Secure VM 上，“带自己的浏览器”；Muse 看不到密码，存给它的凭据放在安全存储里“能用但看不到”，你自己在浏览器里输的密码它也看不到（<https://about.fb.com/news/2026/09/introducing-muse-personal-ai-agent/>）。2026-11 又出了 Chrome 扩展：之前 Muse 只能在云端虚拟机里跑、遇到登录就卡，扩展让它在你自己的 Chrome 里用一组自己的标签页办事，直接用你已经登录的网站，读页面前去掉密码框，你点页面、按 Esc 或把标签拖出它的组就立刻停（<https://www.androidheadlines.com/2026/11/meta-muse-ai-chrome-extension.html>，媒体转述，Meta 原文未找到）。
- **ChatGPT 云端浏览器。** 卡住或要登录时请你在手机或电脑上接手，“在安全登录表单里输入的账号密码模型看不到，ChatGPT 也不存”，登录状态下次继续用直到过期（<https://help.openai.com/en/articles/20001280-using-cloud-browser-in-chatgpt>）。
- **Manus。** 实时看它在做的一切，遇到短信验证码、人机验证、两步验证提示你接手，做完交还；另有在你本机浏览器里办事的 Browser Operator（<https://manus.im/docs/zh-cn/features/cloud-browser>、<https://manus.im/blog/manus-browser-operator>）。
- **Claude in Chrome。** 用你自己的 Chrome 和登录状态，遇到登录页或人机验证停下请你处理（<https://code.claude.com/docs/zh-CN/chrome.md>）。

共同点四条：画面看得到、随时能接手；密码走模型看不到的通道；浏览器和 agent 跑命令的地方隔开；有条件时直接用用户自己已登录的浏览器，省掉登录。

**这是根因还是表面修补。** 根因。Andy 看不到画面、哔哩哔哩登不上，是同一个缺口：浏览器跑在东京服务器上的云端电脑里，人和这个浏览器之间没有任何通道，截图只给模型，人连看都看不到，更没法替它过人机验证。往保险箱里加一个哔哩哔哩登录项只能填账号密码，过不了滑块；让模型去过滑块既做不到也不该做。补上“看得到、接得过来”这条通道，所有要人亲手过的一步（滑块、扫码、短信验证、确认付款页）都走同一条路，不按网站一个个写。另外查出一处更深的问题（前提 11）：带登录的浏览器和模型跑命令的地方在同一台电脑、同一个家目录里，命令理论上能读走浏览器的登录凭据，这要从结构上分开，不靠提示词约束。

<a id="premises"></a>

## 前提

1. **浏览器在 Andy 的云端电脑里跑，不在他的设备上。** `apps/agent-service/src/production-browser-tools.ts:733` 用 `UserComputerClient` 连每人一台的电脑，第 687 行在里面执行 `himawari-browser`；电脑镜像 `packages/runtime-sandbox/computer-image/himawari-browser.mjs:376-377` 是 `launchPersistentContext(..., { headless: true })`，一个常驻的无界面 Chromium，owner 浏览器的登录状态存在那台电脑的目录里。
2. **截图现在只给模型。** `production-browser-tools.ts:402-408`：`screenshot` 的图片放进工具结果的 `images` 发给模型；App 侧没有任何读浏览器画面的接口（`clients/apple/Sources` 里没有浏览器画面相关代码，2026-12-13 grep 核实）。
3. **App 上浏览器只显示一行字。** `packages/gateway-contracts/src/process-step.ts:81-89`：`browser` 步骤只有“用浏览器打开 {网站}”。
4. **登录现在只能靠保险箱填表。** `packages/prompt-catalog/src/tools.ts:861` 原话：“遇到登录页时，先用 vault_list 看保险箱里有没有这个网站的登录项，有就用 sign_in……没有登录项时停下告诉用户。”人机验证没有任何出路。
5. **工具说明把云端电脑叫成“用户自己的电脑”。** 同一行开头：“在用户自己的电脑里用浏览器上网”；owner 浏览器写成“用户自己的浏览器”。2026-12-13 08:40 JST 生产对话里模型据此说“你在 iPhone 的 Safari 里登录，我再用 owner 浏览器去看”，这是错的（对话由 production-ops eval-chats 导出核对）。
6. **电脑接口只有“跑完一个命令拿结果”。** `packages/runtime-sandbox/src/user-computer/client.ts:97` 的 `exec` 一次请求一次回答，没有持续往外送画面的通道。
7. **要人确认的事走主对话里的卡片，等待写成持久记录。** `docs/ui-ux-design-guide.md` 第 67 条；`docs/adr/0299-tool-calls-and-command-lifecycle.md:47`：“需要主人批准的动作，运行停在 `awaiting_approval`。批准或拒绝写成持久记录”。
8. **对话里“正在做什么”只占一行，不放看步骤的入口。** `docs/ui-ux-design-guide.md` 第 57 条原话：“对话里不放看步骤的入口，对话界面保持和微信、Telegram、LINE 一样干净”。本方案第 3 条要在这一行右边加一个小画面，和它冲突，交 Andy 定。
9. **运行记录会到期删除。** [ADR 0329](0329-one-append-only-conversation-record-and-run-logs-expire.md) 定运行日志到期删，步骤截图跟着它走，不另存。
10. **哔哩哔哩密码登录要先过滑块。** 未核实：这是对它登录页的一般了解，没有实测；方案不依赖它，任何网站的人机验证都走同一条路。
11. **带登录的浏览器和模型的命令在同一台电脑、同一个家目录。** 编程工具（含 `bash`）用同一个 `UserComputerClient` 和同一个套接字（`apps/agent-service/src/production-computer-tools.ts:331-337`，浏览器见前提 1）；owner 浏览器的资料目录在 `$HOME/.himawari/browser/profile`（`himawari-browser.mjs:40-52`），镜像的 `HOME` 是 `/home/himawari`（`packages/runtime-sandbox/computer-image/Dockerfile:50`）。所以一条 bash 命令能读到浏览器的 cookie 文件，也能直接连浏览器的控制套接字绕过“每个新网站要同意”。这是读代码得出的，没有在生产上实测。
12. **Andy 有 Mac App。** `clients/apple/Sources` 下是 iPhone 和 Mac 共用的代码；项目记忆和产品方向写明 Mac App 已重启（未逐行核对 Mac 端现有能力，开工那一步先核对）。

<a id="decision"></a>

## 决定

1. **实时画面。** 电脑里常驻的浏览器程序用 Chromium 自带的画面推送（DevTools 协议 Page.startScreencast，浏览器每画一帧就送出一张 JPEG）把当前标签页送出来；只在有人看时开，人关掉画面就停，没人看时不耗电不耗流量。帧的尺寸跟着 App 报的屏幕尺寸，清晰度跟着 App 报的网络情况调，都不写死。画面不存，只经过。
2. **接手。** 画面上有“我来接手”。接手后 Andy 在手机上的点按、滑动、打字原样送进那个浏览器（Input.dispatchTouchEvent、Input.insertText 等，中文输入用 iPhone 自己的输入法打好再整段送进去）。接手期间 Himawari 暂停这件事：不截图、不读页面、不记录 Andy 按了什么；过程记录只写“你自己操作了 N 秒”。点“交还给 Himawari”后，它重新读一次页面接着做；接手有时限（读配置），到时自动交还，交还前提醒你页面上还留着填过的内容。Andy 在画面里打的密码不进模型、不进日志、不存。
3. **对话里怎么出现。** 浏览器在用时，“正在做什么”那一行右边多一个实时小画面，点开就是全屏画面（第 1、2 条）。这改了界面规范第 57 条（前提 8），由 Andy 定；不改的话，画面只从下面第 4 条的卡片和“查看步骤”页进。
4. **Himawari 主动请你接手。** browser 工具加一个动作：遇到它不能也不该自己过的一步（人机验证、扫码登录、要你本人确认的页面，保险箱里没有登录项时的登录）就请你接手，写明为什么。主对话里出一张“需要你来一下”的卡片，手机同时收到推送；卡片上是“我来”和“先不登录”。等待写成持久记录，和同意卡片一样（前提 7）；等多久读配置，不写死。没接手就停在那一页，告诉你停在哪，不重试、不换办法绕过验证。什么时候该请你接手由模型判断，程序只校验动作格式。
5. **登录状态。** 你接手登录后，登录状态留在你云端电脑的 owner 浏览器里，下次直接用，直到网站让它过期。保险箱页加一组“浏览器里登录着的网站”，从浏览器里现读哪些网站留着登录凭据，每个能单独“退出登录”（清掉这个网站在浏览器里的登录信息）。
6. **步骤页带画面。** “查看步骤”里浏览器的每一步存一张当时的小截图，点开看大图；跟这一轮的运行记录一起到期删除（前提 9）。你接手那段没有截图。
7. **改掉误导模型的说法。** 工具说明里的“用户自己的电脑”“用户自己的浏览器”改成“用户在云端的那台电脑”“用户在云端电脑里的浏览器”，并写明它和用户 iPhone、Mac 上的浏览器不共享登录；“没有登录项时停下告诉用户”改成“请用户接手登录”。改动照“发给模型的内容只追加”的规矩排（`.agents/instructions/prompt-prefix.md`）。
8. **画面和接手的通道。** 电脑管理程序加一条长连接（现在只有 `exec`，前提 6），把画面帧和输入事件在服务器和电脑里的浏览器程序之间来回传；App 和服务器之间用系统的 WebSocket（URLSessionWebSocketTask），一个连接里双向走帧和输入。只有 Andy 本人登录的 App 能连，连接用完即关。

9. **浏览器和跑命令的电脑分开。** owner 浏览器搬进每人一台、只装浏览器的独立 gVisor 容器，和跑 `bash` 的电脑不共享文件、不共享网络命名空间；模型只能经 browser 工具的几个动作碰它，任何命令都读不到它的 cookie 和资料目录，也连不到它的控制口。现有 owner 浏览器的登录状态整体搬过去一次。公开浏览器同样搬出去。
10. **App 里的登录表单。** 保险箱里没有这个网站时，“需要你来一下”卡片上除了“我来”，还有“输入账号密码”：iPhone 上弹系统的安全输入框（支持系统密码自动填充），输完直接由服务器填进页面，走和保险箱填表同一条路（不经模型、不进日志）；默认不存，勾“存进保险箱”才存。人机验证仍要接手。
11. **Mac 上用你自己的浏览器。** 只做 Chrome，不做 Safari（Andy 2026-12-13 定）：Mac App 带一个 Chrome 扩展，Himawari 在你已经登录的 Chrome 里开一组自己的标签页办事，你已经登录的网站不用再登录；你点它的页面或按 Esc 立刻停；读页面前去掉密码框；每个新网站照样要你同意（ADR 0285 第 7 条）。Mac 不在线、睡着或 Chrome 没开着时，用云端浏览器加接手。用哪条由 Himawari 按 Mac 上的扩展现在连没连着判断，从设备现读。

原型：<https://claude.ai/artifact/RLKS8s2Bb4ShxLE1iSg33k>（① 主流程可点，② 步骤页，③ 登录着的网站，④ 反向：没接手、只查公开网页，⑤ App 里的登录表单，⑥ Mac 上用你自己的浏览器）。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/integration/browser-live.test.ts`「reports there is nothing to watch before the browser has opened a page」；`test/integration/browser-live.test.ts`「streams the page, takes no input until the owner takes over, then lets their taps and Chinese text into the page while Himawari's own actions are refused」；`clients/apple/Tests/HimawariCoreTests/BrowserLiveTests.swift`「asksForFramesThatFitTheScreenWithinWhatTheServerAllows」 | |
| 2 | 已做 | `test/integration/browser-live.test.ts`「streams the page, takes no input until the owner takes over, then lets their taps and Chinese text into the page while Himawari's own actions are refused」；`test/integration/browser-live.test.ts`「warns the owner before the takeover time runs out, then hands the browser back by itself」；`test/integration/browser-hand-over.test.ts`「lets the owner's touch in at once while a step is still waiting for the page, then hands the page back to that step when the owner lets go」 | |
| 3 | 已做 | `test/integration/browser-live.test.ts`「does not leave the browser in the owner's hands when the screen that took over goes away while a small preview keeps watching」 | |
| 4 | 已做 | 接手卡不设时限，发完卡这一轮就结束（[ADR 0381](0381-carts-stay-in-the-signed-out-browser-and-refusing-sites-open-in-your-mac-chrome.md) 决定 4 改的）：`test/integration/browser-hand-over.test.ts`「[ADR-0381] leaves a card with no deadline that says where it stopped, and tells the model to end this turn instead of waiting」；`test/integration/browser-hand-over.test.ts`「puts up a new card each time it asks, and none is waiting once the owner said not now」；`test/integration/tool-action-registry.test.ts`「[ADR-0330] asks the owner to take over the browser on a card every time, even when the owner's own words would let the same action through without one」 | |
| 5 | 已做 | `test/integration/browser-app-sign-in.test.ts`「signs the site out when the owner asks, so the next visit lands on the login page and the list is empty」；`clients/apple/Tests/HimawariCoreTests/BrowserLiveTests.swift`「signedInSitesDecodeFromTheServerList」 | |
| 6 | 已做 | `test/integration/browser-tool.test.ts`「keeps a picture of the page after each step for the steps page without giving it to the model」；`clients/apple/App/UITests/EndToEndTests.swift`「testABrowserStepShowsThePageHimawariSawAndOtherStepsShowNoPicture」 | |
| 7 | 已做 | `test/integration/browser-tool.test.ts`「tells the model the browser runs in the user's cloud computer, where sites the user signed in to on the phone or Mac are not signed in (ADR 0330)」；`test/integration/browser-tool.test.ts`「[ADR-0330] tells the model hand_over can name the block the owner has to handle, so the phone zooms there」 | |
| 8 | 已做 | `test/integration/browser-live.test.ts`「streams frames over one WebSocket and carries the owner's takeover, text and hand-back」；`test/integration/browser-live.test.ts`「refuses an unsigned connection, a wrong host, an unknown thread and an unknown option, and tells a plain request to upgrade」 | |
| 9 | 已做 | `packages/runtime-sandbox/test/user-computer.unit.test.ts`「同一个人的浏览器电脑和跑命令的电脑不是同一台」；`test/qualification/user-computer-qualification.ts`「反向：跑命令的电脑里读不到浏览器的资料目录，也连不到它的控制口」 | |
| 10 | 已做 | `test/integration/browser-app-sign-in.test.ts`「fills and submits what the owner typed while the card waits, tells the model which boxes were filled but not what, and lists the site as signed in」；`test/integration/browser-app-sign-in.test.ts`「takes nothing from the phone when the card was not asking for a login, when the boxes do not match, or once it was used」；`clients/apple/App/UITests/EndToEndTests.swift`「testTypingTheLoginOnTheHandOverCardSignsInTheCloudBrowserWithoutTakingItOver」 | |
| 11 | 已做 | `test/integration/browser-mac-chrome.test.ts`「signs in on the site in the owner's Chrome: one card per site, typed password stays hidden, the login step goes back to the owner, steps have pictures, the tab closes when done, and the phone's live view says it is on the Mac」；`test/integration/browser-mac-chrome.test.ts`「[reverse] the owner clicks the page while Himawari works: Chrome stops at once, the next step reports the stop, and the tab stays with the owner」 | |

<a id="delivery-order"></a>

## 上线顺序

1. 工具说明改正（第 7 条）和步骤页小截图（第 6 条）。
2. 电脑里的画面推送和输入、电脑管理程序的长连接、服务器的 WebSocket（第 1、2、8 条），资格测试在真 gVisor 电脑里打开一个本地测试页，验证画面能看、点击和中文输入能进、接手期间没有截图进过程记录。
3. App 的实时画面、接手、请你接手卡片和推送（第 2、3、4 条），iPhone 端到端测试正向（接手后点进页面）和反向（没接手时卡片到期变成“没接手”）。
4. 浏览器搬进独立容器（第 9 条），资格测试证明 bash 读不到浏览器资料目录、连不到控制口；生产上把现有 owner 浏览器的登录状态搬过去并读回。这一步排在第 2 步之前做也可以，按开工时的依赖定。
5. 保险箱页“浏览器里登录着的网站”和 App 登录表单（第 5、10 条）。
6. Mac 浏览器扩展（第 11 条），开工前先给 Mac 端界面原型。

<a id="implementation-notes"></a>

## 实现说明

这一节记第 1 到 5、8 到 11 条落到代码里的做法，不改上面的决定。

- **浏览器电脑（第 9 条）。** 电脑管理程序（`packages/runtime-sandbox/src/user-computer/manager.ts`）给每人多起一台只跑浏览器的电脑，名字是跑命令那台加 `-browser`；owner 和公开浏览器都在里面，跑命令的电脑里没有浏览器资料目录。browser 工具的调用只发到浏览器电脑。
- **画面通道（第 1、8 条）。** App 连 `GET /api/device/v1/threads/{线程}/browser/live`，参数是 `browser`、`maxWidth`、`maxHeight`、`quality`，从接手卡点开时再加卡的编号 `card`（服务器按它找到停下的那一页，浏览器关了就重新打开），尺寸由 App 按屏幕现算（64 到 4096），清晰度 1 到 100。连接要设备签名，Host 必须是对外地址，线程必须是本人能看到的。服务器经电脑管理的长连接 `live` 接到电脑里浏览器程序（`packages/runtime-sandbox/computer-image/himawari-browser.mjs`）的画面推送；App 每收一帧回一个确认，浏览器才送下一帧，网络慢就自然变慢。还没打开过页面时直接告诉 App“没有页面”。画面不落盘。
- **接手（第 2 条）。** App 发 `control takeover` 接手、`control view` 交回；接手期间浏览器程序拒绝 Himawari 的所有动作（不截图、不读页面），只收 App 送来的点按、按住拖动（`press` 的按下、移动、松开，按鼠标事件发给页面，页面保持电脑尺寸不改视口）、滚动、文字和几个按键。浏览器程序在点按、松开和按键之后报一次 `focus`（焦点在不在输入框、输入框在画面里的位置），手机据此弹出键盘、放大到那个框。Himawari 调 `hand_over` 时可以填 `ref` 指出要你处理的那一块（例如验证滑块），它跟着接手卡的 `handOver.spot` 到 App，App 接手时随 `control takeover` 一起发 `spot`，浏览器程序在当时的页面上找到它、滚进画面后回报 `spot` 位置，手机先放大到那里。手机上一根手指就是鼠标（点一下是点击，按住拖是拖动），两根手指缩放和挪画面、挪到边再往外就滚动网页，双击在整页和放大之间切换；接手时按网页原始像素取画面。同一时刻只有一个画面能接手，另一台设备接手时这边变成只看。接手的画面断开就自动交回。时限是配置 `browser.handOver.controlSeconds`（生产 600 秒），提前 `warnSeconds`（生产 60 秒）提醒，到时浏览器程序自己收回，App 同时替你交还。
- **接手时网页弹出的框（第 2 条）。** 下拉框、日期框、选文件和网页自己的提示框由 Chromium 画在网页外面，画面里没有。App 接手时说明自己能回答（`control takeover` 带 `asks`），浏览器程序就把这些框拦下来，用 `ask` 发给 App（选项、日期范围、要哪类文件、提示框的原话），App 用系统组件弹出来：菜单、日历、照片图库或“文件”、系统提示框；选完用 `answer` 送回，网页照常收到输入和变更事件。文件分成 32 KB 一段用 `file` 送，单个上限是工作区文件的 `THREAD_ARTIFACT_COPY_LIMIT_BYTES`，存在浏览器的上传文件夹里，那个网页关掉就删。提示框开着时网页停住，这时点画面不算数。旧版 App 不带 `asks`，行为不变。原型：<https://claude.ai/artifact/KCyjnXdYCS2G2KBjogg4JW>（Andy 2026-12-22 同意，版本 1797897376-fcf3）。
- **请你接手卡（第 4 条）。** browser 工具的 `hand_over` 动作要写原因，没打开页面时拒绝。你说想自己看、自己点这个网页时，Himawari 也用它请你接手，不会说手机上看不到（事故 I-261222-2kpb）。卡片沿用同意卡的存储和推送，目标类型 `browser-hand-over`，每次都问、只批这一次，不给“以后都行”。卡没有时限，这一轮发完卡就结束，不占着等（[ADR 0381](0381-carts-stay-in-the-signed-out-browser-and-refusing-sites-open-in-your-mac-chrome.md#decision) 决定 4）；卡上写停在哪一页、什么时候看到的，购物车这类还写有什么、多少钱。请你登录的卡只写“等你登录 哪个网站”和原因，不再写停在哪一页（Andy 2026-12-30 同意原型第 2 版 <https://claude.ai/artifact/PQxXRdgdA2oU3EsxHRr1cH>）。“打开网页”或“打开网页自己弄”只打开画面并接手，不批卡，浏览器关了就重新加载那一页；“交还给 Himawari”先交回控制再批卡，收件箱据此开新的一轮，Himawari 读一遍页面再把结果告诉你，东西没了照实说。“先不用”拒卡，留着购物车的卡上是“清掉”，会清掉那个网站留下的东西；两种都开新的一轮告诉 Himawari，不重试。卡是那一轮留下的，所以那一轮结束后仍能同意，别的同意卡不行（`packages/persistence-sqlite/src/sqlite-durable-operations.ts` 的 `resolveApproval`）。
- **记录。** `hand_over` 这一步按做过的事清单（ADR 0322）的规矩记一条“请你接手浏览器：原因”，撤不回；你操作了多少秒写在这一轮的过程记录里。你不经卡片、在画面里自己点“我来接手”不进清单，因为清单只记 Himawari 做的事；那段时间 Himawari 的浏览器动作都会被拒绝。
- **浏览器里登录着的网站（第 5 条）。** 网页的 cookie（网站存在浏览器里的小段数据，登录凭据就在其中）分不出哪条是登录、哪条只是统计，全部列出来会混进大量没登录过的网站。所以浏览器程序在你接手后交还时记下当前页的网站、在保险箱填好登录时记下那个网站（存在浏览器电脑的 `$HOME/.himawari/browser/signed-in.json`），列表只显示其中现在还留着有效 cookie 的，过期的自动去掉。“退出登录”清掉这个网站所在域名下的全部 cookie 和站点存储（localStorage、IndexedDB、文件系统、Service Worker、Cache Storage），不清浏览器共用的缓存：按“全部类型”清会连整个浏览器的 GPU 缓存等一起清，Mac 上一次要好几秒（事故 I-261215-sksg）。两个动作都只对你自己的浏览器，设备接口是 `GET browser/sites` 和 `POST browser/sites/sign-out`。
- **上面这条和下面 Mac 的 Chrome 那条已改（第 5、11 条）。** 只剩一个浏览器后，怎样算“登录着”、Mac 的 Chrome 什么时候用，以 [ADR 0392](0392-one-browser-shared-by-you-and-himawari-that-shows-up-and-answers-your-touch.md#implementation-notes) 第 3 步为准：只是你去过不再算登录着；Mac 连着也不自动换过去，模型填 `where: "mac"` 才用。
- **App 里的登录表单（第 10 条）。** 模型请你接手时可以带上用户名、密码两个输入框的编号（只限你自己的浏览器，不收验证码框），服务器先确认页面是 https，卡片上才出现“输入账号密码”。你在手机上填好，经 `POST browser/sign-in` 直接走保险箱填表那条路填进页面并提交；模型只知道填了哪几格，看不到值，记录里也没有。一次有效，填失败可以再填。卡片没有时限，所以卡里记着那两格当时的叫法；你填的时候浏览器可能已经关了，服务器重新打开那一页，按叫法找回两格再填，找不到或不止一个就报 `BROWSER_SIGN_IN_FORM_CHANGED`，不填。勾“存进保险箱”才另存一条登录项。
- **对话里的画面、点开以后、“我来接手”（第 2、3 条）。** 这两处的做法已由 [ADR 0392](0392-one-browser-shared-by-you-and-himawari-that-shows-up-and-answers-your-touch.md#implementation-notes) 取代：对话里是一张带活画面的卡，点开占满屏幕，碰到网页就归你，不用先点按钮。
- **Mac 上的 Chrome（第 11 条）。** 扩展在 `clients/chrome-extension/`，读页面、找元素的脚本和云端浏览器共用 `packages/runtime-sandbox/computer-image/browser-page-scripts.mjs`。装法按 Andy 选的 A：Mac App 把扩展文件放进 `~/Library/Application Support/himawari-mac/chrome-extension/`，你在 Chrome 的扩展页打开开发者模式、加载这个文件夹；扩展编号由清单里的公钥固定（`bjebjooiodoppljijdjilbfkmmpfamap`），App 和测试都从清单现算。Mac App 每次启动时，文件夹里任何一个文件和 App 里带的不一样就换成新的，Chrome 重开后生效。扩展连服务器不保存任何钥匙：它经 Chrome 的本机程序通道（native messaging）叫起 Mac App 本身（Chrome 给的参数是扩展来源，App 只认这个编号），App 用这台 Mac 的设备签名向 `POST browser/chrome/token` 要一张 60 秒、只能用一次的票，只有 Mac 设备能要；扩展拿票连 `GET browser/chrome/socket`（WebSocket，票放在子协议里），连上后报扩展和 Chrome 版本。服务器同一时刻只认一条连接，后来的顶掉先前的。打开页面（`open`）时扩展连着，你自己的浏览器这一轮就走 Mac 的 Chrome，之后每一步都发给扩展；中途断了就报“Mac 上的 Chrome 断开了”，不悄悄换到云端。公开浏览器照旧在云端。扩展只在自己那组标签页里动，主页面跳到没同意过的网站会被拦下；你点它的页面、按 Esc、关掉或把标签页拖出那组，扩展立刻停，下一步告诉模型“你叫停了”，标签页留给你；这一轮结束时正常办完就关掉标签页，没办完就把标签页交还给你。Mac 上不用保险箱填表和接手卡，要登录时告诉你在 Chrome 里自己登。手机看你自己浏览器的画面时，如果在用 Mac 的 Chrome，画面直接说“在你 Mac 的 Chrome 里”。设置里的状态读 `GET browser/chrome`，“已装”还要本机程序被扩展叫起过一次。
- **测试。** Mac 上的 Chrome：`test/integration/browser-mac-chrome.test.ts`（完整版 Chromium 装真扩展、真本机程序通道，登录演示站、每步截图、办完关标签页、点页面就停、关掉 Chrome 回云端，以及只给 Mac 发票、票不能重用）；`clients/apple/Tests/HimawariCoreTests/ChromeExtensionTests.swift`。CI 为此装完整版 Chromium（精简版不能装扩展）。浏览器程序和通道：`test/integration/browser-live.test.ts`；请你接手：`test/integration/browser-hand-over.test.ts`（含停机后从卡片重开那一页、那一轮结束后仍能答）；接真 Chromium 的端到端后端：`test/integration/ios-e2e-backend.test.ts`；iPhone 界面：`clients/apple/App/UITests/EndToEndTests.swift` 的接手正向（`testTakingOverFromTheHandOverCardLetsTheOwnerDragTheSliderAndHimawariGoesOnAfterGivingItBack`，放大到滑块、一根手指拖过去）；购物车卡片、保险箱页看得见和“清掉”（`testACartLeftForTheOwnerShowsWhatIsInItAndClearingItFromTheCardEmptiesTheSite`）；登录表单和登录着的网站：`test/integration/browser-app-sign-in.test.ts`（真 Chromium、本机测试站 `test/fixtures/sign-in-site.ts`）和同一个界面测试文件里的手机填登录、密码页退出登录；端到端里列网站、退出登录超过 5 秒由 `clients/apple/scripts/browser-request-times.mjs` 判失败。
- **弹出的框怎么测。** `test/integration/browser-live-pop-ups.test.ts`（真 Chromium：每种框的回答、取消、交回、旧版 App）、`test/integration/ios-e2e-backend.test.ts` 的接手页，以及 iPhone 端到端接手用例 `testTakingOverFromTheHandOverCardLetsTheOwnerDragTheSliderAndHimawariGoesOnAfterGivingItBack`（正向选人数、日期、确认；反向点普通文字什么都不弹）。

<a id="options"></a>

## 放弃的做法

- **在电脑里装虚拟桌面再用 VNC 传整块屏幕。** 比只推一个标签页多一层桌面和窗口管理，帧更大、手机上难点准，浏览器本身已有画面推送。
- **租用云浏览器服务（Browserbase、Steel 之类）。** 要花钱，登录状态和页面内容放到第三方，和“每人一台自己的电脑”的方向相反。
- **只加一个哔哩哔哩保险箱项。** 只能填账号密码，过不了人机验证，看不到画面的问题也没解决。
- **把截图推给 Andy 代替实时画面。** 能看不能点，接手还是做不了。
- **同一台电脑里让浏览器换一个系统用户、资料目录只许它读。** 现在电脑里的命令以 root 跑，还带着“越过文件权限”（`DAC_OVERRIDE`）和“切换用户”（`SETUID`）两项权限（`packages/runtime-sandbox/src/user-computer/manager.ts:42`），换用户挡不住；要挡住就得把所有命令降成普通用户、去掉这两项权限，装软件、改家目录属主这些编程工具现在能做的事都要跟着改，改动面比分出一个容器大，隔离也更弱（两者还在同一个沙箱内核里）。
- **只靠提示词让模型别去读。** 网页里夹带的指令正是会让模型去读的那种输入，提示词挡不住。
- **只做 Mac 浏览器那条。** Mac 睡着、你在外面只拿着手机时就用不了；后台任务也不能指望 Mac 一直开着。
- **只做云端浏览器。** 每个网站都要在云端登录一遍，已经在 Mac 上登录的也一样，多一步你的操作。
- **让模型自己过滑块或识别验证码。** 网站把它当安全措施，绕过它就是替用户破坏网站的保护。Claude 的云端浏览器现在能在用户点头后试一次（“Let Claude try”，一个网站最多三分钟，<https://support.claude.com/en/articles/18442783-use-the-cloud-browser-in-claude>），但它也提醒要自己遵守网站条款；我们仍不做。

<a id="consequences"></a>

## 后果

- 2026-12-22 起，[ADR 0381](0381-carts-stay-in-the-signed-out-browser-and-refusing-sites-open-in-your-mac-chrome.md#decision) 决定 4 改了第 4 条：接手卡不再有等待时限，Himawari 发完卡就结束这一轮。
- 东京机多一份流量：只在 Andy 开着画面时有，按每秒几帧、每帧几十 KB 算，一次几分钟的登录是几 MB 级别；没人看时为零。
- 步骤页小截图占库空间，跟运行记录一起到期删（ADR 0329），不会长期堆积。
- 新的输入通道能操作 Andy 的已登录浏览器，只给 Andy 本人登录的 App；Himawari 请你接手那一步写进做过的事清单（ADR 0322），你自己点的接手不进（见[实现说明](#implementation-notes)）。
- 画面里能看到网页上的个人信息，帧不落盘、不进日志、不给模型。
- 每人多一个只跑浏览器的容器。Chromium 本来就在跑，搬过去内存不翻倍；多出来的是第二个 gVisor 沙箱自身的开销，估几十 MB，没有实测，开工第 4 步先量。没人用浏览器时按现有闲置规则关掉。
- Mac 扩展让 Himawari 能操作你真正的浏览器，权限边界和 Claude in Chrome、Muse 扩展一样：只在它自己那组标签页里，你随时能停。
