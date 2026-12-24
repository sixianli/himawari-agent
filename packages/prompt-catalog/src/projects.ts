import { fixedPrompt, slot, templatePrompt, text } from "./entry.js";

const WORK = "apps/agent-service/src/production-project-work.ts";

export const TOOL_MANAGE_PROJECT = fixedPrompt({
  id: "tools.manage-project",
  purpose:
    "project_manage 工具的描述：什么时候开一个项目、开工单怎么写、以后怎么改、怎样如实告诉用户验收结果",
  usedBy: [WORK],
  layer: "tools",
  output: "free-text",
  text: "做一个能用的程序或长期维护的代码仓库（例如网页、App、带界面或要装依赖的工具），以及改以前做过的项目，都用这个工具；算个数、写一个函数或一小段脚本、处理一份文件，不用它，自己直接做。每个项目有一台自己的、能上网的电脑，里面有完整的编程代理一直做到完；做完由另一个没参与做的代理从头验收，“怎样算做完”逐条全过才存成新的一版，没过的自动打回去改，改不好就如实交回还差哪几条。开完就结束这一趟，不要等它。\naction 选一个：\nstart：开一个新项目，或者给已有的项目换一份新目标、新清单。先给用户看开工单，他同意了才动手，做的过程中不再问他，所以要写全：project 是项目的名字，以后都用同一个；title 是这次的短名字，20 字以内；goal 写要做成什么；background 写为什么、给谁用；done_when 写怎样算做完，每条一句话，写用户打开就能看到或试出来的结果，也要写到容易出错的情况，不写“代码整洁”这类看不出来的；avoid 写不要做什么；budget 是最多花多少美元，按大小定。\nchange：在已有的项目里改一处、补充要求、问它一句，或者叫停下来的接着做，不再问用户。text 写要改什么；要改东西就在 done_when 写这次改动怎样算做完，并写 title；只是问它或叫它接着做，不填这两项。正在做的时候说的，它马上就能看到。\nrestore：把项目退回到 version 那一版，会新加一次提交，后来做的不会丢。\nbudget：花到上限停下了，要加钱就用它，budget 写这份开工单新的总上限，会先问用户。\nview：看项目的开工单、每一版、最近一次验收每条过没过和为什么、花了多少；不填 project 就列出全部项目。\n叫停用 subthread_stop。那台电脑连着公网，写给它的话里只写做这个项目用得到的内容，不写用户的私事、别的对话和密码；它看不到用户的原话，要求要写全。交回里写着“还差”的，照实告诉用户还差哪几条，不说做完了。",
});

export const TOOL_RESULT_PROJECT_REJECTED = fixedPrompt({
  id: "tools.result.project.rejected",
  purpose: "project_manage 被拒绝时给模型的说明",
  usedBy: [WORK],
  layer: "tools",
  output: "free-text",
  text: "这次没有做成，error 写了原因：INPUT_INVALID 是参数不对，照工具说明改好再调用；NOT_HERE 是这个工具只能在主对话里用；UNKNOWN_PROJECT 是没有这个名字的项目，先用 view 看有哪些；UNKNOWN_VERSION 是没有这一版；NOT_STARTED 是这个项目还没有同意过的开工单，用 start；BUSY 是它正在做，等它交回或先叫停；OVER_BUDGET 是花到上限了，用 budget 加；BUDGET_TOO_LOW 是新的上限不比已经花的多；UNCOMMITTED 是那台电脑里有还没提交的改动，先用 change 叫它提交；其他的是那台电脑暂时用不了，过一会儿再试。",
});

export const PROJECT_ORDER_BRIEF = templatePrompt({
  id: "projects.order",
  purpose: "项目线（自己的联网电脑里的编程代理）收到的开工单，不带用户的原话和主对话内容",
  usedBy: [WORK],
  layer: "last-user-message",
  output: "free-text",
  segments: [
    text("【开工单】\n项目："),
    slot("project"),
    text("\n要做成什么："),
    slot("goal"),
    text("\n为什么、背景："),
    slot("background"),
    text("\n怎样算做完：\n"),
    slot("requirements"),
    text("\n不要做什么："),
    slot("avoid"),
  ],
});

export const PROJECT_CHANGE_BRIEF = templatePrompt({
  id: "projects.change",
  purpose: "项目做过以后，用户要改一处时发给项目线的那条消息",
  usedBy: [WORK],
  layer: "last-user-message",
  output: "free-text",
  segments: [
    text("【改动】\n"),
    slot("change"),
    text("\n这次改动怎样算做完：\n"),
    slot("requirements"),
    text("\n以前做到的那几条不能因此坏掉。"),
  ],
});

