import HimawariCore

extension ProcessStep {
    var said: String {
        guard isOnOwnerMac, !title.isEmpty else { return title }
        return titleOnOwnerMac ?? "\(title) ·\u{00A0}\(L.text("process.onOwnerMac").keptOnOneLine)"
    }
}

extension String {
    var keptOnOneLine: String {
        map { $0 == " " ? "\u{00A0}" : $0.isASCII ? String($0) : "\u{2060}\($0)" }.joined()
    }
}
