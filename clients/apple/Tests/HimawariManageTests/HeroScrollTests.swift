import HimawariDesign
import Testing
@testable import HimawariManage

@MainActor
struct HeroScrollTests {
    @Test func theBigMarkShrinksToTheTitleSizeAsTheHeroScrollsAway() {
        let scroll = HeroScroll()
        #expect(HeroScroll.progress(scrolled: -40) == 0)
        #expect(HeroScroll.progress(scrolled: HeroScroll.distance * 3) == 1)
        scroll.progress = 0
        #expect(scroll.heroScale == 1)
        scroll.progress = 1
        #expect(abs(scroll.heroScale * DesignTokens.Her.heroAvatar - DesignTokens.Her.titleAvatar) < 0.001)
    }

    @Test func theTitleTakesOverOnlyAfterTheHeroStartsFading() {
        let scroll = HeroScroll()
        scroll.progress = DesignTokens.Her.heroFadeStart
        #expect(scroll.heroOpacity == 1)
        #expect(scroll.titleOpacity == 0)
        scroll.progress = (1 + DesignTokens.Her.heroFadeStart) / 2
        #expect(abs(scroll.heroOpacity + scroll.titleOpacity - 1) < 0.001)
        scroll.progress = 1
        #expect(scroll.heroOpacity == 0)
        #expect(scroll.titleOpacity == 1)
        #expect(scroll.titleScale == 1)
    }
}
