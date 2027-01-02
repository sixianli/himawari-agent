#if DEBUG
import Foundation
import HimawariCore

public extension DeviceActionsModel {
    static func demo(empty: Bool = false, calendarAllowed: Bool = false, abilitiesRead: Bool = true, offline: Bool = false, refused: Bool = false) -> DeviceActionsModel {
        guard !empty else {
            return DeviceActionsModel(pending: [], handled: [], abilityStore: AbilitiesDemoServer.store([]), permissions: [])
        }
        return DeviceActionsModel(
            pending: DeviceActionsDemo.pending,
            handled: DeviceActionsDemo.handled,
            abilityStore: AbilitiesDemoServer.store(DeviceActionsDemo.abilities, answers: abilitiesRead),
            permissions: DeviceActionsDemo.permissions(calendar: calendarAllowed ? .authorized : .notDetermined),
            sourceNames: DeviceActionsDemo.sourceNames,
            permissionOfAction: DeviceActionsDemo.permissionOfAction,
            readOnlyActions: ["calendar.read", "device_reminder.read", "files.find"],
            allowanceDays: 7,
            send: { _, answer, _, _, _ in
                if offline { throw URLError(.notConnectedToInternet) }
                if refused { throw DeviceAPIError.server(status: 403, code: "PORT_NOT_AUTHORITATIVE") }
                return .recorded(status: answer.rawValue)
            }
        )
    }

    static func demoHeldFile() -> DeviceActionsModel {
        DeviceActionsModel(pending: DeviceActionsDemo.heldFile, handled: [], abilityStore: AbilitiesDemoServer.store([]), permissions: [])
    }

    static func demoHeldDeletion() -> DeviceActionsModel {
        DeviceActionsModel(pending: DeviceActionsDemo.heldDeletion, handled: [], abilityStore: AbilitiesDemoServer.store([]), permissions: [], send: { _, answer, _, _, kept in
            guard answer == .denied || kept == [FileChangesDemo.keptInDemo] else { return .changed }
            return .recorded(status: answer.rawValue)
        })
    }

    static func demoSoul() -> DeviceActionsModel {
        DeviceActionsModel(pending: DeviceActionsDemo.soul, handled: [], abilityStore: AbilitiesDemoServer.store([]), permissions: [])
    }

    static func demoSignUp() -> DeviceActionsModel {
        DeviceActionsModel(pending: DeviceActionsDemo.signUp, handled: [], abilityStore: AbilitiesDemoServer.store([]), permissions: [])
    }

    static func demoAppPage(named: Bool) -> DeviceActionsModel {
        DeviceActionsModel(pending: DeviceActionsDemo.appPage(named: named), handled: [], abilityStore: AbilitiesDemoServer.store([]), permissions: [])
    }

    static func demoAskedInLine() -> DeviceActionsModel {
        DeviceActionsModel(pending: DeviceActionsDemo.askedInLine, handled: [], abilityStore: AbilitiesDemoServer.store([]), permissions: [])
    }

    static func demoLetterToHotel() -> DeviceActionsModel {
        DeviceActionsModel(pending: DeviceActionsDemo.letterToHotel, handled: [], abilityStore: AbilitiesDemoServer.store([]), permissions: [])
    }

    static func demoBooking() -> DeviceActionsModel {
        DeviceActionsModel(pending: DeviceActionsDemo.booking, handled: [], abilityStore: AbilitiesDemoServer.store([]), permissions: [])
    }

    static func demoPayment(runId: String, changed: Bool = false) -> DeviceActionsModel {
        DeviceActionsModel(pending: changed ? DeviceActionsDemo.changedPayment(runId: runId) : DeviceActionsDemo.payment(runId: runId), handled: [], abilityStore: AbilitiesDemoServer.store([]), permissions: [])
    }

    static func demoPhoneCard(runId: String, overMonth: Bool = false, callsLater: Bool = false) -> DeviceActionsModel {
        DeviceActionsModel(
            pending: DeviceActionsDemo.phoneCard(runId: runId),
            handled: [],
            abilityStore: AbilitiesDemoServer.store([]),
            permissions: [],
            send: { _, _, _, _, _ in .recorded(status: "approved") },
            phoneCards: .demo(DeviceActionsDemo.phoneCallId, overMonth: overMonth, callsLater: callsLater)
        )
    }

    static func demoHandOver(runId: String, asksForPassword: Bool = true) -> DeviceActionsModel {
        let model = DeviceActionsModel(
            pending: asksForPassword ? DeviceActionsDemo.passwordAsk(runId: runId) : DeviceActionsDemo.handOver(runId: runId),
            handled: [], abilityStore: AbilitiesDemoServer.store([]), permissions: [],
            send: { _, answer, _, _, _ in .recorded(status: answer.rawValue) }
        )
        model.fillsPage = { entry in
            entry.username == "page-changed"
                ? .refused(code: "VAULT_PAGE_CHANGED")
                : .filled(PasswordSaid(outcome: entry.keeps ? .filledAndSaved : .filled, inChat: true))
        }
        return model
    }

    static func demoPasswordFor(_ use: String, runId: String, savedFits: Bool? = nil) -> DeviceActionsModel {
        let model = DeviceActionsModel(
            pending: DeviceActionsDemo.passwordFor(use, runId: runId), handled: [], abilityStore: AbilitiesDemoServer.store([]), permissions: [],
            send: { _, answer, _, _, _ in .recorded(status: answer.rawValue) }
        )
        model.fillsPage = { entry in
            if entry.password == "wrong" { return .refused(code: "wrong_password") }
            return .filled(PasswordSaid(outcome: use != PendingApproval.PasswordFor.file ? .saved : entry.keeps ? .openedAndSaved : .opened, inChat: true))
        }
        if let savedFits {
            model.opensWithSaved = { savedFits ? .filled(PasswordSaid(outcome: .openedWithSaved, inChat: true)) : .refused(code: "wrong_password") }
        }
        return model
    }

