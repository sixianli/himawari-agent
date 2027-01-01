import Foundation
import Observation

@MainActor
@Observable
public final class LookStudio {
    public enum Stage: Equatable {
        case aiming
        case reading(LookPhoto?)
        case picked(LookPhoto, things: [LookThing], aimed: LookThing)
        case drawing(LookPhoto, LookThing)
        case alive(LookPhoto, LivingLook, place: LookFrame)
        case stopped(LookPhoto?, LookProblem)
    }

    public private(set) var stage = Stage.aiming
    public private(set) var asks = false
    public private(set) var kept = false

    public let looks: Looks
    @ObservationIgnored private let finder: any LookFinding
    @ObservationIgnored private var fromAlbum = false
    @ObservationIgnored private var again: (LookPhoto, [LookThing], LookThing)?
    @ObservationIgnored private(set) var work: Task<Void, Never>?

    public init(looks: Looks, finder: any LookFinding) {
        self.looks = looks
        self.finder = finder
    }

    public func shot(_ data: Data?) { read(data, album: false) }

    public func picked(_ data: Data?) { read(data, album: true) }

    public func aim(_ x: Double, _ y: Double) {
        guard case let .picked(photo, things, _) = stage, let aimed = LookThing.at(x, y, in: things) else { return }
        stage = .picked(photo, things: things, aimed: aimed)
    }

    public func aim(at thing: LookThing) {
        guard case let .picked(photo, things, _) = stage, things.contains(thing) else { return }
        stage = .picked(photo, things: things, aimed: thing)
    }

    public func bringToLife() {
        guard case .picked = stage else { return }
        if looks.agreedToSend { draw() } else { asks = true }
    }

    public func agree() {
        guard asks else { return }
        looks.agreeToSend()
        asks = false
        draw()
    }

    public func decline() {
        guard asks else { return }
        asks = false
        if !fromAlbum { startOver() }
    }

    public func tryAgain() {
        guard case let .stopped(_, problem) = stage, problem.maySucceedAgain, let again else { return }
        stage = .picked(again.0, things: again.1, aimed: again.2)
        bringToLife()
    }

    public func startOver() {
        letGo()
        stage = .aiming
    }

    public func keep() async {
        guard case let .alive(_, living, _) = stage, looks.choosing == nil else { return }
        guard await looks.choose(living.look) else { return }
        kept = true
    }

    public func leave() {
        guard !kept else { return }
        letGo()
    }

    private func letGo() {
        work?.cancel()
        work = nil
        asks = false
        again = nil
        if case let .alive(_, living, _) = stage { looks.leave(living.look) }
    }

    private func read(_ data: Data?, album: Bool) {
        letGo()
        fromAlbum = album
        guard let data else {
            stage = .stopped(nil, .unreadable)
            return
        }
        stage = .reading(nil)
        work = Task { [finder] in
            var shown: LookPhoto?
            do {
                let photo = try await finder.photo(data, asSeen: !album)
                shown = photo
                try Task.checkCancellation()
                stage = .reading(photo)
                let things = try await finder.things(in: photo)
                try Task.checkCancellation()
                guard let aimed = LookThing.aimed(in: things) else { throw LookProblem.nothingThere }
                stage = .picked(photo, things: things, aimed: aimed)
                if !album { bringToLife() }
            } catch {
                stop(shown, error as? LookProblem ?? .unreadable)
            }
        }
    }

    private func draw() {
        guard case let .picked(photo, things, aimed) = stage else { return }
        again = (photo, things, aimed)
        stage = .drawing(photo, aimed)
        work = Task { [finder, looks] in
            do {
                let cut = try await finder.cut(aimed, from: photo)
                try Task.checkCancellation()
                let living = try await looks.bringToLife(cut.png)
                guard !Task.isCancelled else { return looks.leave(living.look) }
                stage = .alive(photo, living, place: living.frame.inside(cut.square))
            } catch {
                stop(photo, error)
            }
        }
    }

    private func stop(_ photo: LookPhoto?, _ error: any Error) {
        guard !Task.isCancelled else { return }
        stage = .stopped(photo, LookProblem(error))
    }
}
