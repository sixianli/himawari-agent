---
status: active
document_type: adr
decision_status: accepted
approved_version: "1dcb3e0af6fc"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrRjkL7hczj6ekVQhUYRs51D"
approved_at: "2026-12-21T21:54:18Z"
approved_choice: "同意"
implementation: in_progress
supersedes: ""
superseded_by: ""
amends: "docs/adr/0298-where-tools-run.md, docs/adr/0320-subthreads-form-a-task-tree-that-stops-together.md, docs/adr/0338-himawari-asks-before-touching-your-files-it-was-not-asked-to.md"
date: "2026-12-22"
covers: "packages/runtime-sandbox/src/user-computer/manager.ts, packages/runtime-sandbox/src/user-computer/egress.ts, scripts/operations/computers/settings.json, apps/agent-service/src/production-computer-tools.ts, apps/agent-service/src/production-subthreads.ts, apps/agent-service/src/workspace-auto-authorization.ts, packages/runtime-pi/src/pi-runtime-adapter.ts"
verified_at: "d983b7394ddbe3b8b34cf5085c9b99776e09d8e5"
---

# ADR 0366：Himawari 具备完整的写代码体验，从零做项目或改你的 GitHub 仓库，做到能用、自己验收、你在手机上审和打开

<a id="contents"></a>

## 阅读导航

