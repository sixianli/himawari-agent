export const PROCESS_STEP_LOCALES = ["zh-CN", "en", "ja"] as const;
export type ProcessStepLocale = (typeof PROCESS_STEP_LOCALES)[number];

type Words = Readonly<Record<ProcessStepLocale, string>>;
type Shape = "file" | "host" | "plain";

export const STEP_THINGS = [
  "paper",
  "folder",
  "terminal",
  "globe",
  "window",
  "key",
  "pinwheel",
  "diary",
  "bubble",
  "letter",
  "handset",
  "cards",
  "laptop",
  "blocks",
  "coin",
  "helper",
  "board",
  "mirror",
  "note",
  "calendar",
  "bell",
  "checklist",
  "clock",
  "scroll",
  "toolbox",
  "crate",
  "watch",
  "mobile",
  "jigsaw",
  "toggle",
  "bulb",
  "flask",
  "medal",
  "safe",
] as const;
export const STEP_DEEDS = [
  "read",
  "list",
  "find",
  "make",
  "edit",
  "run",
  "send",
  "ask",
  "tell",
  "peek",
  "halt",
  "drop",
  "tick",
  "rewind",
  "wait",
  "tap",
] as const;
export type StepMotion = `${(typeof STEP_THINGS)[number]}.${(typeof STEP_DEEDS)[number]}`;

interface ProcessStepEntry {
  readonly icon: string;
  readonly motion: StepMotion;
  readonly text: Words;
  readonly about?: {
    readonly field: string;
    readonly shape: Shape;
    readonly text: Words;
    readonly onOwnerMac?: Words;
  };
  readonly writesWholeFile?: true;
  readonly actions?: Readonly<Record<string, Omit<ProcessStepEntry, "icon" | "actions">>>;
}

const MENTION_LIMIT = 40;

function entry(
  icon: string,
  motion: StepMotion,
  text: Words,
  about?: ProcessStepEntry["about"],
): ProcessStepEntry {
  return about ? { icon, motion, text, about } : { icon, motion, text };
}

function file(text: Words): ProcessStepEntry["about"] {
  return { field: "path", shape: "file", text };
}

function plain(field: string, text: Words): NonNullable<ProcessStepEntry["about"]> {
  return { field, shape: "plain", text };
}

