#if os(iOS)
import HimawariCore
import HimawariDesign
import SwiftUI
import UIKit
import os

enum A11yExp {
    static let variant = UserDefaults.standard.string(forKey: "HimawariA11yExp") ?? ""
    static let log = Logger(subsystem: "himawari.a11yexp", category: "exp")
    static func has(_ flag: String) -> Bool { variant.split(separator: "+").contains(Substring(flag)) }
}

struct TranscriptJump: Equatable {
    let rowId: String
    let nonce: Int
}

struct TranscriptCollection: UIViewRepresentable {
    let threadId: String
    let models: [ChatRowModel]
    let actions: ChatRowActions
    let topInset: CGFloat
    let bottomInset: CGFloat
    let timeReveal: TimeReveal
    let jump: TranscriptJump?
    let latestJumps: Int
    let reduceMotion: Bool
    let farFromLatest: (Bool) -> Void
    let nearTop: () -> Void
    let userScrolled: () -> Void
    let scrollsToTopAfter: Double?

    func makeCoordinator() -> TranscriptCoordinator {
        TranscriptCoordinator()
    }

    func makeUIView(context: Context) -> TranscriptCollectionView {
        context.coordinator.makeView()
    }

    func updateUIView(_ view: TranscriptCollectionView, context: Context) {
        context.coordinator.update(with: self, environment: context.environment)
    }
}

final class TranscriptCollectionView: UICollectionView {
    var sizeChanged: () -> Void = {}
    private var laidOutSize = CGSize.zero

    override func layoutSubviews() {
        super.layoutSubviews()
        if bounds.size != laidOutSize {
            laidOutSize = bounds.size
            sizeChanged()
        }
    }
}

final class RisingLayout: UICollectionViewCompositionalLayout {
    var rising: Set<IndexPath> = []

    override func initialLayoutAttributesForAppearingItem(at itemIndexPath: IndexPath) -> UICollectionViewLayoutAttributes? {
        guard rising.contains(itemIndexPath), let attributes = layoutAttributesForItem(at: itemIndexPath)?.copy() as? UICollectionViewLayoutAttributes else {
            return super.initialLayoutAttributesForAppearingItem(at: itemIndexPath)
        }
        attributes.transform = CGAffineTransform(translationX: 0, y: attributes.size.height)
        return attributes
    }

    override func finalizeCollectionViewUpdates() {
        super.finalizeCollectionViewUpdates()
        rising = []
    }
}

struct A11yProbeList: UIViewRepresentable {
    let texts: [String]
    let hosting: Bool

    func makeCoordinator() -> Probe { Probe(texts: texts, hosting: hosting) }

    func makeUIView(context: Context) -> UICollectionView {
        let size = NSCollectionLayoutSize(widthDimension: .fractionalWidth(1), heightDimension: .estimated(80))
        let group = NSCollectionLayoutGroup.vertical(layoutSize: size, subitems: [NSCollectionLayoutItem(layoutSize: size)])
        let view = UICollectionView(frame: .zero, collectionViewLayout: UICollectionViewCompositionalLayout(section: NSCollectionLayoutSection(group: group)))
        view.backgroundColor = .clear
        view.dataSource = context.coordinator
        view.register(UICollectionViewCell.self, forCellWithReuseIdentifier: "c")
        return view
    }

    func updateUIView(_ view: UICollectionView, context: Context) {}

    final class Probe: NSObject, UICollectionViewDataSource {
        let texts: [String]
        let hosting: Bool
        init(texts: [String], hosting: Bool) {
            self.texts = texts
            self.hosting = hosting
        }

        func collectionView(_ collectionView: UICollectionView, numberOfItemsInSection section: Int) -> Int { texts.count }

        func collectionView(_ collectionView: UICollectionView, cellForItemAt indexPath: IndexPath) -> UICollectionViewCell {
            let cell = collectionView.dequeueReusableCell(withReuseIdentifier: "c", for: indexPath)
            let text = texts[indexPath.item]
            if hosting {
                cell.contentConfiguration = UIHostingConfiguration { Text(text).font(.body) }
            } else {
                var content = UIListContentConfiguration.cell()
                content.text = text
                cell.contentConfiguration = content
            }
            return cell
        }
    }
}