    static func demoOpensSite(runId: String, waiting: Bool = true) -> DeviceActionsModel {
        DeviceActionsModel(pending: waiting ? DeviceActionsDemo.opensSite(runId: runId) : [], handled: [], abilityStore: AbilitiesDemoServer.store([]), permissions: [])
    }

    static func demoOnlineFile() -> DeviceActionsModel {
        DeviceActionsModel(pending: DeviceActionsDemo.onlineFile, handled: [], abilityStore: AbilitiesDemoServer.store([]), permissions: [])
    }

    static func demoOnlineSubmit() -> DeviceActionsModel {
        DeviceActionsModel(pending: DeviceActionsDemo.onlineSubmit, handled: [], abilityStore: AbilitiesDemoServer.store([]), permissions: [])
    }

    static func demoPhoneApp() -> DeviceActionsModel {
        DeviceActionsModel(pending: DeviceActionsDemo.phoneApp, handled: [], abilityStore: AbilitiesDemoServer.store([]), permissions: [])
    }

    static func demoAccess(runIds: [String]) -> DeviceActionsModel {
        let asks = DeviceActionsDemo.accessAsks(runIds: runIds)
        return DeviceActionsModel(
            pending: asks, handled: [], abilityStore: AbilitiesDemoServer.store([]), permissions: [],
            send: { _, answer, _, _, _ in .recorded(status: answer.rawValue) },
            access: AccessAsks(
                store: nil,
                now: [
                    "calendar": .init(name: "日历", settingsPath: "“设置”App 里的 Himawari", step: .systemAsks, authorized: false),
                    "files": .init(name: "文件夹", settingsPath: "", step: .chooseFolder, authorized: false),
                    "location": .init(name: "位置", settingsPath: "“设置”App 里的 Himawari", step: .settings(page: nil), authorized: false),
                ],
                lines: runIds.prefix(1).map { AccessLine(id: "demo-allowed", runId: $0, name: "提醒事项", outcome: .allowed) },
                deviceId: { DeviceActionsDemo.thisDevice }
            )
        )
    }

    static func demoMacChrome(away: Bool) -> DeviceActionsModel {
        DeviceActionsModel(pending: away ? DeviceActionsDemo.macChromeAway : DeviceActionsDemo.macChromeConnected, handled: [], abilityStore: AbilitiesDemoServer.store([]), permissions: [])
    }

    static func demoMacApp(runId: String, onThisMac: Bool) -> DeviceActionsModel {
        DeviceActionsModel(
            pending: DeviceActionsDemo.macApp(runId: runId), handled: [], abilityStore: AbilitiesDemoServer.store([]), permissions: [],
            macApps: onThisMac ? MacAppKeeper(canKeep: { _ in true }, keep: { _ in }) : nil,
            thisDevice: onThisMac ? DeviceActionsDemo.macAppDevice : nil
        )
    }

    static var demoPermission: PermissionState { DeviceActionsDemo.permissions()[0] }
    static var demoDeniedPermission: PermissionState { DeviceActionsDemo.permissions()[2] }
}

enum DeviceActionsDemo {
    static let thisDevice = "dev_demo_phone"

    static func accessAsks(runIds: [String]) -> [PendingApproval] {
        let asks = [
            ("calendar", thisDevice, "我的 iPhone", "想看一下你的日历", "用来：看明天上午的日程"),
            ("files", thisDevice, "我的 iPhone", "选一个文件夹", "用来：在你选的文件夹里找：租房合同"),
            ("location", thisDevice, "我的 iPhone", "想知道你在哪", "用来：找附近的药店"),
            ("files", "dev_demo_mac", "我的 MacBook", "选一个文件夹", "用来：在你选的文件夹里找：简历"),
        ]
        return zip(runIds, asks).map { runId, ask in
            let (access, device, deviceName, title, use) = ask
            let approval: PendingApproval = decode("""
            {"approvalRequestId":"apr_demo_access_\(runId)","revision":1,"status":"pending","semanticSnapshotHash":"h-access","finalRisk":"low",
             "recentAuthenticationRequired":false,"requestedAt":"2027-01-02T01:02:00.000Z","expiresAt":"2999-12-31T23:59:59.999Z","decidedAt":null,
             "display":{"displayTitle":"\(title)","bodyPreview":"\(use)","askedBecause":{"kind":"no_rule_allows"},
                        "accessAsk":{"access":"\(access)","deviceId":"\(device)","deviceName":"\(deviceName)"},
                        "card":{"rows":[],"warnings":[],"fields":[],"confirm":"继续","decline":"先不给"}},
             "intent":{"capabilityRef":"device.action","operation":"run","threadId":"thread-device-0000000000000000000000000000000a","runId":"\(runId)"}}
            """)
            return approval
        }
    }

    static func decode<T: Decodable>(_ json: String) -> T {
        do {
            return try JSONDecoder().decode(T.self, from: Data(json.utf8))
        } catch {
            preconditionFailure("demo fixture does not decode: \(error)")
        }
    }

    static let soul: [PendingApproval] = decode("""
    [
      {"approvalRequestId":"apr_demo_soul","revision":1,"status":"pending","semanticSnapshotHash":"h-soul","finalRisk":"medium",
       "recentAuthenticationRequired":false,"requestedAt":"2026-12-28T06:40:00.000Z","expiresAt":"2027-01-11T06:40:00.000Z","decidedAt":null,
       "display":{"displayTitle":"改 Himawari 的 Soul","bodyPreview":"改前：想到了先动手：查清、比好、写好草稿，办好一半再开口。\\n改后：想到了先动手，办好一半再开口。订餐厅这类小事直接给一个选择。\\n\\n依据，你说过：\\n“别给我列十家，挑一家就行”\\n“又是一堆，你直接定”","askedBecause":{"kind":"no_rule_allows"}},
       "intent":{"capabilityRef":"soul.propose","operation":"propose","threadId":"thr_demo_osaka","runId":"run_demo_soul",
                 "intentId":"always-ask:soul","actionKind":"CREATE_OR_UPDATE","estimatedCostMicros":0,"credentialOrAccessChange":false,"deterministicFactCodes":[]},
       "confirmLabel":{"zh-CN":"照这样改","en":"Change it","ja":"このとおり変更"},
       "declineLabel":{"zh-CN":"不改","en":"Don't change","ja":"変更しない"}}
    ]
    """)

