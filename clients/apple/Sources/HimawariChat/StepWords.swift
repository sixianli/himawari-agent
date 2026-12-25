import HimawariCore

extension ProcessStep {
    var said: String {
        guard isOnOwnerMac, !title.isEmpty else { return title }
        return titleOnOwnerMac ?? L.format("process.onOwnerMac", title)
    }
}

extension String {
    var placeOnOneLine: String {
        let dot = " · "
        let place = L.format("process.onOwnerMac", "")
        guard place.hasPrefix(dot), hasSuffix(place) else { return self }
        return "\(dropLast(place.count)) ·\u{00A0}\(place.dropFirst(dot.count).keptOnOneLine)"
    }
}

extension StringProtocol {
    var keptOnOneLine: String {
        map { $0 == " " ? "\u{00A0}" : $0.isASCII ? String($0) : "\u{2060}\($0)" }.joined()
    }
}
