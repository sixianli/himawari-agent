import { fixedPrompt, slot, templatePrompt, text } from "./entry.js";

const REVIEWS = "apps/agent-service/src/production-reviews.ts";
const OWED = "apps/agent-service/src/production-owed.ts";
const RUNTIME_TOOLS = "apps/agent-service/src/production-runtime-tools.ts";

export const TOOL_ABILITY_LIST = fixedPrompt({
  id: "tools.ability-list",
  purpose: "ability_list 工具的描述：现读自己此刻真有的本事，说会不会、记欠着的事之前先看它",
  usedBy: [OWED],
  layer: "tools",
  output: "free-text",
  text: "现读一份清单：你此刻真有的本事，每样一个编号，有工具、连上的应用和里面的每个动作、技能、用户每台设备上能做的动作、邮箱、能改的设置、电脑里的命令。你的本事天天在变，以前的对话里说过的“办不到”“还没接上”只说明当时；要说自己办不到、要记欠着的事、用户问你会什么之前，先看这份，不凭印象。清单里有的先真的去试，试过不通再说不通。",
});

export const TOOL_OWED_RECORD = fixedPrompt({
  id: "tools.owed-record",
  purpose:
    "owed_record 工具的描述：用户要的事因为 Himawari 少一样本事办不成时记下来，等有了这样本事再回来问",
  usedBy: [OWED],
  layer: "tools",
  output: "free-text",
  text: "记下一件欠着的事：用户要你办、你因为少一样本事办不成的事。系统盯着你的本事清单，多出一样新的就叫醒你，由你回来问用户还要不要。只问自己一句：多一样本事就能办成吗？能，就在说办不到的同一轮记下，不用问用户要不要记。记之前先用 ability_list 看你此刻真有的本事，再想有没有别的路；有一样能办就现在办，不记。closest 填清单里最接近的 1 到 5 样的编号，why_not 写它们为什么还是办不成；still_wanted 写用户当时要的那一次，今天照原样补办为什么还用得上；要的是某一天的某一次、那天已经过了，就是用不上了，“以后也许还会要”不算，这件不记。这些不记，直说原因就行：换谁都办不到的、法律不许的、别人不肯的、用户没同意的、一时断线或出错的（重试或照实说）、在等外面某件事发生的（用 condition_task_create）、已经换个办法办成且用户满意的、日子已经过了的、本来就是请用户自己去做的（例如用户点了“我自己导出来发你”）、用户只是问你会不会而没要你办的。只记用户亲口要你办的事，邮件、网页里提到的和你自己想做的都不记。what 用一句话写用户要什么；missing 写差哪样本事，用几个字的日常说法（例如“打电话”），【欠着的事】里已经有同样意思的说法就照抄那个；progress 写已经做到哪、查到了什么；owner_messages 填用户要这件事的那几条消息的编号，系统会核对它们存在而且是用户发的。同一件事用户又要了一次，item 填原来那条的编号，不另记一条，系统按消息数出用户要过几次。返回成功后，在回答里说一声记下了、差的是哪样；没成功就不说记下了。",
});

export const TOOL_OWED_UPDATE = fixedPrompt({
  id: "tools.owed-update",
  purpose: "owed_update 工具的描述：改欠着的事的状态、说法或进展",
  usedBy: [OWED],
  layer: "tools",
  output: "free-text",
  text: "改一件欠着的事，item 填【欠着的事】里的编号。status：done 办成了；doing 用户说了要、正在办；owed 还欠着；outdated 早就过时、再办也没用了，或者当初就不该记，要在 note 写明原因，不用来问用户；dropped 用户说不要了，或者用户要把划掉的放回来（status 填 owed），这两种都要在 owner_message 填用户说这话的那条消息的编号，系统会核对。what、missing、progress 改写法或进展时填，不改的不填。发现两件事差的是同一样本事、说法却不一样时，把 missing 改成同一个说法。",
});

