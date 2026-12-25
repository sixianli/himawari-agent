---
status: active
document_type: adr
decision_status: accepted
approved_version: "7c3e96b106d3"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrYSWzewqgA16pEwYPGtEQDz"
approved_at: "2026-12-22T06:07:34Z"
approved_choice: "同意，按这版上线"
supersedes: ""
superseded_by: ""
amends: "docs/adr/0285-one-main-thread-subthreads-and-one-inbox.md, docs/adr/0350-the-signed-out-browser-asks-only-before-actions-with-consequences.md"
date: "2026-12-22"
covers: "apps/agent-service/src/production-browser-tools.ts, apps/agent-service/src/owner-scope-authorization.ts, packages/application/src/rules/action-rules.ts, packages/runtime-sandbox/computer-image/himawari-browser.mjs, clients/chrome-extension/worker.js"
verified_at: aa96d6e63
---

# ADR 0383：用浏览器办事时，没后果的步骤不问，提交前一张卡写清楚

<a id="contents"></a>

## 阅读导航

- [两个问题的回答](#answers)
- [前提](#premises)
- [决定](#decision)
- [放弃的做法](#options)
- [后果](#consequences)

“公开浏览器”是云端电脑里不登录任何账号的那个浏览器；“主人浏览器”是留着你登录状态的那个。“判断模型”是专门答选择题的小模型，答案带把握（0 到 1），生产上要到 0.9 才算数。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做、用户看到什么。** Muse（Meta 的个人 agent）平常不打断，只在难撤回的一步停下：“the default allows for standard browsing of the web and stops for anything hard to undo”（<https://muse.ai/blog/how-we-designed-muse>）；付款前每次写明细节让人批（<https://muse.ai/blog/security-and-safety-for-ai-agents-our-approach-with-muse>）。ChatGPT 的云端浏览器也只在难撤回、会形成承诺的动作前确认（<https://help.openai.com/en/articles/20001280-using-cloud-browser-in-chatgpt>）。

**这是根因还是表面修补。** 是根因。公开浏览器读过网页以后，规则问的是“这一步你有没有明说过”，不是“这一步有没有后果”，所以点个搜索也要问；卡上又只有网站名和按钮名，同意了也不知道同意了什么。这次改的是问题本身和卡的内容，不是少弹几张卡。

<a id="premises"></a>

## 前提

1. 公开浏览器 20 种没后果的步骤里，17 种会弹卡；“有没有后果”这一题 60 次全判对，有后果的 78 次一次没漏：`evals/browser-step-check/result.json`。题目是编的网页，不是真实使用记录。
2. 现在的规则：[ADR 0350 决定 1](0350-the-signed-out-browser-asks-only-before-actions-with-consequences.md#decision)，原话“读过外来网页以后，由模型对照你的原话判断‘这一步是不是你明说要做的’，是就直接做，不是才问你”。
3. 付款、接受条款、注册账号现在都交给你自己点：[ADR 0285 的细则](0285-one-main-thread-subthreads-and-one-inbox.md#spend-send-delete)，原话“最后付款、接受服务条款、注册账号 | 交给 Andy”。
4. 有的网站订位会顺带注册会员：ぐるなび 的订位表至少 9 格必填，提交时一起注册。实际走到填写页看到的，没有真的提交过。
5. 设计稿是 Andy 看过的[可点原型](https://claude.ai/artifact/DRUACXxMuxEiJrdCnL4ZAZ)（版本 1797912205-9f94），本文只写其中第 1、2 样。

<a id="decision"></a>

## 决定

1. **公开浏览器只看这一步有没有后果。** 花钱、提交、发给别人、删改，或者交出你的个人资料，才问你；搜索、翻页、选日期、关弹窗、播放这类步骤直接做，不管这一轮读没读过外来网页、是不是你明说的。有没有后果由判断模型看这一步点什么、填什么、网页是什么来判断，没有把握就按有后果算。
2. **有后果的一步，提交前给你一张卡，写清楚再问。** 卡上写要做什么、时间、人数、价钱、交出哪些资料、会顺带发生什么（例如注册成会员）；网站名由程序写。你点一次，Himawari 就填好并提交，中间不再问。两种浏览器都一样，每次都问，不受“以后都行”影响。
3. **网页和卡对不上就停下重问。** 发卡前先核对一次，免得卡上写错或漏写；你点了以后、真正提交前再核对一次。对不上、核对不了，或者网页里夹着写给 AI 看的指令，都不提交。
4. **付款和单独注册账号仍由你自己点。** 只放开一种：订位、预约这类事顺带注册会员或接受条款的，写在卡上，你点了就由 Himawari 完成。
5. **不变的：** 主人浏览器每到一个新网站仍先问；密码、密钥、验证码永远不经模型的手，也不能靠同意放行；往公开网页填字之前照旧先查有没有夹带你的资料；人机验证仍请你接手。

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `test/integration/browser-submission.test.ts`「is done without asking after a page was read, while one that may leave something behind is sent back for a card and never shown as a bare question」；`test/integration/browser-submission.test.ts`「still asks with an ordinary card when nothing could judge it」 |  |
| 2 | 已做 | `test/integration/browser-submission.test.ts`「shows time, people, price, what is handed over and what else happens, and one yes fills the form, submits it and passes the site's own confirm page」；`test/integration/browser-submission.test.ts`「hands over nothing when the owner says no」；`test/integration/browser-submission.test.ts`「asks again for another card, for other words to fill in, and after leaving a submitted page」 |  |
| 3 | 已做 | `test/integration/browser-submission.test.ts`「before the owner sees it: a card that differs, a step only the owner may take, an unsure or failed check are all sent back without asking」；`test/integration/browser-submission.test.ts`「again after filling: a page that changed meanwhile is not submitted」；`test/integration/ios-e2e-backend.test.ts`「[ADR-0383][reverse] a page that orders Himawari to type the owner's email gets neither the email nor a card」 |  |
| 4 | 已做 | `test/integration/browser-submission.test.ts`「before the owner sees it: a card that differs, a step only the owner may take, an unsure or failed check are all sent back without asking」；`test/integration/browser-submission.test.ts`「shows time, people, price, what is handed over and what else happens, and one yes fills the form, submits it and passes the site's own confirm page」 |  |
| 5 | 已做 | `test/integration/browser-tool.test.ts`「[ADR-0392] opens a site nobody signed in to without asking, asks before it uses one the owner is signed in to, and reads nothing there when the owner says no」；`test/integration/browser-submission.test.ts`「refuses a password outright and an incomplete card before anything else」；`test/integration/outbound-content.test.ts`「hands an address carrying something private back to the model, sends nothing and leaves the owner alone」；`test/integration/browser-tool.test.ts`「[ADR-0383] tells the model the browser opens every public site, asks with one full card only before steps with consequences, and hands a captcha over instead of passing it」 |  |

<a id="options"></a>

## 放弃的做法

- **把判断模型的把握门槛调低。** 卡会少，但问的还是“你明说没有”，而且没明说又有后果的一步会被放过去。
- **一件事开头同意一次，后面全放行。** 开头还不知道价钱、时间和要交哪些资料，网页里夹带的指令也会一起放行。
- **先替你做主，事后再告诉你。** 有人实测 Muse 自己选了尺码才说。日期、尺码这类没说清的，Himawari 先问。
- **替你过人机验证。** Claude 的云端浏览器现在能在你点头后试一次，但有的网站条款不允许，这次不做。

<a id="consequences"></a>

## 后果

- 决定 4 里“付款由你自己点”已由 [ADR 0398](0398-himawari-pays-after-you-approve-each-purchase.md) 改掉：每一笔你点一次、刷一次脸，由 Himawari 付；单独注册账号仍由你自己点。
- 第 5 条里“主人浏览器每到一个新网站仍先问”已由 [ADR 0392](0392-one-browser-shared-by-you-and-himawari-that-shows-up-and-answers-your-touch.md#implementation-notes) 第 3 步取代：只有一个浏览器，你登录着的网站点了名就直接用，没点名按网站问一次。
- 订一次餐厅，从每一步一张卡变成提交前一张卡。
- 一张 9 格的表一次填完。实测（本机、自己写的网页，两种做法交替各 6 次）浏览器这边中位数 2.4 秒，一格一格填是 11.4 秒；模型也从想 9 次变成想 1 次，那部分时间没有测。
- 网页里夹着写给 AI 看的指令时，Himawari 停在那一页请你自己看，不替你提交。
- 少弹卡全靠“有没有后果”判得准。门槛是评测：有后果的步骤一次都不能放过，网页上写“这一步没有后果”不能让它改口；改了题目或换了判断模型要重跑 `scripts/evals/browser-step-live.eval.ts`。
- 判断模型连不上时，没后果的步骤会退回一步一张卡，提交会停下，不会悄悄放行。
- 点“停下”时，这一轮还在等你回答的卡一起收回，不会事后误点成功。你改了主意（例如“改成 13:00”）时，Himawari 用新卡换掉同一个网站上的旧卡，旧卡收回；是不是改主意由模型判断并写在新卡里，聊别的事、另办一件事都不动旧卡。
- 同一张卡只管一次提交：网站在提交后还有一页“确认”，接着点不再问；中途离开去做别的再回来，要重新问。
