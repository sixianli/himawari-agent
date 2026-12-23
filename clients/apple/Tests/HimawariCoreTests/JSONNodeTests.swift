import Foundation
import Testing
@testable import HimawariCore

struct JSONNodeTests {
    private let tweet = #"{"retrievedAt":"2026-12-21T02:53:00.000Z","provider":"exa","notice":"以下是第三方网页内容","url":"https://api.example.com/status/1","offset":0,"truncated":false,"markdown":"{\"code\":200,\"tweet\":{\"text\":\"你好\\n世界\",\"likes\":12,\"author\":{\"name\":\"小王\"}}}"}"#

    @Test func keepsTheOrderAndTheExactNumbersOfTheOriginal() throws {
        let node = try #require(JSONNode.document(#" {"b":1.50,"a":[true,null,-2e3],"c":"A\ud83c\udf3b\/"} "#))
        #expect(node == .object([.init("b", .number("1.50")), .init("a", .array([.bool(true), .null, .number("-2e3")])), .init("c", .string("A🌻/"))]))
        #expect(node.formatted() == "{\n  \"b\": 1.50,\n  \"a\": [\n    true,\n    null,\n    -2e3\n  ],\n  \"c\": \"A🌻/\"\n}")
    }

    @Test func formatsLikeTheServerDoes() throws {
        let node = try #require(JSONNode.document(#"{"a":{},"b":[],"c":"x\"\\\n\t\u0001","d":{"e":1}}"#))
        #expect(node.formatted() == "{\n  \"a\": {},\n  \"b\": [],\n  \"c\": \"x\\\"\\\\\\n\\t\\u0001\",\n  \"d\": {\n    \"e\": 1\n  }\n}")
    }

    @Test func wordsAreNotJSONAndNeitherIsABrokenDocument() {
        for text in ["", "你好", "12", "\"a\"", "{\"a\":1", "[1,2", "{\"a\" 1}", "[1,]", "{} 后面还有字", "[…]", "{\"a\":tru}", "{\"a\":01x}"] {
            #expect(JSONNode.document(text) == nil, "\(text) was read as JSON")
        }
        #expect(JSONNode.document(String(repeating: "[", count: 5000) + String(repeating: "]", count: 5000)) == nil)
    }

    @Test func aDocumentTheServerCutShortShowsWhatArrived() {
        let whole = #"{"title":"标题","results":[{"url":"https://a.example","text":"第一段"},{"url":"https://b.example","text":"第二\n段"}],"count":12,"ok":true}"#
        let bytes = Array(whole)
        for length in 2..<bytes.count {
            let text = String(bytes[0..<length]) + JSONNode.cutMark
            #expect(JSONNode.document(text) != nil, "nothing is shown for \(String(bytes[0..<length]))")
        }
        #expect(JSONNode.document(#"{"title":"标题","markdown":"第一段,第二"# + JSONNode.cutMark) == .object([.init("title", .string("标题")), .init("markdown", .string("第一段,第二"))]))
        #expect(JSONNode.document("{oops" + JSONNode.cutMark) == nil)
    }

    @Test func linesOfObjectsAreAList() {
        #expect(JSONNode.document("{\"a\":1}\n{\"a\":2}\n") == .array([.object([.init("a", .number("1"))]), .object([.init("a", .number("2"))])]))
        #expect(JSONNode.document("{\"a\":1}\n说明") == nil)
    }

    @Test func jsonPackedInsideAStringOpensUp() throws {
        let node = try #require(JSONNode.document(tweet)).unpacked
        guard case .object(let members) = node, case .object(let inner)? = members.last?.value else {
            Issue.record("the page text stayed one long string")
            return
        }
        #expect(inner.map(\.key) == ["code", "tweet"])
        #expect(JSONNode.object([.init("a", .string("[1] 见脚注"))]).unpacked == .object([.init("a", .string("[1] 见脚注"))]))
    }

