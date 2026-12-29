#if os(iOS)
import CoreLocation
import Foundation
import HimawariCore
import UIKit

public enum PhotoFindError: Error, Equatable {
    case locked
    case missing
    case unreadable
}

public struct PhotoFinder: Sendable {
    static let shownAtOnce = 12
    static let readingTime: Duration = .seconds(7)
    static let sheetPatience: Duration = .seconds(4)
    static let viewPatience: Duration = .seconds(12)
    static let viewSide: CGFloat = 2048
    static let viewQuality: CGFloat = 0.8
    static let excerptScalars = 300
    static let openedTextScalars = 8000

    private let catalog: URL
    private let sender: DeviceActionFileSending

    public init(catalog: URL, sender: DeviceActionFileSending) {
        self.catalog = catalog
        self.sender = sender
    }

    public func find(_ question: PhotoQuestion, for actionId: String) async throws -> JSONObject {
        var answer: JSONObject = [:]
        if PhotoLibrary.authorization() == .limited { answer["onlySelected"] = .bool(true) }
        let locked = await PhotoLibrary.isLocked()
        if locked { answer["locked"] = .bool(true) }
        var photos = PhotoLibrary.newestFirst(from: question.from, to: question.to, kind: question.kind)
        if locked, photos.isEmpty, PhotoLibrary.newestFirst().isEmpty { throw PhotoFindError.locked }
        if let near = question.near {
            guard let place = await PhotoLibrary.place(named: near) else {
                answer["placeNotFound"] = .bool(true)
                return Self.nothing(answer)
            }
            let placed = photos.filter { $0.asset.location != nil }
            if placed.count < photos.count { answer["withoutPlace"] = .number(Double(photos.count - placed.count)) }
            photos = placed.filter { $0.asset.location.map { place.contains($0.coordinate) } ?? false }
        }
        var matches: [String: PhotoMatch] = [:]
        var texts: [String: String] = [:]
        let database = try PhotoCatalog(creatingAt: catalog)
        if question.looksInside {
            let names = question.scenes.isEmpty ? [] : try PhotoReader.sceneNames()
            let scenes = PhotoSearch.scenes(question.scenes, in: names)
            if !scenes.unknown.isEmpty {
                answer["unknownScenes"] = .strings(scenes.unknown)
                answer["sceneNames"] = .strings(names)
            }
            guard !question.words.isEmpty || !scenes.known.isEmpty else { return Self.nothing(answer) }
            answer["unread"] = .number(Double(try await readNow(photos, into: database)))
            matches = try database.matches(words: question.words, scenes: scenes.known)
            let byId = Dictionary(photos.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
            photos = PhotoSearch.order(newestFirst: photos.map(\.id), matches: matches).compactMap { byId[$0] }
        }
        let shown = Array(photos.dropFirst(question.skip).prefix(Self.shownAtOnce))
        for photo in shown { texts[photo.id] = try database.text(of: photo.id) }
        let pictures = await Self.thumbnails(shown)
        if locked, !shown.isEmpty, pictures.allSatisfy({ $0 == nil }) { throw PhotoFindError.locked }
        if let sheet = PhotoSheet.draw(pictures.enumerated().map { (question.skip + $0.offset + 1, $0.element) }) {
            try await sender.send(ChatFileInMemory(sheet), as: .sheet, named: "photos.jpg", for: actionId)
        }
        answer["found"] = .number(Double(photos.count))
        answer["photos"] = .array(shown.enumerated().map { index, photo in
            .object(Self.described(photo, number: question.skip + index + 1, match: matches[photo.id], text: texts[photo.id], words: question.words))
        })
        return answer
    }

    public func open(_ id: String, for actionId: String) async throws -> JSONObject {
        let locked = await PhotoLibrary.isLocked()
        guard let photo = PhotoLibrary.asset(id) else { throw locked && PhotoLibrary.newestFirst().isEmpty ? PhotoFindError.locked : PhotoFindError.missing }
        let picture = await PhotoLibrary.picture(photo, longest: Self.viewSide, network: true, patience: Self.viewPatience)
        guard let image = picture.image, let view = image.jpegData(compressionQuality: Self.viewQuality) else {
            throw locked ? PhotoFindError.locked : PhotoFindError.unreadable
        }
        try await sender.send(ChatFileInMemory(view), as: .view, named: "photo.jpg", for: actionId)
        var answer: JSONObject = ["photo": .object(Self.described(photo))]
        if locked { answer["locked"] = .bool(true) }
        if case .rough = picture { answer["rough"] = .bool(true) }
        let words: String
        if case .ready = picture, let readout = await PhotoReading.read(photo, network: false).readout {
            words = readout.text
            try PhotoCatalog(creatingAt: catalog).keep(readout, for: photo.mark)
        } else {
            words = try PhotoCatalog(creatingAt: catalog).text(of: id) ?? ""
        }
        if !words.isEmpty { answer["words"] = .string(TextBudget.scalarPrefix(words, limit: Self.openedTextScalars)) }
        if photo.kind != .video, await !bringOriginal(photo, for: actionId) { answer["originalMissing"] = .bool(true) }
        return answer
    }

    private func bringOriginal(_ photo: PhotoAsset, for actionId: String) async -> Bool {
        guard let original = try? await PhotoLibrary.original(photo) else { return false }
        defer { try? FileManager.default.removeItem(at: original.file.deletingLastPathComponent()) }
        guard let bytes = try? original.file.resourceValues(forKeys: [.fileSizeKey]).fileSize else { return false }
        do {
            try await sender.send(ChatFileOnDisk(path: original.file.path, count: bytes), as: .original, named: original.name, for: actionId)
            return true
        } catch {
            return false
        }
    }

    private func readNow(_ photos: [PhotoAsset], into database: PhotoCatalog) async throws -> Int {
        let known = try database.versions()
        let waiting = photos.filter { known[$0.id] == nil }
        var read = 0
        let started = ContinuousClock.now
        for start in stride(from: 0, to: waiting.count, by: PhotoReading.atOnce) {
            guard started.duration(to: .now) < Self.readingTime, !Task.isCancelled else { break }
            for result in await PhotoReading.read(waiting[start ..< min(start + PhotoReading.atOnce, waiting.count)], network: false) {
                guard let readout = result.readout else { continue }
                try database.keep(readout, for: result.mark)
                read += 1
            }
        }
        return waiting.count - read
    }

    private static func thumbnails(_ photos: [PhotoAsset]) async -> [UIImage?] {
        await withTaskGroup(of: (Int, UIImage?).self) { group in
            for (index, photo) in photos.enumerated() {
                group.addTask { (index, await PhotoLibrary.picture(photo, longest: PhotoGrid.cell, network: true, patience: sheetPatience).image) }
            }
            var images = [UIImage?](repeating: nil, count: photos.count)
            for await (index, image) in group { images[index] = image }
            return images
        }
    }

    private static func nothing(_ answer: JSONObject) -> JSONObject {
        answer.merging(["found": .number(0), "photos": .array([])]) { $1 }
    }

    private static func described(_ photo: PhotoAsset, number: Int? = nil, match: PhotoMatch? = nil, text: String? = nil, words: [String] = []) -> JSONObject {
        var item: JSONObject = ["photoId": .string(photo.id), "kind": .string(photo.kind.rawValue)]
        if let number { item["number"] = .number(Double(number)) }
        if let taken = photo.asset.creationDate { item["takenAt"] = .string(DeviceActionTime.localText(taken)) }
        if let match, !match.words.isEmpty { item["matchedWords"] = .strings(match.words) }
        if let match, !match.scenes.isEmpty { item["matchedScenes"] = .strings(match.sceneNames) }
        if let text, !text.isEmpty { item["text"] = .string(PhotoSearch.excerpt(text, around: words, limit: excerptScalars)) }
        return item
    }
}
#endif
