import Foundation

public enum HTMLCharset {
    private static let declaredWithin = 1024
    private static let marks: [[UInt8]] = [[0xEF, 0xBB, 0xBF], [0xFE, 0xFF], [0xFF, 0xFE]]

    public static func mustBeTold(for page: Data) -> Bool {
        guard page.contains(where: { $0 >= 0x80 }), !marks.contains(where: { page.starts(with: $0) }) else { return false }
        let opening = String(decoding: page.prefix(declaredWithin), as: UTF8.self)
        guard opening.range(of: #"charset\s*="#, options: [.regularExpression, .caseInsensitive]) == nil else { return false }
        return String(validating: page, as: UTF8.self) != nil
    }

    @concurrent
    public static func untoldPage(at url: URL) async -> Data? {
        guard let page = try? Data(contentsOf: url, options: .mappedIfSafe), mustBeTold(for: page) else { return nil }
        return page
    }
}
