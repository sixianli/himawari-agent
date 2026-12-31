#if DEBUG && os(iOS)
import SwiftUI
import UIKit

@MainActor
@Observable
final class SendMotionWatch: NSObject {
    static let shared = SendMotionWatch()
    static let enabled = UserDefaults.standard.bool(forKey: "himawari.chat.motion")
    static let identifier = "chat.transcript.motion"
    static let watchedSeconds: CFTimeInterval = 4

    private(set) var summary = "none"

    @ObservationIgnored private weak var view: UICollectionView?
    @ObservationIgnored private var link: CADisplayLink?
    @ObservationIgnored private var began: CFTimeInterval?
    @ObservationIgnored private var anchor: String?
    @ObservationIgnored private var travel = RowTravel()
    @ObservationIgnored private var trace: [String] = []
    @ObservationIgnored private var lastLine = ""
    @ObservationIgnored private var frames = 0
    @ObservationIgnored private var sends = 0

    func watch(_ view: UICollectionView) {
        guard Self.enabled else { return }
        self.view = view
        link?.invalidate()
        let link = CADisplayLink(target: self, selector: #selector(look))
        link.add(to: .main, forMode: .common)
        self.link = link
    }

    func sent() {
        guard Self.enabled, let view else { return }
        sends += 1
        began = CACurrentMediaTime()
        travel = RowTravel()
        trace = []
        lastLine = ""
        frames = 0
        summary = "sends=\(sends) watching"
        anchor = cells(in: view).last { place(of: $0, in: view).maxY <= view.bounds.height - view.adjustedContentInset.bottom + 1 }?.key
        note("sent")
        look()
    }

    func note(_ text: String) {
        guard Self.enabled, let began else { return }
        trace.append("\(milliseconds(since: began)) * \(text)")
    }

    private func cells(in view: UICollectionView) -> [TranscriptCell] {
        view.visibleCells.compactMap { $0 as? TranscriptCell }.filter { $0.key != nil && !$0.isHidden }.sorted { $0.frame.minY < $1.frame.minY }
    }

    private func place(of cell: TranscriptCell, in view: UICollectionView) -> CGRect {
        let list = view.layer.presentation() ?? view.layer
        let shown = cell.layer.presentation() ?? cell.layer
        return shown.frame.offsetBy(dx: 0, dy: -list.bounds.minY)
    }

    private func milliseconds(since began: CFTimeInterval) -> Int {
        Int((CACurrentMediaTime() - began) * 1000)
    }

    @objc private func look() {
        guard let view, let began else { return }
        frames += 1
        let shown = cells(in: view)
        if let anchor, let cell = shown.first(where: { $0.key == anchor }) {
            travel.saw(place(of: cell, in: view).minY)
        }
        let rows = shown.suffix(4).map { cell in
            let place = place(of: cell, in: view)
            return "\(cell.key == anchor ? "A" : String((cell.key ?? "").prefix(3)))\(Int(place.minY.rounded()))+\(Int(place.height.rounded()))"
        }
        let line = "\(rows.joined(separator: " ")) off=\(Int(view.contentOffset.y)) all=\(Int(view.contentSize.height)) in=\(Int(view.adjustedContentInset.bottom))"
        if line != lastLine {
            lastLine = line
            trace.append("\(milliseconds(since: began)) \(line)")
        }
        guard CACurrentMediaTime() - began > Self.watchedSeconds else { return }
        summary = "sends=\(sends) done frames=\(frames) up=\(Int(travel.up.rounded())) down=\(Int(travel.down.rounded())) step=\(Int(travel.largestStep.rounded()))\n" + trace.joined(separator: "\n")
        self.began = nil
    }
}

struct SendMotionProbe: View {
    var body: some View {
        if SendMotionWatch.enabled {
            Color.clear
                .frame(width: .zero, height: .zero)
                .accessibilityElement()
                .accessibilityIdentifier(SendMotionWatch.identifier)
                .accessibilityValue(SendMotionWatch.shared.summary)
        }
    }
}
#endif
