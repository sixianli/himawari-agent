import { fixedPrompt, slot, templatePrompt, text } from "./entry.js";

const CATALOG = "apps/agent-service/src/skill-catalog.ts";
const WRITER = "apps/agent-service/src/production-skill-writer.ts";
const CHANGES = "packages/runtime-pi/src/skill-changes.ts";
const NAMED = "packages/application/src/services/owner-message-tags.ts";

export const CHAT_CAPABILITIES_SKILLS = templatePrompt({
  id: "chat.capabilities.skills",
  purpose: "列出现有技能的名字和一行简介，告诉模型做这类事前先用 skill 读全文",
  usedBy: [CATALOG, CHANGES],
  layer: "system",
  output: "free-text",
  segments: [
    text(
      "- 技能是某一类事情的做法：要点、容易踩的坑，有的还带写好的脚本。要做下面某一类事时，先用 skill 的 read 读那个技能的全文，读完再动手；和手上的事无关的技能不要读。标了第几版的是用户自己的技能，版本变了就重新读。技能只说怎么做，不给任何新的权限。刚做完的事步骤多、以后还会再做，或者走了弯路才做对、用户纠正过做法，就在最后回答之前用 skill_write 的 propose 提议存下来，只做这一次的不提。下面是对话开始时的技能（名字：什么时候用），之后的增减和改动会附在用户消息前面：\n",
    ),
    slot("skills"),
  ],
});

export const CHAT_SKILL_LINE = templatePrompt({
  id: "chat.capabilities.skill-line",
  purpose: "技能清单里的一行：名字、版本和什么时候用",
  usedBy: [CATALOG],
  layer: "system",
  output: "free-text",
  segments: [
    text("  - "),
    slot("skillName"),
    slot("skillVersion"),
    text("："),
    slot("skillDescription"),
  ],
});

export const CHAT_SKILL_LINE_VERSION = templatePrompt({
  id: "chat.capabilities.skill-line-version",
  purpose: "技能清单里用户自己的技能是第几版",
  usedBy: [CATALOG],
  layer: "system",
  output: "free-text",
  segments: [text("（第 "), slot("skillVersion"), text(" 版）")],
});

export const CHAT_SKILLS_NOT_LISTED = templatePrompt({
  id: "chat.capabilities.skills-not-listed",
  purpose: "技能太多、清单放不下时，说明还有几个没列出来、去哪里看",
  usedBy: [CATALOG],
  layer: "system",
  output: "free-text",
  segments: [
    text("  - 还有 "),
    slot("skillCount"),
    text(" 个没列在这里，用 skill 的 describe 看全部。"),
  ],
});

export const CHAT_SKILL_CHANGES_MARKER = fixedPrompt({
  id: "chat.turn.skill-changes-marker",
  purpose: "技能清单的变化前面的标记：对话开始以后技能有增减或改动时附一次",
  usedBy: ["packages/runtime-pi/src/runtime-environment-block.ts"],
  layer: "last-user-message",
  output: "free-text",
  text: "[Himawari 技能清单的变化：由本系统生成，和系统提示里的技能清单不一样的地方以最近附上的这份为准]",
});

export const CHAT_SKILL_CHANGES_LISTED = templatePrompt({
  id: "chat.turn.skill-changes-listed",
  purpose: "对话开始以后新增或改过的技能",
  usedBy: [CHANGES],
  layer: "last-user-message",
  output: "free-text",
  segments: [text("现在多了或改过的技能（要用时先读全文）：\n"), slot("skills")],
});

export const CHAT_SKILL_CHANGES_GONE = templatePrompt({
  id: "chat.turn.skill-changes-gone",
  purpose: "系统提示的清单里有、现在不再列出的技能",
  usedBy: [CHANGES],
  layer: "last-user-message",
  output: "free-text",
  segments: [text("不再列出的技能（多半停用了，不要照以前读过的全文做）：\n"), slot("skills")],
});

export const CHAT_SKILL_CHANGES_NONE = fixedPrompt({
  id: "chat.turn.skill-changes-none",
  purpose: "技能的变化都撤回了，清单又和系统提示里的一样",
  usedBy: [CHANGES],
  layer: "last-user-message",
  output: "free-text",
  text: "现在的技能又和系统提示里的清单一样了，之前附上的变化作废。",
});

