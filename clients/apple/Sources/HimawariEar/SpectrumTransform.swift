import Foundation

struct Spectrum: Sendable, Equatable {
    var real: [Float]
    var imaginary: [Float]

    init(bins: Int) {
        real = [Float](repeating: 0, count: bins)
        imaginary = [Float](repeating: 0, count: bins)
    }

    func power(at bin: Int) -> Float { real[bin] * real[bin] + imaginary[bin] * imaginary[bin] }
}

struct SpectrumTransform: Sendable {
    let size: Int
    let bins: Int
    private let order: [Int]
    private let cosines: [Float]
    private let sines: [Float]

    init(size: Int) {
        precondition(size > 1 && size & (size - 1) == 0)
        self.size = size
        bins = size / 2 + 1
        let bits = size.trailingZeroBitCount
        order = (0 ..< size).map { index in
            (0 ..< bits).reduce(0) { $0 | ((index >> $1) & 1) << (bits - 1 - $1) }
        }
        cosines = (0 ..< size / 2).map { Float(cos(2 * Double.pi * Double($0) / Double(size))) }
        sines = (0 ..< size / 2).map { Float(-sin(2 * Double.pi * Double($0) / Double(size))) }
    }

    func forward(_ samples: [Float]) -> Spectrum {
        var real = order.map { samples[$0] }
        var imaginary = [Float](repeating: 0, count: size)
        turn(&real, &imaginary)
        var spectrum = Spectrum(bins: bins)
        for bin in 0 ..< bins {
            spectrum.real[bin] = real[bin]
            spectrum.imaginary[bin] = imaginary[bin]
        }
        return spectrum
    }

    func backward(_ spectrum: Spectrum) -> [Float] {
        var real = [Float](repeating: 0, count: size)
        var imaginary = real
        for (place, index) in order.enumerated() {
            let mirrored = index >= bins
            let bin = mirrored ? size - index : index
            real[place] = spectrum.real[bin]
            imaginary[place] = mirrored ? spectrum.imaginary[bin] : -spectrum.imaginary[bin]
        }
        turn(&real, &imaginary)
        let scale = 1 / Float(size)
        return real.map { $0 * scale }
    }

    private func turn(_ real: inout [Float], _ imaginary: inout [Float]) {
        real.withUnsafeMutableBufferPointer { real in
            imaginary.withUnsafeMutableBufferPointer { imaginary in
                var half = 1
                while half < size {
                    let stride = size / (2 * half)
                    var start = 0
                    while start < size {
                        for step in 0 ..< half {
                            let cosine = cosines[step * stride]
                            let sine = sines[step * stride]
                            let low = start + step
                            let high = low + half
                            let turnedReal = real[high] * cosine - imaginary[high] * sine
                            let turnedImaginary = real[high] * sine + imaginary[high] * cosine
                            real[high] = real[low] - turnedReal
                            imaginary[high] = imaginary[low] - turnedImaginary
                            real[low] += turnedReal
                            imaginary[low] += turnedImaginary
                        }
                        start += 2 * half
                    }
                    half *= 2
                }
            }
        }
    }
}
