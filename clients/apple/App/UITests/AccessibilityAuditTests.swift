import Foundation
import UIKit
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

    func testFontExperiment() throws {
        guard ProcessInfo.processInfo.environment["HIMAWARI_AUDIT_ONLY"] == "next-5-chat-replying" else { return }
        let scene = "next-5-chat-replying"
        let variants = ["asis", "cached", "owner", "plain", "nosetting", "mainlike"]
        XCUIDevice.shared.appearance = .light
        for round in 0..<9 {
            for offset in variants.indices {
                let variant = variants[(offset + round) % variants.count]
                let log = NSTemporaryDirectory() + "font-experiment-\(variant)-\(round).log"
                let app = XCUIApplication()
                app.launchArguments = ["-HimawariDemoScene", scene, "-HimawariDemoAppearance", "light", "-AppleLanguages", "(zh-Hans)", "-AppleLocale", "zh_CN", "-HimawariFontExperiment", variant, "-HimawariFontExperimentLog", log]
                app.launch()
                _ = app.wait(for: .runningForeground, timeout: 20)
                _ = app.windows.firstMatch.waitForExistence(timeout: 10)
                Thread.sleep(forTimeInterval: 1)
                Self.settleTheChat(app, scene: scene)
                var types: [String: Int] = [:]
                let began = ProcessInfo.processInfo.systemUptime
                do {
                    try app.performAccessibilityAudit(for: .all) { issue in
                        types[AuditFinding(scene: scene, mode: "light", issue: issue).key.type + (issue.element == nil ? "-none" : ""), default: 0] += 1
                        return true
                    }
                } catch {
                    print("A11Y_AUDIT_EXP_ERROR \(variant) \(round) \(error.localizedDescription)")
                }
                let ended = ProcessInfo.processInfo.systemUptime
                app.terminate()
                print("A11Y_AUDIT_EXP variant=\(variant) round=\(round) dynamicTypeNone=\(types["dynamicType-none"] ?? 0) seconds=\(String(format: "%.2f", ended - began)) all=\(types.sorted { $0.key < $1.key })")
                let trace = ((try? String(contentsOfFile: log, encoding: .utf8)) ?? "none").split(separator: "\n")
                for line in trace {
                    let parts = line.split(separator: " ", maxSplits: 1)
                    guard parts.count == 2, let at = Double(parts[0]), at >= began - 0.5, at <= ended + 0.5 else { continue }
                    print("A11Y_AUDIT_EXP_TRACE \(variant) \(round) \(String(format: "%.3f", at - began)) \(parts[1])")
                }
                if trace.count <= 1 { print("A11Y_AUDIT_EXP_TRACE \(variant) \(round) empty") }
            }
        }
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
            timed("settle") {
                Self.settleTheChat(app, scene: scene)
                if !app.collectionViews["chat.transcript"].exists { Self.waitUntilScreenStill(app, scene: scene) }
            }
            brightness = Self.brightness(of: app)
            if app.collectionViews["chat.transcript"].exists { Self.printChatState(app, scene: scene, when: "before-audit-\(mode.name)") }
            var found: [AuditFinding] = []
            do {
                try timed("audit-\(mode.name)") {
                    try app.performAccessibilityAudit(for: mode.types) { issue in
                        found.append(AuditFinding(scene: scene, mode: mode.name, issue: issue))
                        return true
                    }
                }
                found = Self.droppingMeasuredGlassFalsePositives(found, app: app, scene: scene)
                if app.collectionViews["chat.transcript"].exists { Self.printChatState(app, scene: scene, when: "after-audit-\(mode.name)") }
                let standardHeights = mode.name == "light" && found.contains(where: { $0.key.type == "dynamicType" && $0.identity == nil }) ? Self.heights(in: app) : nil
                let treeBeforeReverify = app.debugDescription.split(separator: "\n").filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("Other,") }.joined(separator: " ⏎ ")
                found = try timed("reverify-scroll") { try Self.reverifiedAfterScrolling(found, scene: scene, mode: mode, app: app) }
                if mode.name == "light" { found = timed("reverify-largest") { Self.reverifiedAtLargestText(found, scene: scene) } }
                if let standardHeights { Self.reportFixedSizes(standardHeights, scene: scene) }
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

    private static let chatSettleTimeout: TimeInterval = 40
    private static let chatSettleGap: TimeInterval = 0.5
    private static let chatStillWindow: TimeInterval = 3
    private static let chatAlignMargin: CGFloat = 4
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
        let headerBottom = header.frame.maxY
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
            let start = transcript.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45))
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
        }
        if abs(line.minY - cut.minY) < 0.5 && cut.minY > 0 { return }
        XCTAssertTrue(line.minY >= headerBottom && line.minY <= headerBottom + chatAlignMargin * 6, "I-121 \(scene): the line the header cut (\(cut)) ended at \(line), not just below the header at \(headerBottom), so the audit would read the chat at a position that depends on launch timing")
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

    private static func reverifiedAfterScrolling(
        _ initial: [AuditFinding],
        scene: String,
        mode: (name: String, appearance: XCUIDevice.Appearance, types: XCUIAccessibilityAuditType),
        app: XCUIApplication
    ) throws -> [AuditFinding] {
        var kept = initial
        guard kept.contains(where: { $0.identity != nil }) || kept.contains(where: { $0.identity == nil && $0.key.type == "contrast" }) else { return kept }
        let startBounds = clearBounds(of: app)
        var cutAtEdge = Set(((try? DemoApp.nodes(of: .staticText, in: app.windows.firstMatch)) ?? [])
            .filter { node in
                startBounds.window.intersects(node.frame) && !startBounds.clear.contains(node.frame) && startBounds.clear.intersects(node.frame) && !startBounds.bars.contains { bar in bar.contains(node.frame) }
            }
            .map { node in ElementIdentity(type: .staticText, name: node.label) })
        let cutCount = cutAtEdge.count
        var previous = app.windows.firstMatch.screenshot().pngRepresentation
        for _ in 0..<maxScrollPasses {
            DemoApp.drag(app, contentUp: true)
            Thread.sleep(forTimeInterval: 0.6)
            let current = app.windows.firstMatch.screenshot().pngRepresentation
            if current == previous { break }
            previous = current
            var now: [AuditFinding] = []
            try app.performAccessibilityAudit(for: mode.types) { issue in
                now.append(AuditFinding(scene: scene, mode: mode.name, issue: issue))
                return true
            }
            let bounds = clearBounds(of: app)
            var seen: Set<ElementIdentity> = []
            for finding in kept {
                if let identity = finding.identity, isFullyOnScreen(identity, in: app, bounds: bounds) {
                    seen.insert(identity)
                }
            }
            var nowSeen = seen
            for identity in cutAtEdge where isFullyOnScreen(identity, in: app, bounds: bounds) {
                nowSeen.insert(identity)
                cutAtEdge.remove(identity)
            }
            kept = kept.filter { finding in finding.identity.map { !seen.contains($0) } ?? true }
            kept += now.filter { finding in finding.identity.map { nowSeen.contains($0) } ?? false }
        }
        if cutCount > 0 && cutAtEdge.isEmpty {
            var budget = cutCount
            kept = kept.filter { finding in
                guard finding.identity == nil, finding.key.type == "contrast", budget > 0 else { return true }
                budget -= 1
                return false
            }
        }
        return kept
    }

    private static func reverifiedAtLargestText(_ initial: [AuditFinding], scene: String) -> [AuditFinding] {
        let pending = initial
            .filter { ($0.key.type == "dynamicType" || $0.key.type == "textClipped") && $0.identity != nil && $0.standardHeight > 0 }
            .sorted { $0.standardTop < $1.standardTop }
        guard !pending.isEmpty else { return initial }
        let app = DemoApp.launch(scene, textSize: DemoApp.largestText)
        defer { app.terminate() }
        Thread.sleep(forTimeInterval: 1)
        var grew: Set<String> = []
        for finding in pending {
            guard let identity = finding.identity else { continue }
            if let height = heightScrollingTo(identity, in: app), height >= finding.standardHeight * largestTextGrowth {
                grew.insert(finding.element)
                print("A11Y_AUDIT_SCALES \(scene) \(finding.element) -> \(Int(height))")
            } else {
                print("A11Y_AUDIT_NOT_SCALED \(scene) \(finding.element)")
            }
        }
        return initial.filter { !grew.contains($0.element) }
    }

    private static let largestTextGrowth: CGFloat = 1.3

    private static func heights(in app: XCUIApplication) -> [String: CGFloat] {
        var result: [String: CGFloat] = [:]
        for type in [XCUIElement.ElementType.staticText, .button, .textField, .textView] {
            for element in app.descendants(matching: type).allElementsBoundByIndex where element.exists && !element.label.isEmpty {
                result["\(type.rawValue):\(element.label)"] = element.frame.height
            }
        }
        return result
    }

    private static func reportFixedSizes(_ standard: [String: CGFloat], scene: String) {
        let app = DemoApp.launch(scene, textSize: DemoApp.largestText)
        defer { app.terminate() }
        Thread.sleep(forTimeInterval: 1)
        let largest = heights(in: app)
        for (key, before) in standard.sorted(by: { $0.key < $1.key }) {
            guard let after = largest[key] else { print("A11Y_AUDIT_SIZES \(scene) \(key) \(Int(before)) -> (gone)"); continue }
            print("A11Y_AUDIT_SIZES \(scene) \(key) \(Int(before)) -> \(Int(after))\(after < before * 1.15 ? " FIXED" : "")")
        }
    }

    private static func heightScrollingTo(_ identity: ElementIdentity, in app: XCUIApplication) -> CGFloat? {
        let predicate = NSPredicate(format: "label == %@ OR identifier == %@", identity.name, identity.name)
        let element = app.descendants(matching: identity.type).matching(predicate).firstMatch
        for _ in 0...maxScrollPasses * 2 {
            if element.exists, app.windows.firstMatch.frame.intersects(element.frame) { return element.frame.height }
            DemoApp.drag(app, contentUp: true)
            Thread.sleep(forTimeInterval: 0.6)
        }
        return element.exists ? element.frame.height : nil
    }

    private static func clearBounds(of app: XCUIApplication) -> (window: CGRect, clear: CGRect, bars: [CGRect]) {
        let window = app.windows.firstMatch.frame
        var top = window.minY
        var bottom = window.maxY
        var bars: [CGRect] = []
        for bar in app.navigationBars.allElementsBoundByIndex where bar.exists && bar.frame.intersects(window) && bar.frame.minY < window.midY {
            top = max(top, bar.frame.maxY)
            bars.append(bar.frame)
        }
        for bar in app.tabBars.allElementsBoundByIndex + app.toolbars.allElementsBoundByIndex where bar.exists && bar.frame.intersects(window) && bar.frame.minY > window.midY {
            bottom = min(bottom, bar.frame.minY)
            bars.append(bar.frame)
        }
        let pinned = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH %@", "pinned."))
        for bar in pinned.allElementsBoundByIndex where bar.exists && bar.frame.intersects(window) && bar.frame.width >= window.width / 2 {
            if bar.frame.minY < window.midY {
                top = max(top, bar.frame.maxY)
            } else {
                bottom = min(bottom, bar.frame.minY)
            }
            bars.append(bar.frame)
        }
        return (window, CGRect(x: window.minX, y: top, width: window.width, height: max(0, bottom - top)), bars)
    }

    private static let glassEdgeZone: CGFloat = 24
    private static let passingContrast = 4.5

    private static func droppingMeasuredGlassFalsePositives(_ found: [AuditFinding], app: XCUIApplication, scene: String) -> [AuditFinding] {
        guard found.contains(where: { $0.key.type == "contrast" }) else { return found }
        let bounds = clearBounds(of: app)
        let unplacedCount = found.filter { $0.key.type == "contrast" && $0.identity == nil }.count
        var edgeTexts = 0
        var edgeAllPass = true
        if unplacedCount > 0 {
            let nodes = (try? DemoApp.nodes(of: .staticText, in: app.windows.firstMatch)) ?? []
            for node in nodes {
                guard bounds.window.intersects(node.frame), !bounds.bars.contains(where: { bar in bar.contains(node.frame) }) else { continue }
                guard node.frame.minY < bounds.clear.minY + glassEdgeZone || node.frame.maxY > bounds.clear.maxY - glassEdgeZone else { continue }
                edgeTexts += 1
                let ratio = measuredContrast(of: node.frame.intersection(bounds.window), in: app)
                print("A11Y_AUDIT_GLASS_MEASURED \(scene) edge-text \(node.label.prefix(20)) @\(Int(node.frame.minY)) measured=\(ratio.map { String(format: "%.2f", $0) } ?? "none")")
                if (ratio ?? 0) < passingContrast { edgeAllPass = false }
            }
        }
        var unplacedBudget = edgeAllPass ? edgeTexts : 0
        return found.filter { finding in
            if finding.key.type == "contrast", finding.identity == nil, unplacedBudget > 0 {
                unplacedBudget -= 1
                return false
            }
            guard finding.key.type == "contrast", finding.identity != nil, finding.frame.width > 0, finding.frame.height > 0 else { return true }
            let touchesEdge = finding.frame.minY < bounds.clear.minY + glassEdgeZone || finding.frame.maxY > bounds.clear.maxY - glassEdgeZone
            guard touchesEdge, let ratio = measuredContrast(of: finding.frame, in: app) else { return true }
            print("A11Y_AUDIT_GLASS_MEASURED \(finding.key) \(finding.element) measured=\(String(format: "%.2f", ratio))")
            return ratio < passingContrast
        }
    }

    private static func measuredContrast(of frame: CGRect, in app: XCUIApplication) -> Double? {
        let window = app.windows.firstMatch.frame
        guard let image = app.windows.firstMatch.screenshot().image.cgImage, window.width > 0 else { return nil }
        let scale = CGFloat(image.width) / window.width
        let wanted = CGRect(x: frame.minX * scale, y: frame.minY * scale, width: frame.width * scale, height: frame.height * scale).integral
        let area = wanted.intersection(CGRect(x: 0, y: 0, width: image.width, height: image.height))
        guard !area.isNull, area.width >= 2, area.height >= 2, let crop = image.cropping(to: area) else { return nil }
        let width = crop.width
        let height = crop.height
        var pixels = [UInt8](repeating: 0, count: width * height * 4)
        let drawn = pixels.withUnsafeMutableBytes { buffer -> Bool in
            guard let context = CGContext(
                data: buffer.baseAddress,
                width: width,
                height: height,
                bitsPerComponent: 8,
                bytesPerRow: width * 4,
                space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            ) else { return false }
            context.draw(crop, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        guard drawn else { return nil }
        func luminance(_ index: Int) -> Double {
            func channel(_ value: UInt8) -> Double {
                let unit = Double(value) / 255
                return unit <= 0.03928 ? unit / 12.92 : pow((unit + 0.055) / 1.055, 2.4)
            }
            return 0.2126 * channel(pixels[index]) + 0.7152 * channel(pixels[index + 1]) + 0.0722 * channel(pixels[index + 2])
        }
        var buckets: [Int: (count: Int, luminance: Double)] = [:]
        for index in stride(from: 0, to: pixels.count, by: 4) {
            let key = Int(pixels[index] >> 4) << 8 | Int(pixels[index + 1] >> 4) << 4 | Int(pixels[index + 2] >> 4)
            let entry = buckets[key] ?? (0, 0)
            buckets[key] = (entry.count + 1, entry.luminance + luminance(index))
        }
        guard let background = buckets.values.max(by: { $0.count < $1.count }) else { return nil }
        let backgroundLuminance = background.luminance / Double(background.count)
        var ink = backgroundLuminance
        for index in stride(from: 0, to: pixels.count, by: 4) {
            let value = luminance(index)
            if abs(value - backgroundLuminance) > abs(ink - backgroundLuminance) { ink = value }
        }
        return (max(ink, backgroundLuminance) + 0.05) / (min(ink, backgroundLuminance) + 0.05)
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

    private static func isFullyOnScreen(_ identity: ElementIdentity, in app: XCUIApplication, bounds: (window: CGRect, clear: CGRect, bars: [CGRect])) -> Bool {
        let predicate = NSPredicate(format: "label == %@ OR identifier == %@", identity.name, identity.name)
        let element = app.descendants(matching: identity.type).matching(predicate).firstMatch
        guard element.exists else { return false }
        let frame = element.frame
        return bounds.clear.contains(frame) || bounds.bars.contains { $0.contains(frame) }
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

struct ElementIdentity: Hashable {
    let type: XCUIElement.ElementType
    let name: String
}

@MainActor
struct AuditFinding {
    let key: AuditKey
    let element: String
    let detail: String
    let identity: ElementIdentity?
    let standardHeight: CGFloat
    let standardTop: CGFloat
    let frame: CGRect

    init(scene: String, mode: String, issue: XCUIAccessibilityAuditIssue) {
        frame = issue.element?.frame ?? .zero
        standardHeight = issue.element?.frame.height ?? 0
        standardTop = issue.element?.frame.minY ?? 0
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
        standardHeight = 0
        standardTop = 0
        frame = .zero
        identity = nil
        key = AuditKey(scene: scene, mode: mode, type: "auditDidNotFinish")
        element = "(no element)"
        detail = failure.localizedDescription
    }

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