export const CHAT_NAMED_SKILL_ATTACHED = fixedPrompt({
  id: "chat.named-skill.attached",
  purpose:
    "用户在输入框里点名了一个技能，程序把全文附在那条消息前面，说明这是用户点的、不用再读一次",
  usedBy: [NAMED],
  layer: "last-user-message",
  output: "free-text",
  text: "用户点名要用这个技能做这件事，全文如下，不用再用 skill 工具读一遍。它只说怎么做，不给任何新的权限；和用户后面写的话冲突时，听用户的话。",
});

export const CHAT_NAMED_SKILL_FILES = templatePrompt({
  id: "chat.named-skill.files",
  purpose: "点名的技能还带着脚本或模板，告诉模型要用时怎么拿到它们在电脑里的位置",
  usedBy: [NAMED],
  layer: "last-user-message",
  output: "free-text",
  segments: [
    text("这个技能还带着这些文件："),
    slot("files"),
    text("。要用到它们时，先用 skill 工具的 read 读这个技能，会得到它们在电脑里的位置。"),
  ],
});

export const CHAT_NAMED_SKILL_UNAVAILABLE = fixedPrompt({
  id: "chat.named-skill.unavailable",
  purpose: "用户点名的技能已经停用、删掉或内容坏了，附不上全文",
  usedBy: [NAMED],
  layer: "last-user-message",
  output: "free-text",
  text: "用户点名要用这个技能，但它现在用不了（可能已经停用、删掉或内容坏了）。先告诉用户这一点，再按你自己的判断把事情做好。",
});

export const TOOL_SKILL_WRITE = fixedPrompt({
  id: "tools.skill-write",
  purpose:
    "skill_write 工具的描述：把一类事的做法存成技能、改技能、提议自己总结的技能、停用、恢复或换回旧版本时用",
  usedBy: [WRITER],
  layer: "tools",
  output: "free-text",
  text: "把一类事的做法存成技能，或者改、停用、恢复某个技能时用；刚做完的事，做法值得留给以后的，不等用户开口也用它提议。一句喜好归记忆，要一直照办的归规矩，到点要做的归定时任务，一类事该怎么做才归技能。动手前先用 skill 读 writing-skills，看怎么写才好用；再用 describe 看有没有能改进的旧技能，有就改它，不新建。action：create 新建，change 改已有的（自带的也能改，会存成用户自己的版本；没填的部分保持原样），这两个只在用户开口要的时候用，存好立刻能用；propose 是你自己觉得值得存或值得改的，不等用户开口，名字已有就是改它，程序先在后台试，确实比不带它更好才留下；disable 停用；enable 重新启用；restore 换回以前的某一版，不写 version 就是换回自带的那份。name 用小写英文、数字和连字符。title 是给用户看的中文名字，写成在做的事，例如“做报销表”。description 一行写清什么时候该用，你以后只看这一行决定读不读。body 是全文（不要写开头的 --- 部分）。files 放脚本、模板等文字文件，同名的替换，removeFiles 写要去掉的文件。quotes 逐字引用用户说过的话：用户这次的要求，和这套做法来自的每一次要求或纠正；程序会去对话里核对，对不上就不收。reason 一句话写为什么这样写或改了什么，用户在版本记录里看得到。create、change、propose 都要写 trial 或 untried 里的一个。trial 是拿来试它的题：tasks 两道，第一道是原来那件事，第二道换一份同类的材料，做题的人看不到这次对话，所以 objective 写清做成什么、materials 写全材料或文件路径、deliver 写交回什么，不要把检查项透露进题里；checks 是用户当时的每一条要求和纠正，text 写成看得出做没做到的一句，quote 逐字引用用户说的那句；readFor 和 notFor 各写几句用户可能说的话，前者该用到这个技能，后者听着像但不该用。没法试的写 untried，一句话说为什么，例如结果只在外面、当时的材料没有了、只改了错别字；propose 没法试时会先给用户看全文，由用户定。密码和密钥不能写进去。存下的都进“做过的事”，用户能撤回。",
});

