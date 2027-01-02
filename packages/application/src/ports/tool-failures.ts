export interface ToolFailure {
  readonly title: string;
  readonly meaning: string;
}

const WEB_FAILURES = {
  WEB_FETCH_UNREACHABLE: { title: "网页打不开", meaning: "页面不存在、要登录，或者网站不让读。" },
  WEB_FETCH_TIMEOUT: { title: "网页等太久，没读到", meaning: "等到时限也没有内容回来。" },
  WEB_FETCH_RATE_LIMITED: {
    title: "读网页读得太密，被限流",
    meaning: "读网页的服务要求歇几秒再读。",
  },
  WEB_FETCH_UNAVAILABLE: {
    title: "读网页的服务用不了",
    meaning: "不是网页的问题，是我们用的读取服务当时没回应。",
  },
  WEB_FETCH_INPUT_UNSUPPORTED: { title: "这种网址读不了", meaning: "读取服务不支持这类网址。" },
  WEB_FETCH_INPUT_INVALID: {
    title: "网址写得不对",
    meaning: "只能读公开的网址，不能是内网地址，也不能带账号密码。",
  },
  WEB_FETCH_TOO_LARGE: { title: "网页太大，读不下", meaning: "内容超过一次能读的上限。" },
  WEB_ADDRESS_REFUSED: {
    title: "网址通到内网，没有打开",
    meaning: "只打开公开的网址；中途跳到内网或带账号密码的地址也不打开。",
  },
  WEB_PICTURE_TOO_LARGE: {
    title: "网上的图片文件太大",
    meaning: "超过上传文件的大小上限，没有取下来。",
  },
  WEB_PICTURE_INTERRUPTED: {
    title: "网上的图片没下载完",
    meaning: "对方中途断开，或者太慢超过时限。",
  },
  WEB_SEARCH_TIMEOUT: { title: "搜索等太久，没结果", meaning: "等到时限也没有结果回来。" },
  WEB_SEARCH_RATE_LIMITED: { title: "搜得太密，被限流", meaning: "搜索服务要求歇几秒再搜。" },
  WEB_SEARCH_UNAVAILABLE: { title: "搜索服务用不了", meaning: "我们用的搜索服务当时没回应。" },
  WEB_SEARCH_INPUT_UNSUPPORTED: { title: "搜索服务不接受这句话", meaning: "例如要搜的内容太长。" },
  WEB_SEARCH_INPUT_INVALID: {
    title: "要搜的内容写得不对",
    meaning: "不能为空、不能太长，也不能带密码或密钥。",
  },
  WEB_SEARCH_TOO_LARGE: { title: "搜索结果太多，收不下", meaning: "一次返回的内容超过上限。" },
  OUTBOUND_SECRET_NOT_SENT: {
    title: "要送出去的内容里有密码，拦下了",
    meaning: "网址或要填的字里带着密码、密钥，没有送出去。",
  },
  OUTBOUND_CONTENT_RETURNED: {
    title: "要送出去的内容里可能有隐私，先退回",
    meaning: "没有送出去，让它去掉用不着的部分再来。",
  },
};

