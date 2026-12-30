import HimawariCore
import HimawariDesign
import SwiftUI

enum ServerStatusLevel: Equatable {
    case good
    case warning
    case bad
    case unchecked

    var color: Color {
        switch self {
        case .good: .green
        case .warning: .yellow
        case .bad: .red
        case .unchecked: .secondary
        }
    }
}

struct ServerStatusReport: Equatable {
    struct Summary: Equatable {
        let level: ServerStatusLevel
        let title: String
        let detail: String?

        var icon: IconName {
            switch level {
            case .good: .circleCheck
            case .warning, .unchecked: .alertTriangle
            case .bad: .alertCircle
            }
        }
    }

    struct Service: Equatable {
        let value: String
        let why: String?
    }

    struct Line: Equatable {
        let title: String
        let detail: String?
        let value: String
        let level: ServerStatusLevel?
        var opensMemoryBackground = false
    }

    static let warnBelowFreeShare = 0.10
    static let alarmBelowFreeShare = 0.05
    static let warnAboveProcessorPercent = 90.0

    static let stopsChats: Set<String> = ["model-provider"]
    static let redWhenUnavailable: Set<String> = ["model-provider", "memory-background"]
    static let memoryBackground = "memory-background"
    static let judgment = "judgment"

    static let serviceOrder = [
        "model-provider", "judgment", "memory-embedding", "memory-persistence", "memory-background", "sqlite",
        "schema", "payload-keyring", "identity-trust", "recovery", "authority",
    ]

    let summary: Summary
    let service: Service
    let services: [Line]
    let hardware: [Line]
    let deployment: [Line]

    init(_ status: ServerStatus, now: Date = Date()) {
        let dependencies = status.dependencies.sorted { Self.rank($0.name) < Self.rank($1.name) }
        var services: [Line] = []
        if let host = status.host, let started = Timestamp.parse(host.serviceStartedAt) {
            services.append(Line(
                title: M.statusPartName("service"),
                detail: nil,
                value: M.statusRunningFor(now.timeIntervalSince(started)),
                level: status.live ? .good : .bad))
        }
        services += dependencies.map { dependency in
            let level = Self.level(dependency)
            if dependency.name == Self.memoryBackground, let detail = status.memoryBackground {
                return Line(
                    title: M.statusPartName(dependency.name),
                    detail: M.memoryBackgroundRowDetail(detail, now: now),
                    value: M.memoryBackgroundValue(detail.state),
                    level: Self.level(memoryBackground: detail.state),
                    opensMemoryBackground: true)
            }
            return Line(
                title: Self.partName(dependency),
                detail: level == .good || level == .unchecked ? nil : Self.reason(dependency, now: now),
                value: M.statusLevelValue(level),
                level: level)
        }
        self.services = services

        var hardware: [Line] = []
        let processorBusy = (status.host?.cpuUsedPercent ?? 0) >= Self.warnAboveProcessorPercent
        if let host = status.host {
            hardware.append(Line(
                title: M.statusProcessor,
                detail: M.statusProcessorDetail(cores: host.cpuCores, load: host.loadAverage),
                value: M.statusPercent(host.cpuUsedPercent),
                level: processorBusy ? .warning : .good))
            hardware.append(Line(
                title: M.statusMemory,
                detail: nil,
                value: M.statusMemoryValue(used: host.memoryTotalBytes - host.memoryAvailableBytes, total: host.memoryTotalBytes),
                level: Self.level(free: host.memoryAvailableBytes, total: host.memoryTotalBytes)))
        }
        if let disk = status.disk {
            hardware.append(Line(
                title: M.statusDisk,
                detail: nil,
                value: M.statusDiskValue(available: disk.availableBytes, total: disk.totalBytes),
                level: Self.level(free: disk.availableBytes, total: disk.totalBytes)))
        }
        if let host = status.host {
            hardware.append(Line(title: M.statusUptime, detail: nil, value: M.statusDuration(TimeInterval(host.uptimeSeconds)), level: nil))
        }
        self.hardware = hardware

        if let deployment = status.deployment, let installed = deployment.installedAt.flatMap(Timestamp.parse) {
            self.deployment = [Line(title: M.statusDeployed, detail: deployment.name, value: M.statusMoment(installed, now: now), level: nil)]
        } else {
            self.deployment = []
        }

        let broken = dependencies.filter { Self.level($0) == .bad || Self.level($0) == .warning }
        let names = broken.map(Self.partName)
        let tight = hardware.filter { ($0.level == .warning || $0.level == .bad) && $0.title != M.statusProcessor }
        if !status.live || !status.ready {
            summary = Summary(level: .bad, title: M.statusOverallValue(status.status), detail: names.isEmpty ? nil : M.statusPartsDown(names))
        } else if broken.map(\.name) == [Self.memoryBackground],
                  let detail = status.memoryBackground,
                  let only = M.memoryBackgroundSummary(detail.state) {
            summary = Summary(level: Self.level(memoryBackground: detail.state), title: only.title, detail: only.detail)
        } else if !names.isEmpty {
            let stopping = broken.contains { Self.stopsChats.contains($0.name) }
            summary = Summary(
                level: broken.contains { Self.level($0) == .bad } ? .bad : .warning,
                title: M.statusPartsDown(names),
                detail: stopping ? M.statusChatsFailUntilBack : Self.onlyRecallPick(broken) ? M.statusRecallPickEffect : M.statusPartsDownDetail)
        } else if let short = tight.first {
            summary = Summary(level: short.level ?? .warning, title: M.statusHardwareTight(short.title), detail: nil)
        } else {
            summary = Summary(level: .good, title: M.statusAllNormal, detail: processorBusy ? M.statusProcessorBusy : nil)
        }

        let troubles = broken.count + tight.count
        if !status.live || !status.ready {
            service = Service(value: M.aboutServiceCannotAnswer, why: names.isEmpty ? M.statusOverallValue(status.status) : M.statusPartsDown(names))
        } else if let stopper = broken.first(where: { Self.stopsChats.contains($0.name) }) {
            service = Service(value: M.aboutServiceCannotAnswer, why: M.aboutServiceModelWhy(stopper.reasonCode))
        } else if troubles == 0 {
            service = Service(value: M.aboutServiceNormal, why: nil)
        } else if troubles == 1 {
            service = Service(value: M.aboutServiceWorks(except: 1), why: Self.onlyRecallPick(broken) ? M.aboutServiceRecallPickWhy(broken[0].reasonCode) : summary.title)
        } else {
            service = Service(value: M.aboutServiceWorks(except: troubles), why: M.statusPartsDown(names + tight.map(\.title)))
        }
    }

