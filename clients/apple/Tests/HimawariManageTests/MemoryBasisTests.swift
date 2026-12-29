import Foundation
import XCTest
@testable import HimawariManage

final class MemoryBasisTests: XCTestCase {
    private func item(inference: Bool = false, importBatchId: String? = nil, quotes: [String?] = [], savedBy: String? = nil, origin: String? = "owner") throws -> MemoryItem {
        func json(_ value: String?) -> String {
            guard let value else { return "null" }
            return String(decoding: try! JSONEncoder().encode(value), as: UTF8.self)
        }
        let history = quotes.enumerated().map { index, quote in
            #"{"historyId":\#(index + 1),"kind":"created","text":"对花生过敏","quote":\#(json(quote)),"sourceThreadId":null,"sourceDeleted":false,"at":"2026-10-21T03:00:00.000Z"}"#
        }
        let body = #"{"memoryId":"memory-1","revision":2,"text":"对花生过敏","inference":\#(inference),"sourceThreadId":null,"sourceRefs":[],"category":"health","subCategory":null,"status":"active","recordedAt":"2026-10-21T03:00:00.000Z","lastUsedAt":null,"importBatchId":\#(json(importBatchId)),"savedBy":\#(json(savedBy)),"origin":\#(json(origin)),"history":[\#(history.joined(separator: ","))]}"#
        return try JSONDecoder().decode(MemoryItem.self, from: Data(body.utf8))
    }

    private func file(_ id: String = "batch-1", source: String = "codex", fileName: String? = nil) -> MemoryImport {
        MemoryImport(batchId: id, source: source, itemCount: 86, fileName: fileName, createdAt: "2026-12-13T03:00:00.000Z", undone: false)
    }

    func testSaidUsesTheFirstQuoteFromHistory() throws {
        let basis = MemoryOrganizer.basis(try item(quotes: [nil, "我花生过敏"]), imports: [])
        guard case .said(let date, let quote) = basis else { return XCTFail("\(basis)") }
        XCTAssertNotNil(date)
        XCTAssertEqual(quote, "我花生过敏")
    }

    func testSaidWithoutAQuoteHasNoQuote() throws {
        let basis = MemoryOrganizer.basis(try item(), imports: [])
        guard case .said(_, let quote) = basis else { return XCTFail("\(basis)") }
        XCTAssertNil(quote)
    }

    func testInferredAndImportedAreNotSaid() throws {
        XCTAssertEqual(MemoryOrganizer.basis(try item(inference: true, quotes: ["我花生过敏"], origin: "inferred"), imports: []), .inferred)
        XCTAssertEqual(
            MemoryOrganizer.basis(
                try item(importBatchId: "batch-1", quotes: ["我花生过敏"], origin: "import"),
                imports: [file()]
            ),
            .imported(source: "codex")
        )
    }

    func testWhatAnAgentSavedNamesThatAgentInsteadOfTheOwner() throws {
        let saved = try item(quotes: ["我花生过敏"], savedBy: "Claude Code", origin: "agent")
        XCTAssertEqual(MemoryOrganizer.basis(saved, imports: []), .savedBy(agent: "Claude Code"))
    }

    func testAMemoryTheOwnerSaidStaysTheirsEvenWhenAFileImportOnceHeldIt() throws {
        let provenance = MemoryOrganizer.provenance(try item(importBatchId: "batch-1"), imports: [file()])
        guard case .toldBy = provenance else { return XCTFail("\(provenance)") }
    }

    func testWhatCameFromOutsideIsNeverShownAsSaidByTheOwner() throws {
        for name in ["file", "mail", "web", "app", "document", "perception", "outside", "unchecked", "reminder"] {
            let basis = MemoryOrganizer.basis(try item(quotes: ["我花生过敏"], origin: name), imports: [])
            guard case .written(let origin, _, let quote) = basis else { XCTFail("\(name): \(basis)"); continue }
            XCTAssertEqual(origin.rawValue, name)
            XCTAssertEqual(quote, "我花生过敏")
            XCTAssertFalse(M.basis(basis).hasPrefix(M.toldBy(nil)), name)
        }
    }

    func testASourceTheAppDoesNotKnowIsShownAsNotCheckedRatherThanSaidByTheOwner() throws {
        for name in [nil, "somewhere-new"] {
            let provenance = MemoryOrganizer.provenance(try item(origin: name), imports: [])
            guard case .written(.unchecked, _) = provenance else { XCTFail("\(provenance)"); continue }
        }
    }

    func testNeverUsedIsSaidPlainly() {
        XCTAssertEqual(M.lastUsed(nil), M.neverUsed)
    }
}
