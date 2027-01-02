import { currentToolName, type ProcessStepLocale, processStepLocale } from "./process-step.js";

type Words = Readonly<Record<ProcessStepLocale, string>>;

export const STEP_FIELD_ROLES = ["content", "origin", "model"] as const;

export interface StepField {
  readonly key: string;
  readonly label: string;
  readonly role: (typeof STEP_FIELD_ROLES)[number];
}

const words = (zh: string, en: string, ja: string): Words => ({ "zh-CN": zh, en, ja });

const FIELD_WORDS: Readonly<Record<string, Words>> = {
  title: words("标题", "Title", "タイトル"),
  subject: words("标题", "Subject", "件名"),
  name: words("名字", "Name", "名前"),
  username: words("用户名", "Username", "ユーザー名"),
  screen_name: words("用户名", "Username", "ユーザー名"),
  text: words("内容", "Text", "内容"),
  full_text: words("内容", "Text", "内容"),
  markdown: words("正文", "Content", "本文"),
  content: words("内容", "Content", "内容"),
  body: words("正文", "Body", "本文"),
  message: words("内容", "Message", "内容"),
  summary: words("概要", "Summary", "要約"),
  brief: words("要做的事", "Brief", "依頼内容"),
  conclusion: words("结论", "Conclusion", "結論"),
  description: words("说明", "Description", "説明"),
  excerpt: words("摘录", "Excerpt", "抜粋"),
  snippet: words("摘录", "Excerpt", "抜粋"),
  highlights: words("摘录", "Highlights", "抜粋"),
  command: words("命令", "Command", "コマンド"),
  output: words("输出", "Output", "出力"),
  stdout: words("输出", "Output", "出力"),
  stderr: words("报错输出", "Error Output", "エラー出力"),
  exitCode: words("退出码", "Exit Code", "終了コード"),
  code: words("代码", "Code", "コード"),
  author: words("作者", "Author", "作者"),
  user: words("用户", "User", "ユーザー"),
  likes: words("喜欢", "Likes", "いいね"),
  favorite_count: words("喜欢", "Likes", "いいね"),
  retweets: words("转发", "Reposts", "リポスト"),
  retweet_count: words("转发", "Reposts", "リポスト"),
  replies: words("回复", "Replies", "返信"),
  reply_count: words("回复", "Replies", "返信"),
  views: words("浏览", "Views", "表示回数"),
  followers: words("粉丝", "Followers", "フォロワー"),
  following: words("关注", "Following", "フォロー中"),
  lang: words("语言", "Language", "言語"),
  language: words("语言", "Language", "言語"),
  results: words("结果", "Results", "結果"),
  outcome: words("结果", "Outcome", "結果"),
  value: words("值", "Value", "値"),
  values: words("值", "Values", "値"),
  answer: words("回答", "Answer", "回答"),
  answer_done: words("回答写完了", "Answer is finished", "回答は書き終わった"),
  query: words("搜的内容", "Search", "検索内容"),
  pattern: words("找的内容", "Pattern", "探す内容"),
  oldText: words("改之前", "Before", "変更前"),
  newText: words("改之后", "After", "変更後"),
  edits: words("改动", "Edits", "変更"),
  below: words("加在哪一行下面", "Added Below", "追加する位置"),
  before: words("到什么时候", "Until", "いつまで"),
  after: words("从什么时候", "From", "いつから"),
  from: words("从", "From", "から"),
  to: words("到", "To", "まで"),
  cc: words("抄送", "Cc", "CC"),
  account: words("邮箱账号", "Account", "アカウント"),
  attachments: words("附件", "Attachments", "添付"),
  files: words("文件", "Files", "ファイル"),
  removeFiles: words("去掉的文件", "Files to Remove", "取り除くファイル"),
  file: words("文件", "File", "ファイル"),
  path: words("文件", "File", "ファイル"),
  paths: words("文件", "Files", "ファイル"),
  directory: words("文件夹", "Folder", "フォルダ"),
  glob: words("只找哪些文件", "Files to Search", "対象ファイル"),
  memories: words("记忆", "Memories", "記憶"),
  records: words("记录", "Records", "記録"),
  entries: words("记录", "Entries", "記録"),
  lines: words("原话", "Lines", "発言"),
  turns: words("对话", "Turns", "会話"),
  conversations: words("对话", "Conversations", "会話"),
  messages: words("邮件", "Messages", "メッセージ"),
  threads: words("邮件", "Threads", "スレッド"),
  owner_messages: words("你说的话", "Your Messages", "あなたの発言"),
  skills: words("技能", "Skills", "スキル"),
  trial: words("试跑", "Trial", "試し"),
  objective: words("要做成什么", "Goal", "目標"),
  materials: words("材料", "Materials", "材料"),
  deliver: words("要交回什么", "Deliverable", "提出するもの"),
  checks: words("检查哪几条", "Checks", "確認項目"),
  readFor: words("什么话该用上", "Use It For", "使うべき言葉"),
  notFor: words("什么话不该用", "Not For", "使わない言葉"),
  untried: words("为什么没试", "Why It Wasn't Tried", "試せない理由"),
  apps: words("应用", "Apps", "アプリ"),
  app: words("应用", "App", "アプリ"),
  tools: words("能用的工具", "Tools", "使えるツール"),
  tool: words("用的工具", "Tool", "使うツール"),
  calls: words("用过的工具", "Calls", "呼び出し"),
  action: words("做什么", "Action", "操作"),
  actions: words("能做的事", "Actions", "できること"),
  arguments: words("填的内容", "Details", "入力内容"),
  parameters: words("填的内容", "Details", "入力内容"),
  params: words("具体条件", "Details", "条件"),
  fields: words("要填的格子", "Fields", "入力欄"),
  options: words("选项", "Options", "選択肢"),
  decline: words("拒绝的按钮", "Decline button", "断るボタン"),
  label: words("选项", "Label", "選択肢"),
  item: words("保险箱里的哪一项", "Vault Item", "金庫の項目"),
  device: words("设备", "Device", "デバイス"),
  devices: words("设备", "Devices", "デバイス"),
  setting: words("设置", "Setting", "設定"),
  settings: words("设置", "Settings", "設定"),
  due: words("什么时候", "Due", "日時"),
  remindAt: words("提醒时间", "Remind At", "通知時刻"),
  remindBefore: words("提前多久", "Remind Before", "何分前に"),
  repeat: words("重复", "Repeat", "繰り返し"),
  reminders: words("提醒", "Reminders", "リマインダー"),
  schedule: words("什么时候做", "Schedule", "予定"),
  daily_at: words("每天几点", "Daily At", "毎日の時刻"),
  every_minutes: words("每隔几分钟", "Every (Minutes)", "間隔（分）"),
  check_every_minutes: words("每隔几分钟看一次", "Check Every (Minutes)", "確認間隔（分）"),
  days: words("哪几天", "Days", "曜日"),
  rounds: words("要删的几轮", "Chats to Delete", "削除するやり取り"),
  start: words("开始", "Start", "開始"),
  end: words("结束", "End", "終了"),
  ends: words("什么时候结束", "Ends", "終了"),
  wake: words("什么时候叫醒", "Wake", "起動時刻"),
  periods: words("时间段", "Periods", "時間帯"),
  tasks: words("任务", "Tasks", "タスク"),
  task: words("任务", "Task", "タスク"),
  subthreads: words("子任务", "Subtasks", "サブタスク"),
  subthread: words("子任务", "Subtask", "サブタスク"),
  project: words("项目", "Project", "プロジェクト"),
  purpose: words("为了什么", "Purpose", "目的"),
  for: words("用在哪里", "Used For", "用途"),
  site: words("网站", "Website", "サイト"),
  reason: words("原因", "Reason", "理由"),
  because: words("现在靠什么能办", "Possible Now With", "今できる理由"),
  owed: words("欠着的事", "Owed", "持ち越したこと"),
  why: words("为什么做", "Why", "なぜしたか"),
  basis: words("依据", "Basis", "根拠"),
  basedOn: words("依据", "Based On", "根拠"),
  quote: words("你的原话", "Your Words", "あなたの言葉"),
  quotes: words("你的原话", "Your Words", "あなたの言葉"),
  about: words("关于什么", "About", "何について"),
  people: words("提到的人", "People", "関係する人"),
  relation: words("关系", "Relation", "関係"),
  category: words("分类", "Category", "分類"),
  kind: words("种类", "Kind", "種類"),
  kinds: words("种类", "Kinds", "種類"),
  type: words("种类", "Type", "種類"),
  proposal: words("提案", "Proposal", "提案"),
  standing: words("长期有效", "Standing", "常に有効"),
  senderDomains: words("发件人的域名", "Sender Domains", "送信元ドメイン"),
  senderAddresses: words("发件人", "Senders", "送信者"),
  phrases: words("提到的词", "Phrases", "含む語句"),
  words: words("提到的词", "Words", "含む語句"),
  excludePhrases: words("不算的词", "Excluded Phrases", "除外する語句"),
  classes: words("哪几类", "Classes", "分類"),
  rules: words("规则", "Rules", "ルール"),
  criteria: words("怎样算做完", "Criteria", "完了条件"),
  outputs: words("做出的东西", "Outputs", "成果物"),
  open_issues: words("还没解决的", "Open Issues", "未解決"),
  issues: words("还没解决的", "Open Issues", "未解決"),
  should_have_said: words("本来该说的", "Should Have Said", "言うべきだったこと"),
  what: words("什么事", "What", "内容"),
  urgency: words("急不急", "Urgency", "緊急度"),
  push: words("推送到手机", "Push", "プッシュ通知"),
  status: words("状态", "Status", "状態"),
  state: words("状态", "State", "状態"),
  phase: words("进行到哪", "Phase", "段階"),
  done: words("做完了", "Done", "完了"),
  created: words("新建了", "Created", "作成"),
  saved: words("存好了", "Saved", "保存"),
  updated: words("改好了", "Updated", "更新"),
  forgotten: words("作废了", "Forgotten", "取り消し"),
  cancelled: words("取消了", "Cancelled", "取消"),
  undone: words("撤回了", "Undone", "取り消し"),
  current: words("现在的", "Current", "現在"),
  version: words("第几版", "Version", "バージョン"),
  versions: words("以前的说法", "Versions", "以前の内容"),
  includeHistory: words("也找以前的说法", "Include History", "以前の内容も含む"),
  includeCompleted: words("也列做完的", "Include Completed", "完了分も含む"),
  inferred: words("推测出来的", "Inferred", "推測"),
  asksOwner: words("用之前先问你", "Asks You First", "使う前に確認"),
  isError: words("出错了", "Failed", "エラー"),
  errors: words("出错原因", "Errors", "エラー"),
  error: words("出错原因", "Error", "エラー"),
  readOnly: words("只看不改", "Read Only", "閲覧のみ"),
  detail: words("详细程度", "Detail", "詳しさ"),
  timeZone: words("时区", "Time Zone", "タイムゾーン"),
  day: words("日期", "Date", "日付"),
  date: words("时间", "Date", "日時"),
  time: words("时间", "Time", "時刻"),
  at: words("时间", "Time", "日時"),
  created_at: words("发布时间", "Posted", "投稿日時"),
  createdAt: words("建立时间", "Created At", "作成日時"),
  updatedAt: words("更新时间", "Updated At", "更新日時"),
  occurredAt: words("时间", "Time", "日時"),
  publishedDate: words("发布时间", "Published", "公開日時"),
  publishedAt: words("发布时间", "Published", "公開日時"),
  found: words("找到几条", "Found", "見つかった数"),
  count: words("数量", "Count", "件数"),
  sizeBytes: words("大小（字节）", "Size (Bytes)", "サイズ（バイト）"),
  timeout: words("最多等几秒", "Timeout (Seconds)", "最大待ち時間（秒）"),
  context: words("前后各带几行", "Context Lines", "前後の行数"),
  ignoreCase: words("不分大小写", "Ignore Case", "大文字小文字を区別しない"),
  literal: words("一字不差地找", "Exact Text", "文字どおり"),
  hosts: words("网站", "Sites", "サイト"),
  url: words("网址", "Link", "リンク"),
  source: words("来源", "Source", "出典"),
  provider: words("用什么取的", "Fetched With", "取得元"),
  retrievedAt: words("取回时间", "Fetched At", "取得日時"),
  observedAt: words("看到的时间", "Observed At", "確認日時"),
  picture: words("看图的哪一块", "Part of the Picture", "画像のどこを見るか"),
  left: words("左边（占整张图的比例）", "Left Edge (Share of Width)", "左端（幅に対する割合）"),
  top: words("上边（占整张图的比例）", "Top Edge (Share of Height)", "上端（高さに対する割合）"),
  right: words("右边（占整张图的比例）", "Right Edge (Share of Width)", "右端（幅に対する割合）"),
  bottom: words(
    "下边（占整张图的比例）",
    "Bottom Edge (Share of Height)",
    "下端（高さに対する割合）",
  ),
  turn: words("逆时针转几度", "Turned Counterclockwise (Degrees)", "反時計回りの角度"),
};