const BROWSER_FAILURES = {
  BROWSER_COMPUTER_UNAVAILABLE: {
    title: "浏览器所在的电脑没开起来",
    meaning: "浏览器跑在你那台云端电脑里，电脑当时用不了。",
  },
  BROWSER_UNAVAILABLE: { title: "浏览器用不了", meaning: "浏览器这边出错，没说清是哪一步。" },
  BROWSER_FAILED: { title: "浏览器出错了", meaning: "浏览器程序自己报错，没有归到更具体的原因。" },
  BROWSER_START_FAILED: { title: "浏览器没启动起来", meaning: "电脑开着，浏览器程序没能打开。" },
  BROWSER_BUSY: { title: "浏览器正忙着", meaning: "上一个动作还没做完，这一步没有做。" },
  BROWSER_HOME_UNAVAILABLE: {
    title: "浏览器存资料的地方打不开",
    meaning: "登录状态和下载都存在那里，打不开就没法开始。",
  },
  BROWSER_PROXY_UNSUPPORTED: {
    title: "浏览器的上网通道不对",
    meaning: "上网设置和浏览器对不上，没有打开网页。",
  },
  BROWSER_NAVIGATION_FAILED: {
    title: "网站没打开",
    meaning: "网站拒绝了，或者在时限内一直没有回应。",
  },
  BROWSER_NAVIGATION_TIMEOUT: {
    title: "网页等太久，没打开",
    meaning: "Mac 上的 Chrome 等到时限，网页还没打开。",
  },
  BROWSER_SCREENSHOT_TIMEOUT: {
    title: "网页的画面没截到",
    meaning: "等到时限也没有拿到画面。",
  },
  BROWSER_DEADLINE_PASSED: { title: "浏览器这一步到时限了", meaning: "时间用完，这一步没做成。" },
  BROWSER_INPUT_INVALID: {
    title: "给浏览器的指令写得不对",
    meaning: "少写了一项，或者写了不认识的动作。",
  },
  BROWSER_ACTION_FAILED: {
    title: "网页上这一下没点成或没填成",
    meaning: "网页和浏览器都还在，可以换个办法再做。",
  },
  BROWSER_REF_UNKNOWN: {
    title: "要点的东西在网页上找不到了",
    meaning: "网页变过，原来的编号对不上。",
  },
  BROWSER_NO_PAGE: { title: "浏览器里还没有打开网页", meaning: "要先打开一个网页。" },
  BROWSER_PAGE_LEFT: { title: "网页已经离开了", meaning: "要操作的那一页不在了。" },
  BROWSER_STEP_LEFT: { title: "网页中途换了页", meaning: "动作做到一半，网页跳走了。" },
  BROWSER_PAGE_REOPENED: {
    title: "网页刚重新打开过",
    meaning: "电脑关过或闲置过，原来的编号不能用了。",
  },
  BROWSER_PAGE_TAKEN: {
    title: "网页被另一件事换走了",
    meaning: "同时做的另一件事打开了别的网页，这一步没有做。",
  },
  BROWSER_POP_UP: { title: "网页弹出了一个框", meaning: "要先回答弹出的框。" },
  BROWSER_POP_UP_OPEN: { title: "网页弹出的框还等着回答", meaning: "回答了它才能接着操作。" },
  BROWSER_OUTPUT_TOO_LARGE: {
    title: "网页内容太多，收不下",
    meaning: "浏览器返回的内容超过上限。",
  },
  BROWSER_SITE_NOT_ALLOWED: { title: "这个网址不许打开", meaning: "网址没有被允许，页面没打开。" },
  BROWSER_SITE_REFUSED_LATELY: {
    title: "这个网站刚拒绝过，没有再去",
    meaning: "它最近拒绝过云端的浏览器，这次没有真的打开。",
  },
  BROWSER_SIGNED_IN_SITE: {
    title: "这个网站登录着你的账号，要先问你",
    meaning: "这一步没有直接做。",
  },
  BROWSER_CLICK_NEEDS_APPROVAL: {
    title: "这一下点击要先问你",
    meaning: "点下去会有后果，没有直接点。",
  },
  BROWSER_CARD_WANTED: {
    title: "这一步有后果，要先给你看卡片",
    meaning: "还没有做，等带上卡片再来。",
  },
  BROWSER_CARD_DIFFERS: {
    title: "卡片和网页对不上，没有提交",
    meaning: "提交前核对时发现写的和网页不一样。",
  },
  BROWSER_CARD_NOT_CHECKED: {
    title: "提交前没核对成，没有提交",
    meaning: "核对这一步自己没做成。",
  },
  BROWSER_CARD_OWNERS_STEP: {
    title: "这一步要你自己来",
    meaning: "例如注册账号、接受条款，没有替你提交。",
  },
  BROWSER_CARD_PAGE_INSTRUCTS: { title: "网页里有想左右 AI 的话，停下了", meaning: "没有提交。" },
  BROWSER_PURCHASE_NUMBERS: { title: "付款卡上的数目写得不对", meaning: "没有问你，也没有付。" },
  BROWSER_PURCHASE_NOT_ON_PAGE: {
    title: "付款卡写的东西网页上没有",
    meaning: "没有问你，也没有付。",
  },
  BROWSER_PURCHASE_DIFFERS: { title: "付款卡和网页对不上", meaning: "没有问你，也没有付。" },
  BROWSER_PURCHASE_CLOSED: { title: "这一单已经结束，不能再付", meaning: "没有问你，也没有付。" },
  BROWSER_PURCHASE_NOT_PAYING: { title: "这一页还不能付款", meaning: "没有问你，也没有付。" },
  BROWSER_PAYMENT_NOT_A_PURCHASE: { title: "这不是普通的买东西，要你自己付", meaning: "没有付。" },
  BROWSER_PAYMENT_CHARGES_AGAIN: {
    title: "这一单以后还会扣钱，要你自己付",
    meaning: "例如订阅，没有付。",
  },
  BROWSER_PAYMENT_NOT_STORED: {
    title: "网站上没有存好的付款方式",
    meaning: "要你自己点最后一下，没有付。",
  },
  BROWSER_PAYMENT_SHOP_TERMS: {
    title: "这家店的条款不让 AI 代付",
    meaning: "要你自己点最后一下，没有付。",
  },
  BROWSER_PAYMENT_CHANGED: {
    title: "你同意以后网页变了，没有付",
    meaning: "付款前再核对时发现和你同意的不一样。",
  },
  BROWSER_PAYMENT_UNCONFIRMED: {
    title: "上一次付款还没确认，不再按",
    meaning: "按过一次付款，还不知道成没成。",
  },
  BROWSER_PAYMENT_ON_MAC: { title: "网页开在你的 Mac 上，付款要你自己点", meaning: "没有付。" },
  BROWSER_PAY_BUTTON: {
    title: "普通点击不能按付款按钮",
    meaning: "付款要走专门的一步，没有按下去。",
  },
  BROWSER_NO_PAYMENT_WAITING: { title: "这家店没有等着对账的付款", meaning: "没有要核对的单子。" },
  BROWSER_DOWNLOAD_UNKNOWN: { title: "要下载的文件找不到", meaning: "浏览器里没有这一次下载。" },
  BROWSER_DOWNLOAD_INCOMPLETE: { title: "文件没下载完", meaning: "下载中途断了。" },
  BROWSER_UPLOAD_UNKNOWN: { title: "网页没在等文件", meaning: "找不到要交文件的地方。" },
  BROWSER_FILE_WANTED: { title: "网页在等一个文件", meaning: "要先选好文件再继续。" },
  BROWSER_FILE_NOT_READ: { title: "要交给网页的文件读不出来", meaning: "文件没能从电脑里读出来。" },
  BROWSER_FILE_ON_MAC: {
    title: "网页开在你的 Mac 上，交不了云端的文件",
    meaning: "两台电脑的文件不通。",
  },
  BROWSER_SIGN_UP_REFUSED: {
    title: "没有注册",
    meaning: "这一步看起来会收钱，或者卡上有要紧的事没写清。",
  },
  BROWSER_OWN_ACCOUNT_WANTED: {
    title: "这一页不是 Himawari 自己的账号",
    meaning: "注册和收验证码只能用在 Himawari 自己的账号上。",
  },
  BROWSER_OWN_MAILBOX_UNAVAILABLE: {
    title: "Himawari 自己的邮箱用不了",
    meaning: "收不到验证码或确认信。",
  },
  BROWSER_MAIL_REFUSED: {
    title: "信里的验证码或链接不能用在这里",
    meaning: "这个网站的地址收不了信，或者对不上。",
  },
  BROWSER_SIGN_IN_FORM_CHANGED: {
    title: "登录框变了，没有填",
    meaning: "要填的时候网页已经不一样了。",
  },
  BROWSER_SIGN_IN_NOT_PENDING: {
    title: "没有在等着填的登录",
    meaning: "这一次登录已经结束或取消。",
  },
  BROWSER_NOT_IN_CONTROL: {
    title: "浏览器现在不归这一步操作",
    meaning: "操作权在别处，这一步没有做。",
  },
  BROWSER_USER_IN_CONTROL: { title: "你正在自己操作浏览器", meaning: "它的动作被拦下，等你交还。" },
  BROWSER_OWNER_STOPPED: {
    title: "你在 Mac 的 Chrome 里叫停了",
    meaning: "你点了那个标签页，或者按了 Esc。",
  },
  BROWSER_MAC_CHROME_GONE: {
    title: "你的 Mac 断开了",
    meaning: "在 Mac 的 Chrome 里办到一半，连接断了。",
  },
  BROWSER_MAC_CHROME_OUTDATED: {
    title: "Mac 上的 Chrome 扩展太旧",
    meaning: "旧扩展不会做这一步，要更新。",
  },
  BROWSER_MAC_CHROME_TIMEOUT: {
    title: "Mac 上的 Chrome 没有回应",
    meaning: "等到时限也没有回答。",
  },
  BROWSER_MAC_DECLINED: { title: "你没同意用 Mac 上的 Chrome", meaning: "没有在 Mac 上打开。" },
  BROWSER_MAC_NO_WAY_BACK: {
    title: "网页在你的 Mac 上，换不回云端",
    meaning: "这件事要在 Mac 上接着做。",
  },
};

