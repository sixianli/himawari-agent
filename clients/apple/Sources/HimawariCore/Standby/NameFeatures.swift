import Foundation

public struct NameFeatures: Sendable {
    public static let sampleRate = 16_000
    public static let hop = 160
    public static let bands = 40
    static let window = 400
    static let transform = 512

    private static let smoothing: Float = 0.015
    private static let flattening: Float = 0.98
    private static let offset: Float = 2
    private static let root: Float = 0.5
    private static let floor: Float = 1e-9
    private static let lowestHertz = 60.0
    private static let highestHertz = 7_600.0

    private struct Band: Sendable {
        let first: Int
        let weights: [Float]
    }

    private static let taper: [Float] = (0 ..< window).map {
        Float(0.5 - 0.5 * cos(2 * Double.pi * Double($0) / Double(window)))
    }

    private static let filters: [Band] = {
        func mel(_ hertz: Double) -> Double { 1_127 * Foundation.log(1 + hertz / 700) }
        let low = mel(lowestHertz)
        let step = (mel(highestHertz) - low) / Double(bands + 1)
        let places = (0 ... transform / 2).map { mel(Double($0 * sampleRate) / Double(transform)) }
        return (0 ..< bands).map { band in
            let left = low + step * Double(band)
            let weights = places.map { place in
                Float(max(0, min((place - left) / step, (left + 2 * step - place) / step)))
            }
            let first = weights.firstIndex { $0 > 0 } ?? 0
            let last = weights.lastIndex { $0 > 0 } ?? first
            return Band(first: first, weights: Array(weights[first ... last]))
        }
    }()

    private let fourier = RealFourier(size: NameFeatures.transform)
    private var waiting: [Float] = []
    private var average: [Float]?
    private var spectrum = [Float](repeating: 0, count: NameFeatures.transform / 2 + 1)
    private var framed = [Float](repeating: 0, count: NameFeatures.transform)

    public init() {}

    public struct Frame: Sendable {
        public let values: [Float]
        public let energy: [Float]
    }

    public mutating func hear(_ samples: [Float]) -> [Frame] {
        waiting.append(contentsOf: samples)
        var frames: [Frame] = []
        var start = 0
        while waiting.count - start >= Self.window {
            for index in 0 ..< Self.window {
                framed[index] = waiting[start + index] * Self.taper[index]
            }
            for index in Self.window ..< Self.transform { framed[index] = 0 }
            fourier.power(of: framed, into: &spectrum)
            frames.append(frame())
            start += Self.hop
        }
        waiting.removeFirst(start)
        return frames
    }

    private mutating func frame() -> Frame {
        let energy = Self.filters.map { filter in
            var sum: Float = 0
            for (index, weight) in filter.weights.enumerated() {
                sum += weight * spectrum[filter.first + index]
            }
            return sum
        }
        var smooth = average ?? energy
        let values = energy.indices.map { band in
            smooth[band] += Self.smoothing * (energy[band] - smooth[band])
            let flat = energy[band] / pow(Self.floor + smooth[band], Self.flattening)
            return pow(flat + Self.offset, Self.root) - pow(Self.offset, Self.root)
        }
        average = smooth
        return Frame(values: values, energy: energy)
    }
}

struct RealFourier: Sendable {
    private let size: Int
    private let order: [Int]
    private let cosines: [Float]
    private let sines: [Float]

    init(size: Int) {
        self.size = size
        let bits = size.trailingZeroBitCount
        order = (0 ..< size).map { index in
            (0 ..< bits).reduce(0) { $0 | ((index >> $1) & 1) << (bits - 1 - $1) }
        }
        cosines = (0 ..< size / 2).map { Float(cos(2 * Double.pi * Double($0) / Double(size))) }
        sines = (0 ..< size / 2).map { Float(-sin(2 * Double.pi * Double($0) / Double(size))) }
    }

    func power(of samples: [Float], into spectrum: inout [Float]) {
        var real = order.map { samples[$0] }
        var imaginary = [Float](repeating: 0, count: size)
        real.withUnsafeMutableBufferPointer { real in
            imaginary.withUnsafeMutableBufferPointer { imaginary in
                var half = 1
                while half < size {
                    let stride = size / (2 * half)
                    for start in Swift.stride(from: 0, to: size, by: 2 * half) {
                        for step in 0 ..< half {
                            let upper = start + step
                            let lower = upper + half
                            let cosine = cosines[step * stride]
                            let sine = sines[step * stride]
                            let turnedReal = real[lower] * cosine - imaginary[lower] * sine
                            let turnedImaginary = real[lower] * sine + imaginary[lower] * cosine
                            real[lower] = real[upper] - turnedReal
                            imaginary[lower] = imaginary[upper] - turnedImaginary
                            real[upper] += turnedReal
                            imaginary[upper] += turnedImaginary
                        }
                    }
                    half *= 2
                }
                for index in 0 ... size / 2 {
                    spectrum[index] = real[index] * real[index] + imaginary[index] * imaginary[index]
                }
            }
        }
    }
}
