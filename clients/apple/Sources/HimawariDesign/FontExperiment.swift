#if DEBUG
import Foundation

public enum FontExperiment {
    public static let variant = UserDefaults.standard.string(forKey: "HimawariFontExperiment") ?? ""
    public static let cachesCascade = variant == "cached"
    public static let plainFonts = variant == "plain" || variant == "mainlike"
    public static let ownerKeepsSystemType = variant == "owner" || variant == "mainlike"
    public static let skipsSetting = variant == "nosetting" || variant == "mainlike"
    private static let path = UserDefaults.standard.string(forKey: "HimawariFontExperimentLog")
    private static let lock = NSLock()
    nonisolated(unsafe) private static var file: FileHandle?

    public static func now() -> Double {
        ProcessInfo.processInfo.systemUptime
    }

    public static func log(_ text: String) {
        guard let path else { return }
        lock.withLock {
            if file == nil {
                FileManager.default.createFile(atPath: path, contents: nil)
                file = FileHandle(forWritingAtPath: path)
            }
            file?.write(Data(String(format: "%.4f %@\n", now(), text).utf8))
        }
    }
}
#endif