    static let pending: [PendingApproval] = decode("""
    [
      {"approvalRequestId":"apr_demo_alarm","revision":1,"status":"pending","semanticSnapshotHash":"h1","finalRisk":"medium",
       "recentAuthenticationRequired":false,"requestedAt":"2026-11-13T06:40:00.000Z","expiresAt":"2026-11-13T06:50:00.000Z","decidedAt":null,
       "display":{"displayTitle":"用 Himawari 的闹钟定在明早 7:00","bodyPreview":"标题：去机场","askedBecause":{"kind":"no_rule_allows"},
                  "origin":{"threadId":"thr_demo_osaka","threadTitle":"大阪出差","task":"12 月 3 日大阪出差","subthread":"安排出门时间"}},
       "intent":{"capabilityRef":"device:alarm.set","operation":"alarm.set","threadId":"thr_demo_osaka","runId":"run_demo",
                 "intentId":"owner-scope:alarm","actionKind":"CREATE_OR_UPDATE","estimatedCostMicros":0,"credentialOrAccessChange":false,"deterministicFactCodes":[]},
       "confirmLabel":{"zh-CN":"定好","en":"Set it","ja":"セットする"}},
      {"approvalRequestId":"apr_demo_delete","revision":1,"status":"pending","semanticSnapshotHash":"h2","finalRisk":"high",
       "recentAuthenticationRequired":true,"requestedAt":"2026-11-13T06:38:00.000Z","expiresAt":"2026-11-13T06:48:00.000Z","decidedAt":null,
       "display":{"displayTitle":"删掉日历里 11 月 14 日 15:00 的“牙医复诊”","bodyPreview":"这一次，不动以后的",
                  "askedBecause":{"kind":"rule","ruleText":"删日历上的事要先问我"},
                  "origin":{"threadId":"thr_demo_dentist","threadTitle":"改牙医时间"}},
       "intent":{"capabilityRef":"device:calendar.delete","operation":"calendar.delete","threadId":"thr_demo_dentist","runId":"run_demo2",
                 "intentId":"owner-scope:calendar-delete","actionKind":"DELETE","estimatedCostMicros":0,"credentialOrAccessChange":false,"deterministicFactCodes":["owner_presence_required"]},
       "confirmLabel":{"zh-CN":"删掉","en":"Delete","ja":"削除"},
       "declineLabel":{"zh-CN":"不删","en":"Keep it","ja":"残す"}}
    ]
    """)

    static let heldFile = held(id: "apr_demo_held", kind: "UPDATE", runId: "run:inbox:demo-wps", title: "Himawari 想改 plants-vs-zombies.html", body: "改动先放在草稿里，你同意了才收进这个文件；不同意就保持原样。")
    static let heldDeletion = held(id: "apr_demo_delete", kind: "DELETE", runId: "run:own:demo-covers", title: "要删掉这 2 个文件吗？", body: "")

    private static func held(id: String, kind: String, runId: String, title: String, body: String) -> [PendingApproval] {
        decode("""
        [
          {"approvalRequestId":"\(id)","revision":1,"status":"pending","semanticSnapshotHash":"h5","finalRisk":"high",
           "recentAuthenticationRequired":false,"requestedAt":"2026-12-15T09:11:00.000Z","expiresAt":"2026-12-16T09:11:00.000Z","decidedAt":null,
           "display":{"displayTitle":"\(title)","bodyPreview":"\(body)",
                      "askedBecause":{"kind":"no_rule_allows"},"origin":{"threadId":"thread-device-0000000000000000000000000000000a","threadTitle":"周五去大阪"}},
           "intent":{"capabilityRef":"workspace.file.apply","operation":"apply","threadId":"thread-device-0000000000000000000000000000000a","runId":"\(runId)",
                     "intentId":"always-ask:held","actionKind":"\(kind)","estimatedCostMicros":0,"credentialOrAccessChange":false,"deterministicFactCodes":["context_external_content","run_source_external_event"]}}
        ]
        """)
    }

    static let letterToHotel: [PendingApproval] = decode("""
    [
      {"approvalRequestId":"apr_demo_hotel","revision":1,"status":"pending","semanticSnapshotHash":"h7","finalRisk":"high",
       "recentAuthenticationRequired":false,"requestedAt":"2026-12-30T09:20:00.000Z","expiresAt":"2026-12-31T09:20:00.000Z","decidedAt":null,
       "display":{"displayTitle":"把这封信发给青木酒店？","bodyPreview":"问能不能 12:00 提前入住",
                  "askedBecause":{"kind":"no_rule_allows"},"origin":{"threadId":"thr_demo_hotel","threadTitle":"青木酒店"}},
       "intent":{"capabilityRef":"mail.send","operation":"send","threadId":"thr_demo_hotel","runId":"run_demo_hotel",
                 "intentId":"always-ask:mail","actionKind":"SEND","estimatedCostMicros":0,"credentialOrAccessChange":false,"deterministicFactCodes":[]},
       "confirmLabel":{"zh-CN":"同意发出","en":"Send","ja":"送信"},
       "declineLabel":{"zh-CN":"不发","en":"Don't send","ja":"送らない"}}
    ]
    """)

    static let askedInLine: [PendingApproval] = decode("""
    [
      {"approvalRequestId":"apr_demo_line","revision":1,"status":"pending","semanticSnapshotHash":"h6","finalRisk":"high",
       "recentAuthenticationRequired":false,"requestedAt":"2026-12-22T09:20:00.000Z","expiresAt":"2026-12-23T09:20:00.000Z","decidedAt":null,
       "display":{"displayTitle":"给寿司店发一封信","bodyPreview":"收件人 sushi@example.com\\n“您好，想订周六 19:00，四位……”",
                  "askedBecause":{"kind":"no_rule_allows"},"origin":{"threadId":"thread-device-0000000000000000000000000000000a","threadTitle":"周五去大阪","chatApp":"LINE"}},
       "intent":{"capabilityRef":"mail.send","operation":"send","threadId":"thread-device-0000000000000000000000000000000a","runId":"run:line:demo-mail",
                 "intentId":"always-ask:mail","actionKind":"SEND","estimatedCostMicros":0,"credentialOrAccessChange":false,"deterministicFactCodes":[]},
       "confirmLabel":{"zh-CN":"发送","en":"Send","ja":"送信"},
       "declineLabel":{"zh-CN":"不发","en":"Don't send","ja":"送らない"}}
    ]
    """)

