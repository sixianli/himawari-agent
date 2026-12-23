import CoreGraphics
import HimawariCore
import Testing
@testable import HimawariChat

struct SentAttachmentsTests {
    @Test func photosComeFirstThenThePlaceThenFilesWhateverOrderTheMessageWroteThem() {
        let text = """
        看看这些

        <file name="AGENTS.md" ref="r-file" bytes="8192" kind="text"/>

        <file name="IMG_1.jpg" ref="r-photo" bytes="2400000" kind="image"/>

        <place lat="35.73157" lon="139.71088"/>
        """
        let attachments = SentAttachment.all(in: text)
        #expect(attachments == [
            .photo(ShownAttachment(name: "IMG_1.jpg", kind: .image, ref: "r-photo", bytes: 2_400_000)),
            .place(SharedPlace(latitude: 35.73157, longitude: 139.71088)),
            .file(ShownAttachment(name: "AGENTS.md", kind: .text, ref: "r-file", bytes: 8_192)),
        ])
    }

    @Test func aPictureThatNeverUploadedIsShownAsAFileNotAnEmptyPhoto() {
        let text = "<file name=\"IMG_2.jpg\" ref=\"\" bytes=\"10\" kind=\"image\"/>"
        #expect(SentAttachment.all(in: text) == [.file(ShownAttachment(name: "IMG_2.jpg", kind: .image, ref: "", bytes: 10))])
    }

    @Test func aMessageWithOnlyWordsHasNoAttachments() {
        #expect(SentAttachment.all(in: "明天几点出门").isEmpty)
    }

    @Test func fourTilesAndThreeGapsFillExactlyTheBubbleWidth() {
        #expect(SentTiles.side(forWidth: 306) == 72)
        #expect(SentTiles.side(forWidth: 0) == 0)
    }

    @Test func tilesWrapFourToARowAndTheLastRowKeepsWhatIsLeft() {
        #expect(SentTiles.rows([], largeText: false) == [])
        #expect(SentTiles.rows([photo], largeText: false) == [[0]])
        #expect(SentTiles.rows([photo, photo, place, file], largeText: false) == [[0, 1, 2, 3]])
        #expect(SentTiles.rows(Array(repeating: photo, count: 8) + [place, file], largeText: false) == [[0, 1, 2, 3], [4, 5, 6, 7], [8, 9]])
    }

    @Test func atAccessibilityTextSizesThePlaceAndEachFileTakeARowOfTheirOwnAndPhotosStayFourToARow() {
        #expect(SentTiles.rows([], largeText: true) == [])
        #expect(SentTiles.rows([place, file], largeText: true) == [[0], [1]])
        #expect(SentTiles.rows(Array(repeating: photo, count: 5) + [place, file, file], largeText: true) == [[0, 1, 2, 3], [4], [5], [6], [7]])
    }

    private let photo = SentAttachment.photo(ShownAttachment(name: "IMG_1.jpg", kind: .image, ref: "r-photo", bytes: 2_400_000))
    private let place = SentAttachment.place(SharedPlace(latitude: 35.73157, longitude: 139.71088))
    private let file = SentAttachment.file(ShownAttachment(name: "AGENTS.md", kind: .text, ref: "r-file", bytes: 8_192))
}
