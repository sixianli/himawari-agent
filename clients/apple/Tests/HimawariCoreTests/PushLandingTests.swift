import Foundation
import Testing

@testable import HimawariCore

@Suite struct PushLandingTests {
    private func pushes() throws -> [[AnyHashable: Any]] {
        let file = try #require(Bundle.module.url(forResource: "push-landings", withExtension: "json", subdirectory: "Fixtures"))
        return try #require(JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [[AnyHashable: Any]])
    }

    @Test func everyKindOfPushTheServerSendsSaysWhereATapLeads() throws {
        let sent = try pushes()
        #expect(!sent.isEmpty)
        for userInfo in sent {
            let push = try #require(HimawariPush(userInfo: userInfo))
            #expect(push.landing != nil, "\(push.kind) leads nowhere")
        }
    }

    @Test func systemNoticesLeadToTheirLineInTheMainChat() throws {
        let notices = try pushes().compactMap { HimawariPush(userInfo: $0) }.filter { ["server_outage", "backup_alert", "testflight_alert", "magpie_alert", "model_route", "memory_background", "push_test"].contains($0.kind) }
        #expect(Set(notices.map(\.kind)).count == 7)
        for push in notices {
            guard case let .chat(.message(messageId), threadId, projectId) = push.landing else {
                Issue.record("\(push.kind) does not lead to a message")
                continue
            }
            #expect(messageId.hasPrefix("message:notice:"))
            #expect(threadId == nil)
            #expect(projectId == nil)
        }
    }

    @Test func aPushThatNamesNoPlaceOrHalfOfOneLeadsNowhere() {
        for landing in [[:], ["to": "message"], ["to": "run", "runId": "r"], ["to": "approval"], ["to": "device"], ["to": "elsewhere"]] as [[String: String]] {
            let push = HimawariPush(userInfo: ["himawari": ["v": 1, "kind": "x", "landing": landing]])
            #expect(push != nil)
            #expect(push?.landing == nil)
        }
    }

    @Test func onlyWhatTheMainChatAlreadyShowsStaysQuietWhileItIsOnScreen() {
        #expect(PushLanding.chat(.message("m"), threadId: nil, projectId: nil).isAlreadyOnScreenInTheMainChat)
        #expect(!PushLanding.chat(.message("m"), threadId: "t", projectId: "p").isAlreadyOnScreenInTheMainChat)
        #expect(!PushLanding.device(deviceId: "d").isAlreadyOnScreenInTheMainChat)
        #expect(!PushLanding.approval(approvalRequestId: "a").isAlreadyOnScreenInTheMainChat)
    }
}