@MainActor
final class TranscriptCoordinator: NSObject, UICollectionViewDelegate {
    static let screen = "chat"
    private var view: TranscriptCollectionView?
    private var source: UICollectionViewDiffableDataSource<Int, String>?
    private var models: [String: ChatRowModel] = [:]
    private var order: [String] = []
    private var actions: ChatRowActions?
    private var environment = EnvironmentValues()
    private var timeReveal: TimeReveal?
    private var pinned = true
    private var landed = false
    private var userHasScrolled = false
    private var lastJump: TranscriptJump?
    private var lastLatestJumps = 0
    private var reduceMotion = false
    private var farFromLatest: (Bool) -> Void = { _ in }
    private var nearTop: () -> Void = {}
    private var userScrolled: () -> Void = {}
    private var wasFar = false
    private var sizeWatch: NSKeyValueObservation?
    private var nearTopHeight: CGFloat?
    private var userMoving = false
    private var settling = false
    private var topScrollScheduled = false
    private var threadId: String?
    private var look: Look?
    private let heights = TranscriptHeights()

    private struct Look: Equatable {
        let timeRevealWidth: CGFloat
        let offline: Bool
        let still: Bool
    }

    static let nearTopRatio: CGFloat = 1

    func makeView() -> TranscriptCollectionView {
        let size = NSCollectionLayoutSize(widthDimension: .fractionalWidth(1), heightDimension: .estimated(80))
        let item = NSCollectionLayoutItem(layoutSize: size)
        let group = NSCollectionLayoutGroup.vertical(layoutSize: size, subitems: [item])
        let layout = RisingLayout(section: NSCollectionLayoutSection(group: group))
        let view = TranscriptCollectionView(frame: .zero, collectionViewLayout: layout)
        view.backgroundColor = .clear
        view.showsVerticalScrollIndicator = false
        view.keyboardDismissMode = .interactive
        view.alwaysBounceVertical = true
        view.contentInsetAdjustmentBehavior = .always
        view.topEdgeEffect.style = .soft
        view.delegate = self
        view.accessibilityIdentifier = "chat.transcript"
        let registration = UICollectionView.CellRegistration<TranscriptCell, String> { [weak self] cell, _, id in
            let started = CACurrentMediaTime()
            if A11yExp.has("stable"), cell.key == id, cell.model == self?.models[id], cell.contentConfiguration != nil {
                A11yExp.log.notice("EXP keep \(id, privacy: .public) stack=\(Thread.callStackSymbols.prefix(40).joined(separator: " || "), privacy: .public)")
                return
            }
            A11yExp.log.notice("EXP configure \(id, privacy: .public) cell=\(UInt(bitPattern: ObjectIdentifier(cell).hashValue), privacy: .public) t=\(started, privacy: .public)")
            cell.heights = self?.heights
            cell.key = id
            cell.model = self?.models[id]
            self?.configure(cell, id: id)
            TranscriptCost.shared.configured(since: started)
        }
        source = UICollectionViewDiffableDataSource(collectionView: view) { collection, path, id in
            collection.dequeueConfiguredReusableCell(using: registration, for: path, item: id)
        }
        view.sizeChanged = { [weak self] in self?.contentSizeChanged() }
        sizeWatch = view.observe(\.contentSize, options: [.new]) { [weak self] _, _ in
            MainActor.assumeIsolated { self?.contentSizeChanged() }
        }
        self.view = view
        return view
    }

    private func configure(_ cell: UICollectionViewCell, id: String) {
        guard let model = models[id], let actions, let timeReveal else { return }
        let environment = environment
        cell.backgroundConfiguration = .clear()
        cell.contentConfiguration = UIHostingConfiguration {
            ChatRowView(model: model, actions: actions)
                .padding(.horizontal, DesignTokens.Chat.bubbleEdge)
                .modifier(TimeRevealOffset(reveal: timeReveal))
                .environment(\.openURL, environment.openURL)
                .environment(\.stillFrames, environment.stillFrames)
                .environment(\.processOffline, environment.processOffline)
                .environment(\.writtenSoFar, environment.writtenSoFar)
                .environment(\.processStepsOpenAfter, environment.processStepsOpenAfter)
                .environment(\.listClock, environment.listClock)
                .environment(\.timeRevealWidth, environment.timeRevealWidth)
                .environment(\.chatAttachmentImage, environment.chatAttachmentImage)
                .environment(\.chatFilePreview, environment.chatFilePreview)
                .environment(\.fileViewerMarkdown, environment.fileViewerMarkdown)
        }
        .margins(.all, 0)
        .minSize(height: .zero)
        A11yExp.log.notice("EXP content \(id, privacy: .public) view=\(UInt(bitPattern: ObjectIdentifier(cell.contentView).hashValue), privacy: .public)")
    }

