import { fixedPrompt, slot, templatePrompt, text } from "./entry.js";

const REVIEWS = "apps/agent-service/src/production-reviews.ts";
const REVIEW_ENDING = "apps/agent-service/src/production-review-ending.ts";
const MISSED = "apps/agent-service/src/production-missed-records.ts";

export const REVIEW_DUE_EVENT = templatePrompt({
  id: "inbox.review-due",
  purpose:
    "她给自己定的回顾到点时送进主对话的那件事的正文：这次专门看什么、当时为什么定这个时刻、用户立的规矩，以及回顾怎么做、结束前定下一次",
  usedBy: [REVIEWS],
  layer: "last-user-message",
  output: "free-text",
  segments: [
    text("你给自己定的回顾到了（定的时间："),
    slot("due"),
    text("；当时为什么定这个时刻："),
    slot("basis"),
    text("）。\n"),
    slot("focus"),
    text(
      "\n有用户现在该知道、该拿主意、或你有把握能替他办的，先把能做的准备做完（查清楚、写好草稿、你自己这边能撤回的先做），再用 user_notify 说，带上为什么现在说，下一步用 reply_options_create 做成点一下就办；没有就不出声，最后写一句你这次看了什么、为什么不说。宁可闭嘴：拿不准、不要紧的不出声。\n这次专门看的每件事都要有个结果：现在说，现在先替用户办（要查很多、跑很多步的，用 subthread_open 开到后台办，started_by 填 self，办好了会再叫你来决定说不说），或者确认用户已经办好、说过不用管。没查过就推到下一次不算结果，没有新邮件、新消息也不算结果：要看这件事现在有没有着落、再晚一点用户还来不来得及办。用户只说其中一件不用管的，别的照样看。只有晚一点说对用户更好、而且到那时用户还来得及办，才推到下一次，并写明为什么。\n结束前用 review_schedule 定下一次回顾，定在什么时候、看什么，按接下来的安排判断；正在跟的事各自定在该看的时刻。\n用户最近反复纠正你同一种说话方式、判断或主动程度的，可以用 soul_propose 提议改 Soul；没有就不提。\n再看上次回顾以来你做完的事：有没有以后还会再做、步骤多、走了弯路才找到对的做法、或者用户纠正过做法的。有就先看已有的技能，再用 skill_write 的 propose 提出来，能改进旧的就不新建，不用为这个开口；没有就不提，不要凑数。\n再看上次回顾以来用户问过你的话，一句句过：有没有哪件事你当时早就知道、本该先开口，却等用户问了才说？有就每件用 missed_record 记一条，不用为这个开口。答话时已经记过的、用户问之前你已经主动提醒过的（当时回一句“记下了”、问了你才答的，都不是提醒过）、你本来不知道的、问的时候还没到该提醒的时候的、用户来查的是没有日子的资料（例如地址、尺码）的，都不算；没有就不记，不要凑数。",
    ),
    slot("owed"),
    slot("rules"),
  ],
});

export const REVIEW_FOCUS_WHOLE = fixedPrompt({
  id: "inbox.review-due.whole",
  purpose: "回顾没有专门要看的事时，正文里说怎么把整体过一遍的那段",
  usedBy: [REVIEWS],
  layer: "last-user-message",
  output: "free-text",
  text: "现在没有新事。把你对用户的整体了解过一遍：接下来几天有什么要发生、有什么截止、有什么用户说过还没下文、有什么你能替他做的。",
});

export const REVIEW_FOCUS_ABOUT = templatePrompt({
  id: "inbox.review-due.about",
  purpose: "回顾带着专门要看的事时，正文里写这件事并要她顺带把整体过一遍的那段",
  usedBy: [REVIEWS],
  layer: "last-user-message",
  output: "free-text",
  segments: [
    text("这次专门看："),
    slot("about"),
    text(
      "\n先看这件事现在怎么样了；再顺带把你对用户的整体了解过一遍：接下来几天有什么要发生、有什么截止、有什么用户说过还没下文、有什么你能替他做的。",
    ),
  ],
});

