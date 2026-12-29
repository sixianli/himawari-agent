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
    public var callStack: String?
    public var appVersion: String?
    public var appBuild: String?
}

public enum AppScrollSource: String, Codable, Sendable {
    case metrickit
    case app
}

public struct AppScrollEntry: Codable, Equatable, Sendable {
    public let entryId: String
    public let source: AppScrollSource
    public let screen: String?
    public let periodStart: Date
    public let periodEnd: Date
    public let scrollMs: Int?
    public let hitchMs: Int?
    public let hitchRatioMsPerS: Double
    public let appVersion: String
    public let appBuild: String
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
    public var callStack: String?
    public var appVersion: String?
    public var appBuild: String?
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
    static let scrollStoreName = "app-scrolls.json"
    static let batchLimit = 100
    static let diagnosticBatchLimit = 10
    nonisolated static let callStackLimit = 65536
    static let queueLimit = 1000

    private let gateway: ManageGateway
    private let store: LocalStore
    private let device: AppReportDevice
    private let now: () -> Date
    private let uptime: () -> TimeInterval
    private let makeIdentifier: () -> String
    private var pending: [AppReportEntry]
    private var scrolls: [AppScrollEntry]
    private var onScreen: Bool
    private var offlineNotice = false
    private var offlineSince: Date?
    private var flushing: Task<Void, Never>?

    public convenience init(api: DeviceAPI, confirmKey: DeviceKeySigner, store: LocalStore, onScreen: Bool) {
        self.init(
            gateway: ManageGateway(transport: SignedDeviceTransport(http: api.http, confirmKey: confirmKey)),
            store: store,
            device: .current,
            now: { Date() },
            uptime: { ProcessInfo.processInfo.systemUptime },
            makeIdentifier: { UUID().uuidString.lowercased() },
            onScreen: onScreen
        )
    }

    init(
        gateway: ManageGateway,
        store: LocalStore,
        device: AppReportDevice,
        now: @escaping () -> Date,
        uptime: @escaping () -> TimeInterval,
        makeIdentifier: @escaping () -> String,
        onScreen: Bool = true
    ) {
        self.gateway = gateway
        self.store = store
        self.device = device
        self.now = now
        self.uptime = uptime
        self.makeIdentifier = makeIdentifier
        self.onScreen = onScreen
        pending = store.read(Self.storeName).flatMap { try? Self.decoder.decode([AppReportEntry].self, from: $0) } ?? []
        scrolls = store.read(Self.scrollStoreName).flatMap { try? Self.decoder.decode([AppScrollEntry].self, from: $0) } ?? []
    }

    public var queued: [AppReportEntry] { pending }

    public var queuedScrolls: [AppScrollEntry] { scrolls }

    public func scrolled(_ samples: [ScrollHitchSample]) {
        let measured = samples.map { sample in
            AppScrollEntry(
                entryId: "scroll-\(makeIdentifier())",
                source: .app,
                screen: sample.screen,
                periodStart: sample.periodStart,
                periodEnd: sample.periodEnd,
                scrollMs: sample.scrollMs,
                hitchMs: sample.hitchMs,
                hitchRatioMsPerS: sample.hitchRatioMsPerS,
                appVersion: device.appVersion,
                appBuild: device.appBuild
            )
        }
        addScrolls(measured)
    }

    public func measuredScrolling(_ entries: [AppScrollEntry]) {
        addScrolls(entries)
    }

    public func connectionChanged(online: Bool, offlineShown: Bool) {
        offlineNotice = offlineShown && !online
        startOffline()
        guard online else { return }
        endOffline()
        if let started = AppLaunchClock.take() {
            add(AppReportEntry(entryId: "launch-\(makeIdentifier())", kind: .launchToUsable, occurredAt: now(), durationMs: Self.milliseconds(uptime() - started)))
        }
        Task { await flush() }
    }

    public func movedToBackground() {
        AppLaunchClock.abandon()
        screenChanged(onScreen: false)
    }

    public func screenChanged(onScreen: Bool) {
        self.onScreen = onScreen
        if onScreen { startOffline() } else { endOffline() }
    }

    public func diagnosed(_ findings: [AppDiagnosticFinding]) {
        for finding in findings {
            let start = Int(finding.periodStart.timeIntervalSince1970)
            let end = Int(finding.periodEnd.timeIntervalSince1970)
            add(AppReportEntry(
                entryId: "\(finding.kind.rawValue)-\(start)-\(end)-\(finding.ordinal)",
                kind: finding.kind,
                occurredAt: finding.periodEnd,
                durationMs: finding.durationMs,
                callStack: finding.callStack,
                appVersion: finding.appVersion,
                appBuild: finding.appBuild
            ))
        }
        Task { await flush() }
    }