    func update(with transcript: TranscriptCollection, environment: EnvironmentValues) {
        guard let view, let source else { return }
        if threadId != transcript.threadId {
            threadId = transcript.threadId
            pinned = true
            landed = false
            userHasScrolled = false
            nearTopHeight = nil
        }
        let look = Look(timeRevealWidth: environment.timeRevealWidth, offline: environment.processOffline, still: environment.stillFrames)
        let lookChanged = self.look != nil && self.look != look
        self.look = look
        self.environment = environment
        actions = transcript.actions
        timeReveal = transcript.timeReveal
        reduceMotion = transcript.reduceMotion
        farFromLatest = transcript.farFromLatest
        nearTop = transcript.nearTop
        userScrolled = transcript.userScrolled
        let insets = UIEdgeInsets(top: transcript.topInset, left: 0, bottom: transcript.bottomInset, right: 0)
        if view.contentInset != insets, !(A11yExp.has("fixedinset") && view.contentInset.top > 0) {
            view.contentInset = insets
            view.verticalScrollIndicatorInsets = insets
        }

        let newOrder = transcript.models.map(\.row.id)
        var newModels: [String: ChatRowModel] = [:]
        for model in transcript.models { newModels[model.row.id] = model }
        let changed = newOrder.filter { id in models[id].map { $0 != newModels[id] } ?? false }
        A11yExp.log.notice("EXP update size=\(String(describing: environment.dynamicTypeSize), privacy: .public) changed=\(changed.joined(separator: ","), privacy: .public) order=\(newOrder == self.order, privacy: .public) look=\(lookChanged, privacy: .public) offset=\(view.contentOffset.y, privacy: .public)")
        let prepended = !order.isEmpty && newOrder.count > order.count && Array(newOrder.suffix(order.count)) == order
        let keepFromBottom = prepended ? view.contentSize.height - view.contentOffset.y : nil
        let stayPinned = pinned || !landed
        models = newModels
        useAnswerStyle(transcript.models, environment: environment)
        if lookChanged, !A11yExp.has("stable") { redrawAll() }

        if newOrder != order {
            let arriving = TranscriptArrivals.atTheEnd(from: order, to: newOrder)
            order = newOrder
            var snapshot = NSDiffableDataSourceSnapshot<Int, String>()
            snapshot.appendSections([0])
            snapshot.appendItems(newOrder)
            snapshot.reconfigureItems(changed.filter(newOrder.contains))
            if let arriving, landed, stayPinned, !reduceMotion, keepFromBottom == nil, let layout = view.collectionViewLayout as? RisingLayout {
                layout.rising = Set(arriving.map { IndexPath(item: $0, section: 0) })
                settling = true
                UIView.animate(.smooth) {
                    source.apply(snapshot, animatingDifferences: true)
                    view.layoutIfNeeded()
                    let target = latestOffset(in: view)
                    if abs(view.contentOffset.y - target) > 0.5 { view.contentOffset.y = target }
                } completion: { [weak self] in
                    self?.settling = false
                    self?.contentSizeChanged()
                }
                return finishUpdate(transcript)
            }
            source.apply(snapshot, animatingDifferences: false)
        } else if !changed.isEmpty {
            var snapshot = source.snapshot()
            snapshot.reconfigureItems(changed)
            source.apply(snapshot, animatingDifferences: false)
        }

        if let keepFromBottom {
            view.layoutIfNeeded()
            view.contentOffset.y = view.contentSize.height - keepFromBottom
        } else if stayPinned, !settling, !(A11yExp.has("noscroll") && landed) {
            scrollToLatest(animated: false)
        }
        finishUpdate(transcript)
    }