export const REVIEW_RULES = templatePrompt({
  id: "inbox.review-due.rules",
  purpose: "回顾正文最后附上的用户立的规矩：排回顾的时刻和开不开口都照它们办",
  usedBy: [REVIEWS],
  layer: "last-user-message",
  output: "free-text",
  segments: [text("\n用户立过这些规矩，排时刻和开不开口都照它们办：\n"), slot("rules")],
});

export const REVIEW_LAUNCH_BASIS = fixedPrompt({
  id: "inbox.review-due.launch-basis",
  purpose: "回顾功能上线时系统交的第一次回顾，代替“为什么定这个时刻”的一句",
  usedBy: [REVIEWS],
  layer: "last-user-message",
  output: "free-text",
  text: "这是回顾功能上线后的第一次回顾，是系统交的，不是你定的",
});

export const REVIEW_CARRIED_ON_BASIS = templatePrompt({
  id: "inbox.review-due.carried-on-basis",
  purpose:
    "上一次回顾结束后一个回顾都没排、用户也没有撤销时，程序补上的那一次，代替“为什么定这个时刻”的一句",
  usedBy: [REVIEWS],
  layer: "last-user-message",
  output: "free-text",
  segments: [
    text("上一次回顾（定的时间："),
    slot("last"),
    text("）过去以后没有定下一次，那次要看的事也可能没看完，所以系统补上这一次，不是你定的"),
  ],
});

export const REVIEW_ENDING_CHECK = templatePrompt({
  id: "reviews.ending.check",
  purpose:
    "回顾那一轮要结束了，却没有告诉过用户、没有定下新的回顾、没有记过漏说、或者没有提议过存技能时，把系统记录的事实给它看一次，让说了却没做的事真的做、忘了记的漏说补上、该存的做法提出来",
  usedBy: [REVIEW_ENDING],
  layer: "last-user-message",
  output: "free-text",
  segments: [
    text("结束这次回顾之前，和系统的记录对一下。这一轮真正做成的步骤只有："),
    slot("done"),
    text("。"),
    slot("untold"),
    slot("unscheduled"),
    text(
      "\n你刚才的话里说已经做了、这里却没有的，都没有发生：现在就用工具真的做，不要只改口。本来就决定不出声、本来就不用再定的，不用因为这句话改主意，也不用补做什么，照实写一句就结束。",
    ),
    slot("missed"),
    slot("unproposed"),
  ],
});

export const REVIEW_ENDING_UNTOLD = fixedPrompt({
  id: "reviews.ending.untold",
  purpose: "回顾结束前核对时，这一轮没有成功的 user_notify 就陈述这个事实",
  usedBy: [REVIEW_ENDING],
  layer: "last-user-message",
  output: "free-text",
  text: "\n没有成功的 user_notify，用户这一轮什么都没收到。",
});

export const REVIEW_ENDING_UNRECORDED = fixedPrompt({
  id: "reviews.ending.unrecorded",
  purpose:
    "回顾结束前核对时，这一轮没有成功的 missed_record 就陈述这个事实，让它再看一遍有没有忘了记的漏说",
  usedBy: [REVIEW_ENDING],
  layer: "last-user-message",
  output: "free-text",
  text: "\n没有成功的 missed_record，这一轮没有记漏说。先放下刚才的结论，把上次回顾以来用户问过你的话一句句核对三件事：问的是什么事；本该在什么时候提醒用户，要说得出是哪天的早上还是晚上；用户问之前，你有没有不等问就先说过，说过的要找得出是哪一条。该提醒的时候在用户问之前已经到了、你那时已经知道、又找不出先说过的那一条，就是漏说，现在每件用 missed_record 补记一条。这件事是用户自己告诉你的也算；中间没人叫醒你也算，因为你当时可以给自己定一次回顾；用户问的时候还来得及也算。用户告诉你时你回的“记下了”、用户问了你才答的，都不是提醒过。该提醒的时候还没到的、说不出该在什么时候提醒的（例如用户来查地址、尺码）、你本来不知道的、答话时已经记过的，不算漏说；核对完没有就不用记，不要因为这句话凑一条。",
});

