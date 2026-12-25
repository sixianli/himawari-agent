import Foundation
import HimawariCore
import Observation

@MainActor
@Observable
public final class SkillsStore {
    public enum Phase: Equatable {
        case loading
        case loaded
        case unsupported
        case failed
    }

    public private(set) var phase: Phase = .loading
    public private(set) var skills: [OwnerSkill] = []
    public private(set) var details: [String: OwnerSkillDetail] = [:]
    public private(set) var failedDetails: Set<String> = []
    public private(set) var working: Set<String> = []

    @ObservationIgnored private let read: () async throws -> SkillsSnapshot
    @ObservationIgnored private let readDetail: (String) async throws -> OwnerSkillDetail
    @ObservationIgnored private let readDiff: (String, Int) async throws -> OwnerSkillDiff
    @ObservationIgnored private let readTrial: (String) async throws -> OwnerSkillTrialWork
    @ObservationIgnored private let readArchive: (String, OwnerSkillArchive.Format) async throws -> OwnerSkillArchive
    @ObservationIgnored private let send: (String, OwnerSkill.Action, Int?, String) async throws -> Void

    public init(gateway: ManageGateway) {
        read = {
            try await gateway.read(.v2, "skills.read", decode: SkillsSnapshot.decode)
        }
        readDetail = { name in
            try await gateway.read(.v2, "skills.detail.read", payload: ["name": .string(name)], decode: OwnerSkillDetail.decode)
        }
        readDiff = { name, version in
            try await gateway.read(.v2, "skills.diff.read", payload: ["name": .string(name), "version": .number(Double(version))], decode: OwnerSkillDiff.decode)
        }
        readTrial = { name in
            try await gateway.read(.v2, "skills.trial.read", payload: ["name": .string(name)], decode: OwnerSkillTrialWork.decode)
        }
        readArchive = { name, format in
            try await gateway.read(.v2, "skills.export.read", payload: ["name": .string(name), "format": .string(format.rawValue)], decode: OwnerSkillArchive.decode)
        }
        send = { name, action, version, reason in
            _ = try await gateway.command(
                .v2,
                "skills.change",
                payload: [
                    "name": .string(name),
                    "action": .string(action.rawValue),
                    "version": version.map { JSONValue.number(Double($0)) } ?? .null,
                ],
                options: ManageCommandOptions(confirmReason: reason)
            )
        }
    }

    init(shelf: SkillShelf?, failing: Bool = false) {
        read = {
            guard let shelf else { throw ManageGatewayError.unknownType(.v2, "skills.read") }
            return SkillsSnapshot(skills: shelf.skills)
        }
        readDetail = { name in
            guard let detail = shelf?.details[name] else { throw ManageGatewayError.malformedResponse }
            return detail
        }
        readDiff = { name, version in
            guard let diff = shelf?.diffs.first(where: { $0.name == name && $0.version == version }) else { throw ManageGatewayError.malformedResponse }
            return diff
        }
        readTrial = { name in
            guard let work = shelf?.trials.first(where: { $0.name == name }) else { throw ManageGatewayError.malformedResponse }
            return work
        }
        readArchive = { name, _ in
            guard shelf?.details[name] != nil else { throw ManageGatewayError.malformedResponse }
            return OwnerSkillArchive(fileName: "\(name).zip", data: Data())
        }
        send = { name, action, version, _ in
            if failing { throw ManageGatewayError.rejected(status: 409, code: nil) }
            shelf?.change(name, action, version: version)
        }
        if let shelf {
            skills = shelf.skills
            phase = .loaded
        } else {
            phase = .unsupported
        }
    }

    public var own: [OwnerSkill] { skills.filter { $0.origin == .owner } }
    public var bundled: [OwnerSkill] { skills.filter { $0.origin == .bundled } }

    public func skill(_ name: String) -> OwnerSkill? { skills.first { $0.name == name } }

    public func load() async {
        do {
            skills = try await read().skills
            phase = .loaded
        } catch let error as ManageGatewayError where TimersStore.isUnsupported(error) {
            phase = .unsupported
        } catch {
            if phase != .loaded { phase = .failed }
        }
    }

    public func loadDetail(_ name: String) async {
        do {
            details[name] = try await readDetail(name)
            failedDetails.remove(name)
        } catch {
            if details[name] == nil { failedDetails.insert(name) }
        }
        if skill(name) == nil { await load() }
    }

    public func diff(_ name: String, version: Int) async throws -> OwnerSkillDiff {
        try await readDiff(name, version)
    }

    public func trial(_ name: String) async throws -> OwnerSkillTrialWork {
        try await readTrial(name)
    }

    public func export(_ name: String, as format: OwnerSkillArchive.Format) async -> URL? {
        guard !working.contains(name) else { return nil }
        working.insert(name)
        defer { working.remove(name) }
        return try? await readArchive(name, format).write()
    }

    public func change(_ name: String, _ action: OwnerSkill.Action, version: Int? = nil, reason: String) async -> Bool {
        guard !working.contains(name) else { return true }
        working.insert(name)
        defer { working.remove(name) }
        do {
            try await send(name, action, version, reason)
        } catch {
            return false
        }
        await load()
        if action == .delete, skill(name) == nil {
            details[name] = nil
        } else {
            await loadDetail(name)
        }
        return true
    }
}
