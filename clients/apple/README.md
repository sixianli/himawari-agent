<a id="apple-clients"></a>
# Himawari 苹果客户端

这里是 Himawari 的 iPhone App 和 Mac App。设计和建造顺序见[详细设计](../../docs/execution/specs/2026-11-11-apple-device-body-design.md)；界面照 2026-11-25 定下的原型第 4 版 `docs/assets/apple-clients/2026-11-25-v4/` 做（颜色、尺寸、字号由其中的 `tokens.json` 生成；Mac 自己的尺寸在它的 `mac` 一组，手机和 Mac 共用的名字在 Mac 上取多大写在 `onMac`，照 [ADR 0394](../../docs/adr/0394-the-mac-app-is-laid-out-for-a-mac-and-not-a-phone-page-in-a-window.md) 的原型）。现在做到第 2 批（登录、主对话）、第 6 批（分享面板、Safari 扩展）和第 10B 批（Mac App）。

- [代码怎么分](#layout)
- [在 Mac 上构建、测试、装到 iPhone](#on-the-mac)
- [在云端跑单元测试](#in-the-cloud)
- [端到端测试](#end-to-end)
- [和服务器对齐的固定测试数据](#vectors)
- [图标](#icons)
- [himawari 字样](#wordmark)
- [截图对照原型](#ui-review)
- [分享面板和 Safari 扩展](#handover)
- [Mac App](#mac-app)

<a id="layout"></a>
## 代码怎么分

`Package.swift` 是一个 Swift 包（Swift Package，苹果的代码打包方式，Xcode 能直接打开），分成几个目标（target，一个目标就是一块单独编译的代码）：

| 目标 | 放什么 | 谁维护 |
| --- | --- | --- |
| `HimawariCore` | 设备签名（按 RFC 9421，一种给 HTTP 请求签名的标准）、密钥（存在手机的安全芯片里）、通行密钥登录（设置码规则、登录接口、出错分类，见 [ADR 0309](../../docs/adr/0309-apps-sign-in-with-passkeys-and-the-web-is-removed.md)）、和服务器通信、事件流、待发消息队列、本地缓存。只用 Foundation，能在 Linux 上编译和测试 | 第 2 批 |
| `HimawariDesign` | 颜色（浅色深色两套）、系统文本样式（全 App 只用系统字）、卡片、胶囊按钮、玻璃圆钮、页签栏、葵盘标志、图标 | 第 2 批；别的批要加共用组件先找第 2 批线程 |
| `HimawariChat` | 主对话的聊天界面 | 第 2 批 |
| `HimawariManage` | 记忆、设置等管理页面；现在只有两个入口占位，设置页里多了一行“让 Himawari 感知” | 第 11 批 |
| `HimawariSenses` | 让 Himawari 感知：位置、日程、健康和运动、通讯录、相册、剪贴板六项的采集（只在 iPhone 上编译），以及总览、介绍、系统没允许、开着的一项这几屏。示例场景 `19-senses-1-overview` 到 `19-senses-5-denied`；场景名带 `system-prompt` 的会弹出真的系统询问框，`scripts/ui-review.sh` 拍之前清掉 App 的权限、拍完重启模拟器，免得询问框留在系统上盖住后面的场景；脚本也把模拟器的系统语言设成简体中文并强制 12 小时制，系统询问框才和原型一样是中文，状态栏时间才是原型里的“9:41”而不是“09:41” | 第 6 批 |
| `HimawariShare` | 把东西“交给 Himawari”：分享面板、Safari 扩展的原生部分、两个入口的设置页 | 第 6 批 |
| `HimawariShell` | App 外壳：登录页（欢迎页、设置码页、换服务器；`SystemPasskeys` 调系统通行密钥面板，iPhone 和 Mac 共用）、主对话（用 `thread.main` 查到服务器上唯一的主对话，没有底栏和对话列表）、从头像进入的“她的页面”、整个 App 的状态 | 第 2 批 |
| `HimawariMacUI` | Mac App 的窗口和逻辑（App 目标叫 `HimawariMac`）：主窗口、设置窗口、装 Chrome 扩展的小窗口、菜单栏的向日葵、⌥ 空格快捷输入、拖文件、动文件前的清单、登录窗口（放的是 `HimawariShell` 的登录页）。只在 macOS 上编译 | 第 10B 批 |

`App/Himawari.xcodeproj` 是 App 本身的 Xcode 工程，有三个目标：App（入口文件 `App/iOS/HimawariApp.swift`）、分享扩展 `App/ShareExtension`、Safari 扩展 `App/SafariExtension`（扩展，extension，是 iOS 允许 App 嵌在别的 App 里出现的小部件）。其余代码都从上面的包里来。

[返回目录](#apple-clients)

<a id="on-the-mac"></a>
## 在 Mac 上构建、测试、装到 iPhone

需要 Xcode 27 或更新的版本，手机系统 iOS 26 或更新。现在用免费的 Apple ID 就能装到自己手机上（免费账号装的 App 7 天后要重新装一次）。

1. 在 Xcode 里打开 `clients/apple/App/Himawari.xcodeproj`。第一次打开会自动下载依赖的 `swift-crypto` 包，等左边栏不再转圈。
2. 左边栏点最上面的 Himawari 工程 → 中间 TARGETS 下的 Himawari、HimawariShareExtension、HimawariSafariExtension 三个目标（用灵动岛时还有 HimawariListenActivity），各自在 Signing & Capabilities 里把 Team 选成你的 Apple ID。iPhone 这组目标的 Bundle Identifier（App 在苹果系统里的唯一编号）现在是 `win.siyi.himawari.app`，分享扩展、Safari 扩展和灵动岛的编号都由工程级的 `HIMAWARI_BUNDLE_PREFIX` 拼出来。Personal Team 登记过的 ID 付费团队用不了，改工程级的 HIMAWARI_BUNDLE_PREFIX 这一处即可；如果提示被占用，把它改成别的（例如末尾加你的名字）。Mac 目标 `win.siyi.himawari.mac` 不跟着这个前缀变。这几个目标共用一个 App Group（`HIMAWARI_APP_GROUP`，让 App 和扩展共用一块存储）和一个钥匙串分组（`HIMAWARI_KEYCHAIN_GROUP`，让扩展能用 App 登录时存的设备密钥），这两个值在工程级的构建设置里，改了 Bundle Identifier 时最好一起改。
   免费的 Apple ID 不支持 App Group，带 App Group 的目标都签不过（iPhone 的三个目标）。这时在 Xcode 里把工程级构建设置 `HIMAWARI_APP_GROUP` 清空，并把 `HIMAWARI_ENTITLEMENTS_SUFFIX` 设成 `.keychain-only`（命令行是 `xcodebuild HIMAWARI_APP_GROUP= HIMAWARI_ENTITLEMENTS_SUFFIX=.keychain-only`），iPhone 的三个目标就只用钥匙串分组（App 另外留着读健康数据的权限，免费账号也能签，模拟器上的界面测试靠它打开系统的健康授权页），手表和手表小组件两个目标改用空权限文件（不含任何分组）。代价是扩展和 App 不再共用存储：分享面板和 Safari 扩展传不上去时不会排队，会显示“没能确认传上，稍后再分享一次”（可能已经传上，只是没收到回复），要重新分享一次，同一内容可能因此收到两份；App 里“开或关”的开关只写进 App 自己的存储，扩展看不到；Safari 的“已用过”记录由扩展写进扩展自己的存储，App 看不到。所以扩展一直按默认开着，App 里关掉分享或 Safari 并不会让扩展停下，Safari 引导页也不会因为扩展用过而前进。付费账号用默认设置，不用改。苹果推送（锁屏上的通知、从通知打开 App）要付费账号：权限 `aps-environment` 只写在 `Himawari.entitlements` 里，免费签名用的 `Himawari.keychain-only.entitlements` 没有它，所以免费签名照样能装，只是 iPhone 拿不到推送令牌，没有锁屏推送，其余功能不受影响；她标成“紧急”的提醒以时效性通知（Time Sensitive，能穿过专注模式）送达，所需权限 `com.apple.developer.usernotifications.time-sensitive` 同样只写在 `Himawari.entitlements` 里；换成付费账号并用默认设置重装后，App 回到前台时会自己申请通知权限、拿令牌并向服务器登记，不用改任何代码。开发构建（Xcode 直接运行）登记成 `development` 环境，发布构建登记成 `production`（发布签名时 Xcode 会把权限里的 `aps-environment` 换成 `production`）；登记的环境按构建配置决定，所以不要用 Release 配置配开发签名装到真机上，否则登记的环境和令牌的环境相反，服务器发不出推送。登记时带的 topic 就是 Bundle Identifier，服务器配置里的推送 topic 清单必须包含它，改过 Bundle Identifier 时要同步改服务器配置；服务器的推送环境清单也要包含 `development`（开发构建）和 `production`（发布构建）里实际用到的那个。两者缺一，服务器都会一直拒绝登记（403），App 按设计静默重试，不会提示。
3. 用数据线连上 iPhone，窗口顶部的设备选你的 iPhone，按 ⌘R。第一次装完，在手机“设置 → 通用 → VPN 与设备管理”里信任你的开发者证书，再点开 App。
4. 服务器地址和通行密钥：App 默认连的服务器由构建设置 `HIMAWARI_SERVER_ORIGIN` 写进 Info.plist 的 `HimawariServerOrigin`；通行密钥要的关联域名 `webcredentials:$(HIMAWARI_SERVER_HOST)` 写在 `iOS/Himawari.entitlements` 里。代码里不写死地址：TestFlight 出包时 `scripts/testflight.sh` 读仓库变量 `HIMAWARI_SERVER_ORIGIN`（例如 `https://你的域名`），自己算出主机名传给这两个设置；没设这个变量时上传那一步跳过。在 Xcode 里自己装时，在工程级构建设置里填这两个值；不填也能装，只是欢迎页显示“服务器：还没设置”，要点它手动填地址，而且通行密钥只认关联域名里列过的域名。
5. 跑单元测试：在 Xcode 里另外打开 `clients/apple/Package.swift`，顶部设备选 “My Mac”，按 ⌘U。全部通过是绿色对勾。

[返回目录](#apple-clients)

<a id="in-the-cloud"></a>
## 在云端跑单元测试

`HimawariCore` 不依赖界面，云端容器里装上 Linux 版 Swift（6.2 或更新）就能跑：

```bash
cd clients/apple
swift test
```

在 Linux 上包里只有 `HimawariCore` 和它的测试，界面目标只在苹果系统上编译（`Package.swift` 里按系统区分）。界面代码只能在 Mac 上的 Xcode 里编译和看。

[返回目录](#apple-clients)

<a id="end-to-end"></a>
## 端到端测试

端到端测试（end-to-end，像真人一样把 App 打开、点按钮、发消息、看回答）放在 UI 测试目标 `HimawariUITests` 的 `App/UITests/EndToEndTests.swift`。它连的是一个真后端：`test/ios-e2e/backend.ts` 起真的设备接口（配对、请求签名、推流）和真的 Pi 运行（Pi 是 Himawari 用的 Agent 运行库），只把模型换成 Pi 官方的 faux 替身（不联网、不花钱，按固定速度一个字一个字吐出回答）。后端前面有一层 TLS 转发（HTTPS 的加密层），测试可以随时把它断开、再接上，用来测断网。

测试覆盖：配对；回答在推流途中就显示；连点两下发送只存一条、只显示一条；空闲 20 秒不误报“没连上”；断网时写的话恢复后发出且只发一次；长按消息出菜单；长对话能滚回开头；她的页面每一行点右侧都有反应、能从屏幕左边缘右滑返回；记忆页的搜索框能输入。界面上的文字从 `Sources/*/Resources/zh-Hans.lproj/Localizable.strings` 和 `ManageStrings.swift` 动态读，改了文案不用改测试。

只在 CI 上跑：合并后 `main-iphone.yml` 跑全部，合并前 `apple.yml` 的 `apple/iphone` 只跑这个 PR 新增或改动的几条，出包不再跑它（[ADR 0373](../../docs/adr/0373-the-full-iphone-suite-runs-after-merge-and-packages-no-longer-wait-for-it.md)）。都调用 `clients/apple/scripts/e2e.sh`：用编好的 App，起后端、把测试用的根证书装进模拟器，然后只跑 `EndToEndTests`，没找到后端导致全部跳过也判失败。两处的测试跑完后都读系统写的崩溃报告（`clients/apple/scripts/app-crashes.mjs`）：测试期间 App 自己闪退过，就点名“App 闪退”、打印当时各线程在跑的代码，把那一刻在跑的测试记成红，报告存进产物的 `app-crashes`。按[测试主机规则](../../.agents/instructions/test-and-production-hosts.md)，这个脚本会起服务器端的进程，不在 Andy 的 Mac 上运行。后端本身另有 `test/integration/ios-e2e-backend.test.ts` 在 Linux 上验证。要在合并前跑某一条端到端测试，改它一下就会被挑中；要在自己的分支上跑整套，在 GitHub 的 Actions 页面对这个分支手动运行 `Main iPhone suite`。

修好一个用户看得见的 iPhone 问题，就在这里补一条会在旧代码上失败的测试。

[返回目录](#apple-clients)

<a id="vectors"></a>
## 和服务器对齐的固定测试数据

`Tests/HimawariCoreTests/Fixtures/signature-vectors.json` 由 `scripts/make-signature-fixture.mjs` 用 Node 生成：里面有两把测试用的 P-256 密钥、按服务器同样的做法拼出的签名原文和 Node 签出的签名，以及配对核对数字的期望值。Swift 测试核对三件事：拼出的签名原文和服务器一字不差；Node 签的签名 Swift 验得过；配对核对数字和服务器算的一样。改了签名规则或核对数字的算法，要重新生成：

```bash
node clients/apple/scripts/make-signature-fixture.mjs clients/apple/Tests/HimawariCoreTests/Fixtures/signature-vectors.json
```

这两把密钥只用于测试，不对应任何真实设备。

[返回目录](#apple-clients)

<a id="icons"></a>
## 图标

图标一律是线条，大多数用苹果自带的 SF Symbols，Andy 2026-11-26 圈中的几个用 Tabler 线条款（规则见设计规范第 54 条）。代码里只写名字，例如 `Icon(.message)`；`Sources/HimawariDesign/Icon.swift` 的 `IconName.symbol` 写着每个名字对应的 SF Symbol，`IconName.tabler` 列出改用 Tabler 的那几个（图片用 `node scripts/make-icons.mjs <@tabler/icons 包目录> Sources/HimawariDesign/Resources` 按 `scripts/icons.json` 生成），`IconName.weight` 写着哪几个（小箭头、发送、关闭）用半粗。颜色跟着文字色走。图标大小跟着动态字体放大，最多放到 xxxLarge，免得撑破固定大小的圆钮。

要加图标：在 `IconName` 里加一项，并在 `symbol` 里写上它的 SF Symbol 名字（编译器会要求每一项都写）。服务端发来的过程行图标名（`activityIcon`）不变，名字认不出时用 `puzzlepiece`。

[返回目录](#apple-clients)

<a id="wordmark"></a>
## himawari 字样

“她的页面”顶上的 himawari 字样是一张矢量图（`Sources/HimawariDesign/Resources/Brand.xcassets/wordmark.imageset/wordmark.svg`），字形取自 Cormorant Garamond（一款开源衬线字体，SIL OFL 许可证）600 斜体 32 点，App 里不带字体文件。要重新生成（需要 Python 的 `fonttools` 和 `uharfbuzz` 两个包）：

```bash
mkdir -p /tmp/cormorant && cd /tmp/cormorant && npm pack @fontsource/cormorant-garamond@5.2.6 && tar xzf fontsource-cormorant-garamond-5.2.6.tgz && cd -
python3 clients/apple/scripts/make-wordmark.py /tmp/cormorant/package/files/cormorant-garamond-latin-600-italic.woff clients/apple/Sources/HimawariDesign/Resources/Brand.xcassets/wordmark.imageset/wordmark.svg
```

[返回目录](#apple-clients)

<a id="ui-review"></a>
## 截图对照原型

截图、录屏和 Xcode 编译缓存都不进仓库（[ADR 0276](../../docs/adr/0276-generated-files-stay-out-of-git-and-local-artifacts-expire.md)）：`npm run check:repo-hygiene` 会拦下被提交的截图目录、`*.mp4` 和 `*.mov`。

- 编译缓存：一律用 `clients/apple/scripts/xcode-build.sh ios|mac <xcodebuild 的其余参数>` 编译，不要自己传 `-derivedDataPath`，也不要每个 PR 新建 `dd-*` 目录。它把缓存固定在 `~/Library/Caches/himawari/DerivedData/<平台>`，各 PR 共用（增量编译更快），同一平台同时只让一个编译用（另一个最多等 `HIMAWARI_XCODE_LOCK_WAIT` 秒，默认 1800）。截图脚本也用这几份缓存。
- 把截图交给云端线程：Mac 上 `node scripts/ui-review-artifacts.mjs publish --pr <编号> --batch <批次名> --dir <截图目录>`，把这批 `png`、`mp4` 推到 `refs/review-artifacts/pr-<编号>/<批次名>`。它不在任何分支上，普通克隆不会下载，合并 PR 也不会带进 main。云端线程用 `node scripts/ui-review-artifacts.mjs fetch --pr <编号> --batch <批次名> --out <空目录>` 取下来，脚本按随附的清单核对每个文件的大小和 SHA-256。验收完由 Mac 线程运行 `node scripts/ui-review-artifacts.mjs delete --pr <编号> --batch <批次名>`（云端线程推不了这种引用）。`list --pr <编号>` 列出还在的批次。

界面要和 Andy 批准的原型逐屏对照。`App` 的调试版带一套示例数据（`Sources/HimawariShell/DemoScenes.swift`，只在调试版里编译）：启动参数 `-HimawariDemoScene <场景名>` 让 App 直接显示某一屏，不连服务器。场景名就是截图文件名，以原型图的编号开头（例如 `16-chat-states-3-sending`），`motion-` 开头的是动效录屏。示例数据的时钟固定在 2026-11-12 15:00，截静态图时关掉动效，所以每次截出来一样。

在 Mac 上一条命令（需要 Xcode 27 和一款 390 点宽的 iPhone 模拟器，脚本自己挑最新系统能用的那款）：

```bash
clients/apple/scripts/ui-review.sh
```

它建一个叫 “Himawari 390pt” 的模拟器，把状态栏固定成 9:41，编译调试版并装上，浅色、深色各截一遍全部场景（PNG 放仓库外的 `~/Library/Caches/himawari/ui-review/latest/`，`HIMAWARI_APPLE_CACHE` 可改这个缓存根目录），并录下动效（微光、切页签、面板弹出、内容在玻璃下滚动；有 `avconvert` 时压成 960×540 的 MP4）。截图宽度不是 1170 像素（390 点 × 3）就报错停下。

没有 Mac 的云端线程不用另开截图：PR 标成准备合并后，`apple/iphone` 检查跑完测试会顺手给这个 PR 改到的页面截浅色、深色各一张，在那次运行的产物 `apple-screens` 里（挑哪几页见 [ADR 0292](../../docs/adr/0292-how-ci-runs-now.md) “改到的页面在同一台 Mac 上顺手截图”那一条）。它给脚本加了三个参数：`--app` 直接用已经编好的 App，`--simulator` 直接用已经开着的模拟器，`--until <秒数时间戳>` 到点就停、已经截好的留着；这样截出来的宽度不是 390 点，只能看，不能 `--check` 或 `--approve`。要最大字号、390 点宽，或者还没有 PR 时，手动跑 `Apple screens` 工作流，要截的场景一次写全。 要在合并前确认能出包（PR 检查只编 Debug，出包编 Release），手动触发同一个 `apple-screens.yml`，`scenes` 只填 `release`：它在你的分支上照出包的方式归档一次，不上传、不截图。

设计线程验收通过后：

```bash
clients/apple/scripts/ui-review.sh --approve
```

把这批截图存进 `Tests/Snapshots/iPhone-390/`，成为快照：先拷到旁边的临时目录，全部场景都在才整体换掉旧快照，中途出错旧快照不动。之后改界面时跑 `clients/apple/scripts/ui-review.sh --check`：重新截图，用 `scripts/compare-snapshots.swift` 逐像素比较，任一张图里颜色差超过 3/255 的像素多于 0.05%（约 1500 个像素，小于一个 44 点见方的图标）就报 `SNAPSHOT_DIFF` 并失败；快照少了哪个场景也失败。比这更小的局部改动拦不住，动效录屏不做自动比对，只交设计线程看。`--check` 通过后删掉这次的临时截图，失败时留着并打印路径（`UI_REVIEW_CHECK_KEPT`）。

[返回目录](#apple-clients)

<a id="handover"></a>
## 分享面板和 Safari 扩展

两条路把东西交给 Himawari，界面照原型“让 Himawari 感知”第 6 屏和“补画的几处”第 1、2 屏：

- 分享面板：在别的 App 里点分享 → Himawari。网页、链接、文字、图片都行；从 Safari 分享时用 `App/ShareExtension/PagePreprocessor.js` 读出这一页的全文。界面是 `HimawariShare` 里的 `HandoverSheet`。
- Safari 扩展：在 Safari 里点 Himawari，弹出的小面板是网页（`App/SafariExtension/Resources/` 下的 `popup.html`、`popup.css`、`popup.js`），它在你点的那一页执行 `page.js` 读出全文，再经 `background.js` 交给原生部分 `SafariWebExtensionHandler` 发给服务器。面板上的字也由原生部分给，和分享面板用同一份文案。

写了要它做什么，就开一个新对话，这一页作为附件；没写，就只存一条感知记录。没连上服务器时先排队，回到 App 时自动补交。

面板的颜色、尺寸都来自 `tokens.json`：`tokens.css` 由生成脚本产出，`npm run check:apple-design` 检查它是不是最新，并拦下面板代码里直接写的颜色和尺寸。改了 `tokens.json` 后：

```bash
node clients/apple/scripts/make-design-tokens.mjs docs/assets/apple-clients/2026-11-25-v4/tokens.json clients/apple/Sources/HimawariDesign/Generated/DesignTokens.swift clients/apple/App/SafariExtension/Resources/tokens.css
```

面板左上角的葵盘和扩展图标从 App 里画葵盘的同一套算法生成（`Sources/HimawariDesign/SunflowerSeeds.swift`）：

```bash
cd clients/apple
swiftc -o /tmp/make-sunflower-svg Sources/HimawariDesign/SunflowerSeeds.swift scripts/make-sunflower-svg/main.swift
/tmp/make-sunflower-svg App/SafariExtension/Resources/images/sunflower.svg
node scripts/make-safari-icons.mjs App/SafariExtension/Resources/images/sunflower.svg App/SafariExtension/Resources/images 48 96 128 256 512
```

Safari 面板的截图不用模拟器：`node clients/apple/scripts/safari-panel-review.mjs [输出目录]` 用 Chromium 打开面板、模拟 Safari 的接口，浅色、深色各截一遍全部状态（默认放 `clients/apple/ui-review/safari-panel/`）。找不到浏览器时用 `HIMAWARI_CHROMIUM_PATH` 指定。`test/tooling/safari-panel.test.ts` 用同一套场景检查面板的行为。分享面板和两个设置页的截图走上一节的 `ui-review.sh`。

[返回目录](#apple-clients)

<a id="mac-app"></a>
## Mac App

Mac App 有主窗口、设置窗口和常驻菜单栏的向日葵，照 [ADR 0394](../../docs/adr/0394-the-mac-app-is-laid-out-for-a-mac-and-not-a-phone-page-in-a-window.md) 排版。Xcode 工程里的 `HimawariMac` 目标就是它，入口文件 `App/macOS/HimawariMacApp.swift`，其余代码在 `Sources/HimawariMacUI/`；聊天、记忆这些页面只给 Mac 用的部分在各自目标的 `Mac/` 文件夹里。

- 主窗口：左边是侧栏，中间是聊天或“清单和详情并排”的一页，右边栏显示步骤、文件和后台在办的事。侧栏有哪些行只在 `Sources/HimawariManage/Mac/HerSections.swift` 里定一次，“前往”菜单和 ⌘1、⌘2 这些快捷键照它生成。窗口变窄时先收右边栏、再收侧栏，规则在 `Sources/HimawariMacUI/MacColumns.swift`。
- 聊天：和 iPhone 共用 `MainChat`，Mac 只换外面的门（步骤和文件在右边栏打开，不弹手机的弹页）。鼠标指着一条消息出现“复制、回复、步骤”，右键是完整菜单；附件可以点加号、拖进来或粘贴。
- 设置窗口：七页，清单在 `Sources/HimawariMacUI/MacSettingsWindow.swift` 的 `MacSettingsTab.all`，除“通用”和“这台 Mac”外都是和 iPhone 共用的页面。
- 装 Chrome 扩展：点“安装”会把扩展文件夹放好、打开 Chrome 的扩展页，再开一个小窗口写两步：打开“开发者模式”，把小窗口里的图标拖进 Chrome。连上以后小窗口变成“装好了”。
- 只给 Mac 用的代码里不许用手机的弹页和只给手指定的尺寸，`npm run check:apple-design` 的 `phone-sheet-on-mac`、`phone-size-on-mac` 会拦。
- 登录：Mac 和 iPhone 一样用通行密钥登录（iCloud 钥匙串同步，Mac 上用触控 ID），第一次用设置码。Mac 要用通行密钥，Mac 目标还得加关联域名权限，由原生 Mac App 那块工作补上。
- 输入条：默认按 ⌥ 空格叫出，快捷键在设置窗口的“通用”里可改；被别的 App 占用时那里写明。发出的话进主对话，回答就在输入条下面出来。叫出的那一刻读一次前台 App、正在看的文件和选中的文字（读文件和选中文字要在“系统设置 › 隐私与安全性 › 辅助功能”里允许 Himawari），显示成可以点 × 拿掉的小条，发出前不再刷新。带着的东西（文件原件、选中的文字存成一个 .txt）先按服务端给的块大小分块传到服务器，放进你的电脑，换成引用，再写成 `<file name ref bytes kind original/>` 标签接在正文后面发出；超过服务端单个文件上限（`device.upload.file_bytes`）的，发出前就说清大小和上限。标签格式以服务端 `apps/agent-service/src/production-uploaded-files.ts` 的 `uploadedFiles` 为准，`Tests/HimawariCoreTests/Fixtures/attachment-vectors.json` 两边各测一遍。
- 文件夹和网址规则在 `Sources/HimawariCore/MacAccess.swift`：路径先解开符号链接和 `..` 再按路径分段和允许的文件夹比，只读文件夹不许改；网址只许 `https` 加主机名单。
- Mac 上的短信：设置页这个开关打开、并在“系统设置 › 隐私与安全性 › 完全磁盘访问权限”里允许 Himawari 后，按心跳间隔从 `~/Library/Messages/chat.db`（信息 App 的数据库）只读地取打开之后的新消息，每条传成一条 `message.text` 感知记录（`POST perception`，每批条数取服务器配置 `device.perception.batch_records`）。打开时从最新一条开始，不补读以前的；关掉就停，并忘掉读到哪里，再打开也不补关着那段。不发消息，也不标已读。正文为空时从 `attributedBody` 列（信息 App 用 NSArchiver 存的富文本）里取：不用系统的反序列化，而是 `Sources/HimawariCore/TypedStreamText.swift` 只按长度取出其中的文字，数据不对就跳过这一条，不会让 App 崩溃。读数据库在后台进行，不卡界面。一批里每条都被服务器拒收时不往后挪，等下次再试；只有个别被拒才跳过那几条。发出去的消息不带对方号码当发件人。表结构不事先假定：每次先用 `PRAGMA table_info` 读出 `message`、`handle` 两张表有哪些列，可有可无的列缺了就退一步（例如没有 `handle` 就不带发件人），`guid`、`date`、`service` 缺了就不读，并在设置页写明缺哪几列。没有完全磁盘访问权限、打不开数据库、传不上去、服务器还不收，设置页那一行都写明，不静默失败。读表的代码在 `Sources/HimawariMacUI/MessagesDatabase.swift`，转成记录的规则在 `Sources/HimawariCore/MessageSensing.swift`。

截图：

```bash
clients/apple/scripts/mac-ui-review.sh
```

它编译调试版，用启动参数 `-HimawariMacDemo <文件夹>` 让 App 按 `Sources/HimawariMacUI/MacDemoScenes.swift` 里的示例数据把输入条、小窗口这些画成 PNG，再用 `-HimawariMacWindows <文件夹>` 开出真的主窗口和设置窗口，把每一页截下来（浅色、深色各一张；有哪些页由侧栏和设置窗口的清单生成，见 `MacWindowDemo.swift`），放到仓库外的 `~/Library/Caches/himawari/ui-review/mac-latest/`，少一张就报错。改了 Mac 界面的 PR 在 CI 的 `apple/iphone` 里自动截一遍，截图在产物 `mac-windows` 里。没有 Mac 时，手动触发 GitHub 上的“Apple screens”工作流并勾上 `mac`，截图在运行的产物里。

操作 Mac 软件的引擎（[ADR 0399](../../docs/adr/0399-himawari-works-in-the-owners-mac-apps-from-behind.md) 第 1 步）：用开源的 cua-driver（一个能在后台读别的 App 的按钮、点按、填字的程序）。用哪一份源码（提交号）和我们加的补丁写在 `mac-driver/source.json`，`scripts/build-mac-driver.sh` 照它编；正式版编译时由 `scripts/embed-mac-driver.sh` 取来、用我们的签名放进 `HimawariMac.app/Contents/Helpers/`。取的是 `scripts/ready-mac-driver.sh` 存下的那一份（按源码、补丁和编法认，用前核对校验和），没存过、被改过或者缓存清掉了就重新编，在 GitHub 的 Mac 上约 13 分钟；调试版默认不带。控制它的代码在 `Sources/HimawariCore/MacSoftware/`：只走标准输入输出，不开端口，关掉使用统计，清单外的软件和工具它自己就拒。用到它的是设备动作里的 `mac_app.*`：`HimawariMacUI/MacSoftwareDesk.swift` 收到一步，先过 `MacSoftwareGate`（自己写的核对程序：没同意过的软件、密码软件、系统设置都拦），再由 `MacSoftwareJob` 交给引擎；改之前由 `MacKeptFiles` 留一份。让它按菜单（包括 Command-S 这类快捷键）之前，先用 `MacTypingPause` 等人停手 3 秒：菜单一打开，macOS 会把键盘交给它约 0.1 秒，这时打的字会丢，或者跑进那个软件。只等这一次不够：引擎收到命令后约 1 秒才真打开菜单，人刚好在这 1 秒里又开始打字，会丢一个字（运行 51523793536 里 317 个丢 1 个）。所以我们的补丁让引擎在打开菜单那一刻再等一次停手；换上以后打 840 个字没丢（运行 52652418732）。存盘以后要核对文件内容：离上一次存盘不到半秒又存，TextEdit 会不理，再按一次就写进去。换引擎版本前，对自己的分支手动触发“Apple screens”并勾上 `mac_driver`：它让引擎在文本编辑里写字、存盘，在计算器里按按钮，同时往前台窗口打字，数有没有丢字、抢前台、动鼠标，并记下占多少内存。没给和给了录屏权限各跑一遍，结果在产物的 `without-pictures/report.json` 和 `with-pictures/report.json`。没给录屏权限时，macOS 不把别的软件的窗口标题交给引擎的 `list_windows`，所以认窗口要用 `get_window_state` 读到的窗口标题（`MacDriverAnswer.windowTitle`），`MacWindow` 特意不带标题。在自己 Mac 上试同一套：`open -n /Applications/HimawariMac.app --args -HimawariMacTrial ~/Downloads/himawari-trial`，按窗口里的字做。

[返回目录](#apple-clients)