export const REVIEW_ENDING_UNPROPOSED = fixedPrompt({
  id: "reviews.ending.unproposed",
  purpose:
    "回顾结束前核对时，这一轮没有成功的 skill_write 就陈述这个事实，让它逐件看做完的事里有没有该存成技能的做法",
  usedBy: [REVIEW_ENDING],
  layer: "last-user-message",
  output: "free-text",
  text: "\n没有成功的 skill_write，这一轮没有提议存技能。把上次回顾以来你做完的事一件件数出来，你自己定时反复做的那种（连这一轮刚做的）也算，每件核对三样：以后还会不会再做；是不是要好几步、走过弯路，或者用户纠正过做法；现有的技能里有没有写它怎么做。以后还会做、第二样里占了一样、技能里又没写或者写旧了的，现在就用 skill_write 的 propose 提出来。步骤只写在文件、记忆或对话里的，不算已经存成技能。只做这一次的、一两步就做完的、提过而试了并不更好的、用户说过不要的，都不提；核对完没有就不用提，写一句看了哪几件，不要因为这句话凑一个。",
});

export const REVIEW_ENDING_UNSCHEDULED = templatePrompt({
  id: "reviews.ending.unscheduled",
  purpose:
    "回顾结束前核对时，这一轮没有成功的 review_schedule 就陈述这个事实，并列出真正排着的回顾",
  usedBy: [REVIEW_ENDING],
  layer: "last-user-message",
  output: "free-text",
  segments: [
    text("\n没有成功的 review_schedule，这一轮没有定下新的回顾。现在真正排着的只有这些：\n"),
    slot("board"),
  ],
});

export const REVIEW_TASK_WHOLE = fixedPrompt({
  id: "timers.review.whole",
  purpose: "任务清单里一条没有专门要看的事的回顾，用户看到的“要做的事”",
  usedBy: [REVIEWS],
  layer: "last-user-message",
  output: "free-text",
  text: "把整体情况过一遍，看有没有你该知道或该拿主意的事",
});

export const TOOL_REVIEW_SCHEDULE = fixedPrompt({
  id: "tools.review-schedule",
  purpose:
    "review_schedule 工具的描述：她给自己定一次回顾，到点在主对话里看全部上下文再决定要不要开口；跟进也用它",
  usedBy: [REVIEWS],
  layer: "tools",
  output: "free-text",
  text: "给自己定一次回顾：到点时系统叫醒你，在这个主对话里看得到全部历史和记忆，你再判断有没有用户该知道、该拿主意或你能替他办的事。事情出现的那一轮就定，不管那一轮是用户发起的还是外来的：用户说了火车票开售日，同一轮就给开售那天定一个 about 写着这件事的回顾；你说过“回头再说”的事、有截止的事、你答应盯着的事都一样，这样要紧的事不靠以后从长对话里翻出来。每次回顾结束前也用它定下一次。at 填时刻，带时区偏移，例如 2026-12-20T08:30:00+09:00，要在将来；隔多久、定在几点由你按接下来的安排和用户立的规矩判断。about 写这次专门看什么，不填就是把整体过一遍。basis 写凭什么定这个时刻，引用用户的哪几句话或记忆里的哪几条，要具体。用户在任务清单里看得到你排的每一次回顾和它的 basis，能撤销。你自己想到的跟进都用这个，不用 scheduled_task_create。",
});

export const TOOL_RESULT_REVIEW_REJECTED = fixedPrompt({
  id: "tools.result.review.rejected",
  purpose: "review_schedule、missed_record 被拒绝时给模型的说明",
  usedBy: ["apps/agent-service/src/production-runtime-tools.ts"],
  layer: "tools",
  output: "free-text",
  text: "没有记下，error 写了原因。参数不对的，problems 里每一条的 field 是哪一栏、problem 是哪里不对：missing 是没填，not_for_this_action 是没有这一栏、要去掉，not_allowed_value 是写的内容不合要求。REVIEW_TIME_NOT_FUTURE 是 at 不在将来，at 要带时区。owner_messages 不对，是没有引用任何依据，或者引用的不是用户在主对话里发的消息；memories 不对，是没有这个编号的记忆。照着改好，马上再调用一次；不要编造编号，没记成就不要说已经记下、已经定好。",
});

