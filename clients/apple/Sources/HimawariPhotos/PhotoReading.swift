#if os(iOS)
import BackgroundTasks
import Foundation
import HimawariCore
import Network
import UIKit

struct PhotoReadResult: Sendable {
    let mark: PhotoMark
    let readout: PhotoReadout?
}

public enum PhotoReading {
    static let longestSide: CGFloat = 2400
    static let atOnce = 3
    static let downloadPatience: Duration = .seconds(30)
    static let localPatience: Duration = .seconds(5)
    static let downloadsBeforeGivingUp = 3

    static func read(_ photo: PhotoAsset, network: Bool) async -> PhotoReadResult {
        switch await PhotoLibrary.picture(photo, longest: longestSide, network: network, patience: network ? downloadPatience : localPatience) {
        case let .ready(image):
            guard let picture = image.cgImage else { return PhotoReadResult(mark: photo.mark, readout: PhotoReadout(text: "", scenes: [:])) }
            let readout = try? await PhotoReader.read(picture, orientation: CGImagePropertyOrientation(image.imageOrientation))
            return PhotoReadResult(mark: photo.mark, readout: readout ?? PhotoReadout(text: "", scenes: [:]))
        case .unreadable:
            return PhotoReadResult(mark: photo.mark, readout: PhotoReadout(text: "", scenes: [:]))
        case .inCloud, .rough:
            return PhotoReadResult(mark: photo.mark, readout: nil)
        }
    }

    static func read(_ photos: ArraySlice<PhotoAsset>, network: Bool) async -> [PhotoReadResult] {
        await withTaskGroup(of: (Int, PhotoReadResult).self) { group in
            for (index, photo) in photos.enumerated() {
                group.addTask { (index, await read(photo, network: network)) }
            }
            var results: [(Int, PhotoReadResult)] = []
            for await result in group { results.append(result) }
            return results.sorted { $0.0 < $1.0 }.map(\.1)
        }
    }

    static func plan(_ catalog: PhotoCatalog) throws -> (plan: PhotoReadingPlan, photos: [String: PhotoAsset]) {
        let all = PhotoLibrary.newestFirst()
        let plan = PhotoReadingPlan(newestFirst: all.map(\.mark), read: try catalog.versions())
        return (plan, Dictionary(all.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first }))
    }

    static func status(_ file: URL) async -> PhotoReadingStatus? {
        guard PhotoLibrary.authorization().permitsReading, let catalog = try? PhotoCatalog.existing(at: file) else { return nil }
        guard let missing = try? plan(catalog).plan.missing.count, let readBackTo = try? catalog.readBackTo() else {
            return .notStarted
        }
        return PhotoReadingStatus(missing: missing, readBackTo: readBackTo)
    }

    public static func forgetDeleted(_ file: URL) async {
        let seesEverything = await seesEveryPhoto()
        guard let catalog = try? PhotoCatalog.existing(at: file), let read = try? plan(catalog) else { return }
        try? catalog.forget(read.plan.deleted(seesEverything: seesEverything))
    }

    private static func seesEveryPhoto() async -> Bool {
        guard PhotoLibrary.authorization() == .allowed else { return false }
        return await !PhotoLibrary.isLocked()
    }

    static func readBack(_ file: URL) async -> Bool {
        guard PhotoLibrary.authorization().permitsReading else { return true }
        do {
            let seesEverything = await seesEveryPhoto()
            guard let catalog = try PhotoCatalog.existing(at: file) else { return true }
            let (plan, photos) = try plan(catalog)
            try catalog.forget(plan.deleted(seesEverything: seesEverything))
            var network = await onFreeNetwork()
            var unbroken = true
            var failedDownloads = 0
            let waiting = (plan.missing + plan.changed).compactMap { photos[$0.asset] }
            let missing = Set(plan.missing.map(\.asset))
            for start in stride(from: 0, to: waiting.count, by: atOnce) {
                guard !Task.isCancelled else { return false }
                let results = await read(waiting[start ..< min(start + atOnce, waiting.count)], network: network)
                guard PhotoCatalog.exists(at: file) else { return true }
                for result in results {
                    guard let readout = result.readout else {
                        unbroken = false
                        failedDownloads += 1
                        if failedDownloads >= downloadsBeforeGivingUp { network = false }
                        continue
                    }
                    failedDownloads = 0
                    try catalog.keep(readout, for: result.mark)
                    if unbroken, missing.contains(result.mark.asset), let taken = result.mark.taken { try catalog.reached(taken) }
                }
            }
            return true
        } catch {
            return false
        }
    }

    private static func onFreeNetwork() async -> Bool {
        let monitor = NWPathMonitor()
        defer { monitor.cancel() }
        for await path in monitor {
            return path.status == .satisfied && !path.isExpensive && !path.isConstrained
        }
        return false
    }
}

public enum PhotoReadingTask {
    static let identifier = (Bundle.main.bundleIdentifier ?? "himawari") + ".read-photos"

    private struct Running: @unchecked Sendable {
        let task: BGTask
    }

    public static func file() throws -> URL {
        PhotoCatalog.location(under: try FileLocalStore.applicationSupportDirectory(named: FileLocalStore.deviceName))
    }

    public static func install() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: nil) { @Sendable task in
            run(Running(task: task))
        }
    }

    public static func schedule() {
        guard let file = try? file(), PhotoCatalog.exists(at: file) else { return }
        let request = BGProcessingTaskRequest(identifier: identifier)
        request.requiresExternalPower = true
        try? BGTaskScheduler.shared.submit(request)
    }

    public static func begin() {
        guard let file = try? file(), (try? PhotoCatalog(creatingAt: file)) != nil else { return }
        schedule()
    }

    public static func forgetEverything() {
        BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: identifier)
        if let file = try? file() { PhotoCatalog.remove(at: file) }
    }

    public static func status() async -> PhotoReadingStatus? {
        guard let file = try? file() else { return nil }
        return await PhotoReading.status(file)
    }

    private static func run(_ running: Running) {
        schedule()
        let work = Task {
            guard let file = try? file() else { return running.task.setTaskCompleted(success: false) }
            running.task.setTaskCompleted(success: await PhotoReading.readBack(file))
        }
        running.task.expirationHandler = { work.cancel() }
    }
}

extension CGImagePropertyOrientation {
    init(_ orientation: UIImage.Orientation) {
        self = switch orientation {
        case .up: .up
        case .upMirrored: .upMirrored
        case .down: .down
        case .downMirrored: .downMirrored
        case .left: .left
        case .leftMirrored: .leftMirrored
        case .right: .right
        case .rightMirrored: .rightMirrored
        @unknown default: .up
        }
    }
}
#endif
