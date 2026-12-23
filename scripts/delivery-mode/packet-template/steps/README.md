# 逐步执行入口

本目录是生产变更 `__PKT_LABEL__-__PKT_DATE_COMPACT__` 每一步的统一入口：把代码换到提交 `__PKT_COMMIT8__`，由 `scripts/delivery-mode/make-packet.py` 从模板生成。工作目录 `/var/lib/himawari/workspace` 和它的授权 `directory:himawari-prod-workspace-20261015` 保持不变。包冻结（写出冻结清单 `freeze-manifest.json`）之后才能执行。

导航：[用户入口](#用户入口) · [每步的检查](#每步的检查) · [S1 传输与安装](#s1-传输与安装) · [动作表](#动作表) · [包自带检查](#包自带检查)

## 用户入口

整套自动流程由 `bash scripts/delivery-mode/deploy.sh <操作包目录>` 运行，它依次运行下面各步，遇到第一个失败就停，并打印 `DEPLOY_STOPPED_AT <步骤名> exit=<退出码>`：

`S1_TRANSPORT` → `S1_INSTALL` → `S6_COMPUTER_CHECK` → `S1_COPY_CHECK` → `S7_HANDOVER`

前四步旧版本照常服务，`S7_HANDOVER` 让新版本先热身待命、再从旧版本手里接过来，全程不停服（[ADR 0351](../../../../docs/adr/0351-deploys-hand-over-to-the-new-version-without-the-app-noticing.md)）。没有别的换版本的路：交接条件不满足就不上线，旧版本继续服务。

需要单独运行一步时（例如某一步被拒绝后重试），在仓库根目录逐步运行，每次一个动作：

```sh
bash <操作包目录>/steps/run-user-step.sh <动作>
```

`deploy.sh` 也是对每一步调用这个逐步脚本。`deploy.sh` 先在本地运行 `inputs/check-packet-consistency.py`（包自带的一致性检查脚本）核对包内的清单、摘要和身份字段（各目录的 `OWNED-SHA256SUMS` 等），不通过就不连接服务器。随后本地转交 [run-user-step.sh](run-user-step.sh) 和 [run-local-step.py](run-local-step.py)；`run-local-step.py` 调用 [packet-common.py](packet-common.py) 的 `verify_frozen` 核对冻结清单：读取 `freeze-manifest.json` 和 `inputs/bindings.json`，要求批准引用一致，清单列出的每个文件的字节数和 SHA-256（由文件内容算出的固定长度指纹，内容变一个字节指纹就变）都必须一致，且包内不能多出文件（例如 macOS 生成的 `._*` 或 `.DS_Store`），不一致就不连接服务器。唯一不算包内容的是包根目录下的 `run-logs/`：`deploy.sh` 在冻结之后把终端输出写进这里，S1 传输也只发送冻结清单列出的文件。然后它经 SSH（加密的远程登录）连接 `root@__PKT_ADDRESS__`，在远端先核对主机名是 `__PKT_HOSTNAME__`、用户是 root、远端冻结清单 SHA 和入口脚本 SHA，再执行。

每次运行在 `.ci-output/production/__PKT_DATE__-__PKT_LABEL__-change-execution-01/` 留下完整终端输出（`<动作>.<时间>.console.txt`）和回执（`<动作>.<时间>.json`，记录命令、退出码、本地冻结 SHA 和入口 SHA）。包装原样返回远端退出码；非零就停下，不运行下一步。

[返回导航](#逐步执行入口)

## 每步的检查

S1 之后的动作都由 [run-step.py](run-step.py) 在服务器上以 root 执行。它要求：

- 参数是 `--approved-r2l13-__PKT_LABEL__-step <动作> <冻结 SHA>`，用 `/usr/bin/python3 -I` 运行，主机名 `__PKT_HOSTNAME__`，生产账号 `himawari-prod` 仍是 uid __PKT_SERVICE_UID__、gid __PKT_SERVICE_GID__。
- 运输目录 `/var/tmp/himawari-__PKT_LABEL__-__PKT_DATE_COMPACT__/packet` 的冻结清单 SHA 与参数相同，清单内每个文件字节不变，批准引用是 `round2/R2-L13/__PKT_LABEL__-__PKT_DATE_COMPACT__/reviewed`。
- 操作目录 `/opt/himawari/operations/__PKT_LABEL__-__PKT_DATE_COMPACT__` 里由 S1 发布的每个文件仍与冻结包一致。
- S1 报告 `s1-result.json` 存在且 passed。

每次执行在证据根 `/var/lib/himawari/__PKT_LABEL__-__PKT_DATE_COMPACT__-evidence` 独占写入 `step-<动作>-<时间>-started.json`、标准输出、标准错误和 `-result.json`。共用的文件检查函数在 [packet-common.py](packet-common.py)。

[返回导航](#逐步执行入口)

## S1 传输与安装

`S1_TRANSPORT` 把整个冻结包（含 `materials/` 里的候选包和依赖）按清单顺序打成 tar 流（把多个文件连成一个字节流的归档格式），经 SSH 标准输入发给服务器。服务器上不预置脚本：包装把本地冻结的 [packet-common.py](packet-common.py) 和 [transport-packet.py](transport-packet.py) 代码随命令一起发送。接收端：

- 第一个成员必须是冻结清单，且 SHA 等于参数；
- 独占新建 `/var/tmp/__PKT_LABEL__-packet-upload/__PKT_DATE__-__PKT_LABEL__-change-packet-01`（root:0700，父目录也必须是 root:0700）；目录已存在就拒绝；
- 每个文件边写边算 SHA，字节数和 SHA 与清单不符、多出成员、重复成员、路径越界或缺成员都失败；
- 依赖缓存：包参数 `MATERIAL_CACHE_JSON`（来自实例文件的 `materialCache`）不为空时，包装先经 SSH 只读查一次服务器上的 `/opt/himawari/material-cache/sha256/<SHA>` 里有哪些不小于 `minBytes` 的成员，tar 流里不再放这些成员，并把它们的路径作为命令最后一个参数告诉接收端。接收端只允许这些成员不在流里：从缓存逐个核对大小和 SHA 后复制进上传目录，核对不符就把这条缓存删掉并失败，下次自动整包传；没声明的缺成员照旧失败。传完后把不小于 `minBytes` 的成员存进缓存（root:0700 目录，0600 文件），总量超过 `maxBytes` 时先删本次没用到的最旧条目。缓存目录不安全或建不起来时，整包传输照常进行，只是不读也不写缓存；缓存里已有、但查询不会报命中的条目（权限、属主、大小不对或是目录），本次包里有同名成员的传完后被替换，其余的在超出 `maxBytes` 修剪时照常删掉；锁文件 `lock` 不是普通文件时先删掉再新建；
- 写完后重新读回整个目录，确认与清单完全一致；
- 在父目录留下 `transport-<时间>-started.json` 和 `-result.json`。失败时保留不完整目录供检查，不自动删除。

`S1_INSTALL` 核对上传目录的冻结清单和 S1 脚本 SHA 后，运行 [S1 发布并安装](../install/S1-publish-and-install.py)。S1 把冻结包复制到运输目录，发布操作目录（包括本目录 `steps/`），建立证据根，并安装新版本到 `/opt/himawari/releases/__PKT_DATE__-__PKT_LABEL__`。正在运行的版本目录 `__PKT_OLD_PREFIX__` 保留用于回退。它不改当前配置、数据库或 unit，服务仍在运行。

[返回导航](#逐步执行入口)

## 动作表

表里的动作都在 `deploy.sh` 里，顺序见[用户入口](#用户入口)。

| 动作 | 效果 |
| --- | --- |
| `S1_TRANSPORT` | 传输整个冻结包到独占上传目录并读回。 |
| `S1_INSTALL` | 发布运输目录、操作目录和证据根，安装新版本。 |
| `S1_COPY_CHECK` | 旧版本照常服务时，在数据库副本上跑这次的迁移，核对内容没变、新版本能打开，并核对正在服务的旧版本能继续用迁移后的库；没有迁移就跳过。见 [copy-check.mjs](../maintenance/copy-check.mjs)，结果是 `s1-copy-check.json`。 |
| `S7_HANDOVER` | 新版本热身待命，再从旧版本手里接过数据库并开始服务，见 [S7-handover.py](../systemd/S7-handover.py)。配置由它调用 [run-maintenance.mjs](../maintenance/run-maintenance.mjs) 的 `S7_CONFIG_STAGE` 换好。退出码：0 换好了；11 没换，旧版本还在服务；12 新版本不健康，已交回旧版本；1 换到一半出错，由 `rollback.sh` 换回旧版本。 |
| `S6_COMPUTER_CHECK` | 以 root 运行 [S6-computer-check.mjs](../acceptance/S6-computer-check.mjs)：经正在运行的每人一台电脑服务，用两台检查专用的电脑核对能跑命令、跑在 gVisor 里、文件在两次调用之间保留、两台电脑互相看不到文件、没给可访问网站时上不了网，再把新版本目录挂进电脑，用新版本的编程工具程序写读一个文件。合并前 `.github/workflows/user-computer.yml` 在真 Docker 和 gVisor 上跑同一个脚本。 |

不在表里的动作都会被拒绝，错误码 `__PKT_LABEL_UPPER___STEP_ACTION_INVALID`。

[返回导航](#逐步执行入口)

## 包自带检查

[verify-steps.py](verify-steps.py) 是一个固定样例检查，不是整包演练。它要求在主机名为 `__PKT_BUILDER_HOSTNAME__` 的 Hermes 上用普通账号运行，参数是 10 字节的私有临时目录。它用一个假的 `ssh` 程序记录命令和标准输入，不连网络，检查：动作映射、拒绝未批准动作、退出码保留、远端 SHA 检查内容、S1 传输流内容，以及接收端对改字节、多成员、缺成员、重复成员、路径越界、错误冻结 SHA、目标已存在、父目录权限不安全的拒绝；还检查本地冻结核对只忽略包根目录下的 `run-logs/`，其他位置的 `run-logs/` 或多出的文件仍被拒绝；依赖缓存一组：存入缓存、从缓存补上声明的成员并照旧整体核对、没声明或没冻结的缺成员被拒绝、改过或是符号链接的缓存条目被删掉并失败、权限不对或是目录的条目被下次整包传输替换、超上限时修剪、缓存目录不安全或建不起来时整包传输照常、接收端核对缓存指令、本地一侧读包参数里的 `MATERIAL_CACHE_JSON` 并把命中的成员留在流外。

这个检查不运行任何一个生产步骤。整套流程在 `.github/workflows/deploy-rehearsal.yml` 里用真 systemd、真数据库从旧版本换到新版本演练。

[返回导航](#逐步执行入口)