- [一句话和一张图](#ask)
- [两个问题的回答](#answers)
- [现在卡在哪](#facts)
- [前提](#premises)
- [决定](#decision)
- [实现对照](#implementation-map)
- [上线顺序](#delivery-order)
- [放弃的做法](#options)
- [后果](#consequences)

<a id="ask"></a>

## 一句话和一张图

**写代码这件事直接用官方的 Pi 和现成的开源件，Himawari 只补它们没有的，做到 Claude Projects 那样几件事各开分支同时做，你在手机上审和打开。**

```mermaid
flowchart TB
  A["你在聊天里说要做什么"] --> B["Himawari 自己定计划<br/>做什么、怎么算做完、放哪个仓库"]
  B -->|"不等你点，直接开工"| C["拆成几条线，同时做"]
  C --> L1["线 1：自己的电脑，里面跑官方 Pi<br/>自己的分支、PR"]
  C --> L2["线 2：同样一套"]
  C --> L3["线 3：同样一套"]
  L1 & L2 & L3 --> D["GitHub Actions 跑检查<br/>另一个 Himawari 验收"]
  D -->|"没过：看日志、自己改"| C
  D -->|"全过"| E["排队一个一个合进主分支<br/>有冲突自己解，解完重跑检查"]
  E --> F["主分支永远能用<br/>你在手机上打开、看改动、提意见"]
  E -->|"两边要的正好相反"| G["照你后说的那句"]
```

交代完就开工，中间不一步一问（原来开工前要点一次，2026-12-28 由 [ADR 0414](0414-one-coordinator-runs-a-whole-project-until-the-final-check.md) 决定 4 去掉）；你随时能插话、叫停。

可点原型：[Himawari 写代码做项目](https://claude.ai/artifact/5ss6NMCaKD2e3xCE2g6tJf)。图文讲解：[写代码方案图解](https://claude.ai/artifact/2p4A1FdgAnPutQvAQMpVye)。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做，用户看到什么。** Andy 12-22 05:43 JST 定的标准：“必须具备完整的软件编码体验，对标主流的 ai coding agent”；05:56 JST 又加：“必须要能结合 github并且配合 github 做好代码版本和分支管理，以及自动处理好多分支的 pr 和冲突解决，同时要利用好 GitHub actions 完成 ci。对标现在的 Claude Projects”。

先对照 [Claude Projects](https://code.claude.com/docs/en/claude-projects)：

| GitHub 上的事 | Claude Projects | Himawari 现在 | 本方案后 |
| --- | --- | --- | --- |
| 一个对话派出几条线同时做 | ● | ◐ 有子任务，共用一个文件夹 | ● 决定 9 |
| 每条线自己的电脑、分支、PR | ● | ○ | ● 决定 3、8 |
| 检查没过，自己看日志改好再推 | ● 自动修复 | ○ | ● 决定 10 |
| 有人评论，自己接着改 | ● | ○ | ● 决定 9 |
| PR 有冲突自己解 | ◐ 要你开口；自动解的 [PR Steward](https://code.claude.com/docs/en/pr-steward) 只给团队版和企业版 | ○ | ● 决定 9 |
| 几个 PR 按顺序合，合起来不坏 | ◐ 靠 GitHub 的合并队列，个人账号的仓库没有 | ○ | ● 决定 9 |
| 检查过了自动合 | ● 你打开“Merge when ready” | ○ | ● 决定 11 |
| 新项目自己写好 GitHub Actions 检查 | – | ○ | ● 决定 10 |
| 一页看清哪条在做、在等你、在合并 | ● Overview | ◐ 有任务列表 | ● 决定 12 |

再对照几家编程代理（● 有，◐ 有一部分，○ 没有，– 没在官方文档里核实到）：

| 体验 | [Claude Code](https://code.claude.com/docs/en/claude-code-on-the-web) | [Codex](https://learn.chatgpt.com/docs/cloud) | [Cursor](https://cursor.com/docs/cloud-agent) | [Devin](https://docs.devin.ai/work-with-devin/browser-previews) | Himawari 现在 | 本方案后 |
| --- | --- | --- | --- | --- | --- | --- |
| 读写改代码、跑命令 | ● | ● | ● | ● | ● 用 Pi | ● |
| 联网、装依赖 | ● | ● | ● | ● | ○ | ● 决定 3 |
| 每个项目固定的工作区，装好的下次还在 | ● | ● | ● | ● | ◐ 文件在，程序不在 | ● 决定 3 |
| 拉现有仓库、分支、提交、开 PR | ● | ● | ● | ● | ○ | ● 决定 8 |
| PR 的检查没过、有人评论，自己接着改 | ● | ◐ 要你点“Fix” | ● | ● | ○ | ● 决定 9、10 |
| 读项目里的规矩（AGENTS.md 一类） | ● | ● | ● | ● | ○ 关掉了 | ● 决定 4 |
| 先出计划、定怎么算做完 | ● | ● | ● | ● | ◐ 只有待办 | ● 决定 2 |
| 连着做几小时 | ● | ● | ● | ● | ◐ 5 分钟一断 | ● 决定 4 |
| 跑测试，没过自己修 | ● | ● | ● | ● | ◐ 能跑，装不了测试工具 | ● 决定 6 |
| 自己开浏览器试做好的程序，留截图 | ● | ● | ● | ● 带录屏 | ○ | ● 决定 6 |
| 另一双眼睛验收 | ● `/goal` | ● 代码复查 | ● 代码复查 | ● 代码复查 | ○ | ● 决定 6 |
| 打开跑着的程序 | ● | ● 预览链接 | ● 远程桌面 | ● 预览链接 | ○ | ● 决定 7 |
| 看改动、点某一行提意见 | ● | ● | ● | ● | ◐ 只能看单个文件 | ● 决定 12 |
| 看代码文件、实时输出 | ● | ● | ● | ● | ◐ 只有步骤 | ● 决定 12 |
| 做的时候插话、叫停 | ● | ● | ● | ● | ● | ● |
| 退回以前的版本 | ● | ● | ● | – | ◐ 一个个文件撤 | ● 决定 8 |
| 几个项目同时做 | ● | ● | ● | ● | ◐ 共用一个文件夹 | ● 决定 1 |
| 密钥不给模型看 | ● 出口替换 | ● 出口替换 | ● 出口替换 | – | ◐ 网页登录有 | ● 决定 13 |
| 你自己敲终端、手改代码 | ● 桌面版 | ● | ● | ● | ○ | ○ 见[后果](#consequences) |

Anthropic 自己做长任务的经验：代理爱夸自己做得好，要另设一个验收的，“像真人用户那样”用浏览器测（<https://www.anthropic.com/engineering/harness-design-long-running-apps>、<https://anthropic.com/engineering/effective-harnesses-for-long-running-agents>）。Replit 开工前先和你定做法、完成标准和预算（<https://docs.replit.com/features/chats-and-routines/missions>）。

**根因还是表面。** 根因有两层。一是缺外面这一圈：不能联网、程序留不住、碰不到你的仓库、没人验收、你打不开。二是我们只拿 Pi 当零件：嵌在服务里，关掉了它的扩展、技能和项目说明文件（前提 3），它作为编程代理的大半本事没用上。只改提示词叫它“做完整一点”是表面修补。

**哪些直接用，哪些才自己写。** Andy 12-22 06:18 JST：“既然 pi 已经是一款很棒的 ai coding agent 那我不应该重新设计一切，而是站在路人的肩膀上来做”。逐项对过：

| 要什么 | 直接用现成的 | Himawari 只写 |
| --- | --- | --- |
| 读写改代码、跑命令、记项目规矩、技能、长对话压缩、接着做 | 官方 Pi，原样装 | 无 |
| 派活、插话、叫停、看进度和花费 | Pi 官方的远程接口 | 接到手机上 |
| 提交、开 PR、修没过的检查、处理评论、解冲突 | git、GitHub 官方命令行 `gh`、Pi 社区扩展 [pi-pr](https://pi.dev/packages/@henryqw/pi-pr) | 收 GitHub 通知叫醒它 |
| 跑检查 | GitHub Actions | 无 |
| 开浏览器试做好的程序 | 微软的 [Playwright MCP](https://github.com/microsoft/playwright-mcp) | 验收的规矩和证据 |
| 隔开、能上网的电脑 | 现有的 gVisor 电脑和出网代理 | 每条线一台、休眠、换钥匙 |
| 几个 PR 排队合 | pi-pr 的“只合刚查过的那一版” | 排先后 |
| 手机上看、审、打开 | 没有现成的 | 全部自己写 |

<a id="facts"></a>

## 现在卡在哪

| 做一个完整项目要能 | 现在 | 是谁的限制 |
| --- | --- | --- |
| 装依赖、拉代码 | 电脑不能联网 | 我们 |
| 让程序一直跑着 | 每轮一台临时电脑，轮完就关 | 我们 |
| 连着做几小时 | 每轮 5 分钟，到点掐断再接着做 | 我们 |
| 用 Pi 社区现成的扩展和技能 | 全关掉了 | 我们 |
| 记住项目的规矩 | 关掉了 Pi 自动读 AGENTS.md | 我们 |
| 拉你的仓库、开 PR、退回旧版本 | 读写工具不许碰 `.git`，联网也不通 | 我们 |
| 几件事同时改同一个项目 | 子任务共用一个文件夹，会互相改坏 | 我们 |
| 知道 PR 的检查没过、有冲突 | GitHub 那边出什么事，Himawari 收不到 | 我们 |
| 自己打开程序试一遍 | 浏览器在另一台电脑上，连不过来 | 我们 |
| 有人判断真的做完了 | 自己说做完就算 | Pi 和我们都没有 |
| 你在手机上打开 | 只能打开单个网页文件 | Pi 和我们都没有 |

生产上 11-21 到 12-21：跑命令 82 次、写文件 16 次、改文件 4 次；你那台电脑的工作目录一共 5 MB。没有做成过一个多文件的项目。

<a id="premises"></a>

## 前提

1. 用的是 Pi 1.5.0：`packages/runtime-pi/package.json` 第 11 行。读、写、改、跑命令、找文件等 7 个工具都由 Pi 的工具定义生成（`packages/runtime-pi/src/governed-coding-tools.ts` 开头的导入），代理循环由 `createAgentSession` 建（`packages/runtime-pi/src/pi-runtime-adapter.ts`）。
2. Pi 自己写明不带子代理和计划模式：“skips features like sub-agents and plan mode”（Pi 1.5.0 包里的 README）。子任务和计划是 Himawari 自己的（[ADR 0320](0320-subthreads-form-a-task-tree-that-stops-together.md)），继续用。
3. Pi 的扩展、技能、提示模板和项目说明文件都被我们关掉：`packages/runtime-pi/src/pi-runtime-adapter.ts` 第 1809 到 1813 行 `noExtensions: true`、`noSkills: true`、`noPromptTemplates: true`、`noContextFiles: true`。
4. Pi 官方推荐把整个 Pi 装进隔离环境：“Entirely inside a container, virtual machine, or sandbox … This is usually the strongest practical option”；只把工具放进去“is a narrower form of isolation”（Pi 1.5.0 包里的安全说明）。模型的真钥匙不用进去：“Provider credentials remain on the host and are substituted by the proxy”（同包的隔离说明）。Claude Code 云端也是这样，代理本身跑在那台机器里：“each time Claude Code starts in the session's VM”（<https://code.claude.com/docs/en/cloud-environments>）。
5. 编程电脑不能联网：`apps/agent-service/src/production-computer-tools.ts` 每次调用都传 `allowedDomains: []`；命令能自动放行，也以离线为条件（`apps/agent-service/src/workspace-auto-authorization.ts` 的 `bashIsOffline`）。
6. 出网代理已经能按调用放行公网、拒绝内网地址，公开浏览器在用（[ADR 0350](0350-the-signed-out-browser-asks-only-before-actions-with-consequences.md) 决定 3）；电脑管理现在只许浏览器电脑用“所有公网网站”（`packages/runtime-sandbox/src/user-computer/manager.ts` 的 `validate`）。
7. 每轮一台草稿电脑，轮结束就关：[ADR 0338](0338-himawari-asks-before-touching-your-files-it-was-not-asked-to.md) 决定 1、`packages/runtime-sandbox/src/user-computer/drafts.ts`。
8. 每台电脑 2 核（写方案时是 1 核，2026-12-22 改成 2 核，处理器不够分时让 Himawari 服务先用）、2 GB 内存、10 GB 磁盘：`scripts/operations/computers/settings.json`。生产机可用内存约 20 GB、磁盘剩 96 GB（运维运行 50890494769 等）。
9. 单轮上限 5 分钟：[scripts/delivery-mode/packet-template/maintenance/production-shape-config-template.json](https://github.com/sixianli/himawari-agent/blob/df23db950a/scripts/delivery-mode/packet-template/maintenance/production-shape-config-template.json) 第 129 行 `"runMs": 300000`。生产当前值没有直接读回（未核实）。
10. “走到下一步之前停、下次接着走”已经有了：[ADR 0351](0351-deploys-hand-over-to-the-new-version-without-the-app-noticing.md) 上线交接用的 `pauseForHandover`。
11. 一棵任务树默认上限 1 美元：[ADR 0320](0320-subthreads-form-a-task-tree-that-stops-together.md) 决定 6。生产上一次模型调用记账约 0.02 到 0.36 美元（运维运行 50436362179），1 美元只够几次到几十次调用。Anthropic 公布的例子：一个代理单做 20 分钟 9 美元，带验收做 6 小时 200 美元。
12. 单独的预览地址还在：`himawari-files.siyi.win` 仍指向生产机，现在回 403（2026-12-22 实测）。
13. 密钥“电脑里只放替身、出口处换成真的”这条做法来自 [ADR 0288](0288-passwords-and-keys-live-in-a-vault-the-phone-unlocks.md) 决定 5；给你自己的 API key 用的那一份没做（Andy 2026-12-28 定），GitHub 凭据这一份由本 ADR 自己做。
14. 从主机连进 gVisor 容器里的端口能不能通：未核实，上线顺序第 1 步先试。
15. GitHub 已经是登记好的连接，用的是 Andy 自己建的 GitHub App（`scripts/delivery-mode/instances/andy-production.json` 第 64 行起，[ADR 0311](0311-connecting-apps-through-remote-mcp.md)）。这个 App 现在有哪些权限：未核实，上线顺序第 6 步先读；缺的要 Andy 在 GitHub 上点一次批准。
16. GitHub App 能发只管一个仓库、一小时过期的凭据：“use the repositories or repository_ids body parameters to specify individual repositories”，“Installation tokens expire one hour”（<https://docs.github.com/en/rest/apps/apps>）。
17. 主分支变了导致 PR 冲突，GitHub 不会通知：“GitHub does not emit a webhook when the base branch advances and creates a merge conflict”（<https://code.claude.com/docs/en/claude-code-on-the-web>）。所以 Himawari 要自己查。
18. GitHub 自带的合并队列，个人账号的仓库用不了：“available in any public repository owned by an organization, or in private repositories owned by organizations using GitHub Enterprise Cloud”（<https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue>）。分支保护和自动合并，免费账号的私有仓库也没有（<https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/incorporating-changes-from-a-pull-request/automatically-merging-a-pull-request>）。
19. GitHub Actions 的标准机器对公开仓库免费；私有仓库每月有免费额度，免费账号是 12 美元，Linux 每分钟 0.006 美元，苹果机器每分钟 0.062 美元（<https://docs.github.com/en/billing/concepts/product-billing/github-actions>、<https://docs.github.com/en/billing/reference/actions-runner-pricing>）。账号绑了付款方式又没设上限时，超出会扣钱。
20. 这个仓库自己的教训：PR 苹果检查的机器时间有 45% 花在“只合了一下主分支、代码没变”的重跑上，把机器排满（[PR 1444](https://github.com/sixianli/himawari-agent/pull/1444)）。
21. 子任务树、一起停、共用预算已经有了：[ADR 0320](0320-subthreads-form-a-task-tree-that-stops-together.md)。后台做长活和验收的公用办法在另一份方案里（ADR 0369，[PR 1507](https://github.com/sixianli/himawari-agent/pull/1507)，还没同意）。
22. Pi 的远程接口能派活、插话、叫停、读花费、断线后补读：官方 RPC 说明里的 prompt、steer、abort、get_session_stats、get_entries。2026-12-22 在云端容器里用 1.5.0 实测：能启动、能回状态、能跑命令，空着时占内存约 110 MB。没有接模型实测。
23. 现成扩展的情况（2026-12-22 查 npm，读了说明，没有实际用过）：pi-pr 12.0.0，MIT 许可，近一个月下载约 3,500 次，要求 Pi 1.9.0 以上；说明里写它能修 GitHub Actions、解冲突、更新分支、只合刚查过的那一版，没有界面也能跑。备选 [pi-merge-ready](https://pi.dev/packages/@robhowley/pi-merge-ready) 2.2.0，MIT，约 1,300 次。都是个人维护。Pi 最新版是 1.10.0。
24. 三种做法真试过了（2026-12-23，`claude-sonnet-5-6`，测试仓库里各造三道题：检查没过、和主分支冲突、一条要改的评论）。九题全过，每题都查了检查变绿、按要求改对、测试没删没跳、没自己合并、没碰主分支；每题只跑了一次。三题合计：只用 Pi 加 `gh` 花 0.19 美元、20 轮；pi-merge-ready 花 0.26 美元、24 轮；pi-pr 花 0.44 美元、47 轮，而且解冲突时是改写自己分支的历史再强推，决定 9 写的是把主分支合进来。所以用 Pi 加 `gh`，不装扩展。来源：[`project-pr-tools-trial`](https://github.com/sixianli/himawari-agent/blob/8392f0d5ab07d78131fdda46bb54eea992b12f0c/.github/workflows/project-pr-tools-trial.yml)（试完已删，链接是当时的版本） 的运行 51175908691、51178052627、51183926152，合计 0.88 美元。

生产用量来自运维 `tool-context` 运行 50890494769（2026-12-21）和 `computers` 运行 50502941249（2026-12-19）。

**这几处已由 [ADR 0414](0414-one-coordinator-runs-a-whole-project-until-the-final-check.md) 改掉，以那边为准：** 决定 2 整条，“开工前只问你一次”改成你交代完就开工，不出单子等你点，你开口要改就直接改；决定 8 里“第一次往你已有的仓库推时问你一次”，改成你点名要改这个仓库就算同意；决定 11 的谁点合并，改成全过就自己合，会上线的或者还有别人在用的一段问一次；决定 14 的每单一个上限，改成你只定一次、每个项目都照它；决定 9 里“主对话派活”，改成每个项目的统筹派，“两边要的东西正好相反时才问你”，改成统筹照你后说的那句定；决定 12 的项目页，改成顶上一行点开的计划，点进一条线是一段对话；决定 15 里“和现在一样只有主对话”，改成在项目对话里也能说。下面保留你同意时的原文。

<a id="decision"></a>

## 决定

1. **项目是一件单独的东西，从零做和改现有仓库是同一套。** 每个项目有自己的仓库、验收清单、花费上限和电脑，几个项目能同时做，一个项目里也能几件事同时做。要不要开项目由模型判断；单个文件、小脚本照现在的办法直接做。
2. **开工前只问你一次。** 新项目或大改动，聊天里出一张开工单：做什么、怎么算做完（一条条能验的）、放哪个 GitHub 仓库、检查全过后要不要自动合、最多花多少。你点“开工”后中间不再一步一问。项目里的小改（“字放大点”“修这个 bug”）不再出单，直接做。之后要改验收清单或提高上限，才再问。
3. **每条线一台自己的电脑，能上公网，里面没有你的私人东西。**
   - 能装依赖、拉代码、查文档；内网和生产机地址一律连不到。
   - 里面没有你的文件、记忆、登录和密码，也连不到你平时那台电脑和浏览器电脑。所以装依赖、跑命令不用一条条问你；花钱、发东西给别人、删外部数据仍然先问，和平时同一条规则。
   - 你为这个项目发的附件会放进去；要用你别的文件，先问你。
   - 新开一条线，从项目里装好依赖的那一份起步，不用每次重装；几条线互相看不到对方没做完的文件。
   - 装好的东西和跑着的程序留到下一轮；没人用就休眠，要用时自动开；这条线合完了，电脑就收掉。
   - 机器空着就让它多用，聊天一忙就让出来；能同时开几条线按机器当时的内存现算，不写死，开不下的排队。
   - 不走 ADR 0338 的草稿和逐个文件同意，改用分支和提交记录。你平时的文件仍照 ADR 0338。
4. **每台项目电脑里装一份完整的官方 Pi，原样用。**
   - 读写改代码、跑命令、读 AGENTS.md、技能、长对话压缩、接着上次做，都用它自带的，不改它的代码，也不在 Himawari 里重写。
   - Himawari 只当遥控：用 Pi 官方的远程接口派活、插话、叫停、看进度和花费，再显示到手机上。
   - Pi 在自己的电脑里一直做到完，不受 Himawari 一轮时限的影响；Himawari 换版本时它不停，连回来再补上漏看的过程。
   - 它只拿到开工单和这个项目，不带你和 Himawari 的聊天内容，因为这台电脑能上公网。
   - 在 Himawari 这边，一条线就是后台的一件活，进度、叫停、花费上限、交回结果都用现有任务树那一套，不另建。
   - 平时聊天里写个小脚本，照现在的办法。
5. **有现成的就不写。** PR、修检查、解冲突、处理评论，先用社区扩展；开浏览器用微软的 Playwright MCP；其余用 git 和 `gh`。
   - 用哪个扩展，先拿一个测试仓库真试再定：造一次检查没过、一次冲突、一条评论，比 pi-pr、pi-merge-ready 和“只用 Pi 加 `gh`”三种，选做得最稳的。
   - 扩展只装在项目电脑里，装之前读一遍代码，版本锁定；升级走 PR，过了同一套测试才换。
   - 哪个停更了或不合用，就换掉或退回“只用 Pi 加 `gh`”，别的部分不受影响。
6. **做的和验的分开。** 验收由另一个从头开始的来做，同一台电脑里另开一份 Pi：它只拿到开工单、改动和跑着的程序，不看写的那个怎么说。它跑项目自己的测试，再开浏览器像你一样点一遍，每条记过或没过，附截图或输出。规矩和别处的验收共用一套（ADR 0369 决定 7），程序守三条：
   - 只有验收的能记“过了”，没有这次验收产生的证据不收。
   - 结果只对当时那一版算数，代码改了要重验。
   - 没全过就不能说“做完了”，只能写“还差几条”，写明差什么。
7. **在 App 里直接打开跑着的程序。** 点“打开”就是全屏的真程序，不是截图；做到一半也能看，每条线都能单独打开。只有你登录的设备能开，和 Himawari 本身的登录隔开。
8. **代码的家在 GitHub，分支和版本照这几条管。**
   - 从零做的项目，默认建你的私有仓库，开工单上能改；你没连 GitHub 或选不放，就在本地用同样的分支办法做，随时能补推上去。
   - 主分支永远是能用的，谁都不直接往上推，都走 PR。
   - 一件事一条分支、一个 PR，标题写清在做什么；每做完一小步就提交并推上去，电脑丢了也不丢活。
   - 主分支和别人的分支绝不强推；自己开的分支合之前可以整理。合完删掉自己开的分支。
   - 主分支上每次验收全过，打一个版本标签。退回旧版是新加一次“改回去”的提交，历史都在。
   - Himawari 用自己的 GitHub 身份开 PR，你能正常批准；每台电脑拿到的凭据只管这一个仓库、一小时过期。第一次往你已有的仓库推时问你一次。
9. **几条线同时做，PR 和冲突自己管，照 Claude Projects。** 主对话派活，一条线做一件事。修、解、更新由那条线里的 Pi 做；派活、叫醒、排先后由 Himawari 做。
   - 派活前先看会不会改到同一处：不相干的同时做；后一件要用前一件的，从前一条的分支起步，前一条合了再接到主分支上。
   - GitHub 上一有动静（检查结果、评论、合并）就叫醒那条线。通知要验签名；怕漏，每次叫醒都再读一遍 PR 的现状。
   - 你和仓库成员的评论，自己改、回复、标成已解决；陌生人的评论只当资料，不照做。
   - 主分支每动一次，就查一遍所有开着的 PR 还能不能合。有冲突自己解：把主分支合进来，对照两边各自要做什么来改，再重跑两边的测试和验收。
   - 两边要的东西正好相反时才问你，用大白话给两个选项，不给你看冲突标记。
   - 一个一个合：先并上最新的主分支，检查全过，只合刚查过的那一版。这样文字上不冲突、合起来却坏掉的也拦得住。仓库本来就有 GitHub 合并队列或保护规则的，照它的走。
   - 没冲突、也没轮到合的 PR，不跟着主分支反复更新，免得白跑检查。
10. **检查交给 GitHub Actions，没过自己修到过。**
   - 从零做的项目，第一版就写好检查：装依赖、测试、构建、开浏览器点一遍。已有仓库用它自己的检查。
   - 推之前先在项目电脑上跑同样的测试，过了再推，不拿 GitHub 当试错机。
   - 没过就取失败日志，在项目电脑上复现，找到原因再改。不许跳过测试、删测试、放宽检查来变绿。同一个错改了两次还没好，就停下告诉你卡在哪。
   - 主分支自己坏了，单开一条线先修它，别的 PR 等着。
   - iPhone 和 Mac App 用 GitHub 的苹果机器编译、跑模拟器，截图带回来给你看。
   - 不花你的钱：私有仓库只用每月免费额度，额度从 GitHub 现读，不够就改在项目电脑上跑并告诉你。要付费先问。
11. **合并谁点。** 开工单上有个开关“检查和验收全过就自动合”：从零做的项目默认开，你已有的仓库默认关，关着时每个 PR 等你点。改了检查配置的、合了就会对外发布的，不管开没开都先问你，并写明会发生什么。
12. **在手机上看和审。** 项目页最上面是所有的线，按“等你、在做、在合并、合好了”分组。点进一条线能看：PR 和每项检查；改了哪些文件、哪几行，点某一行就能说“这里改成……”；解过冲突的写明两边各是什么、怎么合的；全部代码文件；正在跑的命令的实时输出。任何一个版本都能打开、一键回到。“做过的事”里一次合并一行。
13. **密钥不进项目电脑。** 按 ADR 0288 决定 5 做：电脑里只有替身，出口处才换成真的，只发给你批准的网站，模型看不到。GitHub 的凭据、Pi 用的模型钥匙都走这条；Pi 用哪个模型，跟你在 Himawari 里选的一样。
14. **花到上限就停下问你。** 模型请求都从出口过，在那里记账，到上限就不放行，不靠 Pi 自觉。开工单上的上限取代 1 美元的默认值，几条线合着算，由模型按清单大小估，做过的项目多了就按真实花费估。到上限出卡片：做到哪、还差什么，加钱还是停在这里。
15. **入口。** 聊天里交代、改、收结果，和现在一样只有主对话。Himawari 页“照片和文件”下面加一行“项目”，列出做过的全部项目；没有项目时不显示这一行。
16. **不在生产机上对陌生人公开。** 要给别人用，从 GitHub 发布到托管网站；也能下载整个项目。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | 从零做：`test/integration/project-github.test.ts`「新建私有仓库，检查跑完才验收，验收里自动带上“没有靠删测试变绿”，都过了自动合进主分支、打上版本标签、删掉自己的分支」；改现有的仓库：`test/integration/project-merge-rules.test.ts`「用户关掉自动合以后每个都等他点；GitHub 不让合就把原话交给用户；仓库有合并队列就照它排」；几件事同时做：`test/integration/project-merging.test.ts`「反向：两个 PR 各自检查都过、合起来会坏的，拦在主分支外面，叫后一个修好再合；主分支每一次都是好的」 | |
| 2 | 已做 | 开工单只问一次、小改不再出单、放哪个 GitHub 仓库、要不要自动合都做了（`test/integration/project-acceptance.test.ts`、`test/integration/project-merge-rules.test.ts`）。聊天里的卡：`clients/apple/App/UITests/ChatOptionsTests.swift`「testAProjectHasOneCardUnderItsLatestAnswerThatSaysHowFarItReallyIs」 | |
| 3 | 已做 | `packages/runtime-sandbox/test/project-computer.unit.test.ts`「项目电脑不能和浏览器、草稿、程序目录混用，也不能只放行几个网站、换掉出口的证书；没配置就直接拒绝」；`packages/runtime-sandbox/test/project-computer.unit.test.ts`「不同的人、项目、线各不相同，也不和平时的电脑重名」；`packages/runtime-sandbox/test/project-computer-host.unit.test.ts`「开着的那台用原来的出口位置和口令接着能问模型；没开过的线照实说没有；磁盘不够时说清是等磁盘」 | |
| 4 | 已做 | `test/integration/project-pi-remote.test.ts`「派活：Pi 自己跑命令、写文件、答完，过程一步步报回来；同一条线接着上一次的会话」 | |
| 5 | 已做 | 用官方 Pi 加 `gh`、不装扩展（前提 24）。开 PR、修检查：`test/integration/project-github.test.ts`「检查没过：把没过的几项打回去修，修好了才验收」；解冲突：`test/integration/project-merging.test.ts`「两件事改到同一处、两边都能留：自己解开，两边的要求一起重新验收，线的页上写两边各要什么、怎么合的」 | |
| 6 | 已做 | `test/integration/project-acceptance.test.ts`「交代完就开工，不弹卡让他再点；做完由另一个从头开始的代理验，全过了存成第 1 版」；`test/integration/project-acceptance.test.ts`「反向：故意留一个坏功能，做的人说做好了也验得出来，打回去改好、换一个代理重新验过才算」；`test/integration/project-acceptance.test.ts`「反向：同一条改了两次还没过，就停下说还差哪一条，不说做完，也不存成一版」；`test/integration/project-acceptance.test.ts`「反向：说“过了”却没有证据，不收；一直拿不出证据就算没验到，不存成一版」；`test/integration/project-acceptance.test.ts`「反向：验的人改了代码再说过了，这次的结果不算数」；`packages/persistence-sqlite/test/acceptance-checks.unit.test.ts`「[ADR-0366-D6][ADR-0369-D7] a piece of work only counts as done when someone else checked this version and showed evidence」 | |
| 7 | 已做 | 服务器这边能打开跑着的程序了（[PR 1715](https://github.com/sixianli/himawari-agent/pull/1715)，`test/integration/project-program.test.ts`「反向：没登录、过期、拿别的项目的票、用过一次的票、普通聊天、验收的线、不认识的线，都打不开」）。App 里的“打开”：`clients/apple/Tests/HimawariCoreTests/ProjectProgramTunnelTests.swift`「aPageRunningOnlyOnTheComputerOpensAtItsOwnLocalAddressAndCountsAsSecure」；`clients/apple/App/UITests/SettingsPagesTests.swift`「testAFinishedProjectOpensAndShowsItsProofAndAnUnfinishedOneSaysWhatIsMissing」 | |
| 8 | 已做 | `packages/runtime-sandbox/test/github-egress.unit.test.ts`「真的 git 拉私有仓库、推自己的分支都行，电脑里一直没有凭据；反向：主分支推不动」；`packages/runtime-sandbox/test/github-gate.unit.test.ts`「反向：主分支、别人的分支、标签、藏在后面的第二个分支都推不了，看不懂的也不放」；`test/integration/project-github.test.ts`「新建私有仓库，检查跑完才验收，验收里自动带上“没有靠删测试变绿”，都过了自动合进主分支、打上版本标签、删掉自己的分支」 | |
| 9 | 已做 | `test/integration/project-merging.test.ts`「反向：两个 PR 各自检查都过、合起来会坏的，拦在主分支外面，叫后一个修好再合；主分支每一次都是好的」；`test/integration/project-merging.test.ts`「反向：两边要的正好相反，停下来问用户，不自己挑；用户定了才接着合」；`test/integration/project-merge-rules.test.ts`「后一件要用前一件的：前一件验收过才开工、从它的分支起步，前一件没合它也不合；没开始的能去掉」；`test/integration/project-merge-rules.test.ts`「主分支自己坏了：单开一条线先修，别的等它；修好了接着合，不重复开」 | |
| 10 | 没做 | `test/integration/project-github.test.ts`「检查没过：把没过的几项打回去修，修好了才验收」；`test/integration/project-github.test.ts`「反向：同一项检查改了两次还没过就停下，说清卡在哪，不验收、不存成新的一版」；`test/integration/project-github.test.ts`「GitHub 没给检查分到机器（免费额度用完）：不当成代码错，在项目电脑上跑同样的检查，验收多一条，照实告诉用户」；`test/integration/project-github.test.ts`「反向：靠删测试变绿的，检查虽然绿了，验收不过、不算做完」。差：iPhone 和 Mac App 用 GitHub 的苹果机器编译、截图带回来。代码写好了还没提 PR，排在 [PR 1911](https://github.com/sixianli/himawari-agent/pull/1911) 后面；Andy 2026-12-28 起按清单挑着做，这件还没挑到 | 2027-01-31 |
| 11 | 已做 | 自动合的开关、先问哪几种都做了：`test/integration/project-merge-rules.test.ts`「开着自动合也先问：放松了检查的、合了会对外发布的；在聊天里和在 App 里都能点合并」；`test/integration/project-merge-rules.test.ts`「用户关掉自动合以后每个都等他点；GitHub 不让合就把原话交给用户；仓库有合并队列就照它排」。App 里的合并按钮：`clients/apple/App/UITests/SettingsPagesTests.swift`「testSeveralJobsAreGroupedByWhoTheyWaitForAndOnlyAReadyOneCanBeMerged」 | |
| 12 | 已做 | “做过的事”里一次合并一行做了：`apps/agent-service/test/action-entry-project-merge.unit.test.ts`「用户点了合并的写用户点了，开着自动合并的写自动合并，不互相冒充」。App 里：`clients/apple/App/UITests/SettingsPagesTests.swift`「testSeveralJobsAreGroupedByWhoTheyWaitForAndOnlyAReadyOneCanBeMerged」；`clients/apple/App/UITests/SettingsPagesTests.swift`「testTappingAChangedLineAsksWhatItShouldBecomeAndSendsOnlyOnceThereAreWords」；`test/integration/project-program.test.ts`「打开以前的版本：看到的是那一版的程序，现在的代码不动；再打开现在的，又是现在的」 | |
| 13 | 已做 | `packages/runtime-sandbox/test/github-egress.unit.test.ts`「真的 git 拉私有仓库、推自己的分支都行，电脑里一直没有凭据；反向：主分支推不动」；`packages/platform-node/test/github-app.unit.test.ts`「换到的凭据只管点名的那一个仓库和要的权限，快过期才重换」；模型的钥匙不进电脑：`apps/agent-service/test/production-project-model-relay.unit.test.ts`「Messages 接口：真钥匙只在往外发时换上，流里的用量记成一笔」 | |
| 14 | 没做 | 开工单上填上限、加钱要再问（`project_manage` 的 `budget`）、到上限拦住并告诉主对话（`project-lines.test.ts`）都做了。差：到上限自动出“加钱还是停在这里”的卡片。代码写好了还没提 PR，排在 [PR 1911](https://github.com/sixianli/himawari-agent/pull/1911) 后面；Andy 2026-12-28 起按清单挑着做，这件还没挑到 | 2027-01-31 |
| 15 | 已做 | `clients/apple/App/UITests/SettingsPagesTests.swift`「testTheProjectsEntryIsOnTheHimawariPageOnlyWhenThereIsAProject」 | |
| 16 | 没做 | 不对陌生人公开已经做了：`test/integration/project-program.test.ts`「反向：没登录、过期、拿别的项目的票、用过一次的票、普通聊天、验收的线、不认识的线，都打不开」。差：App 里下载整个项目。代码写好了还没提 PR，排在 [PR 1911](https://github.com/sixianli/himawari-agent/pull/1911) 后面；Andy 2026-12-28 起按清单挑着做，这件还没挑到 | 2027-01-31 |

<a id="delivery-order"></a>

## 上线顺序

每步一个 PR，各带会拦下错误的测试。

1. 项目电脑加官方 Pi：联网、每条线一台、长期跑着的程序、休眠和自动开。先试三样：前提 14；模型请求经出口换钥匙和记账；决定 5 的三种扩展真试，最多花 5 美元。真 gVisor 上测：能装依赖；程序跨轮还在；连不到内网、你的电脑、浏览器电脑和别的线；电脑里翻不出真钥匙；聊天忙时让出处理器。
2. 遥控：派活、插话、叫停、看过程、到上限拦住、Himawari 换版本后连回来。反向测试：叫停以后不再有动作；换版本时正在做的不断。
3. 开工单、验收、版本。反向测试：故意留一个坏功能，必须验出来；没有证据的“过了”必须被拒收。
4. 在 App 里打开。反向测试：没登录、过期、别的项目的票都打不开。
5. App 的卡片、项目页、看改动和提意见、入口，照原型做。
6. GitHub：身份和凭据、推分支、开 PR、收通知、检查没过自己修。先读前提 15 的权限。反向测试：假冒签名的通知、陌生人的评论不起作用；拿着这个仓库的凭据碰不到别的仓库；想靠删测试变绿必须被拦。
7. 几条线同时做、解冲突、排队合并、自动合并的开关。反向测试：两个 PR 各自检查都过、合起来会坏的，必须拦在主分支外面；两边要求相反的，必须问你，不许自己挑一个。

**整体验收：** 在生产上真做，对着真的 GitHub 仓库。

- 从一句话做到你能打开：带数据的网页、多页网站、处理数据的命令行工具各一个。
- 从你的一个真实仓库改一个 bug，做到 PR 检查全绿。
- 一次派三件事，其中两件改同一个文件：三个 PR 都合进去，两边的功能都在，主分支的检查一直是绿的。
- 故意弄坏一项检查：自己看日志修好。
- 反向两件：“写个排序函数”不开项目；故意给做不到的要求，要写明没做到，不能说做完。

<a id="options"></a>

## 放弃的做法

- **在现在这台电脑上直接开网。** 那里有你的文件，网页或依赖包里夹带的指令能把文件传走；分开以后，里面没有东西可偷。
- **只放行一张常用下载站名单。** Claude Code 和 Codex 有这一档。名单要一直维护，漏一个就装不上、又来问你；项目电脑里没有私人东西，名单挡住的主要是干活。
- **Pi 留在 Himawari 服务里，只把工具放进项目电脑。** 本方案上一版就是这样，现在改掉。Pi 官方说这种隔离更窄（前提 4）；社区扩展要直接碰文件、git 和 `gh`，用不了；还得自己补换轮、读说明文件、解冲突这些 Pi 那边已经有的东西。
- **另接 Claude Code、Codex 或自己再写一个编程代理。** Pi 已经够用，用的还是你选的模型。
- **自己写修检查、解冲突、更新分支的程序。** pi-pr 已经有约一万行在做这件事，先用它。
- **让写代码的自己检查。** 就是现在的做法。
- **几条线共用一个文件夹。** 会互相改坏，测试也分不清是谁弄坏的；所以每条线一台电脑、一条分支。
- **只靠 GitHub 自带的合并队列和自动合并。** 你个人账号的私有仓库用不了（前提 18），所以排队合并由 Himawari 做。
- **主分支一动就把所有 PR 更新一遍。** 大多是白跑检查（前提 20）；只更新有冲突的和正要合的。
- **用你的 GitHub 身份开 PR。** 那样你没法批准自己的 PR，凭据也能碰到你所有仓库。
- **在生产机上直接公开给别人访问。** 等于让陌生人连到存着你全部数据的机器。

<a id="consequences"></a>

## 后果

- **iPhone 和 Mac App 能编译、能测、能看截图，但不能在 Himawari 里直接点着用。** 编译在 GitHub 的苹果机器上做；装到你手机上还要走 TestFlight（苹果的试用渠道）。私有仓库里苹果机器用额度约是 Linux 的 10 倍，免费额度大约够 190 分钟。
- **手机上不能自己敲终端、手改代码。** 你用说的改；要自己动手，推到 GitHub 后用电脑上的编辑器。
- 项目会花多得多的模型用量，所以开工单先写上限。
- 会有两份 Pi：Himawari 里嵌的那份管聊天，项目电脑里的那份管写代码，版本可以不一样，各自升级。
- 社区扩展是个人维护的，可能停更或改得很快。所以锁版本、关在项目电脑里、留好退路；许可证是 MIT，需要时能自己接着维护。
- 做项目的线也从空白开始，不带主对话，因为那台电脑能上公网。这一点由本 ADR 决定 4 定，ADR 0369 的后果里指到这里。
- 项目文件没有进每小时备份（和你 12-17 定的“电脑工作目录不备份”一样），但代码随时推到 GitHub，丢的只会是装好的依赖；选了不放 GitHub 的项目没有这份保底。
- 你要在 GitHub 上做一次：另建一个只给写项目用的 GitHub App，开读写代码、PR、检查和建仓库的权限，并选它能碰哪些仓库。我会准备好直达链接。不给聊天用的那个 App 加权限，这样聊天那边拿到的凭据碰不到代码。
- 项目电脑能把项目里的内容发到公网。你往项目里放私人资料时，这份资料就有这个风险，所以放你别的文件要先问。
- 多一种电脑、一条打开程序的通道、一个收 GitHub 通知的入口、一张项目表要维护；旧的“一个文件一张卡”继续用于单个文件。

[↑ 回到阅读导航](#contents)