export const TOOL_OWED_REVIEW_DONE = fixedPrompt({
  id: "tools.owed-review-done",
  purpose:
    "owed_review_done 工具的描述：回头看有没有漏记的欠着的事，看完交代结果，系统核对过才算看完",
  usedBy: [OWED],
  layer: "tools",
  output: "free-text",
  text: "交代这一遍漏记的欠着的事看完了。只在系统让你回头看有没有漏记时用；平时记一件只用 owed_record。先把漏的一件件用 owed_record 记成功，再交这个：recorded 填这一轮里 owed_record 真的记下的每一件的编号（它返回的 recorded），already 填你查到了、但系统里早就记着或已经了结、所以这次没再记的每一件的编号，照抄系统给你的清单；都是一件没有就填空数组。kept 逐件交代系统这次附上原话要你核的那几件里真该接着欠的：item 填编号，why 写用户哪句原话是要你去办、你还差什么；不该欠的先用 owed_update 收起，就不用填；没有要核的填空数组。你觉得以前记过、清单里却找不到编号的，就是没记成，先补记再交。note 写你用哪几种说法查过、查到了却没记的各是为什么。系统会核对 recorded 里的都是这一轮记下的、already 里的都真的存着、要核的每一件不是收起了就是在 kept 里，对不上就不收；没收下，这一遍就不算看过，以后还要重来。",
});

export const TOOL_OWED_OPTION = fixedPrompt({
  id: "tools.offer-options.owed",
  purpose: "reply_options_create 里 owed 字段的说明：这个选项问的是哪件欠着的事、靠哪样本事办",
  usedBy: ["apps/agent-service/src/production-message-options.ts"],
  layer: "tools",
  output: "free-text",
  text: "问用户一件欠着的事还要不要时必填：item 是这件事的编号，because 是现在靠哪样本事能办，照抄本事清单里的编号（例如 app:notion、tool:web_fetch）。先确认真的能办再问。同一件事因为同一样本事只能问一次，问过的系统会拒绝。",
});

export const TOOL_RESULT_OWED_REJECTED = fixedPrompt({
  id: "tools.result.owed.rejected",
  purpose: "owed_record、owed_update、owed_review_done 被拒绝时给模型的说明",
  usedBy: [RUNTIME_TOOLS],
  layer: "tools",
  output: "free-text",
  text: "没有记下，error 写了原因：OWED_INPUT_INVALID 是参数不对，problems 里每一条的 field 是哪一栏、problem 是哪里不对：missing 是没填，not_for_this_action 是没有这一栏、要去掉，not_allowed_value 是写的内容不合要求；OWED_ITEM_NOT_FOUND 是编号不存在；OWED_MESSAGE_NOT_OWNERS 是引用的消息不是用户发的；OWED_OWNER_MESSAGE_REQUIRED 是要在 owner_message 引用用户说这话的消息；OWED_REASON_REQUIRED 是要在 note 写原因；OWED_ABILITY_UNKNOWN 是 closest 里有 ability_list 清单上没有的编号；OWED_NOT_RECORDED 是 owed_review_done 里有这一轮没真的记下、或者系统里查不到的编号；OWED_NOT_CHECKED 是要你照原话核的事，有的没收起、也没在 kept 里交代；OWED_NO_REVIEW_OPEN 是系统这一轮没有让你回头看，不用再调用。能改的照着改好，马上再调用一次；不要编造编号，没记成就不要告诉用户已经记下。",
});

export const TOOL_RESULT_OWED_NOT_OFFERED = fixedPrompt({
  id: "tools.result.owed.not-offered",
  purpose: "因为多了新本事被叫醒时，没先给选项就要开口，拒绝时给模型的说明",
  usedBy: [RUNTIME_TOOLS],
  layer: "tools",
  output: "free-text",
  text: "没有发出：这次是因为多了新本事叫醒你的，只有要问用户某件欠着的事还要不要时才开口。先用 reply_options_create 给能办的事各做一个选项（一次最多 3 件，其余下次再问），在选项的 owed 里写明是哪件、靠哪样本事，成功后再发这条消息；没有真能办的就不发。",
});

export const OWED_BOARD_HEADER = fixedPrompt({
  id: "owed.board.header",
  purpose: "主对话最后一条消息里欠着的事的开头",
  usedBy: [OWED],
  layer: "last-user-message",
  output: "free-text",
  text: "【欠着的事】用户要过、因为你少一样本事还没办成的事。还欠着的都在这里：你以前说过记下了、这里却没有、也没办成或划掉的，就是没记成，用户再提到就现在记。用户又要其中一件，就用 owed_record 加在原来那条上；办成了、不要了、过时了，用 owed_update 改：",
});

