#if canImport(Accelerate)
import Accelerate
#endif
import Foundation

public enum NameNetError: Error, Equatable {
    case unreadable
}

public struct NameNet: Sendable {
    static let stride = 3
    static let agreesOver = 4
    static let beforeAnything: Float = -4

    struct Layer: Sendable {
        let dilation: Int
        let across: [Float]
        let mix: [Float]
        let bias: [Float]
    }

    let channels: Int
    let reach: Int
    let firstReach: Int
    let first: [Float]
    let firstBias: [Float]
    let layers: [Layer]
    let last: [Float]
    let lastBias: Float

    public init(_ data: Data) throws {
        var words = Words(data)
        guard try words.whole() == 0x324E_4D48 else { throw NameNetError.unreadable }
        channels = try words.whole()
        firstReach = try words.whole()
        reach = try words.whole()
        let count = try words.whole()
        guard (1 ... 1_024).contains(channels), (1 ... 64).contains(firstReach),
              (1 ... 64).contains(reach), (1 ... 64).contains(count)
        else { throw NameNetError.unreadable }
        let dilations = try (0 ..< count).map { _ in try words.whole() }
        first = try words.numbers(channels * NameFeatures.bands * firstReach)
        firstBias = try words.numbers(channels)
        var layers: [Layer] = []
        for dilation in dilations {
            guard (1 ... 64).contains(dilation) else { throw NameNetError.unreadable }
            layers.append(
                Layer(
                    dilation: dilation,
                    across: try words.numbers(channels * reach),
                    mix: try words.numbers(channels * channels),
                    bias: try words.numbers(channels)
                )
            )
        }
        self.layers = layers
        last = try words.numbers(channels)
        lastBias = try words.numbers(1)[0]
        guard words.isOver else { throw NameNetError.unreadable }
    }

    public var remembersFrames: Int {
        firstReach + Self.stride * (Self.agreesOver - 1 + layers.reduce(0) { $0 + $1.dilation * (reach - 1) })
    }

    private struct Words {
        private let data: Data
        private var at: Int

        init(_ data: Data) {
            self.data = data
            at = data.startIndex
        }

        var isOver: Bool { at == data.endIndex }

        private mutating func bits(_ bytes: Int) throws -> UInt32 {
            guard data.endIndex - at >= bytes else { throw NameNetError.unreadable }
            defer { at += bytes }
            return (0 ..< bytes).reduce(UInt32(0)) { $0 | UInt32(data[at + $1]) << UInt32(8 * $1) }
        }

        private static func number(half: UInt32) -> Float {
            let size = Int(half >> 10 & 31)
            let rest = Float(half & 1_023) / 1_024
            let value = size == 0 ? Float(sign: .plus, exponent: -14, significand: rest) : Float(sign: .plus, exponent: size - 15, significand: 1 + rest)
            return half >> 15 == 1 ? -value : value
        }

        mutating func whole() throws -> Int { Int(try bits(4)) }

        mutating func numbers(_ count: Int) throws -> [Float] {
            try (0 ..< count).map { _ in Self.number(half: try bits(2)) }
        }
    }
}

public struct NameListening: Sendable {
    private let net: NameNet
    private var heard: [[Float]] = []
    private var pasts: [[Float]]
    private var places: [Int]
    private var frames = 0
    private var scores = [Float](repeating: NameNet.beforeAnything, count: NameNet.agreesOver)

    public init(_ net: NameNet) {
        self.net = net
        pasts = net.layers.map {
            [Float](repeating: 0, count: net.channels * (($0.reachBack(net.reach)) + 1))
        }
        places = net.layers.map { _ in 0 }
    }

    public mutating func hear(_ frame: [Float]) -> Float? {
        heard.append(frame)
        if heard.count > net.firstReach { heard.removeFirst() }
        defer { frames += 1 }
        guard frames % NameNet.stride == 0 else { return nil }
        var now = firstLayer()
        for index in net.layers.indices { pass(&now, through: index) }
        scores.removeFirst()
        scores.append(zip(now, net.last).reduce(net.lastBias) { $0 + $1.0 * $1.1 })
        return scores.reduce(0, +) / Float(scores.count)
    }

    private func firstLayer() -> [Float] {
        let missing = net.firstReach - heard.count
        return (0 ..< net.channels).map { channel in
            var sum = net.firstBias[channel]
            for (index, frame) in heard.enumerated() {
                let weights = (channel * net.firstReach + missing + index) * NameFeatures.bands
                sum += Self.product(net.first, weights, frame, 0, frame.count)
            }
            return max(0, sum)
        }
    }

    private mutating func pass(_ now: inout [Float], through index: Int) {
        let layer = net.layers[index]
        let channels = net.channels
        let length = layer.reachBack(net.reach) + 1
        let place = places[index]
        for channel in 0 ..< channels { pasts[index][place * channels + channel] = now[channel] }
        var gathered = [Float](repeating: 0, count: channels)
        for step in 0 ..< net.reach {
            let back = (net.reach - 1 - step) * layer.dilation
            let from = ((place - back + length) % length) * channels
            for channel in 0 ..< channels {
                gathered[channel] += layer.across[step * channels + channel] * pasts[index][from + channel]
            }
        }
        places[index] = (place + 1) % length
        for channel in 0 ..< channels {
            let mixed = Self.product(layer.mix, channel * channels, gathered, 0, channels)
            now[channel] = max(0, now[channel] + mixed + layer.bias[channel])
        }
    }

    private static func product(
        _ left: [Float], _ leftFrom: Int, _ right: [Float], _ rightFrom: Int, _ count: Int
    ) -> Float {
        left.withUnsafeBufferPointer { left in
            right.withUnsafeBufferPointer { right in
                #if canImport(Accelerate)
                var sum: Float = 0
                vDSP_dotpr(left.baseAddress! + leftFrom, 1, right.baseAddress! + rightFrom, 1, &sum, vDSP_Length(count))
                return sum
                #else
                var sums = SIMD8<Float>.zero
                var index = 0
                while index + 8 <= count {
                    var eight = SIMD8<Float>.zero
                    var other = SIMD8<Float>.zero
                    for lane in 0 ..< 8 {
                        eight[lane] = left[leftFrom + index + lane]
                        other[lane] = right[rightFrom + index + lane]
                    }
                    sums += eight * other
                    index += 8
                }
                var sum = sums.sum()
                while index < count {
                    sum += left[leftFrom + index] * right[rightFrom + index]
                    index += 1
                }
                return sum
                #endif
            }
        }
    }
}

extension NameNet.Layer {
    func reachBack(_ reach: Int) -> Int { dilation * (reach - 1) }
}
