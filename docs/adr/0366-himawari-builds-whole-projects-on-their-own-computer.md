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

**同不同意给每个项目单独开一台能上网的电脑，让 Himawari 在里面写、跑、测、自己验收，你在手机上看进度、审改动、直接打开。**

```mermaid
flowchart LR
  A["你说一句：<br/>做个记账网页<br/>或 修这个仓库的 bug"] --> B["开工单<br/>做什么、怎么算做完、最多花多少"]
  B -->|"你点一次：开工"| C["项目电脑<br/>拉代码、装依赖、写、跑测试"]
  C --> D["另一个 Himawari 验收<br/>像你一样点一遍、截图"]
  D -->|"有没过的"| C
  D -->|"全过了"| E["你在手机上<br/>打开用、看改动、合 PR"]
  E -->|"点某一行说改这里，或在聊天里说"| C
```

点了“开工”以后，中间不再一步一问；你随时能插话、叫停。

可点原型：[Himawari 写代码做项目](https://claude.ai/artifact/5ss6NMCaKD2e3xCE2g6tJf)

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做，用户看到什么。** Andy 12-22 05:43 JST 定的标准：“必须具备完整的软件编码体验，对标主流的 ai coding agent”。下面逐项对照（● 有，◐ 有一部分，○ 没有，– 没在官方文档里核实到）：

| 体验 | [Claude Code](https://code.claude.com/docs/en/claude-code-on-the-web) | [Codex](https://learn.chatgpt.com/docs/cloud) | [Cursor](https://cursor.com/docs/cloud-agent) | [Devin](https://docs.devin.ai/work-with-devin/browser-previews) | Himawari 现在 | 本方案后 |
| --- | --- | --- | --- | --- | --- | --- |
| 读写改代码、跑命令 | ● | ● | ● | ● | ● 用 Pi | ● |
| 联网、装依赖 | ● | ● | ● | ● | ○ | ● 决定 3 |
| 每个项目固定的工作区，装好的下次还在 | ● | ● | ● | ● | ◐ 文件在，程序不在 | ● 决定 3 |
| 拉现有仓库、分支、提交、开 PR | ● | ● | ● | ● | ○ | ● 决定 7 |
| PR 的检查没过、有人评论，自己接着改 | ● | ◐ 要你点“Fix” | ● | ● | ○ | ● 决定 7 |
| 读项目里的规矩（AGENTS.md 一类） | ● | ● | ● | ● | ○ 关掉了 | ● 决定 4 |
| 先出计划、定怎么算做完 | ● | ● | ● | ● | ◐ 只有待办 | ● 决定 2 |
| 连着做几小时 | ● | ● | ● | ● | ◐ 5 分钟一断 | ● 决定 4 |
| 跑测试，没过自己修 | ● | ● | ● | ● | ◐ 能跑，装不了测试工具 | ● 决定 5 |
| 自己开浏览器试做好的程序，留截图 | ● | ● | ● | ● 带录屏 | ○ | ● 决定 5 |
| 另一双眼睛验收 | ● `/goal` | ● 代码复查 | ● 代码复查 | ● 代码复查 | ○ | ● 决定 5 |
| 打开跑着的程序 | ● | ● 预览链接 | ● 远程桌面 | ● 预览链接 | ○ | ● 决定 6 |
| 看改动、点某一行提意见 | ● | ● | ● | ● | ◐ 只能看单个文件 | ● 决定 8 |
| 看代码文件、实时输出 | ● | ● | ● | ● | ◐ 只有步骤 | ● 决定 8 |
| 做的时候插话、叫停 | ● | ● | ● | ● | ● | ● |
| 退回以前的版本 | ● | ● | ● | – | ◐ 一个个文件撤 | ● 决定 8 |
| 几个项目同时做 | ● | ● | ● | ● | ◐ 共用一个文件夹 | ● 决定 1 |
| 密钥不给模型看 | ● 出口替换 | ● 出口替换 | ● 出口替换 | – | ◐ 网页登录有 | ● 决定 9 |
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
15. GitHub 已经是登记好的连接（`scripts/delivery-mode/instances/andy-production.json` 第 64 行起，[ADR 0311](0311-connecting-apps-through-remote-mcp.md)）。这份授权能不能直接用来拉推代码：未核实，上线顺序第 6 步先试；不行就在 GitHub 上多勾一项权限，要你点一次。

生产用量来自运维 `tool-context` 运行 50890494769（2026-12-21）和 `computers` 运行 50502941249（2026-12-19）。

<a id="decision"></a>

## 决定

1. **项目是一件单独的东西，从零做和改现有仓库是同一套。** 每个项目有自己的文件夹、版本历史、验收清单、花费上限和一台电脑，几个项目能同时做。要不要开项目由模型判断；单个文件、小脚本照现在的办法直接做。
2. **开工前只问你一次。** 新项目或大改动，聊天里出一张开工单：做什么、怎么算做完（一条条能验的）、最多花多少。你点“开工”后中间不再一步一问。项目里的小改（“字放大点”“修这个 bug”）不再出单，直接做。之后要改验收清单或提高上限，才再问。
3. **每个项目一台电脑，能上公网，里面没有你的私人东西。**
   - 能装依赖、拉代码、查文档；内网和生产机地址一律连不到。
   - 里面没有你的文件、记忆、登录和密码，也连不到你平时那台电脑和浏览器电脑。所以装依赖、跑命令不用一条条问你；花钱、发东西给别人、删外部数据仍然先问，和平时同一条规则。
   - 你为这个项目发的附件会放进去；要用你别的文件，先问你。
   - 装好的东西和跑着的程序留到下一轮；没人用就休眠，要用时自动开。
   - 机器空着就让它多用，聊天一忙就让出来；能用多少按机器当时的内存现算，不写死。
   - 不走 ADR 0338 的草稿和逐个文件同意，改用项目自己的版本历史。你平时的文件仍照 ADR 0338。
4. **直接用足 Pi，不另写编程代理。** 同一个 Pi 循环、同样 7 个工具，只是换到项目电脑上执行，再打开这几样：
   - 项目里的 AGENTS.md 按 Pi 的官方接法读进来，项目的规矩和进度写在里面。
   - 在项目电脑里能正常用 git。
   - 验收清单没全过时，用 Pi 的“结束前补一步”接着做，不自己停。
   - 到时限不掐断正在做的那一步，做完这一步再换下一轮（用前提 10 的做法）。
   - 怎么做项目写成一个技能，用到时才读，不加长平时聊天的提示。
5. **做的和验的分开。** 验收由另一个从头开始的 Himawari 做：它只拿到开工单、改动和跑着的程序，不看写的那个怎么说。它跑项目自己的测试，再在项目电脑里开浏览器像你一样点一遍，每条记过或没过，附截图或输出。程序守三条：
   - 只有验收的能记“过了”，没有这次验收产生的证据不收。
   - 结果只对当时那一版算数，代码改了要重验。
   - 没全过就不能说“做完了”，只能写“还差几条”，写明差什么。
6. **在 App 里直接打开跑着的程序。** 点“打开”就是全屏的真程序，不是截图；做到一半也能看。只有你登录的设备能开，和 Himawari 本身的登录隔开。
7. **接你的 GitHub 仓库。** 用你已经连上的 GitHub：拉仓库、在新分支上做、推上去、开 PR。PR 的检查没过，或你和仓库成员写了评论，它自己接着改；陌生人的评论只当资料，不照做。第一次往一个仓库推时问你一次；合并每次都由你点。从零做的项目也能一键推成你的私有仓库。
8. **在手机上审。** 项目页能看：这一版改了哪些文件、哪几行，点某一行就能说“这里改成……”；全部代码文件；正在跑的命令的实时输出。每次验收通过存一版，每轮结束也自动存一次；任何一版都能打开、一键回到。“做过的事”里一版一行。
9. **密钥走保险箱。** 按 ADR 0288 决定 5 做：项目电脑里只有替身，出口处才换成真的，只发给你批准的网站，模型看不到。GitHub 的凭据也走这条。
10. **花到上限就停下问你。** 开工单上的上限取代 1 美元的默认值，由模型按清单大小估，做过的项目多了就按真实花费估。到上限出卡片：做到哪、还差什么，加钱还是停在这里。
11. **入口。** 聊天里交代、改、收结果，和现在一样只有主对话。Himawari 页“照片和文件”下面加一行“项目”，列出做过的全部项目；没有项目时不显示这一行。
12. **不在生产机上对陌生人公开。** 要给别人用，推到 GitHub 后从托管网站发布；也能下载整个项目。

<a id="delivery-order"></a>

## 上线顺序

每步一个 PR，各带会拦下错误的测试。

1. 项目电脑：联网、长期跑着的程序、休眠和自动开。真 gVisor 上测：能装依赖；程序跨轮还在；连不到内网、你的电脑、浏览器电脑；聊天忙时让出处理器。先试前提 14。
2. 接上 Pi 的四样（决定 4）和项目技能。
3. 开工单、验收、版本。反向测试：故意留一个坏功能，必须验出来；没有证据的“过了”必须被拒收。
4. 在 App 里打开。反向测试：没登录、过期、别的项目的票都打不开。
5. App 的卡片、项目页、看改动和提意见、入口，照原型做。
6. 密钥替身、GitHub 拉推和 PR、下载。

**整体验收：** 在生产上真做四件：带数据的网页、多页网站、处理数据的命令行工具，都从一句话做到你能打开；再从你的一个真实仓库改一个 bug，做到 PR 检查全绿。反向两件：“写个排序函数”不开项目；故意给做不到的要求，要写明没做到，不能说做完。

<a id="options"></a>

## 放弃的做法

- **在现在这台电脑上直接开网。** 那里有你的文件，网页或依赖包里夹带的指令能把文件传走；分开以后，里面没有东西可偷。
- **只放行一张常用下载站名单。** Claude Code 和 Codex 有这一档。名单要一直维护，漏一个就装不上、又来问你；项目电脑里没有私人东西，名单挡住的主要是干活。
- **另接 Claude Code、Codex 或自己再写一个编程代理。** Pi 已经够用，缺的是环境和验收；再接一个会有两套权限、两套花费。
- **把整个 Pi 搬进项目电脑。** Pi 文档也支持。那样模型的密钥和对话记录要跟着进去；Pi 官方的另一种接法“只把工具放进隔离环境”正好是现在的结构。
- **让写代码的自己检查。** 就是现在的做法。
- **几个子任务同时写同一个项目。** 会互相改坏；一个写、一个验，查资料可以另分。
- **在生产机上直接公开给别人访问。** 等于让陌生人连到存着你全部数据的机器。

<a id="consequences"></a>

## 后果

- **iPhone 和 Mac App 只能改代码，不能在这台电脑上编译试跑。** 要苹果电脑才行，这台是 Linux。仓库自己配了 GitHub 苹果机器检查的，它能推上去看结果再改；从零做能直接打开的，只有网页、服务端、脚本、命令行工具。
- **手机上不能自己敲终端、手改代码。** 你用说的改；要自己动手，推到 GitHub 后用电脑上的编辑器。
- 项目会花多得多的模型用量，所以开工单先写上限。
- 项目文件没有进每小时备份（和你 12-17 定的“电脑工作目录不备份”一样）；推到 GitHub 的那份在外面。
- 项目电脑能把项目里的内容发到公网。你往项目里放私人资料时，这份资料就有这个风险，所以放你别的文件要先问。
- 多一种电脑、一条打开程序的通道、一张项目表要维护；旧的“一个文件一张卡”继续用于单个文件。

[↑ 回到阅读导航](#contents)