    static let booking: [PendingApproval] = decode("""
    [
      {"approvalRequestId":"apr_demo_booking","revision":1,"status":"pending","semanticSnapshotHash":"h6","finalRisk":"medium",
       "recentAuthenticationRequired":false,"requestedAt":"2026-12-22T09:11:00.000Z","expiresAt":"2026-12-23T09:11:00.000Z","decidedAt":null,
       "display":{"displayTitle":"提交这个预约？","bodyPreview":"餐厅：炭火焼肉 さくら","askedBecause":{"kind":"no_rule_allows"},
                  "origin":{"threadId":"thread-device-0000000000000000000000000000000a","threadTitle":"周五去大阪"},
                  "card":{"rows":[{"label":"餐厅","value":"炭火焼肉 さくら"},{"label":"时间","value":"12 月 29 日（二）18:30"},
                                  {"label":"人数","value":"2 人，只订座，到店付钱"},{"label":"交出资料","value":"姓名、电话"},{"label":"网站","value":"sakura.example"}],
                          "warnings":["提交后会顺带注册成这个网站的会员。"],
                          "fields":[{"label":"お名前","value":"山田太郎"},{"label":"電話番号","value":"090-0000-0000"}],
                          "confirm":"提交","decline":"先不提交"}},
       "intent":{"capabilityRef":"owner.browser.public","operation":"submit","threadId":"thread-device-0000000000000000000000000000000a","runId":"run:own:demo-booking",
                 "intentId":"always-ask:booking","actionKind":"CREATE_OR_UPDATE","estimatedCostMicros":0,"credentialOrAccessChange":false,"deterministicFactCodes":["outside_effect_unknown"]}}
    ]
    """)

    static let signUp: [PendingApproval] = decode("""
    [
      {"approvalRequestId":"apr_demo_sign_up","revision":1,"status":"pending","semanticSnapshotHash":"h7","finalRisk":"medium",
       "recentAuthenticationRequired":false,"requestedAt":"2026-12-22T09:11:00.000Z","expiresAt":"2026-12-23T09:11:00.000Z","decidedAt":null,
       "display":{"displayTitle":"用 Himawari 的名义注册天气网站？","bodyPreview":"网站：weather.example.com","askedBecause":{"kind":"no_rule_allows"},
                  "card":{"rows":[{"label":"显示的名字","value":"Himawari"},{"label":"用的地址","value":"k3v9q2@siyi.example"},
                                  {"label":"密码","value":"你的 iPhone 当场生成，存进保险箱"},{"label":"价钱","value":"不花钱"},
                                  {"label":"条款","value":"https://weather.example.com/terms"},{"label":"网站","value":"weather.example.com"}],
                          "warnings":["注册后就算接受服务条款。"],"fields":[{"label":"Email","value":"k3v9q2@siyi.example"}],
                          "confirm":"注册","decline":"先不注册","newLogin":{"name":"weather.example.com","username":"k3v9q2@siyi.example"}}},
       "intent":{"capabilityRef":"owner.browser.public","operation":"sign_up","threadId":"thread-device-0000000000000000000000000000000a","runId":"run:own:demo-booking",
                 "intentId":"always-ask:sign-up","actionKind":"CREATE_OR_UPDATE","estimatedCostMicros":0,"credentialOrAccessChange":false,"deterministicFactCodes":["outside_effect_unknown"]}}
    ]
    """)

    static func appPage(named: Bool) -> [PendingApproval] {
        let database = named ? "旅行清单" : "一个数据库"
        let open = named ? "" : """
        {"label":"在 Notion 里打开","value":"https://www.notion.so/77aa11bb22cc4d339e4455ff66aa77bb"},
        """
        let card = """
        {"rows":[{"label":"数据库","value":"\(database)"},{"label":"标题","value":"周末采购"},{"label":"正文","value":"牛奶、鸡蛋、给客厅换的灯泡，还有周日野餐要带的水果"},
                 \(open){"label":"点了会怎样","value":"点了 10 秒后才做，这段时间能撤回。"}],
         "warnings":[],"fields":[],"confirm":"同意","decline":"不用"}
        """
        return decode("""
        [
          {"approvalRequestId":"apr_demo_app_page","revision":1,"status":"pending","semanticSnapshotHash":"h21","finalRisk":"medium",
           "recentAuthenticationRequired":false,"requestedAt":"2027-01-01T09:11:00.000Z","expiresAt":"2027-01-02T09:11:00.000Z","decidedAt":null,
           "display":{"displayTitle":"在 Notion 里新建页面","bodyPreview":"数据库：\(database)\\n标题：周末采购\\n正文：牛奶、鸡蛋、给客厅换的灯泡，还有周日野餐要带的水果\\n点了 10 秒后才做，这段时间能撤回。",
                      "askedBecause":{"kind":"no_rule_allows"},"card":\(card)},
           "intent":{"capabilityRef":"apps.call","operation":"app_action","threadId":"thread-device-0000000000000000000000000000000a","runId":"run:own:demo-booking",
                     "intentId":"owner-scope:app-page","actionKind":"CREATE_OR_UPDATE","estimatedCostMicros":0,"credentialOrAccessChange":false,"deterministicFactCodes":[]}}
        ]
        """)
    }

    static func payment(runId: String) -> [PendingApproval] {
        payment(runId: runId, title: "付给 豆の店 ¥3,480？", total: "¥3,480", rows: "", shipping: "¥480", warnings: "")
    }

