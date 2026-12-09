import Foundation
import HimawariCore
#if canImport(MetricKit) && (os(iOS) || os(macOS))
import MetricKit
#endif

public enum AppReportKind: String, Codable, Sendable {
    case crash
    case hang
    case serverUnreachable = "server_unreachable"
    case launchToUsable = "launch_to_usable"
}

public struct AppReportEntry: Codable, Equatable, Sendable {
    public let entryId: String
    public let kind: AppReportKind
    public let occurredAt: Date
    public let durationMs: Int?
}

public struct AppReportDevice: Equatable, Sendable {
    public let platform: String
    public let appVersion: String
    public let appBuild: String
    public let osVersion: String

    public static var current: AppReportDevice {
        let info = Bundle.main.infoDictionary
        let system = ProcessInfo.processInfo.operatingSystemVersion
        #if os(macOS)
        let platform = "macos"
        #else
        let platform = "ios"
        #endif
        return AppReportDevice(
            platform: platform,
            appVersion: (info?["CFBundleShortVersionString"] as? String).map { String($0.prefix(40)) } ?? "unknown",
            appBuild: (info?["CFBundleVersion"] as? String).map { String($0.prefix(40)) } ?? "unknown",
            osVersion: "\(system.majorVersion).\(system.minorVersion).\(system.patchVersion)"
        )
    }
}

public struct AppDiagnosticFinding: Equatable, Sendable {
    public let kind: AppReportKind
    public let periodStart: Date
    public let periodEnd: Date
    public let ordinal: Int
    public let durationMs: Int?
}

@MainActor
public enum AppLaunchClock {
    public private(set) static var startedUptime: TimeInterval?
    private static var consumed = false

    public static func processLaunched(inForeground: Bool, uptime: TimeInterval = ProcessInfo.processInfo.systemUptime) {
        guard !consumed, startedUptime == nil, inForeground else { return }
        startedUptime = uptime
    }

    public static func sceneBecameActive(uptime: TimeInterval = ProcessInfo.processInfo.systemUptime) {
        guard !consumed, startedUptime == nil else { return }
        startedUptime = uptime
    }

    static func take() -> TimeInterval? {
        guard !consumed, let startedUptime else { return nil }
        consumed = true
        return startedUptime
    }

    static func abandon() {
        consumed = true
    }

    static func reset() {
        startedUptime = nil
        consumed = false
    }
}

@MainActor
public final class AppReporter {
    static let storeName = "app-reports.json"
    static let batchLimit = 100
    static let queueLimit = 1000

    private let gateway: ManageGateway
    private let store: LocalStore
    private let device: AppReportDevice
    private let now: () -> Date
    private let uptime: () -> TimeInterval
    private let makeIdentifier: () -> String
    private var pending: [AppReportEntry]
    private var offlineSince: Date?
    private var flushing = false

    public convenience init(api: DeviceAPI, confirmKey: DeviceKeySigner, store: LocalStore) {
        self.init(
            gateway: ManageGateway(transport: SignedDeviceTransport(http: api.http, confirmKey: confirmKey)),
            store: store,
            device: .current,
            now: { Date() },
            uptime: { ProcessInfo.processInfo.systemUptime },
            makeIdentifier: { UUID().uuidString.lowercased() }
        )
    }

    init(
        gateway: ManageGateway,
        store: LocalStore,
        device: AppReportDevice,
        now: @escaping () -> Date,
        uptime: @escaping () -> TimeInterval,
        makeIdentifier: @escaping () -> String
    ) {
        self.gateway = gateway
        self.store = store
        self.device = device
        self.now = now
        self.uptime = uptime
        self.makeIdentifier = makeIdentifier
        pending = store.read(Self.storeName).flatMap { try? Self.decoder.decode([AppReportEntry].self, from: $0) } ?? []
    }

    public var queued: [AppReportEntry] { pending }

    public func connectionChanged(online: Bool, offlineShown: Bool) {
        if offlineShown, !online, offlineSince == nil { offlineSince = now() }
        guard online else { return }
        endOffline()
        if let started = AppLaunchClock.take() {
            add(AppReportEntry(entryId: "launch-\(makeIdentifier())", kind: .launchToUsable, occurredAt: now(), durationMs: Self.milliseconds(uptime() - started)))
        }
        Task { await flush() }
    }

    public func movedToBackground() {
        AppLaunchClock.abandon()
        endOffline()
    }

