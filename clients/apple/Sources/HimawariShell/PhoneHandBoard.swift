#if os(iOS)
@preconcurrency import CoreBluetooth
import Foundation
import HimawariCore
import UIKit

@MainActor
final class PhoneHandBoard: NSObject, PhoneHand {
    private static let name = "Himawari Hand"
    private static let restingName = "Himawari Hand Rest"
    private static let service = CBUUID(string: "4c1f0001-6d2a-4b53-9f0e-5a1c7e3b9d10")
    private static let orders = CBUUID(string: "4c1f0002-6d2a-4b53-9f0e-5a1c7e3b9d10")
    private static let replies = CBUUID(string: "4c1f0003-6d2a-4b53-9f0e-5a1c7e3b9d10")
    private static let restingService = CBUUID(string: "4c1f0011-6d2a-4b53-9f0e-5a1c7e3b9d10")
    private static let wake = CBUUID(string: "4c1f0012-6d2a-4b53-9f0e-5a1c7e3b9d10")
    private static let pointer = CBUUID(string: "1812")
    private static let findsWithin: Duration = .seconds(40)
    private static let looksEvery: Duration = .seconds(1)
    private static let repliesWithin: TimeInterval = 5
    private static let pairsWithin: TimeInterval = 40
    private static let staysAwakeEvery: Duration = .seconds(20)
    private static let wakesAgainAfter: TimeInterval = 8
    private static let firstNumberFrom: TimeInterval = 1_767_225_600

    var gone: (@MainActor () -> Void)?
    private(set) var version: String?
    private(set) var trouble: PhoneHandTrouble?
    private var central: CBCentralManager?
    private var board: CBPeripheral?
    private var sleeper: CBPeripheral?
    private var wokenAt = Date.distantPast
    private var orderPlace: CBCharacteristic?
    private var ready: CheckedContinuation<Void, any Error>?
    private var waiting: [Int: CheckedContinuation<[Substring], Never>] = [:]
    private var lastNumber = Int(Date().timeIntervalSince1970 - firstNumberFrom)
    private var tasks: [Task<Void, Never>] = []

    func connect() async throws {
        tasks = [Task { [weak self] in
            try? await Task.sleep(for: Self.findsWithin)
            if !Task.isCancelled, let self { fail(trouble ?? PhoneHandTrouble(board == nil ? .notFound : .noReply)) }
        }, Task { [weak self] in
            while !Task.isCancelled {
                self?.takeIfConnected()
                try? await Task.sleep(for: Self.looksEvery)
            }
        }]
        defer { stopTasks() }
        try await withCheckedThrowingContinuation { continuation in
            ready = continuation
            central = CBCentralManager(delegate: self, queue: .main)
        }
        let answer = await send("ping", within: Self.pairsWithin)
        guard let said = answer.first else { throw trouble ?? PhoneHandTrouble(.noReply) }
        guard said == "ok" else { throw PhoneHandTrouble(.oldProgram) }
        trouble = nil
        version = answer.dropFirst().joined(separator: " ")
        stopTasks()
        tasks = [Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: Self.staysAwakeEvery)
                guard !Task.isCancelled, let self else { return }
                if waiting.isEmpty { _ = await send("ping", within: Self.repliesWithin) }
            }
        }]
    }

    func carryOut(_ order: HandOrder) async -> HandReply {
        let extra: TimeInterval = switch order {
        case let .hold(_, seconds), let .swipe(_, _, seconds): seconds
        default: 0
        }
        switch await send(order.words, within: Self.repliesWithin + extra).first {
        case "ok": return .done
        case "failed": return .failed
        case "refused": return .refused
        default:
            trouble = trouble ?? PhoneHandTrouble(.noReply)
            return .silent
        }
    }

    func letGo() async { write("stop") }

    func leave() {
        gone = nil
        stopTasks()
        fail(PhoneHandTrouble(.leftWhileConnecting))
        silence()
        write("rest")
        central?.stopScan()
        for one in [board, sleeper] {
            if let one, one.state != .disconnected { central?.cancelPeripheralConnection(one) }
        }
        board = nil
        sleeper = nil
        orderPlace = nil
        central = nil
    }

    private func stopTasks() {
        for task in tasks { task.cancel() }
        tasks = []
    }

    @discardableResult
    private func write(_ words: String) -> Int? {
        guard let board, let orderPlace, board.state == .connected else { return nil }
        lastNumber += 1
        board.writeValue(Data("\(lastNumber) \(words)".utf8), for: orderPlace, type: .withResponse)
        return lastNumber
    }

    private func send(_ words: String, within limit: TimeInterval) async -> [Substring] {
        guard let number = write(words) else { return [] }
        let late = Task { [weak self] in
            try? await Task.sleep(for: .seconds(limit))
            if !Task.isCancelled { self?.finish(number, with: []) }
        }
        defer { late.cancel() }
        return await withCheckedContinuation { waiting[number] = $0 }
    }

    private func finish(_ number: Int, with answer: [Substring]) {
        waiting.removeValue(forKey: number)?.resume(returning: answer)
    }

    private func silence() {
        for number in Array(waiting.keys) { finish(number, with: []) }
    }

    private func fail(_ trouble: PhoneHandTrouble) {
        ready?.resume(throwing: trouble)
        ready = nil
    }

    private func takeIfConnected() {
        guard let central, central.state == .poweredOn, board == nil else { return }
        let known = central.retrieveConnectedPeripherals(withServices: [Self.service, Self.pointer])
        if let paired = known.first(where: { $0.name == Self.name }) { take(paired) }
    }

    private func look(with central: CBCentralManager) {
        let away = UIApplication.shared.applicationState == .background
        central.scanForPeripherals(
            withServices: away ? [Self.restingService, Self.pointer] : nil,
            options: [CBCentralManagerScanOptionAllowDuplicatesKey: true]
        )
    }

    private func take(_ found: CBPeripheral) {
        guard board == nil else { return }
        central?.stopScan()
        board = found
        found.delegate = self
        central?.connect(found)
    }

    private func wake(_ found: CBPeripheral) {
        guard sleeper == nil, Date().timeIntervalSince(wokenAt) > Self.wakesAgainAfter else { return }
        sleeper = found
        found.delegate = self
        central?.connect(found)
    }
}

