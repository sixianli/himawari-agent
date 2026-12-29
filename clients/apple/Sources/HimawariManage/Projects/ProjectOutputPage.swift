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
        ScrollView {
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
        VStack(alignment: .leading, spacing: 4) {
            Text("$ \(command.text)")
                .foregroundStyle(Color.hmText)
            if !command.output.isEmpty {
                Text(command.output)
                    .foregroundStyle(Color.hmMuted)
            }
            switch command.state {
            case .running: Text(M.projectCommandRunning).foregroundStyle(Color.hmMuted)
            case .failed: Text(M.projectCommandFailed).foregroundStyle(Color.hmDanger)
            case .done: EmptyView()
            }
        }
        .font(.system(.footnote, design: .monospaced))
        .frame(maxWidth: .infinity, alignment: .leading)
        .textSelection(.enabled)
    }
}