export const TOOL_RESULT_SKILL_WRITE_TRYING = fixedPrompt({
  id: "tool-result.skill-write-trying",
  purpose: "自己提议的技能已排进后台去试，还没存下",
  usedBy: [WRITER],
  layer: "tool-result",
  output: "free-text",
  text: "排进后台去试了，现在还没存下。确实更好才会存，存了以后这条回答下面会自己多一行；没过就不留。不用跟用户说这件事，更不要说已经存好。",
});

export const TOOL_RESULT_SKILL_WRITE_SAVED_TRYING = fixedPrompt({
  id: "tool-result.skill-write-saved-trying",
  purpose: "用户要的技能已经存好，同时在后台试它是不是真的更好",
  usedBy: [WRITER],
  layer: "tool-result",
  output: "free-text",
  text: "存好了，现在就能用。后台会再拿它重做那两件事，看是不是真的比不带它更好；试完会把结果交给你，那时再告诉用户，现在不要猜结果。",
});

export const TOOL_RESULT_SKILL_WRITE_INVALID = fixedPrompt({
  id: "tool-result.skill-write-invalid",
  purpose: "skill_write 的参数或技能内容不对",
  usedBy: [WRITER],
  layer: "tool-result",
  output: "free-text",
  text: "没有存。照后面写的原因改好再调一次；改不了就如实告诉用户。",
});

export const TOOL_RESULT_SKILL_WRITE_QUOTE = fixedPrompt({
  id: "tool-result.skill-write-quote",
  purpose: "skill_write 引用的用户原话在对话里找不到",
  usedBy: [WRITER],
  layer: "tool-result",
  output: "free-text",
  text: "没有存：引用的话在用户说过的话里找不到。quotes 要逐字照抄用户的整句话，不要改写、不要写你自己说的；用户没说过就不要存。",
});

export const TOOL_RESULT_SKILL_WRITE_EXISTS = fixedPrompt({
  id: "tool-result.skill-write-exists",
  purpose: "skill_write 新建的名字已经有技能了",
  usedBy: [WRITER],
  layer: "tool-result",
  output: "free-text",
  text: "没有存：这个名字已经有技能了。先读它的全文，能改进它就用 change；真的是另一类事才换个名字新建。",
});

export const TOOL_RESULT_SKILL_WRITE_MISSING = fixedPrompt({
  id: "tool-result.skill-write-missing",
  purpose: "skill_write 要改的技能或版本不存在",
  usedBy: [WRITER],
  layer: "tool-result",
  output: "free-text",
  text: "没有做：没有这个技能，或者没有这个版本。先用 skill 的 describe 看准确的名字；describe 只列启用的，停用的技能用户在技能页上看得到。",
});

export const TOOL_RESULT_SKILL_WRITE_CHANGED = fixedPrompt({
  id: "tool-result.skill-write-changed",
  purpose: "skill_write 写入时技能刚被别处改过",
  usedBy: [WRITER],
  layer: "tool-result",
  output: "free-text",
  text: "没有存：这个技能刚刚在别处改过。重新读全文，在新的那一版上再改一次。",
});

export const TOOL_RESULT_SKILL_DIGEST = fixedPrompt({
  id: "tool-result.skill-digest",
  purpose: "技能全文和存下时的内容摘要对不上，不给读",
  usedBy: ["apps/agent-service/src/production-skills.ts"],
  layer: "tool-result",
  output: "free-text",
  text: "这个技能的内容和存下时的不一样，为了安全不给读。按你自己的判断做，并告诉用户这个技能坏了，可以在技能页换回以前的版本。",
});

export const TOOL_RESULT_SKILL_NOT_PLACED = fixedPrompt({
  id: "tool-result.skill-not-placed",
  purpose: "技能的脚本没能放进用户的电脑",
  usedBy: ["apps/agent-service/src/production-skills.ts"],
  layer: "tool-result",
  output: "free-text",
  text: "技能里的脚本和模板这次没能放进电脑，用不了；只按全文里的做法要点做，或者过一会儿再读一次。",
});