export const PROJECT_BUDGET_RAISED = fixedPrompt({
  id: "projects.budget-raised",
  purpose: "用户同意提高上限以后，叫停在半路的编程代理接着做的那条消息",
  usedBy: [WORK],
  layer: "last-user-message",
  output: "free-text",
  text: "用户同意提高花费上限了，从停下的地方接着做，已经做完的不要重做。",
});

export const PROJECT_NOT_COMMITTED = templatePrompt({
  id: "projects.not-committed",
  purpose: "项目线交回时还有没提交的改动，程序叫它先提交",
  usedBy: [WORK],
  layer: "last-user-message",
  output: "free-text",
  segments: [
    text("还不能验收：只有提交进 git 的内容才算交回，现在这些还没有提交：\n"),
    slot("files"),
    text("\n该留的提交，临时的写进 .gitignore 或删掉，然后重新交回。"),
  ],
});

export const PROJECT_NO_COMMITS = fixedPrompt({
  id: "projects.no-commits",
  purpose: "项目线交回时当前文件夹里还没有任何 git 提交，程序叫它先提交",
  usedBy: [WORK],
  layer: "last-user-message",
  output: "free-text",
  text: "还不能验收：当前文件夹里还没有 git 提交。把项目放在当前文件夹、建好 git 仓库并提交，然后重新交回。",
});

export const PROJECT_NOT_ACCEPTED = templatePrompt({
  id: "projects.not-accepted",
  purpose: "验收没有全过，程序把没过的几条和验的人写的原因打回给项目线去改",
  usedBy: [WORK],
  layer: "last-user-message",
  output: "free-text",
  segments: [
    text("验收还差 "),
    slot("count"),
    text(" 条：\n"),
    slot("items"),
    text(
      "\n先照写的步骤自己重现，找到原因再改，不要只改表面，也不要改测试或说明来绕过；改完重新跑测试并提交，再交回。“没验到”的，让它能被验到；确实做不到的，在交回里写明为什么。",
    ),
  ],
});

export const PROJECT_RESULT_ACCEPTED = templatePrompt({
  id: "projects.result.accepted",
  purpose: "项目全部验收通过、存成新的一版以后，交回给主对话的结果",
  usedBy: [WORK],
  layer: "last-user-message",
  output: "free-text",
  segments: [
    text("验收全过了，存成第 "),
    slot("version"),
    text(" 版。\n"),
    slot("items"),
    text("\n\n【做的人交回的话】\n"),
    slot("answer"),
  ],
});

export const PROJECT_RESULT_UNFINISHED = templatePrompt({
  id: "projects.result.unfinished",
  purpose: "改了几次还是有几条没过，交回给主对话的结果：还差哪几条，不许说做完了",
  usedBy: [WORK],
  layer: "last-user-message",
  output: "free-text",
  segments: [
    text("没有做完，还差 "),
    slot("count"),
    text(" 条，没有存成新的一版，已经停下：\n"),
    slot("items"),
    text(
      "\n\n照实告诉用户还差哪几条、为什么，问他要不要换个做法或接着改。\n\n【做的人交回的话】\n",
    ),
    slot("answer"),
  ],
});

export const PROJECT_RESULT_NOT_CHECKED = templatePrompt({
  id: "projects.result.not-checked",
  purpose: "做的人交回了，但验收没有办成，交回给主对话的结果：没有验过，不许说做完了",
  usedBy: [WORK],
  layer: "last-user-message",
  output: "free-text",
  segments: [
    text("做的人交回了，但是没有验收成："),
    slot("why"),
    text(
      "\n没有存成新的一版。照实告诉用户这次没有验过，不能说做完了；要再验一次就用 project_manage 的 change 叫它接着做。\n\n【做的人交回的话】\n",
    ),
    slot("answer"),
  ],
});

export const PROJECT_NOT_CHECKED_UNCOMMITTED = fixedPrompt({
  id: "projects.not-checked.uncommitted",
  purpose: "没有验收成的原因：提醒过还是没有提交",
  usedBy: [WORK],
  layer: "last-user-message",
  output: "free-text",
  text: "提醒了两次，它做的东西还是没有提交进 git。",
});

export const PROJECT_NOT_CHECKED_CHANGED = fixedPrompt({
  id: "projects.not-checked.changed",
  purpose: "没有验收成的原因：验的时候代码被改过",
  usedBy: [WORK],
  layer: "last-user-message",
  output: "free-text",
  text: "验收的过程里代码被改动过，这次的结果不算数。",
});