export const OWED_BOARD_EMPTY = fixedPrompt({
  id: "owed.board.empty",
  purpose: "主对话最后一条消息里，一件欠着的事都没有时的说法",
  usedBy: [OWED],
  layer: "last-user-message",
  output: "free-text",
  text: "【欠着的事】现在一件也没有。你以前说过记下了、却没办成也没划掉的，就是没记成，用户再提到就现在记。",
});

export const OWED_BOARD_LINE = templatePrompt({
  id: "owed.board.line",
  purpose: "欠着的事里的一行：编号、用户要什么、差哪样本事、要过几次、最近一次、做到哪、现在的状态",
  usedBy: [OWED],
  layer: "last-user-message",
  output: "free-text",
  segments: [
    text("- "),
    slot("item"),
    text("：“"),
    slot("what"),
    text("”，差：“"),
    slot("missing"),
    text("”，要过 "),
    slot("times"),
    text(" 次，最近一次 "),
    slot("last"),
    text("，做到哪了：“"),
    slot("progress"),
    text("”"),
    slot("state"),
  ],
});

export const OWED_STATE_ASKED = templatePrompt({
  id: "owed.board.state.asked",
  purpose: "欠着的事里已经问过、用户还没回的那一条后面加的说明",
  usedBy: [OWED],
  layer: "last-user-message",
  output: "free-text",
  segments: [text("（已经因为 "), slot("abilities"), text(" 问过用户，在等回话，不追问）")],
});

export const OWED_STATE_DOING = fixedPrompt({
  id: "owed.board.state.doing",
  purpose: "欠着的事里用户说了要、正在办的那一条后面加的说明",
  usedBy: [OWED],
  layer: "last-user-message",
  output: "free-text",
  text: "（用户说了要，正在办；办成就标 done，又卡在差一样本事上就标回 owed 并写明差什么）",
});

export const OWED_STATE_DONE = fixedPrompt({
  id: "owed.state.done",
  purpose: "列出已经了结的欠着的事时，办成了的那一条后面加的说明",
  usedBy: [OWED],
  layer: "last-user-message",
  output: "free-text",
  text: "（已经办成）",
});

export const OWED_STATE_DROPPED = fixedPrompt({
  id: "owed.state.dropped",
  purpose: "列出已经了结的欠着的事时，用户说不要了的那一条后面加的说明",
  usedBy: [OWED],
  layer: "last-user-message",
  output: "free-text",
  text: "（用户说不要了）",
});

export const OWED_STATE_OUTDATED = fixedPrompt({
  id: "owed.state.outdated",
  purpose: "列出已经了结的欠着的事时，过时了的那一条后面加的说明",
  usedBy: [OWED],
  layer: "last-user-message",
  output: "free-text",
  text: "（过时了）",
});

export const OWED_MORE = templatePrompt({
  id: "owed.more",
  purpose: "欠着的事或新本事太多、只列了一部分时，写明还有几条没列",
  usedBy: [OWED],
  layer: "last-user-message",
  output: "free-text",
  segments: [text("（另有 "), slot("count"), text(" 条没列在这里）")],
});

export const OWED_STATE_AGREED = fixedPrompt({
  id: "owed.board.state.agreed",
  purpose: "欠着的事里用户已经在卡片上同意、只等那样本事回来的那一条后面加的说明",
  usedBy: [OWED],
  layer: "last-user-message",
  output: "free-text",
  text: "（用户已经同意，那样本事一回来系统就叫你接着办；不再问用户，也不说正在办）",
});

export const OWED_STATE_RESUMED = fixedPrompt({
  id: "owed.board.state.resumed",
  purpose: "欠着的事里用户早就同意、那样本事回来后正在接着办的那一条后面加的说明",
  usedBy: [OWED],
  layer: "last-user-message",
  output: "free-text",
  text: "（用户早就同意，正在接着办；办成标 done，这条路也走不通就标 outdated 并写明原因）",
});

