import HimawariDesign
import SwiftUI

struct BrowserHeader<Status: View, Trailing: View>: View {
    let close: () -> Void
    @ViewBuilder let status: Status
    @ViewBuilder let trailing: Trailing

    var body: some View {
        HStack(spacing: 8) {
            GlassCircleButton(Text(L.text("browser.live.close")), size: DesignTokens.Size.minTapTarget, action: close) {
                Icon(.chevronDown, size: DesignTokens.IconSize.listRow)
            }
            .accessibilityIdentifier("browser.live.close")
            status
            trailing
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
    }
}

struct BrowserStatusPill: View {
    let status: BrowserLiveStatus

    var body: some View {
        BrowserLiveStatusLine(status: status)
            .foregroundStyle(Color.hmText)
            .fontWeight(.semibold)
            .hmType(DesignTokens.TypeScale.secondary)
            .padding(.horizontal, 16)
            .frame(maxWidth: .infinity, minHeight: DesignTokens.Size.minTapTarget, alignment: .leading)
            .background(Capsule().fill(Color.hmFill))
    }
}
