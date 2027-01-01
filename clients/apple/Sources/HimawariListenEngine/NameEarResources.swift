import Foundation
import HimawariCore

package enum NameEarResources {
    package static let exam: StandbyExam? = data("name-ear", "json").flatMap { try? StandbyExam.read($0) }

    private static let net: NameNet? = data("name-ear", "bin").flatMap { try? NameNet($0) }

    package static func ear() -> NameEar? {
        guard let net, let exam else { return nil }
        return NameEar(net: net, bars: exam.bars)
    }

    private static func data(_ name: String, _ kind: String) -> Data? {
        Bundle.module.url(forResource: name, withExtension: kind).flatMap { try? Data(contentsOf: $0) }
    }
}
