import Foundation

public enum ApprovalStatus: String, Codable, Sendable {
    case pending
    case approved
    case denied
    case expired
}

public enum ApprovalAnswer: String, Sendable {
    case approved
    case denied
    case ownerOpens = "owner_opens"
}

public enum ApprovalResponse: Sendable, Equatable {
    case recorded(status: String)
    case changed
    case allowanceNotSaved
}

public struct PendingApproval: Codable, Sendable, Equatable, Identifiable {
    public struct AskedBecause: Codable, Sendable, Equatable {
        public let kind: String
        public let ruleId: String?
        public let ruleText: String?
    }

    public struct Origin: Codable, Sendable, Equatable {
        public let threadId: String
        public let threadTitle: String?
        public var task: String? = nil
        public var subthread: String? = nil
        public var chatApp: String? = nil
    }

    public struct HandOver: Codable, Sendable, Equatable {
        public var spot: String? = nil
        public var signIn: SignIn? = nil
    }

    public struct SignIn: Codable, Sendable, Equatable {
        public let host: String
        public let fields: [BrowserSignInField]
    }

    public struct PasswordFor: Codable, Sendable, Equatable {
        public static let file = "file"
        public static let vault = "vault"

        public let use: String
        public let name: String
    }

    public struct AccessAsk: Codable, Sendable, Equatable {
        public let access: String
        public let deviceId: String?
        public let deviceName: String
    }

    public struct MacChrome: Codable, Sendable, Equatable {
        public static let away = "away"
        private static let webSchemes: Set<String> = ["http", "https"]

        public let state: String
        public let site: String
        public let url: String

        public var isAway: Bool { state == Self.away }

        public var page: URL? {
            guard let page = URL(string: url), let scheme = page.scheme?.lowercased(), Self.webSchemes.contains(scheme) else { return nil }
            return page
        }
    }

    public struct MacApp: Codable, Sendable, Equatable {
        public let deviceId: String
        public let bundleId: String
        public let name: String

        public init(deviceId: String, bundleId: String, name: String) {
            self.deviceId = deviceId
            self.bundleId = bundleId
            self.name = name
        }
    }

    public struct Display: Codable, Sendable, Equatable {
        public let displayTitle: String?
        public let bodyPreview: String?
        public let askedBecause: AskedBecause
        public let origin: Origin?
        public var handOver: HandOver? = nil
        public var passwordAsk: PasswordFor? = nil
        public var accessAsk: AccessAsk? = nil
        public var card: Card? = nil
        public var phoneCallId: String? = nil
        public var macChrome: MacChrome? = nil
        public var macApp: MacApp? = nil
        public var purchase: Purchase? = nil
    }

    public struct Purchase: Codable, Sendable, Equatable {
        public let site: String
        public let page: String
        public let shop: String
        public let items: [Item]
        public let total: String
        public let paidWith: String

        public struct Item: Codable, Sendable, Equatable {
            public let what: String
            public let quote: String
        }
    }

    public struct Card: Codable, Sendable, Equatable {
        public let rows: [Row]
        public let warnings: [String]
        public let fields: [Row]
        public let confirm: String
        public let decline: String
        public var always: String? = nil
        public var newLogin: NewLogin? = nil

        public struct Row: Codable, Sendable, Equatable {
            public let label: String
            public let value: String

            public var link: URL? {
                guard value.hasPrefix("https://"), let url = URL(string: value), url.host()?.isEmpty == false else { return nil }
                return url
            }

            public var shown: String { link?.host() ?? value }
        }
    }

    public struct NewLogin: Codable, Sendable, Equatable {
        public let name: String
        public let username: String
    }

    public struct Intent: Codable, Sendable, Equatable {
        public let capabilityRef: String
        public let operation: String
        public let threadId: String
        public let runId: String
        public var intentId: String? = nil
        public var actionKind: String? = nil
        public var estimatedCostMicros: Int? = nil
        public var credentialOrAccessChange: Bool? = nil
        public var deterministicFactCodes: [String]? = nil
        public var targetRefs: [String]? = nil
    }

    public let approvalRequestId: String
    public let revision: Int
    public let status: String
    public let semanticSnapshotHash: String
    public let finalRisk: String
    public let recentAuthenticationRequired: Bool
    public let requestedAt: String
    public let expiresAt: String
    public let decidedAt: String?
    public let display: Display?
    public let intent: Intent
    public let confirmLabel: LocalizedLine?
    public let declineLabel: LocalizedLine?

    public var id: String { approvalRequestId }

    public var asksForPassword: Bool {
        display?.handOver?.signIn != nil || display?.passwordAsk != nil
    }

    public init(
        approvalRequestId: String,
        revision: Int,
        status: String,
        semanticSnapshotHash: String,
        finalRisk: String,
        recentAuthenticationRequired: Bool,
        requestedAt: String,
        expiresAt: String,
        decidedAt: String?,
        display: Display?,
        intent: Intent,
        confirmLabel: LocalizedLine?,
        declineLabel: LocalizedLine? = nil
    ) {
        self.approvalRequestId = approvalRequestId
        self.revision = revision
        self.status = status
        self.semanticSnapshotHash = semanticSnapshotHash
        self.finalRisk = finalRisk
        self.recentAuthenticationRequired = recentAuthenticationRequired
        self.requestedAt = requestedAt
        self.expiresAt = expiresAt
        self.decidedAt = decidedAt
        self.display = display
        self.intent = intent
        self.confirmLabel = confirmLabel
        self.declineLabel = declineLabel
    }

    public var title: String {
        display?.displayTitle ?? Self.untitled.localized()
    }

    static let untitled: LocalizedLine = ["zh-CN": "做一件要你同意的事", "ja": "許可が必要なことを行う", "en": "Do something that needs your OK"]
}

public extension PendingApproval.Display {
    init(title: String?, body: String?, ruleText: String?, threadId: String?, threadTitle: String?) {
        self.init(
            displayTitle: title,
            bodyPreview: body,
            askedBecause: .init(kind: ruleText == nil ? "no_rule_allows" : "rule", ruleId: nil, ruleText: ruleText),
            origin: threadId.map { .init(threadId: $0, threadTitle: threadTitle) }
        )
    }
}

public enum ApprovalAllowFor: String, CaseIterable, Sendable {
    case once
    case thisTask = "this_task"
    case days
    case always
}

public enum ApprovalAllowanceLimit: Sendable, Equatable {
    case spending
    case credential
    case ownerPresence
    case asksEveryTime
}

public extension PendingApproval {
    static let allowanceIntentPrefix = "owner-scope:"

    var allowanceLimit: ApprovalAllowanceLimit? {
        if (intent.estimatedCostMicros ?? 0) > 0 || intent.actionKind == "PURCHASE_OR_FUNDS" { return .spending }
        if intent.credentialOrAccessChange ?? false { return .credential }
        if (intent.deterministicFactCodes ?? []).contains("owner_presence_required") { return .ownerPresence }
        guard intent.intentId?.hasPrefix(Self.allowanceIntentPrefix) == true else { return .asksEveryTime }
        return nil
    }

    func allowanceChoices(days: Int?) -> [ApprovalAllowFor] {
        guard allowanceLimit == nil else { return [.once] }
        return ApprovalAllowFor.allCases.filter { $0 != .days || days != nil }
    }
}