const PROCESS_STEPS: Readonly<Record<string, ProcessStepEntry>> = {
  read: entry(
    "file-text",
    "paper.read",
    { "zh-CN": "读取文件", en: "Reading a file", ja: "ファイル読み込み" },
    file({ "zh-CN": "读 {}", en: "Reading {}", ja: "{} を読む" }),
  ),
  ls: entry(
    "stack-2",
    "folder.list",
    { "zh-CN": "查看文件夹", en: "Looking in a folder", ja: "フォルダ確認" },
    file({ "zh-CN": "看文件夹 {}", en: "Looking in {}", ja: "{} を確認" }),
  ),
  find: entry(
    "stack-2",
    "folder.find",
    { "zh-CN": "查找文件", en: "Finding files", ja: "ファイル探索" },
    plain("pattern", { "zh-CN": "找文件 {}", en: "Finding {}", ja: "{} を探す" }),
  ),
  grep: entry(
    "file-text",
    "paper.find",
    { "zh-CN": "搜索文件内容", en: "Searching in files", ja: "ファイル内検索" },
    plain("pattern", {
      "zh-CN": "在文件里搜 {}",
      en: "Searching files for {}",
      ja: "{} をファイル内検索",
    }),
  ),
  write: {
    ...entry(
      "file-pencil",
      "paper.make",
      { "zh-CN": "写入文件", en: "Writing a file", ja: "ファイル書き込み" },
      file({ "zh-CN": "写 {}", en: "Writing {}", ja: "{} を書く" }),
    ),
    writesWholeFile: true,
  },
  edit: entry(
    "file-pencil",
    "paper.edit",
    { "zh-CN": "修改文件", en: "Editing a file", ja: "ファイル編集" },
    file({ "zh-CN": "改 {}", en: "Editing {}", ja: "{} を直す" }),
  ),
  bash: entry("terminal-2", "terminal.run", {
    "zh-CN": "运行命令",
    en: "Running a command",
    ja: "コマンド実行",
  }),
  web_search: entry(
    "world-search",
    "globe.find",
    { "zh-CN": "搜索网页", en: "Searching the web", ja: "ウェブ検索" },
    plain("query", { "zh-CN": "搜 {}", en: "Searching {}", ja: "{} を検索" }),
  ),
  web_fetch: entry(
    "world",
    "globe.read",
    { "zh-CN": "打开网页", en: "Opening a web page", ja: "ウェブページ表示" },
    {
      field: "url",
      shape: "host",
      text: { "zh-CN": "打开 {}", en: "Opening {}", ja: "{} を開く" },
    },
  ),
  web_send: entry("world", "globe.send", {
    "zh-CN": "把内容发给网站",
    en: "Sending content to a website",
    ja: "サイトに内容を送る",
  }),
  browser: {
    ...entry(
      "world",
      "window.read",
      { "zh-CN": "用浏览器", en: "Using the browser", ja: "ブラウザを使う" },
      {
        field: "url",
        shape: "host",
        text: { "zh-CN": "用浏览器打开 {}", en: "Browsing {}", ja: "ブラウザで {} を開く" },
        onOwnerMac: {
          "zh-CN": "在你 Mac 上打开 {}",
          en: "Opening {} on your Mac",
          ja: "あなたの Mac で {} を開く",
        },
      },
    ),
    actions: {
      fill: {
        motion: "window.edit",
        text: {
          "zh-CN": "填网页上的表",
          en: "Filling in a form",
          ja: "フォームに入力",
        },
      },
      submit: {
        motion: "window.ask",
        text: {
          "zh-CN": "请你看过再提交",
          en: "Asking you before submitting",
          ja: "送信前に確認をお願い",
        },
      },
      hand_over: {
        motion: "window.tell",
        text: {
          "zh-CN": "请你接手浏览器",
          en: "Asking you to take over",
          ja: "操作の交代をお願い",
        },
        about: plain("reason", {
          "zh-CN": "请你接手：{}",
          en: "Asking you to take over: {}",
          ja: "交代のお願い：{}",
        }),
      },
    },
  },
  mcp__browser__: entry(
    "world",
    "window.run",
    {
      "zh-CN": "在浏览器里试网页",
      en: "Trying a page in the browser",
      ja: "ブラウザでページを試す",
    },
    {
      field: "url",
      shape: "host",
      text: { "zh-CN": "用浏览器打开 {}", en: "Browsing {}", ja: "ブラウザで {} を開く" },
    },
  ),
  codemode: entry("terminal-2", "window.make", {
    "zh-CN": "写段程序操作浏览器",
    en: "Scripting the browser",
    ja: "ブラウザを操作するコードを書く",
  }),
  project_tell: entry("message-2", "letter.tell", {
    "zh-CN": "给项目的别的部分带话",
    en: "Messaging another part of the project",
    ja: "プロジェクトの別の担当に伝える",
  }),
  project_steps: entry("list-check", "board.tick", {
    "zh-CN": "更新项目的步骤",
    en: "Updating the project's steps",
    ja: "プロジェクトの手順を更新",
  }),
  authorized_: entry("terminal-2", "key.run", {
    "zh-CN": "执行已授权的操作",
    en: "Running an approved action",
    ja: "承認済み操作の実行",
  }),
  background_task_start: entry("terminal-2", "pinwheel.run", {
    "zh-CN": "启动后台任务",
    en: "Starting a background task",
    ja: "バックグラウンド作業の開始",
  }),
  background_task_status: entry("terminal-2", "pinwheel.peek", {
    "zh-CN": "查看后台任务",
    en: "Checking a background task",
    ja: "バックグラウンド作業の確認",
  }),
  background_task_output: entry("terminal-2", "pinwheel.read", {
    "zh-CN": "读取后台任务输出",
    en: "Reading a background task's output",
    ja: "バックグラウンド作業の出力を読む",
  }),
  background_task_cancel: entry("terminal-2", "pinwheel.halt", {
    "zh-CN": "停止后台任务",
    en: "Stopping a background task",
    ja: "バックグラウンド作業を停止",
  }),
  memory_search: entry(
    "history",
    "diary.find",
    { "zh-CN": "翻看记忆", en: "Checking memory", ja: "記憶を確認" },
    plain("query", { "zh-CN": "翻记忆：{}", en: "Checking memory: {}", ja: "記憶を確認：{}" }),
  ),
  memory_open: entry("history", "diary.read", {
    "zh-CN": "打开一条记忆",
    en: "Opening a memory",
    ja: "記憶を開く",
  }),
  memory_create: entry(
    "pencil-plus",
    "diary.make",
    { "zh-CN": "记住一件事", en: "Saving a memory", ja: "記憶を保存" },
    plain("text", { "zh-CN": "记住：{}", en: "Remembering: {}", ja: "記憶：{}" }),
  ),
  memory_update: entry(
    "pencil-plus",
    "diary.edit",
    { "zh-CN": "改一条记忆", en: "Updating a memory", ja: "記憶を更新" },
    plain("text", { "zh-CN": "改记忆：{}", en: "Updating memory: {}", ja: "記憶を更新：{}" }),
  ),
  memory_delete: entry("pencil-plus", "diary.drop", {
    "zh-CN": "作废一条记忆",
    en: "Forgetting a memory",
    ja: "記憶を取り消す",
  }),
  memory_import: entry("pencil-plus", "diary.tick", {
    "zh-CN": "把整份文件存成记忆",
    en: "Saving a file as memories",
    ja: "ファイルを記憶に保存",
  }),
  conversation_search: entry(
    "message-2",
    "bubble.find",
    { "zh-CN": "搜以前的对话", en: "Searching past conversations", ja: "過去の会話を検索" },
    plain("query", {
      "zh-CN": "搜以前的对话：{}",
      en: "Searching past chats: {}",
      ja: "過去の会話を検索：{}",
    }),
  ),
  conversation_open: entry("message-2", "bubble.read", {
    "zh-CN": "打开以前的对话",
    en: "Opening a past conversation",
    ja: "過去の会話を開く",
  }),
  mail_read: entry("mail", "letter.read", {
    "zh-CN": "读邮件",
    en: "Reading email",
    ja: "メールを読む",
  }),
  mail_send: entry(
    "mail",
    "letter.send",
    { "zh-CN": "发邮件", en: "Sending email", ja: "メール送信" },
    plain("subject", { "zh-CN": "发邮件：{}", en: "Sending email: {}", ja: "メール送信：{}" }),
  ),
  phone_call_place: entry(
    "phone",
    "handset.run",
    { "zh-CN": "准备打电话", en: "Preparing a phone call", ja: "電話の準備" },
    plain("shop", {
      "zh-CN": "准备打电话给{}",
      en: "Preparing to call {}",
      ja: "{}への電話を準備",
    }),
  ),
  phone_call_stop: entry("phone", "handset.halt", {
    "zh-CN": "停下电话",
    en: "Stopping a phone call",
    ja: "電話を止める",
  }),
  view_look: entry(
    "device-mobile",
    "mobile.peek",
    { "zh-CN": "看你给它看的画面", en: "Looking at what you show", ja: "見せている画面を見る" },
    plain("question", { "zh-CN": "看画面：{}", en: "Looking: {}", ja: "画面を見る：{}" }),
  ),
  view_keep: entry(
    "device-mobile",
    "mobile.make",
    { "zh-CN": "留下这张画面", en: "Keeping this picture", ja: "この画面を残す" },
    plain("name", { "zh-CN": "留下照片：{}", en: "Keeping photo: {}", ja: "写真を残す：{}" }),
  ),
  view_close: entry("device-mobile", "mobile.halt", {
    "zh-CN": "不再看你的画面",
    en: "Stopping looking at your view",
    ja: "画面を見るのをやめる",
  }),
  user_tell: entry("message-2", "bubble.tell", {
    "zh-CN": "先告诉你已有的结果",
    en: "Telling you the results so far",
    ja: "ここまでの結果を先に伝える",
  }),
  reply_skip: entry("message-2", "bubble.halt", {
    "zh-CN": "这次没有要补充的",
    en: "Nothing to add this time",
    ja: "今回は付け加えることなし",
  }),
  end_call: entry("phone", "handset.drop", {
    "zh-CN": "挂断通话",
    en: "Ending the call",
    ja: "通話を終える",
  }),
  user_notify: entry("message-2", "bubble.send", {
    "zh-CN": "给你发消息",
    en: "Messaging you",
    ja: "あなたに連絡",
  }),
  reply_options_create: entry("list-check", "cards.ask", {
    "zh-CN": "给你选项",
    en: "Offering choices",
    ja: "選択肢を出す",
  }),
  chat_deletion_offer: entry("list-check", "bubble.drop", {
    "zh-CN": "找出要删的聊天",
    en: "Finding the chats to delete",
    ja: "削除するチャットを探す",
  }),
  proposal_outcome_record: entry("list-check", "cards.tick", {
    "zh-CN": "记下你对提案的回应",
    en: "Recording your answer to a proposal",
    ja: "提案への返事を記録",
  }),
  approval_withdraw: entry("list-check", "cards.drop", {
    "zh-CN": "收掉用不着的卡",
    en: "Removing a card no longer needed",
    ja: "不要になったカードを片付ける",
  }),
  online_computer: {
    ...entry(
      "world",
      "laptop.run",
      {
        "zh-CN": "用能上网的电脑",
        en: "Using an online computer",
        ja: "ネットにつながるパソコンを使用",
      },
      plain("title", {
        "zh-CN": "开一台能上网的电脑「{}」",
        en: "Opening an online computer: “{}”",
        ja: "ネットにつながるパソコンを開く「{}」",
      }),
    ),
    actions: {
      change: {
        motion: "laptop.edit",
        text: {
          "zh-CN": "给能上网的电脑补一句话",
          en: "Adding a note for the online computer",
          ja: "ネットにつながるパソコンに追加で伝える",
        },
      },
    },
  },
  project_manage: {
    ...entry(
      "terminal-2",
      "blocks.edit",
      { "zh-CN": "改项目", en: "Updating a project", ja: "プロジェクトを変更" },
      plain("project", {
        "zh-CN": "改项目「{}」",
        en: "Updating project “{}”",
        ja: "プロジェクト「{}」を変更",
      }),
    ),
    actions: {
      start: {
        motion: "blocks.make",
        text: { "zh-CN": "写开工单", en: "Writing the work order", ja: "作業依頼書を作成" },
        about: plain("title", {
          "zh-CN": "写开工单「{}」",
          en: "Writing the work order “{}”",
          ja: "作業依頼書「{}」を作成",
        }),
      },
      restore: {
        motion: "blocks.rewind",
        text: { "zh-CN": "退回旧版本", en: "Restoring a version", ja: "前の版に戻す" },
        about: plain("project", {
          "zh-CN": "把「{}」退回旧版本",
          en: "Restoring a version of “{}”",
          ja: "「{}」を前の版に戻す",
        }),
      },
      budget: {
        motion: "coin.make",
        text: { "zh-CN": "给项目加钱", en: "Raising a project budget", ja: "予算を増やす" },
        about: plain("project", {
          "zh-CN": "给「{}」加钱",
          en: "Raising the budget of “{}”",
          ja: "「{}」の予算を増やす",
        }),
      },
      view: {
        motion: "blocks.peek",
        text: { "zh-CN": "查看项目", en: "Checking a project", ja: "プロジェクトを確認" },
        about: plain("project", {
          "zh-CN": "查看项目「{}」",
          en: "Checking project “{}”",
          ja: "プロジェクト「{}」を確認",
        }),
      },
    },
  },
  subthread_open: entry(
    "affiliate",
    "helper.send",
    { "zh-CN": "派出子任务", en: "Starting a subtask", ja: "サブタスクを開始" },
    plain("title", {
      "zh-CN": "派出子任务「{}」",
      en: "Starting subtask “{}”",
      ja: "サブタスク「{}」を開始",
    }),
  ),
  subthread_send: entry("affiliate", "helper.edit", {
    "zh-CN": "给子任务补充要求",
    en: "Updating a subtask",
    ja: "サブタスクに追加指示",
  }),
  background_job_tell: entry("affiliate", "helper.tell", {
    "zh-CN": "把你的话带给还在办的那件事",
    en: "Passing your words to the job in progress",
    ja: "進行中の作業にあなたの言葉を伝えています",
  }),
  subthread_stop: entry("affiliate", "helper.halt", {
    "zh-CN": "停下子任务",
    en: "Stopping a subtask",
    ja: "サブタスクを停止",
  }),
  subthread_view: entry("affiliate", "helper.peek", {
    "zh-CN": "查看子任务",
    en: "Checking a subtask",
    ja: "サブタスクを確認",
  }),
  main_thread_notify: entry("message-2", "board.send", {
    "zh-CN": "向主对话报告",
    en: "Reporting to the main chat",
    ja: "メイン会話に報告",
  }),
  subthread_return: entry("clipboard-list", "board.tell", {
    "zh-CN": "交回结果",
    en: "Handing back the result",
    ja: "結果を返す",
  }),
  result_board_post: entry(
    "clipboard-list",
    "board.make",
    { "zh-CN": "记下一条结果", en: "Recording a result", ja: "結果を記録" },
    plain("name", {
      "zh-CN": "记下结果「{}」",
      en: "Recording result “{}”",
      ja: "結果「{}」を記録",
    }),
  ),
  result_board_read: entry("clipboard-list", "board.read", {
    "zh-CN": "查看子任务结果",
    en: "Checking subtask results",
    ja: "サブタスクの結果を確認",
  }),
  result_board_wait: entry("clipboard-list", "board.wait", {
    "zh-CN": "等一条结果",
    en: "Waiting for a result",
    ja: "結果を待つ",
  }),
  review_schedule: entry("calendar", "mirror.make", {
    "zh-CN": "给自己定回顾",
    en: "Setting herself a review",
    ja: "見直しを予定",
  }),
  missed_record: entry("list-check", "note.edit", {
    "zh-CN": "记下一件本该早说的事",
    en: "Noting something she should have said sooner",
    ja: "早く言うべきだったことを記録",
  }),
  ability_list: entry("list-check", "toolbox.list", {
    "zh-CN": "看自己现在会什么",
    en: "Checking what it can do right now",
    ja: "いまできることを確認",
  }),
  owed_record: entry("list-check", "note.make", {
    "zh-CN": "记下一件欠着的事",
    en: "Noting something it still owes you",
    ja: "できなかったことを記録",
  }),
  owed_update: entry("list-check", "note.tick", {
    "zh-CN": "更新欠着的事",
    en: "Updating something it still owes you",
    ja: "できなかったことを更新",
  }),
  recovery_wait_create: entry("history", "clock.wait", {
    "zh-CN": "等工具恢复再接着办",
    en: "Waiting for a tool to come back",
    ja: "ツールの復旧を待つ",
  }),
  recovery_wait_cancel: entry("history", "clock.drop", {
    "zh-CN": "不再等工具恢复",
    en: "No longer waiting for a tool",
    ja: "ツールの復旧待ちをやめる",
  }),
  owed_review_done: entry("list-check", "note.read", {
    "zh-CN": "看完有没有漏记的欠着的事",
    en: "Finished checking for things it forgot to note",
    ja: "記録漏れの確認を完了",
  }),
  scheduled_task_create: entry("calendar", "calendar.make", {
    "zh-CN": "定一个跟进任务",
    en: "Scheduling a follow-up",
    ja: "フォローアップを予定",
  }),
  condition_task_create: entry("bell", "bell.make", {
    "zh-CN": "设一个条件任务",
    en: "Setting a condition task",
    ja: "条件タスクを設定",
  }),
  condition_task_update: entry("bell", "bell.edit", {
    "zh-CN": "更新条件任务",
    en: "Updating a condition task",
    ja: "条件タスクを更新",
  }),
  condition_task_cancel: entry("bell", "bell.halt", {
    "zh-CN": "停掉条件任务",
    en: "Stopping a condition task",
    ja: "条件タスクを停止",
  }),
  plan_item_create: entry(
    "list-check",
    "checklist.make",
    { "zh-CN": "建待办", en: "Adding a to-do", ja: "ToDo を作成" },
    plain("subject", { "zh-CN": "建待办：{}", en: "Adding to-do: {}", ja: "ToDo 作成：{}" }),
  ),
  plan_item_update: entry("list-check", "checklist.tick", {
    "zh-CN": "更新待办",
    en: "Updating a to-do",
    ja: "ToDo を更新",
  }),
  plan_item_list: entry("list-check", "checklist.list", {
    "zh-CN": "列出待办",
    en: "Listing to-dos",
    ja: "ToDo 一覧",
  }),
  plan_item_get: entry("list-check", "checklist.read", {
    "zh-CN": "查看待办",
    en: "Checking a to-do",
    ja: "ToDo を確認",
  }),
  reminder_create: entry(
    "bell",
    "clock.make",
    { "zh-CN": "设提醒", en: "Setting a reminder", ja: "リマインダー設定" },
    plain("text", { "zh-CN": "设提醒：{}", en: "Reminder: {}", ja: "リマインダー：{}" }),
  ),
  reminder_list: entry("bell", "clock.list", {
    "zh-CN": "查看提醒",
    en: "Checking reminders",
    ja: "リマインダー確認",
  }),
  reminder_cancel: entry("bell", "clock.halt", {
    "zh-CN": "取消提醒",
    en: "Cancelling a reminder",
    ja: "リマインダー取消",
  }),
  tool_search: entry(
    "stack-2",
    "toolbox.find",
    { "zh-CN": "找工具", en: "Finding a tool", ja: "ツールを探す" },
    plain("query", { "zh-CN": "找工具：{}", en: "Finding a tool: {}", ja: "ツールを探す：{}" }),
  ),
  tool_result_get: entry("history", "crate.read", {
    "zh-CN": "取回之前的结果",
    en: "Retrieving an earlier result",
    ja: "以前の結果を取り出す",
  }),
  perception_read: entry(
    "eye",
    "watch.read",
    { "zh-CN": "查看感知记录", en: "Checking what was sensed", ja: "感知記録を確認" },
    plain("query", { "zh-CN": "查感知记录：{}", en: "Checking sensed: {}", ja: "感知記録：{}" }),
  ),
  device_action: {
    ...entry("device-mobile", "mobile.run", {
      "zh-CN": "让设备做一件事",
      en: "Asking a device to act",
      ja: "デバイスを操作",
    }),
    actions: {
      "phone_apps.look_up": {
        motion: "mobile.tap",
        text: {
          "zh-CN": "在你手机上点 App",
          en: "Tapping through an app on your phone",
          ja: "iPhone でアプリを操作",
        },
      },
    },
  },
  app_action: entry("device-mobile", "jigsaw.run", {
    "zh-CN": "用连接的应用做事",
    en: "Using a connected app",
    ja: "接続したアプリを使う",
  }),
  settings_list: entry("list-check", "toggle.list", {
    "zh-CN": "查看设置",
    en: "Checking settings",
    ja: "設定を確認",
  }),
  settings_change: entry("list-check", "toggle.edit", {
    "zh-CN": "修改设置",
    en: "Changing a setting",
    ja: "設定を変更",
  }),
  settings_undo: entry("list-check", "toggle.rewind", {
    "zh-CN": "撤销设置改动",
    en: "Undoing a setting change",
    ja: "設定変更を取消",
  }),
  skill: entry(
    "bulb",
    "bulb.read",
    { "zh-CN": "读技能", en: "Reading a skill", ja: "スキルを読む" },
    plain("name", { "zh-CN": "读技能「{}」", en: "Reading skill “{}”", ja: "スキル「{}」を読む" }),
  ),
  skill_choice: entry("bulb", "bulb.list", {
    "zh-CN": "答会先读哪个技能",
    en: "Saying which skill to read",
    ja: "どのスキルを読むか答える",
  }),
  skill_trial_plan: entry("bulb", "flask.make", {
    "zh-CN": "给技能出试跑的题",
    en: "Writing a skill's trial tasks",
    ja: "スキルの試し課題を作る",
  }),
  skill_description: entry("bulb", "bulb.edit", {
    "zh-CN": "重写技能的简介",
    en: "Rewriting a skill's summary",
    ja: "スキルの紹介を書き直す",
  }),
  trial_work: entry("clipboard-list", "flask.read", {
    "zh-CN": "打开试跑做出来的东西",
    en: "Opening what the trial made",
    ja: "試行の成果を開く",
  }),
  acceptance_report: entry("list-check", "medal.tick", {
    "zh-CN": "记一条验收结果",
    en: "Recording a check result",
    ja: "確認の結果を記録",
  }),
  soul_update: entry("bulb", "scroll.edit", {
    "zh-CN": "改 Soul",
    en: "Changing the Soul",
    ja: "Soul を変更",
  }),
  soul_propose: entry("bulb", "scroll.ask", {
    "zh-CN": "提议改 Soul",
    en: "Suggesting a Soul change",
    ja: "Soul の変更を提案",
  }),
  skill_write: {
    ...entry(
      "bulb",
      "bulb.tick",
      { "zh-CN": "存技能", en: "Saving a skill", ja: "スキルを保存" },
      plain("title", {
        "zh-CN": "存技能「{}」",
        en: "Saving skill “{}”",
        ja: "スキル「{}」を保存",
      }),
    ),
    actions: {
      propose: {
        motion: "bulb.make",
        text: { "zh-CN": "总结一个技能", en: "Working out a skill", ja: "スキルをまとめる" },
        about: plain("title", {
          "zh-CN": "总结技能「{}」",
          en: "Working out skill “{}”",
          ja: "スキル「{}」をまとめる",
        }),
      },
      change: {
        motion: "bulb.run",
        text: { "zh-CN": "改技能", en: "Changing a skill", ja: "スキルを変更" },
        about: plain("name", {
          "zh-CN": "改技能「{}」",
          en: "Changing skill “{}”",
          ja: "スキル「{}」を変更",
        }),
      },
      disable: {
        motion: "bulb.halt",
        text: { "zh-CN": "停用技能", en: "Turning a skill off", ja: "スキルを無効化" },
        about: plain("name", {
          "zh-CN": "停用技能「{}」",
          en: "Turning off skill “{}”",
          ja: "スキル「{}」を無効化",
        }),
      },
      enable: {
        motion: "bulb.ask",
        text: { "zh-CN": "启用技能", en: "Turning a skill on", ja: "スキルを有効化" },
        about: plain("name", {
          "zh-CN": "启用技能「{}」",
          en: "Turning on skill “{}”",
          ja: "スキル「{}」を有効化",
        }),
      },
      restore: {
        motion: "bulb.rewind",
        text: {
          "zh-CN": "换回技能的旧版本",
          en: "Restoring a skill version",
          ja: "スキルの版を戻す",
        },
        about: plain("name", {
          "zh-CN": "技能「{}」换回旧版本",
          en: "Restoring skill “{}”",
          ja: "スキル「{}」の版を戻す",
        }),
      },
    },
  },
  workspace_file_apply: entry("file-pencil", "folder.make", {
    "zh-CN": "把改动收进你的文件",
    en: "Applying a change to your file",
    ja: "変更をファイルに反映",
  }),
  vault_list: entry("list-check", "safe.read", {
    "zh-CN": "查看保险箱",
    en: "Checking the vault",
    ja: "金庫を確認",
  }),
  password_ask: entry("device-mobile", "key.ask", {
    "zh-CN": "请你填一次密码",
    en: "Asking you for a password",
    ja: "パスワードの入力をお願い",
  }),
};

