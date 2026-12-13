import HimawariCore
import HimawariDesign
import SwiftUI

enum BubbleSide {
    case her
    case owner
}

struct BubbleBackground: ViewModifier {
    let side: BubbleSide
    let menu: MessageMenuActions?
    var lifted: AnyView?

    @ScaledMetric(relativeTo: .body) private var paddingX = DesignTokens.Chat.bubblePaddingX
    @ScaledMetric(relativeTo: .body) private var paddingY = DesignTokens.Chat.bubblePaddingY
    @ScaledMetric(relativeTo: .body) private var radius = DesignTokens.Chat.bubbleRadius

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        switch side {
        case .her:
            content
                .padding(.horizontal, paddingX)
                .padding(.vertical, paddingY)
                .background(Color.hmBubble, in: shape)
                .contentShape(shape)
                .menuPreviewShape(shape)
                .answerMenu(menu, lifted: lifted.map { lifted in
                    AnyView(lifted
                        .padding(.horizontal, paddingX)
                        .padding(.vertical, paddingY)
                        .background(Color.hmBubble, in: shape))
                })
                .recordsPressPoint()
        case .owner:
            content
                .padding(.horizontal, paddingX)
                .padding(.vertical, paddingY)
                .background(Color.hmBubbleOwner, in: shape)
                .menuPreviewShape(shape)
                .messageMenu(menu)
                .recordsPressPoint()
        }
    }
}

extension View {
    @ViewBuilder
    func recordsPressPoint() -> some View {
        #if os(iOS)
        gesture(PressPointGesture())
        #else
        self
        #endif
    }

    @ViewBuilder
    fileprivate func answerMenu(_ menu: MessageMenuActions?, lifted: AnyView?) -> some View {
        #if os(iOS)
        if let menu, let lifted {
            modifier(AnswerMenu(actions: menu, bubble: lifted))
        } else {
            messageMenu(menu)
        }
        #else
        messageMenu(menu)
        #endif
    }

    @ViewBuilder
    fileprivate func menuPreviewShape(_ shape: some Shape) -> some View {
        #if os(iOS)
        contentShape(.contextMenuPreview, shape)
        #else
        self
        #endif
    }
}

extension View {
    func bubble(_ side: BubbleSide, menu: MessageMenuActions? = nil, lifted: AnyView? = nil) -> some View {
        modifier(BubbleBackground(side: side, menu: menu, lifted: lifted))
    }
}

struct BubbleTimeLine: View {
    let date: Date

    var body: some View {
        Text(BubbleTime.label(date, now: Date()))
            .font(.caption)
            .foregroundStyle(Color.hmMuted)
            .frame(maxWidth: .infinity)
            .padding(.vertical, DesignTokens.Chat.bubbleTimePaddingY)
    }
}

enum BubbleTime {
    private static let relative: DateFormatter = {
        let formatter = DateFormatter()
        formatter.dateStyle = .short
        formatter.timeStyle = .short
        formatter.doesRelativeDateFormatting = true
        return formatter
    }()

    static func label(_ date: Date, now: Date, calendar: Calendar = .current) -> String {
        if calendar.isDate(date, inSameDayAs: now) || calendar.isDate(date, inSameDayAs: calendar.date(byAdding: .day, value: -1, to: now) ?? now) {
            return relative.string(from: date)
        }
        if calendar.isDate(date, equalTo: now, toGranularity: .year) {
            return date.formatted(.dateTime.month().day().hour().minute())
        }
        return date.formatted(.dateTime.year().month().day().hour().minute())
    }
}

enum BubbleDates {
    private static let parsed = TextMemo<Date?>(limit: 4000)

    static func date(_ committedAt: String) -> Date? {
        parsed.value(for: committedAt) { text in
            (try? Date(text, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)))
                ?? (try? Date(text, strategy: Date.ISO8601FormatStyle()))
        }
    }
}

extension Color {
    static var hmBubble: Color { DesignTokens.Colors.bubble.color }
    static var hmBubbleOwner: Color { AppearancePreferences.shared.ownerBubble.color }
    static var hmOnBubbleOwner: Color { AppearancePreferences.shared.onOwnerBubble.color }
    static var hmBubbleCode: Color { DesignTokens.Colors.bubbleCode.color }
}