export const PROJECT_NOT_CHECKED_BROKE_OFF = fixedPrompt({
  id: "projects.not-checked.broke-off",
  purpose: "没有验收成的原因：验收的代理连着断了几次",
  usedBy: [WORK],
  layer: "last-user-message",
  output: "free-text",
  text: "验收的代理连着断了几次。",
});

export const PROJECT_CHECK_MADE = templatePrompt({
  id: "projects.check.made",
  purpose: "给验收的人的“做出来的东西”一项：干净的代码在哪、怎么看改了哪些",
  usedBy: [WORK],
  layer: "last-user-message",
  output: "free-text",
  segments: [
    text("当前文件夹就是要验的代码，一份刚取出来的干净副本，没有装依赖，也没有在运行。"),
    slot("changes"),
  ],
});

export const PROJECT_CHECK_MADE_SINCE = templatePrompt({
  id: "projects.check.made-since",
  purpose: "已经有上一版时，告诉验收的人用哪条命令看这次改了哪些",
  usedBy: [WORK],
  layer: "last-user-message",
  output: "free-text",
  segments: [text("和上一版相比改了哪些，用 git diff "), slot("tag"), text(" HEAD 看。")],
});

export const PROJECT_CHECK_UNREPORTED = templatePrompt({
  id: "projects.check.unreported",
  purpose: "验收的代理说完了，但有几条没记结果，程序叫它补上",
  usedBy: [WORK],
  layer: "last-user-message",
  output: "free-text",
  segments: [
    text("第 "),
    slot("numbers"),
    text(
      " 条还没有记结果。接着验完，每条都用 acceptance_report 记一次；没条件验的记 unchecked，写清缺什么。",
    ),
  ],
});

export const PROJECT_CHECK_CHANGED_FILES = templatePrompt({
  id: "projects.check.changed-files",
  purpose: "验收的代理改动了要验的代码，程序叫它还原再验",
  usedBy: [WORK],
  layer: "last-user-message",
  output: "free-text",
  segments: [
    text("要验的代码现在和刚取出来时不一样了：\n"),
    slot("files"),
    text(
      "\n用 git 还原成刚取出来的样子，再把受影响的几条重新验一遍、重新记结果。验收只记问题，不动手改。",
    ),
  ],
});

export const PROJECT_CHECK_INSTRUCTIONS = fixedPrompt({
  id: "projects.check.instructions",
  purpose: "项目电脑里负责验收的编程代理系统提示末尾加的一段：它在哪、怎样试、怎样记证据",
  usedBy: ["apps/agent-service/src/production-projects.ts"],
  layer: "system",
  output: "free-text",
  text: "你在替用户验收一个软件项目。这台电脑能上公网，装依赖、启动程序、跑测试都不用问。先照 README 装好、启动、跑测试；README 走不通，本身就是问题。有 .claude/launch.json 的，照里面的命令启动，用户点“打开”走的就是它，走不通同样是问题。要一直开着的程序放到后台运行，不要占着命令不结束。网页用 browser 工具真的打开，照用户的做法点一遍、填一遍，关键的地方截图；没有 browser 工具就写脚本用本机的 Chromium 打开。命令行工具真的运行，看输出。每个工具结果末尾有一个证据编号，记结果时在 evidence 里填这一条用到的编号。不修改项目里的代码，试的时候要写的脚本和文件放到 /tmp。不往别的网站发布或发消息，不花钱。",
});

export const ACCEPTANCE_REPORT_DESCRIPTION = fixedPrompt({
  id: "tools.acceptance-report",
  purpose: "验收代理用的 acceptance_report 工具的描述：每条要求记一次结果，过没过都要附证据编号",
  usedBy: ["apps/agent-service/src/production-projects.ts"],
  layer: "tools",
  output: "free-text",
  text: "记下一条“怎样算做完”验出来的结果。requirement 是第几条；outcome 是 met（过了）、unmet（没过）或 unchecked（没验到）；reason 写你做了什么、看到了什么，没过的写清怎么能再看到这个问题；evidence 填工具结果末尾的证据编号，met 和 unmet 至少一个；证据本身要看得出结果，例如网页里的内容、截图、命令的输出，只有网址或文件路径的不够。同一条再记一次会换掉前一次。",
});

export const ACCEPTANCE_REPORT_EVIDENCE = templatePrompt({
  id: "tools.acceptance-report.evidence",
  purpose: "验收时每个工具结果末尾加的证据编号",
  usedBy: ["apps/agent-service/src/production-projects.ts"],
  layer: "tool-result",
  output: "free-text",
  segments: [text("[证据编号 "), slot("code"), text("]")],
});