    public func flush() async {
        if let running = flushing {
            await running.value
            return
        }
        guard !pending.isEmpty || !scrolls.isEmpty else { return }
        let sending = Task {
            await send()
            flushing = nil
        }
        flushing = sending
        await sending.value
    }

    private func send() async {
        await flushScrolls()
        while let first = pending.first {
            let withStack = first.callStack != nil
            let matching = pending.filter {
                ($0.callStack != nil) == withStack && $0.appVersion == first.appVersion && $0.appBuild == first.appBuild
            }
            let batch = Array(matching.prefix(withStack ? Self.diagnosticBatchLimit : Self.batchLimit))
            let type = withStack ? "app.diagnostic.submit" : "app.report.submit"
            let key = withStack ? "app-diagnostic-\(first.entryId)" : "app-report-\(first.entryId)"
            do {
                _ = try await gateway.command(
                    .v2,
                    type,
                    payload: payload(batch),
                    options: ManageCommandOptions(confirmReason: "", idempotencyKey: key)
                )
            } catch {
                return
            }
            let sent = Set(batch.map(\.entryId))
            pending.removeAll { sent.contains($0.entryId) }
            save()
        }
    }

    private func flushScrolls() async {
        while let first = scrolls.first {
            let batch = Array(scrolls.filter { $0.appVersion == first.appVersion && $0.appBuild == first.appBuild }.prefix(Self.batchLimit))
            do {
                _ = try await gateway.command(
                    .v2,
                    "app.scroll.submit",
                    payload: scrollPayload(batch, appVersion: first.appVersion, appBuild: first.appBuild),
                    options: ManageCommandOptions(confirmReason: "", idempotencyKey: "app-scroll-\(first.entryId)")
                )
            } catch {
                return
            }
            let sent = Set(batch.map(\.entryId))
            scrolls.removeAll { sent.contains($0.entryId) }
            saveScrolls()
        }
    }

    private func addScrolls(_ entries: [AppScrollEntry]) {
        let known = Set(scrolls.map(\.entryId))
        let fresh = entries.filter { !known.contains($0.entryId) }
        guard !fresh.isEmpty else { return }
        scrolls.append(contentsOf: fresh)
        if scrolls.count > Self.queueLimit { scrolls.removeFirst(scrolls.count - Self.queueLimit) }
        saveScrolls()
        Task { await flush() }
    }

    private func saveScrolls() {
        try? store.write(Self.scrollStoreName, scrolls.isEmpty ? nil : try? Self.encoder.encode(scrolls))
    }

    private func scrollPayload(_ entries: [AppScrollEntry], appVersion: String, appBuild: String) -> JSONValue {
        .object([
            "platform": .string(device.platform),
            "appVersion": .string(appVersion),
            "appBuild": .string(appBuild),
            "osVersion": .string(device.osVersion),
            "entries": .array(entries.map { entry in
                .object([
                    "entryId": .string(entry.entryId),
                    "source": .string(entry.source.rawValue),
                    "screen": entry.screen.map { .string($0) } ?? .null,
                    "periodStart": .string(Self.timestamp(entry.periodStart)),
                    "periodEnd": .string(Self.timestamp(entry.periodEnd)),
                    "scrollMs": entry.scrollMs.map { .number(Double($0)) } ?? .null,
                    "hitchMs": entry.hitchMs.map { .number(Double($0)) } ?? .null,
                    "hitchRatioMsPerS": .number(entry.hitchRatioMsPerS),
                ])
            }),
        ])
    }

    private func startOffline() {
        guard onScreen, offlineNotice, offlineSince == nil else { return }
        offlineSince = now()
    }

    private func endOffline() {
        guard let since = offlineSince else { return }
        offlineSince = nil
        add(AppReportEntry(entryId: "offline-\(makeIdentifier())", kind: .serverUnreachable, occurredAt: since, durationMs: Self.milliseconds(now().timeIntervalSince(since))))
    }