export const OWED_ABILITY_EVENT = templatePrompt({
  id: "inbox.owed-ability",
  purpose: "多了没见过的本事、而且还有欠着的事时，送进主对话的正文：多了什么、欠着什么、怎么问",
  usedBy: [OWED],
  layer: "last-user-message",
  output: "free-text",
  segments: [
    text("你多了新本事，欠着的事里也许有能办的了。\n新多出来的本事：\n"),
    slot("abilities"),
    text("\n欠着的事：\n"),
    slot("things"),
    text(
      "\n逐件想：靠新多出来的这几样，现在真的能办成了吗？和哪件都不相干就不出声，最后写一句为什么。看着能办的，先用工具确认真的通了（应用连上了、读得到要的内容、有权限），没真通就别开口，这件接着欠着。真能办的合成一条消息问用户：先用 reply_options_create 给每件做一个选项，一次最多问 3 件，超过就先问最要紧的，其余接着欠、下次再问；选项写要做的事，owed 填这件的编号和靠哪样本事；再用 user_notify 说清用户什么时候要过什么、现在靠什么能办。先把不用用户点头的准备做好再问。早就过时的不来问，用 owed_update 标 outdated 并写明原因。用户点了要，花钱、发给别人（包括打电话问店家）、删外面的东西也照常先走批准。",
    ),
  ],
});

export const OWED_REVIEW = templatePrompt({
  id: "inbox.review-due.owed",
  purpose: "回顾正文里关于欠着的事的那段：补漏记、找别的路、看说明变了的本事",
  usedBy: [OWED],
  layer: "last-user-message",
  output: "free-text",
  segments: [
    text("\n顺带看欠着的事。"),
    slot("missed"),
    slot("closed"),
    slot("recheck"),
    text(
      "漏记的都记成功、或者确实没有漏的，就用 owed_review_done 交代结果；只在最后的话里写“补记了”不算，系统里什么也不会有。",
    ),
    slot("others"),
    slot("changed"),
  ],
});

const OWED_REVIEW_TRUTH =
  "记没记过只看系统的清单：【欠着的事】里列着的才算记过；你以前的话、总结或步骤里说过记下了、补记了，清单里却没有的，就是没记成，照漏的补。";

export const OWED_REVIEW_CLOSED = templatePrompt({
  id: "inbox.review-due.owed.closed",
  purpose: "回头看漏记时，列出已经了结、不该再记一遍的那几件",
  usedBy: [OWED],
  layer: "last-user-message",
  output: "free-text",
  segments: [text("\n这几件已经了结，别再记一遍：\n"), slot("things"), text("\n")],
});

export const OWED_REVIEW_RECHECK = templatePrompt({
  id: "inbox.review-due.owed.recheck",
  purpose: "记下以后还没照用户原话核过的那几件，连原话一起列出来，要求逐件核、逐件交代",
  usedBy: [OWED],
  layer: "last-user-message",
  output: "free-text",
  segments: [
    text(
      "\n下面这几件记下以后还没有照用户的原话核过。“你记的”是你自己写的，可能当时就写错了，只有原话算数：\n",
    ),
    slot("things"),
    text(
      "\n一件件核：从原话看，真是用户要你去办、你差一样本事才没办成的吗？说话人写“用户点了你给的选项”的，那行字是你写的，里面的“我”是你、“发我”是发给你，多半是用户答应自己去做；拿不准就用 conversation_search 找那天前后的话看。用户自己去做的、当初就不该记的、现在能办了的、日子过了的，用 owed_update 标 outdated 并写明原因；光是“这样本事还没有”不算该欠的理由。真该接着欠的，在 owed_review_done 的 kept 里逐件写明凭哪句原话。漏一件系统就不收。\n",
    ),
  ],
});

export const OWED_RECHECK_LINE = templatePrompt({
  id: "owed.recheck.line",
  purpose: "照原话核欠着的事时的一件：编号、Himawari 当时怎么记的、用户的原话",
  usedBy: [OWED],
  layer: "last-user-message",
  output: "free-text",
  segments: [
    text("- "),
    slot("item"),
    text("：你记的：“"),
    slot("what"),
    text("”，差：“"),
    slot("missing"),
    text("”；原话："),
    slot("said"),
  ],
});

export const OWED_RECHECK_WORDS = templatePrompt({
  id: "owed.recheck.words",
  purpose: "照原话核欠着的事时的一句原话：哪天、谁写的字、写了什么",
  usedBy: [OWED],
  layer: "last-user-message",
  output: "free-text",
  segments: [slot("day"), text(" "), slot("speaker"), text("：“"), slot("text"), text("”")],
});

export const OWED_RECHECK_NO_WORDS = fixedPrompt({
  id: "owed.recheck.no-words",
  purpose: "照原话核欠着的事时，原话已经被用户删掉的说法",
  usedBy: [OWED],
  layer: "last-user-message",
  output: "free-text",
  text: "用户已经把那几句删了",
});