const PASSWORD_FAILURES = {
  VAULT_UNAVAILABLE: { title: "密码库用不了", meaning: "密码库这边出错，没有填。" },
  VAULT_TOOL_INPUT_INVALID: { title: "查密码库的指令写得不对", meaning: "参数少了或不合要求。" },
  VAULT_INPUT_INVALID: { title: "交给密码库的内容不对", meaning: "没有填。" },
  VAULT_ITEM_NOT_FOUND: { title: "密码库里没有这一条", meaning: "可能已经删了，或者还没存。" },
  VAULT_ORIGIN_NOT_ALLOWED: {
    title: "这条密码不能用在这个网站",
    meaning: "网址和存的时候对不上，没有填。",
  },
  VAULT_BACKGROUND_NOT_ALLOWED: { title: "后台做事时不能用密码", meaning: "要你在场才行。" },
  VAULT_MANIFEST_CONFLICT: { title: "密码库的清单刚变过", meaning: "两边不一致，这一步没有做。" },
  VAULT_VERSION_NOT_NEWER: { title: "密码库里已经有更新的一份", meaning: "这一份比较旧，没有用。" },
  VAULT_TOO_MANY_ITEMS: { title: "密码库条数到上限了", meaning: "放不下更多。" },
  VAULT_REQUEST_NOT_FOUND: { title: "这次要密码的请求找不到了", meaning: "可能已经过期。" },
  VAULT_REQUEST_MISMATCH: {
    title: "这次要密码的请求对不上",
    meaning: "手机批的和它要的不是同一件，没有填。",
  },
  VAULT_REQUEST_CLOSED: { title: "这次要密码的请求已经结束", meaning: "没有填。" },
  VAULT_CONFIRMATION_REQUIRED: { title: "用密码要你当场确认", meaning: "还没有确认，没有填。" },
  VAULT_RELEASE_UNREADABLE: { title: "手机交来的密码打不开", meaning: "内容解不开，没有填。" },
  VAULT_CODE_UNAVAILABLE: { title: "算不出验证码", meaning: "这一条没有存能算验证码的内容。" },
  VAULT_TOO_MANY_CODE_REQUESTS: { title: "要验证码要得太多次", meaning: "先歇一会儿再要。" },
  VAULT_DENIED: { title: "你没同意用这条密码", meaning: "没有填。" },
  VAULT_EXPIRED: { title: "等你批准用密码，等过时了", meaning: "时限内没有批准，没有填。" },
  VAULT_CODE_DECLINED: { title: "你没给验证码", meaning: "没有填。" },
  VAULT_CODE_EXPIRED: { title: "等你输入验证码，等过时了", meaning: "时限内没有输入。" },
  VAULT_ASK_AGAIN: {
    title: "等你批准时 Himawari 换了新版本",
    meaning: "手机上那张卡作废了，要重新问。",
  },
  VAULT_FIELD_MISSING: { title: "网页上找不到填密码的地方", meaning: "没有填。" },
  VAULT_PAGE_CHANGED: { title: "要填密码时网页变了", meaning: "为了安全没有填。" },
  VAULT_FIELD_NOT_ALLOWED: {
    title: "网页上那一栏填不了",
    meaning: "那一栏不是账号或密码框，或者看不见、不能填，所以没有填。",
  },
  VAULT_FORM_ELSEWHERE: {
    title: "这个登录框会把密码交给别的网站",
    meaning: "为了安全没有填。",
  },
  VAULT_PAGE_NOT_HTTPS: { title: "这个网页没有加密，不填密码", meaning: "网址不是 https 开头。" },
  PASSWORD_ASK_INPUT_INVALID: { title: "问你要密码的指令写得不对", meaning: "没有问到你这里。" },
  PASSWORD_ASK_UNAVAILABLE: { title: "没能问你要密码", meaning: "问密码的那一步出错了。" },
};

const APP_FAILURES = {
  APP_ACTION_FAILED: { title: "接的应用没办成", meaning: "应用那边出错，没有说清原因。" },
  APP_ACTION_INVALID: { title: "给应用的内容写得不对", meaning: "应用不接受，没有办。" },
  APP_ACTION_NOT_CONNECTED: { title: "这个应用还没接上", meaning: "要先授权。" },
  APP_ACTION_NO_APP: { title: "没有这个应用", meaning: "接着的应用里找不到。" },
  APP_ACTION_UNKNOWN: { title: "这个应用没有这个功能", meaning: "找不到要用的那一项。" },
  APP_ACTION_UNSUPPORTED: { title: "这个应用的功能现在用不了", meaning: "还不支持这样调用。" },
  APP_CODE_FAILED: { title: "一次办几步的小程序出错了", meaning: "它写的程序没有跑通。" },
  APP_CODE_NOT_REPEATABLE: {
    title: "一次办几步的小程序前后不一致",
    meaning: "再跑时和上次不一样，停下了。",
  },
  APP_CODE_TIMEOUT: { title: "一次办几步的小程序跑太久", meaning: "到时限停下了。" },
  APP_CODE_UNAVAILABLE: { title: "一次办几步的小程序跑不了", meaning: "运行它的电脑当时用不了。" },
  OWNER_WITHDREW: { title: "你撤回了，没有办", meaning: "你在它动手前撤回了这一步。" },
  MAIL_READ_INPUT_INVALID: { title: "查邮件的条件写得不对", meaning: "没有去查。" },
  MAIL_READ_UNAVAILABLE: { title: "邮件读不了", meaning: "邮箱那边没有回应，或者授权过期。" },
  MAIL_SEND_INPUT_INVALID: {
    title: "要发的邮件写得不全",
    meaning: "收件人或内容不合要求，没有发。",
  },
  MAIL_SEND_UNAVAILABLE: { title: "邮件发不出去", meaning: "邮箱那边没有回应，或者授权过期。" },
  PHONE_CALL_INPUT_INVALID: { title: "打电话的内容写得不全", meaning: "没有打。" },
  PHONE_CALL_UNAVAILABLE: { title: "电话打不了", meaning: "电话线路当时用不了。" },
};

