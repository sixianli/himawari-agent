import Charts
import HimawariDesign
import SwiftUI

struct DeveloperChartHeight: ViewModifier {
    let height: CGFloat
    @ScaledMetric(relativeTo: .caption) private var growth: CGFloat = 1

    func body(content: Content) -> some View {
        content.frame(height: height * max(growth, 1))
    }
}

struct DeveloperChartSpan<Axis: AxisContent>: ViewModifier {
    let from: String
    let to: String
    @AxisContentBuilder let axis: () -> Axis
    @Environment(\.dynamicTypeSize) private var typeSize

    func body(content: Content) -> some View {
        if typeSize.isAccessibilitySize {
            VStack(alignment: .leading, spacing: SL.rowTextGap) {
                content.chartXAxis(.hidden)
                if !from.isEmpty, !to.isEmpty {
                    Text(M.developerTimelineRange(from: from, to: to))
                        .font(.caption)
                        .foregroundStyle(Color.hmMuted)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        } else {
            content.chartXAxis(content: axis)
        }
    }
}