    static func changedPayment(runId: String) -> [PendingApproval] {
        payment(
            runId: runId,
            title: "没付，总价变了",
            total: "¥3,980",
            rows: """
            {"label":"你同意的","value":"¥3,480"},{"label":"现在","value":"¥3,980"},{"label":"差在哪","value":"运费从“¥480”变成“¥980”"},
            """,
            shipping: "¥980",
            warnings: "\"没付，总价变了\""
        )
    }

    private static func payment(runId: String, title: String, total: String, rows: String, shipping: String, warnings: String) -> [PendingApproval] {
        decode("""
        [
          {"approvalRequestId":"apr_demo_payment","revision":1,"status":"pending","semanticSnapshotHash":"h8","finalRisk":"critical",
           "recentAuthenticationRequired":true,"requestedAt":"2026-12-23T09:11:00.000Z","expiresAt":"2026-12-24T09:11:00.000Z","decidedAt":null,
           "display":{"displayTitle":"\(title)","bodyPreview":"豆の店 · mame.example","askedBecause":{"kind":"no_rule_allows"},
                      "card":{"rows":[\(rows){"label":"东西","value":"中焙咖啡豆 200 g，2 包"},{"label":"运费","value":"\(shipping)"},
                                      {"label":"用","value":"店里存着的 Visa ••4242"},{"label":"送到","value":"12 月 26 日，家里"},
                                      {"label":"能不能退","value":"没拆封 8 天内能退"},{"label":"以后","value":"不会再扣钱"}],
                              "warnings":[\(warnings)],"fields":[],"confirm":"付 \(total)","decline":"不买"},
                      "purchase":{"site":"mame.example","page":"https://mame.example/checkout/confirm","shop":"豆の店",
                                  "items":[{"what":"中焙咖啡豆 200 g，2 包","quote":"中煎り 200g × 2"}],"total":"\(total)","paidWith":"Visa 末尾 4242"}},
           "intent":{"capabilityRef":"browser","operation":"pay","threadId":"thread-device-0000000000000000000000000000000a","runId":"\(runId)",
                     "intentId":"always-ask:payment","actionKind":"PURCHASE_OR_FUNDS","estimatedCostMicros":0,"credentialOrAccessChange":false,"deterministicFactCodes":["owner_presence_required"]}}
        ]
        """)
    }

    static let phoneCallId = "phone-call-demo"

    static func phoneCard(runId: String) -> [PendingApproval] {
        decode("""
        [
          {"approvalRequestId":"apr_demo_phone","revision":1,"status":"pending","semanticSnapshotHash":"h8","finalRisk":"medium",
           "recentAuthenticationRequired":false,"requestedAt":"2026-12-24T05:20:00.000Z","expiresAt":"2026-12-24T06:20:00.000Z","decidedAt":null,
           "display":{"displayTitle":"打电话给鮨みなと","bodyPreview":"号码：03-0000-0000","askedBecause":{"kind":"no_rule_allows"},"phoneCallId":"\(phoneCallId)",
                      "card":{"rows":[{"label":"号码","value":"03-0000-0000"}],"warnings":[],"fields":[],"confirm":"打过去","decline":"不打"}},
           "intent":{"capabilityRef":"owner.phone.place","operation":"place","threadId":"thread-device-0000000000000000000000000000000a","runId":"\(runId)",
                     "intentId":"always-ask:phone","actionKind":"COMMUNICATE","estimatedCostMicros":0,"credentialOrAccessChange":false,"deterministicFactCodes":[]}}
        ]
        """)
    }

    static func opensSite(runId: String) -> [PendingApproval] {
        decode("""
        [
          {"approvalRequestId":"apr_demo_opens_site","revision":1,"status":"pending","semanticSnapshotHash":"h7","finalRisk":"low",
           "recentAuthenticationRequired":false,"requestedAt":"2026-12-23T05:20:00.000Z","expiresAt":"2026-12-30T05:20:00.000Z","decidedAt":null,
           "display":{"displayTitle":"用浏览器打开 jal.co.jp","bodyPreview":"用你登录着的浏览器打开，只看不改","askedBecause":{"kind":"no_rule_allows"}},
           "intent":{"capabilityRef":"browser","operation":"open","threadId":"thread-device-0000000000000000000000000000000a","runId":"\(runId)"},
           "confirmLabel":{"zh-CN":"同意打开","en":"Open it","ja":"開く"}}
        ]
        """)
    }

    static let macAppDevice = "dev_demo_mac"

    static func macApp(runId: String) -> [PendingApproval] {
        decode("""
        [
          {"approvalRequestId":"apr_demo_mac_app","revision":1,"status":"pending","semanticSnapshotHash":"h8","finalRisk":"medium",
           "recentAuthenticationRequired":false,"requestedAt":"2026-12-30T05:20:00.000Z","expiresAt":"2027-01-06T05:20:00.000Z","decidedAt":null,
           "display":{"displayTitle":"要用你 Mac 上的 WPS Office","bodyPreview":"打开“家庭账本”，改 10 月房租那一格，存好。不发给任何人。","askedBecause":{"kind":"no_rule_allows"},
                      "macApp":{"deviceId":"\(macAppDevice)","bundleId":"com.kingsoft.wpsoffice.mac","name":"WPS Office"}},
           "intent":{"capabilityRef":"device","operation":"mac_app.allow","threadId":"thread-device-0000000000000000000000000000000a","runId":"\(runId)","credentialOrAccessChange":true},
           "confirmLabel":{"zh-CN":"只这一次","en":"Just this once","ja":"今回だけ"},
           "declineLabel":{"zh-CN":"不用","en":"Don't","ja":"使わない"}}
        ]
        """)
    }

