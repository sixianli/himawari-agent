#if os(macOS)
import AppKit
import SwiftUI

struct FolderDragSource: NSViewRepresentable {
    let folder: URL

    func makeNSView(context: Context) -> FolderDragView { FolderDragView(folder: folder) }

    func updateNSView(_ view: FolderDragView, context: Context) { view.folder = folder }
}

final class FolderDragView: NSView, NSDraggingSource {
    var folder: URL

    init(folder: URL) {
        self.folder = folder
        super.init(frame: .zero)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    var carried: any NSPasteboardWriting { folder as NSURL }

    override var mouseDownCanMoveWindow: Bool { false }

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func resetCursorRects() { addCursorRect(bounds, cursor: .openHand) }

    override func mouseDown(with event: NSEvent) {}

    override func mouseDragged(with event: NSEvent) {
        let icon = NSWorkspace.shared.icon(forFile: folder.path)
        let grabbed = convert(event.locationInWindow, from: nil)
        let item = NSDraggingItem(pasteboardWriter: carried)
        item.setDraggingFrame(
            NSRect(x: grabbed.x - icon.size.width / 2, y: grabbed.y - icon.size.height / 2, width: icon.size.width, height: icon.size.height),
            contents: icon
        )
        beginDraggingSession(with: [item], event: event, source: self)
    }

    func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation {
        [.copy, .link, .generic]
    }
}
#endif
