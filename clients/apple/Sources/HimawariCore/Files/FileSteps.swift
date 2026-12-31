import Foundation

public struct FileSearchStep: Sendable, Equatable {
    public struct Found: Sendable, Equatable, Identifiable {
        public let id: String
        public let name: String
        public let folder: String
    }

    public let words: [String]
    public let types: [String]
    public let from: Date?
    public let to: Date?
    public let folders: [String]
    public let files: [Found]

    public init?(_ step: ProcessStep) {
        guard let call = DeviceActionCall(step), call.action == "files.find" else { return nil }
        words = call.arguments["words"]?.strings ?? []
        types = call.arguments["types"]?.strings ?? []
        from = call.arguments["from"]?.string.flatMap { DeviceActionTime.localDate($0) }
        to = call.arguments["to"]?.string.flatMap { DeviceActionTime.localDate($0) }
        let wanted = call.arguments["folderId"]?.string
        folders = StepOutput.list(named: "folders", in: step.output)
            .filter { wanted == nil || $0["folderId"]?.word == wanted }
            .compactMap { $0["name"]?.word }
        files = StepOutput.list(named: "files", in: step.output).compactMap { file in
            guard let id = file["fileId"]?.word, let name = file["name"]?.word else { return nil }
            return Found(id: id, name: name, folder: file["folder"]?.word ?? "")
        }
    }

    public func opened(by steps: [ProcessStep]) -> Set<String> {
        DeviceActionCall.opened("files.open", as: "fileId", by: steps)
    }
}
