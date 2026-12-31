import Foundation
import Observation

@MainActor
public final class ObservedByKey<Value> {
    private var slots: [String: Slot] = [:]
    private var times: [String: Int] = [:]
    var changed: (String) -> Void = { _ in }

    @MainActor
    @Observable
    final class Slot {
        var value: Value?
        var peeked: Value? { _value }

        init(_ value: Value? = nil) {
            self.value = value
        }
    }

    public internal(set) subscript(key: String) -> Value? {
        get { slot(key).value }
        set {
            slot(key).value = newValue
            times[key, default: 0] += 1
            changed(key)
        }
    }

    subscript(key: String, default fallback: @autoclosure () -> Value) -> Value {
        get { self[key] ?? fallback() }
        set { self[key] = newValue }
    }

    var all: [String: Value] { slots.compactMapValues(\.value) }

    var peekedAll: [String: Value] { slots.compactMapValues(\.peeked) }

    func peek(_ key: String) -> Value? { slots[key]?.peeked }

    func changes(of key: String) -> Int { times[key, default: 0] }

    func replace(with values: [String: Value]) {
        for key in slots.keys where values[key] == nil && slots[key]?.value != nil { self[key] = nil }
        for (key, value) in values { self[key] = value }
    }

    func update(_ change: (Value) -> Value) {
        for (key, value) in all { self[key] = change(value) }
    }

    private func slot(_ key: String) -> Slot {
        if let slot = slots[key] { return slot }
        let slot = Slot()
        slots[key] = slot
        return slot
    }
}

extension ObservedByKey where Value: Equatable {
    func merge(_ values: [String: Value]) {
        for (key, value) in values where self[key] != value { self[key] = value }
    }

    func tell(_ value: Value?, for key: String) {
        if peek(key) != value { self[key] = value }
    }
}
