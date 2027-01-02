import Foundation
import UIKit
import Vision
import XCTest

@MainActor
final class AccessibilityAuditTests: XCTestCase {
    private static let appleRoot = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent()
        .deletingLastPathComponent()
        .deletingLastPathComponent()

    override func setUp() async throws {
        continueAfterFailure = true
    }

    private var phaseSeconds: [String: Double] = [:]

    private func timed<T>(_ phase: String, _ work: () throws -> T) rethrows -> T {
        let start = Date()
        defer { phaseSeconds[phase, default: 0] += Date().timeIntervalSince(start) }
        return try work()
    }

    func testEveryDemoScene() throws {
        var found: [AuditFinding] = []
        let modes: [(name: String, appearance: XCUIDevice.Appearance, types: XCUIAccessibilityAuditType)] = [
            ("light", .light, .all),
            ("dark", .dark, .contrast),
        ]
        for scene in try Self.scenes() {
            var brightness: [String: Double] = [:]
            phaseSeconds = [:]
            let sceneStart = Date()
            for mode in modes {
                XCUIDevice.shared.appearance = mode.appearance
                let measured = audit(scene, mode: mode)
                brightness[mode.name] = measured.brightness
                found += measured.found
            }
            let light = brightness["light"] ?? .nan
            let dark = brightness["dark"] ?? .nan
            print("A11Y_AUDIT_SCENE \(scene) light=\(light) dark=\(dark)")
            let phases = phaseSeconds.sorted { $0.key < $1.key }.map { "\($0.key)=\(Int($0.value))" }.joined(separator: " ")
            print("A11Y_AUDIT_TIME \(scene) total=\(Int(Date().timeIntervalSince(sceneStart))) \(phases)")
            guard light >= Self.midLuminance else { continue }
            XCTAssertLessThan(
                dark,
                light,
                "I-121 \(scene): the dark run was not darker than the light run, so the dark contrast audit did not actually look at the dark appearance"
            )
        }
        XCUIDevice.shared.appearance = .light
        try judge(found)
    }

