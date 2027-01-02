import Foundation
import HimawariCore
import HimawariDesign

enum ConnectTarget: Equatable {
    case app(String)
    case gmail(sends: Bool)

    private static let appPrefix = "app:"

    init?(access: String) {
        switch access {
        case "mail:gmail": self = .gmail(sends: false)
        case "mail:gmail.send": self = .gmail(sends: true)
        case _ where access.hasPrefix(Self.appPrefix): self = .app(String(access.dropFirst(Self.appPrefix.count)))
        default: return nil
        }
    }

    var connection: String {
        switch self {
        case .app(let name): name
        case .gmail: GmailStore.source
        }
    }

    func isGiven(by connection: AppConnection?) -> Bool {
        guard let connection, connection.status == "connected" else { return false }
        if case .gmail(sends: true) = self { return connection.access?.sends == true }
        return true
    }
}

@MainActor
struct AccessSignIns {
    typealias SignIn = @MainActor (URL, String) async throws -> URL?

    let connections: ConnectionsStore
    let gmail: GmailStore?

    func title(of target: ConnectTarget) -> String? {
        connections.connection(named: target.connection)?.title
    }

    func isGiven(_ target: ConnectTarget) -> Bool {
        target.isGiven(by: connections.connection(named: target.connection))
    }

    func connect(_ target: ConnectTarget, signIn: SignIn) async -> ConnectionOutcome {
        switch target {
        case .app(let name):
            return await connections.connect(name, signIn: signIn)
        case .gmail:
            guard let gmail else { return .failed }
            let outcome = await gmail.connect(signIn: signIn)
            await connections.load()
            return outcome
        }
    }
}

extension DeviceActionsModel {
    func connectTarget(_ approval: PendingApproval) -> ConnectTarget? {
        approval.display?.accessAsk.flatMap { ConnectTarget(access: $0.access) }
    }

    var cards: [PendingApproval] {
        var newest: [String: PendingApproval] = [:]
        for approval in pending where connectTarget(approval) != nil {
            guard let access = approval.display?.accessAsk?.access else { continue }
            if let other = newest[access], other.requestedAt >= approval.requestedAt { continue }
            newest[access] = approval
        }
        return pending.filter { approval in
            guard connectTarget(approval) != nil, let access = approval.display?.accessAsk?.access else { return true }
            return newest[access]?.id == approval.id
        }
    }

    private func sameAsk(as approval: PendingApproval) -> [PendingApproval] {
        guard let target = connectTarget(approval) else { return [approval] }
        return pending.filter { connectTarget($0) == target }
    }

    func signIn(for approval: PendingApproval, using signIn: AccessSignIns.SignIn) async -> AppClientRequest? {
        guard let target = connectTarget(approval), let signIns = access.signIns, !access.asking.contains(approval.id) else { return nil }
        let asking = Set(sameAsk(as: approval).map(\.id))
        access.asking.formUnion(asking)
        defer { access.asking.subtract(asking) }
        if signIns.connections.phase != .loaded { await signIns.connections.load() }
        let title = signIns.title(of: target) ?? approval.title
        switch await signIns.connect(target, signIn: signIn) {
        case .connected:
            guard signIns.isGiven(target) else {
                note(L.format("access.notEnough", title), on: approval)
                return nil
            }
            await settleSignedIn(target)
        case .denied:
            await settleSame(as: approval, .notConnected, name: title)
        case .cancelled:
            break
        case .clientRequired(let redirectUri, let setup?):
            return AppClientRequest(name: target.connection, redirectUri: redirectUri, setup: setup)
        case .clientRequired:
            note(M.connectionClientRequired(title), on: approval)
        case let problem:
            note(M.connectionProblemDetail(problem, title) ?? M.connectionFailed(title), on: approval)
        }
        return nil
    }

    func drop(_ approval: PendingApproval) async {
        for same in sameAsk(as: approval) { await respond(same, approved: false) }
    }

    func settleSignedIn(_ target: ConnectTarget) async {
        guard let signIns = access.signIns, signIns.isGiven(target), let title = signIns.title(of: target),
              let approval = pending.first(where: { connectTarget($0) == target }) else { return }
        await settleSame(as: approval, .connected, name: title)
    }

    func settleConnectedElsewhere() async {
        let waiting = pending.filter { connectTarget($0) != nil && !access.asking.contains($0.id) && !busy.contains($0.id) }
        guard !waiting.isEmpty, let signIns = access.signIns else { return }
        await signIns.connections.load()
        for approval in waiting {
            guard let target = connectTarget(approval), signIns.isGiven(target), access.mayTry(approval.id) else { continue }
            await settle(approval, .connected, name: signIns.title(of: target) ?? approval.title)
        }
    }

    private func settleSame(as approval: PendingApproval, _ outcome: AccessLine.Outcome, name: String) async {
        for same in sameAsk(as: approval) { await settle(same, outcome, name: name) }
    }
}
