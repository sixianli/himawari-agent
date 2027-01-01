#if canImport(Vision)
import Dispatch
import Vision

public struct PictureLane: Sendable {
    public let queue: DispatchSerialQueue

    public init(_ name: String, qos: DispatchQoS = .userInitiated) {
        queue = DispatchSerialQueue(label: "himawari.\(name)", qos: qos)
    }

    public func run<Answer: Sendable>(_ work: @escaping @Sendable () throws -> Answer) async throws -> Answer {
        try await withCheckedThrowingContinuation { waiting in
            queue.async { waiting.resume(with: Result(catching: work)) }
        }
    }

    public func look(with handler: VNImageRequestHandler, for requests: [VNRequest]) throws {
        dispatchPrecondition(condition: .onQueue(queue))
        try handler.perform(requests)
    }
}
#endif
