import HimawariCore
import HimawariDesign
import SwiftUI

struct ProjectOutputPage: View {
    private static let refresh = Duration.seconds(1)

    let store: ProjectsStore
    let projectId: String
    var threadId: String?
    @State private var commands: [ProjectCommand]?
    @State private var failed = false

    var body: some View {
        Group {
            if let commands, !commands.isEmpty {
                transcript(commands)
            } else if failed {
                ContentUnavailableView(M.projectLoadFailed, systemImage: "exclamationmark.triangle")
            } else if commands != nil {
                ContentUnavailableView(M.projectNoOutput, systemImage: "terminal")
            } else {
                ProgressView()
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .pageBackground()
        .navigationTitle(M.projectOutput)
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .task { await follow() }
    }

    private func transcript(_ commands: [ProjectCommand]) -> some View {
        ReadingPage {
            LazyVStack(alignment: .leading, spacing: 16) {
                ForEach(commands) { ProjectCommandText(command: $0) }
            }
            .padding()
        }
        .defaultScrollAnchor(.bottom)
        .accessibilityIdentifier("project.output")
    }

    private func follow() async {
        while !Task.isCancelled {
            do {
                let found = try await store.output(projectId, line: threadId)
                if commands != found { commands = found }
                failed = false
            } catch {
                failed = commands == nil
            }
            try? await Task.sleep(for: Self.refresh)
        }
    }
}

private struct ProjectCommandText: View {
    let command: ProjectCommand

    var body: some View {
        Text(words)
            .font(.system(.footnote, design: .monospaced))
            .textSelection(.enabled)
            .frame(maxWidth: .infinity, minHeight: DesignTokens.Size.minTapTarget, alignment: .topLeading)
            .contentShape(Rectangle())
    }

    private var words: AttributedString {
        var words = line("$ \(command.text)", Color.hmText)
        if !command.output.isEmpty { words += line("\n\(command.output)", Color.hmMuted) }
        switch command.state {
        case .running: words += line("\n\(M.projectCommandRunning)", Color.hmMuted)
        case .failed: words += line("\n\(M.projectCommandFailed)", Color.hmDanger)
        case .done: break
        }
        return words
    }

    private func line(_ text: String, _ color: Color) -> AttributedString {
        var line = AttributedString(text)
        line.foregroundColor = color
        return line
    }
}
