import HimawariCore
import HimawariDesign
import SwiftUI
import UniformTypeIdentifiers

struct MemoryImportSourcePage: View {
    let importer: MemoryImportStore
    let openPaste: () -> Void
    let openPreview: () -> Void
    @State private var picking: MemoryImportSource = .codex
    @State private var pickerShown = false

    var body: some View {
        SettingsPage(title: M.importGroup) {
            SettingsGroup(label: M.importFrom) {
                ForEach(MemoryImportSource.allCases, id: \.self) { source in
                    Button { choose(source) } label: {
                        SettingsRow(
                            icon: nil,
                            title: M.importSource(source),
                            detail: M.importSourceHelp(source),
                            chevron: true)
                    }
                }
            }
        }
        .fileImporter(
            isPresented: $pickerShown,
            allowedContentTypes: picking == .himawari ? [.json] : [.plainText, UTType(filenameExtension: "md") ?? .plainText],
            allowsMultipleSelection: picking == .codex
        ) { result in
            let source = picking
            guard case .success(let urls) = result, !urls.isEmpty else { return }
            openPreview()
            Task {
                guard let files = await Self.read(urls) else {
                    importer.unreadable(source)
                    return
                }
                await importer.preview(source, files: files)
            }
        }
    }

    private func choose(_ source: MemoryImportSource) {
        importer.reset()
        if source == .assistant {
            openPaste()
        } else {
            picking = source
            pickerShown = true
        }
    }

    @concurrent
    static func read(_ urls: [URL]) async -> [MemoryImportFile]? {
        var files: [MemoryImportFile] = []
        for url in urls {
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            guard let data = try? Data(contentsOf: url), let text = String(data: data, encoding: .utf8) else { return nil }
            files.append(MemoryImportFile(name: url.lastPathComponent, text: text))
        }
        return files
    }
}
