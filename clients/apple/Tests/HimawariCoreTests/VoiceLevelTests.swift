import Testing
@testable import HimawariCore

struct VoiceLevelTests {
    @Test func silenceIsNothingAndALoudVoiceIsFull() {
        #expect(VoiceLevel.share(decibels: -80) == 0)
        #expect(VoiceLevel.share(decibels: 0) == 1)
        #expect(VoiceLevel.share(decibels: -.infinity) == 0)
        #expect(abs(VoiceLevel.share(decibels: -30) - 0.5) < 0.001)
    }

    @Test func theWaveAlwaysHasFourBarsAndKeepsTheNewest() {
        #expect(VoiceLevel.lastFour([]) == [0, 0, 0, 0])
        #expect(VoiceLevel.lastFour([0.5]).count == 4)
        #expect(VoiceLevel.lastFour([0.5]).last == 0.5)
        #expect(VoiceLevel.lastFour([0.1, 0.2, 0.3, 0.4, 0.5]) == [0.2, 0.3, 0.4, 0.5])
    }
}
