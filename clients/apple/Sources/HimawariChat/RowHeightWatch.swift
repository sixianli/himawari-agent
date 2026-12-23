#if DEBUG && os(iOS)
import SwiftUI
import UIKit

@MainActor
@Observable
final class RowHeightWatch: NSObject {
    static let shared = RowHeightWatch()
    static let enabled = UserDefaults.standard.bool(forKey: "himawari.chat.heights")
    static let healing = UserDefaults.standard.string(forKey: "himawari.chat.heights.heal")
    static let insertsWithoutBatch = UserDefaults.standard.bool(forKey: "himawari.chat.heights.still")
    static let deaf = UserDefaults.standard.bool(forKey: "himawari.chat.heights.deaf")
    static let identifier = "chat.transcript.heights"
    static let slack: CGFloat = 2

    private(set) var summary = "none"

    @ObservationIgnored private weak var view: UICollectionView?
    @ObservationIgnored private var state: () -> String = { "" }
    @ObservationIgnored private var remeasure: (String) -> Void = { _ in }
    @ObservationIgnored private var link: CADisplayLink?
    @ObservationIgnored private var open: [String: Episode] = [:]
    @ObservationIgnored private var lines: [String] = []
    @ObservationIgnored private var notes: [String] = []
    @ObservationIgnored private let began = CACurrentMediaTime()
    @ObservationIgnored private var frames = 0
    @ObservationIgnored private var worst: [String: Double] = [:]

    private struct Episode {
        let since: CFTimeInterval
        let fittings: Int
        let first: String
        var most: CGFloat
        var ticks = 1
        var healed = false
    }

    private var now: String {
        String(format: "%.2f", CACurrentMediaTime() - began)
    }

    func watch(_ view: UICollectionView, state: @escaping () -> String, remeasure: @escaping (String) -> Void) {
        guard Self.enabled else { return }
        self.view = view
        self.state = state
        self.remeasure = remeasure
        link?.invalidate()
        let link = CADisplayLink(target: self, selector: #selector(look))
        link.add(to: .main, forMode: .common)
        self.link = link
    }

    func note(_ text: String) {
        guard Self.enabled else { return }
        notes.append("\(now) \(text)")
        if notes.count > 12 { notes.removeFirst() }
    }

    @objc private func look() {
        guard let view else { return }
        frames += 1
        var wrong: Set<String> = []
        let cells = view.visibleCells.compactMap { $0 as? TranscriptCell }.filter { $0.key != nil && !$0.isHidden && $0.alpha > 0 }.sorted { $0.frame.minY < $1.frame.minY }
        for cell in cells {
            guard let key = cell.key else { continue }
            if cell.drawnHeight - cell.bounds.height > Self.slack {
                let id = "short|\(key)"
                wrong.insert(id)
                see(id, by: cell.drawnHeight - cell.bounds.height, cell: cell, in: view)
            }
        }
        for (upper, lower) in zip(cells, cells.dropFirst()) where upper.frame.maxY - lower.frame.minY > Self.slack {
            let id = "overlap|\(upper.key ?? "")|\(lower.key ?? "")"
            wrong.insert(id)
            see(id, by: upper.frame.maxY - lower.frame.minY, cell: lower, in: view)
        }
        for id in open.keys where !wrong.contains(id) { close(id) }
        if frames % 30 == 0 { publish() }
    }

    private func see(_ id: String, by amount: CGFloat, cell: TranscriptCell, in view: UICollectionView) {
        guard var episode = open[id] else {
            let planned = view.indexPath(for: cell).flatMap { view.layoutAttributesForItem(at: $0)?.frame }
            open[id] = Episode(since: CACurrentMediaTime(), fittings: cell.fittings, first: "cell=\(Self.text(cell.frame)) planned=\(planned.map(Self.text) ?? "-") drawn=\(Int(cell.drawnHeight)) moved=\(Int(cell.transform.ty)) anim=\(cell.layer.animationKeys()?.joined(separator: "+") ?? "-") list=\(view.layer.animationKeys()?.joined(separator: "+") ?? "-") busy=\(view.hasUncommittedUpdates) \(state())", most: amount)
            return
        }
        episode.most = max(episode.most, amount)
        episode.ticks += 1
        if episode.ticks == 20, !episode.healed, let healing = Self.healing, let key = cell.key {
            episode.healed = true
            if healing == "invalidate" { cell.invalidateIntrinsicContentSize() } else { remeasure(key) }
            note("healed \(id) with \(healing) after \(episode.ticks) frames, short by \(Int(amount))")
        }
        if episode.ticks == 60 {
            lines.append("STUCK \(now) \(id) by=\(Int(amount)) fittings=\(cell.fittings - episode.fittings) now cell=\(Self.text(cell.frame)) drawn=\(Int(cell.drawnHeight)) \(state()) FIRST \(episode.first) NOTES \(notes.joined(separator: " ; "))")
        }
        open[id] = episode
    }

    private func close(_ id: String) {
        guard let episode = open.removeValue(forKey: id) else { return }
        let seconds = CACurrentMediaTime() - episode.since
        let kind = String(id.prefix { $0 != ":" })
        worst[kind] = max(worst[kind] ?? 0, seconds)
        if episode.ticks >= 6 {
            lines.append("\(now) \(id) lasted=\(String(format: "%.2f", seconds)) frames=\(episode.ticks) most=\(Int(episode.most)) \(episode.first)")
        }
    }

    private func publish() {
        let kinds = worst.sorted { $0.key < $1.key }.map { "\($0.key)=\(String(format: "%.2f", $0.value))s" }.joined(separator: " ")
        let next = "frames=\(frames) open=\(open.count) worst[\(kinds)] episodes=\(lines.count)\n" + lines.suffix(60).joined(separator: "\n")
        if next != summary { summary = next }
    }

    private static func text(_ frame: CGRect) -> String {
        "\(Int(frame.minY))+\(Int(frame.height))"
    }
}

struct RowHeightProbe: View {
    var body: some View {
        if RowHeightWatch.enabled {
            Color.clear
                .frame(width: .zero, height: .zero)
                .accessibilityElement()
                .accessibilityIdentifier(RowHeightWatch.identifier)
                .accessibilityValue(RowHeightWatch.shared.summary)
        }
    }
}
#endif
