import CoreGraphics
import Foundation

public enum SeenFrame {
    public static let portraitDegrees = 90.0

    public static func shown(of whole: CGSize, aspect: Double) -> CGRect {
        guard aspect > 0, whole.width > 0, whole.height > 0 else { return CGRect(origin: .zero, size: whole) }
        let width = min(Double(whole.width), (Double(whole.height) * aspect).rounded())
        let height = min(Double(whole.height), (Double(whole.width) / aspect).rounded())
        return CGRect(
            x: ((Double(whole.width) - width) / 2).rounded(.down),
            y: ((Double(whole.height) - height) / 2).rounded(.down),
            width: width,
            height: height
        )
    }

    public static func clockwiseQuarters(levelAt degrees: Double) -> Int {
        let quarters = Int(((degrees - portraitDegrees) / 90).rounded())
        return ((quarters % 4) + 4) % 4
    }
}
