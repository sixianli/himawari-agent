#if os(iOS)
import HimawariCore
import HimawariDesign
import os
import SwiftUI
import UIKit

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
    let nearLatest: (Bool) -> Void
    let nearTop: () -> Void
    let watched: String?
    let found: (String, AnswerSpot) -> Void
    let scrollsToTopAfter: Double?

    func makeCoordinator() -> TranscriptCoordinator {
        TranscriptCoordinator()
    }

    func makeUIView(context: Context) -> TranscriptCollectionView {
        context.coordinator.makeView()
    }

    func updateUIView(_ view: TranscriptCollectionView, context: Context) {
        let coordinator = context.coordinator
        TranscriptCost.shared.listUpdated()
        let bringsOlder = coordinator.isAboutToShowOlderRows(models)
        let built = TranscriptCost.shared.configures
        MainWork.shared.measure(bringsOlder ? "older-rows" : "list-update") {
            coordinator.update(with: self, environment: context.environment)
        }
        if bringsOlder { TranscriptCost.shared.olderArrived(building: TranscriptCost.shared.configures - built) }
    }
}

final class TranscriptCollectionView: UICollectionView {
    private static let probe = Logger(subsystem: Bundle.main.bundleIdentifier ?? "himawari", category: "touch-probe")
    var sizeChanged: () -> Void = {}
    private var laidOutSize = CGSize.zero
    private var passes = 0
    private var contentGrewDuringPass = false

    override func layoutSubviews() {
        passes += 1
        MainWork.shared.measure("list-layout") {
            super.layoutSubviews()
            if fitRowsToWhatTheyDraw() { super.layoutSubviews() }
        }
        passes -= 1
        guard passes == 0 else {
            #if DEBUG
            RowHeightWatch.shared.note("laid out inside its own layout")
            #endif
            return
        }
        if bounds.size != laidOutSize || contentGrewDuringPass {
            laidOutSize = bounds.size
            contentGrewDuringPass = false
            sizeChanged()
        }
    }

    override func accessibilityHitTest(_ point: CGPoint, event: UIEvent?) -> Any? {
        if UserDefaults.standard.bool(forKey: "OldTouch") { return super.accessibilityHitTest(point, event: event) }
        if let window {
            let touched = window.hitTest(convert(point, to: window), with: event)
            Self.probe.info("TOUCH_PROBE point=\(Int(point.x)),\(Int(point.y)) window=\(Int(self.convert(point, to: window).x)),\(Int(self.convert(point, to: window).y)) offset=\(Int(self.contentOffset.y)) touched=\(touched.map { String(describing: type(of: $0)) } ?? "nil", privacy: .public) mine=\(touched?.isDescendant(of: self) == true)")
        }
        guard let window, window.hitTest(convert(point, to: window), with: event)?.isDescendant(of: self) == true else { return nil }
        return super.accessibilityHitTest(point, event: event)
    }

    func contentSizeChanged() {
        guard passes == 0 else {
            contentGrewDuringPass = true
            return
        }
        sizeChanged()
    }