    @Test func theReadableRowsUseTheGivenNamesInTheirOrderAndLeaveOutWhatOnlyTheModelNeeds() throws {
        let fields = [
            JSONField(key: "markdown", label: "正文"), JSONField(key: "text", label: "正文"), JSONField(key: "author", label: "作者"), JSONField(key: "likes", label: "喜欢"),
            JSONField(key: "url", label: "网址"), JSONField(key: "retrievedAt", label: "取回时间"),
            JSONField(key: "notice", label: "提醒", role: .model), JSONField(key: "offset", label: "从哪里开始", role: .model), JSONField(key: "truncated", label: "没读完", role: .model),
        ]
        let rows = JSONRow.rows(of: try #require(JSONNode.document(tweet)).unpacked, fields: fields)
        #expect(rows.map(\.name) == [.label("正文"), .label("网址"), .label("取回时间"), .label("provider")])
        guard case .group(let page) = rows[0].value, case .group(let tweet) = page.last?.value else {
            Issue.record("the packed page has no rows")
            return
        }
        #expect(tweet.map(\.name) == [.label("正文"), .label("作者"), .label("喜欢")])
        #expect(tweet[0].value == .text("你好\n世界"))
        #expect(rows[1].value == .link(try #require(URL(string: "https://api.example.com/status/1"))))
        #expect(rows[2].value == .moment(try Date("2026-12-21T02:53:00Z", strategy: .iso8601)))
        #expect(Set(rows.map(\.id)).count == rows.count)
    }

    @Test func emptyValuesTakeNoRowAndListItemsAreNamedByTheirTitle() throws {
        let rows = JSONRow.rows(of: try #require(JSONNode.document(#"{"a":null,"b":"","c":[],"d":{"e":" "},"f":["x","y"],"g":[{"title":"第一条","n":1},{"n":2}],"h":false}"#)))
        #expect(rows.map(\.name) == [.label("f"), .label("g"), .label("h")])
        #expect(rows[0].value == .text("x\ny"))
        guard case .group(let items) = rows[1].value else {
            Issue.record("a list of objects has no rows")
            return
        }
        #expect(items.map(\.name) == [.label("第一条"), .item(2)])
        #expect(rows[2].value == .flag(false))
    }

    @Test func whereItCameFromStandsApartAndTheOnlyGroupOpensByItself() throws {
        let fields = [JSONField(key: "text", label: "正文"), JSONField(key: "url", label: "网址", role: .origin), JSONField(key: "notice", label: "", role: .model), JSONField(key: "offset", label: "", role: .model), JSONField(key: "truncated", label: "", role: .model)]
        let reading = try #require(JSONReading.of(tweet, fields: fields))
        #expect(reading.origin.map(\.name) == [.label("网址")])
        #expect(reading.content.map(\.name) == [.label("retrievedAt"), .label("provider"), .label("markdown")])
        let packed = try #require(JSONReading.of(#"{"url":"https://a.example","notice":"资料","markdown":"{\"tweet\":{\"text\":\"你好\",\"likes\":12}}"}"#, fields: fields))
        #expect(packed.content.map(\.name) == [.label("正文"), .label("likes")])
        #expect(!packed.isCut)
        #expect(packed.hidesDetail)
        #expect(JSONReading.of(#"{"url":"https://a.example"}"#)?.hidesDetail == false)
        #expect(JSONReading.of(#"{"text":"第一"# + JSONNode.cutMark)?.isCut == true)
    }

    @Test func aDocumentWithNothingForThePersonIsNotReadableAndPlainWordsAreNotRead() throws {
        let onlyModel = try #require(JSONReading.of(#"{"notice":"资料","items":[]}"#, fields: [JSONField(key: "notice", label: "", role: .model)]))
        #expect(!onlyModel.isReadable)
        #expect(JSONReading.of("晴，21°C") == nil)
    }

    @Test func aFieldWithARoleThisVersionDoesNotKnowIsStillShown() throws {
        let field = try JSONDecoder().decode(JSONField.self, from: Data(#"{"key":"a","label":"甲","role":"later"}"#.utf8))
        #expect(field == JSONField(key: "a", label: "甲"))
    }

    @Test func onlyJSONWithoutAnyIndentationIsLaidOut() {
        #expect(JSONNode.laidOut(#"{"a":[1,2]}"#) == "{\n  \"a\": [\n    1,\n    2\n  ]\n}")
        #expect(JSONNode.laidOut("{\n  \"a\": [1, 2]\n}") == nil)
        #expect(JSONNode.laidOut("let a = 1") == nil)
        #expect(JSONNode.laidOut("{}") == nil)
    }
}
