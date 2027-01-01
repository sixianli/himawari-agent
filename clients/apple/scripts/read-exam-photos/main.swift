import CoreGraphics
import Foundation
import ImageIO

struct Read: Encodable {
    let width: Int
    let height: Int
    let lines: [PictureLine]
}

let folder = URL(fileURLWithPath: CommandLine.arguments[1])
let files = try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
    .filter { $0.pathExtension == "jpg" }
    .sorted { $0.lastPathComponent < $1.lastPathComponent }
let encoder = JSONEncoder()
encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
var words: [String: Read] = [:]
for file in files {
    guard let source = CGImageSourceCreateWithURL(file as CFURL, nil),
          let photo = CGImageSourceCreateImageAtIndex(source, 0, nil),
          let picture = CapturedPicture(photo, takenAt: Date())
    else { fatalError("PHOTO_UNREADABLE \(file.lastPathComponent)") }
    let started = Date()
    let lines = try await picture.readWords()
    words[file.lastPathComponent] = Read(width: picture.width, height: picture.height, lines: lines)
    let seconds = String(format: "%.1f", Date().timeIntervalSince(started))
    FileHandle.standardError.write(Data("\(file.lastPathComponent) \(lines.count) \(seconds)s\n".utf8))
    try encoder.encode(words).write(to: URL(fileURLWithPath: CommandLine.arguments[2]))
}
