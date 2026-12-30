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
        let fill = side == .her ? Color.hmBubble : Color.hmBubbleOwner
        content
            .readsMenuAloud(menu)
            .padding(.horizontal, paddingX)
            .padding(.vertical, paddingY)
            .background(fill, in: shape)
            .contentShape(shape)
            .liftsOnLongPress(menu, trailing: side == .owner, bubble: lifted.map { lifted in
                AnyView(lifted
                    .padding(.horizontal, paddingX)
                    .padding(.vertical, paddingY)
                    .background(fill, in: shape))
            })
            .recordsPressPoint()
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
    fileprivate func readsMenuAloud(_ menu: MessageMenuActions?) -> some View {
        #if os(iOS)
        if let menu {
            accessibilityActions { MessageMenuItems(entries: menu.entries) }
        } else {
            self
        }
        #else
        if let words = menu?.words {
            contextMenu { MessageMenuItems(entries: words.entries) }
                .accessibilityActions { MessageMenuItems(entries: words.entries) }
        } else {
            self
        }
        #endif
    }

    @ViewBuilder
    fileprivate func liftsOnLongPress(_ menu: MessageMenuActions?, trailing: Bool, bubble: AnyView?) -> some View {
        #if os(iOS)
        if let menu, let bubble {
            modifier(LiftsOnLongPress(actions: menu, bubble: bubble, trailing: trailing))
        } else {
            self
        }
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

struct ChatAppCaption: View {
    let text: String
    let side: BubbleSide

    var body: some View {
        Text(text)
            .font(.caption)
            .foregroundStyle(Color.hmMuted)
            .padding(.horizontal, DesignTokens.Chat.bubblePaddingX)
            .frame(maxWidth: .infinity, alignment: side == .owner ? .trailing : .leading)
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

    private static let relativeDay: DateFormatter = {
        let formatter = DateFormatter()
        formatter.dateStyle = .medium
        formatter.timeStyle = .none
        formatter.doesRelativeDateFormatting = true
        return formatter
    }()

    static func day(_ date: Date, now: Date, calendar: Calendar = .current) -> String {
        if calendar.isDate(date, inSameDayAs: now) || calendar.isDate(date, inSameDayAs: calendar.date(byAdding: .day, value: -1, to: now) ?? now) {
            return relativeDay.string(from: date)
        }
        let style = Date.FormatStyle.dateTime.month().day().weekday()
        return date.formatted(calendar.isDate(date, equalTo: now, toGranularity: .year) ? style : style.year())
    }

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

extension Color {
    static var hmBubble: Color { DesignTokens.Colors.bubble.color }
    static var hmBubbleOwner: Color { AppearancePreferences.shared.ownerBubble.color }
    static var hmOnBubbleOwner: Color { AppearancePreferences.shared.onOwnerBubble.color }
    static var hmBubbleCode: Color { DesignTokens.Colors.bubbleCode.color }
}