    static func partName(_ dependency: ServerStatus.Dependency) -> String {
        guard dependency.name == judgment, let affected = dependency.affected, affected.count == 1, let name = M.judgmentName(affected[0]) else {
            return M.statusPartName(dependency.name)
        }
        return name
    }

    static func onlyRecallPick(_ broken: [ServerStatus.Dependency]) -> Bool {
        broken.count == 1 && broken[0].name == judgment && broken[0].affected == ["recallPick"]
    }

    static func rank(_ name: String) -> Int {
        serviceOrder.firstIndex(of: name) ?? serviceOrder.count
    }

    static func level(_ dependency: ServerStatus.Dependency) -> ServerStatusLevel {
        if dependency.status == "healthy" { return .good }
        if dependency.reasonCode == "NOT_CHECKED" { return .unchecked }
        if dependency.status == "unavailable", redWhenUnavailable.contains(dependency.name) { return .bad }
        return dependency.required || stopsChats.contains(dependency.name) ? .bad : .warning
    }

    static func level(memoryBackground state: String) -> ServerStatusLevel {
        switch state {
        case "normal", "paused": .good
        case "not_running": .bad
        default: .warning
        }
    }

    static func reason(_ dependency: ServerStatus.Dependency, now: Date) -> String? {
        guard var reason = M.statusReason(dependency.reasonCode) else { return nil }
        let several = (dependency.affected ?? []).compactMap(M.judgmentName)
        if dependency.name == judgment, several.count > 1 { reason = M.statusReasonFor(several, reason) }
        guard let since = dependency.since.flatMap(Timestamp.parse) else { return reason }
        return M.statusReasonSince(reason, since: M.statusMoment(since, now: now), alerted: dependency.alertedAt != nil)
    }

    static func level(free: Int64, total: Int64) -> ServerStatusLevel {
        guard total > 0 else { return .unchecked }
        let share = Double(free) / Double(total)
        if share < alarmBelowFreeShare { return .bad }
        if share < warnBelowFreeShare { return .warning }
        return .good
    }
}

struct ServerStatusPage: View {
    let store: ServerStatusStore
    var opensMemoryBackground = false
    let back: () -> Void