    private func finishUpdate(_ transcript: TranscriptCollection) {
        guard let view else { return }

        if transcript.latestJumps != lastLatestJumps {
            lastLatestJumps = transcript.latestJumps
            pinned = true
            scrollToLatest(animated: !reduceMotion)
        }
        if let jump = transcript.jump, jump != lastJump {
            lastJump = jump
            if let index = order.firstIndex(of: jump.rowId) {
                pinned = false
                view.layoutIfNeeded()
                view.scrollToItem(at: IndexPath(item: index, section: 0), at: .centeredVertically, animated: !reduceMotion)
            }
        }
        if let delay = transcript.scrollsToTopAfter, !topScrollScheduled {
            topScrollScheduled = true
            Task { [weak self] in
                try? await Task.sleep(for: .seconds(delay))
                self?.scrollToTop()
            }
        }
    }

    private static func answerText(_ model: ChatRowModel) -> String? {
        guard case let .message(message) = model.row, message.role == .agent else { return nil }
        return model.text
    }

    private func useAnswerStyle(_ rows: [ChatRowModel], environment: EnvironmentValues) {
        guard let herWidth = rows.first?.herWidth else { return }
        let style = AnswerStyle.make(width: AnswerStyle.contentWidth(herWidth: herWidth, dynamicType: environment.dynamicTypeSize), environment: environment, muted: false)
        guard AnswerLayouts.shared.use(style) else { return }
        let texts = rows.compactMap(Self.answerText)
        Task.detached(priority: .userInitiated) {
            AnswerLayouts.shared.prepare(texts, style: style)
        }
    }

    private func redrawAll() {
        guard let view, let source, !order.isEmpty else { return }
        heights.removeAll()
        var snapshot = source.snapshot()
        snapshot.reconfigureItems(snapshot.itemIdentifiers)
        source.apply(snapshot, animatingDifferences: false)
        view.collectionViewLayout.invalidateLayout()
        if pinned || !landed { scrollToLatest(animated: false) }
    }

    private func scrollToTop() {
        guard let view, !order.isEmpty else { return }
        pinned = false
        UIView.animate(withDuration: 3, delay: 0, options: [.curveEaseInOut, .allowUserInteraction]) {
            view.contentOffset.y = -view.adjustedContentInset.top
        }
    }

    private func latestOffset(in view: UICollectionView) -> CGFloat {
        max(-view.adjustedContentInset.top, view.contentSize.height - view.bounds.height + view.adjustedContentInset.bottom)
    }

    private func scrollToLatest(animated: Bool) {
        guard let view, !order.isEmpty else { return }
        view.layoutIfNeeded()
        let target = latestOffset(in: view)
        if abs(view.contentOffset.y - target) > 0.5 {
            view.setContentOffset(CGPoint(x: 0, y: target), animated: animated)
        }
        if !order.isEmpty, view.bounds.height > 0 { landed = true }
    }

    private func contentSizeChanged() {
        guard let view, !userMoving, !settling else { return }
        A11yExp.log.notice("EXP contentSize h=\(view.contentSize.height, privacy: .public) offset=\(view.contentOffset.y, privacy: .public)")
        if A11yExp.has("noscroll"), landed { return }
        if pinned || !landed { scrollToLatest(animated: false) }
    }

    func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
        ScrollHitchMeter.shared.began(Self.screen)
        AnswerPainter.moving = true
        userMoving = true
        userHasScrolled = true
        userScrolled()
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        guard let view else { return }
        let gap = latestOffset(in: view) - view.contentOffset.y
        if userMoving { pinned = gap <= 1 }
        let far = gap > view.bounds.height
        if far != wasFar {
            wasFar = far
            farFromLatest(far)
        }
        if userHasScrolled, view.contentOffset.y + view.adjustedContentInset.top < view.bounds.height * Self.nearTopRatio,
           nearTopHeight != view.contentSize.height {
            nearTopHeight = view.contentSize.height
            nearTop()
        }
    }

    func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) {
        ScrollHitchMeter.shared.ended(Self.screen)
        AnswerPainter.moving = false
        userMoving = false
        guard let view else { return }
        pinned = latestOffset(in: view) - view.contentOffset.y <= 1
    }

    func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
        if !decelerate { ScrollHitchMeter.shared.ended(Self.screen) }
        guard let view, !decelerate else { return }
        AnswerPainter.moving = false
        userMoving = false
        pinned = latestOffset(in: view) - view.contentOffset.y <= 1
    }

    func scrollViewDidEndScrollingAnimation(_ scrollView: UIScrollView) {
        guard let view else { return }
        pinned = latestOffset(in: view) - view.contentOffset.y <= 1
    }
}

