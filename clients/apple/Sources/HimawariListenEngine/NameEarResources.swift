import Foundation
import HimawariCore

package enum NameEarResources {
    package static let exam: StandbyExam? = data("name-ear", "json").flatMap { try? StandbyExam.read($0) }

    private static let nets: [NameNet]? = try? Bundle.module.urls(forResourcesWithExtension: "bin", subdirectory: nil)?
        .filter { $0.lastPathComponent.hasPrefix("name-ear") }
        .map { try NameNet(Data(contentsOf: $0)) }

    package static func ear() -> NameEar? {
        guard let nets, !nets.isEmpty, let exam else { return nil }
        return NameEar(nets: nets, bars: exam.bars)
    }

    private static func data(_ name: String, _ kind: String) -> Data? {
        Bundle.module.url(forResource: name, withExtension: kind).flatMap { try? Data(contentsOf: $0) }
    }
}
