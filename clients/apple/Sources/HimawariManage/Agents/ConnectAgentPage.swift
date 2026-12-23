import HimawariDesign
import SwiftUI

struct ConnectAgentPage: View {
    let address: String
    @State private var copied = false

    var body: some View {
        GroupedPage(M.agentConnect) {
            Section {
                DetailText(M.agentConnectAddress, address)
                Button(copied ? M.agentConnectCopied : M.agentConnectCopy, action: copy)
            } header: {
                Text(M.agentConnectStepCopy).foregroundStyle(Color.hmMuted)
            }
            Section {
                DetailText(M.agentConnectWhere, M.agentConnectWhereDetail)
            } header: {
                Text(M.agentConnectStepPaste).foregroundStyle(Color.hmMuted)
            }
            Section {
                DetailText(M.agentConnectHere, M.agentConnectHereDetail)
            } header: {
                Text(M.agentConnectStepApprove).foregroundStyle(Color.hmMuted)
            }
        }
    }

    private func copy() {
        SystemCopy.write(address)
        copied = true
    }
}
