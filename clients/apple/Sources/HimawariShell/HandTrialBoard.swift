#if os(iOS) && canImport(ScreenCaptureKit)
@preconcurrency import CoreBluetooth
import Foundation
import HimawariCore

struct HandTrialProblem: Error {
    let words: String
}

@MainActor
final class HandTrialBoard: NSObject {
    private static let name = "Himawari Hand"
    private static let service = CBUUID(string: "4c1f0001-6d2a-4b53-9f0e-5a1c7e3b9d10")
    private static let commands = CBUUID(string: "4c1f0002-6d2a-4b53-9f0e-5a1c7e3b9d10")
    private static let replies = CBUUID(string: "4c1f0003-6d2a-4b53-9f0e-5a1c7e3b9d10")
    private static let mouse = CBUUID(string: "1812")
    private static let connectLimit: Duration = .seconds(40)
    private static let quickLimit: Duration = .seconds(5)
    private static let walkLimit: Duration = .seconds(30)
    private static let gap = 25

    private var central: CBCentralManager?
    private var board: CBPeripheral?
    private var commandPlace: CBCharacteristic?
    private var ready: CheckedContinuation<Void, any Error>?
    private var waiting: [Int: CheckedContinuation<Void, any Error>] = [:]
    private var lastNumber = 0

    func connect() async throws {
        let limit = Task { [weak self] in
            try await Task.sleep(for: Self.connectLimit)
            self?.failConnecting("40 秒内没连上板子。看看板子有没有通电，蓝牙里连上“Himawari Hand”没有")
        }
        defer { limit.cancel() }
        try await withCheckedThrowingContinuation { continuation in
            ready = continuation
            central = CBCentralManager(delegate: self, queue: .main)
        }
        try await send("ping", within: Self.connectLimit)
    }

    func home() async throws { try await send("move 4000 -4000", within: Self.quickLimit) }

    func walk(_ walk: HandTrialWalk, step: Int) async throws {
        try await send("walk \(-walk.left) \(walk.down) \(step) \(Self.gap)", within: Self.walkLimit)
    }

    func click() async throws { try await send("click", within: Self.quickLimit) }

    func paste() async throws { try await send("paste", within: Self.quickLimit) }

    func leave() {
        failConnecting("停了")
        failWaiting("停了")
        if let board {
            if let commandPlace, board.state == .connected { board.writeValue(Data("0 stop".utf8), for: commandPlace, type: .withResponse) }
            central?.cancelPeripheralConnection(board)
        }
        central?.stopScan()
        board = nil
        commandPlace = nil
        central = nil
    }

    private func send(_ words: String, within limit: Duration) async throws {
        guard let board, let commandPlace, board.state == .connected else { throw HandTrialProblem(words: "板子断开了") }
        lastNumber += 1
        let number = lastNumber
        let late = Task { [weak self] in
            try await Task.sleep(for: limit)
            self?.finish(number, with: .failure(HandTrialProblem(words: "板子没有回话（\(words)）")))
        }
        defer { late.cancel() }
        try await withCheckedThrowingContinuation { continuation in
            waiting[number] = continuation
            board.writeValue(Data("\(number) \(words)".utf8), for: commandPlace, type: .withResponse)
        }
    }

    private func finish(_ number: Int, with result: Result<Void, any Error>) {
        waiting.removeValue(forKey: number)?.resume(with: result)
    }

    private func failWaiting(_ words: String) {
        let left = waiting
        waiting = [:]
        for continuation in left.values { continuation.resume(throwing: HandTrialProblem(words: words)) }
    }

    private func failConnecting(_ words: String) {
        ready?.resume(throwing: HandTrialProblem(words: words))
        ready = nil
    }

    private func take(_ found: CBPeripheral) {
        guard board == nil else { return }
        central?.stopScan()
        board = found
        found.delegate = self
        central?.connect(found)
    }
}

extension HandTrialBoard: @preconcurrency CBCentralManagerDelegate {
    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        switch central.state {
        case .poweredOn:
            let known = central.retrieveConnectedPeripherals(withServices: [Self.service, Self.mouse])
            if let paired = known.first(where: { $0.name == Self.name }) {
                take(paired)
            } else {
                central.scanForPeripherals(withServices: nil)
            }
        case .poweredOff:
            failConnecting("手机的蓝牙没开")
        case .unauthorized:
            failConnecting("没有允许 Himawari 用蓝牙，到“设置”里的 Himawari 打开")
        case .unsupported:
            failConnecting("这台设备不能用蓝牙")
        default:
            break
        }
    }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral, advertisementData: [String: Any], rssi RSSI: NSNumber) {
        let advertised = advertisementData[CBAdvertisementDataLocalNameKey] as? String
        if advertised == Self.name || peripheral.name == Self.name { take(peripheral) }
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        peripheral.discoverServices([Self.service])
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: (any Error)?) {
        failConnecting("连不上板子：\(error?.localizedDescription ?? "没说原因")")
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: (any Error)?) {
        failConnecting("板子断开了")
        failWaiting("板子断开了")
    }
}

extension HandTrialBoard: @preconcurrency CBPeripheralDelegate {
    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: (any Error)?) {
        guard let service = peripheral.services?.first(where: { $0.uuid == Self.service }) else {
            failConnecting("板子上没有找到指令入口，可能刷的是旧程序")
            return
        }
        peripheral.discoverCharacteristics([Self.commands, Self.replies], for: service)
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: (any Error)?) {
        commandPlace = service.characteristics?.first { $0.uuid == Self.commands }
        guard commandPlace != nil, let answers = service.characteristics?.first(where: { $0.uuid == Self.replies }) else {
            failConnecting("板子上的指令入口不完整，可能刷的是旧程序")
            return
        }
        peripheral.setNotifyValue(true, for: answers)
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: (any Error)?) {
        if let error {
            failConnecting("板子不肯回话：\(error.localizedDescription)")
        } else {
            ready?.resume()
            ready = nil
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic, error: (any Error)?) {
        if let error { failWaiting("指令没送到板子：\(error.localizedDescription)") }
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: (any Error)?) {
        guard let value = characteristic.value, let answer = String(data: value, encoding: .utf8) else { return }
        let parts = answer.split(separator: " ")
        guard parts.count == 2, let number = Int(parts[0]) else { return }
        finish(number, with: parts[1] == "ok" ? .success(()) : .failure(HandTrialProblem(words: "板子说这一步没做成")))
    }
}
#endif