    private func launch(_ scene: String, appearance: String) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-HimawariDemoScene", scene, "-HimawariDemoAppearance", appearance, "-AppleLanguages", "(zh-Hans)", "-AppleLocale", "zh_CN"]
        app.launch()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 20), "\(scene) did not reach the foreground")
        _ = app.windows.firstMatch.waitForExistence(timeout: 10)
        Thread.sleep(forTimeInterval: 1)
        let systemAlert = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.firstMatch
        XCTAssertFalse(systemAlert.exists, "\(scene) asked the system for a permission; demo scenes must not, or the alert stays up and blocks every later scene")
        return app
    }

    private func audit(
        _ scene: String,
        mode: (name: String, appearance: XCUIDevice.Appearance, types: XCUIAccessibilityAuditType)
    ) -> (found: [AuditFinding], brightness: Double) {
        var lastFailure: Error?
        var brightness = Double.nan
        for _ in 0..<Self.auditAttempts {
            let app = timed("launch") { launch(scene, appearance: mode.name) }
            defer { app.terminate() }
            timed("settle") { settle(app, scene: scene) }
            brightness = Self.brightness(of: app)
            if app.collectionViews["chat.transcript"].exists { Self.printChatState(app, scene: scene, when: "before-audit-\(mode.name)") }
            var found: [AuditFinding] = []
            do {
                found = try timed("audit-\(mode.name)") {
                    try Self.issues(mode.types.subtracting(Self.textSizeTypes), scene: scene, mode: mode.name, app: app)
                }
                var unproven: Set<ElementIdentity> = []
                timed("measure-contrast") {
                    (found, unproven) = Self.droppingMeasuredContrast(found, app: app, scene: scene)
                }
                let standard = mode.name == "light" ? Self.pixels(of: app) : nil
                found += try timed("audit-\(mode.name)") {
                    try Self.issues(mode.types.intersection(Self.textSizeTypes), scene: scene, mode: mode.name, app: app)
                }
                if app.collectionViews["chat.transcript"].exists { Self.printChatState(app, scene: scene, when: "after-audit-\(mode.name)") }
                let shown = mode.name == "light" && found.contains(where: \.isUnplacedTextSize) ? Self.shownWords(in: app) : [:]
                let treeBeforeReverify = app.debugDescription.split(separator: "\n").filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("Other,") }.joined(separator: " ⏎ ")
                let sized = mode.name == "light" ? found.filter(\.isPlacedTextSize) : []
                let systemBars = sized.isEmpty && shown.isEmpty ? [] : Self.systemBars(of: app)
                let (words, speakers) = Self.wordsAndSpeakers(for: sized, in: app)
                let standIns = Self.standIns(for: words.merging(shown) { word, _ in word }, in: app)
                if mode.name == "light" { found.removeAll(where: \.isPlacedTextSize) }
                found = timed("reverify-scroll") { Self.reverifiedAfterScrolling(found, unproven: unproven, scene: scene, mode: mode.name, app: app) }
                if mode.name == "light" {
                    found = timed("reverify-largest") { Self.reverifiedAtLargestText(found + sized, shown: shown, words: words, speakers: speakers, standIns: standIns, standard: standard, systemBars: systemBars, scene: scene) }
                    let doubtful = found.filter(\.needsARecheck)
                    if !doubtful.isEmpty {
                        found.removeAll(where: \.needsARecheck)
                        found += recheckedAtStandardText(doubtful, scene: scene, mode: mode.name)
                    }
                }
                if found.contains(where: { $0.element == "(no element)" }) {
                    print("A11Y_AUDIT_TREE \(scene)|\(mode.name) \(treeBeforeReverify.prefix(9000))")
                }
                return (found, brightness)
            } catch {
                lastFailure = error
            }
        }
        return (lastFailure.map { [AuditFinding(scene: scene, mode: mode.name, failure: $0)] } ?? [], brightness)
    }

    private func recheckedAtStandardText(_ doubtful: [AuditFinding], scene: String, mode: String) -> [AuditFinding] {
        let app = timed("launch") { launch(scene, appearance: mode) }
        defer { app.terminate() }
        timed("settle") { settle(app, scene: scene) }
        return timed("reverify-scroll") { Self.reverifiedAfterScrolling(doubtful, unproven: [], scene: scene, mode: mode, app: app) }
    }

    private func settle(_ app: XCUIApplication, scene: String) {
        Self.settleTheChat(app, scene: scene)
        if !app.collectionViews["chat.transcript"].exists { Self.waitUntilScreenStill(app, scene: scene) }
    }

    private static let chatSettleTimeout: TimeInterval = 40
    private static let chatSettleGap: TimeInterval = 0.5
    private static let chatStillWindow: TimeInterval = 3
    private static let chatAlignMargin: CGFloat = 4
    private static let headerHalo: CGFloat = 16
    private static let chatAlignAttempts = 3

    private static let screenStillTimeout: TimeInterval = 6
    private static let screenStillGap: TimeInterval = 0.5

    static func waitUntilScreenStill(_ app: XCUIApplication, scene: String) {
        let deadline = Date().addingTimeInterval(screenStillTimeout)
        var previous = app.screenshot().pngRepresentation
        while Date() < deadline {
            Thread.sleep(forTimeInterval: screenStillGap)
            let current = app.screenshot().pngRepresentation
            if current == previous { return }
            previous = current
        }
        print("A11Y_AUDIT_NOT_STILL \(scene) the screen kept changing for \(Int(screenStillTimeout)) seconds before the audit")
    }

    static func settleTheChat(_ app: XCUIApplication, scene: String) {
        let transcript = app.collectionViews["chat.transcript"]
        guard transcript.exists else { return }
        XCTAssertTrue(waitUntilStill(transcript), "I-121 \(scene): the chat kept moving for \(Int(chatSettleTimeout)) seconds, so the audit would look at a different screen each run; a demo chat scene must come to rest before it is audited")
        guard transcript.textViews.count == 0 else { return }
        let header = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH %@", "chat.avatar")).firstMatch
        guard header.exists, transcript.isHittable, header.isHittable else { return }
        var headerBottom = header.frame.maxY + headerHalo
        var lowestHeaderBottom = headerBottom
        guard let cutLine = textLines(in: transcript, window: app.windows.firstMatch.frame)
            .filter({ $0.frame.minY < headerBottom })
            .min(by: { $0.frame.minY < $1.frame.minY })
        else { return }
        let cut = cutLine.frame
        var line = cut
        var lost: CGFloat = 0
        for _ in 0..<chatAlignAttempts {
            if line.minY >= headerBottom && line.minY <= headerBottom + chatAlignMargin * 6 { return }
            let wanted = headerBottom + chatAlignMargin * 3 - line.minY
            let shift = wanted + (wanted < 0 ? -lost : lost)
            let start = DemoApp.blankSide(of: transcript, atHeight: 0.45)
            start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: shift)), withVelocity: .slow, thenHoldForDuration: 0.6)
            XCTAssertTrue(waitUntilStill(transcript), "I-121 \(scene): the chat did not come to rest after its top line was moved toward the header")
            let expected = line.minY + wanted
            guard let found = textLines(in: transcript, window: app.windows.firstMatch.frame)
                .filter({ $0.label == cutLine.label && abs($0.frame.minX - cut.minX) <= 1 && abs($0.frame.width - cut.width) <= 1 })
                .map(\.frame)
                .min(by: { abs($0.minY - expected) < abs($1.minY - expected) })
            else { break }
            lost = max(0, abs(shift) - abs(found.minY - line.minY))
            line = found
            headerBottom = header.frame.maxY + headerHalo
            lowestHeaderBottom = max(lowestHeaderBottom, headerBottom)
        }
        if abs(line.minY - cut.minY) < 0.5 && cut.minY > 0 { return }
        XCTAssertTrue(line.minY >= headerBottom && line.minY <= lowestHeaderBottom + chatAlignMargin * 6, "I-121 \(scene): the line the header cut (\(cut)) ended at \(line), not just below the header at \(headerBottom), so the audit would read the chat at a position that depends on launch timing")
    }

    private static func textLines(in transcript: XCUIElement, window: CGRect) -> [(label: String, frame: CGRect)] {
        ((try? DemoApp.nodes(of: .staticText, in: transcript)) ?? []).filter {
            $0.frame.height > 0 && $0.frame.width > 0 && $0.frame.maxY > 0 && $0.frame.minX < window.maxX && $0.frame.maxX > window.minX
        }
    }

    private static func waitUntilStill(_ transcript: XCUIElement) -> Bool {
        let deadline = Date().addingTimeInterval(chatSettleTimeout)
        var previous = lines(in: transcript)
        var unchangedSince = Date()
        while Date() < deadline {
            Thread.sleep(forTimeInterval: chatSettleGap)
            let current = lines(in: transcript)
            if current != previous {
                previous = current
                unchangedSince = Date()
            } else if Date().timeIntervalSince(unchangedSince) >= chatStillWindow {
                return true
            }
        }
        return false
    }

    private static func lines(in transcript: XCUIElement) -> [String] {
        ((try? DemoApp.nodes(of: .staticText, in: transcript)) ?? []).map { "\($0.label)@\($0.frame)" }
    }

    private static let auditAttempts = 2
    private static let maxScrollPasses = 6

    private static let textSizeTypes: XCUIAccessibilityAuditType = [.dynamicType, .textClipped]

    private static func issues(
        _ types: XCUIAccessibilityAuditType,
        scene: String,
        mode: String,
        app: XCUIApplication
    ) throws -> [AuditFinding] {
        guard !types.isEmpty else { return [] }
        var found: [AuditFinding] = []
        try app.performAccessibilityAudit(for: types) { issue in
            found.append(AuditFinding(scene: scene, mode: mode, issue: issue))
            return true
        }
        if found.contains(where: \.isUnplacedText), let seen = seenWords(in: app, scene: scene) {
            print("A11Y_AUDIT_UNREAD_TEXT \(scene)|\(mode) seen=\(seen.words.count) statusBar=\(seen.statusBar) unread=\(seen.unread.map(\.description).joined(separator: " | "))")
            if seen.everyWordIsReadAloud { found.removeAll(where: \.isUnplacedText) }
        }
        return found.filter { finding in
            guard finding.saysItsNameIsCode, saysAWord(finding.label) else { return true }
            print("A11Y_AUDIT_SAYS_A_WORD \(finding.key) \(finding.label)")
            return false
        }
    }

    private static let wordReadingSeconds: TimeInterval = 240

    private static func words(onPicture picture: Data, of size: CGSize) -> [SeenWords.Word]? {
        let read = WordsRead()
        let done = XCTestExpectation(description: "the words on the screen are read")
        Task.detached {
            var request = RecognizeTextRequest()
            request.recognitionLevel = .accurate
            request.recognitionLanguages = ["zh-Hans", "ja-JP", "en-US"].map { Locale.Language(identifier: $0) }
            let seen = try? await request.perform(on: picture, orientation: nil)
            read.keep(seen?.map { word in
                SeenWords.Word(text: word.topCandidates(1).first?.string ?? "?", frame: word.boundingBox.toImageCoordinates(size, origin: .upperLeft))
            })
            done.fulfill()
        }
        _ = XCTWaiter().wait(for: [done], timeout: wordReadingSeconds)
        return read.words
    }

    private static func seenWords(in app: XCUIApplication, scene: String) -> SeenWords? {
        let window = app.windows.firstMatch.frame
        guard let root = try? app.snapshot() else { return nil }
        let picture = app.windows.firstMatch.screenshot().pngRepresentation
        var named: [CGRect] = []
        func walk(_ node: XCUIElementSnapshot) {
            if node.children.isEmpty || node.elementType == .button, !node.label.isEmpty { named.append(node.frame) }
            for child in node.children { walk(child) }
        }
        walk(root)
        let bar = XCUIApplication(bundleIdentifier: "com.apple.springboard").statusBars.firstMatch
        guard let words = Self.words(onPicture: picture, of: window.size) else {
            print("A11Y_AUDIT_WORDS_NOT_READ \(scene)")
            return nil
        }
        return SeenWords(words: words, named: named, statusBar: bar.exists ? bar.frame : .null)
    }

    private static func reverifiedAfterScrolling(
        _ initial: [AuditFinding],
        unproven startUnproven: Set<ElementIdentity>,
        scene: String,
        mode: String,
        app: XCUIApplication
    ) -> [AuditFinding] {
        var kept = initial
        var unproven = startUnproven
        guard isWaiting(kept, unproven: unproven), var page = PageNow(app) else { return kept }
        var previous = page.placement
        var contentUp = !startsUnderTheTopBar(Set(kept.compactMap(\.identity)).union(unproven), on: page)
        var turnedBack = false
        let isChat = app.collectionViews["chat.transcript"].firstMatch.exists
        let clear = page.bounds.clear
        let start = Date()
        var drags = 0
        var passes = 0
        var fromSide = false
        var audited = 0
        var skipped = 0
        var looked = false
        defer { print("A11Y_AUDIT_RECHECK \(scene)|\(mode) audited=\(audited) skipped=\(skipped) drags=\(drags) seconds=\(Int(Date().timeIntervalSince(start)))") }
        while isWaiting(kept, unproven: unproven) {
            let before = previous
            if looked, passes < maxScrollPasses {
                if isChat {
                    DemoApp.drag(app, contentUp: contentUp, fromSide: fromSide)
                } else {
                    DemoApp.dragAlmostAScreen(app, within: clear, contentUp: contentUp, fromSide: fromSide, share: recheckStride)
                }
                Thread.sleep(forTimeInterval: 0.6)
                guard let moved = PageNow(app) else { break }
                page = moved
                previous = page.placement
                passes += 1
                drags += 1
            }
            if looked, previous == before {
                guard fromSide else {
                    fromSide = true
                    continue
                }
                guard !turnedBack else { break }
                turnedBack = true
                contentUp.toggle()
                fromSide = false
                passes = 0
                continue
            }
            let scrolled = looked
            looked = true
            let waitingContrast = Set(kept.filter { $0.key.type == "contrast" }.compactMap(\.identity))
            if !waitingContrast.isEmpty || !unproven.isEmpty {
                let readable = readableTexts(waitingContrast.union(unproven), in: app, on: page, scene: scene)
                unproven.subtract(readable)
                kept.removeAll { finding in finding.key.type == "contrast" && (finding.identity.map { readable.contains($0) } ?? false) }
            }
            let types = kept.reduce(into: XCUIAccessibilityAuditType()) { types, finding in
                if finding.identity != nil, finding.key.type != "contrast" { types.formUnion(finding.type) }
            }
            guard scrolled, !types.isEmpty else { continue }
            let waiting = Set(kept.compactMap(\.identity))
            guard waiting.contains(where: { page.showsAllOf($0) }) else {
                skipped += 1
                continue
            }
            audited += 1
            var now: [AuditFinding] = []
            do {
                now += try issues(types.subtracting(textSizeTypes), scene: scene, mode: mode, app: app)
                now += try issues(types.intersection(textSizeTypes), scene: scene, mode: mode, app: app)
            } catch {
                print("A11Y_AUDIT_REVERIFY_UNFINISHED \(scene)|\(mode) \(error.localizedDescription)")
                break
            }
            guard let after = PageNow(app) else { break }
            let seen = waiting.filter { after.showsAllOf($0) }
            kept.removeAll { finding in finding.key.type != "contrast" && (finding.identity.map { seen.contains($0) } ?? false) }
            kept += now.filter { finding in finding.identity.map { seen.contains($0) } ?? false }
        }
        if unproven.isEmpty && !startUnproven.isEmpty {
            kept.removeAll { $0.isUnplacedContrast }
        } else if kept.contains(where: { $0.isUnplacedContrast }) {
            print("A11Y_AUDIT_CONTRAST_UNPROVEN \(scene)|\(mode) \(unproven.map(\.name).sorted().joined(separator: " | ").prefix(400))")
        }
        return kept
    }

    private static func startsUnderTheTopBar(_ wanted: Set<ElementIdentity>, on page: PageNow) -> Bool {
        let bounds = page.bounds
        let covers = page.covers
        return page.texts.contains { text in
            (text.frame.minY < bounds.clear.minY || (text.frame.midY < bounds.window.midY && covers.hide(text.frame))) && wanted.contains { $0.type == text.type && ($0.name == text.label || $0.name == text.identifier) }
        }
    }

    private static func isWaiting(_ kept: [AuditFinding], unproven: Set<ElementIdentity>) -> Bool {
        kept.contains { $0.identity != nil || ($0.isUnplacedContrast && !unproven.isEmpty) }
    }

    private static func reverifiedAtLargestText(
        _ initial: [AuditFinding],
        shown visible: [ElementIdentity: CGRect],
        words: [ElementIdentity: CGRect],
        speakers: [ElementIdentity: Speaker],
        standIns: [ElementIdentity: Speaker],
        standard: ScreenPixels?,
        systemBars: [CGRect],
        scene: String
    ) -> [AuditFinding] {
        let shown = initial.contains(where: \.isUnplacedTextSize) ? visible : [:]
        let placed = initial.filter { $0.isTextSize && $0.frame.height > 0 }.reduce(into: [ElementIdentity: CGRect]()) { frames, finding in
            if let identity = finding.identity, speakers[identity] == nil { frames[identity] = wordsFrame(in: finding.frame, words: words[identity]) }
        }.merging(speakers.values.map { ($0.identity, $0.frame) }) { finding, _ in finding }
        let wanted = placed.merging(shown) { finding, _ in finding }
        guard !wanted.isEmpty else { return initial }
        let app = DemoApp.launch(scene, textSize: DemoApp.largestText)
        defer { app.terminate() }
        Thread.sleep(forTimeInterval: 1)
        let transcript = app.collectionViews["chat.transcript"]
        if transcript.exists { _ = waitUntilStill(transcript) }
        let window = app.windows.firstMatch.frame
        let clipped = Set(initial.filter { $0.key.type == "textClipped" }.compactMap(\.identity))
            .union(initial.contains { $0.isUnplacedTextSize && $0.key.type == "textClipped" } ? Set(shown.keys) : [])
        let largest = sizesInOneSweep(of: wanted, clipped: clipped, speakers: Set(speakers.values.map(\.identity)), standIns: standIns.mapValues(\.identity), in: app, scene: scene)
        func drawsEveryWord(_ identity: ElementIdentity, in frame: CGRect) -> Bool {
            guard let standard, let drawn = largest.words[identity] else { return false }
            return WordsMeasure.allCases.contains { measure in
                guard let before = measure.words(in: frame, window: window, of: standard), let after = drawn[measure] else { return false }
                print("A11Y_AUDIT_WORDS \(identity.name.prefix(40)) \(measure) \(before) -> \(after)")
                return WordGrowth(standard: before, largest: after).showsEveryWord(inSystemBar: systemBars.contains { $0.contains(frame) })
            }
        }
        func isSpokenWhole(by speaker: Speaker, type: String) -> Bool {
            guard let standard, let before = WordsMeasure.frame.words(in: speaker.frame, window: window, of: standard), let after = largest.words[speaker.identity]?[.frame] else { return false }
            let growth = WordGrowth(standard: before, largest: after)
            print("A11Y_AUDIT_SPEAKER \(speaker.identity.name.prefix(60)) \(before) -> \(after)")
            return LetterGrowth(standard: before.tallest, largest: after.tallest).grew && (type != "textClipped" || growth.cutsNothingShort)
        }
        func isReadable(_ identity: ElementIdentity, in outer: CGRect, type: String) -> Bool {
            if let speaker = speakers[identity] { return isSpokenWhole(by: speaker, type: type) }
            if largest.sizes[identity] == nil, let standIn = standIns[identity] { return isSpokenWhole(by: standIn, type: type) }
            let frame = wordsFrame(in: outer, words: words[identity])
            if identity.type == .staticText, drawsEveryWord(identity, in: frame) { return true }
            return Self.isReadable(
                identity,
                from: frame.size,
                to: largest.sizes[identity],
                letters: LetterGrowth(standard: standard?.tallestMark(in: frame) ?? 0, largest: largest.letters[identity] ?? 0),
                inSystemBar: systemBars.contains { $0.contains(frame) },
                type: type
            )
        }
        let unproven = Dictionary(grouping: initial.filter(\.isUnplacedTextSize), by: \.key).keys.reduce(into: [AuditKey: [String]]()) { result, key in
            result[key] = shown.filter { !isReadable($0.key, in: $0.value, type: key.type) }.map(\.key.name).sorted()
        }
        func sizes(named word: String) -> String {
            shown.filter { $0.key.name == word }.map { " \(Int($0.value.width))x\(Int($0.value.height))->\(largest.sizes[$0.key].map { "\(Int($0.width))x\(Int($0.height))" } ?? "(gone)")" }.joined()
        }
        for (key, words) in unproven.sorted(by: { $0.key < $1.key }) {
            let proven = !shown.isEmpty && words.isEmpty
            print("A11Y_AUDIT_UNPLACED_TEXT \(key) proven=\(proven) shown=\(shown.count) unproven=\(words.map { word in word + sizes(named: word) }.joined(separator: " | ").prefix(600))")
        }
        func isProvenCut(_ identity: ElementIdentity, in outer: CGRect) -> Bool {
            guard identity.type == .staticText, let standard, let drawn = largest.words[identity] else { return false }
            let frame = wordsFrame(in: outer, words: words[identity])
            return WordGrowth.proveACut(WordsMeasure.allCases.map { measure in
                guard let before = measure.words(in: frame, window: window, of: standard), let after = drawn[measure] else { return nil }
                return WordGrowth(standard: before, largest: after)
            })
        }
        return initial.compactMap { finding in
            if finding.isUnplacedTextSize { return shown.isEmpty || !(unproven[finding.key] ?? [""]).isEmpty ? finding : nil }
            guard finding.isTextSize, finding.frame.height > 0, let identity = finding.identity else { return finding }
            let readable = isReadable(identity, in: finding.frame, type: finding.key.type)
            let after = largest.sizes[speakers[identity]?.identity ?? identity].map { "\(Int($0.width))x\(Int($0.height))" } ?? "(gone)"
            print("A11Y_AUDIT_\(readable ? "SCALES" : "NOT_SCALED") \(finding.key) \(finding.element) -> \(after)")
            guard !readable else { return nil }
            var unreadable = finding
            unreadable.isProvenCut = finding.key.type == "textClipped" && isProvenCut(identity, in: finding.frame)
            return unreadable
        }
    }

    private static let shortStride: CGFloat = 0.3
    private static let shortChatStride: CGFloat = 0.1
    private static let recheckStride: CGFloat = 0.5
    private static let largestTextSweepSeconds: TimeInterval = 150

    private static func isReadable(
        _ identity: ElementIdentity,
        from standard: CGSize,
        to largest: CGSize?,
        letters: @autoclosure () -> LetterGrowth,
        inSystemBar: Bool,
        type: String
    ) -> Bool {
        guard let largest else { return false }
        let growth = TextGrowth(standard: standard, largest: largest)
        if type == "textClipped" { return identity.type == .staticText ? growth.showsEveryWord : growth.lettersGrew }
        if growth.lettersGrew || (inSystemBar && growth.grewAsFarAsASystemBarLets) { return true }
        guard identity.type != .staticText else { return false }
        let drawn = letters()
        print("A11Y_AUDIT_LETTERS \(identity.name.prefix(40)) \(drawn.standard) -> \(drawn.largest) inSystemBar=\(inSystemBar)")
        return drawn.grew || (inSystemBar && drawn.grewAsFarAsASystemBarLets)
    }

    static func wordsFrame(in frame: CGRect, words: CGRect?) -> CGRect {
        words.flatMap { frame.contains($0) ? $0 : nil } ?? frame
    }

    struct Speaker {
        let identity: ElementIdentity
        let frame: CGRect
    }

    private static func wordsAndSpeakers(for findings: [AuditFinding], in app: XCUIApplication) -> (words: [ElementIdentity: CGRect], speakers: [ElementIdentity: Speaker]) {
        let identities = Set(findings.compactMap(\.identity))
        guard !identities.isEmpty, let root = try? app.snapshot() else { return ([:], [:]) }
        let window = app.windows.firstMatch.frame
        let words = frames(of: identities, in: root, window: window)
        let speakers = findings.reduce(into: [ElementIdentity: Speaker]()) { speakers, finding in
            guard let identity = finding.identity, words[identity] == nil else { return }
            speakers[identity] = speaker(around: finding.frame, in: root, window: window)
        }
        return (words, speakers)
    }

    private static func standIns(for frames: [ElementIdentity: CGRect], in app: XCUIApplication) -> [ElementIdentity: Speaker] {
        guard !frames.isEmpty, let root = try? app.snapshot() else { return [:] }
        let window = app.windows.firstMatch.frame
        return Dictionary(uniqueKeysWithValues: frames.compactMap { identity, frame in
            if let speaker = speaker(around: frame, saying: identity, in: root, window: window) { return (identity, speaker) }
            let sameName = nodes(in: root) { ($0.label == identity.name || $0.identifier == identity.name) && $0.frame.intersects(window) }
            guard isTheOnlyOneNamed(identity, at: frame, among: sameName.map { ($0.elementType, $0.frame) }) else { return nil }
            return (identity, Speaker(identity: ElementIdentity(type: .any, name: identity.name), frame: frame))
        })
    }

    static func isTheOnlyOneNamed(_ identity: ElementIdentity, at frame: CGRect, among sameName: [(type: XCUIElement.ElementType, frame: CGRect)]) -> Bool {
        !sameName.contains { $0.type != identity.type && !$0.frame.intersects(frame) }
    }

    private static func speaker(around frame: CGRect, saying words: ElementIdentity? = nil, in root: XCUIElementSnapshot, window: CGRect) -> Speaker? {
        var closest: Speaker?
        func walk(_ node: XCUIElementSnapshot) {
            let speaks = words.map { node.label.contains($0.name) && node.label != $0.name } ?? !node.label.isEmpty
            if speaks, node.frame.height < window.height / 2, node.frame.insetBy(dx: -1, dy: -1).contains(frame) {
                closest = Speaker(identity: ElementIdentity(type: .any, name: node.label), frame: node.frame)
            }
            for child in node.children { walk(child) }
        }
        walk(root)
        return closest
    }

    private static func systemBars(of app: XCUIApplication) -> [CGRect] {
        guard let root = try? app.snapshot() else { return [] }
        return nodes(in: root) { $0.elementType == .navigationBar || $0.elementType == .toolbar }.map(\.frame)
    }

    private static func shownWords(in app: XCUIApplication) -> [ElementIdentity: CGRect] {
        guard let root = try? app.snapshot() else { return [:] }
        let window = app.windows.firstMatch.frame
        var result: [ElementIdentity: CGRect] = [:]
        func isFilledByAPicture(_ node: XCUIElementSnapshot, _ button: CGRect) -> Bool {
            node.children.contains { ($0.elementType == .image && picture($0.frame, fills: button)) || isFilledByAPicture($0, button) }
        }
        func hasWords(_ node: XCUIElementSnapshot) -> Bool {
            node.children.contains { $0.elementType == .staticText || hasWords($0) }
        }
        func walk(_ node: XCUIElementSnapshot, insideBarTitled barTitle: String?) {
            guard !isDrawnBySystem(node.elementType) else { return }
            let holdsWords = node.elementType == .staticText || (node.elementType == .button && !hasWords(node) && !isFilledByAPicture(node, node.frame))
            let drawnBySystem = barTitle.map { isDrawnBySystemBar(node.elementType, label: node.label, identifier: node.identifier, barTitle: $0) } ?? false
            if holdsWords, !drawnBySystem, saysSomething(node.label), node.frame.height > 0, node.frame.width > 0, window.intersects(node.frame) {
                let identity = ElementIdentity(type: node.elementType, name: node.label)
                result[identity] = wholest(result[identity], node.frame, in: window)
            }
            let title = node.elementType == .navigationBar ? node.identifier : barTitle
            for child in node.children { walk(child, insideBarTitled: title) }
        }
        walk(root, insideBarTitled: nil)
        return result
    }

    static func picture(_ picture: CGRect, fills button: CGRect) -> Bool {
        picture.insetBy(dx: -1, dy: -1).contains(button) || (abs(picture.midX - button.midX) <= 1 && abs(picture.midY - button.midY) <= 1)
    }

    static func saysAWord(_ label: String) -> Bool {
        label.contains(/[\p{L}--[A-Za-z]]{2,}/)
    }

    static func saysSomething(_ words: String) -> Bool {
        words.contains { $0.isLetter || $0.isNumber }
    }

    static func isDrawnBySystem(_ type: XCUIElement.ElementType) -> Bool { type == .menuItem || type == .segmentedControl }

    static func wholest(_ seen: CGRect?, _ frame: CGRect, in window: CGRect) -> CGRect {
        guard let seen else { return frame }
        func room(_ frame: CGRect) -> CGFloat { min(frame.minY - window.minY, window.maxY - frame.maxY) }
        return room(frame) > room(seen) ? frame : seen
    }

    static func isDrawnBySystemBar(_ type: XCUIElement.ElementType, label: String, identifier: String, barTitle: String) -> Bool {
        switch type {
        case .button: identifier == "BackButton"
        case .staticText: !barTitle.isEmpty && label == barTitle
        default: false
        }
    }

    private static func sizesInOneSweep(
        of standard: [ElementIdentity: CGRect],
        clipped: Set<ElementIdentity>,
        speakers: Set<ElementIdentity>,
        standIns: [ElementIdentity: ElementIdentity],
        in app: XCUIApplication,
        scene: String
    ) -> (sizes: [ElementIdentity: CGSize], letters: [ElementIdentity: CGFloat], words: [ElementIdentity: [WordsMeasure: DrawnWords]]) {
        let start = Date()
        let window = app.windows.firstMatch.frame
        var missing = Set(standard.keys)
        var unmeasured: Set<ElementIdentity> = []
        var found: [ElementIdentity: CGSize] = [:]
        var letters: [ElementIdentity: CGFloat] = [:]
        var words: [ElementIdentity: [WordsMeasure: DrawnWords]] = [:]
        var drags = 0
        var cutAtTheEdge = false
        var bounds: Bounds = (window, window, [])
        var covers: Covers?
        func isWhole(_ frame: CGRect) -> Bool {
            (bounds.clear.contains(frame) || bounds.bars.contains { $0.contains(frame) }) && covers?.hide(frame) != true
        }
        let strideIsLong = !app.collectionViews["chat.transcript"].firstMatch.exists
        func look() -> [String] {
            guard let root = try? app.snapshot() else { return [] }
            let present = frames(of: missing, in: root, window: window).mapValues(\.size)
            found.merge(present) { first, _ in first }
            missing.subtract(present.keys)
            unmeasured.formUnion(present.filter { identity, size in
                let growth = TextGrowth(standard: standard[identity]?.size ?? .zero, largest: size)
                if speakers.contains(identity) { return true }
                return identity.type == .staticText && clipped.contains(identity) ? !growth.showsEveryWord : !growth.lettersGrew
            }.keys)
            let waiting = unmeasured.union(missing.compactMap { standIns[$0] })
            let placed = waiting.isEmpty ? [:] : frames(of: waiting, in: root, window: window)
            found.merge(placed.filter { unmeasured.contains($0.key) && window.intersects($0.value) }.mapValues(\.size)) { first, seen in
                seen.width * seen.height > first.width * first.height ? seen : first
            }
            bounds = clearBounds(in: root, window: window)
            covers = Covers(in: root, window: window)
            let whole = placed.filter { isWhole($0.value) }
            cutAtTheEdge = placed.values.contains { !isWhole($0) && $0.intersects(bounds.clear) && $0.height < bounds.clear.height }
            if !whole.isEmpty, let screen = pixels(of: app) {
                letters.merge(whole.compactMapValues { screen.tallestMark(in: $0) }) { first, _ in first }
                words.merge(whole.mapValues { frame in
                    WordsMeasure.allCases.reduce(into: [:]) { $0[$1] = $1.words(in: frame, window: window, of: screen) }
                }) { first, _ in first }
                unmeasured.subtract(whole.keys)
                missing = missing.filter { standIns[$0].map { whole[$0] == nil } ?? true }
            }
            return placement(of: root)
        }
        var previous = look()
        for contentUp in [true, false] {
            var fromSide = false
            while !(missing.isEmpty && unmeasured.isEmpty), Date().timeIntervalSince(start) < largestTextSweepSeconds {
                if strideIsLong {
                    DemoApp.dragAlmostAScreen(app, within: bounds.clear, contentUp: contentUp, fromSide: fromSide, share: cutAtTheEdge ? shortStride : DemoApp.longStride)
                } else {
                    DemoApp.drag(app, contentUp: contentUp, fromSide: fromSide, share: cutAtTheEdge ? shortChatStride : DemoApp.chatStride)
                }
                Thread.sleep(forTimeInterval: 0.6)
                drags += 1
                let current = look()
                if current == previous {
                    if fromSide { break }
                    fromSide = true
                    print("A11Y_AUDIT_DRAG_STUCK \(scene) contentUp=\(contentUp)")
                }
                previous = current
            }
        }
        if !missing.isEmpty {
            print("A11Y_AUDIT_GONE \(scene) \(missing.map { "\($0.type.rawValue):\($0.name)" }.sorted().joined(separator: " | ").prefix(300)) shown=\(previous.joined(separator: " | ").prefix(1500))")
        }
        print("A11Y_AUDIT_SWEEP \(scene) wanted=\(standard.count) missing=\(missing.count) unmeasured=\(unmeasured.count) drags=\(drags) seconds=\(Int(Date().timeIntervalSince(start)))")
        return (found, letters, words)
    }

    private static func placement(of root: XCUIElementSnapshot) -> [String] {
        var result: [String] = []
        func walk(_ node: XCUIElementSnapshot) {
            if !node.label.isEmpty || !node.identifier.isEmpty {
                result.append("\(node.elementType.rawValue):\(node.identifier):\(node.label)@\(Int(node.frame.minX)),\(Int(node.frame.minY))")
            }
            for child in node.children { walk(child) }
        }
        walk(root)
        return result
    }

    private static func frames(of identities: Set<ElementIdentity>, in root: XCUIElementSnapshot, window: CGRect) -> [ElementIdentity: CGRect] {
        var onScreen: [ElementIdentity: CGRect] = [:]
        var offScreen: [ElementIdentity: CGRect] = [:]
        func walk(_ node: XCUIElementSnapshot) {
            for name in Set([node.identifier, node.label]) where !name.isEmpty {
                for identity in [ElementIdentity(type: node.elementType, name: name), ElementIdentity(type: .any, name: name)] where identities.contains(identity) {
                    if window.intersects(node.frame) {
                        onScreen[identity] = onScreen[identity].map { wordsFrame(in: $0, words: node.frame) } ?? node.frame
                    } else {
                        offScreen[identity] = offScreen[identity].map { wordsFrame(in: $0, words: node.frame) } ?? node.frame
                    }
                }
            }
            for child in node.children { walk(child) }
        }
        walk(root)
        return onScreen.merging(offScreen) { seen, _ in seen }
    }

    private static func nodes(in root: XCUIElementSnapshot, where isWanted: (XCUIElementSnapshot) -> Bool) -> [XCUIElementSnapshot] {
        (isWanted(root) ? [root] : []) + root.children.flatMap { nodes(in: $0, where: isWanted) }
    }

    private typealias Bounds = (window: CGRect, clear: CGRect, bars: [CGRect])

    @MainActor
    private struct PageNow {
        let placement: [String]
        let bounds: Bounds
        let covers: Covers
        let texts: [ShownText]
        private let root: XCUIElementSnapshot

        init?(_ app: XCUIApplication) {
            guard let root = try? app.snapshot(), let window = nodes(in: root, where: { $0.elementType == .window }).first else { return nil }
            self.root = root
            placement = AccessibilityAuditTests.placement(of: root)
            bounds = clearBounds(in: root, window: window.frame)
            covers = Covers(in: root, window: window.frame)
            texts = AccessibilityAuditTests.texts(in: window)
        }

        func showsAllOf(_ identity: ElementIdentity) -> Bool {
            guard let frame = nodes(in: root, where: { $0.elementType == identity.type && ($0.label == identity.name || $0.identifier == identity.name) }).first?.frame else { return false }
            return bounds.clear.contains(frame) || bounds.bars.contains { $0.contains(frame) }
        }
    }

    private static func clearBounds(in root: XCUIElementSnapshot, window: CGRect) -> Bounds {
        func frames(_ isWanted: (XCUIElementSnapshot) -> Bool) -> [CGRect] {
            nodes(in: root) { $0.frame.intersects(window) && isWanted($0) }.map(\.frame)
        }
        let above = frames { $0.elementType == .navigationBar && $0.frame.minY < window.midY }
        let below = frames { ($0.elementType == .tabBar || $0.elementType == .toolbar) && $0.frame.minY > window.midY }
            + frames { $0.elementType == .keyboard }
        let pinned = frames { $0.identifier.hasPrefix("pinned.") && $0.frame.width >= window.width / 2 }
        var top = above.map(\.maxY).reduce(window.minY, max)
        var bottom = below.map(\.minY).reduce(window.maxY, min)
        let middle = (top + bottom) / 2
        for bar in pinned {
            if bar.minY < middle {
                top = max(top, bar.maxY)
            } else {
                bottom = min(bottom, bar.minY)
            }
        }
        return (window, CGRect(x: window.minX, y: top, width: window.width, height: max(0, bottom - top)), above + below + pinned)
    }

    private static let passingContrast = 4.5

    private static func droppingMeasuredContrast(
        _ found: [AuditFinding],
        app: XCUIApplication,
        scene: String
    ) -> (kept: [AuditFinding], unproven: Set<ElementIdentity>) {
        guard found.contains(where: { $0.key.type == "contrast" }), let screen = ShownScreen(app), let page = PageNow(app) else { return (found, []) }
        let window = page.bounds.window
        let kept = found.filter { finding in
            guard finding.key.type == "contrast", let identity = finding.identity, window.contains(finding.frame) else { return true }
            if finding.isTurnedOff {
                print("A11Y_AUDIT_CONTRAST_TURNED_OFF \(finding.key) \(finding.element)")
                return false
            }
            guard !page.covers.hide(finding.frame) else { return true }
            guard let ratio = screen.weakestLetter(in: finding.frame, type: identity.type, spelling: finding.label) else { return true }
            print("A11Y_AUDIT_CONTRAST_MEASURED \(finding.key) \(finding.element) weakest=\(String(format: "%.2f", ratio))")
            return ratio < passingContrast
        }
        guard kept.contains(where: { $0.isUnplacedContrast }) else { return (kept, []) }
        let visible = page.texts.filter { $0.frame.intersects(window) && !isTurnedOff($0, scene: scene) }
        let names = Set(visible.map { ElementIdentity(type: $0.type, name: $0.label) })
        let unproven = names.subtracting(readableTexts(names, in: app, on: page, scene: scene))
        print("A11Y_AUDIT_CONTRAST_TEXTS \(scene) visible=\(names.count) unproven=\(unproven.count)")
        guard !names.isEmpty, unproven.isEmpty else { return (kept, unproven) }
        return (kept.filter { !$0.isUnplacedContrast }, [])
    }

    @MainActor
    private final class ShownScreen {
        private let pixels: ScreenPixels
        private let picture: Data
        private let size: CGSize
        private lazy var words = AccessibilityAuditTests.words(onPicture: picture, of: size) ?? []

        init?(_ app: XCUIApplication) {
            let window = app.windows.firstMatch
            let shot = window.screenshot()
            size = window.frame.size
            picture = shot.pngRepresentation
            guard let drawn = shot.image.cgImage, let pixels = ScreenPixels(drawn, pointWidth: size.width) else { return nil }
            self.pixels = pixels
        }

        func weakestLetter(in frame: CGRect, type: XCUIElement.ElementType, spelling name: String) -> Double? {
            guard let ratio = pixels.weakestMark(in: frame, ignoringEdges: type != .staticText) else { return nil }
            guard ratio < passingContrast else { return ratio }
            guard let lines = SeenWords.lines(spelling: name, in: frame, among: words), let letters = pixels.weakestMark(inEveryOneOf: lines) else {
                print("A11Y_AUDIT_CONTRAST_WORDS_NOT_SEEN \(name.prefix(30)) @\(frame) seen=\(words.filter { $0.frame.intersects(frame) })")
                return ratio
            }
            print("A11Y_AUDIT_CONTRAST_OF_WORDS \(name.prefix(30)) @\(frame) withPicture=\(String(format: "%.2f", ratio)) words=\(String(format: "%.2f", letters))")
            return letters
        }
    }

    private static func pixels(of app: XCUIApplication) -> ScreenPixels? {
        app.windows.firstMatch.screenshot().image.cgImage.flatMap { ScreenPixels($0, pointWidth: app.windows.firstMatch.frame.width) }
    }

    private static func readableTexts(
        _ wanted: Set<ElementIdentity>,
        in app: XCUIApplication,
        on page: PageNow,
        scene: String
    ) -> Set<ElementIdentity> {
        guard let screen = ShownScreen(app) else { return [] }
        let shown = page.texts.filter(\.enabled)
        let bounds = page.bounds
        return wanted.filter { identity in
            let whole = shown.filter { text in
                text.type == identity.type && (text.label == identity.name || text.identifier == identity.name)
                    && (bounds.clear.contains(text.frame) || bounds.bars.contains { $0.contains(text.frame) })
                    && !page.covers.hide(text.frame)
            }
            guard !whole.isEmpty else { return false }
            return whole.allSatisfy { text in
                let ratio = screen.weakestLetter(in: text.frame, type: text.type, spelling: text.label)
                if (ratio ?? 0) < passingContrast {
                    print("A11Y_AUDIT_CONTRAST_WEAK \(scene) \(text.type.rawValue):\(text.label.prefix(30)) @\(text.frame) weakest=\(ratio.map { String(format: "%.2f", $0) } ?? "none")")
                }
                return (ratio ?? 0) >= passingContrast
            }
        }
    }

    private struct ShownText {
        let type: XCUIElement.ElementType
        let label: String
        let identifier: String
        let frame: CGRect
        let enabled: Bool
    }

    private static func isTurnedOff(_ text: ShownText, scene: String) -> Bool {
        if !text.enabled { print("A11Y_AUDIT_CONTRAST_TURNED_OFF \(scene) \(text.type.rawValue):\(text.label.prefix(30)) @\(text.frame)") }
        return !text.enabled
    }

    @MainActor
    private struct Covers {
        private static let floating = ["chat.avatar", "chat.jumpLatest"]
        private static let panels: Set<String> = ["chat.composer", "voice.status"]

        private var frames: [CGRect] = []
        private var onTop: [CGRect] = []

        init(in root: XCUIElementSnapshot, window: CGRect) {
            let isChat = Self.holdsTheChat(root)
            walk(root, window: window, isChat: isChat, above: false)
        }

        func hide(_ frame: CGRect) -> Bool {
            frames.contains { $0.intersects(frame) } && !onTop.contains(frame)
        }

        private mutating func walk(_ node: XCUIElementSnapshot, window: CGRect, isChat: Bool, above: Bool) {
            if node.identifier == "chat.transcript" { return }
            let above = above || isChat || node.elementType == .keyboard
            if above { onTop.append(node.frame) }
            if node.elementType == .keyboard {
                frames.append(node.frame)
            } else if isChat, node.isEnabled, node.frame.width > 0 {
                if Self.panels.contains(node.identifier) {
                    frames.append(CGRect(x: window.minX, y: node.frame.minY, width: window.width, height: window.maxY - node.frame.minY))
                } else if Self.floating.contains(where: { node.identifier.hasPrefix($0) }) {
                    frames.append(node.frame)
                }
            }
            for child in node.children { walk(child, window: window, isChat: isChat, above: above) }
        }

        private static func holdsTheChat(_ node: XCUIElementSnapshot) -> Bool {
            node.identifier == "chat.transcript" || node.children.contains(where: holdsTheChat)
        }
    }

    private static let controlsWithText: Set<XCUIElement.ElementType> = [.button, .link, .textField, .secureTextField, .searchField, .textView, .segmentedControl]

    private static func texts(in root: XCUIElementSnapshot) -> [ShownText] {
        var found: [ShownText] = []
        @discardableResult
        func walk(_ node: XCUIElementSnapshot) -> Bool {
            guard node.elementType != .keyboard, node.elementType != .statusBar else { return false }
            var hasText = false
            for child in node.children where walk(child) { hasText = true }
            let isText = node.elementType == .staticText || (!hasText && controlsWithText.contains(node.elementType))
            guard isText, !node.label.isEmpty, node.frame.width > 0, node.frame.height > 0 else { return hasText }
            found.append(ShownText(type: node.elementType, label: node.label, identifier: node.identifier, frame: node.frame, enabled: node.isEnabled))
            return true
        }
        walk(root)
        return found
    }

    private static func printChatState(_ app: XCUIApplication, scene: String, when: String) {
        let transcript = app.collectionViews["chat.transcript"]
        let header = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH %@", "chat.avatar")).firstMatch
        let lines = textLines(in: transcript, window: app.windows.firstMatch.frame)
            .sorted { $0.frame.minY < $1.frame.minY }
            .prefix(5)
            .map { "\($0.label.prefix(12))@\(Int($0.frame.minY))" }
            .joined(separator: " ")
        print("A11Y_AUDIT_CHAT_STATE \(scene) \(when) textViews=\(transcript.textViews.count) headerBottom=\(header.exists ? Int(header.frame.maxY) : -1) lines=\(lines)")
    }

    private static let midLuminance = 0.5

    private static func brightness(of app: XCUIApplication) -> Double {
        guard let image = app.windows.firstMatch.screenshot().image.cgImage else { return .nan }
        let side = 32
        var pixels = [UInt8](repeating: 0, count: side * side * 4)
        let drawn = pixels.withUnsafeMutableBytes { buffer -> Bool in
            guard let context = CGContext(
                data: buffer.baseAddress,
                width: side,
                height: side,
                bitsPerComponent: 8,
                bytesPerRow: side * 4,
                space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            ) else { return false }
            context.draw(image, in: CGRect(x: 0, y: 0, width: side, height: side))
            return true
        }
        guard drawn else { return .nan }
        var total = 0.0
        for index in stride(from: 0, to: pixels.count, by: 4) {
            total += 0.2126 * Double(pixels[index]) + 0.7152 * Double(pixels[index + 1]) + 0.0722 * Double(pixels[index + 2])
        }
        return total / Double(side * side) / 255
    }

    private func judge(_ found: [AuditFinding]) throws {
        let baseline = try AuditBaseline.load(from: Self.appleRoot.appendingPathComponent(AuditBaseline.path))
        let checkedScenes = Set(try Self.scenes())
        let counts = Dictionary(grouping: found, by: \.key).mapValues(\.count)
        for finding in found.sorted(by: { ($0.key, $0.element) < ($1.key, $1.element) }) {
            print("A11Y_AUDIT_ISSUE \(finding.key)|\(finding.element) :: \(finding.detail)")
        }
        for key in Set(counts.keys).union(baseline.counts.keys).sorted() where checkedScenes.contains(key.scene) {
            let now = counts[key] ?? 0
            let allowed = baseline.counts[key] ?? 0
            print("A11Y_AUDIT_COUNT \(key) \(now)")
            if now > allowed {
                XCTFail("\(key): \(now) accessibility issues, \(AuditBaseline.path) allows \(allowed); fix the new ones (see A11Y_AUDIT_ISSUE lines)")
            } else if now < allowed {
                print("::warning::A11Y_AUDIT_STALE \(key): only \(now) accessibility issues left, lower its count in \(AuditBaseline.path) to \(now)")
            }
        }
        let report = found.map(\.json)
        let data = try JSONSerialization.data(withJSONObject: report, options: [.prettyPrinted, .sortedKeys])
        let attachment = XCTAttachment(data: data, uniformTypeIdentifier: "public.json")
        attachment.name = "accessibility-audit.json"
        attachment.lifetime = .keepAlways
        add(attachment)
        print("A11Y_AUDIT_DONE scenes=\(checkedScenes.count) issues=\(found.count)")
    }

    private static func scenes() throws -> [String] {
        let source = try String(
            contentsOf: appleRoot.appendingPathComponent("Sources/HimawariShell/DemoScenes.swift"),
            encoding: .utf8
        )
        let pattern = try NSRegularExpression(pattern: #"^ *case [a-zA-Z]+ = "([^"]+)"$"#, options: .anchorsMatchLines)
        let names = pattern.matches(in: source, range: NSRange(source.startIndex..., in: source)).compactMap { match in
            Range(match.range(at: 1), in: source).map { String(source[$0]) }
        }
        let still = names.filter { !$0.hasPrefix("motion-") && !$0.contains("system-prompt") }
        XCTAssertFalse(still.isEmpty, "no demo scenes found in DemoScenes.swift")
        let environment = ProcessInfo.processInfo.environment
        if let only = environment["HIMAWARI_AUDIT_ONLY"], !only.isEmpty {
            let chosen = Set(only.split(separator: ",").map(String.init))
            return still.filter(chosen.contains)
        }
        if let shard = environment["HIMAWARI_AUDIT_SHARD"], !shard.isEmpty {
            let parts = shard.split(separator: "/").compactMap { Int($0) }
            guard parts.count == 2, parts[1] > 0, (0..<parts[1]).contains(parts[0]) else {
                XCTFail("HIMAWARI_AUDIT_SHARD must look like 0/3, got \(shard)")
                return []
            }
            return still.enumerated().filter { $0.offset % parts[1] == parts[0] }.map(\.element)
        }
        return still
    }
}

