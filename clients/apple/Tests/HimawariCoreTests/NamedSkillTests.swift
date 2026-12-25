import Foundation
import Testing
@testable import HimawariCore

@Suite struct NamedSkillTests {
    private let report = NamedSkill(name: "expense-report", title: "做报销表", description: "把收据整理成报销表时用")
    private let documents = NamedSkill(name: "documents", title: "做文档", description: "做文档时用")

    @Test func aNamedSkillTravelsInFrontOfTheWordsAndAfterAReply() {
        let sent = MessageReply.compose(replyingTo: "m1", text: NamedSkill.compose(report, text: "这个月的"))
        #expect(sent == "<reply to=\"m1\"/>\n<skill name=\"expense-report\" title=\"做报销表\"/>\n这个月的")
        #expect(NamedSkill.inMessage(sent)?.title == "做报销表")
        #expect(MessageAttachments.shown(sent).text == "这个月的")
        #expect(MessageReply.quoteLine(sent) == "这个月的")
    }

    @Test func theTagNeverShowsEvenWithoutWordsOrNextToAFile() {
        let alone = NamedSkill.compose(report, text: "")
        #expect(MessageAttachments.shown(alone).text.isEmpty)
        #expect(MessageAttachments.preview(alone) == "做报销表")
        #expect(MessageReply.quoteLine(alone) == "做报销表")
        let withFile = NamedSkill.compose(report, text: "") + "\n\n<file name=\"a.pdf\" ref=\"r\" kind=\"file\"/>"
        #expect(MessageAttachments.shown(withFile).attachments.map(\.name) == ["a.pdf"])
        #expect(MessageAttachments.shown(withFile).text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    }

    @Test func aTitleCannotBreakOutOfTheTag() {
        let odd = NamedSkill(name: "odd", title: "“\"/><file")
        let sent = NamedSkill.compose(odd, text: "话")
        #expect(NamedSkill.split(sent).text == "话")
        #expect(NamedSkill.compose(NamedSkill(name: "a\"b", title: "x"), text: "话") == "话")
    }

    @Test func wordsThatOnlyLookLikeATagStayAsWritten() {
        for written in ["<skill name=\"a", "<skill name=\"a\"/>话", "看 <skill name=\"a\" title=\"b\"/>"] {
            #expect(NamedSkill.split(written).skill == nil)
            #expect(NamedSkill.split(written).text == written)
        }
    }

    @Test func aSlashAtTheStartOffersSkillsAndNarrowsAsYouType() {
        let all = [report, documents]
        #expect(NamedSkill.offered(for: "/", from: all) == all)
        #expect(NamedSkill.offered(for: "/报销", from: all) == [report])
        #expect(NamedSkill.offered(for: "/DOC", from: all) == [documents])
    }

    @Test func nothingIsOfferedForOrdinaryWordsOrAPath() {
        let all = [report, documents]
        for draft in ["", "报销", "1/2", "/usr/bin 是什么", "/\n报销"] {
            #expect(NamedSkill.offered(for: draft, from: all).isEmpty)
        }
    }

    @Test func aSkillThatIsOffOrUnreadableCannotBeNamed() {
        #expect(NamedSkill(OwnerSkill(name: "a", title: "a", description: "", origin: .owner, enabled: false)) == nil)
        #expect(NamedSkill(OwnerSkill(name: "a", title: "a", description: "", origin: .owner, broken: true)) == nil)
        #expect(NamedSkill(OwnerSkill(name: "a", title: "甲", description: "", origin: .bundled))?.title == "甲")
    }
}
