import Foundation
import Speech

@main struct DictationModel {
    static func note(_ line: String) { FileHandle.standardOutput.write(Data(("MODEL " + line + "\n").utf8)) }

    static func modules(_ locale: Locale, detector: Bool) -> [any SpeechModule] {
        let dictation = DictationTranscriber(locale: locale, contentHints: [], transcriptionOptions: [], reportingOptions: [.volatileResults], attributeOptions: [])
        return detector ? [SpeechDetector(detectionOptions: .init(sensitivityLevel: .medium), reportResults: false), dictation] : [dictation]
    }

    static func install(_ name: String, detector: Bool, tries: Int) async {
        guard let locale = await DictationTranscriber.supportedLocale(equivalentTo: Locale(identifier: name)) else { return note("\(name) unsupported") }
        for turn in 1 ... tries {
            let started = ContinuousClock.now
            let these = modules(locale, detector: detector)
            note("\(name) detector=\(detector) turn=\(turn) status=\(await AssetInventory.status(forModules: these)) reserved=\(await AssetInventory.reservedLocales.map(\.identifier))")
            do {
                if let request = try await AssetInventory.assetInstallationRequest(supporting: these) {
                    try await request.downloadAndInstall()
                    note("\(name) turn=\(turn) installed in \(ContinuousClock.now - started)")
                } else {
                    note("\(name) turn=\(turn) nothing to install")
                }
                return
            } catch {
                note("\(name) turn=\(turn) failed after \(ContinuousClock.now - started): \(error)")
                try? await Task.sleep(for: .seconds(15))
            }
        }
    }

    static func main() async {
        note("transcriber available=\(SpeechTranscriber.isAvailable) installed=\(await SpeechTranscriber.installedLocales.map(\.identifier))")
        note("dictation installed=\(await DictationTranscriber.installedLocales.map(\.identifier)) supported=\(await DictationTranscriber.supportedLocales.map(\.identifier).sorted())")
        let tries = Int(CommandLine.arguments.dropFirst().first ?? "") ?? 1
        await install("zh-CN", detector: true, tries: tries)
        await install("zh-CN", detector: false, tries: 1)
        await install("en-US", detector: false, tries: 1)
        await install("ja-JP", detector: false, tries: 1)
    }
}
