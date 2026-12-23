#if os(iOS) && canImport(ScreenCaptureKit)
import Foundation
import HimawariCore
import Observation
import os
import UserNotifications
import Vision

@available(iOS 27.0, *)
@MainActor
@Observable
final class ScreenTrialModel {
    enum Phase: Equatable {
        case ready
        case choosing
        case recording
        case finished
    }

    private static let savedLedger = "screen-trial.ledger"
    private static let readThenRefused = "HTTP_GATEWAY_BODY_INVALID"
    private static let waitingLimit = 3
    private static let saveEvery = 5
    private static let bytesPerMegabyte = 1_048_576

    private(set) var phase: Phase = .ready
    private(set) var ledger: ScreenTrialLedger?
    private(set) var problem: String?

    @ObservationIgnored private let api: DeviceAPI
    @ObservationIgnored private var capture: ScreenTrialCapture?
    @ObservationIgnored private var listening: Task<Void, Never>?
    @ObservationIgnored private var ticking: Task<Void, Never>?
    @ObservationIgnored private var waiting = 0
    @ObservationIgnored private var reading = false

    init(api: DeviceAPI) {
        self.api = api
        guard
            let data = UserDefaults.standard.data(forKey: Self.savedLedger),
            var saved = try? JSONDecoder().decode(ScreenTrialLedger.self, from: data)
        else { return }
        saved.end(.neverClosed, at: Date())
        ledger = saved
        phase = .finished
    }

    func choose() async {
        guard phase == .ready || phase == .finished else { return }
        problem = nil
        phase = .choosing
        _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])
        let capture = ScreenTrialCapture()
        self.capture = capture
        listening = Task { [weak self] in
            for await event in capture.events { await self?.handle(event) }
        }
        capture.choose()
    }

    func stopByOwner() async {
        await finish(.stoppedByOwner, detail: nil)
    }

    private func handle(_ event: ScreenTrialEvent) async {
        switch event {
        case .started:
            ledger = ScreenTrialLedger(startedAt: Date())
            waiting = 0
            phase = .recording
            ticking = Task { [weak self] in await self?.tickEverySecond() }
        case .notChosen:
            await giveUp(nil)
        case let .couldNotStart(detail):
            await giveUp(detail)
        case let .stopped(byOwner, detail):
            Task { await self.finish(byOwner ? .stoppedByOwner : .stoppedBySystem, detail: detail) }
        }
    }

    private func giveUp(_ detail: String?) async {
        guard phase == .choosing else { return }
        problem = detail
        phase = ledger == nil ? .ready : .finished
        await release()
    }

    private func tickEverySecond() async {
        var count = 0
        while !Task.isCancelled, phase == .recording {
            ledger?.tick(at: Date(), freeMemory: Int(os_proc_available_memory()) / Self.bytesPerMegabyte)
            Task { await self.sendOne() }
            count += 1
            if count.isMultiple(of: Self.saveEvery) { save() }
            if ledger?.reachedGoal == true {
                Task { await self.finish(.finished, detail: nil) }
                return
            }
            try? await Task.sleep(for: .seconds(1))
        }
    }

    private func sendOne() async {
        guard let capture else { return }
        guard waiting < Self.waitingLimit else {
            ledger?.couldNotSend("前面的还没传完")
            return
        }
        waiting += 1
        defer { waiting -= 1 }
        let clock = ContinuousClock()
        let began = clock.now
        guard let picture = await Task.detached(operation: { capture.picture() }).value else { return }
        ledger?.sending(bytes: picture.jpeg.count, width: picture.width, height: picture.height, changed: picture.changed)
        let failure = await deliver(picture.jpeg)
        let took = Self.seconds(began.duration(to: clock.now))
        if let failure {
            ledger?.lost(failure)
        } else {
            ledger?.arrived(after: took)
        }
        guard phase == .recording, !reading, ledger?.readsNextPicture == true else { return }
        reading = true
        Task {
            let spent = await Self.readText(in: picture.jpeg)
            reading = false
            ledger?.read(in: spent)
        }
    }

    @concurrent private nonisolated static func readText(in jpeg: Data) async -> TimeInterval? {
        var request = RecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.recognitionLanguages = [Locale.Language(identifier: "zh-Hans"), Locale.Language(identifier: "en-US")]
        let clock = ContinuousClock()
        let began = clock.now
        guard (try? await request.perform(on: jpeg, orientation: nil)) != nil else { return nil }
        return seconds(began.duration(to: clock.now))
    }

    private nonisolated static func seconds(_ duration: Duration) -> TimeInterval {
        Double(duration.components.seconds) + Double(duration.components.attoseconds) / 1e18
    }

    private func deliver(_ jpeg: Data) async -> String? {
        do {
            _ = try await api.http.send(DeviceRequest(method: "POST", path: "attachments", body: jpeg, contentType: "image/jpeg", idleTimeout: 10))
            return "服务器的回答和预想的不一样"
        } catch let DeviceAPIError.server(status, code, _, _) {
            return status == 415 && code == Self.readThenRefused ? nil : "HTTP \(status) \(code ?? "")"
        } catch {
            let failure = error as NSError
            return "\(failure.domain) \(failure.code)"
        }
    }

    private func finish(_ ending: ScreenTrialLedger.Ending, detail: String?) async {
        guard phase == .recording else { return }
        phase = .finished
        ticking?.cancel()
        ledger?.end(ending, at: Date(), detail: detail)
        save()
        await release()
        for _ in 0..<20 where waiting > 0 { try? await Task.sleep(for: .milliseconds(500)) }
        save()
        await notify(ending)
    }

    private func release() async {
        await capture?.stop()
        capture = nil
        listening?.cancel()
        listening = nil
    }

    private func save() {
        guard let ledger, let data = try? JSONEncoder().encode(ledger) else { return }
        UserDefaults.standard.set(data, forKey: Self.savedLedger)
    }

    private func notify(_ ending: ScreenTrialLedger.Ending) async {
        guard ending != .stoppedByOwner else { return }
        let content = UNMutableNotificationContent()
        content.title = ending == .finished ? "录满 10 分钟，已经停了" : "录屏被系统停了"
        content.body = "回 Himawari 看结果，把结果页截图发到聊天里。"
        try? await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "screen-trial", content: content, trigger: nil))
    }
}
#endif
