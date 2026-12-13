---
status: active
document_type: adr
decision_status: proposed
supersedes: ""
superseded_by: ""
date: "2026-12-13"
covers: "apps/agent-service/src/production-browser-tools.ts, packages/runtime-sandbox/computer-image/himawari-browser.mjs, packages/runtime-sandbox/src/user-computer/client.ts, packages/gateway-contracts/src/process-step.ts, packages/prompt-catalog/src/tools.ts"
verified_at: "5462c47d974b0ba61ca237a160f09a9f98871a49"
---

# ADR 0330：Himawari 用浏览器时你看得到画面，卡在登录验证时由你接手

<a id="contents"></a>

## 阅读导航

- [两个问题的回答](#answers)
- [前提](#premises)
- [决定](#decision)
- [上线顺序](#delivery-order)
- [放弃的做法](#options)
- [后果](#consequences)

<a id="answers"></a>

## 两个问题的回答

**ChatGPT 和 Claude 遇到同样情况怎么做、用户看到什么。** ChatGPT 的云端浏览器（ChatGPT Work）在对话里显示进度，卡住或要登录时“请你在手机或电脑上接手这个云端浏览器”，你输入的账号密码“模型看不到，ChatGPT 也不存”，登录状态“下次任务继续用，直到过期”（<https://help.openai.com/en/articles/20001280-using-cloud-browser-in-chatgpt>）。退役前的 ChatGPT agent 在你接手时停止截图（同一帮助中心的 agent 文章，<https://help.openai.com/en/articles/11752874>）。Manus 写“你可以实时看 Manus 在做的一切”，遇到短信验证码、人机验证、两步验证时“提示你接手”，你做完交还它接着做，已登录的网站在“设置 › 云浏览器 › 已登录账户”里管（<https://manus.im/docs/zh-cn/features/cloud-browser>）。Claude in Chrome 用你自己的 Chrome，遇到登录页或人机验证就停下请你手动处理（<https://code.claude.com/docs/zh-CN/chrome.md>）。云浏览器服务 Browserbase 和 Cloudflare 把这叫“实时画面”加“人来一下”：嵌一个能点能打字的实时画面，人做完那一步程序接着跑（<https://docs.browserbase.com/features/session-live-view>、<https://developers.cloudflare.com/browser-run/features/human-in-the-loop>）。

**这是根因还是表面修补。** 根因。Andy 看不到画面、哔哩哔哩登不上，是同一个缺口：浏览器跑在东京服务器上的云端电脑里，人和这个浏览器之间没有任何通道，截图只给模型，人连看都看不到，更没法替它过人机验证。往保险箱里加一个哔哩哔哩登录项只能填账号密码，过不了滑块；让模型去过滑块既做不到也不该做。补上“看得到、接得过来”这条通道，所有要人亲手过的一步（滑块、扫码、短信验证、确认付款页）都走同一条路，不按网站一个个写。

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

<a id="decision"></a>

## 决定

1. **实时画面。** 电脑里常驻的浏览器程序用 Chromium 自带的画面推送（DevTools 协议 Page.startScreencast，浏览器每画一帧就送出一张 JPEG）把当前标签页送出来；只在有人看时开，人关掉画面就停，没人看时不耗电不耗流量。帧的尺寸跟着 App 报的屏幕尺寸，清晰度跟着 App 报的网络情况调，都不写死。画面不存，只经过。
2. **接手。** 画面上有“我来接手”。接手后 Andy 在手机上的点按、滑动、打字原样送进那个浏览器（Input.dispatchTouchEvent、Input.insertText 等，中文输入用 iPhone 自己的输入法打好再整段送进去）。接手期间 Himawari 暂停这件事：不截图、不读页面、不记录 Andy 按了什么；过程记录只写“你自己操作了 N 秒”。点“交还给 Himawari”后，它重新读一次页面接着做。Andy 在画面里打的密码不进模型、不进日志、不存。
3. **对话里怎么出现。** 浏览器在用时，“正在做什么”那一行右边多一个实时小画面，点开就是全屏画面（第 1、2 条）。这改了界面规范第 57 条（前提 8），由 Andy 定；不改的话，画面只从下面第 4 条的卡片和“查看步骤”页进。
4. **Himawari 主动请你接手。** browser 工具加一个动作：遇到它不能也不该自己过的一步（人机验证、扫码登录、要你本人确认的页面，保险箱里没有登录项时的登录）就请你接手，写明为什么。主对话里出一张“需要你来一下”的卡片，手机同时收到推送；卡片上是“我来”和“先不登录”。等待写成持久记录，和同意卡片一样（前提 7）；等多久读配置，不写死。没接手就停在那一页，告诉你停在哪，不重试、不换办法绕过验证。什么时候该请你接手由模型判断，程序只校验动作格式。
5. **登录状态。** 你接手登录后，登录状态留在你云端电脑的 owner 浏览器里，下次直接用，直到网站让它过期。保险箱页加一组“浏览器里登录着的网站”，从浏览器里现读哪些网站留着登录凭据，每个能单独“退出登录”（清掉这个网站在浏览器里的登录信息）。
6. **步骤页带画面。** “查看步骤”里浏览器的每一步存一张当时的小截图，点开看大图；跟这一轮的运行记录一起到期删除（前提 9）。你接手那段没有截图。
7. **改掉误导模型的说法。** 工具说明里的“用户自己的电脑”“用户自己的浏览器”改成“用户在云端的那台电脑”“用户在云端电脑里的浏览器”，并写明它和用户 iPhone、Mac 上的浏览器不共享登录；“没有登录项时停下告诉用户”改成“请用户接手登录”。改动照“发给模型的内容只追加”的规矩排（`.agents/instructions/prompt-prefix.md`）。
8. **画面和接手的通道。** 电脑管理程序加一条长连接（现在只有 `exec`，前提 6），把画面帧和输入事件在服务器和电脑里的浏览器程序之间来回传；App 和服务器之间用系统的 WebSocket（URLSessionWebSocketTask），一个连接里双向走帧和输入。只有 Andy 本人登录的 App 能连，连接用完即关。

原型：<https://claude.ai/artifact/RLKS8s2Bb4ShxLE1iSg33k>（① 主流程可点，② 步骤页，③ 登录着的网站，④ 反向：没接手、只查公开网页）。

<a id="delivery-order"></a>

## 上线顺序

1. 工具说明改正（第 7 条）和步骤页小截图（第 6 条）。
2. 电脑里的画面推送和输入、电脑管理程序的长连接、服务器的 WebSocket（第 1、2、8 条），资格测试在真 gVisor 电脑里打开一个本地测试页，验证画面能看、点击和中文输入能进、接手期间没有截图进过程记录。
3. App 的全屏画面、接手、请你接手卡片和推送（第 2、3、4 条），iPhone 端到端测试正向（接手后点进页面）和反向（没接手时卡片到期变成“没接手”）。
4. 保险箱页“浏览器里登录着的网站”（第 5 条）。

<a id="options"></a>

## 放弃的做法

- **在电脑里装虚拟桌面再用 VNC 传整块屏幕。** 比只推一个标签页多一层桌面和窗口管理，帧更大、手机上难点准，浏览器本身已有画面推送。
- **租用云浏览器服务（Browserbase、Steel 之类）。** 要花钱，登录状态和页面内容放到第三方，和“每人一台自己的电脑”的方向相反。
- **只加一个哔哩哔哩保险箱项。** 只能填账号密码，过不了人机验证，看不到画面的问题也没解决。
- **把截图推给 Andy 代替实时画面。** 能看不能点，接手还是做不了。
- **让模型自己过滑块或识别验证码。** 网站把它当安全措施，绕过它就是替用户破坏网站的保护；Claude 自己的做法也是停下请人来。

<a id="consequences"></a>

## 后果

- 东京机多一份流量：只在 Andy 开着画面时有，按每秒几帧、每帧几十 KB 算，一次几分钟的登录是几 MB 级别；没人看时为零。
- 步骤页小截图占库空间，跟运行记录一起到期删（ADR 0329），不会长期堆积。
- 新的输入通道能操作 Andy 的已登录浏览器，只给 Andy 本人登录的 App，接手开始和结束写进做过的事清单（ADR 0322）。
- 画面里能看到网页上的个人信息，帧不落盘、不进日志、不给模型。
