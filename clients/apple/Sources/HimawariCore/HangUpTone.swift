import Foundation

public enum HangUpTone {
    public static let seconds = 0.45
    private static let pitches: [(hertz: Double, share: Double)] = [(660, 0.8), (1_320, 0.2)]
    private static let loudest = 0.22
    private static let riseSeconds = 0.006
    private static let fallsBy = 6.0

    public static let samples: [Float] = (0 ..< Int(seconds * Double(VoicePCM.speakerRate))).map { index in
        let at = Double(index) / Double(VoicePCM.speakerRate)
        let wave = pitches.reduce(0) { $0 + $1.share * sin(2 * .pi * $1.hertz * at) }
        let rise = min(1, at / riseSeconds)
        let ending = min(1, (seconds - at) / riseSeconds)
        return Float(loudest * rise * ending * exp(-fallsBy * at / seconds) * wave)
    }

    public static let sound = VoicePCM.data(samples)
}