struct AuditKey: Hashable, Comparable, CustomStringConvertible, Sendable {
    let scene: String
    let mode: String
    let type: String

    var description: String { "\(scene)|\(mode)|\(type)" }

    static func < (lhs: AuditKey, rhs: AuditKey) -> Bool { lhs.description < rhs.description }

    init(scene: String, mode: String, type: String) {
        self.scene = scene
        self.mode = mode
        self.type = type
    }

    init?(_ text: String) {
        let parts = text.split(separator: "|", omittingEmptySubsequences: false).map(String.init)
        guard parts.count == 3 else { return nil }
        self.init(scene: parts[0], mode: parts[1], type: parts[2])
    }
}

enum WordsMeasure: CaseIterable {
    case frame
    case wholeRow

    func words(in frame: CGRect, window: CGRect, of screen: ScreenPixels) -> DrawnWords? {
        switch self {
        case .frame: screen.words(in: frame)
        case .wholeRow: screen.words(in: CGRect(x: window.minX, y: frame.minY, width: window.width, height: frame.height), ignoringEdges: true)
        }
    }
}

struct ElementIdentity: Hashable {
    let type: XCUIElement.ElementType
    let name: String
}

private final class WordsRead: @unchecked Sendable {
    private let lock = NSLock()
    private var kept: [SeenWords.Word]?

