import Foundation

public enum CoordinatedFileError: Error, Equatable {
    case late
    case taken
}

enum CoordinatedFile {
    static func copy(_ source: URL, to destination: URL, asPackage: Bool, patience: TimeInterval) throws {
        #if canImport(Darwin)
        let coordinator = Coordinator()
        let limit = DispatchWorkItem { coordinator.stop() }
        DispatchQueue.global().asyncAfter(deadline: .now() + patience, execute: limit)
        defer { limit.cancel() }
        try coordinator.reading(source, asPackage ? .forUploading : .withoutChanges) { try FileManager.default.copyItem(at: $0, to: destination) }
        #else
        try FileManager.default.copyItem(at: source, to: destination)
        #endif
    }

    static func write(_ source: URL, to destination: URL, replacing: Bool) throws {
        let data = try Data(contentsOf: source)
        try writing(destination, replacing: replacing) { place in
            do {
                try data.write(to: place, options: replacing ? .atomic : .withoutOverwriting)
            } catch let error as CocoaError where error.code == .fileWriteFileExists {
                throw CoordinatedFileError.taken
            }
        }
    }

    static func remove(_ url: URL) throws {
        #if canImport(Darwin)
        try Coordinator().writing(url, .forDeleting) { try FileManager.default.removeItem(at: $0) }
        #else
        try FileManager.default.removeItem(at: url)
        #endif
    }

    private static func writing(_ url: URL, replacing: Bool, _ work: (URL) throws -> Void) throws {
        #if canImport(Darwin)
        try Coordinator().writing(url, replacing ? .forReplacing : [], work)
        #else
        try work(url)
        #endif
    }

    #if canImport(Darwin)
    private final class Coordinator: @unchecked Sendable {
        private let coordinator = NSFileCoordinator()
        private let lock = NSLock()
        private var stopped = false

        func stop() {
            lock.withLock { stopped = true }
            coordinator.cancel()
        }

        func reading(_ url: URL, _ options: NSFileCoordinator.ReadingOptions, _ work: (URL) throws -> Void) throws {
            var refused: NSError?
            var result: Result<Void, Error>?
            coordinator.coordinate(readingItemAt: url, options: options, error: &refused) { place in
                result = Result { try work(place) }
            }
            try finish(result, refused)
        }

        func writing(_ url: URL, _ options: NSFileCoordinator.WritingOptions, _ work: (URL) throws -> Void) throws {
            var refused: NSError?
            var result: Result<Void, Error>?
            coordinator.coordinate(writingItemAt: url, options: options, error: &refused) { place in
                result = Result { try work(place) }
            }
            try finish(result, refused)
        }

        private func finish(_ result: Result<Void, Error>?, _ refused: NSError?) throws {
            if let result { return try result.get() }
            if lock.withLock({ stopped }) { throw CoordinatedFileError.late }
            throw refused ?? CocoaError(.fileReadUnknown)
        }
    }
    #endif
}
