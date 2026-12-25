import Foundation
import Observation
import Testing
@testable import HimawariCore

@MainActor
@Suite struct ComposerDraftTests {
    private func file(_ id: String) -> ChatAttachment {
        ChatAttachment(id: id, name: "\(id).txt", content: .file(ChatFileOnDisk(path: "/tmp/\(id).txt", count: 1)))
    }

    private final class Changes: @unchecked Sendable {
        var count = 0
    }

    private func watchHasWords(_ draft: ComposerDraft, _ changes: Changes) {
        withObservationTracking { _ = draft.hasWords } onChange: { changes.count += 1 }
    }

    @Test func typingMoreLettersTellsNobodyWhoOnlyAsksWhetherThereAreWords() {
        let draft = ComposerDraft(text: "h")
        let changes = Changes()
        watchHasWords(draft, changes)
        for letter in "ello himawari again" { draft.text.append(letter) }
        #expect(changes.count == 0)
        draft.text = ""
        #expect(changes.count == 1)
    }

    @Test func aPasswordIsHeldUntilTheWordsChange() {
        let draft = ComposerDraft(text: "Blue7River")
        #expect(draft.holdBack(draft.text))
        #expect(draft.held?.value == "Blue7River")
        draft.text = "Blue7River "
        #expect(draft.held == nil)
        draft.text = "帮我查 RTX4090 多少钱"
        #expect(!draft.holdBack(draft.text))
        #expect(draft.held == nil)
    }

    @Test func takingThePasswordOutLeavesTheRestAndFindsTheNextOne() {
        let draft = ComposerDraft(text: "旧密码是Blue7River，新密码是Green8Lake")
        #expect(draft.holdBack(draft.text))
        draft.takeOutHeld(standing: "（在保险箱里）")
        #expect(draft.text == "旧密码是（在保险箱里），新密码是Green8Lake")
        #expect(draft.held == nil)
        #expect(draft.holdBack(draft.text))
        #expect(draft.held?.value == "Green8Lake")
    }

    @Test func aSpokenPasswordIsHeldAndNothingTypedMeanwhileIsLost() {
        let draft = ComposerDraft(text: "")
        #expect(draft.holdBack("Blue7River"))
        #expect(draft.text == "Blue7River")
        draft.text = "周五"
        #expect(draft.holdBack("Blue7River"))
        #expect(draft.held?.value == "Blue7River")
        draft.takeOutHeld(standing: "（在保险箱里）")
        #expect(draft.text == "（在保险箱里） 周五")
    }

    @Test func spacesAreNotWordsAndAnAttachmentAloneCanBeSent() {
        let draft = ComposerDraft(text: "  \n")
        #expect(!draft.hasWords)
        #expect(!draft.hasContent)
        draft.attachments = [file("a")]
        #expect(!draft.hasWords)
        #expect(draft.hasContent)
    }

    @Test func choosingASkillTakesThePlaceOfTheSlashAndCanBeSentAlone() {
        let draft = ComposerDraft(text: "/报")
        draft.name(NamedSkill(name: "expense-report", title: "做报销表"))
        #expect(draft.text.isEmpty)
        #expect(!draft.hasWords)
        #expect(draft.hasContent)
        draft.skill = nil
        #expect(!draft.hasContent)
    }

    @Test func aSkillNamedOnItsPageJoinsWhatIsAlreadyWrittenAndNeverShowsItsTag() {
        let skill = NamedSkill(name: "expense-report", title: "做报销表")
        let draft = ComposerDraft(text: "这个月的收据")
        draft.add(NamedSkill.compose(skill, text: ""))
        #expect(draft.skill == skill)
        #expect(draft.text == "这个月的收据")
    }

    @Test func choosingPastTheLimitKeepsWhatFitsAndSaysSo() {
        let draft = ComposerDraft()
        #expect(draft.attach([file("a"), file("b")], limit: 3))
        #expect(!draft.attach([file("b"), file("c"), file("d")], limit: 3))
        #expect(draft.attachments.map(\.id) == ["a", "b", "c"])
        #expect(draft.attach([file("a")], limit: 3))
    }

    @Test func aChangedSetOfAttachmentsIsANewRequestAndTypingIsNot() {
        let draft = ComposerDraft()
        let first = draft.requestId
        draft.text = "写点字"
        #expect(draft.requestId == first)
        draft.attachments = [file("a")]
        #expect(draft.requestId != first)
    }

    @Test func whatCouldNotBeSentGoesBackWithoutLosingWhatWasAddedMeanwhile() {
        let draft = ComposerDraft()
        draft.attachments = [file("b")]
        draft.putBack([file("a"), file("b")])
        #expect(draft.attachments.map(\.id) == ["a", "b"])
        draft.putBack("说过的话")
        #expect(draft.text == "说过的话")
        draft.text = "新打的"
        draft.putBack("说过的话")
        #expect(draft.text == "说过的话 新打的")
        draft.putBack("  ")
        #expect(draft.text == "说过的话 新打的")
    }
}
