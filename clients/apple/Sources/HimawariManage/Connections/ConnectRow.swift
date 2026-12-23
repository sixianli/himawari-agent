import HimawariDesign
import SwiftUI

struct ConnectRow: View {
    let title: String
    let connecting: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            LabeledContent {
                if connecting { ProgressView() }
            } label: {
                Text(title)
            }
        }
        .rowButton()
        .disabled(connecting)
    }
}
