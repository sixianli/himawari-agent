#if os(iOS)
import Foundation
import HimawariCore
import HimawariPhotos
import Photos

@MainActor
public final class PhotosCollector: NSObject, SenseCollector {
    public let item = SenseItem.photos
    static let settleSeconds: TimeInterval = 2
    public private(set) var changesNoticed = 0
    private var registered = false
    private var tidying: Task<Void, Never>?

    override public init() {
        super.init()
    }

    public func authorization() async -> SenseAuthorization {
        PhotoLibrary.authorization()
    }

    public func requestAuthorization() async -> SenseAuthorization {
        await PhotoLibrary.requestAuthorization()
    }

    public func start(_ sink: SenseSink) {
        if !registered {
            PHPhotoLibrary.shared().register(self)
            registered = true
        }
        PhotoReadingTask.begin()
        tidy()
    }

    public func stop() {
        if registered { PHPhotoLibrary.shared().unregisterChangeObserver(self) }
        registered = false
        tidying?.cancel()
        tidying = nil
    }

    private func libraryChanged() {
        changesNoticed += 1
        tidy()
    }

    private func tidy() {
        tidying?.cancel()
        tidying = Task {
            try? await Task.sleep(for: .seconds(Self.settleSeconds))
            guard !Task.isCancelled, let file = try? PhotoReadingTask.file() else { return }
            await PhotoReading.forgetDeleted(file)
        }
    }
}

extension PhotosCollector: PHPhotoLibraryChangeObserver {
    public nonisolated func photoLibraryDidChange(_ changeInstance: PHChange) {
        Task { @MainActor in libraryChanged() }
    }
}
#endif