const TOOL_FIELD_WORDS: Readonly<Record<string, Readonly<Record<string, Words>>>> = {
  bash: { timeout: words("最多跑几秒", "Timeout (Seconds)", "最大実行時間（秒）") },
  mail_read: {
    from: words("发件人", "From", "差出人"),
    to: words("收件人", "To", "宛先"),
  },
  mail_send: { to: words("收件人", "To", "宛先") },
  memory_create: { text: words("记住的内容", "Memory", "記憶の内容") },
  memory_update: { text: words("改成", "New Text", "変更後の内容") },
  chat_deletion_offer: { days: words("要删的哪几天", "Days to Delete", "削除する日") },
  write: { content: words("写进去的内容", "Content", "書き込む内容") },
  ls: { path: words("文件夹", "Folder", "フォルダ") },
  browser: { text: words("页面上的字", "Page Text", "ページの文字") },
  conversation_search: { text: words("说的话", "Said", "発言") },
  conversation_open: { text: words("说的话", "Said", "発言") },
};

const MODEL_ONLY = [
  "notice",
  "continuation",
  "contentKind",
  "pagesOpened",
  "fallbackFrom",
  "offset",
  "nextOffset",
  "limit",
  "truncated",
  "page",
  "pages",
  "hasMore",
  "pageToken",
  "nextPageToken",
  "segment",
  "segments",
  "direction",
  "maximumBytes",
  "inputSchema",
  "requestedSchema",
  "trials",
  "sequence",
  "number",
  "id",
  "ref",
  "inputRef",
  "resourceRef",
  "toolCallId",
  "threadId",
  "messageId",
  "conversationId",
  "memoryId",
  "reminderId",
  "ruleId",
  "card",
  "proposalId",
  "changeId",
  "taskId",
  "subthreadId",
  "revision",
  "quoteTrials",
  "hit",
  "replay",
  "replayed",
] as const;

