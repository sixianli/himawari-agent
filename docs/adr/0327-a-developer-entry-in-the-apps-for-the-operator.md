---
status: active
document_type: adr
decision_status: accepted
supersedes: ""
superseded_by: ""
amends: "docs/adr/0309-apps-sign-in-with-passkeys-and-the-web-is-removed.md"
date: "2026-12-07"
covers: "apps/agent-service/src/production-server-status-control.ts, clients/apple/Sources/HimawariManage/HerPage.swift"
verified_at: "7edaf386"
---

# ADR 0327：App 里加一个只给运营者的“开发者”入口

<a id="contents"></a>

## 阅读导航

- [两个问题的回答](#answers)
- [前提](#premises)
- [决定](#decision)
  - [谁是运营者](#operator)
  - [看自己和看别人](#others)
  - [版本从哪来](#versions)
  - [服务器状态挪位](#status)
  - [只读和管控的边界](#controls)
- [实现对照](#implementation-map)
- [放弃的做法](#options)
- [后果](#consequences)

<a id="answers"></a>

## 两个问题的回答

**大厂怎么做，开发者看到什么。** LangSmith 和 Langfuse 这类平台都把开发者要看的东西分成两半：离线评测（固定题库，每个版本跑一遍，和上一版逐题比红绿）和线上监控（请求量、出错率、延迟、花费、用户反馈，外加每一轮按调用链展开看上下文、模型调用、工具调用）。完整调研和来源在[开发者后台方案](https://claude.ai/artifact/1oTs8of2Rcv5Qfr7ibLv63)的“大厂怎么做”和“调研”两节。我们照它们的效果做，但做在 App 里，不部署它们。

**这是根因还是表面。** 根因。现在三处是断开的：评测成绩只在仓库文件里，没有和“生产上跑的是哪一版”挂钩；线上数据在数据库里却没人算；运维动作只能去 GitHub 上手动点。本 ADR 定下把它们接到一处的几件改回去代价大的事：谁能进、看别人能看到什么、版本轴从哪来、状态页放哪。

<a id="premises"></a>

## 前提

1. Andy 2026-12-02 在方案讨论里说“方案不要缩水，就按照 Langfuse 的效果来做”；2026-12-07 08:08 JST 在开发者后台线程回复“同意方案”，同意的是方案文档 [Himawari 开发者后台方案](https://claude.ai/artifact/1oTs8of2Rcv5Qfr7ibLv63)（含“评测管理和提示词管理两页只读，改动走 PR 和 `/eval-ok`”）。
2. 网页已决定删掉：`docs/adr/0309-apps-sign-in-with-passkeys-and-the-web-is-removed.md` 第 101 行“从现在起不再给网页加功能。”
3. 每人一份、互相隔离，别人的那一份也由 Andy 运营：`docs/product-vision.md` 第 41 行“不同人的对话、记忆、规则、工具和决策记录互相隔离”；第 43 行“别人的那一份也跑在这台机器上，由 Andy 运营”；第 61 行“它只效忠于我，不效忠于运营它的人”。
4. 一份实例只服务一个主人：`packages/application/src/ports/configuration.ts` 的 `ProductConfiguration` 只有一个 `ownerId`；`scripts/delivery-mode/instances/` 下现在只有 `andy-production.json` 一份。
5. 代码里还没有“运营者”这种身份：在 `packages/gateway-contracts/src` 和 `apps/agent-service/src` 里搜 operator、admin 没有结果。
6. `deployments` 表管的是这份数据归哪个部署、切换用的令牌（`packages/persistence-sqlite/src/migrations/0001_initial_product_schema.sql` 第 13–24 行，`status`、`authority_epoch`、`fencing_token`），不是上线历史；发布目录会被清理（[scripts/delivery-mode/release-cleanup-remote.py](https://github.com/sixianli/himawari-agent/blob/df23db950a/scripts/delivery-mode/release-cleanup-remote.py)）；服务只在运行时从自己所在的发布目录名读出当前版本（`apps/agent-service/src/production-server-status-control.ts` 的 `readServerDeployment`）。
7. 服务器状态页现在挂在“关于”下：`clients/apple/Sources/HimawariManage/HerPage.swift` 里 `AboutPage(server: server, openStatus: { path.append(.serverStatus) })`；ADR 0309 第 94 行把它定为“App 的‘关于’下面加一页只读的服务器状态”。
8. 改提示词和评测题走 PR：ADR 0321“放弃的做法”写明不做“App 里加提示词编辑页”；`.claude/rules/owner-standing-rules.md` 写明删题、改已有题、放宽门槛“等 Andy 本人在 PR 里回复一行 `/eval-ok`”。
9. 每一轮的过程记录只存每一步，不存输出中的进度（ADR 0325 第 1 条）；每次模型调用的整份输入已经存下（当时的 [`model-router-service.ts`](https://github.com/sixianli/himawari-agent/blob/d352f451270cc150d5d915da1e035cbdc4fc9ff1/packages/application/src/services/model-router-service.ts) 的 `model.request` 事件带 `inputRef`；这个文件生产从没用过，已随第一大类清理删除）。

<a id="decision"></a>

## 决定

依据产品愿景的“用户主权”：运营者能管服务，但不能借后台读别人的内容。

<a id="operator"></a>

### 谁是运营者

1. 运营者由每份实例的配置决定，不写死在代码里：配置多一项“这份实例的主人是运营者”，只在 Andy 那一份打开。打开时服务器才装上开发者用的读取接口；没打开的实例里这些接口不存在，调用就报“没有这个操作”，不是“没权限”。
2. App 打开 Himawari 页时读一次开发者总览：服务器答“没有这个操作”就不显示“开发者”入口，读到了才显示。普通用户看不到这个入口，App 里也不存运营者名单。

<a id="others"></a>

### 看自己和看别人

3. 运营者看自己那一份：全部，包括每一轮的原文、上下文、模型调用和工具调用。密码和密钥照旧不出现，后台显示前再过一遍现有的密钥识别。
4. 看别人那一份：只看合计数（人数、任务数、成功率、耗时、花费这类数字），不看任何文字内容，不能拆开别人的某一轮。现在生产上只有一份（前提 4），所以先只做本实例；第二份实例上线时，再加一个按实例汇总的只读接口，它只返回数字，不返回文字。

<a id="versions"></a>

### 版本从哪来

5. 版本曲线的横轴是“上过生产的每个版本”。服务每次启动时，把这次运行的发布名（目录名里的日期和提交号）和启动时间记进一张新的发布记录表；和上一次启动是同一个发布名时不再记，换了版本（包括回滚到旧版本）时记一行，所以每段时间跑的是哪一版都查得到。不读 `deployments` 表，也不靠发布目录（前提 6）。线上数字按每一轮实际用的提示词版本分组（ADR 0321 第 6 条的 `prompt.bundle.used`），不按上线时间切。

<a id="status"></a>

### 服务器状态挪位

6. 服务器状态页从“关于”挪进“开发者”入口，作为里面“状态”一块的主体。“关于”里只留一行“服务正常/有问题”，每个主人都看得到。ADR 0309 第 15 条相应那一句改为指向本条。

<a id="controls"></a>

### 只读和管控的边界

7. 评测管理和提示词管理两页只读：改题、删题、改提示词照旧走 PR，有没有改松由独立裁判判（[ADR 0371](0371-an-independent-judge-not-andy-decides-whether-a-pull-request-loosens-the-evals.md)，取代原来“删题和改已有题要 Andy 在 PR 里回 `/eval-ok`”）。后台只显示“有 PR 在等你”，不替他点。
8. 后台只读，不放管控动作。原来定的 6 个动作按钮一直没人用得上：重启、上线、回滚由线程做，每次在 GitHub 上有记录。Andy 2026-12-28 选了不做。
9. 后台本身不调模型、不花钱。题集、提示词调用点、工具、提案结果种类、记忆整理批次种类、任务的发起方式，全部从文件、表或代码里的列表现读，后台代码里不写名单；没有数据的项不显示，不放空框。

10. 运行记录里的工具参数、结果和模型输出是加密存的。后台要的工具调用次数和结果、回答开始出字的时间，在运行时另记一行只有数字和名字的记录（工具名、成功还是失败、用时、首字时间），不记参数和内容；后台打开时只读这些行，不去解密运行记录。做法照 OpenTelemetry（一套通用的程序运行记录标准）给模型和工具调用定的字段约定（<https://opentelemetry.io/docs/specs/semconv/gen-ai/gen-ai-spans/>）：调用名、结果和耗时是默认记下、可以直接统计的字段，对话内容默认不记。

11. 缓存命中率照 Anthropic 和 OpenAI 的缓存诊断做（<https://platform.claude.com/docs/en/build-with-claude/cache-diagnostics>、<https://developers.openai.com/api/docs/guides/prompt-caching/diagnostics>）：每次模型请求按真正发出去的内容，分段记下指纹（系统提示、工具定义、其他请求设置、每条消息各一个哈希，不记原文），和同一对话、同一用途的上一次请求比，报最早不一样的那一段：换了模型、系统提示变了、工具定义变了、对话被压缩、历史消息被改、请求设置变了；什么都没变却没命中（命中低于上一次输入的 `FOLLOW_UP_CACHE_HIT_FLOOR`），算缓存过期或内容太短，和 Anthropic 的判法一样。白算的 token 记成上一次的输入减去这次从缓存读到的部分。后台按天、按模型画命中率（从缓存读的输入 ÷ 全部输入，只算服务方报了缓存的调用），标出每次上线，按版本列出命中率和没命中的原因，低于同一条线标红。我们走的服务方没有这种诊断接口，所以由服务自己算，字段照抄这两家。

分几步做、每一页放什么、每个数字的定义和数据来源，见[开发者后台方案](https://claude.ai/artifact/1oTs8of2Rcv5Qfr7ibLv63)。

<a id="implementation-map"></a>

## 实现对照

| 决定 | 状态 | 证明或去向 | 到期 |
| --- | --- | --- | --- |
| 1 | 已做 | `apps/agent-service/test/production-http-composition.unit.test.ts`「[ADR-0327] refuses developer screens on an instance that is not the operator's」；`packages/platform-node/test/startup-configuration.unit.test.ts`「[ADR-0327] reads the operator switch only as a boolean and leaves it off when absent」 | |
| 2 | 已做 | `clients/apple/Tests/HimawariManageTests/DeveloperStoreTests.swift`「testAnInstanceWithoutTheOperationHidesTheEntry」；`clients/apple/App/UITests/SettingsPagesTests.swift`「testTheDeveloperEntryShowsOnlyWhenTheServerAnswersAndOpensTheOverviewAndStatus」 | |
| 3 | 已做 | `apps/agent-service/test/developer-run-screens.unit.test.ts`「shows a tool step's input and output, a model step's reply and an item's original text」；`apps/agent-service/test/production-developer-control.unit.test.ts`「lists the runs of one cause with the first line of what was asked, and withholds secret text」 | |
| 4 | 已做 | 现在每份实例只看自己这一份：`packages/persistence-sqlite/test/developer-metrics.unit.test.ts`「reads this owner's runs, calls, spend, releases, reports and processes for the window」。多人时按人汇总的只读接口由 ADR 0348 改写，随多人一起做 | |
| 5 | 已做 | `apps/agent-service/test/production-release-start.unit.test.ts`「records the release directory once per change and nothing when the service runs outside a release」 | |
| 6 | 已做 | `clients/apple/App/UITests/SettingsPagesTests.swift`「testTheDeveloperEntryShowsOnlyWhenTheServerAnswersAndOpensTheOverviewAndStatus」；`clients/apple/App/UITests/SettingsPagesTests.swift`「testTheAboutPageListsWhatChangedEachDayInPlainWords」。2026-12-29 起“关于”里的“服务”写清哪里不对，点开也到服务器状态页（[界面设计规范](../ui-ux-design-guide.md)第 93 条） | |
| 7 | 已做 | `apps/agent-service/test/developer-server-screens.unit.test.ts`「names the suites that went backwards, the questions newly wrong and how each wrong one fails」；`packages/gateway-contracts/test/developer-screens.contract.test.ts`「accepts every kind of block the screens are drawn from」 | |
| 8 | 已做 | 后台只有 `developer.screen.read` 这一个操作，由 `npm run check:operations` 登记和核对 | |
| 9 | 已做 | “主动”“接应用办事”“后台的活”三页各数真实用量，由 [ADR 0386](0386-the-developer-pages-answer-one-decision-each.md) 重排：`apps/agent-service/test/developer-pages.unit.test.ts`「数的是看了几件、开口几次和原因：同一轮里的几件算一次，撤回说明也算」；`apps/agent-service/test/developer-pages.unit.test.ts`「只把当面问过的算成问过你，按规则放行的和没问的分开写；记忆改动不算办事」 | |
| 10 | 已做 | `apps/agent-service/test/production-developer-control.unit.test.ts`「plots every chat run that answered, marks the deploys and leaves out inbox runs」；`apps/agent-service/test/developer-pages.unit.test.ts`「问模型之前就等了很久的一轮，写排队和准备，不说成都在准备」 | |
| 11 | 已做 | `apps/agent-service/test/developer-cost-screens.unit.test.ts`「shows where one missed call first differs from the call before it and marks the changed characters」；`apps/agent-service/test/cache-misses.unit.test.ts`「the five rows add up to all missed input tokens, chat and compaction together」 | |

<a id="options"></a>

## 放弃的做法

- **部署 Langfuse 或 Grafana**：违反 ADR 0309 不再加网页（前提 2）；自部署要另一套服务和不少内存；对话内容要再存一份或外发；而且它是网页，看得到所有人的原文。
- **用账号名单写死谁是运营者**：换人、加一份实例都要改代码，也容易把开发者接口装到别人的实例里。
- **在数据库里记运营者标记，用管理命令设置**（方案文档原来的写法）：要有人登录服务器手动跑一次命令，换机器或恢复备份时容易漏；放在实例文件里随上线生效，每次改动都有 PR 记录。一份实例只服务一个主人（前提 4），所以“这份实例的主人是运营者”和“这个账号是运营者”说的是同一件事。
- **运营者能拆开看别人的每一轮**：违反“只效忠于主人、不效忠于运营者”（前提 3）。
- **从发布目录或 GitHub 上线记录读版本**：发布目录会被清理；服务器读 GitHub 要多一把令牌，断网时版本轴就断了。
- **打开后台时解密运行记录现算工具和速度**：每次打开都要把这段时间里成千上万条加密记录读出来解开，工具结果一条可能就有几 MB，慢而且把内容拿出来做本不需要内容的统计。
- **在 App 里改提示词和评测题**：绕开审查、哈希清单、回归评测和 `/eval-ok`（前提 8）。

<a id="consequences"></a>

## 后果

- 开发者入口只在开了运营者配置的实例里出现，测试要覆盖“没开时接口不存在、App 不显示入口”这一反向情况。
- 多一张发布记录表，从记它的那次上线开始有数；之前的版本只能从评测成绩里的提交号对上。
- 缓存命中率曲线用的是早就在记的每次调用用量，以前的天数也有；没命中的原因和按版本的数字从记请求指纹和发布记录的那次上线开始才有。
- 工具调用和开始出字两项从记这两张表的那次上线开始有数，之前的运行没有。
- 第二份实例上线时要补一个只返回数字的汇总接口；在那之前，“服务多少人”这一项就是 1。
- 普通用户的“关于”页少了一整页服务器状态，只剩一行。
