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

    func testEveryDemoScene() throws {
        var found: [AuditFinding] = []
        let modes: [(name: String, appearance: XCUIDevice.Appearance, types: XCUIAccessibilityAuditType)] = [
            ("light", .light, .all),
            ("dark", .dark, .contrast),
        ]
        for scene in try Self.scenes() {
            var brightness: [String: Double] = [:]
            for mode in modes {
                XCUIDevice.shared.appearance = mode.appearance
                let measured = audit(scene, mode: mode)
                brightness[mode.name] = measured.brightness
                found += measured.found
            }
            let light = brightness["light"] ?? .nan
            let dark = brightness["dark"] ?? .nan
            print("A11Y_AUDIT_SCENE \(scene) light=\(light) dark=\(dark)")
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
            let app = launch(scene, appearance: mode.name)
            defer { app.terminate() }
            brightness = Self.brightness(of: app)
            var found: [AuditFinding] = []
            do {
                try app.performAccessibilityAudit(for: mode.types) { issue in
                    found.append(AuditFinding(scene: scene, mode: mode.name, issue: issue))
                    return true
                }
                if !found.isEmpty { Self.diagnoseContrast(scene: scene, mode: mode.name, app: app) }
                if mode.name == "light", found.contains(where: { $0.key.type == "elementDetection" }) { try Self.experimentPositions(scene: scene, mode: mode, app: app) }
                let standardHeights = mode.name == "light" && found.contains(where: { $0.key.type == "dynamicType" && $0.identity == nil }) ? Self.heights(in: app) : nil
                let treeBeforeReverify = app.debugDescription.split(separator: "\n").filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("Other,") }.joined(separator: " ⏎ ")
                found = try Self.reverifiedAfterScrolling(found, scene: scene, mode: mode, app: app)
                if mode.name == "light" { found = Self.reverifiedAtLargestText(found, scene: scene) }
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


    private static func experimentPositions(scene: String, mode: (name: String, appearance: XCUIDevice.Appearance, types: XCUIAccessibilityAuditType), app: XCUIApplication) throws {
        func shot(_ name: String) {
            let a = XCTAttachment(screenshot: app.windows.firstMatch.screenshot())
            a.name = "\(name)-\(scene)"
            a.lifetime = .keepAlways
            XCTContext.runActivity(named: "\(name) \(scene)") { $0.add(a) }
        }
        func reaudit(_ label: String) throws {
            var types: [String] = []
            try app.performAccessibilityAudit(for: mode.types) { issue in
                types.append("\(issue.auditType.rawValue):\(issue.element.map { "\($0.label.prefix(20))@\(Int($0.frame.minY))" } ?? "(no element)")")
                return true
            }
            print("A11Y_AUDIT_DIAG position \(scene) \(label) issues=\(types)")
        }
        let first = app.windows.firstMatch.screenshot().pngRepresentation
        Thread.sleep(forTimeInterval: 1.5)
        print("A11Y_AUDIT_DIAG still \(scene) after1.5s=\(first == app.windows.firstMatch.screenshot().pngRepresentation)")
        let puck = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH %@", "chat.avatar")).firstMatch
        let headerBottom = puck.exists ? puck.frame.maxY : 140
        let texts = app.descendants(matching: .staticText).allElementsBoundByIndex.filter { $0.frame.maxY > 0 && $0.frame.minY < headerBottom && $0.frame.height > 0 && $0.frame.width < 380 || ($0.frame.maxY > 0 && $0.frame.minY < 0) }
        let topMost = texts.map(\.frame.minY).min() ?? headerBottom
        print("A11Y_AUDIT_DIAG position \(scene) headerBottom=\(Int(headerBottom)) partialTop=\(texts.map { "\($0.label.prefix(16))@\(Int($0.frame.minY))..\(Int($0.frame.maxY))" })")
        shot("pos0")
        try reaudit("asLaunched")
        let delta = headerBottom - topMost + 4
        if delta > 4 {
            let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45))
            start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: delta)), withVelocity: .slow, thenHoldForDuration: 0.6)
            Thread.sleep(forTimeInterval: 1)
            shot("pos1")
            try reaudit("topAligned delta=\(Int(delta))")
        }
        for _ in 0..<12 { DemoApp.drag(app, contentUp: false); Thread.sleep(forTimeInterval: 0.3) }
        Thread.sleep(forTimeInterval: 1)
        shot("pos2")
        try reaudit("scrolledToTop")
    }

    private static func diagnoseContrast(scene: String, mode: String, app: XCUIApplication) {
        let shot = app.windows.firstMatch.screenshot()
        let attachment = XCTAttachment(screenshot: shot)
        attachment.name = "diag-\(scene)-\(mode)"
        attachment.lifetime = .keepAlways
        XCTContext.runActivity(named: "diag \(scene) \(mode)") { $0.add(attachment) }
        guard let image = shot.image.cgImage else { return }
        let window = app.windows.firstMatch.frame
        let scale = CGFloat(image.width) / window.width
        let width = image.width, height = image.height
        var pixels = [UInt8](repeating: 0, count: width * height * 4)
        let drawn = pixels.withUnsafeMutableBytes { buffer -> Bool in
            guard let context = CGContext(data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
            context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        guard drawn else { return }
        func linear(_ v: UInt8) -> Double { let c = Double(v) / 255; return c <= 0.03928 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4) }
        let elements = app.descendants(matching: .any).allElementsBoundByIndex.filter { [.staticText, .button, .textField].contains($0.elementType) && !$0.label.isEmpty }
        for element in elements {
            let box = element.frame.intersection(window)
            guard box.width > 2, box.height > 2 else { continue }
            var samples: [(Double, String)] = []
            let x0 = Int(box.minX * scale), x1 = min(width, Int(box.maxX * scale)), y0 = Int(box.minY * scale), y1 = min(height, Int(box.maxY * scale))
            var y = y0
            while y < y1 {
                var x = x0
                while x < x1 {
                    let i = (y * width + x) * 4
                    let l = 0.2126 * linear(pixels[i]) + 0.7152 * linear(pixels[i + 1]) + 0.0722 * linear(pixels[i + 2])
                    samples.append((l, String(format: "%02x%02x%02x", pixels[i], pixels[i + 1], pixels[i + 2])))
                    x += 1
                }
                y += 1
            }
            guard samples.count > 20 else { continue }
            samples.sort { $0.0 < $1.0 }
            let dark = samples[samples.count * 3 / 100], light = samples[samples.count * 97 / 100]
            let ratio = (light.0 + 0.05) / (dark.0 + 0.05)
            print("A11Y_AUDIT_DIAG \(scene)|\(mode) \(element.elementType.rawValue):\(element.label.prefix(24)) @(\(Int(box.minX)),\(Int(box.minY)),\(Int(box.width)),\(Int(box.height))) dark=#\(dark.1) light=#\(light.1) ratio=\(String(format: "%.2f", ratio))")
        }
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
        guard kept.contains(where: { $0.identity != nil }) else { return kept }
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
            let window = app.windows.firstMatch.frame
            var seen: Set<ElementIdentity> = []
            for finding in kept {
                if let identity = finding.identity, isFullyOnScreen(identity, in: app, window: window) {
                    seen.insert(identity)
                }
            }
            kept = kept.filter { finding in finding.identity.map { !seen.contains($0) } ?? true }
            kept += now.filter { finding in finding.identity.map { seen.contains($0) } ?? false }
        }
        return kept
    }

    private static func reverifiedAtLargestText(_ initial: [AuditFinding], scene: String) -> [AuditFinding] {
        let pending = initial.filter { ($0.key.type == "dynamicType" || $0.key.type == "textClipped") && $0.identity != nil && $0.standardHeight > 0 }
        guard !pending.isEmpty else { return initial }
        let app = DemoApp.launch(scene, textSize: DemoApp.largestText)
        defer { app.terminate() }
        Thread.sleep(forTimeInterval: 1)
        var grew: Set<String> = []
        let largeShot = XCTAttachment(screenshot: app.windows.firstMatch.screenshot())
        largeShot.name = "large-\(scene)"
        largeShot.lifetime = .keepAlways
        XCTContext.runActivity(named: "large \(scene)") { $0.add(largeShot) }
        for finding in pending {
            guard let identity = finding.identity else { continue }
            let measured = heightScrollingTo(identity, in: app)
            print("A11Y_AUDIT_DIAG large \(scene) \(finding.element) standard=\(Int(finding.standardHeight)) largest=\(measured.map { String(Int($0)) } ?? "not found")")
            if let height = measured, height >= finding.standardHeight * largestTextGrowth {
                grew.insert(finding.element)
                print("A11Y_AUDIT_SCALES \(scene) \(finding.element) -> \(Int(height))")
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

    private static func isFullyOnScreen(_ identity: ElementIdentity, in app: XCUIApplication, window: CGRect) -> Bool {
        let predicate = NSPredicate(format: "label == %@ OR identifier == %@", identity.name, identity.name)
        let element = app.descendants(matching: identity.type).matching(predicate).firstMatch
        guard element.exists else { return false }
        return window.contains(element.frame)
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

    init(scene: String, mode: String, issue: XCUIAccessibilityAuditIssue) {
        standardHeight = issue.element?.frame.height ?? 0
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