    var words: [SeenWords.Word]? { lock.withLock { kept } }

    func keep(_ words: [SeenWords.Word]?) { lock.withLock { kept = words } }
}

@MainActor
struct AuditFinding {
    let key: AuditKey
    let element: String
    let detail: String
    let label: String
    let identity: ElementIdentity?
    let frame: CGRect
    let type: XCUIAccessibilityAuditType
    let isTurnedOff: Bool
    var isProvenCut = false

    init(scene: String, mode: String, issue: XCUIAccessibilityAuditIssue) {
        frame = issue.element?.frame ?? .zero
        label = issue.element?.label ?? ""
        type = issue.auditType
        isTurnedOff = issue.element.map { !$0.isEnabled } ?? false
        identity = issue.element.flatMap { element -> ElementIdentity? in
            guard let name = [element.identifier, element.label].first(where: { !$0.isEmpty }) else { return nil }
            return ElementIdentity(type: element.elementType, name: name)
        }
        element = issue.element.map { element -> String in
            let name = [element.identifier, element.label].first { !$0.isEmpty } ?? "(unnamed)"
            let box = element.frame
            return "\(element.elementType.rawValue):\(name) @(\(Int(box.minX)),\(Int(box.minY)),\(Int(box.width)),\(Int(box.height)))"
        } ?? "(no element)"
        key = AuditKey(scene: scene, mode: mode, type: Self.name(issue.auditType))
        detail = "\(issue.compactDescription) — \(issue.detailedDescription)" + (issue.element == nil ? " | \(String(reflecting: issue))" : "")
    }

