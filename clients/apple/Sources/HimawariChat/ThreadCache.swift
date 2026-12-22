import Foundation
import HimawariCore

struct ThreadCacheSnapshot: Codable, Sendable {
    var threads: [ThreadSummary] = []
    var texts: [String: String] = [:]
    var details: [String: ThreadDetail] = [:]

    static func current(threads: [ThreadSummary], texts: [String: String], details: [String: ThreadDetail]) -> ThreadCacheSnapshot {
        let shown = Set(threads.compactMap(\.titleRef) + details.values.flatMap { detail in
            [detail.thread.titleRef].compactMap { $0 } + detail.messages.map(\.contentRef)
        })
        return ThreadCacheSnapshot(threads: threads, texts: texts.filter { shown.contains($0.key) }, details: details)
    }
}

struct ThreadCache: Sendable {
    let store: LocalStore
    let name = "threads-cache.json"

    func load() -> ThreadCacheSnapshot {
        guard let data = store.read(name), let snapshot = try? JSONDecoder().decode(ThreadCacheSnapshot.self, from: data) else {
            return ThreadCacheSnapshot()
        }
        return snapshot
    }

    func save(_ snapshot: ThreadCacheSnapshot) {
        try? store.write(name, try? JSONEncoder().encode(snapshot))
    }
}

@MainActor
final class ThreadCacheWriter {
    static let settle = Duration.milliseconds(500)

    private let cache: ThreadCache
    private let disk = ThreadCacheDisk()
    private var latest: ThreadCacheSnapshot?
    private var scheduled: Task<Void, Never>?

    init(cache: ThreadCache) {
        self.cache = cache
    }

    func save(_ snapshot: ThreadCacheSnapshot) {
        latest = snapshot
        guard scheduled == nil else { return }
        scheduled = Task { [weak self] in
            try? await Task.sleep(for: Self.settle)
            await self?.flush()
        }
    }

    func scheduledSave() async {
        await scheduled?.value
    }

    func flush() async {
        scheduled = nil
        guard let snapshot = latest else { return }
        latest = nil
        await disk.write(snapshot, to: cache)
    }
}

private actor ThreadCacheDisk {
    func write(_ snapshot: ThreadCacheSnapshot, to cache: ThreadCache) {
        cache.save(snapshot)
    }
}
