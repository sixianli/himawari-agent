import SwiftUI

extension EnvironmentValues {
    @Entry public var linkMentions: (@MainActor (_ text: String, _ projectIds: [String]) -> String)? = nil
    @Entry public var openMention: (@MainActor (_ url: URL) -> Bool)? = nil
}
