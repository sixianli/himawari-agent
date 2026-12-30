import Foundation

public protocol PhoneFolderKeeping: Sendable {
    func chosen() async throws -> ChosenFolders
    func choose(_ folder: URL, named: @escaping @Sendable (ChosenFolder.Place) -> String) async throws
    func drop(_ folderId: String) async throws
    func setCanChange(_ canChange: Bool, of folderId: String) async throws
    func turn(on: Bool) async throws
}
