import HimawariDesign
import Testing

struct FileTypeTests {
    @Test func eachKindOfFileGetsItsOwnIconFromTheSystemFileType() {
        let expected: [(String, IconName)] = [
            ("beihai-guilin-7day.pdf", .filePdf),
            ("beihai_pdf_v2.py", .fileCode),
            ("notes.txt", .filePlain),
            ("peashooter.html", .fileHtml),
            ("photo.HEIC", .photo),
            ("budget.xlsx", .fileSpreadsheet),
            ("trip.csv", .fileSpreadsheet),
            ("letter.docx", .fileText),
            ("slides.pptx", .filePresentation),
            ("backup.zip", .fileArchive),
            ("song.mp3", .fileAudio),
            ("clip.mov", .fileVideo),
            ("data.json", .fileCode),
        ]
        for (name, icon) in expected {
            #expect(FileType.icon(forName: name) == icon, "\(name)")
        }
    }

    @Test func aFileWithNoKnownTypeGetsThePlainFileIconNotAGuess() {
        #expect(FileType.icon(forName: "README") == .fileGeneric)
        #expect(FileType.icon(forName: "thing.zzqqxx") == .fileGeneric)
    }

    @Test func aNameWithoutAnExtensionFallsBackToTheMediaType() {
        #expect(FileType.icon(forName: "report", mimeType: "application/pdf") == .filePdf)
    }

    @Test func theTileAndDetailNameTheTypeAndSize() {
        #expect(FileType.label(forName: "beihai_pdf_v2.py") == "PY")
        #expect(FileType.label(forName: "README") == nil)
        #expect(FileType.describe(name: "README", bytes: nil).isEmpty)
        #expect(FileType.describe(name: "a.pdf", bytes: 677_000).hasPrefix("PDF · "))
    }
}
