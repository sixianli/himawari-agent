import Foundation
import SwiftUI
import UniformTypeIdentifiers

public enum FileType {
    private static let ordered: [(UTType, IconName)] = [
        (.pdf, .filePdf),
        (.image, .photo),
        (.audio, .fileAudio),
        (.audiovisualContent, .fileVideo),
        (.html, .fileHtml),
        (.sourceCode, .fileCode),
        (.json, .fileCode),
        (.xml, .fileCode),
        (.spreadsheet, .fileSpreadsheet),
        (.commaSeparatedText, .fileSpreadsheet),
        (.tabSeparatedText, .fileSpreadsheet),
        (.presentation, .filePresentation),
        (.compositeContent, .fileText),
        (.archive, .fileArchive),
        (.rtf, .fileText),
        (.plainText, .filePlain),
        (.text, .fileText),
    ]

    public static var icons: [IconName] { ordered.map(\.1) + [.fileGeneric] }

    public static func icon(forName name: String, mimeType: String? = nil) -> IconName {
        guard let type = type(forName: name, mimeType: mimeType) else { return .fileGeneric }
        return ordered.first { type.conforms(to: $0.0) }?.1 ?? .fileGeneric
    }

    public static func label(forName name: String) -> String? {
        let ext = (name as NSString).pathExtension
        return ext.isEmpty ? nil : ext.uppercased()
    }

    public static func describe(name: String, bytes: Int?) -> String {
        let size = bytes.map { ByteCountFormatter.string(fromByteCount: Int64($0), countStyle: .file) }
        return [label(forName: name), size].compactMap { $0 }.joined(separator: " · ")
    }

    static func type(forName name: String, mimeType: String?) -> UTType? {
        let ext = (name as NSString).pathExtension
        if !ext.isEmpty, let type = UTType(filenameExtension: ext.lowercased()), !type.isDynamic { return type }
        if let mimeType, let type = UTType(mimeType: mimeType), !type.isDynamic { return type }
        return nil
    }
}

public struct FileTypeTile: View {
    private let name: String
    private let mimeType: String?
    @ScaledMetric(relativeTo: .body) private var side = DesignTokens.Chat.fileTile

    public init(name: String, mimeType: String? = nil) {
        self.name = name
        self.mimeType = mimeType
    }

    public var body: some View {
        Icon(FileType.icon(forName: name, mimeType: mimeType), size: DesignTokens.IconSize.listRow)
        .foregroundStyle(Color.hmText)
        .frame(width: side, height: side)
        .background(Color.hmBackground, in: RoundedRectangle(cornerRadius: DesignTokens.Chat.fileTileRadius, style: .continuous))
        .accessibilityHidden(true)
    }
}