    static func handOver(runId: String) -> [PendingApproval] {
        decode("""
        [
          {"approvalRequestId":"apr_demo_hand_over","revision":1,"status":"pending","semanticSnapshotHash":"h6","finalRisk":"low",
           "recentAuthenticationRequired":false,"requestedAt":"2026-12-15T09:11:00.000Z","expiresAt":"2026-12-16T09:11:00.000Z","decidedAt":null,
           "display":{"displayTitle":"需要你来一下","bodyPreview":"要拖滑块，请你来完成。","askedBecause":{"kind":"no_rule_allows"},
                      "card":{"rows":[{"label":"停在","value":"登录 · sign-in.example.com"}],
                              "warnings":[],"fields":[],"confirm":"去网页自己弄","decline":"先不用"},
                      "handOver":{"browser":"owner"}},
           "intent":{"capabilityRef":"browser","operation":"hand_over","threadId":"thread-device-0000000000000000000000000000000a","runId":"\(runId)"}}
        ]
        """)
    }

    static func passwordAsk(runId: String) -> [PendingApproval] {
        decode("""
        [
          {"approvalRequestId":"apr_demo_password_ask","revision":1,"status":"pending","semanticSnapshotHash":"h6","finalRisk":"low",
           "recentAuthenticationRequired":false,"requestedAt":"2026-12-15T09:11:00.000Z","expiresAt":"2026-12-16T09:11:00.000Z","decidedAt":null,
           "display":{"displayTitle":"登录 sign-in.example.com","bodyPreview":"这个网站还没存过密码。","askedBecause":{"kind":"no_rule_allows"},
                      "card":{"rows":[],"warnings":[],"fields":[],"confirm":"去网页自己弄","decline":"先不给"},
                      "handOver":{"browser":"owner","signIn":{"host":"sign-in.example.com","fields":["username","password"]}}},
           "intent":{"capabilityRef":"browser","operation":"hand_over","threadId":"thread-device-0000000000000000000000000000000a","runId":"\(runId)"}}
        ]
        """)
    }

    static func passwordFor(_ use: String, runId: String) -> [PendingApproval] {
        let isFile = use == PendingApproval.PasswordFor.file
        let title = isFile ? "“12 月工资单.pdf”要密码才能打开" : "把 library.example.jp 的密码存进保险箱"
        let why = isFile ? "看这个月比上个月多了什么" : "不用打在聊天里。"
        let name = isFile ? "12 月工资单.pdf" : "library.example.jp"
        return decode("""
        [
          {"approvalRequestId":"apr_demo_password_\(use)","revision":1,"status":"pending","semanticSnapshotHash":"h6","finalRisk":"low",
           "recentAuthenticationRequired":false,"requestedAt":"2026-12-22T09:20:00.000Z","expiresAt":"2027-12-22T09:20:00.000Z","decidedAt":null,
           "display":{"displayTitle":"\(title)","bodyPreview":"\(why)","askedBecause":{"kind":"no_rule_allows"},"origin":null,
                      "card":{"rows":[],"warnings":[],"fields":[],"confirm":"输入密码","decline":"先不给"},
                      "passwordAsk":{"use":"\(use)","name":"\(name)"}},
           "intent":{"capabilityRef":"owner.password.ask","operation":"use","threadId":"thread-device-0000000000000000000000000000000a","runId":"\(runId)"}}
        ]
        """)
    }

    static let onlineFile: [PendingApproval] = decode("""
    [
      {"approvalRequestId":"apr_demo_online_file","revision":1,"status":"pending","semanticSnapshotHash":"h6","finalRisk":"medium",
       "recentAuthenticationRequired":false,"requestedAt":"2026-12-22T01:00:00.000Z","expiresAt":"2026-12-23T01:00:00.000Z","decidedAt":null,
       "display":{"displayTitle":"把“想读的书.xlsx”放进能上网的电脑？","bodyPreview":"拿去做什么：按书名查能不能借\\n只能连：library.example.jp\\n做完以后：电脑和里面的文件一起删掉",
                  "askedBecause":{"kind":"no_rule_allows"},"origin":null,
                  "card":{"rows":[{"label":"拿去做什么","value":"按书名查能不能借"},{"label":"只能连","value":"library.example.jp"},{"label":"做完以后","value":"电脑和里面的文件一起删掉"}],"warnings":[],"fields":[],"confirm":"放进去","decline":"不要"}},
       "intent":{"capabilityRef":"owner.online-computer.use","operation":"use","threadId":"thread-device-0000000000000000000000000000000a","runId":"run:online-consent",
                 "intentId":"always-ask:online-file","actionKind":"CREATE_OR_UPDATE","estimatedCostMicros":0,"credentialOrAccessChange":false,"deterministicFactCodes":[]}}
    ]
    """)

    static let onlineSubmit: [PendingApproval] = decode("""
    [
      {"approvalRequestId":"apr_demo_online_submit","revision":1,"status":"pending","semanticSnapshotHash":"h7","finalRisk":"high",
       "recentAuthenticationRequired":false,"requestedAt":"2026-12-22T01:00:00.000Z","expiresAt":"2026-12-23T01:00:00.000Z","decidedAt":null,
       "display":{"displayTitle":"发布到网上？","bodyPreview":"发到：example-pages.com\\n谁能看：任何有链接的人\\n内容：一张图和数据来源",
                  "askedBecause":{"kind":"no_rule_allows"},"origin":null,
                  "card":{"rows":[{"label":"发到","value":"example-pages.com"},{"label":"谁能看","value":"任何有链接的人"},{"label":"内容","value":"一张图和数据来源"}],"warnings":[],"fields":[],"confirm":"发布","decline":"先不发"}},
       "intent":{"capabilityRef":"owner.online-computer.use","operation":"use","threadId":"thread-device-0000000000000000000000000000000a","runId":"run:online-consent",
                 "intentId":"always-ask:online-submit","actionKind":"CREATE_OR_UPDATE","estimatedCostMicros":0,"credentialOrAccessChange":false,"deterministicFactCodes":[]}}
    ]
    """)

