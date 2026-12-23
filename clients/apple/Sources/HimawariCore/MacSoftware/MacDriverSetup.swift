#if os(macOS) || os(Linux)
import Foundation

public struct MacDriverSetup: Sendable, Equatable {
    public static let embeddedPath = "Contents/Helpers/cua-driver"
    public static let arguments = ["mcp", "--direct", "--embedded", "--legacy-mcp"]
    static let inheritedVariables = ["HOME", "USER", "LOGNAME", "TMPDIR", "LANG", "__CF_USER_TEXT_ENCODING"]

    public let executable: URL
    public let hostBundleId: String
    public let apps: [String]
    public let tools: [String]
    public let minutes: Int

    public init(executable: URL, hostBundleId: String, apps: [String], tools: [String], minutes: Int) {
        self.executable = executable
        self.hostBundleId = hostBundleId
        self.apps = apps
        self.tools = tools
        self.minutes = minutes
    }

    public var manifest: JSONObject {
        let limit = DeviceActionValue.string("\(minutes)m")
        return [
            "version": .number(3),
            "expires_after": limit,
            "idle_timeout": limit,
            "allow": .object(["tools": .array(tools.map { .string($0) })]),
            "resources": .object([
                "apps": .array(apps.map { .object(["bundle_id": .string($0), "launch": .bool(true), "windows": .string("all")]) }),
                "desktop": .object(["display": .bool(false)]),
            ]),
        ]
    }

    public func environment(manifestFile: URL, inheriting current: [String: String]) -> [String: String] {
        var environment = current.filter { Self.inheritedVariables.contains($0.key) }
        environment["PATH"] = "/usr/bin:/bin:/usr/sbin:/sbin"
        environment["CUA_DRIVER_EMBEDDED"] = "1"
        environment["CUA_DRIVER_HOST_BUNDLE_ID"] = hostBundleId
        environment["CUA_DRIVER_RS_TELEMETRY_ENABLED"] = "0"
        environment["CUA_DRIVER_RS_UPDATE_CHECK"] = "0"
        environment["CUA_DRIVER_PERMISSION_MODE"] = "bounded"
        environment["CUA_DRIVER_CAPABILITY_MANIFEST_FILE"] = manifestFile.path
        environment["CUA_DRIVER_CAPABILITY_MANIFEST_APPROVED"] = "1"
        return environment
    }
}
#endif
