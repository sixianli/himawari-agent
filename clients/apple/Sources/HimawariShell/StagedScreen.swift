#if os(iOS) && DEBUG
import Foundation
import HimawariCore

final class StagedScreen: ScreenNews, @unchecked Sendable {
    private static let kept = 4

    let news: AsyncStream<ScreenRecording>
    private let tell: AsyncStream<ScreenRecording>.Continuation
    private let film = StagedFilm()
    private let file: URL

    init(_ file: URL) {
        self.file = file
        (news, tell) = AsyncStream.makeStream(of: ScreenRecording.self, bufferingPolicy: .bufferingNewest(Self.kept))
    }

    @MainActor func choose() {
        tell.yield(.began)
        film.play(file) { [tell] shown in
            if let screen = RecordedScreen(shown, takenAt: HostTime().now) { tell.yield(.screen(screen)) }
        }
    }

    func stop() async {
        film.stop()
        tell.finish()
    }
}
#endif
