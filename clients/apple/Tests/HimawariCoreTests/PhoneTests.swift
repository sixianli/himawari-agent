import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import HimawariCore

final class PhoneTests: XCTestCase {
    func testTheSnapshotKeepsWhatIsSpentApartFromWhatOngoingCallsHold() throws {
        let phone = try HimawariPhone.decode(Data(#"{"type":"phone.snapshot","payload":{"number":"050-0000-0000","paused":false,"spentYen":11,"heldYen":22,"mostYenAMonth":1500,"onAir":[{"callId":"c-1","shop":"鮨みなと"}],"shopsRefusingAi":[{"number":"+81335411151","shownNumber":"03-3541-1151","shop":"鮨みなと","refusedAt":"2026-12-24T03:00:00.000Z"}],"generatedAt":"2026-12-24T03:00:00.000Z"}}"#.utf8))
        XCTAssertEqual(phone.spentYen, 11)
        XCTAssertEqual(phone.heldYen, 22)
        XCTAssertEqual(phone.onAir, [HimawariPhone.OnAir(callId: "c-1", shop: "鮨みなと")])
        XCTAssertEqual(phone.shopsRefusingAi.first?.number, "+81335411151")
    }

    func testARecordCarriesTheCallAndEveryTryWithItsWordsAndMeaning() throws {
        let record = try PhoneCallRecord.decode(Data(#"{"payload":{"callId":"c-1","direction":"placed","shop":"鮨みなと","state":"over","at":"2026-12-24T03:00:00.000Z","result":"booked","yen":11,"number":"03-3541-1151","asked":{"purpose":"订位","bookingName":"ハヤシ","callbackNumber":"050-0000-0000","alsoTell":[{"what":"过敏","value":"虾"}]},"tries":[{"at":"2026-12-24T03:00:00.000Z","talkedForSeconds":81,"result":"booked","agreed":{"date":"2027-01-16","time":"18:30","people":2,"yenPerPerson":null,"otherTerms":null},"said":[{"speaker":"shop","words":"はい","meaning":"您好"},{"speaker":"himawari","words":"どうも","meaning":null},{"speaker":"owner_note","words":"问有没有吧台","meaning":null}]}]}}"#.utf8))
        XCTAssertEqual(record.call.result, .booked)
        XCTAssertEqual(record.call.number, "03-3541-1151")
        XCTAssertEqual(record.asked?.alsoTell, [PhoneCallRecord.Told(what: "过敏", value: "虾")])
        XCTAssertEqual(record.tries.first?.agreed?.time, "18:30")
        XCTAssertEqual(record.tries.first?.said, [
            PhoneTurn(speaker: .shop, words: "はい", meaning: "您好"),
            PhoneTurn(speaker: .himawari, words: "どうも"),
            PhoneTurn(speaker: .ownerNote, words: "问有没有吧台"),
        ])
    }

    func testACallFromAHiddenNumberHasAMessageAndNothingThatWasAskedFor() throws {
        let record = try PhoneCallRecord.decode(Data(#"{"payload":{"callId":"c-2","direction":"received","shop":null,"number":null,"state":"over","at":"2026-12-24T03:00:00.000Z","result":"left_message","yen":0,"asked":null,"tries":[{"at":"2026-12-24T03:00:00.000Z","talkedForSeconds":32,"result":"left_message","agreed":null,"said":[{"speaker":"shop","words":"はい","meaning":null}]}]}}"#.utf8))
        XCTAssertEqual(record.call.direction, .received)
        XCTAssertNil(record.call.shop)
        XCTAssertNil(record.asked)
        XCTAssertEqual(record.tries.first?.result, .leftMessage)
    }

    func testAResultThisAppDoesNotKnowYetStillShowsTheCall() throws {
        let calls = try PhoneCalls.decode(Data(#"{"payload":{"calls":[{"callId":"c-1","direction":"received","shop":"鮨みなと","state":"over","at":"2026-12-24T03:00:00.000Z","result":"called_back_later","yen":0}],"more":null,"generatedAt":"2026-12-24T03:00:00.000Z"}}"#.utf8))
        XCTAssertEqual(calls.calls.first?.result, .unknown)
        XCTAssertNil(calls.more)
    }

    func testWhatTheLiveCallSendsIsReadAndAnythingElseIsLeftOut() throws {
        guard case let .call(call?) = PhoneLiveEvent.decode(text: #"{"type":"call","call":{"callId":"c-1","shop":"鮨みなと","stage":"talking","talkingSince":"2026-12-24T03:00:00.000Z","said":[],"question":{"id":"q-1","answerBy":"2026-12-24T03:00:20.000Z","offer":{"date":"2027-01-16","time":"20:30","people":2,"yenPerPerson":null,"otherTerms":null},"shopSaid":"二十時半なら"},"ownerOnLine":"no"}}"#) else {
            return XCTFail("the live call was not read")
        }
        XCTAssertEqual(call.question?.offer.time, "20:30")
        XCTAssertEqual(call.ownerOnLine, .no)
        XCTAssertEqual(PhoneLiveEvent.decode(text: #"{"type":"call","call":null}"#), .call(nil))
        XCTAssertEqual(PhoneLiveEvent.decode(text: #"{"type":"hush"}"#), .hush)
        XCTAssertNil(PhoneLiveEvent.decode(text: #"{"type":"later"}"#))
        XCTAssertNil(PhoneLiveEvent.decode(text: "not json"))
        XCTAssertEqual(PhoneLiveEvent.decode(sound: Data([1, 2, 3])), .sound(.himawari, Data([2, 3])))
        XCTAssertEqual(PhoneLiveEvent.decode(sound: Data([0, 2, 3])), .sound(.shop, Data([2, 3])))
        XCTAssertNil(PhoneLiveEvent.decode(sound: Data([0, 2])), "half a sample was accepted")
        XCTAssertNil(PhoneLiveEvent.decode(sound: Data([7, 2, 3])), "an unknown voice was accepted")
        XCTAssertNil(PhoneLiveEvent.decode(sound: Data()))
    }

    func testWhatTheOwnerSendsIsWhatTheServerReads() throws {
        XCTAssertEqual(try PhoneLiveCommand.listen(true).encoded(), #"{"on":true,"type":"listen"}"#)
        XCTAssertEqual(try PhoneLiveCommand.takeOver(false).encoded(), #"{"on":false,"type":"take_over"}"#)
        XCTAssertEqual(try PhoneLiveCommand.write("问停车场").encoded(), #"{"note":"问停车场","type":"write"}"#)
        let long = try PhoneLiveCommand.write(String(repeating: "a", count: 400)).encoded()
        XCTAssertEqual(long.filter { $0 == "a" }.count, PhoneLiveCommand.noteLimit)
    }

    func testTheRequestIsOpenedAsAWebSocketOnTheSameHost() {
        XCTAssertEqual(URLRequest(url: URL(string: "https://a.example/x?y=1")!).upgradedToWebSocket().url?.absoluteString, "wss://a.example/x?y=1")
        XCTAssertEqual(URLRequest(url: URL(string: "http://127.0.0.1:8/x")!).upgradedToWebSocket().url?.absoluteString, "ws://127.0.0.1:8/x")
    }
}