    private func add(_ entry: AppReportEntry) {
        if let index = pending.firstIndex(where: { $0.entryId == entry.entryId }) {
            guard pending[index].callStack == nil, entry.callStack != nil else { return }
            pending[index].callStack = entry.callStack
            save()
            return
        }
        var entry = entry
        if entry.appBuild == nil {
            entry.appVersion = device.appVersion
            entry.appBuild = device.appBuild
        }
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
            "appVersion": .string(entries.first?.appVersion ?? device.appVersion),
            "appBuild": .string(entries.first?.appBuild ?? device.appBuild),
            "osVersion": .string(device.osVersion),
            "entries": .array(entries.map { entry in
                Self.reportEntry(entry)
            }),
        ])
    }

    nonisolated static func reportEntry(_ entry: AppReportEntry) -> JSONValue {
        var fields: [String: JSONValue] = [
            "entryId": .string(entry.entryId),
            "kind": .string(entry.kind.rawValue),
            "occurredAt": .string(timestamp(entry.occurredAt)),
            "durationMs": entry.durationMs.map { .number(Double($0)) } ?? .null,
        ]
        if let callStack = entry.callStack { fields["callStack"] = .string(callStack) }
        return .object(fields)
    }

    nonisolated static func blamedStack(_ tree: Data) -> String? {
        guard let parsed = (try? JSONSerialization.jsonObject(with: tree)) as? [String: Any] else { return nil }
        var root = (parsed["callStackTree"] as? [String: Any]) ?? parsed
        guard let threads = root["callStacks"] as? [[String: Any]], !threads.isEmpty else { return nil }
        let blamed = threads.filter { ($0["threadAttributed"] as? Bool) == true }
        root["callStacks"] = blamed.isEmpty ? [threads[0]] : blamed
        guard let data = try? JSONSerialization.data(withJSONObject: root, options: [.sortedKeys]),
              let text = String(data: data, encoding: .utf8),
              text.utf16.count <= callStackLimit
        else { return nil }
        return text
    }

    nonisolated static func millisecondsPerSecond(_ value: Double, unit: String) -> Double? {
        let words = unit.lowercased().split(whereSeparator: { !$0.isLetter }).map(String.init)
        return words == ["ms", "per", "s"] || words == ["ms", "s"] ? value : nil
    }

    nonisolated static func scrollEntry(
        periodStart: Date,
        periodEnd: Date,
        hitchRatioMsPerS: Double,
        appVersion: String,
        appBuild: String
    ) -> AppScrollEntry? {
        guard hitchRatioMsPerS.isFinite, hitchRatioMsPerS >= 0, periodEnd >= periodStart else { return nil }
        let start = Int(periodStart.timeIntervalSince1970)
        let end = Int(periodEnd.timeIntervalSince1970)
        return AppScrollEntry(
            entryId: "metrickit-\(start)-\(end)",
            source: .metrickit,
            screen: nil,
            periodStart: periodStart,
            periodEnd: periodEnd,
            scrollMs: nil,
            hitchMs: nil,
            hitchRatioMsPerS: min(1000, (hitchRatioMsPerS * 10).rounded() / 10),
            appVersion: String(appVersion.prefix(40)),
            appBuild: String(appBuild.prefix(40))
        )
    }

    nonisolated static func scrollEntry(
        signpost: ScrollSignpost,
        periodStart: Date,
        periodEnd: Date,
        hitchRatioMsPerS: Double,
        durations: [ScrollDurationBucket]
    ) -> AppScrollEntry? {
        guard hitchRatioMsPerS.isFinite, hitchRatioMsPerS >= 0, periodEnd >= periodStart else { return nil }
        let start = Int(periodStart.timeIntervalSince1970)
        let end = Int(periodEnd.timeIntervalSince1970)
        return AppScrollEntry(
            entryId: "metrickit-\(start)-\(end)-\(signpost.appBuild)-\(signpost.screen)",
            source: .metrickit,
            screen: signpost.screen,
            periodStart: periodStart,
            periodEnd: periodEnd,
            scrollMs: ScrollDurationBucket.totalMs(durations),
            hitchMs: nil,
            hitchRatioMsPerS: min(1000, (hitchRatioMsPerS * 10).rounded() / 10),
            appVersion: String(signpost.appVersion.prefix(40)),
            appBuild: String(signpost.appBuild.prefix(40))
        )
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
    private let scrolled: @MainActor @Sendable ([AppScrollEntry]) -> Void

    public init(
        deliver: @escaping @MainActor @Sendable ([AppDiagnosticFinding]) -> Void,
        scrolled: @escaping @MainActor @Sendable ([AppScrollEntry]) -> Void
    ) {
        self.deliver = deliver
        self.scrolled = scrolled
        super.init()
    }

    public func start() {
        MXMetricManager.shared.add(self)
        let past = MXMetricManager.shared.pastDiagnosticPayloads
        if !past.isEmpty { hand(Self.findings(in: past)) }
        let pastMetrics = MXMetricManager.shared.pastPayloads
        if !pastMetrics.isEmpty { handScrolling(Self.scrolling(in: pastMetrics)) }
    }

    public func didReceive(_ payloads: [MXDiagnosticPayload]) {
        hand(Self.findings(in: payloads))
    }

    public func didReceive(_ payloads: [MXMetricPayload]) {
        handScrolling(Self.scrolling(in: payloads))
    }

    private func handScrolling(_ entries: [AppScrollEntry]) {
        guard !entries.isEmpty else { return }
        let scrolled = scrolled
        Task { @MainActor in scrolled(entries) }
    }

    static func scrolling(in payloads: [MXMetricPayload]) -> [AppScrollEntry] {
        payloads.flatMap { payload in
            [wholeApp(payload)].compactMap(\.self) + (payload.signpostMetrics ?? []).compactMap { page($0, in: payload) }
        }
    }

    private static func wholeApp(_ payload: MXMetricPayload) -> AppScrollEntry? {
        guard let measured = payload.animationMetrics?.scrollHitchTimeRatio,
              let ratio = AppReporter.millisecondsPerSecond(measured.value, unit: measured.unit.symbol),
              let build = payload.metaData?.applicationBuildVersion
        else { return nil }
        return AppReporter.scrollEntry(
            periodStart: payload.timeStampBegin,
            periodEnd: payload.timeStampEnd,
            hitchRatioMsPerS: ratio,
            appVersion: payload.latestApplicationVersion,
            appBuild: build
        )
    }

    private static func page(_ metric: MXSignpostMetric, in payload: MXMetricPayload) -> AppScrollEntry? {
        guard let signpost = ScrollSignpost(category: metric.signpostCategory),
              let interval = metric.signpostIntervalData,
              let measured = interval.cumulativeHitchTimeRatio,
              let ratio = AppReporter.millisecondsPerSecond(measured.value, unit: measured.unit.symbol)
        else { return nil }
        let buckets = interval.histogrammedSignpostDuration.bucketEnumerator.allObjects.compactMap { $0 as? MXHistogramBucket<UnitDuration> }
        return AppReporter.scrollEntry(
            signpost: signpost,
            periodStart: payload.timeStampBegin,
            periodEnd: payload.timeStampEnd,
            hitchRatioMsPerS: ratio,
            durations: buckets.map { bucket in
                ScrollDurationBucket(
                    shortestMs: bucket.bucketStart.converted(to: .milliseconds).value,
                    longestMs: bucket.bucketEnd.converted(to: .milliseconds).value,
                    count: bucket.bucketCount
                )
            }
        )
    }

    private func hand(_ findings: [AppDiagnosticFinding]) {
        guard !findings.isEmpty else { return }
        let deliver = deliver
        Task { @MainActor in deliver(findings) }
    }

    static func findings(in payloads: [MXDiagnosticPayload]) -> [AppDiagnosticFinding] {
        payloads.flatMap { payload -> [AppDiagnosticFinding] in
            let crashes = (payload.crashDiagnostics ?? []).enumerated().map { ordinal, crash in
                AppDiagnosticFinding(
                    kind: .crash,
                    periodStart: payload.timeStampBegin,
                    periodEnd: payload.timeStampEnd,
                    ordinal: ordinal,
                    durationMs: nil,
                    callStack: AppReporter.blamedStack(crash.callStackTree.jsonRepresentation()),
                    appVersion: String(crash.applicationVersion.prefix(40)),
                    appBuild: String(crash.metaData.applicationBuildVersion.prefix(40))
                )
            }
            let hangs = (payload.hangDiagnostics ?? []).enumerated().map { ordinal, hang in
                AppDiagnosticFinding(
                    kind: .hang,
                    periodStart: payload.timeStampBegin,
                    periodEnd: payload.timeStampEnd,
                    ordinal: ordinal,
                    durationMs: AppReporter.milliseconds(hang.hangDuration.converted(to: .seconds).value),
                    callStack: AppReporter.blamedStack(hang.callStackTree.jsonRepresentation()),
                    appVersion: String(hang.applicationVersion.prefix(40)),
                    appBuild: String(hang.metaData.applicationBuildVersion.prefix(40))
                )
            }
            return crashes + hangs
        }
    }
}
#endif
