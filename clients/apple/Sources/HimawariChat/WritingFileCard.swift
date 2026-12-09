import HimawariCore
import HimawariDesign
import SwiftUI

struct WritingFileCard: View {
    let step: ProcessStep
    let name: String
    let since: Date?
    @State private var viewing = false
    @Environment(\.writtenSoFar) private var writtenSoFar
    @Environment(\.listClock) private var listClock

    var body: some View {
        Button {
            viewing = true
        } label: {
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: DesignTokens.Chat.listMarkerGap) {
                    BreathingIcon(icon: .filePencil, tint: .hmText, breathing: true)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(name)
                            .font(.body)
                            .foregroundStyle(Color.hmText)
                            .lineLimit(1)
                        meta
                    }
                    Spacer(minLength: 0)
                }
                WritingBar()
            }
            .padding(.horizontal, DesignTokens.ProcessRow.fileCardPaddingX)
            .padding(.vertical, DesignTokens.ProcessRow.fileCardPaddingY)
            .frame(maxWidth: DesignTokens.ProcessRow.fileCardWidth, alignment: .leading)
            .hmRaised(RoundedRectangle(cornerRadius: DesignTokens.Radius.card, style: .continuous), fill: Color.hmSurface, shadow: DesignTokens.Shadows.lift)
            .contentShape(RoundedRectangle(cornerRadius: DesignTokens.Radius.card, style: .continuous))
        }
        .buttonStyle(.pressable)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
        .accessibilityHint(Text(L.text("process.file.open")))
        .accessibilityIdentifier("chat.file.writing")
        .sheet(isPresented: $viewing) {
            WrittenFileSheet(name: name, step: step, since: since, text: { writtenSoFar?(step.id) ?? "" }) { viewing = false }
                .presentationDetents([.large])
                .presentationCornerRadius(DesignTokens.Radius.sheetTop)
                .presentationBackground(Color.hmBackground)
        }
    }

    private var meta: some View {
        TimelineView(.periodic(from: .now, by: 1)) { context in
            Text(WritingFileCard.meta(writtenBytes: step.writtenBytes, since: since, now: listClock ?? context.date))
                .font(.subheadline)
                .monospacedDigit()
                .foregroundStyle(Color.hmMuted)
                .lineLimit(1)
        }
    }

    nonisolated static func meta(writtenBytes: Int?, since: Date?, now: Date) -> String {
        [L.text("process.file.writing"), ProcessProgress.meta(writtenBytes: writtenBytes, since: since, now: now)]
            .compactMap { $0 }
            .joined(separator: " · ")
    }
}

struct WritingBar: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.stillFrames) private var stillFrames

    var body: some View {
        GeometryReader { geometry in
            ZStack(alignment: .leading) {
                Capsule().fill(Color.hmFill)
                if !reduceMotion, !stillFrames {
                    TimelineView(.animation) { context in
                        let width = geometry.size.width * 0.35
                        Capsule()
                            .fill(Color.hmMuted)
                            .frame(width: width)
                            .offset(x: WritingBar.position(at: context.date) * (geometry.size.width + width) - width)
                    }
                }
            }
            .clipShape(Capsule())
        }
        .frame(height: DesignTokens.ProcessRow.fileBarHeight)
        .accessibilityHidden(true)
    }

    static func position(at date: Date) -> Double {
        let cycle = Double(DesignTokens.ProcessRow.fileBarSeconds)
        return date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: cycle) / cycle
    }
}

struct WrittenFileSheet: View {
    let name: String
    let step: ProcessStep
    let since: Date?
    let text: @MainActor () -> String
    let close: () -> Void
    @Environment(\.listClock) private var listClock

    var body: some View {
        let shown = WrittenPreview.readable(text(), name: name)
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 12) {
                GlassCircleButton(Text(L.text("common.close")), size: DesignTokens.Size.glassButton, action: close) {
                    Icon(.x, size: DesignTokens.IconSize.glassButton)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(name)
                        .font(.headline)
                        .foregroundStyle(Color.hmText)
                        .lineLimit(1)
                    TimelineView(.periodic(from: .now, by: 1)) { context in
                        Text(WritingFileCard.meta(writtenBytes: step.writtenBytes, since: since, now: listClock ?? context.date))
                            .font(.subheadline)
                            .monospacedDigit()
                            .foregroundStyle(Color.hmMuted)
                            .lineLimit(1)
                    }
                }
                Spacer(minLength: 0)
            }
            ScrollViewReader { reader in
                ScrollView {
                    Text(shown)
                        .hmText(DesignTokens.TypeScale.body)
                        .foregroundStyle(Color.hmText)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .accessibilityIdentifier("chat.file.writing.text")
                        .id(WrittenFileSheet.end)
                        .padding(DesignTokens.Size.cardPaddingX)
                    .hmRaised(RoundedRectangle(cornerRadius: DesignTokens.Radius.card, style: .continuous), fill: Color.hmSurface, shadow: DesignTokens.Shadows.lift)
                }
                .scrollIndicators(.hidden)
                .onChange(of: shown) { reader.scrollTo(WrittenFileSheet.end, anchor: .bottom) }
                .onAppear { reader.scrollTo(WrittenFileSheet.end, anchor: .bottom) }
            }
        }
        .padding(EdgeInsets(top: DesignTokens.Size.sheetPaddingTop, leading: DesignTokens.Size.sheetPaddingHorizontal, bottom: 0, trailing: DesignTokens.Size.sheetPaddingHorizontal))
    }

    static let end = "written-end"
}

enum WrittenPreview {
    static func readable(_ text: String, name: String) -> String {
        let markup = ["html", "htm", "svg", "xml"].contains((name as NSString).pathExtension.lowercased())
        let plain = markup ? withoutMarkup(text) : text
        let limit = Int(DesignTokens.ProcessRow.fileShownCharacters)
        guard plain.count > limit else { return plain }
        return "…" + String(plain.suffix(limit))
    }

    static func withoutMarkup(_ text: String) -> String {
        text
            .replacingOccurrences(of: #"(?is)<(script|style)\b.*?(</\1\s*>|$)"#, with: " ", options: .regularExpression)
            .replacingOccurrences(of: #"(?i)<br\s*/?>|</(p|div|h[1-6]|li|tr|section|article|header|footer)\s*>"#, with: "\n", options: .regularExpression)
            .replacingOccurrences(of: #"<[^>]*(>|$)"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: "&nbsp;", with: " ")
            .replacingOccurrences(of: "&lt;", with: "<")
            .replacingOccurrences(of: "&gt;", with: ">")
            .replacingOccurrences(of: "&quot;", with: "\"")
            .replacingOccurrences(of: "&amp;", with: "&")
            .replacingOccurrences(of: #"[ \t]+"#, with: " ", options: .regularExpression)
            .replacingOccurrences(of: #"\s*\n\s*"#, with: "\n", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

extension EnvironmentValues {
    @Entry public var writtenSoFar: (@MainActor (String) -> String?)? = nil
}
