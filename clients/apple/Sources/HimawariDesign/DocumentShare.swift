import Foundation
import HimawariCore
import SwiftUI

public struct DocumentShareChoices: View {
    let name: String
    let detailed: Bool
    let choose: (DocumentShareFormat) -> Void

    public init(name: String, detailed: Bool = true, choose: @escaping (DocumentShareFormat) -> Void) {
        self.name = name
        self.detailed = detailed
        self.choose = choose
    }

    public var body: some View {
        Button {
            choose(.pdf)
        } label: {
            Text(DocumentShareText.pdf)
            if detailed { Text(DocumentShareText.pdfDetail) }
        }
        Button {
            choose(.original)
        } label: {
            Text(DocumentShareText.original(name))
            if detailed { Text(DocumentShareText.originalDetail) }
        }
    }
}

public enum DocumentShareText {
    public static var pdf: String { FileViewerText.text("sharePDF") }
    public static var pdfDetail: String { FileViewerText.text("sharePDFDetail") }
    public static var originalDetail: String { FileViewerText.text("shareOriginalDetail") }
    public static var failed: String { FileViewerText.text("sharePDFFailed") }
    public static var shareOriginalInstead: String { FileViewerText.text("shareOriginalInstead") }
    public static var cancel: String { FileViewerText.text("cancel") }

    public static func original(_ name: String) -> String {
        let ext = (name as NSString).pathExtension.lowercased()
        return ext.isEmpty ? FileViewerText.text("shareOriginal") : FileViewerText.format("shareOriginalExtension", ext)
    }
}

public extension View {
    func documentPDFFailure(_ original: Binding<URL?>) -> some View {
        alert(
            DocumentShareText.failed,
            isPresented: Binding(get: { original.wrappedValue != nil }, set: { if !$0 { original.wrappedValue = nil } }),
            presenting: original.wrappedValue
        ) { url in
            Button(DocumentShareText.shareOriginalInstead) { SystemShare.present([url]) }
            Button(DocumentShareText.cancel, role: .cancel) {}
        }
    }
}
