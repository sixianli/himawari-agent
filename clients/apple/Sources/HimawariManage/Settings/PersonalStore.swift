import Foundation
import HimawariCore
import Observation

public struct OwnerPreferences: Decodable, Sendable, Equatable {
    public init(name: String?, locale: String? = nil, accent: String? = nil, theme: String? = nil, modelRef: String?, thinkingLevel: String?, revision: Int) {
        self.name = name
        self.locale = locale
        self.accent = accent
        self.theme = theme
        self.modelRef = modelRef
        self.thinkingLevel = thinkingLevel
        self.revision = revision
    }

    public let name: String?
    public let locale: String?
    public let accent: String?
    public let theme: String?
    public let modelRef: String?
    public let thinkingLevel: String?
    public let revision: Int
}

struct ModelChoice: Equatable {
    let modelRef: String
    let thinkingLevel: String?
}

@MainActor
@Observable
public final class PersonalStore {
    public enum Phase: Equatable {
        case loading
        case loaded
        case unavailable
    }

    public nonisolated static let nameLimit = 40

    public private(set) var phase: Phase = .loading
    public private(set) var preferences: OwnerPreferences?
    public private(set) var models: ChatModels?
    public private(set) var modelJobs: ModelJobs?

    public private(set) var rechecking: Set<String> = []

    private(set) var choosing: ModelChoice?

    @ObservationIgnored private let gateway: ManageGateway
    @ObservationIgnored private let loadModels: @Sendable () async -> ChatModels?
    @ObservationIgnored private let refreshModels: @Sendable () async -> ChatModels?
    @ObservationIgnored private let recheckModel: @Sendable (String) async -> ChatModels?
    @ObservationIgnored private var reads = LatestRead()
    @ObservationIgnored private var savingChoice = false
    @ObservationIgnored private let loadModelJobs: @Sendable () async -> ModelJobs?

    public init(
        gateway: ManageGateway,
        loadModels: @escaping @Sendable () async -> ChatModels?,
        refreshModels: (@Sendable () async -> ChatModels?)? = nil,
        recheckModel: (@Sendable (String) async -> ChatModels?)? = nil,
        loadModelJobs: @escaping @Sendable () async -> ModelJobs? = { nil }
    ) {
        self.gateway = gateway
        self.loadModels = loadModels
        self.refreshModels = refreshModels ?? loadModels
        self.recheckModel = recheckModel ?? { _ in await loadModels() }
        self.loadModelJobs = loadModelJobs
    }

    init(gateway: ManageGateway, preferences: OwnerPreferences, models: ChatModels?, modelJobs: ModelJobs? = nil) {
        self.gateway = gateway
        self.preferences = preferences
        self.models = models
        self.modelJobs = modelJobs
        phase = .loaded
        loadModels = { models }
        refreshModels = { models }
        recheckModel = { _ in models }
        loadModelJobs = { modelJobs }
    }

    public func refreshModelList() async {
        async let jobs = loadModelJobs()
        if let fresh = await refreshModels() { models = fresh }
        if let fresh = await jobs { modelJobs = fresh }
    }

    public func recheck(_ model: ChatModel) async {
        guard rechecking.insert(model.ref).inserted else { return }
        defer { rechecking.remove(model.ref) }
        if let fresh = await recheckModel(model.ref) { models = fresh }
    }

    public func load() async {
        let read = reads.start()
        async let listed = loadModels()
        async let jobs = loadModelJobs()
        do {
            let data = try await gateway.read(.v2, "owner.preferences.read")
            let fresh = try JSONDecoder().decode(Snapshot<OwnerPreferences>.self, from: data).payload
            if reads.accepts(read) {
                preferences = fresh
                phase = .loaded
            }
        } catch {
            if preferences == nil { phase = .unavailable }
        }
        if let fresh = await listed { models = fresh }
        if let fresh = await jobs { modelJobs = fresh }
    }

    public func modelJob(_ job: String) -> ModelJobs.Job? {
        modelJobs?.jobs.first { $0.job == job }
    }

    public var chatModelName: String? {
        guard let chosen = chosenModel else { return nil }
        return chosen.automatic == true ? modelJobs?.automatic.name : chosen.name
    }

    public var name: String? {
        preferences?.name.flatMap { $0.isEmpty ? nil : $0 }
    }

    public var canChooseModel: Bool {
        guard preferences != nil, let models, !models.options.isEmpty else { return false }
        return models.options.count > 1 || chosenModel?.canSetThinking == true
    }

    public func model(_ ref: String) -> ChatModel? {
        models?.options.first { $0.ref == ref }
    }

    public var chosenModel: ChatModel? {
        guard let models else { return nil }
        return models.options.first { $0.ref == preferences?.modelRef }
            ?? models.options.first { $0.ref == models.defaultRef }
    }

    var savedChoice: ModelChoice {
        let model = chosenModel
        let level = model?.ref == preferences?.modelRef ? preferences?.thinkingLevel : nil
        return ModelChoice(modelRef: model?.ref ?? "", thinkingLevel: model?.closestThinkingLevel(to: level))
    }

    var choice: ModelChoice { choosing ?? savedChoice }

    func choose(_ model: ChatModel) async throws {
        try await save(ModelChoice(modelRef: model.ref, thinkingLevel: model.closestThinkingLevel(to: choice.thinkingLevel)))
    }

    func chooseThinkingLevel(_ level: String?) async throws {
        try await save(ModelChoice(modelRef: choice.modelRef, thinkingLevel: level))
    }

    private func save(_ wanted: ModelChoice) async throws {
        choosing = wanted
        guard !savingChoice else { return }
        savingChoice = true
        defer {
            savingChoice = false
            choosing = nil
        }
        while let next = choosing, next != savedChoice || preferences?.modelRef == nil {
            try await save(reason: M.modelRow) { fields in
                fields["modelRef"] = .string(next.modelRef)
                fields["thinkingLevel"] = next.thinkingLevel.map(JSONValue.string) ?? .null
            }
            if choosing == next { return }
        }
    }

    public static func cleanName(_ text: String) -> String? {
        let trimmed = String(text.trimmingCharacters(in: .whitespacesAndNewlines).prefix(nameLimit))
        return trimmed.isEmpty ? nil : trimmed
    }

    static func nameDraft(_ draft: String, saved: String?, fresh: String?) -> String {
        cleanName(draft) == saved ? fresh ?? "" : draft
    }

    public func setName(_ text: String, reason: String) async throws {
        try await save(reason: reason) { fields in
            fields["name"] = Self.cleanName(text).map(JSONValue.string) ?? .null
        }
    }

    private func save(reason: String, change: (inout [String: JSONValue]) -> Void) async throws {
        guard let current = preferences else { return }
        func value(_ text: String?) -> JSONValue { text.map(JSONValue.string) ?? .null }
        var fields: [String: JSONValue] = [
            "name": value(current.name),
            "locale": value(current.locale),
            "accent": value(current.accent),
            "theme": value(current.theme),
            "modelRef": value(current.modelRef),
            "thinkingLevel": value(current.thinkingLevel),
            "expectedRevision": .number(Double(current.revision)),
        ]
        change(&fields)
        do {
            _ = try await gateway.command(
                .v2,
                "owner.preferences.set",
                payload: .object(fields),
                options: ManageCommandOptions(risk: "medium", confirmReason: reason)
            )
            await load()
        } catch {
            await load()
            throw error
        }
    }
}
