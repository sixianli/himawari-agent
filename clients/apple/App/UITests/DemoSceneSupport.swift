import Foundation
import UIKit
import XCTest

@MainActor
enum DemoApp {
    static let largestText = "UICTContentSizeCategoryAccessibilityXXXL"

    static func launch(_ scene: String, appearance: String = "light", textSize: String? = nil, arguments: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-HimawariDemoScene", scene, "-HimawariDemoAppearance", appearance, "-AppleLanguages", "(zh-Hans)", "-AppleLocale", "zh_CN"]
        if let textSize { app.launchArguments += ["-UIPreferredContentSizeCategoryName", textSize] }
        app.launchArguments += arguments
        app.launch()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 20), "\(scene) did not reach the foreground")
        XCTAssertTrue(app.windows.firstMatch.waitForExistence(timeout: 10), "\(scene) showed no window")
        return app
    }

    static func brightness(of app: XCUIApplication) -> Double {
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

    static func flip(_ toggle: XCUIElement, to expected: String, patience: TimeInterval = 5) -> Bool {
        _ = waitUntil(timeout: 10) { toggle.isHittable }
        for _ in 0..<2 {
            if toggle.value as? String == expected { return true }
            toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
            if waitUntil(timeout: patience, { toggle.value as? String == expected }) { return true }
        }
        return toggle.value as? String == expected
    }

    static func waitUntil(timeout: TimeInterval, _ condition: () -> Bool) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if condition() { return true }
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        }
        return condition()
    }

    @discardableResult
    static func tap(_ target: XCUIElement, until appears: XCUIElement, attempts: Int = 3, patience: TimeInterval = 3) -> Bool {
        for _ in 0..<attempts {
            guard waitUntil(timeout: patience, { target.isHittable }) else { break }
            target.tap()
            if appears.waitForExistence(timeout: patience) { return true }
        }
        return appears.exists
    }

    static func longPress(_ target: XCUIElement, for duration: TimeInterval, until appears: XCUIElement, attempts: Int = 3, patience: TimeInterval = 3) -> Bool {
        for _ in 0..<attempts {
            target.press(forDuration: duration)
            if appears.waitForExistence(timeout: patience) { return true }
        }
        return appears.exists
    }

    static func singlePressSeconds(_ target: XCUIElement, for duration: TimeInterval, until appears: XCUIElement, patience: TimeInterval) -> TimeInterval? {
        let start = Date()
        target.press(forDuration: duration)
        return appears.waitForExistence(timeout: patience) ? Date().timeIntervalSince(start) : nil
    }

    static func wobblyPressSeconds(_ target: XCUIElement, drift: CGFloat, hold: TimeInterval, until appears: XCUIElement, patience: TimeInterval) -> TimeInterval? {
        let start = Date()
        let down = target.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        down.press(forDuration: 0.05, thenDragTo: down.withOffset(CGVector(dx: drift, dy: drift)), withVelocity: XCUIGestureVelocity(drift * 5), thenHoldForDuration: hold)
        return appears.waitForExistence(timeout: patience) ? Date().timeIntervalSince(start) : nil
    }

    static func longPress(at target: XCUICoordinate, for duration: TimeInterval, until appears: XCUIElement, attempts: Int = 3, patience: TimeInterval = 3) -> Bool {
        for _ in 0..<attempts {
            target.press(forDuration: duration)
            if appears.waitForExistence(timeout: patience) { return true }
        }
        return appears.exists
    }

    static func onScreen(_ element: XCUIElement, in app: XCUIApplication) -> Bool {
        guard element.exists, element.isHittable else { return false }
        let window = app.windows.firstMatch.frame
        return element.frame.minY >= window.minY && element.frame.maxY <= window.maxY + 1
    }

    static func canTap(_ element: XCUIElement, in app: XCUIApplication) -> Bool {
        guard let frame = try? element.snapshot().frame else { return false }
        let window = app.windows.firstMatch.frame
        guard !frame.isEmpty, window.contains(CGPoint(x: frame.midX, y: frame.midY)) else { return false }
        return element.isHittable
    }

    static func barTitle(_ app: XCUIApplication) -> String? {
        guard let bar = try? app.navigationBars.firstMatch.snapshot() else { return nil }
        return bar.identifier
    }

    static func showing(_ row: XCUIElement, under title: String?, in app: XCUIApplication) -> Bool {
        barTitle(app) == title && canTap(row, in: app)
    }

    static func isFingerSized(_ length: CGFloat) -> Bool {
        (length * 1000).rounded() >= 44 * 1000
    }

    static func scrollUntilOnScreen(_ element: XCUIElement, in app: XCUIApplication, swipes: Int = 10) -> Bool {
        let window = app.windows.firstMatch.frame
        var lookingFurtherDown = true
        var lastSeen: [String] = []
        for _ in 0..<(swipes * 3) {
            guard let frame = try? element.snapshot().frame else {
                let seen = placedTexts(in: app)
                if seen == lastSeen { lookingFurtherDown.toggle() }
                lastSeen = seen
                drag(app, contentUp: lookingFurtherDown)
                continue
            }
            if frame.minY >= window.minY, frame.maxY <= window.maxY + 1, element.isHittable { return true }
            drag(app, contentUp: frame.minY >= window.minY)
        }
        return onScreen(element, in: app)
    }

    private static func placedTexts(in app: XCUIApplication) -> [String] {
        (try? nodes(of: .staticText, in: app).map { "\($0.label) \($0.frame)" }) ?? []
    }

    static func scrollUntilBottomOnScreen(_ element: XCUIElement, in app: XCUIApplication, swipes: Int = 10) -> Bool {
        let window = app.windows.firstMatch.frame
        for _ in 0..<(swipes * 3) {
            if let frame = try? element.snapshot().frame, frame.maxY > window.minY, frame.maxY <= window.maxY + 1 { return true }
            drag(app, contentUp: true)
        }
        return false
    }

    static func scrollBackUntilOnScreen(_ element: XCUIElement, in app: XCUIApplication, swipes: Int = 10) -> Bool {
        for _ in 0..<(swipes * 3) {
            if onScreen(element, in: app) { return true }
            drag(app, contentUp: false)
        }
        return onScreen(element, in: app)
    }

    static func blankSide(of transcript: XCUIElement, atHeight height: CGFloat) -> XCUICoordinate {
        transcript.coordinate(withNormalizedOffset: CGVector(dx: 1, dy: height)).withOffset(CGVector(dx: -8, dy: 0))
    }

    static let longStride: CGFloat = 0.75
    static let chatStride: CGFloat = 0.4
    private static let pageSide: CGFloat = 0.98

    static func drag(_ app: XCUIApplication, contentUp: Bool, fromSide: Bool = false, share stride: CGFloat = chatStride) {
        let transcript = app.collectionViews["chat.transcript"].firstMatch
        let chatIsOnTop = transcript.exists && transcript.isHittable
        func point(_ height: CGFloat) -> XCUICoordinate {
            chatIsOnTop ? blankSide(of: transcript, atHeight: height) : app.coordinate(withNormalizedOffset: CGVector(dx: fromSide ? pageSide : 0.5, dy: height))
        }
        let start = point(contentUp ? 0.5 + stride / 2 : 0.5 - stride / 2)
        let end = point(contentUp ? 0.5 - stride / 2 : 0.5 + stride / 2)
        start.press(forDuration: 0.05, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.3)
    }

    static func dragAlmostAScreen(_ app: XCUIApplication, within clear: CGRect, contentUp: Bool, fromSide: Bool = false, share stride: CGFloat = longStride) {
        func point(_ share: CGFloat) -> XCUICoordinate {
            app.windows.firstMatch.coordinate(withNormalizedOffset: .zero)
                .withOffset(CGVector(dx: fromSide ? clear.minX + clear.width * pageSide : clear.midX, dy: clear.minY + clear.height * share))
        }
        point(contentUp ? 0.1 + stride : 0.1)
            .press(forDuration: 0.05, thenDragTo: point(contentUp ? 0.1 : 0.1 + stride), withVelocity: .fast, thenHoldForDuration: 0.3)
    }

    static func swipeBackFromTheLeftEdge(_ app: XCUIApplication) {
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0.5))
        let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.75, dy: 0.5))
        start.press(forDuration: 0.1, thenDragTo: end, withVelocity: .default, thenHoldForDuration: 0.1)
    }

    static func openEveryRow(in page: XCUIElement, of app: XCUIApplication, named name: String, atLeast minimum: Int, leavingAlone kept: Set<String> = []) throws {
        let rows = try rowLabels(in: page, of: app).filter { !kept.contains($0) }
        XCTAssertGreaterThanOrEqual(rows.count, minimum, "found only these rows on \(name): \(rows)")
        for label in rows {
            let row = page.buttons[label].firstMatch
            guard scrollUntilOnScreen(row, in: app) else {
                XCTFail("\(label): could not scroll to the row on \(name)")
                continue
            }
            let title = barTitle(app)
            row.tap()
            guard waitUntil(timeout: 5, { !showing(row, under: title, in: app) }) else {
                XCTFail("\(label): tapping the row on \(name) opened nothing")
                continue
            }
            var way = "edge swipe"
            swipeBackFromTheLeftEdge(app)
            if !waitUntil(timeout: 3, { showing(row, under: title, in: app) }) {
                let back = app.navigationBars.firstMatch.buttons.firstMatch
                if back.exists, back.isHittable {
                    way = "back button \(back.label)"
                    back.tap()
                }
            }
            if !waitUntil(timeout: 3, { showing(row, under: title, in: app) }) {
                way = "swipe down"
                app.swipeDown(velocity: .fast)
            }
            XCTAssertTrue(waitUntil(timeout: 5) { showing(row, under: title, in: app) }, "\(label): a swipe from the left edge, the back button and a swipe down all failed to go back to \(name)")
            print("UI_ROW_OPENED \(label) back=\(way)")
        }
    }

    static func rowLabels(in page: XCUIElement, of app: XCUIApplication) throws -> [String] {
        var labels: [String] = []
        for _ in 0..<6 {
            for node in try nodes(of: .button, in: page) where !labels.contains(node.label) {
                labels.append(node.label)
            }
            page.swipeUp()
        }
        for _ in 0..<6 { page.swipeDown() }
        return labels
    }

    static func nodes(of type: XCUIElement.ElementType, in element: XCUIElement) throws -> [(label: String, frame: CGRect)] {
        var found: [(label: String, frame: CGRect)] = []
        func walk(_ node: XCUIElementSnapshot) {
            if node.elementType == type, !node.label.isEmpty { found.append((node.label, node.frame)) }
            for child in node.children { walk(child) }
        }
        walk(try element.snapshot())
        return found
    }
}

