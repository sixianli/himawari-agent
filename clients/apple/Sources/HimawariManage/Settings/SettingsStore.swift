import Foundation
import HimawariCore
import Observation

@MainActor
@Observable
public final class SettingsStore {
    public enum Phase: Equatable {
        case loading
        case loaded
        case failed
    }

    public private(set) var phase: Phase = .loading
    public private(set) var devices: [PairedDevice] = []
    public private(set) var thisDeviceId: String?

    @ObservationIgnored let directory: DeviceDirectory
    @ObservationIgnored private var reads = LatestRead()

    public init(directory: DeviceDirectory) {
        self.directory = directory
    }

    public func load() async {
        let read = reads.start()
        do {
            apply(try await directory.roster(), from: read)
            phase = .loaded
        } catch {
            phase = .failed
        }
    }

    public func reloadDevices() async {
        let read = reads.start()
        if let roster = try? await directory.roster() { apply(roster, from: read) }
    }

    public func reread() async {
        if phase == .loaded { await reloadDevices() } else { await load() }
    }

    private func apply(_ roster: DeviceRoster, from read: Int) {
        guard reads.accepts(read) else { return }
        thisDeviceId = roster.thisDeviceId
        devices = roster.devices.filter { $0.status != "revoked" }
    }

    public var thisDevice: PairedDevice? { devices.first(where: isThisDevice) }

    public var otherDevices: [PairedDevice] {
        devices.filter { !isThisDevice($0) }.sorted { first, second in
            (first.lastSeenAt.flatMap(Timestamp.parse) ?? .distantPast) > (second.lastSeenAt.flatMap(Timestamp.parse) ?? .distantPast)
        }
    }

    public func isThisDevice(_ device: PairedDevice) -> Bool {
        device.id == thisDeviceId
    }

    public func presence(_ device: PairedDevice) -> DevicePresence {
        DevicePresence.of(device, isThisDevice: isThisDevice(device))
    }

    public func rename(_ device: PairedDevice, to name: String) async throws {
        try await directory.rename(device.id, expectedRevision: device.revision, name: name.trimmingCharacters(in: .whitespacesAndNewlines))
        await reloadDevices()
    }

    public func revoke(_ device: PairedDevice, reason: String) async throws {
        let mine = isThisDevice(device)
        try await directory.revoke(device.id, expectedRevision: device.revision, confirmReason: mine ? nil : reason)
        if !mine {
            devices.removeAll { $0.id == device.id }
            await reloadDevices()
        }
    }
}
