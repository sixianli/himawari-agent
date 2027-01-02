#if os(macOS)
import Contacts
import Foundation
import HimawariCore
import HimawariFiles

public struct FullDiskPermission: DevicePermission {
    let file: URL
    let isOn: @Sendable () -> Bool
    let turnOn: @Sendable () async -> Void

    public var id: String { "messages" }
    public var name: LocalizedLine { line("信息", "Messages", "メッセージ") }
    public var settingsPath: LocalizedLine {
        line("“系统设置”里的 隐私与安全性 › 完全磁盘访问权限", "System Settings › Privacy & Security › Full Disk Access", "「システム設定」の プライバシーとセキュリティ › フルディスクアクセス")
    }
    public var shownToOwner: Bool { false }
    public var ask: LocalizedLine { line("想看一下你的“信息”", "Wants to look at your Messages", "「メッセージ」を見せてください") }

    public func step(from status: DevicePermissionStatus) -> DeviceAccessStep? {
        status == .denied ? PrivacyPane.settings("Privacy_AllFiles") : .usual(from: status)
    }

    public var purpose: LocalizedLine {
        line("你问到短信和 iMessage 时，Himawari 当场在这台 Mac 的“信息”里找，只读，不发，不标已读。",
             "When you ask about your texts, Himawari looks through Messages on this Mac right then. It only reads: it never sends and never marks anything as read.",
             "SMS や iMessage について聞くと、この Mac の「メッセージ」をその場で探します。読むだけで、送信も既読にすることもありません。")
    }

    public func status() async -> DevicePermissionStatus {
        guard isOn() else { return .switchedOff }
        return MessagesFile.isReadable(file) ? .authorized : .denied
    }

    public func request() async -> DevicePermissionStatus {
        if !isOn() { await turnOn() }
        return await status()
    }
}

public final class MessageActions: DeviceActionHandler, @unchecked Sendable {
    public let names = ["messages.find"]
    public let readOnly: Set<String> = ["messages.find"]
    public let permission: DevicePermission
    private let isOn: @Sendable () -> Bool
    private let file: URL
    private let finder: MessageFinder

    public init(isOn: @escaping @Sendable () -> Bool, turnOn: @escaping @Sendable () async -> Void, file: URL = MessagesFile.location, people: @escaping @Sendable () -> MessagePeople = MessageActions.people) {
        self.isOn = isOn
        self.file = file
        permission = FullDiskPermission(file: file, isOn: isOn, turnOn: turnOn)
        finder = MessageFinder(file: file, people: people)
    }

    public func snapshot(_ delivery: DeviceActionDelivery) async throws -> JSONObject? { [:] }

    public func perform(_ delivery: DeviceActionDelivery) async throws -> JSONObject {
        guard isOn() else { throw MessageFindingProblem.switchedOff.failure }
        guard MessagesFile.isReadable(file) else { throw MessageFindingProblem.notAllowed.failure }
        let question = try MessageQuestion(delivery.args)
        let finder = finder
        return try await DeviceFiles.aside { try finder.find(question, within: delivery.resultMaximumBytes) }
    }

    public func readBack(_ delivery: DeviceActionDelivery, made: JSONObject?) async throws -> DeviceActionReading {
        .unreadable
    }

    @Sendable public static func people() -> MessagePeople {
        guard CNContactStore.authorizationStatus(for: .contacts) == .authorized else { return .unknown }
        let keys = [
            CNContactFormatter.descriptorForRequiredKeys(for: .fullName),
            CNContactNicknameKey as CNKeyDescriptor,
            CNContactOrganizationNameKey as CNKeyDescriptor,
            CNContactPhoneNumbersKey as CNKeyDescriptor,
            CNContactEmailAddressesKey as CNKeyDescriptor,
        ]
        var people: [MessagePeople.Person] = []
        do {
            try CNContactStore().enumerateContacts(with: CNContactFetchRequest(keysToFetch: keys)) { contact, _ in
                people.append(MessagePeople.Person(
                    names: [CNContactFormatter.string(from: contact, style: .fullName) ?? "", contact.nickname, contact.organizationName],
                    addresses: contact.phoneNumbers.map(\.value.stringValue) + contact.emailAddresses.map { $0.value as String }
                ))
            }
        } catch {
            return .unknown
        }
        return MessagePeople(people)
    }
}
#endif
