public struct AttachReadOutcome: Sendable {
    public let read: [ChatAttachment]
    public let failures: [any Error]
}

public enum AttachReads {
    public static let atOnce = 3

    public static func all<Source: Sendable>(
        _ sources: [Source],
        read: @escaping @Sendable (Source) async throws -> ChatAttachment
    ) async -> AttachReadOutcome {
        let results = await withTaskGroup(of: (Int, Result<ChatAttachment, any Error>).self) { group in
            var waiting = sources.enumerated().makeIterator()
            func startNext() {
                guard let (position, source) = waiting.next() else { return }
                group.addTask {
                    do { return (position, .success(try await read(source))) } catch { return (position, .failure(error)) }
                }
            }
            for _ in 0..<atOnce { startNext() }
            var found = [Result<ChatAttachment, any Error>?](repeating: nil, count: sources.count)
            while let (position, result) = await group.next() {
                found[position] = result
                startNext()
            }
            return found.compactMap { $0 }
        }
        return AttachReadOutcome(
            read: results.compactMap { try? $0.get() },
            failures: results.compactMap { if case let .failure(error) = $0 { error } else { nil } }
        )
    }
}