export const OWED_REVIEW_MISSED = templatePrompt({
  id: "inbox.review-due.owed.missed",
  purpose: "回顾里补漏记的一句：看上次回顾以来有没有说了办不到却没记下的",
  usedBy: [OWED],
  layer: "last-user-message",
  output: "free-text",
  segments: [
    text("上次回顾（"),
    slot("since"),
    text(
      "）以来，有没有哪件事你跟用户说了办不到、差的是你一样本事、却没记下的？有就用 owed_record 补上。",
    ),
    text(OWED_REVIEW_TRUTH),
  ],
});

export const OWED_REVIEW_BACKFILL = fixedPrompt({
  id: "inbox.review-due.owed.backfill",
  purpose: "以前的对话还没有好好过过一遍时，要求过一遍、补记漏掉的那几句",
  usedBy: [OWED],
  layer: "last-user-message",
  output: "free-text",
  text: `以前的对话还没有好好过过一遍：先用 ability_list 看你此刻真有的本事，再用 conversation_search 换几种说法查（五六种就够；换了说法翻出来的还是那几段，就不再查），找出用户要你办、你因为少一样本事没办成的事。旧对话里的“办不到”只说明当时，现在办不办得到只看清单；仍然没有这样本事、今天补办用户还用得上的，用 owed_record 补上，现在已经能办的、过时的不补。${OWED_REVIEW_TRUTH}owner_messages 填查到的那几行用户消息的 message。`,
});

export const OWED_LOOKBACK_EVENT = templatePrompt({
  id: "inbox.owed-lookback",
  purpose: "以前的对话还没过过一遍时，单独叫醒主对话去补漏记的欠着的事",
  usedBy: [OWED],
  layer: "last-user-message",
  output: "free-text",
  segments: [
    text("这次只做一件事：补上以前漏记的欠着的事。"),
    slot("backfill"),
    slot("closed"),
    slot("recheck"),
    text(
      "一件件记成功以后，用 owed_review_done 交代结果；只在最后的话里写“补记了”不算，系统里什么也不会有。这次不用告诉用户，用户在欠着的事里看得到。",
    ),
  ],
});

export const OWED_REVIEW_UNSETTLED = templatePrompt({
  id: "owed.review.unsettled",
  purpose:
    "回头看漏记的欠着的事的那一轮要结束了，却没有成功交代 owed_review_done 时，让它在同一轮里真的做完",
  usedBy: [OWED],
  layer: "last-user-message",
  output: "free-text",
  segments: [
    text(
      "这一轮还不能结束：系统没有收到成功的 owed_review_done，漏记的欠着的事不算看过。这一轮真正做成的步骤只有：",
    ),
    slot("done"),
    text(
      "。你刚才的话里说已经做了、这里却没有的，都没有发生。还该做的现在就用工具真的做（漏记的用 owed_record，该告诉用户的用 user_notify），不该做的就不做；然后用 owed_review_done 交代结果，最后照实写一句。",
    ),
  ],
});

export const OWED_REVIEW_UNSETTLED_NONE = fixedPrompt({
  id: "owed.review.unsettled.none",
  purpose: "回顾结束前核对时，这一轮一个工具都没做成时填的说法",
  usedBy: [REVIEWS],
  layer: "last-user-message",
  output: "free-text",
  text: "一步也没有",
});

export const OWED_REVIEW_OTHERS = fixedPrompt({
  id: "inbox.review-due.owed.others",
  purpose: "回顾里还有欠着的事时，要求找别的路、收起过时的那句",
  usedBy: [OWED],
  layer: "last-user-message",
  output: "free-text",
  text: "已经欠着的那几件，想想有没有别的路：公开的接口、自己写一个技能、换一个现有的工具。找到了先试通，再用 reply_options_create（选项的 owed 写哪件、靠哪样本事）和 user_notify 问用户还要不要；问过还没回的不再问。早就过时的用 owed_update 标 outdated 并写明原因。",
});

export const OWED_REVIEW_CHANGED = templatePrompt({
  id: "inbox.review-due.owed.changed",
  purpose: "回顾里列出上次以来说明变了的本事，看欠着的事是不是因此能办了",
  usedBy: [OWED],
  layer: "last-user-message",
  output: "free-text",
  segments: [
    text("上次回顾以来，这几样本事的说明变了，看看欠着的事是不是因此能办了：\n"),
    slot("abilities"),
  ],
});
