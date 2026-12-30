import Foundation

public enum ClientGateway: String, Sendable, CaseIterable {
    case v1 = "v1"
    case v2 = "v2"
    case threadV3 = "thread-v3"
}

public enum ClientRequestKind: String, Sendable {
    case query
    case command
}

public enum ClientCapabilityTier: String, Sendable {
    case read
    case routine
    case tighten
    case change
    case notOnPhone = "not_on_phone"
}

public struct ClientCapability: Sendable, Hashable {
    public let gateway: ClientGateway
    public let type: String
    public let kind: ClientRequestKind
    public let tier: ClientCapabilityTier
    public let tightenPayload: [String: [JSONValue]]?
    public let tightenOpenKeys: [String]

    public func requiredTier(payload: JSONValue) -> ClientCapabilityTier {
        guard
            let tightenPayload,
            Set(tightenOpenKeys).isSubset(of: payload.keys),
            case let .object(fields) = payload
        else { return tier }
        let fixed = fields.filter { !tightenOpenKeys.contains($0.key) }
        let tightens = fixed.count == tightenPayload.count
            && fixed.allSatisfy { tightenPayload[$0.key]?.contains($0.value) == true }
        return tightens ? .tighten : tier
    }
}

public enum NativePage: String, Sendable, CaseIterable {
    case chat = "chat"
    case memory = "memory"
    case memoryReflection = "memory.reflection"
    case settingsAuthorizations = "settings.authorizations"
    case settingsDevices = "settings.devices"
}