const OUTPUT_ORIGIN = ["source", "url", "retrievedAt", "provider"] as const;
const OUTPUT_MODEL_ONLY = ["note", "instructions", "hint", "waits_for_user"] as const;
const TOOL_OUTPUT_MODEL_ONLY: Readonly<Record<string, readonly string[]>> = {
  app_action: ["type"],
};
const REMARK = words("备注", "Note", "メモ");
const INPUT_WORDS: Readonly<Record<string, Words>> = { note: REMARK };

const KEY_IN_TEXT = /"([A-Za-z_][\w-]{0,63})\\*"\s*:/gu;

export function hasStepFieldName(key: string): boolean {
  return (
    Object.hasOwn(FIELD_WORDS, key) ||
    Object.hasOwn(INPUT_WORDS, key) ||
    (MODEL_ONLY as readonly string[]).includes(key)
  );
}

export const STEP_FIELD_TOOLS: readonly string[] = Object.freeze(Object.keys(TOOL_FIELD_WORDS));

export function stepFields(input: {
  readonly toolName: string;
  readonly locale: string;
  readonly part: "input" | "output";
  readonly text: string;
  readonly appTitles?: Readonly<Record<string, string>>;
}): readonly StepField[] {
  const present = new Set<string>();
  for (const [, key] of input.text.matchAll(KEY_IN_TEXT)) if (key) present.add(key);
  if (present.size === 0) return [];
  const locale = processStepLocale(input.locale);
  const toolName = currentToolName(input.toolName);
  const own = TOOL_FIELD_WORDS[toolName] ?? {};
  const shared: Readonly<Record<string, Words>> =
    input.part === "input" ? { ...FIELD_WORDS, ...INPUT_WORDS } : FIELD_WORDS;
  const titles = input.appTitles ?? {};
  const hidden = new Set<string>(
    input.part === "output"
      ? [...MODEL_ONLY, ...OUTPUT_MODEL_ONLY, ...(TOOL_OUTPUT_MODEL_ONLY[toolName] ?? [])]
      : MODEL_ONLY,
  );
  const origin = new Set<string>(input.part === "output" ? OUTPUT_ORIGIN : []);
  const role = (key: string) => (origin.has(key) ? "origin" : "content");
  const named: StepField[] = [];
  for (const [key, title] of Object.entries(titles))
    if (present.has(key)) named.push({ key, label: title, role: role(key) });
  for (const [key, shown] of Object.entries(shared))
    if (present.has(key) && !Object.hasOwn(titles, key) && !hidden.has(key))
      named.push({ key, label: (own[key] ?? shown)[locale], role: role(key) });
  for (const key of hidden)
    if (present.has(key) && !Object.hasOwn(titles, key))
      named.push({ key, label: "", role: "model" });
  return named;
}
