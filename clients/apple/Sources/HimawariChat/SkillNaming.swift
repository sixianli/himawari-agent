import HimawariCore
import HimawariDesign
import SwiftUI

struct SkillOffers: View {
    let draft: ComposerDraft
    let chosen: () -> Void
    @State private var skills: [NamedSkill] = []
    @Environment(\.chatNamableSkills) private var read
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var asks: Bool { read != nil && draft.skill == nil && NamedSkill.sought(in: draft.text) != nil }

    var body: some View {
        let offered = asks ? NamedSkill.offered(for: draft.text, from: skills) : []
        VStack(spacing: 0) {
            if !offered.isEmpty {
                SkillOfferList(skills: offered) { skill in
                    draft.name(skill)
                    chosen()
                }
                .padding(.bottom, DesignTokens.Chat.listMarkerGap)
                .transition(reduceMotion ? .identity : .opacity)
            }
        }
        .task(id: asks) {
            guard asks, let read else { return }
            skills = await read()
        }
    }
}

struct SkillOfferList: View {
    let skills: [NamedSkill]
    let choose: (NamedSkill) -> Void
    @State private var contentHeight: CGFloat = 0
    @ScaledMetric(relativeTo: .body) private var rowHeight = DesignTokens.Chat.liftMenuRow

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(skills) { skill in
                    Button { choose(skill) } label: { row(skill) }
                        .buttonStyle(MessageLiftRowStyle(row: rowHeight))
                        .accessibilityIdentifier("chat.skill.\(skill.name)")
                    if skill.id != skills.last?.id {
                        Divider().overlay(Color.hmSeparator)
                    }
                }
            }
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { contentHeight = $0 }
        }
        .scrollBounceBehavior(.basedOnSize)
        .frame(height: min(contentHeight, DesignTokens.Chat.skillOffersMaxHeight))
        .glassEffect(.regular, in: RoundedRectangle(cornerRadius: DesignTokens.Chat.liftMenuRadius, style: .continuous))
        .clipShape(RoundedRectangle(cornerRadius: DesignTokens.Chat.liftMenuRadius, style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text(L.text("chat.skill.choose")))
        .keepsKeyboardOnTap()
    }

    private func row(_ skill: NamedSkill) -> some View {
        VStack(alignment: .leading, spacing: DesignTokens.Chat.listGap) {
            Text(skill.title)
                .hmType(DesignTokens.TypeScale.body)
                .foregroundStyle(Color.hmText)
            if !skill.description.isEmpty {
                Text(skill.description)
                    .hmType(DesignTokens.TypeScale.caption)
                    .foregroundStyle(Color.hmMuted)
                    .lineLimit(2)
            }
        }
        .multilineTextAlignment(.leading)
        .padding(.vertical, DesignTokens.Chat.backgroundRowPaddingY)
        .accessibilityElement(children: .combine)
    }
}

struct ComposerSkillTag: View {
    let skill: NamedSkill
    let remove: () -> Void

    var body: some View {
        Button(action: remove) {
            HStack(spacing: DesignTokens.Chat.listMarkerGap) {
                Text(skill.title)
                    .hmType(DesignTokens.TypeScale.secondary)
                    .lineLimit(1)
                Icon(.x, size: DesignTokens.Chat.skillTagIcon)
                    .foregroundStyle(Color.hmMuted)
            }
            .foregroundStyle(Color.hmText)
        }
        .buttonStyle(.bordered)
        .buttonBorderShape(.roundedRectangle(radius: DesignTokens.Chat.attachRowTileRadius))
        .controlSize(.small)
        .tint(Color.hmText)
        .frame(minHeight: DesignTokens.Size.minTapTarget)
        .accessibilityLabel(Text(L.format("chat.skill.remove", skill.title)))
        .accessibilityIdentifier("chat.skillTag")
    }
}

struct BubbleSkillTag: View {
    let title: String

    var body: some View {
        Text(title)
            .hmType(DesignTokens.TypeScale.secondary)
            .lineLimit(1)
            .foregroundStyle(Color.hmOnBubbleOwner)
            .padding(.horizontal, DesignTokens.Chat.backgroundTagPaddingX)
            .padding(.vertical, DesignTokens.Chat.backgroundTagPaddingY)
            .background(Color.hmOnBubbleOwner.opacity(DesignTokens.Chat.skillTagOnBubbleOpacity), in: RoundedRectangle(cornerRadius: DesignTokens.Chat.attachRowTileRadius, style: .continuous))
            .accessibilityLabel(Text(L.format("chat.skill.used", title)))
    }
}