    var body: some View {
        SettingsPage(title: M.serverStatusTitle) {
            switch store.phase {
            case .loading:
                LoadingState().fillsPage()
            case .failed(let failure):
                ContentUnavailableView {
                    Label(wholeTitle: M.statusFailureTitle(failure), systemImage: Self.failureSymbol(failure))
                } description: {
                    Text(M.statusFailureDetail(failure, since: store.unreachableSince, retrySeconds: ServerStatusStore.retryAfterFailureSeconds))
                        .foregroundStyle(Color.hmMuted)
                } actions: {
                    Button(M.tryAgain) { Task { await store.load() } }
                        .buttonStyle(.bordered)
                }
                .fillsPage()
                lastHealthy
            case .loaded(let status):
                loaded(status, report: ServerStatusReport(status))
            }
        }
        .refreshable { await store.load() }
        .task { await store.keepFresh() }
    }

    @ViewBuilder private func loaded(_ status: ServerStatus, report: ServerStatusReport) -> some View {
        Section {
            ServerStatusSummaryRow(summary: report.summary)
        } footer: {
            if let checked = Timestamp.parse(status.generatedAt) {
                Text(M.statusCheckedAt(checked, everySeconds: ServerStatusStore.refreshWhileReachableSeconds)).foregroundStyle(Color.hmMuted)
            }
        }
        Section {
            ForEach(report.services, id: \.title) { line in
                if line.opensMemoryBackground, opensMemoryBackground {
                    NavigationLink(value: HerPage.Page.memoryBackground) {
                        ServerStatusLineRow(line: line, ownElement: false)
                    }
                    .accessibilityIdentifier("server-status-memory-background")
                } else {
                    ServerStatusLineRow(line: line)
                }
            }
        } header: {
            Text(M.statusServicesHeader).foregroundStyle(Color.hmMuted)
        }
        if !report.hardware.isEmpty {
            Section {
                ForEach(report.hardware, id: \.title) { ServerStatusLineRow(line: $0) }
            } header: {
                Text(M.statusHardwareHeader).foregroundStyle(Color.hmMuted)
            } footer: {
                Text(M.statusHardwareFooter).foregroundStyle(Color.hmMuted)
            }
        }
        if !report.deployment.isEmpty {
            Section {
                ForEach(report.deployment, id: \.title) { ServerStatusLineRow(line: $0) }
            } header: {
                Text(M.statusDeploymentHeader).foregroundStyle(Color.hmMuted)
            }
        }
        if status.status != "healthy" { lastHealthy }
    }

    @ViewBuilder private var lastHealthy: some View {
        if let line = Self.lastHealthyLine(store.lastHealthyAt) {
            Section {
                ServerStatusLineRow(line: line)
            }
        }
    }

    static func failureSymbol(_ failure: ServerStatusStore.Failure) -> String {
        switch failure {
        case .offline: "wifi.slash"
        case .notResponding: "exclamationmark.icloud"
        case .refused: "lock.icloud"
        }
    }

    static func lastHealthyLine(_ date: Date?, now: Date = Date()) -> ServerStatusReport.Line? {
        guard let date else { return nil }
        return ServerStatusReport.Line(title: M.statusLastHealthy, detail: nil, value: M.statusMoment(date, now: now), level: nil)
    }
}

struct ServerStatusSummaryRow: View {
    let summary: ServerStatusReport.Summary

    var body: some View {
        HStack(spacing: 12) {
            RowIcon(summary.icon, statusColor: summary.level.color)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(summary.title).font(.headline)
                if let detail = summary.detail {
                    Text(detail).font(.subheadline).foregroundStyle(Color.hmMuted)
                }
            }
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }
}

struct ServerStatusLineRow: View {
    let line: ServerStatusReport.Line
    var ownElement = true

    var body: some View {
        if ownElement {
            content.accessibilityElement(children: .combine)
        } else {
            content
        }
    }

    private var content: some View {
        LabeledContent {
            HStack(spacing: 6) {
                if let level = line.level {
                    Icon(.point, size: DesignTokens.IconSize.chevron)
                        .foregroundStyle(level.color)
                        .accessibilityHidden(true)
                }
                Text(line.value).monospacedDigit().foregroundStyle(Color.hmMuted)
            }
        } label: {
            Text(line.title)
            if let detail = line.detail {
                Text(detail).foregroundStyle(Color.hmMuted)
            }
        }
    }
}
