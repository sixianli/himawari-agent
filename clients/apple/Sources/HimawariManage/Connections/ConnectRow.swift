import HimawariDesign
import SwiftUI

struct ConnectRow: View {
    let title: String
    let connecting: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack {
                Text(title)
                if connecting {
                    Spacer()
                    ProgressView()
                }
            }
        }
        .rowButton()
        .disabled(connecting)
    }
}
