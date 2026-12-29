#if os(macOS)
import Darwin
import Foundation

struct MacSoftwareTrialReport: Codable {
    struct Grants: Codable {
        var givesOneAppAtATime = false
        var control: [String: Bool] = [:]
        var keyEvents = false
        var pictures = false
    }

    struct Step: Codable {
        let app: String
        let name: String
        let passed: Bool
        let milliseconds: Int
        let path: String?
        let effect: String?
        let note: String
        let keysPressedSoFar: Int
        let keysArrivedSoFar: Int
    }

    struct FocusLoss: Codable {
        let during: String
        let wentTo: String
    }

    struct LostKey: Codable {
        let number: Int
        let during: String
        let milliseconds: Int
    }

    struct Typing: Codable {
        var pressedOnKeyboard = 0
        var sentByTheTrial = 0
        var arrivedInOurWindow = 0
        var repeats = 0
        var pressedDuringMenus = 0
        var focusLosses: [FocusLoss] = []
        var lost: [LostKey] = []
        var window: [String] = []
    }

    struct Memory: Codable {
        var highestSeenBytes: UInt64 = 0
        var peakBytes: UInt64 = 0
        var goneAfterStop = false
    }

    var macOS = ProcessInfo.processInfo.operatingSystemVersionString
    var memoryOfThisMac = ProcessInfo.processInfo.physicalMemory
    var grants = Grants()
    var steps: [Step] = []
    var typing = Typing()
    var savesPressedAgain = 0
    var pointerMovedWithoutTheMouse = false
    var memory = Memory()
    var elements: [String: [String]] = [:]
    var guardedApps: [String] = []
    var problem: String?

    func write(to file: URL) throws {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        try encoder.encode(self).write(to: file, options: .atomic)
    }
}

enum ProcessMemory {
    static func footprint(of pid: Int32) -> (now: UInt64, peak: UInt64)? {
        var usage = rusage_info_v4()
        let status = withUnsafeMutablePointer(to: &usage) { pointer in
            pointer.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) { proc_pid_rusage(pid, RUSAGE_INFO_V4, $0) }
        }
        return status == 0 ? (usage.ri_phys_footprint, usage.ri_lifetime_max_phys_footprint) : nil
    }
}
#endif