const DEVICE_FAILURES = {
  DEVICE_ACTION_INPUT_INVALID: { title: "让手机做的事写得不对", meaning: "没有发到手机。" },
  DEVICE_ACTION_UNAVAILABLE: { title: "手机这一步做不了", meaning: "手机没连着，或者没有回应。" },
  DEVICE_ACTION_FILE_UNREADABLE: { title: "要交给手机的文件读不出来", meaning: "没有发到手机。" },
  PERCEPTION_READ_INPUT_INVALID: { title: "读手机数据的条件写得不对", meaning: "没有去读。" },
  PERCEPTION_READ_UNAVAILABLE: {
    title: "手机上的数据读不到",
    meaning: "手机没连着，或者没有给权限。",
  },
  VIEW_KEEP_FAILED: { title: "照片没存成", meaning: "把通话里的画面存成照片的那一步出错了。" },
  VIEW_LOOK_FAILED: { title: "没看成画面", meaning: "取画面的那一步出错了。" },
};

const COMPUTER_FAILURES = {
  COMPUTER_NOT_CONFIGURED: { title: "没有可用的云端电脑", meaning: "这里没有配电脑。" },
  COMPUTER_UNAVAILABLE: { title: "云端电脑用不了", meaning: "电脑当时没有回应。" },
  COMPUTER_START_FAILED: { title: "云端电脑没开起来", meaning: "启动时出错。" },
  COMPUTER_WAITING_FOR_MEMORY: {
    title: "内存不够，电脑没开起来",
    meaning: "别的活占着内存，要等一等。",
  },
  COMPUTER_WAITING_FOR_DISK: { title: "磁盘不够，电脑没开起来", meaning: "要先腾出地方。" },
  COMPUTER_DEADLINE_PASSED: { title: "电脑里的命令跑太久", meaning: "到时限停下了。" },
  COMPUTER_REQUEST_INVALID: { title: "给电脑的指令写得不对", meaning: "没有跑。" },
  COMPUTER_SEED_FAILED: { title: "文件没能放进电脑", meaning: "准备工作目录时出错。" },
  COMPUTER_CANCELLED: { title: "电脑里的命令被叫停", meaning: "没有跑完。" },
  COMPUTER_DRAFT_FAILED: {
    title: "改动没能先存成草稿",
    meaning: "命令可能跑了，文件改动没有存下。",
  },
  COMPUTER_COMMAND_UNKNOWN: {
    title: "不知道电脑里的命令跑完没有",
    meaning: "中途断开，没能接回来。",
  },
  COMPUTER_PROGRAM_NOT_RUNNING: { title: "电脑里的程序没在跑", meaning: "要先把它开起来。" },
  COMPUTER_FILES_NOT_SAVED: {
    title: "命令跑完了，文件没全存下",
    meaning: "有的文件和别处的改动撞上了。",
  },
  COMPUTER_RESULT_UNKNOWN: { title: "不知道电脑里那一步办成没有", meaning: "没有拿到结果。" },
  COMPUTER_TOOL_FAILED: { title: "电脑里的命令没跑通", meaning: "命令自己报错，具体在原文里。" },
  PI_RESULT_OUTPUT_LIMIT: { title: "命令的输出太多，收不下", meaning: "超过一次能收的上限。" },
  PI_RUNNER_ENDED: { title: "电脑里跑命令的程序中途停了", meaning: "没有拿到完整结果。" },
  PI_RUNNER_EXECUTION_FAILED: {
    title: "电脑里跑命令的程序出错了",
    meaning: "命令没有正常开始或结束。",
  },
  CODING_BINDING_UNAVAILABLE: { title: "这一轮没配好文件和命令工具", meaning: "没有动手。" },
  CODING_COMPUTER_UNAVAILABLE: { title: "这一轮没有可用的电脑", meaning: "没有动手。" },
  CODING_CONTEXT_CHANGED: {
    title: "准备动手时情况变了",
    meaning: "权限或目录和刚才不一样，没有动手。",
  },
  CODING_DIRECTORY_UNAVAILABLE: { title: "工作目录用不了", meaning: "没有动手。" },
  CODING_INPUT_TOO_LARGE: { title: "一次写的内容太长", meaning: "超过上限，没有动手。" },
  CODING_PATH_IS_DIRECTORY: { title: "要读的是文件夹，不是文件", meaning: "没有动手。" },
  CODING_PATH_OUTSIDE_SCOPE: {
    title: "文件在工作目录外面",
    meaning: "只能动工作目录里的，没有动手。",
  },
  CODING_PATH_REQUIRED: { title: "没写要动哪个文件", meaning: "没有动手。" },
  CODING_REQUEST_EXPIRED: { title: "这一步等太久，作废了", meaning: "没有动手。" },
  FILE_VERSION_CONFLICT: { title: "文件刚被别处改过", meaning: "为了不盖掉别处的改动，没有写。" },
  FILE_CHANGED_BY_ANOTHER_TASK: {
    title: "文件刚被另一件事改过",
    meaning: "为了不盖掉它的改动，没有写。",
  },
  FILE_NOT_FOUND: { title: "找不到这个文件", meaning: "工作目录里没有。" },
  FILE_OUTSIDE_WORKSPACE: { title: "这个文件不在工作目录里", meaning: "没有读。" },
  PICTURE_UNREADABLE: { title: "图片打不开", meaning: "文件坏了，或者不是能打开的图片。" },
  PICTURE_TOO_LARGE: { title: "图片长宽太大", meaning: "解开会占满电脑的内存，没有打开。" },
  PICTURE_PART_INVALID: { title: "要看图的哪一块写得不对", meaning: "没有打开图片。" },
  PICTURE_MODEL_CANNOT_SEE: { title: "当前模型看不了图片", meaning: "图片还在电脑里。" },
  FILE_TOO_LARGE: { title: "文件太大", meaning: "超过上限。" },
  WORKSPACE_GRANT_UNAVAILABLE: { title: "没有动这个文件夹的权限", meaning: "没有动手。" },
  BACKGROUND_COMMAND_NOT_FOUND: { title: "找不到这条后台命令", meaning: "可能已经结束或清掉了。" },
  MANAGED_TASK_INPUT_INVALID: { title: "查后台命令的参数不对", meaning: "没有去查。" },
};