    init(scene: String, mode: String, failure: Error) {
        frame = .zero
        label = ""
        type = []
        isTurnedOff = false
        identity = nil
        key = AuditKey(scene: scene, mode: mode, type: "auditDidNotFinish")
        element = "(no element)"
        detail = failure.localizedDescription
    }

    var saysItsNameIsCode: Bool { key.type == "sufficientElementDescription" && detail.hasPrefix("Label not human-readable") }
    var isUnplacedText: Bool { identity == nil && key.type == "elementDetection" }
    var isUnplacedContrast: Bool { identity == nil && key.type == "contrast" }
    var isTextSize: Bool { key.type == "dynamicType" || key.type == "textClipped" }
    var isUnplacedTextSize: Bool { identity == nil && isTextSize }
    var isPlacedTextSize: Bool { identity != nil && isTextSize && frame.height > 0 }
    var needsARecheck: Bool { isPlacedTextSize && !isProvenCut }

    var json: [String: String] {
        ["scene": key.scene, "mode": key.mode, "type": key.type, "element": element, "detail": detail]
    }

    private static func name(_ type: XCUIAccessibilityAuditType) -> String {
        let names: [(XCUIAccessibilityAuditType, String)] = [
            (.contrast, "contrast"),
            (.elementDetection, "elementDetection"),
            (.hitRegion, "hitRegion"),
            (.sufficientElementDescription, "sufficientElementDescription"),
            (.dynamicType, "dynamicType"),
            (.textClipped, "textClipped"),
            (.trait, "trait"),
        ]
        return names.first { type.contains($0.0) }?.1 ?? "other-\(type.rawValue)"
    }
}

struct AuditBaseline {
    static let path = "App/UITests/accessibility-baseline.json"
    let counts: [AuditKey: Int]

    static func load(from url: URL) throws -> AuditBaseline {
        let entries = try JSONDecoder().decode([Entry].self, from: Data(contentsOf: url))
        var counts: [AuditKey: Int] = [:]
        for entry in entries {
            guard let key = AuditKey(entry.key), !entry.why.isEmpty else {
                XCTFail("\(path): \(entry.key) needs scene|mode|type and a reason")
                continue
            }
            counts[key] = entry.count
        }
        return AuditBaseline(counts: counts)
    }

    struct Entry: Decodable {
        let key: String
        let count: Int
        let why: String
    }
}
