#if canImport(PDFKit) && canImport(Vision)
import CoreGraphics
import Foundation
import HimawariCore
import HimawariPhotos
import ImageIO
import PDFKit
import UniformTypeIdentifiers
#if canImport(UIKit)
import UIKit
#else
import AppKit
#endif

public struct DocumentReader: FileReading {
    static let longestSide: CGFloat = 2400
    static let textBytesMaximum = 32 << 20

    public init() {}

    public func contents(of file: ListedFile) -> FileContents {
        let ending = (file.address.name as NSString).pathExtension
        guard let type = UTType(filenameExtension: ending) else { return .wordless }
        if file.isPackage { return type.conforms(to: .compositeContent) ? .hidden : .wordless }
        if OfficeText.types.contains(ending.lowercased()) { return .readable }
        if [.pdf, .image, .text].contains(where: type.conforms(to:)) { return .readable }
        return [.compositeContent, .spreadsheet, .presentation].contains(where: type.conforms(to:)) ? .hidden : .wordless
    }

    public func words(in file: URL, isStopped: () -> Bool) throws -> FileWords {
        let ending = file.pathExtension.lowercased()
        guard let type = UTType(filenameExtension: ending) else { return .unreadable }
        if type.conforms(to: .image) { return try picture(file) }
        let data = try Data(contentsOf: file, options: .mappedIfSafe)
        if OfficeText.types.contains(ending) { return OfficeText.read(data, type: ending).map(FileWords.read) ?? .unreadable }
        if type.conforms(to: .pdf) { return try pages(data, isStopped) }
        guard data.count <= Self.textBytesMaximum else { return .unreadable }
        return plain(data, type).map(FileWords.read) ?? .unreadable
    }

    private func plain(_ data: Data, _ type: UTType) -> String? {
        if type.conforms(to: .rtf) {
            return try? NSAttributedString(data: data, options: [.documentType: NSAttributedString.DocumentType.rtf], documentAttributes: nil).string
        }
        guard let text = decoded(data) else { return nil }
        guard type.conforms(to: .html) else { return text }
        return text.replacingOccurrences(of: "<[^>]+>", with: " ", options: .regularExpression)
    }

    private func decoded(_ data: Data) -> String? {
        if let text = String(data: data, encoding: .utf8) { return text }
        var text: NSString?
        let encoding = NSString.stringEncoding(for: data, encodingOptions: [.allowLossyKey: false], convertedString: &text, usedLossyConversion: nil)
        return encoding == 0 ? nil : text as String?
    }

    private func picture(_ file: URL) throws -> FileWords {
        let data = try Data(contentsOf: file, options: .mappedIfSafe)
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: Self.longestSide,
        ]
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return .unreadable }
        return .read(try PhotoReader.wordsBlockingThisThread(in: image))
    }

    private func pages(_ data: Data, _ isStopped: () -> Bool) throws -> FileWords {
        guard let document = PDFDocument(data: data), !document.isLocked else { return .unreadable }
        var text: [String] = []
        for index in 0 ..< document.pageCount {
            guard !isStopped() else { throw CancellationError() }
            let words = try autoreleasepool { try page(document.page(at: index)) }
            if !words.isEmpty { text.append(words) }
        }
        return .read(text.joined(separator: "\n"))
    }

    private func page(_ page: PDFPage?) throws -> String {
        guard let page else { return "" }
        if let words = page.string, words.contains(where: { !$0.isWhitespace }) { return words }
        guard let drawing = page.pageRef else { return "" }
        return try drawn(drawing).map { try PhotoReader.wordsBlockingThisThread(in: $0) } ?? ""
    }

    private func drawn(_ page: CGPDFPage) -> CGImage? {
        let box = page.getBoxRect(.cropBox).size
        let shape = page.rotationAngle % 180 == 0 ? box : CGSize(width: box.height, height: box.width)
        guard shape.width > 0, shape.height > 0 else { return nil }
        let scale = Self.longestSide / max(shape.width, shape.height)
        guard let context = CGContext(
            data: nil, width: max(Int(shape.width * scale), 1), height: max(Int(shape.height * scale), 1), bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
        ) else { return nil }
        context.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: context.width, height: context.height))
        context.scaleBy(x: scale, y: scale)
        context.concatenate(page.getDrawingTransform(.cropBox, rect: CGRect(origin: .zero, size: shape), rotate: 0, preserveAspectRatio: true))
        context.drawPDFPage(page)
        return context.makeImage()
    }
}
#endif
