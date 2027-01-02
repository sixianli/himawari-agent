import Foundation
#if canImport(Accelerate)
import Accelerate
#endif

public struct EchoRemover: Sendable {
    public enum Problem: Error, Equatable {
        case weightsDoNotFit
    }

    public static let weights = Bundle.module.url(forResource: "EchoRemover", withExtension: "weights", subdirectory: "EchoModel")
    public static let rate = 16_000

    public static let hop = 128
    static let window = 512
    private static let bins = 257
    private static let units = 128

    private let transform = SpectrumTransform(size: EchoRemover.window)
    private let heardLook: Evening
    private let playedLook: Evening
    private let mask: Mask
    private let encode: Weights
    private let heardShape: Evening
    private let playedShape: Evening
    private let keep: Mask
    private let decode: Weights
    private var maskMemory = [Cell](repeating: Cell(units: EchoRemover.units), count: 2)
    private var keepMemory = [Cell](repeating: Cell(units: EchoRemover.units), count: 2)
    private var heard = [Float](repeating: 0, count: EchoRemover.window)
    private var played = [Float](repeating: 0, count: EchoRemover.window)
    private var coming = [Float](repeating: 0, count: EchoRemover.window)

    public init() throws {
        try self.init(weights: Self.weights.map { try Data(contentsOf: $0) } ?? Data())
    }

    public init(weights: Data) throws {
        var reader = WeightReader(weights)
        heardLook = try reader.evening(Self.bins)
        playedLook = try reader.evening(Self.bins)
        mask = try reader.mask(inputs: 2 * Self.bins, units: Self.units, outputs: Self.bins)
        encode = try reader.weights(rows: Self.window, columns: Self.window)
        heardShape = try reader.evening(Self.window)
        playedShape = try reader.evening(Self.window)
        keep = try reader.mask(inputs: 2 * Self.window, units: Self.units, outputs: Self.window)
        decode = try reader.weights(rows: Self.window, columns: Self.window)
        guard reader.isEmpty else { throw Problem.weightsDoNotFit }
    }

    public mutating func take(heard newHeard: [Float], played newPlayed: [Float]) -> [Float] {
        heard = Array(heard.dropFirst(Self.hop)) + newHeard
        played = Array(played.dropFirst(Self.hop)) + newPlayed
        var spectrum = transform.forward(heard)
        let share = mask.of(heardLook.logPower(spectrum) + playedLook.logPower(transform.forward(played)), memory: &maskMemory)
        for bin in 0 ..< Self.bins {
            spectrum.real[bin] *= share[bin]
            spectrum.imaginary[bin] *= share[bin]
        }
        let shape = encode.times(transform.backward(spectrum))
        let kept = keep.of(heardShape.even(shape) + playedShape.even(encode.times(played)), memory: &keepMemory)
        let sound = decode.times(zip(shape, kept).map { $0 * $1 })
        coming = zip(Array(coming.dropFirst(Self.hop)) + [Float](repeating: 0, count: Self.hop), sound).map { $0 + $1 }
        return Array(coming.prefix(Self.hop))
    }
}

private struct Cell: Sendable {
    var said: [Float]
    var state: [Float]

    init(units: Int) {
        said = [Float](repeating: 0, count: units)
        state = said
    }
}

private struct Weights: Sendable {
    let rows: Int
    let columns: Int
    let values: [Float]

    func times(_ input: [Float]) -> [Float] {
        var output = [Float](repeating: 0, count: rows)
        #if canImport(Accelerate)
        vDSP_mmul(values, 1, input, 1, &output, 1, vDSP_Length(rows), 1, vDSP_Length(columns))
        #else
        values.withUnsafeBufferPointer { values in
            input.withUnsafeBufferPointer { input in
                for row in 0 ..< rows {
                    var sum = SIMD8<Float>.zero
                    for column in stride(from: 0, to: columns - columns % 8, by: 8) {
                        let weights = UnsafeRawPointer(values.baseAddress! + row * columns + column).loadUnaligned(as: SIMD8<Float>.self)
                        sum += weights * UnsafeRawPointer(input.baseAddress! + column).loadUnaligned(as: SIMD8<Float>.self)
                    }
                    output[row] = sum.sum()
                    for column in (columns - columns % 8) ..< columns { output[row] += values[row * columns + column] * input[column] }
                }
            }
        }
        #endif
        return output
    }
}

