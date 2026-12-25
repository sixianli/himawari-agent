extension Array where Element: Equatable {
    public mutating func leave(_ page: Element) {
        if last == page { removeLast() }
    }

    public mutating func replace(_ page: Element, with next: Element) {
        guard last == page else { return }
        self[endIndex - 1] = next
    }
}
