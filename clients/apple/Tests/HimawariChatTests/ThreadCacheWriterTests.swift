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

    @Test func aScheduledSaveLandsOnDiskAfterItSettles() async {
        let store = MemoryLocalStore()
        let cache = ThreadCache(store: store)
        let writer = ThreadCacheWriter(cache: cache)
        let started = ContinuousClock.now
        writer.save(snapshot("a"))
        await writer.scheduledSave()
        #expect(ContinuousClock.now - started >= ThreadCacheWriter.settle)
        #expect(cache.load().texts == ["text:1": "a"])
    }
}