    private func fitRowsToWhatTheyDraw() -> Bool {
        guard let layout = collectionViewLayout as? TranscriptStackLayout else { return false }
        var moved = false
        for case let cell as TranscriptCell in visibleCells where cell.drewAnew {
            cell.drewAnew = false
            guard cell.bounds.width == bounds.width, let id = cell.key, let height = layout.stack.correction(for: id, drawn: cell.drawn) else { continue }
            #if DEBUG
            RowHeightWatch.shared.corrected(id, from: layout.stack.height(of: id), to: height)
            #endif
            cell.rememberDrawn(height)
            if layout.use(height, for: id) { moved = true }
        }
        return moved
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
    private static let logger = Logger(subsystem: Bundle.main.bundleIdentifier ?? "himawari", category: "transcript")
    private var follower: TranscriptFollower?
    private var pinned = true {
        didSet {
            guard pinned != oldValue, let view else { return }
            if !pinned { follower?.stop() }
            let gap = Int(latestOffset(in: view) - view.contentOffset.y)
            Self.logger.info("pinned=\(self.pinned) gap=\(gap) touched=\(self.userTouched) tracking=\(view.isTracking) decelerating=\(view.isDecelerating) following=\(self.follower?.isMoving == true) rows=\(self.order.count)")
        }
    }
    private var landed = false
    private var holding = false
    private var userHasScrolled = false
    private var lastJump: TranscriptJump?
    private var lastLatestJumps = 0
    private var reduceMotion = false
    private var farFromLatest: (Bool) -> Void = { _ in }
    private var nearLatest: (Bool) -> Void = { _ in }
    private var nearTop: () -> Void = {}
    private var watched: String?
    private var found: (String, AnswerSpot) -> Void = { _, _ in }
    private var lastFound: (id: String, spot: AnswerSpot)?
    private var wasFar = false
    private var wasNear = true
    private var sizeWatch: NSKeyValueObservation?
    private var nearTopHeight: CGFloat?
    private var userTouched = false
    private var insets = UIEdgeInsets.zero
    private var topScrollScheduled = false
    private var threadId: String?
    private var look: Look?
    private let heights = TranscriptHeights()
    private var restyles = 0
    private var waiting: (transcript: TranscriptCollection, environment: EnvironmentValues, from: Int)?

    private struct Look: Equatable {
        let colorScheme: ColorScheme
        let dynamicType: DynamicTypeSize
        let font: ChatFontChoice
        let timeRevealWidth: CGFloat
        let offline: Bool
        let still: Bool
    }

    static let nearTopRatio: CGFloat = 1
    static let nearScreens: CGFloat = 2

    func makeView() -> TranscriptCollectionView {
        let layout = TranscriptStackLayout()
        let view = TranscriptCollectionView(frame: .zero, collectionViewLayout: layout)
        view.backgroundColor = .clear
        view.showsVerticalScrollIndicator = false
        view.keyboardDismissMode = .interactive
        view.alwaysBounceVertical = true
        view.contentInsetAdjustmentBehavior = .always
        view.topEdgeEffect.style = .soft
        view.delegate = self
        view.accessibilityIdentifier = "chat.transcript"
        view.selfSizingInvalidation = .disabled
        let registration = UICollectionView.CellRegistration<TranscriptCell, String> { [weak self] cell, _, id in
            let started = CACurrentMediaTime()
            MainWork.shared.measure("row-configure") {
                cell.heights = self?.heights
                cell.key = id
                cell.model = self?.models[id]
                self?.configure(cell, id: id)
            }
            TranscriptCost.shared.configured(since: started)
        }
        source = UICollectionViewDiffableDataSource(collectionView: view) { collection, path, id in
            collection.dequeueConfiguredReusableCell(using: registration, for: path, item: id)
        }
        layout.rows = { [weak self] in self?.source?.snapshot().itemIdentifiers ?? [] }
        view.sizeChanged = { [weak self] in self?.contentSizeChanged() }
        view.registerForTraitChanges([UITraitPreferredContentSizeCategory.self, UITraitUserInterfaceStyle.self, UITraitLegibilityWeight.self]) { [weak self] (_: TranscriptCollectionView, _: UITraitCollection) in
            self?.restyle()
        }
        sizeWatch = view.observe(\.contentSize, options: [.new]) { view, _ in
            MainActor.assumeIsolated { view.contentSizeChanged() }
        }
        self.view = view
        follower = TranscriptFollower(view) { [weak self] in
            guard let self, let view = self.view, self.pinned, !self.userMoving else { return nil }
            return self.latestOffset(in: view)
        } stopped: { [weak self] in
            self?.useInsets()
        }
        #if DEBUG
        SendMotionWatch.shared.watch(view)
        RowHeightWatch.shared.watch(view) { [weak self] in
            guard let self else { return "" }
            return "following=\(self.follower?.isMoving == true) pinned=\(self.pinned) touched=\(self.userTouched) landed=\(self.landed) gap=\(Int(self.latestOffset(in: view) - view.contentOffset.y)) rows=\(self.order.count) tail=\(self.order.suffix(4).joined(separator: ","))"
        }
        #endif
        return view
    }

    private func configure(_ cell: UICollectionViewCell, id: String) {
        guard let model = models[id], let actions, let timeReveal else { return }
        let environment = environment
        cell.backgroundConfiguration = .clear()
        cell.contentConfiguration = UIHostingConfiguration {
            ChatRowView(model: model, actions: actions)
                .fixedSize(horizontal: false, vertical: true)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { [weak cell, weak list = self.view] height in
                    guard let cell = cell as? TranscriptCell, let list else { return }
                    let drawn = DrawnRow(id: id, height: height.roundedUp(to: list.traitCollection.displayScale))
                    cell.drawn = drawn
                    guard let layout = list.collectionViewLayout as? TranscriptStackLayout, cell.key == id, layout.stack.correction(for: id, drawn: drawn) != nil else { return }
                    cell.drewAnew = true
                    list.setNeedsLayout()
                }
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
                .environment(\.chatFileStatus, environment.chatFileStatus)
                .environment(\.chatOpenSentFile, environment.chatOpenSentFile)
                .environment(\.chatPreparingProblem, environment.chatPreparingProblem)
                .environment(\.chatFilePreview, environment.chatFilePreview)
                .environment(\.fileViewerMarkdown, environment.fileViewerMarkdown)
                .environment(\.liftBoard, environment.liftBoard)
                .environment(\.chatFont, environment.chatFont)
        }
        .margins(.all, 0)
        .minSize(height: .zero)
    }

    private func followChatTextSize(of view: UICollectionView, environment: EnvironmentValues) {
        let overridden = view.traitOverrides.contains(UITraitPreferredContentSizeCategory.self)
        guard environment.chatSizeStep != ChatTextSize.standard else {
            if overridden { view.traitOverrides.remove(UITraitPreferredContentSizeCategory.self) }
            return
        }
        let textSize = UIContentSizeCategory(environment.dynamicTypeSize)
        if !overridden || view.traitOverrides.preferredContentSizeCategory != textSize {
            view.traitOverrides.preferredContentSizeCategory = textSize
        }
    }

    func isAboutToShowOlderRows(_ next: [ChatRowModel]) -> Bool {
        !order.isEmpty && next.count > order.count && next.last?.row.id == order.last
    }

    func update(with transcript: TranscriptCollection, environment: EnvironmentValues, mayWait: Bool = true) {
        guard let view, let source else { return }
        #if DEBUG
        TranscriptBuilds.shared.listUpdated()
        LiftTiming.shared.chatRebuilt()
        #endif
        if threadId != transcript.threadId {
            threadId = transcript.threadId
            pinned = true
            landed = false
            userHasScrolled = false
            nearTopHeight = nil
            holding = false
            waiting = nil
        }
        let wasPinned = pinned
        holdWhilePicking(transcript.models, in: view)
        followChatTextSize(of: view, environment: environment)
        let look = Look(colorScheme: environment.colorScheme, dynamicType: environment.dynamicTypeSize, font: environment.chatFont, timeRevealWidth: environment.timeRevealWidth, offline: environment.processOffline, still: environment.stillFrames)
        let lookChanged = self.look != nil && self.look != look
        self.look = look
        self.environment = environment
        actions = transcript.actions
        timeReveal = transcript.timeReveal
        reduceMotion = transcript.reduceMotion
        farFromLatest = transcript.farFromLatest
        nearLatest = transcript.nearLatest
        nearTop = transcript.nearTop
        watched = transcript.watched
        found = transcript.found
        let insets = UIEdgeInsets(top: transcript.topInset, left: 0, bottom: transcript.bottomInset, right: 0)
        let insetsChanged = self.insets != insets
        if insetsChanged {
            #if DEBUG
            SendMotionWatch.shared.note("bottom inset \(Int(self.insets.bottom))>\(Int(insets.bottom))")
            #endif
            self.insets = insets
            let glidesThere = landed && pinned && !reduceMotion && !userMoving
            useInsets(keepingRoomBelow: glidesThere)
        }

        var rising: [String] = []
        let newOrder = transcript.models.map(\.row.id)
        var newModels: [String: ChatRowModel] = [:]
        for model in transcript.models { newModels[model.row.id] = model }
        let changed = newOrder.filter { id in models[id].map { $0 != newModels[id] } ?? false }
        let difference = TranscriptWaiting.firstDifference(from: order, to: newOrder, changed: Set(changed))
        waiting = nil
        if mayWait, let difference, !lookChanged, rowsBelowMayWait(for: transcript),
           TranscriptWaiting.canWait(firstDifference: difference, nearThrough: lastRowNearTheScreen(in: view)) {
            waiting = (transcript, environment, difference)
            return finishUpdate(transcript)
        }
        if difference != nil { TranscriptCost.shared.listApplied() }
        let prepended = !order.isEmpty && newOrder.count > order.count && Array(newOrder.suffix(order.count)) == order
        let stayPinned = pinned || !landed
        let rowsChanged = newOrder != order || !changed.isEmpty
        let handedOver = newOrder != order ? TranscriptArrivals.handedOver(from: order, to: transcript.models.map(\.row)) : [:]
        let anchor = landed && rowsChanged ? readingAnchor(in: view, keeping: Set(newOrder), handedOver: handedOver) : nil
        models = newModels
        useAnswerStyle(transcript.models, environment: environment)
        if lookChanged { restyle() }

        if newOrder != order {
            let arriving = TranscriptArrivals.atTheEnd(from: order, to: newOrder)
            #if DEBUG
            SendMotionWatch.shared.note("rows -\(order.filter { !newOrder.contains($0) }.joined(separator: ",")) +\(newOrder.filter { !order.contains($0) }.joined(separator: ",")) arriving=\(arriving?.count ?? -1) changed=\(changed.count)")
            RowHeightWatch.shared.note("rows -\(order.filter { !newOrder.contains($0) }.joined(separator: ",")) +\(newOrder.filter { !order.contains($0) }.joined(separator: ",")) arriving=\(arriving?.count ?? -1) pinned=\(stayPinned)")
            #endif
            order = newOrder
            var snapshot = NSDiffableDataSourceSnapshot<Int, String>()
            snapshot.appendSections([0])
            snapshot.appendItems(newOrder)
            snapshot.reconfigureItems(changed.filter(newOrder.contains))
            let layout = view.collectionViewLayout as? TranscriptStackLayout
            layout?.handOver(handedOver)
            layout?.held = anchor
            MainWork.shared.measure("rows-apply") {
                source.apply(snapshot, animatingDifferences: false)
            }
            layout?.held = nil
            if let arriving, landed, stayPinned, !reduceMotion { rising = arriving.map { newOrder[$0] } }
        } else if !changed.isEmpty {
            var snapshot = source.snapshot()
            snapshot.reconfigureItems(changed)
            source.apply(snapshot, animatingDifferences: false)
        }

        if let anchor {
            MainWork.shared.measure("rows-hold") { keep(anchor, in: view) }
        }
        rise(rising, in: view)
        if stayPinned, !prepended, !userMoving, difference != nil || insetsChanged || lookChanged || !landed || !wasPinned {
            followLatest()
        }
        finishUpdate(transcript)
    }

    private func useInsets(keepingRoomBelow: Bool = false) {
        guard let view else { return }
        var used = insets
        if keepingRoomBelow { used.bottom = max(insets.bottom, view.contentInset.bottom) }
        guard view.contentInset != used else { return }
        view.contentInset = used
        view.verticalScrollIndicatorInsets = used
    }

    private func rise(_ ids: [String], in view: UICollectionView) {
        guard !ids.isEmpty else { return }
        view.layoutIfNeeded()
        let cells = ids.compactMap { id in order.firstIndex(of: id).flatMap { view.cellForItem(at: IndexPath(item: $0, section: 0)) } }
        let travel = cells.reduce(0) { $0 + $1.bounds.height }
        for cell in cells { cell.contentView.transform = CGAffineTransform(translationX: 0, y: travel) }
        UIView.animate(springDuration: Glide.seconds, bounce: 0, options: .allowUserInteraction) {
            for cell in cells { cell.contentView.transform = .identity }
        }
    }

    private func rowsBelowMayWait(for transcript: TranscriptCollection) -> Bool {
        landed && !pinned && !holding
            && transcript.jump == lastJump && transcript.latestJumps == lastLatestJumps
            && transcript.watched.map(order.contains) ?? true
    }

    private func lastRowNearTheScreen(in view: UICollectionView) -> Int? {
        let near = CGRect(x: 0, y: view.contentOffset.y, width: view.bounds.width, height: view.bounds.height * Self.nearScreens)
        return view.collectionViewLayout.layoutAttributesForElements(in: near)?.map(\.indexPath.item).max()
    }

    private func bringWaitingRowsWhenNear(in view: UICollectionView) {
        guard let waiting, let last = lastRowNearTheScreen(in: view), !TranscriptWaiting.canWait(firstDifference: waiting.from, nearThrough: last) || last >= order.count - 1 else { return }
        Task { [weak self] in
            guard let self, let waiting = self.waiting else { return }
            self.waiting = nil
            self.update(with: waiting.transcript, environment: waiting.environment, mayWait: false)
        }
    }

    private func holdWhilePicking(_ rows: [ChatRowModel], in view: UICollectionView) {
        let picking = rows.last { $0.selecting }
        let holds = picking.map { holding || ChatRow.isStreaming($0.row.id) } ?? false
        guard holds != holding else { return }
        holding = holds
        pinned = !holds && latestOffset(in: view) - view.contentOffset.y <= 1
    }

    private func readingAnchor(in view: UICollectionView, keeping ids: Set<String>, handedOver: [String: String]) -> HeldRow? {
        let visibleTop = view.contentOffset.y + view.adjustedContentInset.top
        let candidates = view.indexPathsForVisibleItems.sorted().compactMap { path -> (id: String, frame: CGRect)? in
            guard path.item < order.count, let frame = view.layoutAttributesForItem(at: path)?.frame else { return nil }
            let id = handedOver[order[path.item]] ?? order[path.item]
            return ids.contains(id) ? (id, frame) : nil
        }
        guard let held = candidates.first(where: { $0.frame.maxY > visibleTop }) ?? candidates.last else { return nil }
        return HeldRow(id: held.id, top: held.frame.minY - view.contentOffset.y)
    }

    private func keep(_ anchor: HeldRow, in view: UICollectionView) {
        guard let index = order.firstIndex(of: anchor.id) else { return }
        view.layoutIfNeeded()
        guard let frame = view.layoutAttributesForItem(at: IndexPath(item: index, section: 0))?.frame else { return }
        let target = frame.minY - anchor.top
        if abs(view.contentOffset.y - target) > 0.5 { view.contentOffset.y = target }
    }

    private func finishUpdate(_ transcript: TranscriptCollection) {
        guard let view else { return }

        if transcript.latestJumps != lastLatestJumps {
            lastLatestJumps = transcript.latestJumps
            if userMoving, !view.isTracking {
                view.setContentOffset(view.contentOffset, animated: false)
                userStopped()
            }
            pinned = true
            if !userMoving { followLatest() }
        }
        if let jump = transcript.jump, jump != lastJump {
            lastJump = jump
            if let index = order.firstIndex(of: jump.rowId) {
                pinned = false
                view.layoutIfNeeded()
                let path = IndexPath(item: index, section: 0)
                if let words = jump.words, let target = offset(showing: words, at: path, in: view) {
                    view.setContentOffset(CGPoint(x: 0, y: target), animated: !reduceMotion)
                } else {
                    let room = view.bounds.inset(by: view.adjustedContentInset).height
                    let tall = (view.layoutAttributesForItem(at: path)?.frame.height ?? 0) > room
                    view.scrollToItem(at: path, at: tall ? .top : .centeredVertically, animated: !reduceMotion)
                }
            }
        }
        if let delay = transcript.scrollsToTopAfter, !topScrollScheduled {
            topScrollScheduled = true
            Task { [weak self] in
                try? await Task.sleep(for: .seconds(delay))
                self?.scrollToTop()
            }
        }
        if watched != nil { Task { [weak self] in self?.lookForWatched() } }
    }

    private func lookForWatched() {
        guard let watched, let view, landed else {
            lastFound = nil
            return
        }
        let spot: AnswerSpot
        if let index = order.firstIndex(of: watched), let frame = view.layoutAttributesForItem(at: IndexPath(item: index, section: 0))?.frame {
            let room = view.bounds.inset(by: view.adjustedContentInset)
            spot = .of(top: frame.minY, height: frame.height, shownFrom: room.minY, to: room.maxY)
        } else {
            spot = .above
        }
        if let lastFound, lastFound.id == watched, lastFound.spot == spot { return }
        lastFound = (watched, spot)
        found(watched, spot)
    }

    private func offset(showing words: PickedWords, at path: IndexPath, in view: UICollectionView) -> CGFloat? {
        let room = view.bounds.inset(by: view.adjustedContentInset)
        guard let frame = view.layoutAttributesForItem(at: path)?.frame, frame.height > room.height else { return nil }
        if view.cellForItem(at: path) == nil {
            view.scrollToItem(at: path, at: .centeredVertically, animated: false)
            view.layoutIfNeeded()
        }
        guard let cell = view.cellForItem(at: path), let answer = Self.answer(in: cell),
              let first = answer.frames(of: words).first(where: { !$0.isNull })
        else { return nil }
        let middle = answer.convert(first, to: view).midY
        let target = middle - view.adjustedContentInset.top - room.height / 2
        return min(max(target, -view.adjustedContentInset.top), latestOffset(in: view))
    }

    private static func answer(in view: UIView) -> AnswerView? {
        if let answer = view as? AnswerView { return answer }
        return view.subviews.lazy.compactMap { answer(in: $0) }.first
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

    private func restyle() {
        let texts = order.compactMap { models[$0] }.compactMap(Self.answerText)
        let style = AnswerLayouts.shared.current
        restyles += 1
        let wanted = restyles
        Task { [weak self] in
            await Task.detached(priority: .userInitiated) {
                AnswerLayouts.shared.prepare(texts, style: style)
            }.value
            guard let self, self.restyles == wanted else { return }
            self.redrawAll()
        }
    }

    private func redrawAll() {
        guard let view, let source, !order.isEmpty else { return }
        heights.removeAll()
        (view.collectionViewLayout as? TranscriptStackLayout)?.doubtAll()
        var snapshot = source.snapshot()
        snapshot.reconfigureItems(snapshot.itemIdentifiers)
        source.apply(snapshot, animatingDifferences: false)
        view.collectionViewLayout.invalidateLayout()
        if pinned || !landed { scrollToLatest() }
    }

    private func scrollToTop() {
        guard let view, !order.isEmpty else { return }
        pinned = false
        UIView.animate(withDuration: 3, delay: 0, options: [.curveEaseInOut, .allowUserInteraction]) {
            view.contentOffset.y = -view.adjustedContentInset.top
        }
    }

    private func latestOffset(in view: UICollectionView) -> CGFloat {
        let below = view.adjustedContentInset.bottom - view.contentInset.bottom + insets.bottom
        return max(-view.adjustedContentInset.top, view.contentSize.height - view.bounds.height + below)
    }

    private func scrollToLatest() {
        guard let view, !order.isEmpty else { return }
        follower?.stop()
        useInsets()
        view.layoutIfNeeded()
        let target = latestOffset(in: view)
        if abs(view.contentOffset.y - target) > 0.5 {
            #if DEBUG
            SendMotionWatch.shared.note("scroll to latest \(Int(view.contentOffset.y))>\(Int(target))")
            #endif
            view.setContentOffset(CGPoint(x: 0, y: target), animated: false)
        }
        if !order.isEmpty, view.bounds.height > 0 { landed = true }
    }

    private var userMoving: Bool {
        guard userTouched else { return false }
        if let view, view.isTracking || view.isDragging || view.isDecelerating { return true }
        userStopped()
        return false
    }

    private func userStopped() {
        userTouched = false
        ScrollHitchMeter.shared.ended(Self.screen)
        AnswerPainter.moving = false
        guard let view else { return }
        pinned = !holding && latestOffset(in: view) - view.contentOffset.y <= 1
        PickedRange.rested()
        DrawingStage.shared.rested()
    }

    private func contentSizeChanged() {
        if let view, !pinned { noteWhetherNear(latestOffset(in: view) - view.contentOffset.y) }
        guard view != nil, !userMoving else { return }
        if !landed {
            scrollToLatest()
        } else if pinned {
            followLatest()
        }
    }

    private func followLatest() {
        guard let view, !order.isEmpty else { return }
        guard landed, !reduceMotion else {
            scrollToLatest()
            return
        }
        view.layoutIfNeeded()
        let target = latestOffset(in: view)
        guard follower?.isMoving != true else { return }
        guard abs(view.contentOffset.y - target) > 0.5 else { return useInsets() }
        #if DEBUG
        SendMotionWatch.shared.note("follow \(Int(view.contentOffset.y))>\(Int(target))")
        #endif
        follower?.follow()
    }

    func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
        follower?.stop()
        if let shown = scrollView.layer.presentation()?.bounds.origin, scrollView.layer.animationKeys()?.isEmpty == false {
            scrollView.layer.removeAllAnimations()
            scrollView.contentOffset = shown
        }
        ScrollHitchMeter.shared.began(Self.screen)
        #if DEBUG
        RowHeightWatch.shared.draggingBegan()
        #endif
        AnswerPainter.moving = true
        PickedRange.scrolling()
        userTouched = true
        userHasScrolled = true
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        guard let view else { return }
        let gap = latestOffset(in: view) - view.contentOffset.y
        if userTouched, view.isTracking || view.isDragging || view.isDecelerating { pinned = !holding && gap <= 1 }
        noteWhetherNear(gap)
        bringWaitingRowsWhenNear(in: view)
        if watched != nil { lookForWatched() }
        let far = gap > view.bounds.height
        if far != wasFar {
            wasFar = far
            MainWork.shared.note(far ? "jump-button-in" : "jump-button-out")
            farFromLatest(far)
        }
        if userHasScrolled, view.contentOffset.y + view.adjustedContentInset.top < view.bounds.height * Self.nearTopRatio,
           nearTopHeight != view.contentSize.height {
            nearTopHeight = view.contentSize.height
            nearTop()
        }
    }

    private func noteWhetherNear(_ gap: CGFloat) {
        let near = pinned || gap <= DesignTokens.Chat.edgeLatestWithin
        guard near != wasNear else { return }
        wasNear = near
        nearLatest(near)
    }

    func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) {
        guard userTouched else { return }
        userStopped()
    }