    public func diagnosed(_ findings: [AppDiagnosticFinding]) {
        for finding in findings {
            let start = Int(finding.periodStart.timeIntervalSince1970)
            let end = Int(finding.periodEnd.timeIntervalSince1970)
            add(AppReportEntry(
                entryId: "\(finding.kind.rawValue)-\(start)-\(end)-\(finding.ordinal)",
                kind: finding.kind,
                occurredAt: finding.periodEnd,
                durationMs: finding.durationMs
            ))
        }
        Task { await flush() }
    }

    public func flush() async {
        guard !flushing, !pending.isEmpty else { return }
        flushing = true
        defer { flushing = false }
        while !pending.isEmpty {
            let batch = Array(pending.prefix(Self.batchLimit))
            do {
                _ = try await gateway.command(
                    .v2,
                    "app.report.submit",
                    payload: payload(batch),
                    options: ManageCommandOptions(confirmReason: "", idempotencyKey: "app-report-\(batch[0].entryId)")
                )
            } catch {
                return
            }
            let sent = Set(batch.map(\.entryId))
            pending.removeAll { sent.contains($0.entryId) }
            save()
        }
    }

    private func endOffline() {
        guard let since = offlineSince else { return }
        offlineSince = nil
        add(AppReportEntry(entryId: "offline-\(makeIdentifier())", kind: .serverUnreachable, occurredAt: since, durationMs: Self.milliseconds(now().timeIntervalSince(since))))
    }

    private func add(_ entry: AppReportEntry) {
        guard !pending.contains(where: { $0.entryId == entry.entryId }) else { return }
        pending.append(entry)
        if pending.count > Self.queueLimit { pending.removeFirst(pending.count - Self.queueLimit) }
        save()
    }

    private func save() {
        try? store.write(Self.storeName, pending.isEmpty ? nil : try? Self.encoder.encode(pending))
    }

    private func payload(_ entries: [AppReportEntry]) -> JSONValue {
        .object([
            "platform": .string(device.platform),
            "appVersion": .string(device.appVersion),
            "appBuild": .string(device.appBuild),
            "osVersion": .string(device.osVersion),
            "entries": .array(entries.map { entry in
                .object([
                    "entryId": .string(entry.entryId),
                    "kind": .string(entry.kind.rawValue),
                    "occurredAt": .string(Self.timestamp(entry.occurredAt)),
                    "durationMs": entry.durationMs.map { .number(Double($0)) } ?? .null,
                ])
            }),
        ])
    }

    nonisolated static func milliseconds(_ seconds: TimeInterval) -> Int {
        max(0, Int((seconds * 1000).rounded()))
    }

    nonisolated static func timestamp(_ date: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        formatter.timeZone = TimeZone(identifier: "UTC")
        return formatter.string(from: date)
    }

    private static let encoder: JSONEncoder = {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .millisecondsSince1970
        return encoder
    }()

    private static let decoder: JSONDecoder = {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .millisecondsSince1970
        return decoder
    }()
}

#if canImport(MetricKit) && (os(iOS) || os(macOS))
public final class AppDiagnosticsSubscriber: NSObject, MXMetricManagerSubscriber, @unchecked Sendable {
    private let deliver: @MainActor @Sendable ([AppDiagnosticFinding]) -> Void

    public init(deliver: @escaping @MainActor @Sendable ([AppDiagnosticFinding]) -> Void) {
        self.deliver = deliver
        super.init()
    }

    public func start() {
        MXMetricManager.shared.add(self)
        let past = MXMetricManager.shared.pastDiagnosticPayloads
        if !past.isEmpty { hand(Self.findings(in: past)) }
    }

    public func didReceive(_ payloads: [MXDiagnosticPayload]) {
        hand(Self.findings(in: payloads))
    }

    private func hand(_ findings: [AppDiagnosticFinding]) {
        guard !findings.isEmpty else { return }
        let deliver = deliver
        Task { @MainActor in deliver(findings) }
    }

    static func findings(in payloads: [MXDiagnosticPayload]) -> [AppDiagnosticFinding] {
        payloads.flatMap { payload -> [AppDiagnosticFinding] in
            let crashes = (payload.crashDiagnostics ?? []).indices.map { ordinal in
                AppDiagnosticFinding(kind: .crash, periodStart: payload.timeStampBegin, periodEnd: payload.timeStampEnd, ordinal: ordinal, durationMs: nil)
            }
            let hangs = (payload.hangDiagnostics ?? []).enumerated().map { ordinal, hang in
                AppDiagnosticFinding(
                    kind: .hang,
                    periodStart: payload.timeStampBegin,
                    periodEnd: payload.timeStampEnd,
                    ordinal: ordinal,
                    durationMs: AppReporter.milliseconds(hang.hangDuration.converted(to: .seconds).value)
                )
            }
            return crashes + hangs
        }
    }
}
#endif
