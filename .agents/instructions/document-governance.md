<a id="document-governance-in-every-session"></a>
# 文档治理

改 `docs/` 之前读这份。仓库检查拦得住的部分（行内代码里的路径、命令、名字要存在，`covers` 和 `verified_at` 字段，链接和锚点，表格列数，ADR 编号，规格必须写 `implements`，`docs/execution/plans/` 下不许有文件）都在 `npm run check` 里，报错信息写了怎么改。

<a id="where-the-skill-is"></a>
## 技能

用 Skill 工具加载 `document-governance` 技能，只读它 `references/` 下和这次工作对应的那份。脚本在仓库根目录用 `python3 -B <技能目录>/scripts/<脚本>.py` 跑（不加 `-I`）。改了 `docs/` 的提交，提交前跑 `validate_docs.py . --strict`，不得新增错误；技能没加载时在提交说明里写明没能跑。

<a id="when-to-use-it"></a>
## 判断

- 只有“改回去代价大、后来的人会问为什么”的决定才写 ADR，正文一到两页；调参数、换机器规格这类写进提交说明。新 ADR 用 `npm run adr:new -- <短名> <标题>` 取号建文件，不手挑编号；撞了号 CI 的 `scripts/adr-number-claims.mjs` 会报红，后开的 PR 改号。
- 要 Andy 同意的方案先写成 ADR 草稿（`decision_status: proposed`）开草稿 PR，用 `npm run adr:version -- <文件>` 算“决定”一节的版本号，决策卡上写 ADR 编号、PR 链接和这个版本号；给 Andy 看的 claude.ai 页面顶部写同一个版本号。决定一改版本号就变：同一回合撤旧卡、按新版本发新卡。Andy 在卡上同意后跑 `npm run adr:approve -- <文件> --version <卡上的版本> --card <卡编号> --at <同意时间> --choice "<选项原文>"`，它拒绝就说明方案在发卡后改过，不开工、重发卡。`npm run check:adr-approval` 拦草稿合并、新 ADR 没有同意记录、同意后“决定”一节又改过。
- 已同意的 ADR 在“决定”一节后面有“## 实现对照”表（ADR 0349）：每条决定一行，“已做”写证明它的测试（`路径`「完整测试名」）、删掉的名字（不再出现「名字」）或检查命令；“没做”写还差什么、交给了谁和到期日，新 ADR 同意时全是没做、到期日是同意那天加 14 天。实现某条决定的 PR 在同一个提交里改那一行；只做了一部分，把剩下的部分写进那一行，不只写在提交说明里。`npm run check:adr-implementation` 核对；过期的行拦改到那份 ADR `covers` 的 PR，main 每天定时查一次。
- 决定变了，新 ADR 取代旧的：旧 ADR 在同一个改动里 `git rm`，新 ADR 的 `supersedes` 写旧文删除前那个提交的 GitHub 固定链接。只改了一部分时，把旧 ADR 里过期的几句换成一句指向新 ADR 的话。
- 过期的文档直接删，不归档：做完或放弃的规格、退役的 Runbook、到了终态的想法和 Backlog 条目，在结束它的那次改动里删。删前改掉指向它的引用：只指向历史的去掉，读者还要看的改成固定链接，别处没有的仍有效事实先搬过去。判断过期以代码为准；还在编码中的设计（带 `implementation: in_progress`）不算过期。
- 不新建计划文件；跨会话要保留的先后顺序写进规格的 `Delivery Order` 小节。规格做完，在同一个 PR 里删掉它，并去掉对应 ADR 的 `implementation: in_progress`。
- 改了某份文档 `covers` 里的代码，核对那份文档，并把 `verified_at` 换成这个分支最近合进来的 main 提交（分支上的提交合并后不在 main 上）。大功能收尾时用 `npm run docs:drift` 只核受影响的文档。
- 反引号只用于当前代码里真有的东西。已删掉的名字改成指向它还在时那个提交的固定链接；从没进过代码的名字去掉反引号。豁免文件 `docs/.governance-references-ignore` 只放真正的外部名字，不放本仓库删掉的名字。
- 长文档开头放目录；同一文档里引用别的章节用带标题的链接，不写“第 2 节”。
- Backlog 用技能的 `idea_backlog.py backlog capture` 记，想法用 `idea capture` 记；不建 `docs/TODO.md`。照一份 Runbook 做真实操作前，先跑 `runbook.py check`，再对照它 `Authoritative Sources` 列的文件，不一致先改 Runbook。

<a id="code-and-documentation-consistency"></a>
## 代码与文档一致

改了行为、接口、配置、测试环境或操作步骤的提交，在同一个提交里改正受影响的文档；没有文档受影响就在交付说明里写理由。交付报告写明改了哪些文档、严格校验的结果、新建的 ADR 或 Backlog 条目；技能本身的问题写在 “Skill feedback” 标题下。
