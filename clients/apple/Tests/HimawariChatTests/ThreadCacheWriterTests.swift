import Foundation
import HimawariCore
import Testing
@testable import HimawariChat

@MainActor
struct ThreadCacheWriterTests {
    private func snapshot(_ text: String) -> ThreadCacheSnapshot {
        ThreadCacheSnapshot(threads: [], texts: ["text:1": text], details: [:])
    }

    @Test func savingDoesNotEncodeOrWriteOnTheCallersThread() {
        let store = MemoryLocalStore()
        let cache = ThreadCache(store: store)
        let writer = ThreadCacheWriter(cache: cache)
        writer.save(snapshot("a"))
        #expect(store.read(cache.name) == nil)
    }

    @Test func burstsOfSavesWriteOnlyTheLatestSnapshot() async {
        let store = MemoryLocalStore()
        let cache = ThreadCache(store: store)
        let writer = ThreadCacheWriter(cache: cache)
        for text in ["a", "b", "c"] { writer.save(snapshot(text)) }
        await writer.flush()
        #expect(cache.load().texts == ["text:1": "c"])
    }

    @Test func aScheduledSaveLandsOnDiskAfterItSettles() async throws {
        let store = MemoryLocalStore()
        let cache = ThreadCache(store: store)
        let writer = ThreadCacheWriter(cache: cache)
        writer.save(snapshot("a"))
        try await Task.sleep(for: ThreadCacheWriter.settle * 4)
        #expect(cache.load().texts == ["text:1": "a"])
    }
}