const MEMORY_FAILURES = {
  MEMORY_WRITE_INPUT_INVALID: { title: "要记的内容写得不对", meaning: "没有记下。" },
  MEMORY_WRITE_TOO_LONG: { title: "要记的内容太长", meaning: "没有记下。" },
  MEMORY_WRITE_SECRET: { title: "要记的内容里有密码", meaning: "密码不进记忆，没有记下。" },
  MEMORY_WRITE_EVIDENCE_MISSING: { title: "没写这条记忆的依据", meaning: "没有记下。" },
  MEMORY_WRITE_QUOTE_NOT_OWNER: { title: "引用的不是你说的话", meaning: "没有记下。" },
  MEMORY_WRITE_QUOTE_NOT_FOUND: { title: "引用的原话找不到", meaning: "没有记下。" },
  MEMORY_WRITE_MEANING_NOT_CONFIRMED: {
    title: "要记的和你的原话意思不一样",
    meaning: "核对没有通过，没有记下。",
  },
  MEMORY_WRITE_MEANING_UNANSWERED: {
    title: "没核对成是不是你的意思",
    meaning: "核对的模型没有回答，没有记下。",
  },
  MEMORY_WRITE_FILE_NOT_ASKED: { title: "你没让它把这个文件记进记忆", meaning: "没有记下。" },
  MEMORY_WRITE_FILE_CHECK_UNANSWERED: {
    title: "没核对成你要不要记这个文件",
    meaning: "核对的模型没有回答，没有记下。",
  },
  MEMORY_WRITE_FILE_NOT_FOUND: { title: "要记的文件找不到", meaning: "没有记下。" },
  MEMORY_WRITE_FILE_UNREADABLE: { title: "要记的文件读不出来", meaning: "没有记下。" },
  MEMORY_WRITE_FILE_UNFINISHED: {
    title: "文件只记了一部分",
    meaning: "读过的部分已经记下，剩下的没有。",
  },
  MEMORY_WRITE_FILE_DAILY_LIMIT: { title: "今天记文件的量到上限了", meaning: "剩下的没有记。" },
  MEMORY_WRITE_FILE_SPLIT_FAILED: { title: "文件没能拆开来记", meaning: "有一部分没有记下。" },
  MEMORY_WRITE_OWNER_WORDS_KEPT: {
    title: "这条是你说的，不能替你改",
    meaning: "原来的记忆没有动。",
  },
  MEMORY_WRITE_BASIS_INVALID: { title: "这条记忆的依据不对", meaning: "没有记下。" },
  MEMORY_WRITE_NOT_FOUND: { title: "要改的那条记忆找不到", meaning: "没有改。" },
  MEMORY_WRITE_RULE_NEEDS_OWNER_WORDS: { title: "立规则要有你的原话", meaning: "没有记下。" },
  MEMORY_WRITE_RULE_QUOTE_NOT_WHOLE: { title: "立规则时你的话没引全", meaning: "没有记下。" },
  MEMORY_WRITE_RULE_NOT_CONFIRMED: { title: "没确认这是你要立的规则", meaning: "没有记下。" },
  MEMORY_WRITE_RULE_CHECK_UNANSWERED: {
    title: "没核对成这是不是规则",
    meaning: "核对的模型没有回答，没有记下。",
  },
  MEMORY_WRITE_RUN_LIMIT: { title: "这一轮记得太多了", meaning: "到了一轮的上限，没有再记。" },
  MEMORY_WRITE_CHANGED: { title: "这条记忆刚被改过", meaning: "为了不盖掉新的，没有改。" },
  MEMORY_WRITE_PAUSED: { title: "记忆正停着", meaning: "没有记下。" },
  MEMORY_WRITE_UNAVAILABLE: { title: "记忆写不进去", meaning: "存记忆的那一步出错了。" },
  MEMORY_RECALL_INPUT_INVALID: { title: "找记忆的条件写得不对", meaning: "没有去找。" },
  MEMORY_RECALL_UNAVAILABLE: { title: "记忆找不了", meaning: "找记忆的那一步出错了。" },
  MEMORY_OPEN_INPUT_INVALID: { title: "打开记忆的编号不对", meaning: "没有打开。" },
  MEMORY_OPEN_UNAVAILABLE: { title: "这条记忆打不开", meaning: "可能已经删了，或者当时出错。" },
  CONVERSATION_INPUT_INVALID: { title: "找以前对话的条件不对", meaning: "没有去找。" },
  CONVERSATION_UNAVAILABLE: { title: "以前的对话找不了", meaning: "查对话的那一步出错了。" },
  SOUL_INVALID: { title: "性格那一页写得不对", meaning: "没有改。" },
  SOUL_FAILED: { title: "性格那一页没改成", meaning: "存的时候出错。" },
  SOUL_LINE_NOT_FOUND: { title: "性格里没有要改的那一行", meaning: "没有改。" },
  SOUL_TOO_LONG: { title: "性格那一页太长", meaning: "没有改。" },
  SOUL_EMPTY: { title: "性格那一页不能是空的", meaning: "没有改。" },
  SOUL_UNCHANGED: { title: "性格那一页没有变化", meaning: "改前改后一样。" },
  SOUL_SECRET: { title: "性格那一页里有密码", meaning: "没有改。" },
  SOUL_NOT_ASKED: { title: "你没让它改性格", meaning: "没有改。" },
  SOUL_CHANGED: { title: "性格那一页刚被改过", meaning: "为了不盖掉新的，没有改。" },
  SOUL_QUOTE_NOT_FOUND: { title: "改性格时引用的原话找不到", meaning: "没有改。" },
  SOUL_EVIDENCE_MISSING: { title: "没写为什么要改性格", meaning: "没有改。" },
  SOUL_PROPOSAL_WAITING: { title: "上一次改性格的提议还等你答", meaning: "没有再提。" },
};

