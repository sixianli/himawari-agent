import HimawariDesign
import SwiftUI

struct RuleDetailPage: View {
    let rule: RuleSummary
    let respond: (String) -> Void
    let talk: () -> Void
    let openMemory: (String) -> Void

    var body: some View {
        let rows = RuleFacts.rows(rule)
        List {
            Section {
                Text(rule.summary)
                    .hmType(DesignTokens.TypeScale.body)
                    .foregroundStyle(Color.hmText)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
                    .accessibilityIdentifier("rule-detail-text")
            }
            if !rows.isEmpty {
                Section {
                    ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                        if let memoryId = row.opensMemory {
                            Button { openMemory(memoryId) } label: {
                                SettingsRow(icon: nil, title: row.title, detail: row.detail, note: row.note, chevron: true)
                            }
                        } else {
                            SettingsRow(icon: nil, title: row.title, detail: row.detail, note: row.note)
                        }
                    }
                }
            }
            Section {
                if rule.status == "needs_review" && rule.enforced {
                    Button(M.reconfirmRule) { respond("reconfirm") }
                        .foregroundStyle(Color.hmText)
                }
                Button(M.edit, action: talk)
                    .foregroundStyle(Color.hmText)
            }
            Section {
                Button(M.pauseRule, role: .destructive) { respond("undo") }
                    .foregroundStyle(Color.hmDanger)
            }
        }
        .herList(M.rule)
    }
}