    static let macChromeConnected: [PendingApproval] = decode("""
    [
      {"approvalRequestId":"apr_demo_mac","revision":1,"status":"pending","semanticSnapshotHash":"apr_demo_mac","finalRisk":"medium",
       "recentAuthenticationRequired":false,"requestedAt":"2026-12-24T09:11:00.000Z","expiresAt":"2026-12-25T09:11:00.000Z","decidedAt":null,
       "display":{"displayTitle":"用你 Mac 的 Chrome 打开 jal.example？","bodyPreview":"这个网站不让云端浏览器进。","askedBecause":{"kind":"no_rule_allows"},
                  "origin":{"threadId":"thread-device-0000000000000000000000000000000a","threadTitle":"周五去大阪"},
                  "macChrome":{"state":"connected","site":"jal.example","url":"https://www.jal.example/flights"},
                  "card":{"rows":[{"label":"要做","value":"查 12 月 29 日东京到大阪的航班"},
                                  {"label":"会用到","value":"你家的网络，你在这个网站的登录"},
                                  {"label":"会留下","value":"Chrome 的历史记录"}],
                          "warnings":[],"fields":[],"confirm":"只这一次","decline":"不用"}},
       "intent":{"capabilityRef":"owner.browser.public","operation":"sign_in","threadId":"thread-device-0000000000000000000000000000000a","runId":"run:own:demo-mac-chrome",
                 "intentId":"owner-scope:mac-chrome","actionKind":"READ","estimatedCostMicros":0,"credentialOrAccessChange":false,"deterministicFactCodes":[]}}
    ]
    """)

    static let phoneApp: [PendingApproval] = decode("""
    [
      {"approvalRequestId":"apr_demo_phone_app","revision":1,"status":"pending","semanticSnapshotHash":"apr_demo_phone_app","finalRisk":"medium",
       "recentAuthenticationRequired":false,"requestedAt":"2026-12-31T09:11:00.000Z","expiresAt":"9999-12-31T23:59:59.999Z","decidedAt":null,
       "display":{"displayTitle":"用你的手机操作“设置”，只看只查","bodyPreview":"这个只能在你手机的 App 里看。我来点，约 1 分钟，这期间手机先别用。","askedBecause":{"kind":"no_rule_allows"},
                  "origin":null,
                  "card":{"rows":[{"label":"要查","value":"手机还剩多少空间"},{"label":"会看到","value":"整个屏幕，看完就丢，不存画面"}],
                          "warnings":[],"fields":[],"confirm":"只这一次","always":"以后都行","decline":"不用"}},
       "intent":{"capabilityRef":"owner.device.action","operation":"phone_apps.look_up","threadId":"thread-device-0000000000000000000000000000000a","runId":"run:own:demo-phone-app",
                 "intentId":"owner-scope:phone-app","actionKind":"READ","estimatedCostMicros":0,"credentialOrAccessChange":false,"deterministicFactCodes":[]}}
    ]
    """)

    static let macChromeAway: [PendingApproval] = decode("""
    [
      {"approvalRequestId":"apr_demo_mac_away","revision":1,"status":"pending","semanticSnapshotHash":"apr_demo_mac_away","finalRisk":"medium",
       "recentAuthenticationRequired":false,"requestedAt":"2026-12-24T09:11:00.000Z","expiresAt":"9999-12-31T23:59:59.999Z","decidedAt":null,
       "display":{"displayTitle":"这个网站要用你的 Mac，但它现在没连着","bodyPreview":"jal.example 不让云端浏览器进。","askedBecause":{"kind":"no_rule_allows"},
                  "origin":{"threadId":"thread-device-0000000000000000000000000000000a","threadTitle":"周五去大阪"},
                  "macChrome":{"state":"away","site":"jal.example","url":"https://www.jal.example/flights"},
                  "card":{"rows":[{"label":"要做","value":"查 12 月 29 日东京到大阪的航班"}],
                          "warnings":[],"fields":[],"confirm":"Mac 连上后接着办","decline":"不用"}},
       "intent":{"capabilityRef":"owner.browser.public","operation":"mac_away","threadId":"thread-device-0000000000000000000000000000000a","runId":"run:own:demo-mac-chrome",
                 "intentId":"always-ask:mac-chrome-away","actionKind":"READ","estimatedCostMicros":0,"credentialOrAccessChange":false,"deterministicFactCodes":[]}}
    ]
    """)

    static let handled: [PendingApproval] = decode("""
    [
      {"approvalRequestId":"apr_demo_done","revision":2,"status":"approved","semanticSnapshotHash":"h3","finalRisk":"medium",
       "recentAuthenticationRequired":false,"requestedAt":"2026-11-13T05:10:00.000Z","expiresAt":"2026-11-13T05:20:00.000Z","decidedAt":"2026-11-13T05:11:00.000Z",
       "display":{"displayTitle":"提醒事项里加“买转换插头”","askedBecause":{"kind":"no_rule_allows"}},
       "intent":{"capabilityRef":"device:device_reminder.create","operation":"device_reminder.create","threadId":"thr_demo_osaka","runId":"run_demo3"}},
      {"approvalRequestId":"apr_demo_late","revision":2,"status":"expired","semanticSnapshotHash":"h4","finalRisk":"medium",
       "recentAuthenticationRequired":false,"requestedAt":"2026-11-12T22:00:00.000Z","expiresAt":"2026-11-12T22:10:00.000Z","decidedAt":"2026-11-12T22:10:00.000Z",
       "display":{"displayTitle":"把客厅灯调到 30%","askedBecause":{"kind":"no_rule_allows"}},
       "intent":{"capabilityRef":"device:home.control","operation":"home.control","threadId":"thr_demo_home","runId":"run_demo4"}}
    ]
    """)