    func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
        if !decelerate { userStopped() }
    }

    func scrollViewDidEndScrollingAnimation(_ scrollView: UIScrollView) {
        guard let view else { return }
        if pinned {
            if !userMoving { followLatest() }
        } else {
            pinned = !holding && latestOffset(in: view) - view.contentOffset.y <= 1
        }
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
    public private(set) var mostSizingsOfOneRow = 0
    public private(set) var mostRowsBuiltForOlder: Int?
    public private(set) var listUpdates = 0
    public private(set) var listChanges = 0
    private var sizingsByRow: [String: Int]?

    func listUpdated() { listUpdates += 1 }

    func listApplied() { listChanges += 1 }

    func sized(_ key: String?, since started: CFTimeInterval) {
        sizingSeconds += CACurrentMediaTime() - started
        sizings += 1
        guard let key, var counted = sizingsByRow else { return }
        let times = counted[key, default: 0] + 1
        counted[key] = times
        sizingsByRow = counted
        mostSizingsOfOneRow = max(mostSizingsOfOneRow, times)
    }

    var sizingsOfRows: [String: Int] {
        sizingsByRow ?? [:]
    }

    public func countSizingsPerRow() {
        sizingsByRow = [:]
        mostSizingsOfOneRow = 0
    }

    func olderArrived(building rows: Int) {
        mostRowsBuiltForOlder = max(mostRowsBuiltForOlder ?? 0, rows)
    }

    public func forgetOlderArrivals() {
        mostRowsBuiltForOlder = nil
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

final class TranscriptCell: UICollectionViewCell {
    var heights: TranscriptHeights?
    var key: String?
    var model: ChatRowModel?
    var drawn: DrawnRow?
    var drewAnew = false
    #if DEBUG
    var fittings = 0
    #endif

    override func layoutSubviews() {
        let started = CACurrentMediaTime()
        MainWork.shared.measure("row-layout") {
            super.layoutSubviews()
            contentView.layoutIfNeeded()
        }
        TranscriptCost.shared.laidOut(since: started)
    }

    func rememberDrawn(_ height: CGFloat) {
        guard let heights, let key, let model else { return }
        heights.remember(height, of: key, model: model, fit: TranscriptHeights.Fit(width: bounds.width, traits: traitCollection))
    }

    override func preferredLayoutAttributesFitting(_ layoutAttributes: UICollectionViewLayoutAttributes) -> UICollectionViewLayoutAttributes {
        let fit = TranscriptHeights.Fit(width: layoutAttributes.size.width, traits: traitCollection)
        if let heights, let key, let model, let height = heights.height(of: key, model: model, fit: fit) {
            let attributes = layoutAttributes.copy() as? UICollectionViewLayoutAttributes ?? layoutAttributes
            attributes.size.height = height
            return attributes
        }
        #if DEBUG
        fittings += 1
        #endif
        let started = CACurrentMediaTime()
        let attributes = layoutAttributes.copy() as? UICollectionViewLayoutAttributes ?? layoutAttributes
        let wanted = MainWork.shared.measure("row-size") {
            contentView.systemLayoutSizeFitting(CGSize(width: layoutAttributes.size.width, height: UIView.layoutFittingCompressedSize.height), withHorizontalFittingPriority: .required, verticalFittingPriority: .fittingSizeLevel)
        }
        attributes.size.height = wanted.height
        TranscriptCost.shared.sized(key, since: started)
        if let heights, let key, let model {
            heights.remember(attributes.size.height, of: key, model: model, fit: fit)
        }
        return attributes
    }
}

#endif
