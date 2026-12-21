---
status: active
document_type: adr
decision_status: proposed
implementation: not_started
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

- [要你定什么](#ask)
- [两个问题的回答](#answers)
- [现在卡在哪](#facts)
- [前提](#premises)
- [决定](#decision)
- [上线顺序](#delivery-order)
- [放弃的做法](#options)
- [后果](#consequences)

<a id="ask"></a>

## 要你定什么

**同不同意照 Claude Projects 的样子给 Himawari 加上完整的写代码能力：几件事各开一条分支同时做，GitHub 上的 PR、检查、冲突都自己处理，你在手机上审和打开。**

```mermaid
flowchart TB
  A["你在聊天里说要做什么"] --> B["开工单<br/>做什么、怎么算做完、放哪个仓库、最多花多少"]
  B -->|"你点一次：开工"| C["主对话拆成几条线，同时做"]
  C --> L1["线 1：自己的电脑、分支、PR"]
  C --> L2["线 2：自己的电脑、分支、PR"]
  C --> L3["线 3：自己的电脑、分支、PR"]
  L1 & L2 & L3 --> D["GitHub Actions 跑检查<br/>另一个 Himawari 验收"]
  D -->|"没过：看日志、自己改"| C
  D -->|"全过"| E["排队一个一个合进主分支<br/>有冲突自己解，解完重跑检查"]
  E --> F["主分支永远能用<br/>你在手机上打开、看改动、提意见"]
  E -->|"两边要的正好相反"| G["才问你一句"]
```

点了“开工”以后，中间不再一步一问；你随时能插话、叫停。

可点原型：[Himawari 写代码做项目](https://claude.ai/artifact/5ss6NMCaKD2e3xCE2g6tJf)

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做，用户看到什么。** Andy 12-22 05:43 JST 定的标准：“必须具备完整的软件编码体验，对标主流的 ai coding agent”；05:56 JST 又加：“必须要能结合 github并且配合 github 做好代码版本和分支管理，以及自动处理好多分支的 pr 和冲突解决，同时要利用好 GitHub actions 完成 ci。对标现在的 Claude Projects”。

先对照 [Claude Projects](https://code.claude.com/docs/en/claude-projects)：

| GitHub 上的事 | Claude Projects | Himawari 现在 | 本方案后 |
| --- | --- | --- | --- |
| 一个对话派出几条线同时做 | ● | ◐ 有子任务，共用一个文件夹 | ● 决定 8 |
| 每条线自己的电脑、分支、PR | ● | ○ | ● 决定 3、7 |
| 检查没过，自己看日志改好再推 | ● 自动修复 | ○ | ● 决定 9 |
| 有人评论，自己接着改 | ● | ○ | ● 决定 8 |
| PR 有冲突自己解 | ◐ 要你开口；自动解的 [PR Steward](https://code.claude.com/docs/en/pr-steward) 只给团队版和企业版 | ○ | ● 决定 8 |
| 几个 PR 按顺序合，合起来不坏 | ◐ 靠 GitHub 的合并队列，个人账号的仓库没有 | ○ | ● 决定 8 |
| 检查过了自动合 | ● 你打开“Merge when ready” | ○ | ● 决定 10 |
| 新项目自己写好 GitHub Actions 检查 | – | ○ | ● 决定 9 |
| 一页看清哪条在做、在等你、在合并 | ● Overview | ◐ 有任务列表 | ● 决定 11 |

再对照几家编程代理（● 有，◐ 有一部分，○ 没有，– 没在官方文档里核实到）：

| 体验 | [Claude Code](https://code.claude.com/docs/en/claude-code-on-the-web) | [Codex](https://learn.chatgpt.com/docs/cloud) | [Cursor](https://cursor.com/docs/cloud-agent) | [Devin](https://docs.devin.ai/work-with-devin/browser-previews) | Himawari 现在 | 本方案后 |
| --- | --- | --- | --- | --- | --- | --- |
| 读写改代码、跑命令 | ● | ● | ● | ● | ● 用 Pi | ● |
| 联网、装依赖 | ● | ● | ● | ● | ○ | ● 决定 3 |
| 每个项目固定的工作区，装好的下次还在 | ● | ● | ● | ● | ◐ 文件在，程序不在 | ● 决定 3 |
| 拉现有仓库、分支、提交、开 PR | ● | ● | ● | ● | ○ | ● 决定 7 |
| PR 的检查没过、有人评论，自己接着改 | ● | ◐ 要你点“Fix” | ● | ● | ○ | ● 决定 8、9 |
| 读项目里的规矩（AGENTS.md 一类） | ● | ● | ● | ● | ○ 关掉了 | ● 决定 4 |
| 先出计划、定怎么算做完 | ● | ● | ● | ● | ◐ 只有待办 | ● 决定 2 |
| 连着做几小时 | ● | ● | ● | ● | ◐ 5 分钟一断 | ● 决定 4 |
| 跑测试，没过自己修 | ● | ● | ● | ● | ◐ 能跑，装不了测试工具 | ● 决定 5 |
| 自己开浏览器试做好的程序，留截图 | ● | ● | ● | ● 带录屏 | ○ | ● 决定 5 |
| 另一双眼睛验收 | ● `/goal` | ● 代码复查 | ● 代码复查 | ● 代码复查 | ○ | ● 决定 5 |
| 打开跑着的程序 | ● | ● 预览链接 | ● 远程桌面 | ● 预览链接 | ○ | ● 决定 6 |
| 看改动、点某一行提意见 | ● | ● | ● | ● | ◐ 只能看单个文件 | ● 决定 11 |
| 看代码文件、实时输出 | ● | ● | ● | ● | ◐ 只有步骤 | ● 决定 11 |
| 做的时候插话、叫停 | ● | ● | ● | ● | ● | ● |
| 退回以前的版本 | ● | ● | ● | – | ◐ 一个个文件撤 | ● 决定 7 |
| 几个项目同时做 | ● | ● | ● | ● | ◐ 共用一个文件夹 | ● 决定 1 |
| 密钥不给模型看 | ● 出口替换 | ● 出口替换 | ● 出口替换 | – | ◐ 网页登录有 | ● 决定 12 |
| 你自己敲终端、手改代码 | ● 桌面版 | ● | ● | ● | ○ | ○ 见[后果](#consequences) |

Anthropic 自己做长任务的经验：代理爱夸自己做得好，要另设一个验收的，“像真人用户那样”用浏览器测（<https://www.anthropic.com/engineering/harness-design-long-running-apps>、<https://anthropic.com/engineering/effective-harnesses-for-long-running-agents>）。Replit 开工前先和你定做法、完成标准和预算（<https://docs.replit.com/features/chats-and-routines/missions>）。

**根因还是表面。** 根因不在 Pi。Himawari 用的就是 Pi 的代理循环和 7 个编程工具（前提 1），缺的是外面这一圈：不能联网、程序留不住、碰不到你的仓库、没人验收、你打不开。只改提示词叫它“做完整一点”是表面修补，这几样照样没有。

<a id="facts"></a>

## 现在卡在哪

| 做一个完整项目要能 | 现在 | 是谁的限制 |
| --- | --- | --- |
| 装依赖、拉代码 | 电脑不能联网 | 我们 |
| 让程序一直跑着 | 每轮一台临时电脑，轮完就关 | 我们 |
| 连着做几小时 | 每轮 5 分钟，到点掐断再接着做 | 我们 |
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
3. Pi 的说明文件被关掉：`packages/runtime-pi/src/pi-runtime-adapter.ts` 第 1813 行 `noContextFiles: true`。Pi 留了官方接法，能把别处的说明文件交给它（资源加载器的 agentsFilesOverride 选项）。
4. Pi 有“结束前补一步”的官方事件：“it can append session entries and request one continuation”；Himawari 没用（[Pi 二次开发规范](../pi-development-guide.md)）。
5. 编程电脑不能联网：`apps/agent-service/src/production-computer-tools.ts` 每次调用都传 `allowedDomains: []`；命令能自动放行，也以离线为条件（`apps/agent-service/src/workspace-auto-authorization.ts` 的 `bashIsOffline`）。
6. 出网代理已经能按调用放行公网、拒绝内网地址，公开浏览器在用（[ADR 0350](0350-the-signed-out-browser-asks-only-before-actions-with-consequences.md) 决定 3）；电脑管理现在只许浏览器电脑用“所有公网网站”（`packages/runtime-sandbox/src/user-computer/manager.ts` 的 `validate`）。
7. 每轮一台草稿电脑，轮结束就关：[ADR 0338](0338-himawari-asks-before-touching-your-files-it-was-not-asked-to.md) 决定 1、`packages/runtime-sandbox/src/user-computer/drafts.ts`。
8. 每台电脑 1 核、2 GB 内存、10 GB 磁盘：`scripts/operations/computers/settings.json`。生产机可用内存约 20 GB、磁盘剩 96 GB（运维运行 50890494769 等）。
9. 单轮上限 5 分钟：`scripts/delivery-mode/packet-template/maintenance/production-shape-config-template.json` 第 129 行 `"runMs": 300000`。生产当前值没有直接读回（未核实）。
10. “走到下一步之前停、下次接着走”已经有了：[ADR 0351](0351-deploys-hand-over-to-the-new-version-without-the-app-noticing.md) 上线交接用的 `pauseForHandover`。
11. 一棵任务树默认上限 1 美元：[ADR 0320](0320-subthreads-form-a-task-tree-that-stops-together.md) 决定 6。生产上一次模型调用记账约 0.02 到 0.36 美元（运维运行 50436362179），1 美元只够几次到几十次调用。Anthropic 公布的例子：一个代理单做 20 分钟 9 美元，带验收做 6 小时 200 美元。
12. 单独的预览地址还在：`himawari-files.siyi.win` 仍指向生产机，现在回 403（2026-12-22 实测）。
13. 密钥“电脑里只放替身、出口处换成真的”已同意、还没做：[ADR 0288](0288-passwords-and-keys-live-in-a-vault-the-phone-unlocks.md) 决定 5。
14. 从主机连进 gVisor 容器里的端口能不能通：未核实，上线顺序第 1 步先试。
15. GitHub 已经是登记好的连接，用的是 Andy 自己建的 GitHub App（`scripts/delivery-mode/instances/andy-production.json` 第 64 行起，[ADR 0311](0311-connecting-apps-through-remote-mcp.md)）。这个 App 现在有哪些权限：未核实，上线顺序第 6 步先读；缺的要 Andy 在 GitHub 上点一次批准。
16. GitHub App 能发只管一个仓库、一小时过期的凭据：“use the repositories or repository_ids body parameters to specify individual repositories”，“Installation tokens expire one hour”（<https://docs.github.com/en/rest/apps/apps>）。
17. 主分支变了导致 PR 冲突，GitHub 不会通知：“GitHub does not emit a webhook when the base branch advances and creates a merge conflict”（<https://code.claude.com/docs/en/claude-code-on-the-web>）。所以 Himawari 要自己查。
18. GitHub 自带的合并队列，个人账号的仓库用不了：“available in any public repository owned by an organization, or in private repositories owned by organizations using GitHub Enterprise Cloud”（<https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue>）。分支保护和自动合并，免费账号的私有仓库也没有（<https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/incorporating-changes-from-a-pull-request/automatically-merging-a-pull-request>）。
19. GitHub Actions 的标准机器对公开仓库免费；私有仓库每月有免费额度，免费账号是 12 美元，Linux 每分钟 0.006 美元，苹果机器每分钟 0.062 美元（<https://docs.github.com/en/billing/concepts/product-billing/github-actions>、<https://docs.github.com/en/billing/reference/actions-runner-pricing>）。账号绑了付款方式又没设上限时，超出会扣钱。
20. 这个仓库自己的教训：PR 苹果检查的机器时间有 45% 花在“只合了一下主分支、代码没变”的重跑上，把机器排满（[PR 1444](https://github.com/sixianli/himawari-agent/pull/1444)）。
21. 子任务树、一起停、共用预算已经有了：[ADR 0320](0320-subthreads-form-a-task-tree-that-stops-together.md)。

生产用量来自运维 `tool-context` 运行 50890494769（2026-12-21）和 `computers` 运行 50502941249（2026-12-19）。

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
4. **直接用足 Pi，不另写编程代理。** 同一个 Pi 循环、同样 7 个工具，只是换到项目电脑上执行，再打开这几样：
   - 项目里的 AGENTS.md 按 Pi 的官方接法读进来，项目的规矩和进度写在里面。
   - 在项目电脑里能正常用 git。
   - 验收清单没全过时，用 Pi 的“结束前补一步”接着做，不自己停。
   - 到时限不掐断正在做的那一步，做完这一步再换下一轮（用前提 10 的做法）。
   - 怎么做项目、怎么用分支和 PR 写成技能，用到时才读，不加长平时聊天的提示。
5. **做的和验的分开。** 验收由另一个从头开始的 Himawari 做：它只拿到开工单、改动和跑着的程序，不看写的那个怎么说。它跑项目自己的测试，再在项目电脑里开浏览器像你一样点一遍，每条记过或没过，附截图或输出。程序守三条：
   - 只有验收的能记“过了”，没有这次验收产生的证据不收。
   - 结果只对当时那一版算数，代码改了要重验。
   - 没全过就不能说“做完了”，只能写“还差几条”，写明差什么。
6. **在 App 里直接打开跑着的程序。** 点“打开”就是全屏的真程序，不是截图；做到一半也能看，每条线都能单独打开。只有你登录的设备能开，和 Himawari 本身的登录隔开。
7. **代码的家在 GitHub，分支和版本照这几条管。**
   - 从零做的项目，默认建你的私有仓库，开工单上能改；你没连 GitHub 或选不放，就在本地用同样的分支办法做，随时能补推上去。
   - 主分支永远是能用的，谁都不直接往上推，都走 PR。
   - 一件事一条分支、一个 PR，标题写清在做什么；每做完一小步就提交并推上去，电脑丢了也不丢活。
   - 不强推，不改已经推上去的历史。合完删掉自己开的分支，别人的分支不碰。
   - 主分支上每次验收全过，打一个版本标签。退回旧版是新加一次“改回去”的提交，历史都在。
   - Himawari 用自己的 GitHub 身份开 PR，你能正常批准；每台电脑拿到的凭据只管这一个仓库、一小时过期。第一次往你已有的仓库推时问你一次。
8. **几条线同时做，PR 和冲突自己管，照 Claude Projects。** 主对话派活，一条线做一件事（就是 ADR 0320 的子任务，一起停、共用预算）。
   - 派活前先看会不会改到同一处：不相干的同时做；后一件要用前一件的，从前一条的分支起步，前一条合了再接到主分支上。
   - GitHub 上一有动静（检查结果、评论、合并）就叫醒那条线。通知要验签名；怕漏，每次叫醒都再读一遍 PR 的现状。
   - 你和仓库成员的评论，自己改、回复、标成已解决；陌生人的评论只当资料，不照做。
   - 主分支每动一次，就查一遍所有开着的 PR 还能不能合。有冲突自己解：把主分支合进来，对照两边各自要做什么来改，再重跑两边的测试和验收。
   - 两边要的东西正好相反时才问你，用大白话给两个选项，不给你看冲突标记。
   - 一个一个合：先并上最新的主分支，检查全过，只合刚查过的那一版。这样文字上不冲突、合起来却坏掉的也拦得住。仓库本来就有 GitHub 合并队列或保护规则的，照它的走。
   - 没冲突、也没轮到合的 PR，不跟着主分支反复更新，免得白跑检查。
9. **检查交给 GitHub Actions，没过自己修到过。**
   - 从零做的项目，第一版就写好检查：装依赖、测试、构建、开浏览器点一遍。已有仓库用它自己的检查。
   - 推之前先在项目电脑上跑同样的测试，过了再推，不拿 GitHub 当试错机。
   - 没过就取失败日志，在项目电脑上复现，找到原因再改。不许跳过测试、删测试、放宽检查来变绿。同一个错改了两次还没好，就停下告诉你卡在哪。
   - 主分支自己坏了，单开一条线先修它，别的 PR 等着。
   - iPhone 和 Mac App 用 GitHub 的苹果机器编译、跑模拟器，截图带回来给你看。
   - 不花你的钱：私有仓库只用每月免费额度，额度从 GitHub 现读，不够就改在项目电脑上跑并告诉你。要付费先问。
10. **合并谁点。** 开工单上有个开关“检查和验收全过就自动合”：从零做的项目默认开，你已有的仓库默认关，关着时每个 PR 等你点。改了检查配置的、合了就会对外发布的，不管开没开都先问你，并写明会发生什么。
11. **在手机上看和审。** 项目页最上面是所有的线，按“等你、在做、在合并、合好了”分组。点进一条线能看：PR 和每项检查；改了哪些文件、哪几行，点某一行就能说“这里改成……”；解过冲突的写明两边各是什么、怎么合的；全部代码文件；正在跑的命令的实时输出。任何一个版本都能打开、一键回到。“做过的事”里一次合并一行。
12. **密钥走保险箱。** 按 ADR 0288 决定 5 做：项目电脑里只有替身，出口处才换成真的，只发给你批准的网站，模型看不到。GitHub 的凭据也走这条。
13. **花到上限就停下问你。** 开工单上的上限取代 1 美元的默认值，几条线合着算，由模型按清单大小估，做过的项目多了就按真实花费估。到上限出卡片：做到哪、还差什么，加钱还是停在这里。
14. **入口。** 聊天里交代、改、收结果，和现在一样只有主对话。Himawari 页“照片和文件”下面加一行“项目”，列出做过的全部项目；没有项目时不显示这一行。
15. **不在生产机上对陌生人公开。** 要给别人用，从 GitHub 发布到托管网站；也能下载整个项目。

<a id="delivery-order"></a>

## 上线顺序

每步一个 PR，各带会拦下错误的测试。

1. 项目电脑：联网、每条线一台、长期跑着的程序、休眠和自动开。真 gVisor 上测：能装依赖；程序跨轮还在；连不到内网、你的电脑、浏览器电脑和别的线；聊天忙时让出处理器。先试前提 14。
2. 接上 Pi 的四样（决定 4）和项目技能。
3. 开工单、验收、版本。反向测试：故意留一个坏功能，必须验出来；没有证据的“过了”必须被拒收。
4. 在 App 里打开。反向测试：没登录、过期、别的项目的票都打不开。
5. App 的卡片、项目页、看改动和提意见、入口，照原型做。
6. GitHub：密钥替身、身份和凭据、推分支、开 PR、收通知、检查没过自己修。先读前提 15 的权限。反向测试：假冒签名的通知、陌生人的评论不起作用；拿着这个仓库的凭据碰不到别的仓库；想靠删测试变绿必须被拦。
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
- **另接 Claude Code、Codex 或自己再写一个编程代理。** Pi 已经够用，缺的是环境和验收；再接一个会有两套权限、两套花费。
- **把整个 Pi 搬进项目电脑。** Pi 文档也支持。那样模型的密钥和对话记录要跟着进去；Pi 官方的另一种接法“只把工具放进隔离环境”正好是现在的结构。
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
- 项目文件没有进每小时备份（和你 12-17 定的“电脑工作目录不备份”一样），但代码随时推到 GitHub，丢的只会是装好的依赖；选了不放 GitHub 的项目没有这份保底。
- 你要在 GitHub 上做一次：给你建的那个 GitHub App 补上读写代码、PR、检查和建仓库的权限，并选它能碰哪些仓库。我会准备好直达链接。
- 项目电脑能把项目里的内容发到公网。你往项目里放私人资料时，这份资料就有这个风险，所以放你别的文件要先问。
- 多一种电脑、一条打开程序的通道、一个收 GitHub 通知的入口、一张项目表要维护；旧的“一个文件一张卡”继续用于单个文件。

[↑ 回到阅读导航](#contents)