export const PROCESS_STEP_TOOL_PREFIXES: readonly string[] = Object.freeze([
  "authorized_",
  "mcp__browser__",
]);
export const PROCESS_STEP_TOOLS: readonly string[] = Object.freeze(Object.keys(PROCESS_STEPS));
export const PROCESS_STEP_ICONS_USED: readonly string[] = Object.freeze([
  ...new Set(Object.values(PROCESS_STEPS).map(({ icon }) => icon)),
]);

export const PROCESS_STEP_MOTIONS: readonly (readonly [step: string, motion: StepMotion])[] =
  Object.freeze(
    Object.entries(PROCESS_STEPS).flatMap(([tool, { motion, actions = {} }]) => [
      [tool, motion] as const,
      ...Object.entries(actions).map(
        ([action, step]) => [`${tool}.${action}`, step.motion] as const,
      ),
    ]),
  );

export function processStepLocale(locale: string): ProcessStepLocale {
  return (PROCESS_STEP_LOCALES as readonly string[]).includes(locale)
    ? (locale as ProcessStepLocale)
    : "zh-CN";
}

const PREVIOUS_TOOL_NAMES: Readonly<Record<string, string>> = {
  recall: "memory_search",
  memory_save: "memory_create",
  memory_forget: "memory_delete",
  reminder_set: "reminder_create",
  schedule_task: "scheduled_task_create",
  create_condition_task: "condition_task_create",
  update_condition_task: "condition_task_update",
  stop_condition_task: "condition_task_cancel",
  execution_task_start: "background_task_start",
  execution_task_status: "background_task_status",
  execution_task_output: "background_task_output",
  execution_task_cancel: "background_task_cancel",
  task_create: "plan_item_create",
  task_get: "plan_item_get",
  task_list: "plan_item_list",
  task_update: "plan_item_update",
  open_subthread: "subthread_open",
  send_to_subthread: "subthread_send",
  stop_subthread: "subthread_stop",
  view_subthread: "subthread_view",
  return_result: "subthread_return",
  record_result: "result_board_post",
  view_results: "result_board_read",
  wait_result: "result_board_wait",
  tell_main: "main_thread_notify",
  tell_owner: "user_notify",
  offer_options: "reply_options_create",
  record_proposal_outcome: "proposal_outcome_record",
  tool_result_recall: "tool_result_get",
};