const LATER_FAILURES = {
  REMINDER_INPUT_INVALID: { title: "提醒写得不对", meaning: "没有设上。" },
  REMINDER_TIME_INVALID: {
    title: "提醒的时间不对",
    meaning: "时间已经过了，或者写法不认识，没有设上。",
  },
  REMINDER_TEXT_REFUSED: { title: "提醒的内容不能这样写", meaning: "没有设上。" },
  REMINDER_NOT_FOUND: { title: "找不到这条提醒", meaning: "可能已经响过或删了。" },
  REMINDER_MEMORY_NOT_READY: { title: "提醒要用的记忆还没准备好", meaning: "没有设上。" },
  REMINDER_UNAVAILABLE: { title: "提醒没设成", meaning: "存提醒的那一步出错了。" },
  REVIEW_INPUT_INVALID: { title: "下次回顾写得不对", meaning: "没有定下。" },
  REVIEW_TIME_NOT_FUTURE: { title: "下次回顾的时间已经过了", meaning: "没有定下。" },
  REVIEW_UNAVAILABLE: { title: "下次回顾没定成", meaning: "存的那一步出错了。" },
  MISSED_RECORD_INPUT_INVALID: { title: "漏掉的事记得不对", meaning: "没有记下。" },
  RECOVERY_INPUT_INVALID: { title: "等恢复再试的条件写得不对", meaning: "没有挂上。" },
  RECOVERY_ITEM_NOT_FOUND: { title: "找不到这件等恢复的事", meaning: "可能已经做完或取消。" },
  RECOVERY_MESSAGE_NOT_OWNERS: { title: "等恢复再试时引用的不是你的话", meaning: "没有挂上。" },
  RECOVERY_STEP_NOT_FOUND: { title: "找不到要等恢复再试的那一步", meaning: "没有挂上。" },
  RECOVERY_WAIT_UNAVAILABLE: { title: "没能挂上等恢复再试", meaning: "存的那一步出错了。" },
  OWED_INPUT_INVALID: { title: "欠着的事写得不对", meaning: "没有记下。" },
  OWED_ITEM_NOT_FOUND: { title: "找不到这件欠着的事", meaning: "编号不存在。" },
  OWED_MESSAGE_NOT_OWNERS: { title: "记欠着的事时引用的不是你的话", meaning: "没有记下。" },
  OWED_OWNER_MESSAGE_REQUIRED: { title: "记欠着的事要引用你说的话", meaning: "没有记下。" },
  OWED_REASON_REQUIRED: { title: "没写为什么欠着", meaning: "没有记下。" },
  OWED_ABILITY_UNKNOWN: { title: "写了不存在的本事", meaning: "清单上没有这一项，没有记下。" },
  OWED_ALREADY_ASKED: { title: "这件欠着的事已经问过你", meaning: "没有再问。" },
  OWED_NOT_AGREED: { title: "这件欠着的事你还没同意", meaning: "没有往下做。" },
  OWED_NOT_WAITING: { title: "这件欠着的事没在等", meaning: "不用再处理。" },
  OWED_NOT_RECORDED: { title: "说记下的欠事其实没记", meaning: "有编号查不到。" },
  OWED_NOT_CHECKED: { title: "有的欠事没交代", meaning: "要核的几件没有说清。" },
  OWED_NO_REVIEW_OPEN: { title: "现在没有要回头看的欠事", meaning: "不用处理。" },
  OWED_UNAVAILABLE: { title: "欠着的事没记成", meaning: "存的那一步出错了。" },
};

const TALK_FAILURES = {
  TELL_OWNER_INPUT_INVALID: { title: "要告诉你的话写得不对", meaning: "没有发出来。" },
  TELL_OWNER_NOT_AVAILABLE: { title: "这一轮不能主动跟你说话", meaning: "没有发出来。" },
  TELL_OWNER_OWED_NOT_OFFERED: { title: "要说的欠事不在这一轮给它的里面", meaning: "没有发出来。" },
  TELL_OWNER_UNAVAILABLE: { title: "没能把话发给你", meaning: "发消息的那一步出错了。" },
  OFFER_OPTIONS_INPUT_INVALID: { title: "给你的选项写得不对", meaning: "没有挂上。" },
  OFFER_OPTIONS_NOT_AVAILABLE: { title: "这一轮不能给选项", meaning: "没有挂上。" },
  OFFER_OPTIONS_UNAVAILABLE: { title: "选项没挂上", meaning: "挂选项的那一步出错了。" },
  PROPOSAL_INPUT_INVALID: { title: "提议写得不对", meaning: "没有发出来。" },
  PROPOSAL_OUTCOME_INVALID: { title: "提议的结果写得不对", meaning: "没有记下。" },
  PROPOSAL_OUTCOME_UNAVAILABLE: { title: "提议的结果没记成", meaning: "存的那一步出错了。" },
  APPROVAL_WITHDRAW_INPUT_INVALID: { title: "收卡的请求写得不对", meaning: "卡还在。" },
  APPROVAL_WITHDRAW_UNAVAILABLE: { title: "卡没收掉", meaning: "存的那一步出错了。" },
  CHAT_DELETION_OFFER_INPUT_INVALID: { title: "删聊天的请求写得不对", meaning: "什么都没删。" },
  CHAT_DELETION_OFFER_NOT_AVAILABLE: { title: "这里不能删聊天", meaning: "什么都没删。" },
  CHAT_DELETION_OFFER_NOT_FOUND: { title: "找不到要删的聊天", meaning: "什么都没删。" },
  CHAT_DELETION_OFFER_UNAVAILABLE: { title: "删聊天的确认没挂上", meaning: "什么都没删。" },
  SETTINGS_INVALID: { title: "设置的内容不对", meaning: "没有改。" },
  SETTINGS_UNKNOWN: { title: "没有这个设置", meaning: "没有改。" },
  SETTINGS_REJECTED: { title: "设置没改成", meaning: "没有通过检查，或者当时出错。" },
  SETTINGS_NOT_UNDOABLE: { title: "这个设置退不回去", meaning: "没有改。" },
  SETTINGS_NO_SESSION: { title: "没有正在用的 App，改不了设置", meaning: "没有改。" },
};

const SKILL_FAILURES = {
  SKILL_INPUT_INVALID: { title: "读技能的参数不对", meaning: "没有读到。" },
  SKILL_UNKNOWN: { title: "没有这个技能", meaning: "没有读到。" },
  SKILL_DIGEST_MISMATCH: { title: "技能的内容和登记的不一样", meaning: "为了安全没有用。" },
  SKILL_WRITE_INVALID: { title: "技能写得不对", meaning: "没有存。" },
  SKILL_WRITE_FAILED: { title: "技能没存成", meaning: "存的那一步出错了。" },
  SKILL_QUOTE_NOT_FOUND: { title: "写技能时引用的原话找不到", meaning: "没有存。" },
  SKILL_EXISTS: { title: "已经有同名的技能", meaning: "没有存。" },
  SKILL_MISSING: { title: "要改的技能找不到", meaning: "没有改。" },
  SKILL_CHANGED: { title: "技能刚被改过", meaning: "为了不盖掉新的，没有存。" },
  SKILL_CHOICE_INVALID: { title: "试读技能时选得不对", meaning: "没有记下。" },
  SKILL_DESCRIPTION_INVALID: { title: "技能的说明写得不对", meaning: "没有记下。" },
  SKILL_TRIAL_PLAN_INVALID: { title: "技能试跑的安排不对", meaning: "没有开始试。" },
  TRIAL_TOOL_FAILED: { title: "试跑的结果没记成", meaning: "程序这边出错。" },
  TRIAL_WORK_GONE: { title: "试跑的那件活不在了", meaning: "没有记下。" },
  ACCEPTANCE_INPUT_INVALID: { title: "验收写得不对", meaning: "没有记下。" },
  ACCEPTANCE_QUOTE_NOT_FOUND: { title: "验收时引用的原话找不到", meaning: "没有记下。" },
};

