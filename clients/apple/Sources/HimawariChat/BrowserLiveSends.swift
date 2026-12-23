@MainActor
final class BrowserLiveSends {
    static let shared = BrowserLiveSends()
    var sent = 0
    var lost = 0
    var unconnected = 0

    var summary: String { "sent=\(sent) lost=\(lost) unconnected=\(unconnected)" }
}
