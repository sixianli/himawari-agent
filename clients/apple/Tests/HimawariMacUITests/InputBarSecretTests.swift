#if os(macOS)
import Foundation
import HimawariChat
import HimawariCore
@testable import HimawariMacUI
import HimawariShell
import Testing

@MainActor
@Suite struct InputBarSecretTests {
    private func bar(_ words: String) -> InputBarModel {
        let app = AppModel.demo(.active, host: "himawari.example.com", kind: .mac)
        let bar = InputBarModel(api: app.api, chat: { nil }, mainThread: { "main" }, limits: { nil })
        bar.begin(with: ContextSnapshot(), seesFrontmost: false)
        bar.draft = words
        return bar
    }

    @Test func aPasswordStopsInTheQuickBarUntilItIsSentAnyway() {
        let bar = bar("Blue7River")
        bar.send()
        #expect(bar.held?.value == "Blue7River")
        #expect(!bar.sending)
        bar.send(checked: true)
        #expect(bar.held == nil)
        #expect(bar.sending)
    }

    @Test func anOrdinaryQuestionGoesStraightOut() {
        let bar = bar("帮我查 RTX4090 多少钱")
        bar.send()
        #expect(bar.held == nil)
        #expect(bar.sending)
    }

    @Test func aKeptPasswordLeavesTheSentenceAndTheRestGoesOut() {
        let bar = bar("密码是Blue7River，看看有没有新券")
        bar.send()
        #expect(bar.held?.place == .inside)
        bar.secretKept(PasswordSaid(outcome: .saved, inChat: false))
        #expect(bar.draft == "密码是\(HeldSecretWords.standing(.saved))，看看有没有新券")
        #expect(bar.sending)
    }

    @Test func aKeptPasswordOnItsOwnSendsNothingAndSaysItWasSaved() {
        let bar = bar("Blue7River")
        bar.send()
        bar.secretKept(PasswordSaid(outcome: .saved, inChat: false))
        #expect(bar.draft.isEmpty)
        #expect(!bar.sending)
        #expect(bar.justKept)
    }

    @Test func changingTheWordsLetsGo() {
        let bar = bar("Blue7River")
        bar.send()
        bar.draft = "Blue7River 是什么"
        #expect(bar.held == nil)
    }
}
#endif
