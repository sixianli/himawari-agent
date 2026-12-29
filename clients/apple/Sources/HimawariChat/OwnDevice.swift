enum OwnDevice {
    static func text(_ key: String) -> String {
        #if os(macOS)
        L.text("\(key).mac")
        #else
        L.text(key)
        #endif
    }
}
