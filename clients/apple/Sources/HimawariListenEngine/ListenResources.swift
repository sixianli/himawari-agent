import Foundation
import HimawariCore

package enum ListenResources {
    package static func evalKit() throws -> ListenEvalKit {
        guard let url = Bundle.module.url(forResource: "listen-eval-kit", withExtension: "json") else { throw CocoaError(.fileNoSuchFile) }
        return try ListenEvalKit.decode(Data(contentsOf: url))
    }
}