const JOB_FAILURES = {
  INPUT_INVALID: { title: "参数写得不对", meaning: "有一栏没填，或者填得不合要求。" },
  NOT_HERE: { title: "这个工具不能在这里用", meaning: "换到能用的对话才行。" },
  UNKNOWN_SUBTHREAD: { title: "找不到这件后台的活", meaning: "编号不对。" },
  SUBTHREAD_CLOSED: { title: "这件后台的活已经结束", meaning: "已经交回，或者被叫停。" },
  SUBTHREAD_UNAVAILABLE: { title: "后台的活开不了", meaning: "派活的那一步出错了。" },
  OVER_BUDGET: { title: "花到预算上限了", meaning: "要加预算才能接着做。" },
  BUDGET_TOO_LOW: { title: "新预算不比已经花的多", meaning: "没有改。" },
  BUDGET_TOO_HIGH: { title: "新预算超过还剩的", meaning: "没有改。" },
  CHILDREN_OPEN: { title: "还有下一层的活没结束", meaning: "等它们交回才能交。" },
  UNKNOWN_TASK: { title: "找不到这条待办", meaning: "编号不对。" },
  TASK_CHANGED: { title: "这条待办刚被改过", meaning: "要先看最新的。" },
  TASK_CYCLE: { title: "待办的先后绕成了圈", meaning: "没有改。" },
  TASKS_OPEN: { title: "还有没做完的待办", meaning: "做完才能交回。" },
  THREAD_TASK_UNAVAILABLE: { title: "待办改不了", meaning: "存待办的那一步出错了。" },
  UNKNOWN_RESULT: { title: "找不到这份中间结果", meaning: "名字或编号不对。" },
  OTHER_MATTER: { title: "那件活不属于这件大事", meaning: "没有做。" },
  WAIT_CYCLE: { title: "两件活互相等着", meaning: "没有等。" },
  TOO_DEEP: { title: "到了你设的最多层数", meaning: "不能再往下派。" },
  PROJECT_LINE: { title: "那件活归项目管", meaning: "要从项目里改。" },
  RESULT_LIMIT: { title: "中间结果存到上限了", meaning: "没有再存。" },
  UNKNOWN_JOB: { title: "找不到这件活", meaning: "编号不对。" },
  JOB_FINISHED: { title: "这件活已经做完了", meaning: "不用再处理。" },
  NOTHING_SAID: { title: "你这一轮没有新的话可以带", meaning: "没有带过去。" },
  SITES_REQUIRED: { title: "没写只许连哪些网站", meaning: "放了你的文件就必须写，没有开。" },
  SITES_INVALID: { title: "网站写得不对", meaning: "没有开。" },
  FILE_HAS_SECRET: { title: "文件里有密码，不能放进能上网的电脑", meaning: "没有放。" },
  NOT_ONLINE_COMPUTER: { title: "那件活不是能上网的电脑", meaning: "没有做。" },
  LINE_FILE_PATH_INVALID: { title: "要交过去的文件路径写得不对", meaning: "没有交过去。" },
  LINE_FILE_NOT_FOUND: { title: "要交过去的文件不在工作目录里", meaning: "没有交过去。" },
  LINE_FILE_TOO_LARGE: { title: "要交过去的文件太大", meaning: "没有交过去。" },
  LINE_FILE_FAILED: { title: "文件没交过去", meaning: "放文件的那一步出错了。" },
  ONLINE_COMPUTER_UNAVAILABLE: { title: "能上网的电脑用不了", meaning: "过一会儿再试。" },
  NEEDS_OWNER_WORDS: { title: "这一步要你亲口同意", meaning: "没有找到你说同意的话。" },
  NOT_DONE: { title: "还不能算做完", meaning: "还有差的没补上。" },
  NOT_COVERED: { title: "有要求没有人去做", meaning: "要补上才行。" },
  SURVEY_FIRST: { title: "仓库很大，要先摸底", meaning: "没有直接拆开做。" },
  MAIN_CLASHES: { title: "和仓库的主分支撞了", meaning: "要先合好。" },
  WAITS_IN_A_CIRCLE: { title: "几件活互相等着，都开不了工", meaning: "要重排先后。" },
  ALREADY_DOING: { title: "这一条已经有人在做", meaning: "没有重复派。" },
  OVERLAPS: { title: "两件活会改到同一处", meaning: "要先定先后。" },
  KEPT_TWICE: { title: "同一样东西被留了两次", meaning: "要去掉一份。" },
  WAITED_ON: { title: "还有别的活在等它", meaning: "没有去掉。" },
  UNKNOWN_PROJECT: { title: "没有这个项目", meaning: "名字不对。" },
  UNKNOWN_VERSION: { title: "没有这一版", meaning: "没有做。" },
  NOT_STARTED: { title: "项目还没有计划", meaning: "要先定计划。" },
  BUSY: { title: "项目正在做，先等等", meaning: "没有做。" },
  UNCOMMITTED: { title: "有改动还没存进仓库", meaning: "要先存好。" },
  UNKNOWN_LINE: { title: "项目里没有这件活", meaning: "没有做。" },
  WHICH_LINE: { title: "没说清是项目里哪件活", meaning: "没有做。" },
  NEEDS_GITHUB: { title: "这一步要先接 GitHub", meaning: "没有做。" },
  NOT_ACCEPTED: { title: "还没验收通过", meaning: "没有往下做。" },
  REPOSITORY_CHOSEN: { title: "仓库已经选过了", meaning: "没有换。" },
  REPOSITORY_NAME_TAKEN: { title: "仓库名字被占了", meaning: "没有建。" },
  REPOSITORY_NOT_ALLOWED: { title: "没有用这个仓库的权限", meaning: "没有动。" },
  GITHUB_NOT_CONNECTED: { title: "GitHub 没接上", meaning: "要先授权。" },
  GITHUB_UNAVAILABLE: { title: "GitHub 没有回应", meaning: "过一会儿再试。" },
  PROJECT_UNAVAILABLE: { title: "项目这一步没做成", meaning: "程序这边出错。" },
};