private struct Evening: Sendable {
    private static let least: Float = 1e-7

    let scale: [Float]
    let shift: [Float]

    func logPower(_ spectrum: Spectrum) -> [Float] {
        even((0 ..< scale.count).map { Foundation.log(spectrum.power(at: $0) + Self.least) })
    }

    func even(_ values: [Float]) -> [Float] {
        let mean = values.reduce(0, +) / Float(values.count)
        let spread = values.reduce(0) { $0 + ($1 - mean) * ($1 - mean) } / Float(values.count)
        let narrow = 1 / (spread + Self.least).squareRoot()
        return values.indices.map { (values[$0] - mean) * narrow * scale[$0] + shift[$0] }
    }
}

private struct Layer: Sendable {
    let fromInput: Weights
    let fromSaid: Weights
    let bias: [Float]

    func step(_ input: [Float], _ cell: inout Cell) {
        let units = cell.said.count
        let gates = zip(zip(fromInput.times(input), fromSaid.times(cell.said)).map { $0 + $1 }, bias).map { $0 + $1 }
        for unit in 0 ..< units {
            let takes = Mask.sigmoid(gates[unit])
            let remembers = Mask.sigmoid(gates[units + unit])
            let says = Mask.sigmoid(gates[3 * units + unit])
            cell.state[unit] = remembers * cell.state[unit] + takes * tanh(gates[2 * units + unit])
            cell.said[unit] = says * tanh(cell.state[unit])
        }
    }
}

private struct Mask: Sendable {
    let layers: [Layer]
    let out: Weights
    let bias: [Float]

    func of(_ input: [Float], memory: inout [Cell]) -> [Float] {
        var signal = input
        for (index, layer) in layers.enumerated() {
            layer.step(signal, &memory[index])
            signal = memory[index].said
        }
        return zip(out.times(signal), bias).map { Self.sigmoid($0 + $1) }
    }

    static func sigmoid(_ value: Float) -> Float { 1 / (1 + exp(-value)) }
}

private struct WeightReader {
    private let data: Data
    private var at = 0

    init(_ data: Data) { self.data = data }

    var isEmpty: Bool { at == data.count }

    mutating func evening(_ size: Int) throws -> Evening {
        let scale = try floats(size)
        return try Evening(scale: scale, shift: floats(size))
    }

    mutating func weights(rows: Int, columns: Int) throws -> Weights {
        try Weights(rows: rows, columns: columns, values: floats(rows * columns))
    }

    mutating func mask(inputs: Int, units: Int, outputs: Int) throws -> Mask {
        let layers = try [inputs, units].map { width in
            let fromInput = try weights(rows: 4 * units, columns: width)
            let fromSaid = try weights(rows: 4 * units, columns: units)
            return try Layer(fromInput: fromInput, fromSaid: fromSaid, bias: floats(4 * units))
        }
        let out = try weights(rows: outputs, columns: units)
        return try Mask(layers: layers, out: out, bias: floats(outputs))
    }

    private mutating func floats(_ count: Int) throws -> [Float] {
        let size = count * MemoryLayout<UInt16>.size
        guard at + size <= data.count else { throw EchoRemover.Problem.weightsDoNotFit }
        defer { at += size }
        return data.withUnsafeBytes { raw in
            (0 ..< count).map { Self.float(UInt16(littleEndian: raw.loadUnaligned(fromByteOffset: at + $0 * MemoryLayout<UInt16>.size, as: UInt16.self))) }
        }
    }

    private static func float(_ half: UInt16) -> Float {
        let sign: Float = half & 0x8000 == 0 ? 1 : -1
        let exponent = Int(half >> 10) & 0x1F
        let fraction = Float(half & 0x3FF) / 1024
        return sign * (exponent == 0 ? fraction * 0x1p-14 : (1 + fraction) * Float(sign: .plus, exponent: exponent - 15, significand: 1))
    }
}