export const REVIEW_BOARD_HEADER = fixedPrompt({
  id: "reviews.board.header",
  purpose: "主对话最后一条消息里列出她排着的回顾的开头",
  usedBy: [REVIEWS],
  layer: "last-user-message",
  output: "free-text",
  text: "【排着的回顾】你给自己定的、还没到的回顾（用户在任务清单里看得到，也能撤销）：",
});

export const REVIEW_BOARD_LINE = templatePrompt({
  id: "reviews.board.line",
  purpose: "排着的回顾里的一行：时刻、看什么、是否被用户暂停",
  usedBy: [REVIEWS],
  layer: "last-user-message",
  output: "free-text",
  segments: [text("- "), slot("due"), text("："), slot("about"), slot("paused")],
});

export const REVIEW_BOARD_WHOLE = fixedPrompt({
  id: "reviews.board.whole",
  purpose: "排着的回顾里没有专门要看的事的那一条，代替“看什么”的一句",
  usedBy: [REVIEWS],
  layer: "last-user-message",
  output: "free-text",
  text: "把整体过一遍",
});

export const REVIEW_BOARD_PAUSED = fixedPrompt({
  id: "reviews.board.paused",
  purpose: "排着的回顾里被用户暂停的那一条后面加的说明",
  usedBy: [REVIEWS],
  layer: "last-user-message",
  output: "free-text",
  text: "（用户暂停了，到点不会叫醒你）",
});

export const REVIEW_BOARD_NONE = fixedPrompt({
  id: "reviews.board.none",
  purpose: "她一个回顾都没排时，主对话最后一条消息里陈述这个事实的一句",
  usedBy: [REVIEWS],
  layer: "last-user-message",
  output: "free-text",
  text: "【排着的回顾】你现在没有给自己排回顾。",
});

export const TOOL_MISSED_RECORD = fixedPrompt({
  id: "tools.missed-record",
  purpose:
    "missed_record 工具的描述：用户问到一件事、她发现自己早就知道而本该早点主动说时记一条漏说",
  usedBy: [MISSED],
  layer: "tools",
  output: "free-text",
  text: "记一条漏说：用户问到一件事，你回答时发现这件事你早就知道，本该早点主动告诉用户（例如用户问“今天有啥要注意的”，你列出的事里有几件几天前就知道了）。是不是本该早说由你判断，每件该早说的事记一条，照常回答用户，不用在回答里提这条记录。what 写是哪件事；owner_messages 填你最早从用户哪几条消息知道的，用消息编号；memories 填从记忆里哪几条知道的，用记忆编号；两项至少填一项，系统只核对它们真实存在。should_have_said 写本该什么时候说，例如“12-14 早上知道截止日的那一轮”。最近的漏说记录会和“不该做”记录一起附在每轮最后，开口前两边都对照。",
});

export const MISSED_BOARD_HEADER = fixedPrompt({
  id: "missed.board.header",
  purpose: "主对话最后一条消息里的漏说记录开头：她最近记下的本该早说却没说的事",
  usedBy: [MISSED],
  layer: "last-user-message",
  output: "free-text",
  text: "【漏说记录】你最近记下的、本该早点主动说却等用户问了才说的事（用户看不到这一块，回用户时不要提）。开口之前对照一遍：同一类事这次该不该早点说，由你判断；和“不该做”记录一起看，两边都别犯。",
});

export const MISSED_BOARD_LINE = templatePrompt({
  id: "missed.board.line",
  purpose: "漏说记录里的一行：日期、哪件事、本该什么时候说",
  usedBy: [MISSED],
  layer: "last-user-message",
  output: "free-text",
  segments: [
    text("- "),
    slot("date"),
    text(" 记下：“"),
    slot("what"),
    text("”，本该在“"),
    slot("when"),
    text("”说。"),
  ],
});
