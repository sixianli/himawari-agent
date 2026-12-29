#if os(iOS)
import HimawariCore
import UIKit

enum PhotoSheet {
    static let badge: CGFloat = 56
    static let quality: CGFloat = 0.75

    static func draw(_ pictures: [(number: Int, image: UIImage?)]) -> Data? {
        guard !pictures.isEmpty else { return nil }
        let whole = PhotoGrid.size(of: pictures.count)
        let size = CGSize(width: whole.width, height: whole.height)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        return UIGraphicsImageRenderer(size: size, format: format).jpegData(withCompressionQuality: quality) { context in
            UIColor.white.setFill()
            context.fill(CGRect(origin: .zero, size: size))
            for (index, picture) in pictures.enumerated() {
                let start = PhotoGrid.origin(of: index, in: pictures.count)
                let frame = CGRect(x: start.x, y: start.y, width: PhotoGrid.cell, height: PhotoGrid.cell)
                UIColor(white: 0.9, alpha: 1).setFill()
                context.fill(frame)
                if let image = picture.image { image.draw(in: fitted(image.size, in: frame)) }
                label(picture.number, in: frame)
            }
        }
    }

    static func fitted(_ size: CGSize, in frame: CGRect) -> CGRect {
        guard size.width > 0, size.height > 0 else { return frame }
        let scale = min(frame.width / size.width, frame.height / size.height)
        let shown = CGSize(width: size.width * scale, height: size.height * scale)
        return CGRect(x: frame.midX - shown.width / 2, y: frame.midY - shown.height / 2, width: shown.width, height: shown.height)
    }

    private static func label(_ number: Int, in frame: CGRect) {
        let text = NSAttributedString(string: String(number), attributes: [
            .font: UIFont.systemFont(ofSize: badge * 0.6, weight: .bold),
            .foregroundColor: UIColor.white,
        ])
        let size = text.size()
        let box = CGRect(x: frame.minX, y: frame.minY, width: max(badge, size.width + badge / 2), height: badge)
        UIColor.black.setFill()
        UIRectFill(box)
        text.draw(at: CGPoint(x: box.midX - size.width / 2, y: box.midY - size.height / 2))
    }
}
#endif