@MainActor
public final class TranscriptCost {
    public static let shared = TranscriptCost()
    public private(set) var sizingSeconds: Double = 0
    public private(set) var sizings = 0
    public private(set) var configureSeconds: Double = 0
    public private(set) var configures = 0
    public private(set) var layoutSeconds: Double = 0
    public private(set) var longestLayoutSeconds: Double = 0

    func sized(since started: CFTimeInterval) {
        sizingSeconds += CACurrentMediaTime() - started
        sizings += 1
    }

    func laidOut(since started: CFTimeInterval) {
        let spent = CACurrentMediaTime() - started
        layoutSeconds += spent
        longestLayoutSeconds = max(longestLayoutSeconds, spent)
    }

    public var answerLayoutsBuiltWhileShowing: Int {
        AnswerLayouts.shared.builtWhileShowing
    }

    public func resetLongest() {
        longestLayoutSeconds = 0
    }

    func configured(since started: CFTimeInterval) {
        configureSeconds += CACurrentMediaTime() - started
        configures += 1
    }
}

@MainActor
final class TranscriptHeights {
    struct Fit: Equatable {
        let width: CGFloat
        let textSize: UIContentSizeCategory
        let boldText: UILegibilityWeight

        init(width: CGFloat, traits: UITraitCollection) {
            self.width = width
            textSize = traits.preferredContentSizeCategory
            boldText = traits.legibilityWeight
        }
    }

    private struct Entry {
        let model: ChatRowModel
        let fit: Fit
        let height: CGFloat
    }

    private var entries: [String: Entry] = [:]

    func height(of key: String, model: ChatRowModel, fit: Fit) -> CGFloat? {
        guard let entry = entries[key], entry.fit == fit, entry.model == model else { return nil }
        return entry.height
    }

    func remember(_ height: CGFloat, of key: String, model: ChatRowModel, fit: Fit) {
        guard Self.fixedByModel(model) else {
            entries[key] = nil
            return
        }
        entries[key] = Entry(model: model, fit: fit, height: height)
    }

    func removeAll() {
        entries.removeAll()
    }

    static func fixedByModel(_ model: ChatRowModel) -> Bool {
        switch model.row {
        case let .message(message):
            message.files.isEmpty && (message.options == nil || model.optionsAnswered)
        case .sent, .queued:
            true
        case let .process(_, line, _, since, _):
            if case .waiting = line { false } else { since == nil }
        case .streaming, .awaiting:
            false
        }
    }
}

final class TranscriptCell: UICollectionViewCell {
    var heights: TranscriptHeights?
    var key: String?
    var model: ChatRowModel?

    override func layoutSubviews() {
        let started = CACurrentMediaTime()
        super.layoutSubviews()
        contentView.layoutIfNeeded()
        TranscriptCost.shared.laidOut(since: started)
    }

    override func preferredLayoutAttributesFitting(_ layoutAttributes: UICollectionViewLayoutAttributes) -> UICollectionViewLayoutAttributes {
        let fit = TranscriptHeights.Fit(width: layoutAttributes.size.width, traits: traitCollection)
        if let heights, let key, let model, let height = heights.height(of: key, model: model, fit: fit) {
            A11yExp.log.notice("EXP cached \(key, privacy: .public) h=\(height, privacy: .public) cat=\(self.traitCollection.preferredContentSizeCategory.rawValue, privacy: .public) t=\(CACurrentMediaTime(), privacy: .public)")
            let attributes = layoutAttributes.copy() as? UICollectionViewLayoutAttributes ?? layoutAttributes
            attributes.size.height = height
            return attributes
        }
        let started = CACurrentMediaTime()
        let attributes = super.preferredLayoutAttributesFitting(layoutAttributes)
        TranscriptCost.shared.sized(since: started)
        A11yExp.log.notice("EXP measured \(self.key ?? "-", privacy: .public) h=\(attributes.size.height, privacy: .public) cat=\(self.traitCollection.preferredContentSizeCategory.rawValue, privacy: .public) t=\(CACurrentMediaTime(), privacy: .public)")
        if let heights, let key, let model {
            heights.remember(attributes.size.height, of: key, model: model, fit: fit)
        }
        return attributes
    }
}

#endif
