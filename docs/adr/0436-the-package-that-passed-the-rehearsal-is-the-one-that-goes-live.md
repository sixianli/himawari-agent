---
status: active
document_type: adr
decision_status: accepted
approved_version: "a0a105a506cf"
approval_card: "cmsg_01EE1hey9cboYNfwFnBv5dgrTnKwQV7RaTzkQbUJ8ErwV4"
approved_at: "2026-12-31T00:55:05Z"
approved_choice: "同意，照方案改"
implementation: in_progress
supersedes: ""
superseded_by: ""
amends: "docs/adr/0293-how-production-deploys-work.md, docs/adr/0298-where-tools-run.md"
date: "2026-12-31"
covers: ".github/workflows/deploy-rehearsal.yml, .github/workflows/deploy-production.yml, scripts/deploy/release.py, scripts/delivery-mode/rehearsal/**, scripts/delivery-mode/release-package/**, scripts/delivery-mode/fetch-package.mjs, .github/workflows/release-package.yml, .github/actions/release-package/**, scripts/install/**, scripts/operations/computers/install-computers.sh"
verified_at: 4d16add744024d4a2060d3b6c304d026800de760
---

# ADR 0436：演练考过的那一份就是上线的那一份

<a id="ask"></a>

## 要定什么

**同意让 GitHub 只做一份安装包：演练考它，上线也装它。生产机不再自己编译。** 上线演练（合并之前，在一台临时机器上把“装旧版、换新版、退回旧版”完整做一遍）从约 14 分钟降到约 7～8 分钟，检查一条不少；上线本身再快约 2 分钟。一页图：<https://claude.ai/artifact/7Xq8jXh58ksMdNCwAiDCEa>。

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做。** OpenAI 和 Anthropic 没有公开过自己的上线流程，没找到一手资料。公开写过的做法是一致的：

- 《持续交付》作者的网站：“Only build packages once. We want to be sure the thing we’re deploying is the same thing we’ve tested throughout the deployment pipeline”（<https://continuousdelivery.com/implementing/patterns/>）。
- Google：测试跑在 “packaged build artifacts”（打好的包）上，包 “versioned with a unique hash, and signed to ensure authenticity”（<https://sre.google/sre-book/release-engineering/>）。
- Netflix 事先把系统和应用做进机器镜像，不在开机后现装（InfoQ 的转述：<https://www.infoq.com/news/2016/03/How-Netflix-Builds-Code/>；原文页面打不开，未核实）。

你看到的变化只有一样：改动更快到手。App 里没有变化。

**根因还是表面。** 根因。慢不是因为检查多，是因为同一份代码编译了三遍，而且每次演练都从一台空机器装起：旧版在演练机上编译一遍，新版在演练机上编译一遍，上线时又在生产机上编译一遍。这样还有一个漏洞：演练考过的那份装完就扔了，真正上线的是另外编译出来的一份。

<a id="where-the-time-goes"></a>

## 14 分钟花在哪

最近 36 次成功的演练，整个作业中位 14.5 分钟，最快 10.1，最慢 19.4（12-30 02:00 到 12-31 01:26 JST）。下面拆的是其中一次（运行 52778715878）：

| 段 | 现在 | 其中不属于检查的 | 改后（估计） |
| --- | --- | --- | --- |
| 准备一台装着旧版的机器 | 约 6 分 40 秒 | 编译旧版、装编译工具、现做电脑镜像、建账号时复制没用的文件、复制依赖 | 约 2 分 40 秒 |
| 做新版的安装包 | 约 2 分 30 秒 | 编译新版；其中约 25 秒是逐个文件开新进程查权限 | 约 40 秒（只剩按目标机器填写和检查；编译在另一台机器上同时做） |
| 换成新版 | 约 1 分 30 秒 | 没有 | 不变 |
| 更新电脑镜像、浏览器走查 | 约 2 分钟 | 旧版新版各做一遍一模一样的镜像 | 约 1 分 40 秒 |
| 退回旧版 | 约 30 秒 | 没有 | 不变 |

照这次样本推算，改后约 7 分 20 秒。GitHub 每台机器快慢差近一倍，所以按中位数验收。

**上线后量到的：** 两步都上线以后连续 20 次演练（2026-12-31 16:18 到 2027-01-01 03:16 JST 开始，运行 52922336765 到 53015308584）全部成功，中位 7 分 15 秒，最快 5 分 49 秒，最慢 8 分 11 秒。碰到删账号的改动要多跑“清空账号、再上线一次”，不在这 20 次里，头几次整场 8 分 47 秒到 12 分 18 秒。

