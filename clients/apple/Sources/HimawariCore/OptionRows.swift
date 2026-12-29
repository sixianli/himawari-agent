import CoreGraphics

public enum OptionRows {
    public static func place(_ sizes: [CGSize], in width: CGFloat, gap: CGFloat) -> (frames: [CGRect], height: CGFloat) {
        var frames: [CGRect] = []
        var x: CGFloat = 0
        var top: CGFloat = 0
        var rowHeight: CGFloat = 0
        for size in sizes {
            if x > 0, x + size.width > width {
                x = 0
                top += rowHeight + gap
                rowHeight = 0
            }
            frames.append(CGRect(origin: CGPoint(x: x, y: top), size: size))
            x += size.width + gap
            rowHeight = max(rowHeight, size.height)
        }
        return (frames, top + rowHeight)
    }
}
