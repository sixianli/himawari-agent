import HimawariCore

extension ProcessStep {
    var said: String {
        guard isOnOwnerMac, !title.isEmpty else { return title }
        return titleOnOwnerMac ?? L.format("process.onOwnerMac", title)
    }
}
