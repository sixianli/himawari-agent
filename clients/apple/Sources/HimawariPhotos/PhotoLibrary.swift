#if os(iOS)
import CoreLocation
import Foundation
import HimawariCore
import Photos
import UIKit

struct PhotoAsset: @unchecked Sendable {
    let asset: PHAsset

    var id: String { asset.localIdentifier }

    var kind: PhotoKind {
        if asset.mediaType == .video { return .video }
        return asset.mediaSubtypes.contains(.photoScreenshot) ? .screenshot : .photo
    }

    var mark: PhotoMark {
        PhotoMark(asset: id, taken: asset.creationDate, version: (asset.modificationDate ?? asset.creationDate)?.timeIntervalSince1970 ?? 0)
    }
}

enum PhotoPicture: Sendable {
    case ready(UIImage)
    case rough(UIImage)
    case inCloud
    case unreadable

    var image: UIImage? {
        switch self {
        case let .ready(image), let .rough(image): image
        case .inCloud, .unreadable: nil
        }
    }
}

public enum PhotoLibrary {
    public static func authorization() -> SenseAuthorization {
        map(PHPhotoLibrary.authorizationStatus(for: .readWrite))
    }

    public static func sheet(of ids: [String], numberedFrom first: Int) async -> Data? {
        guard [.allowed, .limited].contains(authorization()) else { return nil }
        let photos = ids.map(asset)
        guard photos.contains(where: { $0 != nil }) else { return nil }
        let pictures = await thumbnails(photos, patience: redrawPatience)
        guard pictures.contains(where: { $0 != nil }) else { return nil }
        return PhotoSheet.draw(pictures.enumerated().map { (first + $0.offset, $0.element) })
    }

    public static func requestAuthorization() async -> SenseAuthorization {
        map(await PHPhotoLibrary.requestAuthorization(for: .readWrite))
    }

    @MainActor
    static func isLocked() -> Bool {
        !UIApplication.shared.isProtectedDataAvailable
    }

    static func map(_ status: PHAuthorizationStatus) -> SenseAuthorization {
        switch status {
        case .notDetermined: .notAsked
        case .authorized: .allowed
        case .limited: .limited
        case .restricted: .restricted
        case .denied: .denied
        @unknown default: .denied
        }
    }

    static func newestFirst(from: Date? = nil, to: Date? = nil, kind: PhotoKind? = nil) -> [PhotoAsset] {
        var conditions = [NSPredicate(format: "mediaType == %d OR mediaType == %d", PHAssetMediaType.image.rawValue, PHAssetMediaType.video.rawValue)]
        if let from { conditions.append(NSPredicate(format: "creationDate >= %@", from as NSDate)) }
        if let to { conditions.append(NSPredicate(format: "creationDate < %@", to as NSDate)) }
        switch kind {
        case .video:
            conditions.append(NSPredicate(format: "mediaType == %d", PHAssetMediaType.video.rawValue))
        case .photo, .screenshot:
            conditions.append(NSPredicate(format: "mediaType == %d", PHAssetMediaType.image.rawValue))
        case nil:
            break
        }
        let options = PHFetchOptions()
        options.predicate = NSCompoundPredicate(andPredicateWithSubpredicates: conditions)
        options.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: false)]
        let fetched = PHAsset.fetchAssets(with: options)
        var assets: [PhotoAsset] = []
        assets.reserveCapacity(fetched.count)
        fetched.enumerateObjects { asset, _, _ in
            let found = PhotoAsset(asset: asset)
            if kind == nil || found.kind == kind { assets.append(found) }
        }
        return assets
    }

    static func asset(_ id: String) -> PhotoAsset? {
        PHAsset.fetchAssets(withLocalIdentifiers: [id], options: nil).firstObject.map(PhotoAsset.init)
    }

    static func picture(_ photo: PhotoAsset, longest: CGFloat, network: Bool, patience: Duration) async -> PhotoPicture {
        let options = PHImageRequestOptions()
        options.deliveryMode = .opportunistic
        options.resizeMode = .fast
        options.isNetworkAccessAllowed = network
        let (arrivals, sender) = AsyncStream.makeStream(of: PhotoPicture.self)
        let request = PHImageManager.default().requestImage(
            for: photo.asset,
            targetSize: CGSize(width: longest, height: longest),
            contentMode: .aspectFit,
            options: options
        ) { @Sendable image, info in
            let rough = info?[PHImageResultIsDegradedKey] as? Bool ?? false
            let away = info?[PHImageResultIsInCloudKey] as? Bool ?? false
            if let image {
                sender.yield(rough ? .rough(image) : .ready(image))
            } else if !rough {
                sender.yield(away ? .inCloud : .unreadable)
            }
            if !rough { sender.finish() }
        }
        let limit = Task {
            try await Task.sleep(for: patience)
            sender.finish()
        }
        var best = PhotoPicture.inCloud
        for await arrival in arrivals where arrival.image != nil || best.image == nil { best = arrival }
        limit.cancel()
        PHImageManager.default().cancelImageRequest(request)
        return best
    }

    static func thumbnails(_ photos: [PhotoAsset?], patience: Duration) async -> [UIImage?] {
        await withTaskGroup(of: (Int, UIImage?).self) { group in
            for (index, photo) in photos.enumerated() {
                guard let photo else { continue }
                group.addTask { (index, await picture(photo, longest: PhotoGrid.cell, network: true, patience: patience).image) }
            }
            var images = [UIImage?](repeating: nil, count: photos.count)
            for await (index, image) in group { images[index] = image }
            return images
        }
    }

    static func original(_ photo: PhotoAsset) async throws -> (file: URL, name: String)? {
        guard photo.kind != .video else { return nil }
        let resources = PHAssetResource.assetResources(for: photo.asset)
        guard let source = resources.first(where: { $0.type == .fullSizePhoto }) ?? resources.first(where: { $0.type == .photo }) else { return nil }
        let taken = resources.first { $0.type == .photo }?.originalFilename ?? source.originalFilename
        let name = ((taken as NSString).deletingPathExtension as NSString)
            .appendingPathExtension((source.originalFilename as NSString).pathExtension) ?? taken
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("photo-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let file = folder.appendingPathComponent("original")
        let options = PHAssetResourceRequestOptions()
        options.isNetworkAccessAllowed = true
        do {
            try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, Error>) in
                PHAssetResourceManager.default().writeData(for: source, toFile: file, options: options) { @Sendable error in
                    if let error { done.resume(throwing: error) } else { done.resume() }
                }
            }
        } catch {
            try? FileManager.default.removeItem(at: folder)
            throw error
        }
        return (file, name)
    }

    static func place(named name: String) async -> CLCircularRegion? {
        let found: CLLocation?
        let radius: Double
        do {
            let placemark = try await CLGeocoder().geocodeAddressString(name).first
            found = placemark?.location
            radius = (placemark?.region as? CLCircularRegion)?.radius ?? 0
        } catch {
            return nil
        }
        return found.map { CLCircularRegion(center: $0.coordinate, radius: max(radius, nearbyMeters), identifier: name) }
    }

    static let nearbyMeters: Double = 1000
    static let redrawPatience: Duration = .seconds(10)
}
#endif
