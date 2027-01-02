import Foundation

public enum StandbyTone {
    public static let heard = sound(from: 660, to: 880, seconds: 0.18)
    public static let resting = sound(from: 520, to: 390, seconds: 0.32)

    private static let loudest = 0.16
    private static let riseSeconds = 0.006
    private static let fallsBy = 3.0

    static func sound(from first: Double, to second: Double, seconds: Double) -> Data {
        let rate = Double(VoicePCM.speakerRate)
        var turned = 0.0
        return VoicePCM.data((0 ..< Int(seconds * rate)).map { index in
            let at = Double(index) / rate
            turned += 2 * .pi * (at < seconds / 2 ? first : second) / rate
            let edges = min(1, at / riseSeconds) * min(1, (seconds - at) / riseSeconds)
            return Float(loudest * edges * exp(-fallsBy * at / seconds) * sin(turned))
        })
    }
}