    static let abilities: [DeviceAbility] = decode("""
    [
      {"abilityId":"dev_demo:calendar.read","deviceId":"dev_demo","action":"calendar.read","title":{"zh-CN":"看日历","en":"Look at the calendar","ja":"カレンダーを見る"},"choice":"do","choices":["do","ask","never"],"until":null},
      {"abilityId":"dev_demo:calendar.create","deviceId":"dev_demo","action":"calendar.create","title":{"zh-CN":"在日历里加事","en":"Add calendar events","ja":"カレンダーに予定を追加"},"choice":"do","choices":["do","ask","never"],"until":null},
      {"abilityId":"dev_demo:calendar.update","deviceId":"dev_demo","action":"calendar.update","title":{"zh-CN":"改日历里的事","en":"Change calendar events","ja":"カレンダーの予定を変更"},"choice":"do","choices":["do","ask","never"],"until":"2026-12-25T03:00:00.000Z"},
      {"abilityId":"dev_demo:calendar.delete","deviceId":"dev_demo","action":"calendar.delete","title":{"zh-CN":"删日历里的事","en":"Delete calendar events","ja":"カレンダーの予定を削除"},"choice":"ask","choices":["ask","never"],"until":null},
      {"abilityId":"dev_demo:device_reminder.read","deviceId":"dev_demo","action":"device_reminder.read","title":{"zh-CN":"看提醒事项","en":"Look at reminders","ja":"リマインダーを見る"},"choice":"do","choices":["do","ask","never"],"until":null},
      {"abilityId":"dev_demo:device_reminder.create","deviceId":"dev_demo","action":"device_reminder.create","title":{"zh-CN":"在提醒事项里加一条","en":"Add reminders","ja":"リマインダーを追加"},"choice":"do","choices":["do","ask","never"],"until":null},
      {"abilityId":"dev_demo:contact.update","deviceId":"dev_demo","action":"contact.update","title":{"zh-CN":"改通讯录里的电话和邮箱","en":"Edit contact phones and emails","ja":"連絡先の電話とメールを変更"},"choice":"do","choices":["do","ask","never"],"until":null},
      {"abilityId":"dev_demo:home.control","deviceId":"dev_demo","action":"home.control","title":{"zh-CN":"开关家里的灯和设备","en":"Control home devices","ja":"家のデバイスを操作"},"choice":"ask","choices":["do","ask","never"],"until":null},
      {"abilityId":"dev_demo:alarm.set","deviceId":"dev_demo","action":"alarm.set","title":{"zh-CN":"定闹钟","en":"Set alarms","ja":"アラームをセット"},"choice":"never","choices":["do","ask","never"],"until":null},
      {"abilityId":"dev_demo:files.find","deviceId":"dev_demo","action":"files.find","title":{"zh-CN":"找文件、看文件","en":"Find and read files","ja":"ファイルを探す・見る"},"choice":"do","choices":["do","ask","never"],"until":null}
    ]
    """)

    static let permissionOfAction: [String: String] = [
        "files.find": "files",
        "calendar.read": "calendar",
        "calendar.create": "calendar",
        "calendar.update": "calendar",
        "calendar.delete": "calendar",
        "device_reminder.read": "reminders",
        "device_reminder.create": "reminders",
        "contact.update": "contacts",
        "home.control": "home",
        "alarm.set": "alarms",
    ]

    static let sourceNames: [String: String] = [
        "alarm.set": "闹钟",
        "calendar.create": "日历",
        "calendar.update": "日历",
        "calendar.delete": "日历",
        "device_reminder.create": "提醒事项",
        "contact.update": "通讯录",
        "home.control": "家庭",
    ]

    static func permissions(calendar: DevicePermissionStatus = .notDetermined) -> [PermissionState] {
        [
            PermissionState(id: "calendar", name: "日历", purpose: "Himawari 替你在日历里加事、改时间、删掉取消的安排。做之前会先读一遍，做完再读回来确认真的改好了。", settingsPath: "“设置 › 隐私与安全性 › 日历”", status: calendar),
            PermissionState(id: "reminders", name: "提醒事项", purpose: "Himawari 替你在提醒事项里加一条，或者把做完的勾掉。", settingsPath: "“设置 › 隐私与安全性 › 提醒事项”", status: .authorized),
            PermissionState(id: "contacts", name: "通讯录", purpose: "Himawari 替你改联系人的电话和邮箱。", settingsPath: "“设置 › 隐私与安全性 › 通讯录”", status: .denied),
            PermissionState(id: "home", name: "家庭", purpose: "Himawari 替你开关家里的灯、调空调温度。", settingsPath: "“设置 › 隐私与安全性 › 家庭”", status: .authorized),
            PermissionState(id: "alarms", name: "闹钟", purpose: "Himawari 用自己的闹钟替你定时间叫你。", settingsPath: "“设置 › Himawari”", status: .notDetermined),
        ]
    }
}

actor AbilitiesDemoServer: DeviceTransport {
    private static let deviceId = "dev_demo"
    private var abilities: [DeviceAbility]
    private let answers: Bool

    private init(_ abilities: [DeviceAbility], answers: Bool) {
        self.abilities = abilities
        self.answers = answers
    }

    @MainActor
    static func store(_ abilities: [DeviceAbility], answers: Bool = true) -> AbilitiesStore {
        AbilitiesStore(gateway: ManageGateway(transport: AbilitiesDemoServer(abilities, answers: answers))) { deviceId }
    }

    nonisolated func post(path: String, json: Data, nonce: String?, confirm: ConfirmPrompt?) async throws -> DeviceResponse {
        guard answers else { throw URLError(.notConnectedToInternet) }
        if path == ManageGateway.challengePath {
            return DeviceResponse(status: 201, body: Data(#"{"challenge":"demo","expiresAt":"2999-01-01T00:00:00Z"}"#.utf8))
        }
        struct Request: Decodable {
            struct Payload: Decodable {
                let abilityId: String?
                let choice: DeviceAbilityChoice?
            }
            let payload: Payload
        }
        struct Reply: Encodable {
            struct Payload: Encodable { let abilities: [DeviceAbility] }
            let payload: Payload
        }
        let asked = try JSONDecoder().decode(Request.self, from: json).payload
        if let abilityId = asked.abilityId, let choice = asked.choice { await set(abilityId, choice) }
        return DeviceResponse(status: 200, body: try JSONEncoder().encode(Reply(payload: Reply.Payload(abilities: await abilities))))
    }

    private func set(_ abilityId: String, _ choice: DeviceAbilityChoice) {
        abilities = abilities.map { ability in
            guard ability.id == abilityId else { return ability }
            return DeviceAbility(abilityId: ability.abilityId, deviceId: ability.deviceId, action: ability.action, title: ability.title, choice: choice, choices: ability.choices)
        }
    }
}
#endif
