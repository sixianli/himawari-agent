import HimawariCore
@testable import HimawariDesign
import XCTest

private actor LogoAnswers {
    private(set) var asked = 0
    private var answers: [ServiceLogoAnswer?]

    init(_ answers: [ServiceLogoAnswer?]) {
        self.answers = answers
    }

    func next() throws -> ServiceLogoAnswer {
        asked += 1
        let answer = answers.count > 1 ? answers.removeFirst() : answers[0]
        guard let answer else { throw CancellationError() }
        return answer
    }
}

@MainActor
final class ServiceLogosTests: XCTestCase {
    private let picture = ServicePicture(light: "data:image/png;base64,bGln", dark: nil)
    private let looking = ServiceLogoAnswer(logo: nil, pending: true)
    private var found: ServiceLogoAnswer { ServiceLogoAnswer(logo: picture, pending: false) }

    private func logos(_ answers: LogoAnswers) -> ServiceLogos {
        ServiceLogos(askAgainAfter: .zero) { _ in try await answers.next() }
    }

    func testItKeepsAskingWhileTheServerIsStillLookingAndNeverAgainOnceFound() async {
        let answers = LogoAnswers([looking, looking, found])
        let logos = logos(answers)
        XCTAssertEqual(logos.entry(.site("line.me")).state, .looking)
        await logos.find(.site("line.me"))
        await logos.find(.site("line.me"))
        let asked = await answers.asked
        XCTAssertEqual(asked, 3)
        XCTAssertEqual(logos.entry(.site("line.me")).state, .picture(picture))
    }

    func testAServiceWithoutAPictureIsAskedForOnce() async {
        let answers = LogoAnswers([ServiceLogoAnswer(logo: nil, pending: false)])
        let logos = logos(answers)
        await logos.find(.site("no-picture.example"))
        await logos.find(.site("no-picture.example"))
        let asked = await answers.asked
        XCTAssertEqual(asked, 1)
        XCTAssertEqual(logos.entry(.site("no-picture.example")).state, .missing)
    }

    func testAFailedAskIsTriedAgainTheNextTimeTheRowShows() async {
        let logos = logos(LogoAnswers([nil, found]))
        await logos.find(.chatApp("line"))
        XCTAssertEqual(logos.entry(.chatApp("line")).state, .missing)
        await logos.find(.chatApp("line"))
        XCTAssertEqual(logos.entry(.chatApp("line")).state, .picture(picture))
    }

    func testARowThatScrollsAwayDoesNotStopTheAskForTheOthers() async {
        let logos = logos(LogoAnswers([looking, found]))
        let gone = Task { await logos.find(.site("github.com")) }
        gone.cancel()
        await logos.find(.site("github.com"))
        XCTAssertEqual(logos.entry(.site("github.com")).state, .picture(picture))
    }

    func testSigningOutForgetsEveryPicture() async {
        let logos = logos(LogoAnswers([found]))
        await logos.find(.chatApp("line"))
        logos.forget()
        XCTAssertEqual(logos.entry(.chatApp("line")).state, .looking)
    }
}