public enum ClientCapabilities {
    public static let all: [ClientCapability] = [
        ClientCapability(gateway: .v1, type: "trigger.admit", kind: .command, tier: .notOnPhone, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v1, type: "thread.create", kind: .command, tier: .notOnPhone, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v1, type: "thread.close", kind: .command, tier: .notOnPhone, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v1, type: "run.cancel", kind: .command, tier: .notOnPhone, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v1, type: "approval.respond", kind: .command, tier: .notOnPhone, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v1, type: "thread.get_snapshot", kind: .query, tier: .notOnPhone, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v1, type: "run.get_snapshot", kind: .query, tier: .notOnPhone, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v1, type: "trace.query", kind: .query, tier: .notOnPhone, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "thread.message.submit", kind: .command, tier: .notOnPhone, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "approval.respond", kind: .command, tier: .tighten, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "approval.allowance.set", kind: .command, tier: .change, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "approval.allowance.days.set", kind: .command, tier: .change, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "approval.allowance.revoke", kind: .command, tier: .tighten, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "search.authorization.set", kind: .command, tier: .change, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "search.authorization.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "push.kind.set", kind: .command, tier: .change, tightenPayload: ["enabled": [.bool(false)]], tightenOpenKeys: ["kind"]),
        ClientCapability(gateway: .v2, type: "push.status.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "proactive.overview.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "proactive.settings.set", kind: .command, tier: .tighten, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "proactive.pause", kind: .command, tier: .tighten, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "proactive.insight.respond", kind: .command, tier: .tighten, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "proactive.review.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "proactive.review.checkup", kind: .command, tier: .tighten, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "proactive.source.manage", kind: .command, tier: .change, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "proactive.account.disconnect", kind: .command, tier: .change, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "proactive.account.set_default", kind: .command, tier: .change, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "proactive.sources.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "proactive.source.settings.set", kind: .command, tier: .tighten, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "proactive.source.switch_off", kind: .command, tier: .tighten, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "owner.preferences.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "owner.preferences.set", kind: .command, tier: .tighten, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "quiet_hours.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "quiet_hours.set", kind: .command, tier: .tighten, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "perception.status.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "perception.day.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "perception.episode.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "perception.usage.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "perception.health.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "perception.places.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "perception.place_days.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "perception.place.name", kind: .command, tier: .routine, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "perception.settings.change", kind: .command, tier: .change, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "perception.deletion.plan", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "perception.deletion.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "perception.records.delete", kind: .command, tier: .change, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "timers.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "timers.change", kind: .command, tier: .routine, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "mailbox.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "mailbox.mails.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "mailbox.mail.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "mailbox.change", kind: .command, tier: .routine, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "mailbox.signature.change", kind: .command, tier: .routine, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "mailbox.address.change", kind: .command, tier: .routine, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "phone.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "phone.calls.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "phone.call.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "phone.card.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "phone.change", kind: .command, tier: .routine, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "phone.limit.change", kind: .command, tier: .change, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "phone.shop.allow", kind: .command, tier: .routine, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "phone.call.stop", kind: .command, tier: .routine, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "phone.call.answer", kind: .command, tier: .routine, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "phone.card.change", kind: .command, tier: .routine, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "actions.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "actions.change", kind: .command, tier: .routine, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "actions.hold.set", kind: .command, tier: .routine, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "skills.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "skills.detail.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "skills.diff.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "skills.export.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "skills.trial.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "skills.change", kind: .command, tier: .routine, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "skills.import.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "skills.import", kind: .command, tier: .routine, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "skills.package.change", kind: .command, tier: .routine, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "owed.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "owed.change", kind: .command, tier: .routine, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "soul.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "soul.version.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "soul.change", kind: .command, tier: .routine, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "sensitive.interceptions.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "sensitive.interceptions.clear", kind: .command, tier: .change, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "memory.overview.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "memory.basis.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "decision.chain.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "decision.email.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "decision.spoken.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "decision.spoken.rate", kind: .command, tier: .routine, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "decision.stats.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "memory.reminder.respond", kind: .command, tier: .change, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "memory.reminder.create", kind: .command, tier: .change, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "memory.rules.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "memory.rule.respond", kind: .command, tier: .change, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "memory.create", kind: .command, tier: .change, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "memory.category.set", kind: .command, tier: .change, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "memory.settings.set", kind: .command, tier: .change, tightenPayload: ["capturePaused": [.bool(true)]], tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "memory.page.viewed", kind: .command, tier: .routine, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "memory.person.respond", kind: .command, tier: .change, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "memory.external.respond", kind: .command, tier: .change, tightenPayload: ["keep": [.bool(false)]], tightenOpenKeys: ["connectionId", "through", "total", "except"]),
        ClientCapability(gateway: .v2, type: "memory.external.undo", kind: .command, tier: .change, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "memory.mcpSync.projectDecide", kind: .command, tier: .change, tightenPayload: ["approve": [.bool(false)]], tightenOpenKeys: ["connectionId", "projectId"]),
        ClientCapability(gateway: .v2, type: "memory.mcpSync.attentionResolve", kind: .command, tier: .change, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "memory.batch.undo", kind: .command, tier: .change, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "memory.review.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "memory.review.respond", kind: .command, tier: .change, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "memory.review.reportMissed", kind: .command, tier: .change, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "home.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "search.ask.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "memory.search.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "device.list.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "device.rename", kind: .command, tier: .tighten, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "device.revoke", kind: .command, tier: .change, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "device.abilities.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "device.ability.set", kind: .command, tier: .change, tightenPayload: ["choice": [.string("ask"), .string("never")]], tightenOpenKeys: ["abilityId"]),
        ClientCapability(gateway: .v2, type: "server.status.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "developer.screen.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "app.report.submit", kind: .command, tier: .routine, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "app.diagnostic.submit", kind: .command, tier: .routine, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "app.scroll.submit", kind: .command, tier: .routine, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "login.devices.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "login.device.revoke", kind: .command, tier: .change, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "login.devices.revoke_others", kind: .command, tier: .change, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "mcp.connections.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "mcp.connection.memories.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "waiting.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "waiting.agent.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "waiting.handled.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "waiting.batch.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "mcp.connection.change", kind: .command, tier: .change, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "mcp.grants.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "mcp.grant.approve", kind: .command, tier: .change, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "mcp.grant.deny", kind: .command, tier: .tighten, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "files.list.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "files.section.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "files.versions.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "files.diff.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "files.held.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "projects.list.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "projects.page.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "projects.check.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "projects.changes.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "projects.files.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "projects.output.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "projects.line.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "projects.line.changes.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "projects.line.output.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "projects.github.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "projects.merge", kind: .command, tier: .change, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "projects.auto_merge.set", kind: .command, tier: .change, tightenPayload: ["on": [.bool(false)]], tightenOpenKeys: ["projectId"]),
        ClientCapability(gateway: .v2, type: "data.export.start", kind: .command, tier: .change, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "data.export.cancel", kind: .command, tier: .routine, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "data.export.status.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "chat.deletion.days.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "chat.deletion.preview.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "chat.deletion.mentions.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "chat.deletion.trash.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "chat.deletion.delete", kind: .command, tier: .change, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "chat.deletion.restore", kind: .command, tier: .routine, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "chat.deletion.purge", kind: .command, tier: .change, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "memory.import.preview.read", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "memory.import.commit", kind: .command, tier: .change, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "memory.import.paste", kind: .command, tier: .change, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "memory.import.undo", kind: .command, tier: .change, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "memory.mutate", kind: .command, tier: .change, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "thread.list", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "approval.list", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .v2, type: "approval.detail", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .threadV3, type: "thread.create", kind: .command, tier: .routine, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .threadV3, type: "thread.message.submit", kind: .command, tier: .notOnPhone, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .threadV3, type: "thread.message.submit_configured", kind: .command, tier: .notOnPhone, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .threadV3, type: "thread.run.cancel", kind: .command, tier: .tighten, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .threadV3, type: "thread.background.stop", kind: .command, tier: .tighten, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .threadV3, type: "thread.run.retry", kind: .command, tier: .routine, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .threadV3, type: "thread.words.place", kind: .command, tier: .routine, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .threadV3, type: "thread.message.commit_assistant", kind: .command, tier: .notOnPhone, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .threadV3, type: "thread.rename", kind: .command, tier: .routine, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .threadV3, type: "thread.pin", kind: .command, tier: .routine, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .threadV3, type: "thread.archive", kind: .command, tier: .routine, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .threadV3, type: "thread.restore", kind: .command, tier: .routine, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .threadV3, type: "thread.fork", kind: .command, tier: .routine, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .threadV3, type: "thread.set_answer_locale", kind: .command, tier: .routine, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .threadV3, type: "thread.trash", kind: .command, tier: .routine, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .threadV3, type: "thread.delete_permanently", kind: .command, tier: .change, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .threadV3, type: "thread.task.resolve", kind: .command, tier: .routine, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .threadV3, type: "thread.option.choose", kind: .command, tier: .routine, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .threadV3, type: "thread.deletion_impact", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .threadV3, type: "thread.list", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .threadV3, type: "thread.detail", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .threadV3, type: "thread.main", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .threadV3, type: "thread.execution", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .threadV3, type: "thread.execution_state", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .threadV3, type: "thread.background_work", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .threadV3, type: "thread.task_tree", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .threadV3, type: "thread.online_computer", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .threadV3, type: "thread.rounds", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .threadV3, type: "thread.step_results", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .threadV3, type: "thread.search", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
        ClientCapability(gateway: .threadV3, type: "thread.lineage", kind: .query, tier: .read, tightenPayload: nil, tightenOpenKeys: []),
    ]

    public static let referencePlaceholder = "device"
    public static let serverFilledReferences = ["authorizationRef", "recentAuthenticationRef"]
    public static let allowanceDays: ClosedRange<Int> = 1...90
    public static let memoryTrashDays = 7
    public static let memoryImportFilesMaximum = 10
    public static let memoryImportPasteMaximum = 50000
    public static let memoryImportFileNameMaximum = 128
    public static let textUploadMaximumCharacters = 65536

    public static func find(_ gateway: ClientGateway, _ type: String) -> ClientCapability? {
        all.first { $0.gateway == gateway && $0.type == type }
    }
}
