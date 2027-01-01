import HimawariCore
import Observation
import SwiftUI

@MainActor
public final class ServiceLogos {
    public typealias Reader = @Sendable (OutsideService) async throws -> ServiceLogoAnswer

    @MainActor
    @Observable
    final class Entry {
        enum State: Equatable {
            case looking
            case picture(ServicePicture)
            case missing
        }

        fileprivate(set) var state = State.looking
        @ObservationIgnored fileprivate var settled = false
        @ObservationIgnored fileprivate var asking: Task<Void, Never>?
    }

    private static let asks = 4

    private let read: Reader
    private let askAgainAfter: Duration
    private var entries: [OutsideService: Entry] = [:]

    public init(askAgainAfter: Duration = .seconds(3), read: @escaping Reader) {
        self.askAgainAfter = askAgainAfter
        self.read = read
    }

    public convenience init(api: DeviceAPI) {
        self.init { try await api.serviceLogo($0) }
    }

    func entry(_ service: OutsideService) -> Entry {
        if let entry = entries[service] { return entry }
        let entry = Entry()
        entries[service] = entry
        return entry
    }

    func find(_ service: OutsideService) async {
        let entry = entry(service)
        if entry.asking == nil, !entry.settled {
            entry.asking = Task {
                await ask(for: service, into: entry)
                entry.asking = nil
            }
        }
        await entry.asking?.value
    }

    private func ask(for service: OutsideService, into entry: Entry) async {
        for ask in 1 ... Self.asks {
            if ask > 1 { try? await Task.sleep(for: askAgainAfter) }
            guard let answer = try? await read(service) else { break }
            entry.settled = answer.logo != nil || !answer.pending
            if let picture = answer.logo {
                entry.state = .picture(picture)
                return
            }
            if entry.settled { break }
        }
        entry.state = .missing
    }

    public func forget() {
        entries = [:]
    }
}

extension EnvironmentValues {
    @Entry public var serviceLogos: ServiceLogos? = nil
}

public struct ServiceLogo: View {
    private let service: OutsideService
    private let fallback: IconName
    private let size: CGFloat
    @Environment(\.serviceLogos) private var logos

    public init(_ service: OutsideService, fallback: IconName, size: CGFloat = RowIcon.size) {
        self.service = service
        self.fallback = fallback
        self.size = size
    }

    public var body: some View {
        logo
            .task(id: service) { await logos?.find(service) }
    }

    @ViewBuilder
    private var logo: some View {
        switch logos?.entry(service).state {
        case let .picture(picture): AppLogo(light: picture.light, dark: picture.dark, fallback: fallback, size: size)
        case .looking: AppLogo(light: nil, dark: nil, fallback: nil, size: size)
        case .missing, nil: AppLogo(light: nil, dark: nil, fallback: fallback, size: size)
        }
    }
}