enum SourceText {
    static let appleRoot = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent()
        .deletingLastPathComponent()
        .deletingLastPathComponent()

    static func zh(_ module: String, _ key: String) -> String {
        let url = appleRoot.appendingPathComponent("Sources/\(module)/Resources/zh-Hans.lproj/Localizable.strings")
        guard let text = table(module)[key] else {
            XCTFail("\(key) is not in \(url.path)")
            return key
        }
        return text
    }

    static func zh(_ module: String, keysStartingWith prefix: String) -> [String] {
        table(module).filter { $0.key.hasPrefix(prefix) }.map(\.value).sorted()
    }

    private static func table(_ module: String) -> [String: String] {
        let url = appleRoot.appendingPathComponent("Sources/\(module)/Resources/zh-Hans.lproj/Localizable.strings")
        return NSDictionary(contentsOf: url) as? [String: String] ?? [:]
    }

    static func newestChanges() throws -> (headings: [String], note: String) {
        let folder = appleRoot.appendingPathComponent("Sources/HimawariManage/Changes")
        let names = try FileManager.default.contentsOfDirectory(atPath: folder.path).filter { $0.hasSuffix(".txt") }.sorted()
        let written = try names.compactMap { name -> (day: String, note: String)? in
            let note = try String(contentsOf: folder.appendingPathComponent(name), encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines)
            return note == "无" ? nil : (String(name.prefix(10)), note)
        }
        let newest = try XCTUnwrap(written.last?.day, "no change note in \(folder.path)")
        let first = try XCTUnwrap(written.first { $0.day == newest })
        let date = newest.split(separator: "-").compactMap { Int($0) }
        let monthAndDay = "\(date[1])月\(date[2])日"
        return (["今天", "昨天", "明天", monthAndDay, "\(date[0])年\(monthAndDay)"], first.note)
    }

    static func cases(of name: String, in file: String) throws -> [String] {
        let source = try String(contentsOf: appleRoot.appendingPathComponent(file), encoding: .utf8)
        guard let start = source.range(of: "enum \(name): String") else {
            XCTFail("no enum \(name) in \(file)")
            return []
        }
        let body = source[start.upperBound...].prefix { $0 != "}" }
        let pattern = try NSRegularExpression(pattern: #"case [a-zA-Z]+ = "([^"]+)""#)
        let text = String(body)
        return pattern.matches(in: text, range: NSRange(text.startIndex..., in: text)).compactMap { match in
            Range(match.range(at: 1), in: text).map { String(text[$0]) }
        }
    }
}
