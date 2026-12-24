#if os(macOS)
import AppKit
@testable import HimawariChat
import ObjectiveC

@MainActor
enum AppKitException {
    private typealias Crash = @convention(c) (AnyObject, Selector, NSException) -> Void
    private static var telling = false

    static func tell(_ text: String) {
        FileHandle.standardError.write(Data("UNIT_TEST_DETAIL \(text)\n".utf8))
    }

    static func tellBeforeCrashing() {
        guard !telling else { return }
        telling = true
        let name = NSSelectorFromString("_crashOnException:")
        guard let method = class_getClassMethod(NSApplication.self, name) else {
            tell("AppKit no longer has _crashOnException:, its exceptions go unnamed")
            return
        }
        let crash = unsafeBitCast(method_getImplementation(method), to: Crash.self)
        let told: @convention(block) (AnyObject, NSException) -> Void = { application, exception in
            let words = ["AppKit exception \(exception.name.rawValue): \(exception.reason ?? "no reason")"] + TranscriptProbe.readings.map { "scroll \($0)" } + exception.callStackSymbols.prefix(20)
            FileHandle.standardError.write(Data(words.map { "UNIT_TEST_DETAIL \($0)\n" }.joined().utf8))
            crash(application, name, exception)
        }
        method_setImplementation(method, imp_implementationWithBlock(told))
    }
}
#endif