extension PhoneHandBoard: @preconcurrency CBCentralManagerDelegate {
    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        switch central.state {
        case .poweredOn:
            takeIfConnected()
            if board == nil {
                look(with: central)
            }
        case .poweredOff: fail(PhoneHandTrouble(.bluetoothOff))
        case .unauthorized: fail(PhoneHandTrouble(.bluetoothNotAllowed))
        case .unsupported: fail(PhoneHandTrouble(.notFound))
        default: break
        }
    }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral, advertisementData: [String: Any], rssi RSSI: NSNumber) {
        let called = advertisementData[CBAdvertisementDataLocalNameKey] as? String ?? peripheral.name
        let offers = advertisementData[CBAdvertisementDataServiceUUIDsKey] as? [CBUUID] ?? []
        if called == Self.restingName || offers.contains(Self.restingService) { wake(peripheral) } else if called == Self.name { take(peripheral) }
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        peripheral.discoverServices([peripheral === sleeper ? Self.restingService : Self.service])
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: (any Error)?) {
        lost(peripheral, error)
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: (any Error)?) {
        lost(peripheral, error)
    }

    private func lost(_ peripheral: CBPeripheral, _ error: (any Error)?) {
        if peripheral === sleeper {
            sleeper = nil
        } else if peripheral === board {
            if trouble?.problem != .notPaired { trouble = PhoneHandTrouble(error, otherwise: .dropped) }
            board = nil
            orderPlace = nil
            silence()
            if ready == nil {
                gone?()
            } else {
                if let central { look(with: central) }
            }
        }
    }
}

extension PhoneHandBoard: @preconcurrency CBPeripheralDelegate {
    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: (any Error)?) {
        let resting = peripheral === sleeper
        guard let service = peripheral.services?.first(where: { $0.uuid == (resting ? Self.restingService : Self.service) }) else {
            if resting { central?.cancelPeripheralConnection(peripheral) } else { fail(PhoneHandTrouble(error, otherwise: .noCommands)) }
            return
        }
        peripheral.discoverCharacteristics(resting ? [Self.wake] : [Self.orders, Self.replies], for: service)
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: (any Error)?) {
        let places = service.characteristics ?? []
        if peripheral === sleeper {
            guard let place = places.first(where: { $0.uuid == Self.wake }) else {
                central?.cancelPeripheralConnection(peripheral)
                return
            }
            wokenAt = Date()
            peripheral.writeValue(Data("wake".utf8), for: place, type: .withResponse)
            return
        }
        guard let place = places.first(where: { $0.uuid == Self.orders }), let answers = places.first(where: { $0.uuid == Self.replies }) else {
            fail(PhoneHandTrouble(error, otherwise: .noCommands))
            return
        }
        orderPlace = place
        peripheral.setNotifyValue(true, for: answers)
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: (any Error)?) {
        guard error == nil else { return fail(PhoneHandTrouble(error, otherwise: .noCommands)) }
        ready?.resume()
        ready = nil
    }

    func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic, error: (any Error)?) {
        guard let error, peripheral === board else { return }
        trouble = PhoneHandTrouble(error, otherwise: .noReply)
        silence()
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: (any Error)?) {
        guard let value = characteristic.value, let answer = String(data: value, encoding: .utf8) else { return }
        let parts = answer.split(separator: " ")
        guard parts.count >= 2, let number = Int(parts[0]) else { return }
        finish(number, with: Array(parts.dropFirst()))
    }
}
#endif