export function currentToolName(toolName: string): string {
  return Object.hasOwn(PREVIOUS_TOOL_NAMES, toolName)
    ? (PREVIOUS_TOOL_NAMES[toolName] ?? toolName)
    : toolName;
}

export function processStepName(toolName: string): string | undefined {
  if (Object.hasOwn(PROCESS_STEPS, toolName)) return toolName;
  const current = currentToolName(toolName);
  if (current !== toolName) return current;
  return PROCESS_STEP_TOOL_PREFIXES.find(
    (candidate) => toolName.startsWith(candidate) && toolName !== candidate,
  );
}

function entryFor(toolName: string): ProcessStepEntry | undefined {
  const name = processStepName(toolName);
  return name === undefined ? undefined : PROCESS_STEPS[name];
}

function mention(value: unknown, shape: Shape): string {
  if (typeof value !== "string") return "";
  const line = value.replace(/\s+/gu, " ").trim();
  if (shape === "file") return line.split("/").filter(Boolean).at(-1) ?? "";
  if (shape === "host") {
    try {
      return new URL(line).hostname.replace(/^www\./u, "");
    } catch {
      return "";
    }
  }
  const characters = [...line];
  return characters.length > MENTION_LIMIT
    ? `${characters.slice(0, MENTION_LIMIT).join("")}…`
    : line;
}