export const ACCEPTANCE_REPORT_UNKNOWN_EVIDENCE = templatePrompt({
  id: "tools.acceptance-report.unknown-evidence",
  purpose: "记验收结果时填了不存在的证据编号",
  usedBy: ["apps/agent-service/src/production-projects.ts"],
  layer: "tool-result",
  output: "free-text",
  segments: [
    text("没有记下来：这次验收里没有这些证据编号："),
    slot("codes"),
    text("。填工具结果末尾写的编号；没有就先动手试，再记。"),
  ],
});

export const ACCEPTANCE_REPORT_MISSING_EVIDENCE = fixedPrompt({
  id: "tools.acceptance-report.missing-evidence",
  purpose: "记“过了”或“没过”却没有附证据",
  usedBy: ["apps/agent-service/src/production-projects.ts"],
  layer: "tool-result",
  output: "free-text",
  text: "没有记下来：met 和 unmet 都要附证据编号。先动手试，再记；没条件试的记 unchecked。",
});

export const ACCEPTANCE_REPORT_UNKNOWN_REQUIREMENT = fixedPrompt({
  id: "tools.acceptance-report.unknown-requirement",
  purpose: "记验收结果时填的条数不存在",
  usedBy: ["apps/agent-service/src/production-projects.ts"],
  layer: "tool-result",
  output: "free-text",
  text: "没有记下来：没有这一条，requirement 填“怎样算做完”里的序号。",
});

export const ACCEPTANCE_REPORT_RECORDED = templatePrompt({
  id: "tools.acceptance-report.recorded",
  purpose: "一条验收结果记下来以后的回话",
  usedBy: ["apps/agent-service/src/production-projects.ts"],
  layer: "tool-result",
  output: "free-text",
  segments: [text("第 "), slot("requirement"), text(" 条记下了。")],
});

export const PROJECT_LINE_CONTINUE = fixedPrompt({
  id: "projects.continue",
  purpose: "项目线上一次中途断了，程序叫电脑里的编程代理接着做的那条消息",
  usedBy: ["apps/agent-service/src/production-subthreads.ts"],
  layer: "last-user-message",
  output: "free-text",
  text: "上一次中途断了，最后一步可能没做完。先看 git 状态和文件现状，再从没做完的地方接着做，已经做完的不要重做；做完照任务说明交回结果。",
});

export const PROJECT_LINE_FAILED = templatePrompt({
  id: "projects.failed",
  purpose: "项目线连着几次都断了，程序告诉主对话它停在哪、原因代码是什么",
  usedBy: ["apps/agent-service/src/production-subthreads.ts"],
  layer: "last-user-message",
  output: "free-text",
  segments: [
    text("它的编程代理连着断了 "),
    slot("times"),
    text(" 次，已经停下，没有做完。电脑里的文件还在。先告诉用户没做完；要再试一次就用 "),
    slot("tool"),
    text(" 的 change 叫它接着做。"),
  ],
});

export const PROJECT_PI_INSTRUCTIONS = fixedPrompt({
  id: "projects.pi-instructions",
  purpose: "项目电脑里的编程代理系统提示末尾加的一段：它在哪、谁派的活、怎样交回",
  usedBy: ["apps/agent-service/src/production-projects.ts"],
  layer: "system",
  output: "free-text",
  text: "你在替用户做一个软件项目，活由用户的助理 Himawari 派给你。这台电脑只给这件活用，能上公网，装依赖、跑命令、改文件都不用问。项目放在当前文件夹；还没有 git 仓库就先建一个，每做完一小步就提交一次，临时文件写进 .gitignore。中途没有人回答你，需要取舍的自己按任务说明决定，并写进最后的交回里；花钱、往别的网站发布或发消息、删别人的数据，都不做，写进交回里等用户定。要一直开着的程序放到后台运行，不要占着命令不结束。自己跑过测试、亲手试过才算做完，没试过的照实说没试过。你交回以后，会有另一个没参与做的人从一份干净的代码开始，逐条动手验“怎样算做完”；他只看得到已经提交的内容，所以 README 里要写清怎么装、怎么启动、怎么跑测试。能在浏览器里打开的程序，还要把启动方式写进 .claude/launch.json 一起提交，用户在手机上点“打开”就靠它：格式和 Claude Code 桌面版的预览相同，version 写 0.0.1，configurations 里每个要启动的程序一项，写 name、runtimeExecutable、runtimeArgs、port，不在根目录的加 cwd；第一项是用户打开先看到的页面。命令要在刚取出来的代码上直接能成功，缺依赖就先装，程序监听的端口和 port 一致。别人的仓库里原来没有这个文件的，照样写好，但列进 .git/info/exclude，不提交。最后一条回答就是交回的结果：用简体中文写做成了什么、怎么打开或运行、逐条对照“怎样算做完”写做到没有、还有什么没做。",
});