const GUARD_FAILURES = {
  approval_denied: { title: "你没同意", meaning: "没有办。" },
  approval_expired: { title: "等你同意，等过时了", meaning: "时限内没有答，没有办。" },
  approval_approved: { title: "你同意过的那次已经用掉", meaning: "要重新问你，没有办。" },
  approval_expiry_invalid: { title: "问你的时限不对", meaning: "没有问到你这里，也没有办。" },
  approval_hash_mismatch: { title: "要办的和你同意的不一样", meaning: "为了安全没有办。" },
  approval_not_asked: { title: "没有问成你", meaning: "没有办。" },
  ask_until_invalid: { title: "问你等多久写得不对", meaning: "没有问到你这里，也没有办。" },
  card_wanted: { title: "要先给你看卡片", meaning: "还没有办。" },
  owner_withdrew: { title: "你撤回了这一步", meaning: "没有办。" },
  results_not_told: { title: "要先把已有的结果告诉你", meaning: "说完再接着办，不算出错。" },
  action_cancelled: { title: "办之前被取消了", meaning: "没有办。" },
  action_rule_refused: { title: "你立的规则不让这样办", meaning: "没有办。" },
  policy_rule_denied: { title: "固定规则不许这样办", meaning: "没有办。" },
  automatic_review_suggested_alternative: {
    title: "自动审查建议换个做法",
    meaning: "原来那样没有办。",
  },
  authorization_component_error: { title: "检查权限时出错", meaning: "为了安全没有办。" },
  authorization_quota_unavailable: { title: "授权的次数用完了", meaning: "没有办。" },
  AUTHORIZATION_COMMIT_FAILED: { title: "权限没登记成", meaning: "为了安全没有动手。" },
  reservation_identity_changed: { title: "要办的内容中途变了", meaning: "为了安全没有办。" },
  reserved_authority_unavailable: { title: "先前给的授权已经失效", meaning: "没有办。" },
  intent_expired: { title: "这一步等太久，过期了", meaning: "没有办。" },
  intent_identity_changed: { title: "同一步的内容前后不一样", meaning: "为了安全没有办。" },
  not_authorized: { title: "没有权限这样办", meaning: "没有办。" },
  run_source_unavailable: { title: "查不到这一轮是谁发起的", meaning: "为了安全没有办。" },
  tool_action_not_registered: { title: "这个动作没有登记过", meaning: "为了安全没有办。" },
  capability_not_registered: { title: "这个工具没有登记过", meaning: "为了安全没有办。" },
  capability_version_mismatch: { title: "工具换过版本，对不上", meaning: "没有办。" },
  operation_not_declared: { title: "这个工具没登记过这种操作", meaning: "没有办。" },
  data_scope_not_declared: { title: "这个工具不许碰这类内容", meaning: "没有办。" },
  external_content_mark_failed: {
    title: "没能标出内容是从外面来的",
    meaning: "为了安全没有往下办。",
  },
};

const STEP_FAILURES = {
  TOOL_NOT_OFFERED: { title: "这一轮没给它这个工具", meaning: "没有动手。" },
  TOOL_NOT_LOADED: { title: "工具还没装进来就用了", meaning: "要先找到再用，没有动手。" },
  TOOL_RETIRED: { title: "这个工具已经撤掉了", meaning: "没有动手。" },
  TOOL_REJECTED_BEFORE_RUN: { title: "工具的参数不合要求", meaning: "还没动手就退回了。" },
  TOOL_ARGUMENTS_INVALID: { title: "工具的参数写错了", meaning: "还没动手就退回了。" },
  TOOL_RESULT_RECALL_NOT_FOUND: {
    title: "以前那一步的结果找不到了",
    meaning: "编号不对，或者已经清掉。",
  },
  TALK_ONLY_RUN: { title: "这一轮只能说话，不能用工具", meaning: "没有动手。" },
  OWNER_TELL_QUIET_RUN: { title: "这一轮不该出声", meaning: "没有发出来。" },
  REPLY_SKIP_OWNER_WAITS: { title: "你还在等回答，不能不说话", meaning: "让它接着回答。" },
  END_CALL_NOT_IN_CALL: { title: "现在没在通话，不用挂断", meaning: "没有做。" },
  RUNTIME_TOOL_CHECKPOINT_FAILED: {
    title: "动手前没存下进度",
    meaning: "为了断了能接上，没有动手。",
  },
  RUNTIME_TOOL_EXECUTION_UNRESOLVED: {
    title: "不知道这一步办成没有",
    meaning: "做到一半断了，没有拿到结果。",
  },
  WORKER_ADMISSION_CONFLICT: { title: "这一步没排上", meaning: "没有动手。" },
  WORKER_NOT_DISPATCHED: { title: "这一步没派出去", meaning: "没有动手。" },
  WORKER_RESULT_RECONCILIATION_REQUIRED: {
    title: "这一步的结果对不上",
    meaning: "不知道办成没有。",
  },
};

export const TOOL_FAILURES = Object.freeze({
  ...WEB_FAILURES,
  ...BROWSER_FAILURES,
  ...PASSWORD_FAILURES,
  ...APP_FAILURES,
  ...DEVICE_FAILURES,
  ...COMPUTER_FAILURES,
  ...MEMORY_FAILURES,
  ...LATER_FAILURES,
  ...TALK_FAILURES,
  ...SKILL_FAILURES,
  ...JOB_FAILURES,
  ...GUARD_FAILURES,
  ...STEP_FAILURES,
}) satisfies Readonly<Record<string, ToolFailure>>;

export type ToolFailureCode = keyof typeof TOOL_FAILURES;

export function isToolFailureCode(code: string): code is ToolFailureCode {
  return Object.hasOwn(TOOL_FAILURES, code);
}

export function reportedToolFailure(
  reported: string,
  otherwise: ToolFailureCode,
  detail?: string,
): { readonly code: ToolFailureCode; readonly detail: string | undefined } {
  return isToolFailureCode(reported)
    ? { code: reported, detail }
    : { code: otherwise, detail: detail === undefined ? reported : `${reported}: ${detail}` };
}

export function toolFailure(code: string | null): ToolFailure | null {
  return code !== null && isToolFailureCode(code) ? TOOL_FAILURES[code] : null;
}