const UNNAMED_STEP: Words = { "zh-CN": "在做一步", en: "Working on a step", ja: "作業中" };

export function unnamedStepText(locale: string): string {
  return UNNAMED_STEP[processStepLocale(locale)];
}

const SILENCE = {
  server: {
    "zh-CN": "服务器有点慢，还没问到模型",
    en: "The server is slow and has not asked the model yet",
    ja: "サーバーが遅く、まだモデルに聞けていません",
  },
  model: {
    "zh-CN": "模型还没回应",
    en: "The model has not responded yet",
    ja: "モデルからまだ返事がありません",
  },
  model_asked_elsewhere: {
    "zh-CN": "模型一直没回应，换了一条路再问",
    en: "The model did not respond, asking another way",
    ja: "モデルから返事がないため、別の経路で聞き直しています",
  },
} as const satisfies Readonly<Record<string, Words>>;

export type SilentSide = keyof typeof SILENCE;

export function silenceText(side: SilentSide, locale: string): string {
  return SILENCE[side][processStepLocale(locale)];
}

const DEVICE_WAITS = {
  owner: {
    "zh-CN": "等你点同意",
    en: "Waiting for your OK",
    ja: "許可をお待ちしています",
  },
  device: {
    "zh-CN": "等你在手机上打开 Himawari",
    en: "Waiting for you to open Himawari on your phone",
    ja: "iPhone で Himawari を開いてください",
  },
} as const satisfies Readonly<Record<string, Words>>;