<a id="premises"></a>

## 前提

| 编号 | 前提 | 来源 |
| --- | --- | --- |
| 1 | 要做这件事，先出方案 | Andy 2026-12-31 01:39 JST：“那就做”，答的是“现在上线最慢的一步是合并前的演练，约 14 分钟。要不要我出个方案把它也缩短？” |
| 2 | 不许走捷径 | Andy 2026-12-31 01:03 JST：“禁止选择走捷径！从第一性原理出发，分析问题和需求，从根本上解决问题” |
| 3 | 现在规定在生产机上编译 | [ADR 0293](0293-how-production-deploys-work.md) 决定 2：“在目标机器的构建账号里构建” |
| 4 | 旧版也是现场编译的 | `scripts/install/first-install.sh` 第 95 行：`npm ci --ignore-scripts && npm rebuild better-sqlite3 && npm run build:node` |
| 5 | 编译用不到浏览器，却每次都装 | `scripts/install/prepare-host-tools.sh` 第 96、97 行；2026-12-31 在 GitHub 机器上不装它编译，成功（运行 52795473701，50 秒） |
| 6 | 查文件权限那步 25 秒，全花在开进程上 | `scripts/delivery-mode/hermes/require-git-modes.sh` 对 6487 个文件各起一次 `stat`，查两遍；同一次运行量到 25 秒。同样的检查放进一个进程，在开发机上 0.06 秒，原来 24 秒 |
| 7 | 建一个账号要 17 秒，因为 GitHub 机器的账号模板有 723 MB | 同一次运行：默认 17.3 秒，空模板不到 0.1 秒。生产机没有这回事 |
| 8 | 在 GitHub 机器上从取代码到编译完约 2 分钟 | 同一次运行：132 秒，含第 6 条那 25 秒 |
| 9 | 做好的电脑镜像取回来约 70 秒，从头做约 110 秒，演练里和别的事抢机器时约 170 秒 | 同一次运行：压缩后 1.38 GB，下载 13 秒、装入 55 秒；从头做 28＋55＋25 秒 |
| 10 | 上线时已经会找“内容一模一样、通过了检查的候选” | `scripts/delivery-mode/tested-commit.mjs` 按 git 内容编号（`tree_id`）比对，不看提交号 |
| 11 | 上线脚本已经支持在别的机器上编译 | [scripts/delivery-mode/make-packet.py](https://github.com/sixianli/himawari-agent/blob/df23db950a/scripts/delivery-mode/make-packet.py) 的 `builder_parameters`：`separate = builder_hostname != discovered['HOSTNAME']` |
| 12 | 不花钱 | GitHub 官方：公开仓库用标准机器 “is free”（<https://docs.github.com/en/billing/concepts/product-billing/github-actions>）；“Container image storage and bandwidth for the Container registry is currently free”，改收费会提前至少一个月通知（<https://docs.github.com/en/billing/concepts/product-billing/github-packages>） |

<a id="decisions"></a>

## 决定

1. **每个合并候选只编译一次，做成一份安装包。** 在一台 GitHub 机器上做，和演练准备旧机器同时进行。包里是程序、依赖、Python 和校验清单，不含任何密钥，也不含生产机的信息。
2. **演练考它，上线装它，是同一份。** 上线时按内容编号找到通过全部检查的那个候选，取它的包，核对校验值和 GitHub 的来源签名（证明是本仓库的这个工作流做的），再送上生产机。对不上就不上线，旧版照常服务。
3. **旧版也用它当初那一份。** 演练准备旧机器时，直接装生产正在跑的那一版的包，不再编译。
4. **电脑镜像也只做一次。** 镜像的内容变了才重做，放进 GitHub 的镜像库，演练和生产都按校验值取。没变就是同一个，不重装。
5. **生产机不再编译。** 按目标机器填写参数、出包检查、数据副本试跑，仍在生产机上用没有权限的账号做。上线满一周没有问题后，删掉生产机上只用来编译的旧文件（源码副本、依赖、浏览器，都能重新生成，不含你的数据）。
6. **检查一条不少，由程序盯着。** 先把现在演练日志里的每一条检查列成清单，再动手改。以后每次演练都对照清单，少一条就报红，不能合并。改完再故意弄坏几处，看演练拦不拦得住；原来那三次真实失败的重放也照跑。
7. **找不到包时，在 GitHub 上用同一套步骤现做。** 比如包过期了，或手动上线一个旧提交。不退回到在生产机上编译，免得留两条路。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `scripts/delivery-mode/test_collect_dependencies.py`「test_one_build_makes_one_package_that_says_which_content_it_holds_and_which_checks_passed」；`test/tooling/merge-queue.test.mjs`「[ADR-0436] 不演练的候选也只做一份安装包，做成了才合；要演练的候选由演练自己做，不做两份」 | |
| 2 | 已做 | `test/tooling/fetch-package.test.mjs`「提交号不同、内容相同的候选演练过，就取它那份，并核对是谁从哪个提交做的」；`test/tooling/fetch-package.test.mjs`「来历对不上就停下」；`scripts/delivery-mode/test_collect_dependencies.py`「test_a_package_of_other_content_is_refused」 | |
| 3 | 已做 | `test/tooling/fetch-package.test.mjs`「演练装旧版时，在别的分支上做的同内容的包也能用」 | |
| 4 | 已做 | `scripts/delivery-mode/test_collect_dependencies.py`「test_the_computer_images_are_made_once_and_made_again_only_when_their_content_changes」；`test/tooling/install-computers.test.mjs`「[ADR-0436] ensure 按安装包写明的校验值取镜像，不在这台机器上做」 | |
| 5 | 没做 | 不再编译已经做到：`scripts/deploy/test_release.py`「test_a_first_install_takes_the_program_every_release_carries」。还差删掉生产机上只用来编译的旧文件，上线满一周没有问题后再删 | 2027-01-14 |
| 6 | 已做 | `scripts/delivery-mode/test_rehearsal.py`「test_a_check_that_left_no_result_line_fails_and_is_named」；`scripts/delivery-mode/test_rehearsal.py`「test_a_check_the_old_release_had_cannot_vanish_without_a_reason」 | |
| 7 | 已做 | `test/tooling/fetch-package.test.mjs`「包过了保存期就重做，重做失败就停下并给出链接」 | |

<a id="same-checks"></a>

## 检查对照：一条不少

| 演练现在查什么 | 改后 |
| --- | --- |
| 从生产正在跑的那一版起步，旧版能起来 | 一样，装的是那一版真正上线的那份 |
| 新版能编译、依赖和锁定的一致、源码没被改过 | 一样，挪到做包的机器上；没过就没有包，演练和上线都停 |
| 出包检查、上线前检查、空间检查 | 一样 |
| 安装后逐个文件核对 | 一样 |
| 电脑能跑命令、互相隔离、上不了不该上的网 | 一样 |
| 新版在旧数据的副本上试迁移，旧版还能打开 | 一样 |
| 不停服交接，断线不超过 App 的宽限 | 一样 |
| 换版本和退回期间，备份一次都不许启动 | 一样 |
| 电脑镜像里每个技能的自检 | 一样 |
| 浏览器走查真网站 | 一样 |
| 退回旧版，旧版能起来 | 一样 |
| 三次真实失败的重放 | 一样；那三次的旧版没有现成的包，照旧现场编译 |
| （现在没有）考过的和上线的是不是同一份 | 新增 |

<a id="delivery"></a>

## 分两步做，每步都能单独退回

1. 决定 1、2、3、5、6、7：安装包只做一次。演练约 14 分钟降到 9 分钟左右，上线少约 2 分钟。
2. 决定 4：电脑镜像只做一次。演练再降到 7～8 分钟。

验收：改后连续 20 次演练，中位不超过 8.4 分钟，也就是不再是合并前最慢的一项；清单上的检查每次都在。没到就继续查，不改数字。

<a id="rejected"></a>

## 放弃的做法

- 减少检查、演练只抽查，或合并后再演练：更快，但会把坏版本放过去。
- 只给现在的演练加缓存：能省几分钟，但演练考的和上线的仍是两份，生产机仍要一边编译一边陪你聊天。
- 把装好的旧机器整台存下来，每次直接开：最快，但 GitHub 只给付费的大机器用自己做的系统镜像（<https://docs.github.com/en/actions/how-tos/manage-runners/larger-runners/use-custom-images>）。
- 合并时让 main 直接用候选那个提交，省掉按内容编号找：要改合并队列，和提速无关。

<a id="consequences"></a>

## 代价

- 你的 GitHub 账号下会多一个放电脑镜像的地方，免费，不用你操作。
- 每个候选多占一台普通机器约 2 分钟；要演练的候选少占约 7 分钟，合起来更省。
- 上线更依赖 GitHub。现在上线本来就由它发起，它出故障时一样上不了；退回旧版不靠它，旧版一直留在生产机上。