export function deviceWaitText(waitingFor: keyof typeof DEVICE_WAITS, locale: string): string {
  return DEVICE_WAITS[waitingFor][processStepLocale(locale)];
}

export function processStepWritesWholeFile(toolName: string): boolean {
  return entryFor(toolName)?.writesWholeFile === true;
}

function stepFor(
  toolName: string,
  input: Readonly<Record<string, unknown>>,
): ProcessStepEntry | undefined {
  const tool = entryFor(toolName);
  const action = input["action"];
  return tool?.actions && typeof action === "string" && Object.hasOwn(tool.actions, action)
    ? { ...tool, ...tool.actions[action] }
    : tool;
}

export function processStep(
  toolName: string,
  locale: string,
  input: Readonly<Record<string, unknown>> = {},
): { readonly text: string; readonly icon: string; readonly motion: StepMotion } | undefined {
  const step = stepFor(toolName, input);
  if (!step) return undefined;
  const words = processStepLocale(locale);
  const named = step.about ? mention(input[step.about.field], step.about.shape) : "";
  return {
    text: step.about && named ? step.about.text[words].replace("{}", named) : step.text[words],
    icon: step.icon,
    motion: step.motion,
  };
}

export function processStepOnOwnerMac(
  toolName: string,
  locale: string,
  input: Readonly<Record<string, unknown>>,
): string | undefined {
  const about = stepFor(toolName, input)?.about;
  const named = about?.onOwnerMac ? mention(input[about.field], about.shape) : "";
  return named ? about?.onOwnerMac?.[processStepLocale(locale)].replace("{}", named) : undefined;
}

const ON_OWNER_MAC: Words = {
  "zh-CN": "{} · 在你 Mac 上",
  en: "{} · on your Mac",
  ja: "{} · あなたの Mac で",
};

export function stepTextOnOwnerMac(text: string, locale: string): string {
  return ON_OWNER_MAC[processStepLocale(locale)].replace("{}", () => text);
}
