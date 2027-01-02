import CoreGraphics

public enum DesignTokens {
    public enum Colors {
        #if os(macOS)
        public static let bg = PaletteToken(light: RGBA(red: 255 / 255, green: 255 / 255, blue: 255 / 255, alpha: 1), dark: RGBA(red: 30 / 255, green: 30 / 255, blue: 30 / 255, alpha: 1))
        public static let bubble = PaletteToken(light: RGBA(red: 243 / 255, green: 243 / 255, blue: 244 / 255, alpha: 1), dark: RGBA(red: 41 / 255, green: 41 / 255, blue: 43 / 255, alpha: 1))
        #else
        public static let bg = PaletteToken(light: RGBA(red: 252 / 255, green: 252 / 255, blue: 251 / 255, alpha: 1), dark: RGBA(red: 30 / 255, green: 30 / 255, blue: 30 / 255, alpha: 1))
        public static let bubble = PaletteToken(light: RGBA(red: 239 / 255, green: 239 / 255, blue: 236 / 255, alpha: 1), dark: RGBA(red: 44 / 255, green: 44 / 255, blue: 43 / 255, alpha: 1))
        #endif
        public static let bubbleCode = PaletteToken(light: RGBA(red: 37 / 255, green: 41 / 255, blue: 33 / 255, alpha: 0.11), dark: RGBA(red: 255 / 255, green: 255 / 255, blue: 255 / 255, alpha: 0.06))
        #if os(macOS)
        public static let bubbleOwner = PaletteToken(light: RGBA(red: 236 / 255, green: 236 / 255, blue: 238 / 255, alpha: 1), dark: RGBA(red: 56 / 255, green: 56 / 255, blue: 59 / 255, alpha: 1))
        #else
        public static let bubbleOwner = PaletteToken(light: RGBA(red: 236 / 255, green: 233 / 255, blue: 226 / 255, alpha: 1), dark: RGBA(red: 51 / 255, green: 48 / 255, blue: 45 / 255, alpha: 1))
        #endif
        public static let caution = PaletteToken(light: RGBA(red: 194 / 255, green: 65 / 255, blue: 12 / 255, alpha: 1), dark: RGBA(red: 255 / 255, green: 154 / 255, blue: 98 / 255, alpha: 1))
        public static let chartHistory = PaletteToken(light: RGBA(red: 242 / 255, green: 166 / 255, blue: 0 / 255, alpha: 1), dark: RGBA(red: 242 / 255, green: 166 / 255, blue: 0 / 255, alpha: 1))
        public static let chartMaterials = PaletteToken(light: RGBA(red: 238 / 255, green: 127 / 255, blue: 172 / 255, alpha: 1), dark: RGBA(red: 238 / 255, green: 127 / 255, blue: 172 / 255, alpha: 1))
        public static let chartMessage = PaletteToken(light: RGBA(red: 0 / 255, green: 138 / 255, blue: 23 / 255, alpha: 1), dark: RGBA(red: 0 / 255, green: 138 / 255, blue: 23 / 255, alpha: 1))
        public static let chartPrep = PaletteToken(light: RGBA(red: 142 / 255, green: 139 / 255, blue: 132 / 255, alpha: 1), dark: RGBA(red: 142 / 255, green: 139 / 255, blue: 132 / 255, alpha: 1))
        public static let chartSecond = PaletteToken(light: RGBA(red: 155 / 255, green: 155 / 255, blue: 161 / 255, alpha: 1), dark: RGBA(red: 138 / 255, green: 138 / 255, blue: 143 / 255, alpha: 1))
        public static let chartSteps = PaletteToken(light: RGBA(red: 106 / 255, green: 76 / 255, blue: 226 / 255, alpha: 1), dark: RGBA(red: 106 / 255, green: 76 / 255, blue: 226 / 255, alpha: 1))
        public static let chartSummary = PaletteToken(light: RGBA(red: 0 / 255, green: 184 / 255, blue: 148 / 255, alpha: 1), dark: RGBA(red: 0 / 255, green: 184 / 255, blue: 148 / 255, alpha: 1))
        public static let chartSystem = PaletteToken(light: RGBA(red: 244 / 255, green: 114 / 255, blue: 48 / 255, alpha: 1), dark: RGBA(red: 244 / 255, green: 114 / 255, blue: 48 / 255, alpha: 1))
        public static let chartThird = PaletteToken(light: RGBA(red: 208 / 255, green: 208 / 255, blue: 213 / 255, alpha: 1), dark: RGBA(red: 87 / 255, green: 87 / 255, blue: 91 / 255, alpha: 1))
        public static let chartTool = PaletteToken(light: RGBA(red: 201 / 255, green: 162 / 255, blue: 39 / 255, alpha: 1), dark: RGBA(red: 212 / 255, green: 176 / 255, blue: 60 / 255, alpha: 1))
        public static let chartTools = PaletteToken(light: RGBA(red: 37 / 255, green: 125 / 255, blue: 224 / 255, alpha: 1), dark: RGBA(red: 37 / 255, green: 125 / 255, blue: 224 / 255, alpha: 1))
        public static let chartWait = PaletteToken(light: RGBA(red: 227 / 255, green: 215 / 255, blue: 168 / 255, alpha: 1), dark: RGBA(red: 227 / 255, green: 215 / 255, blue: 168 / 255, alpha: 1))
        public static let danger = PaletteToken(light: RGBA(red: 215 / 255, green: 0 / 255, blue: 21 / 255, alpha: 1), dark: RGBA(red: 255 / 255, green: 105 / 255, blue: 97 / 255, alpha: 1))
        public static let dangerOnGlass = PaletteToken(light: RGBA(red: 196 / 255, green: 0 / 255, blue: 19 / 255, alpha: 1), dark: RGBA(red: 255 / 255, green: 168 / 255, blue: 163 / 255, alpha: 1))
        public static let diffAddedLine = PaletteToken(light: RGBA(red: 66 / 255, green: 104 / 255, blue: 42 / 255, alpha: 0.12), dark: RGBA(red: 172 / 255, green: 205 / 255, blue: 136 / 255, alpha: 0.14))
        public static let diffAddedWord = PaletteToken(light: RGBA(red: 66 / 255, green: 104 / 255, blue: 42 / 255, alpha: 0.28), dark: RGBA(red: 172 / 255, green: 205 / 255, blue: 136 / 255, alpha: 0.32))
        public static let diffRemovedLine = PaletteToken(light: RGBA(red: 167 / 255, green: 60 / 255, blue: 48 / 255, alpha: 0.1), dark: RGBA(red: 239 / 255, green: 160 / 255, blue: 149 / 255, alpha: 0.14))
        public static let diffRemovedWord = PaletteToken(light: RGBA(red: 167 / 255, green: 60 / 255, blue: 48 / 255, alpha: 0.24), dark: RGBA(red: 239 / 255, green: 160 / 255, blue: 149 / 255, alpha: 0.32))
        #if os(macOS)
        public static let fill = PaletteToken(light: RGBA(red: 28 / 255, green: 28 / 255, blue: 30 / 255, alpha: 0.07), dark: RGBA(red: 236 / 255, green: 236 / 255, blue: 234 / 255, alpha: 0.09))
        public static let fill2 = PaletteToken(light: RGBA(red: 28 / 255, green: 28 / 255, blue: 30 / 255, alpha: 0.12), dark: RGBA(red: 236 / 255, green: 236 / 255, blue: 234 / 255, alpha: 0.16))
        #else
        public static let fill = PaletteToken(light: RGBA(red: 37 / 255, green: 41 / 255, blue: 33 / 255, alpha: 0.06), dark: RGBA(red: 228 / 255, green: 228 / 255, blue: 225 / 255, alpha: 0.08))
        public static let fill2 = PaletteToken(light: RGBA(red: 37 / 255, green: 41 / 255, blue: 33 / 255, alpha: 0.11), dark: RGBA(red: 228 / 255, green: 228 / 255, blue: 225 / 255, alpha: 0.15))
        #endif
        public static let glass = PaletteToken(light: RGBA(red: 255 / 255, green: 255 / 255, blue: 255 / 255, alpha: 0.74), dark: RGBA(red: 56 / 255, green: 56 / 255, blue: 56 / 255, alpha: 0.74))
        public static let glassLine = PaletteToken(light: RGBA(red: 255 / 255, green: 255 / 255, blue: 255 / 255, alpha: 0.8), dark: RGBA(red: 255 / 255, green: 255 / 255, blue: 255 / 255, alpha: 0.1))
        public static let glow = PaletteToken(light: RGBA(red: 232 / 255, green: 176 / 255, blue: 74 / 255, alpha: 0.34), dark: RGBA(red: 239 / 255, green: 178 / 255, blue: 60 / 255, alpha: 0.18))
        #if os(macOS)
        public static let muted = PaletteToken(light: RGBA(red: 95 / 255, green: 95 / 255, blue: 100 / 255, alpha: 1), dark: RGBA(red: 176 / 255, green: 176 / 255, blue: 178 / 255, alpha: 1))
        public static let onBubbleOwner = PaletteToken(light: RGBA(red: 28 / 255, green: 28 / 255, blue: 30 / 255, alpha: 1), dark: RGBA(red: 236 / 255, green: 236 / 255, blue: 234 / 255, alpha: 1))
        public static let onText = PaletteToken(light: RGBA(red: 255 / 255, green: 255 / 255, blue: 255 / 255, alpha: 1), dark: RGBA(red: 30 / 255, green: 30 / 255, blue: 30 / 255, alpha: 1))
        #else
        public static let muted = PaletteToken(light: RGBA(red: 86 / 255, green: 91 / 255, blue: 80 / 255, alpha: 1), dark: RGBA(red: 180 / 255, green: 180 / 255, blue: 174 / 255, alpha: 1))
        public static let onBubbleOwner = PaletteToken(light: RGBA(red: 37 / 255, green: 41 / 255, blue: 33 / 255, alpha: 1), dark: RGBA(red: 228 / 255, green: 228 / 255, blue: 225 / 255, alpha: 1))
        public static let onText = PaletteToken(light: RGBA(red: 252 / 255, green: 252 / 255, blue: 251 / 255, alpha: 1), dark: RGBA(red: 30 / 255, green: 30 / 255, blue: 30 / 255, alpha: 1))
        #endif
        public static let optionLine = PaletteToken(light: RGBA(red: 188 / 255, green: 192 / 255, blue: 183 / 255, alpha: 1), dark: RGBA(red: 90 / 255, green: 90 / 255, blue: 86 / 255, alpha: 1))
        public static let scrim = PaletteToken(light: RGBA(red: 0 / 255, green: 0 / 255, blue: 0 / 255, alpha: 0.28), dark: RGBA(red: 0 / 255, green: 0 / 255, blue: 0 / 255, alpha: 0.5))
        #if os(macOS)
        public static let separator = PaletteToken(light: RGBA(red: 28 / 255, green: 28 / 255, blue: 30 / 255, alpha: 0.11), dark: RGBA(red: 236 / 255, green: 236 / 255, blue: 234 / 255, alpha: 0.13))
        #else
        public static let separator = PaletteToken(light: RGBA(red: 37 / 255, green: 41 / 255, blue: 33 / 255, alpha: 0.09), dark: RGBA(red: 228 / 255, green: 228 / 255, blue: 225 / 255, alpha: 0.1))
        #endif
        public static let speak = PaletteToken(light: RGBA(red: 37 / 255, green: 41 / 255, blue: 33 / 255, alpha: 1), dark: RGBA(red: 12 / 255, green: 12 / 255, blue: 12 / 255, alpha: 1))
        public static let success = PaletteToken(light: RGBA(red: 66 / 255, green: 104 / 255, blue: 42 / 255, alpha: 1), dark: RGBA(red: 172 / 255, green: 205 / 255, blue: 136 / 255, alpha: 1))
        public static let successRing = PaletteToken(light: RGBA(red: 66 / 255, green: 104 / 255, blue: 42 / 255, alpha: 0.16), dark: RGBA(red: 172 / 255, green: 205 / 255, blue: 136 / 255, alpha: 0.2))
        #if os(macOS)
        public static let surface = PaletteToken(light: RGBA(red: 255 / 255, green: 255 / 255, blue: 255 / 255, alpha: 1), dark: RGBA(red: 42 / 255, green: 42 / 255, blue: 44 / 255, alpha: 1))
        public static let switchOff = PaletteToken(light: RGBA(red: 200 / 255, green: 200 / 255, blue: 204 / 255, alpha: 1), dark: RGBA(red: 85 / 255, green: 85 / 255, blue: 90 / 255, alpha: 1))
        public static let text = PaletteToken(light: RGBA(red: 28 / 255, green: 28 / 255, blue: 30 / 255, alpha: 1), dark: RGBA(red: 236 / 255, green: 236 / 255, blue: 234 / 255, alpha: 1))
        #else
        public static let surface = PaletteToken(light: RGBA(red: 255 / 255, green: 255 / 255, blue: 255 / 255, alpha: 1), dark: RGBA(red: 42 / 255, green: 42 / 255, blue: 42 / 255, alpha: 1))
        public static let switchOff = PaletteToken(light: RGBA(red: 201 / 255, green: 203 / 255, blue: 194 / 255, alpha: 1), dark: RGBA(red: 85 / 255, green: 85 / 255, blue: 79 / 255, alpha: 1))
        public static let text = PaletteToken(light: RGBA(red: 37 / 255, green: 41 / 255, blue: 33 / 255, alpha: 1), dark: RGBA(red: 228 / 255, green: 228 / 255, blue: 225 / 255, alpha: 1))
        #endif
        public static let badge = danger
        public static let codeComment = muted
        public static let codeKeyword = text
        public static let codeNumber = text
        public static let codeString = success
        public static let codeType = muted
        public static let link = text
        public static let replyBar = muted
        public static let rowIcon = text
        public static let streamingDot = muted
    }

    public enum Shadows {
        public static let lift = ShadowToken(x: 0, y: 2, blur: 10, color: PaletteToken(light: RGBA(red: 0 / 255, green: 0 / 255, blue: 0 / 255, alpha: 0.07), dark: RGBA(red: 0 / 255, green: 0 / 255, blue: 0 / 255, alpha: 0.35)))
        public static let liftBig = ShadowToken(x: 0, y: 8, blur: 28, color: PaletteToken(light: RGBA(red: 0 / 255, green: 0 / 255, blue: 0 / 255, alpha: 0.13), dark: RGBA(red: 0 / 255, green: 0 / 255, blue: 0 / 255, alpha: 0.5)))
        public static let puck = ShadowToken(x: 0, y: 4, blur: 14, color: PaletteToken(light: RGBA(red: 0 / 255, green: 0 / 255, blue: 0 / 255, alpha: 0.25), dark: RGBA(red: 0 / 255, green: 0 / 255, blue: 0 / 255, alpha: 0.25)))
    }

    public enum Glass {
        public static let blur: CGFloat = 22
        public static let saturate: CGFloat = 1.8
    }

    public enum Radius {
        #if os(macOS)
        public static let bubble: CGFloat = 16
        public static let card: CGFloat = 12
        public static let composer: CGFloat = 20
        #else
        public static let bubble: CGFloat = 26
        public static let card: CGFloat = 28
        public static let composer: CGFloat = 31
        #endif
        public static let glassButton: CGFloat = 24
        #if os(macOS)
        public static let offlineBanner: CGFloat = 14
        #else
        public static let offlineBanner: CGFloat = 20
        #endif
        public static let pill: CGFloat = 23
        public static let pillBig: CGFloat = 28
        public static let segment: CGFloat = 22
        #if os(macOS)
        public static let sheetTop: CGFloat = 12
        #else
        public static let sheetTop: CGFloat = 38
        #endif
        public static let voiceBar: CGFloat = 3
    }

    public enum Size {
        public static let badge: CGFloat = 18
        public static let barChartHeight: CGFloat = 104
        public static let barRadius: CGFloat = 2
        #if os(macOS)
        public static let bubbleMaxWidth: CGFloat = 440
        #else
        public static let bubbleMaxWidth: CGFloat = 290
        #endif
        public static let budgetChartHeight: CGFloat = 172
        public static let budgetHeadroom: CGFloat = 1.08
        #if os(macOS)
        public static let cardPaddingX: CGFloat = 16
        #else
        public static let cardPaddingX: CGFloat = 20
        #endif
        public static let chatPaddingX: CGFloat = 20
        public static let composerBottom: CGFloat = 30
        public static let composerButton: CGFloat = 46
        public static let composerGap: CGFloat = 6
        public static let composerHeight: CGFloat = 62
        public static let composerInsetX: CGFloat = 12
        public static let composerPadding: CGFloat = 8
        public static let composerWidth: CGFloat = 366
        public static let contextBar: CGFloat = 10
        public static let contextItemBar: CGFloat = 4
        #if os(macOS)
        public static let emptyMark: CGFloat = 64
        public static let emptyMinHeight: CGFloat = 200
        #else
        public static let emptyMark: CGFloat = 92
        public static let emptyMinHeight: CGFloat = 300
        #endif
        public static let fadeTop: CGFloat = 134
        public static let fadeTopSolid: CGFloat = 102
        #if os(macOS)
        public static let glassButton: CGFloat = 30
        #else
        public static let glassButton: CGFloat = 48
        #endif
        public static let hatchStripe: CGFloat = 3
        public static let markDiscRatio: CGFloat = 0.92
        #if os(macOS)
        public static let minTapTarget: CGFloat = 28
        #else
        public static let minTapTarget: CGFloat = 44
        #endif
        public static let navBarHeight: CGFloat = 64
        public static let navTop: CGFloat = 54
        #if os(macOS)
        public static let offlineBannerPaddingVertical: CGFloat = 5
        public static let offlineBannerPaddingHorizontal: CGFloat = 12
        #else
        public static let offlineBannerPaddingVertical: CGFloat = 9
        public static let offlineBannerPaddingHorizontal: CGFloat = 16
        #endif
        public static let offlineDot: CGFloat = 8
        #if os(macOS)
        public static let pagePaddingX: CGFloat = 20
        #else
        public static let pagePaddingX: CGFloat = 16
        #endif
        public static let pairingMark: CGFloat = 148
        #if os(macOS)
        public static let pill: CGFloat = 28
        #else
        public static let pill: CGFloat = 46
        #endif
        public static let pillBig: CGFloat = 56
        public static let pillSmall: CGFloat = 36
        #if os(macOS)
        public static let rowGap: CGFloat = 10
        public static let rowMinHeight: CGFloat = 34
        #else
        public static let rowGap: CGFloat = 14
        public static let rowMinHeight: CGFloat = 60
        #endif
        public static let scatterDot: CGFloat = 6
        public static let segmentBar: CGFloat = 12
        #if os(macOS)
        public static let sheetPaddingTop: CGFloat = 14
        public static let sheetPaddingHorizontal: CGFloat = 20
        public static let sheetPaddingBottom: CGFloat = 20
        #else
        public static let sheetPaddingTop: CGFloat = 16
        public static let sheetPaddingHorizontal: CGFloat = 16
        public static let sheetPaddingBottom: CGFloat = 40
        #endif
        public static let speakButton: CGFloat = 64
        public static let stackLabelWidth: CGFloat = 64
        public static let stackTotalWidth: CGFloat = 44
        #if os(macOS)
        public static let streamingDot: CGFloat = 7
        #else
        public static let streamingDot: CGFloat = 9
        #endif
        public static let swatchDot: CGFloat = 8
        public static let switchWidth: CGFloat = 52
        public static let switchHeight: CGFloat = 32
        public static let switchKnob: CGFloat = 28
        #if os(macOS)
        public static let textGap: CGFloat = 2
        #else
        public static let textGap: CGFloat = 4
        #endif
        public static let usageBar: CGFloat = 6
        public static let voiceBar: CGFloat = 5
        public static let voiceBarMin: CGFloat = 4
        public static let voiceLevels: CGFloat = 56
        public static let waterfallBar: CGFloat = 14
        public static let waterfallMark: CGFloat = 2
        public static let waterfallName: CGFloat = 118
        #if os(macOS)
        public static let waterfallTrack: CGFloat = 24
        #else
        public static let waterfallTrack: CGFloat = 30
        #endif
    }

    public enum IconSize {
        #if os(macOS)
        public static let chevron: CGFloat = 11
        public static let glassButton: CGFloat = 16
        public static let listRow: CGFloat = 17
        public static let speakSize: CGFloat = 16
        #else
        public static let chevron: CGFloat = 14
        public static let glassButton: CGFloat = 22
        public static let listRow: CGFloat = 26
        public static let speakSize: CGFloat = 22
        #endif
        public static let stroke: CGFloat = 1.6
        public static let strokeChevron: CGFloat = 2.2
        public static let strokeLarge: CGFloat = 1.3
        public static let strokeSpeak: CGFloat = 2.2
        #if os(macOS)
        public static let taskMark: CGFloat = 15
        public static let todayRow: CGFloat = 16
        #else
        public static let taskMark: CGFloat = 24
        public static let todayRow: CGFloat = 22
        #endif
    }

    public enum ProcessRow {
        public static let breathLowOpacity: CGFloat = 0.45
        public static let breathSeconds: CGFloat = 1.6
        public static let dotGapShare: CGFloat = 0.16
        public static let dotLagSeconds: CGFloat = 0.2
        public static let dotShare: CGFloat = 0.16
        public static let elapsedAfterSeconds: CGFloat = 10
        public static let fileBarHeight: CGFloat = 3
        public static let fileBarSeconds: CGFloat = 1.4
        #if os(macOS)
        public static let fileCardPaddingX: CGFloat = 12
        public static let fileCardPaddingY: CGFloat = 9
        public static let fileCardWidth: CGFloat = 280
        #else
        public static let fileCardPaddingX: CGFloat = 14
        public static let fileCardPaddingY: CGFloat = 12
        public static let fileCardWidth: CGFloat = 300
        #endif
        public static let fileShownCharacters: CGFloat = 30000
        public static let gap: CGFloat = 6
        public static let iconRiseShare: CGFloat = 0.35
        public static let iconShare: CGFloat = 1.25
        public static let spinSeconds: CGFloat = 6
    }

    public enum Opacity {
        public static let chartThreshold: Double = 0.5
        public static let emptyMark: Double = 0.55
        public static let watchHalo: Double = 0.3
        public static let watchPressed: Double = 0.7
        public static let waterfallMark: Double = 0.9
    }

    public enum Home {
    }

    public enum Pairing {
        public static let bannerRadius: CGFloat = 22
        public static let errorIcon: CGFloat = 72
        public static let errorTop: CGFloat = 156
        public static let glowCenterY: CGFloat = 210
        public static let glowRadius: CGFloat = 310
        public static let homeGap: CGFloat = 36
        public static let homeTop: CGFloat = 66
        public static let paddingBottom: CGFloat = 44
        public static let paddingX: CGFloat = 24
        public static let removedBannerTop: CGFloat = 6
        public static let removedTitleSize: CGFloat = 31
        public static let stepCardRadius: CGFloat = 22
        public static let stepNumberWidth: CGFloat = 20
        public static let stepRowHeight: CGFloat = 56
        public static let waitingMark: CGFloat = 120
        public static let waitingTop: CGFloat = 86
    }

    public enum Scanner {
        public static let radius: CGFloat = 36
        public static let scrimOpacity: CGFloat = 0.45
        public static let stroke: CGFloat = 3
        public static let strokeOpacity: CGFloat = 0.9
        public static let window: CGFloat = 250
    }

    public enum Senses {
        public static let actionGap: CGFloat = 6
        public static let factGap: CGFloat = 18
        public static let factLabelGap: CGFloat = 2
        public static let factPadding: CGFloat = 20
        public static let footnotePaddingX: CGFloat = 8
        public static let introGap: CGFloat = 28
        public static let introIcon: CGFloat = 72
        public static let introTitleGap: CGFloat = 18
        public static let introTop: CGFloat = 34
        public static let listGap: CGFloat = 20
        public static let timeColumn: CGFloat = 48
    }

    public enum Handover {
        public static let buttonFontSize: CGFloat = 17
        public static let cardPaddingVertical: CGFloat = 14
        public static let cardPaddingHorizontal: CGFloat = 16
        public static let doneIcon: CGFloat = 22
        public static let fieldMinHeight: CGFloat = 96
        public static let fieldPaddingVertical: CGFloat = 14
        public static let fieldPaddingHorizontal: CGFloat = 16
        public static let fieldRadius: CGFloat = 22
        public static let heroGap: CGFloat = 18
        public static let heroIcon: CGFloat = 72
        public static let heroTop: CGFloat = 30
        public static let noteInset: CGFloat = 8
        public static let outcomeGap: CGFloat = 14
        public static let pageGap: CGFloat = 24
        public static let popupFieldMinHeight: CGFloat = 84
        public static let previewGap: CGFloat = 8
        public static let previewHeight: CGFloat = 340
        public static let previewRadius: CGFloat = 12
        public static let previewStripHeight: CGFloat = 180
        public static let sheetGap: CGFloat = 18
        public static let stepsGap: CGFloat = 18
        public static let stepsPadding: CGFloat = 20
    }

    public enum Mac {
        public static let buttonGap: CGFloat = 8
        public static let chatColumnMaxWidth: CGFloat = 680
        public static let chatHerShare: CGFloat = 0.88
        public static let chatMinWidth: CGFloat = 400
        public static let chatPaddingX: CGFloat = 28
        public static let checklistGap: CGFloat = 12
        public static let checklistIcon: CGFloat = 17
        public static let checklistPadding: CGFloat = 20
        public static let checklistRadius: CGFloat = 20
        public static let checklistRowPadding: CGFloat = 7
        public static let checklistWidth: CGFloat = 460
        public static let chipClose: CGFloat = 12
        public static let chipHeight: CGFloat = 24
        public static let chipIcon: CGFloat = 13
        public static let chipPaddingLeading: CGFloat = 11
        public static let chipPaddingTrailing: CGFloat = 6
        public static let composerBottom: CGFloat = 18
        public static let composerButton: CGFloat = 30
        public static let composerGap: CGFloat = 6
        public static let composerIcon: CGFloat = 18
        public static let composerPadding: CGFloat = 5
        public static let composerRadius: CGFloat = 20
        public static let composerTextInset: CGFloat = 4
        public static let detailGap: CGFloat = 22
        public static let detailKeyGap: CGFloat = 16
        public static let detailKeyWidth: CGFloat = 96
        public static let detailMaxWidth: CGFloat = 540
        public static let detailPaddingBottom: CGFloat = 40
        public static let detailPaddingTop: CGFloat = 26
        public static let detailPaddingX: CGFloat = 40
        public static let detailPreview: CGFloat = 260
        public static let detailPreviewRadius: CGFloat = 12
        public static let detailRowGap: CGFloat = 9
        public static let detailTitleGap: CGFloat = 6
        public static let dropInset: CGFloat = 8
        public static let dropRadius: CGFloat = 14
        public static let editorHeight: CGFloat = 320
        public static let guideChipIcon: CGFloat = 26
        public static let guideChipPaddingX: CGFloat = 14
        public static let guideChipPaddingY: CGFloat = 11
        public static let guideChipRadius: CGFloat = 12
        public static let guideEdge: CGFloat = 24
        public static let guideGap: CGFloat = 18
        public static let guidePadding: CGFloat = 18
        public static let guideRadius: CGFloat = 16
        public static let guideStep: CGFloat = 22
        public static let guideStepGap: CGFloat = 10
        public static let guideSwitchHeight: CGFloat = 17
        public static let guideSwitchInset: CGFloat = 2
        public static let guideSwitchWidth: CGFloat = 30
        public static let guideTextGap: CGFloat = 3
        public static let guideWidth: CGFloat = 350
        public static let hoverGap: CGFloat = 2
        public static let hoverPaddingX: CGFloat = 8
        public static let hoverPaddingY: CGFloat = 3
        public static let hoverRadius: CGFloat = 9
        public static let hoverRoom: CGFloat = 26
        public static let inputAnswerMaxHeight: CGFloat = 320
        public static let inputAnswerPaddingY: CGFloat = 14
        public static let inputBarRadius: CGFloat = 20
        public static let inputBarWidth: CGFloat = 640
        public static let inputChipGap: CGFloat = 6
        public static let inputChipPaddingTop: CGFloat = 12
        public static let inputChipPaddingX: CGFloat = 16
        public static let inputFootGap: CGFloat = 18
        public static let inputFootPaddingX: CGFloat = 16
        public static let inputFootPaddingY: CGFloat = 8
        public static let inputGap: CGFloat = 12
        public static let inputPaddingX: CGFloat = 18
        public static let inputPaddingY: CGFloat = 15
        public static let inspectorMaxWidth: CGFloat = 480
        public static let inspectorMinWidth: CGFloat = 280
        public static let inspectorPadding: CGFloat = 18
        public static let inspectorPreview: CGFloat = 220
        public static let inspectorWidth: CGFloat = 340
        public static let keyPaddingX: CGFloat = 6
        public static let keyPaddingY: CGFloat = 1
        public static let keyRadius: CGFloat = 5
        public static let listAndDetailMinWidth: CGFloat = 540
        public static let listHeaderBottom: CGFloat = 5
        public static let listHeaderTop: CGFloat = 14
        public static let listMinWidth: CGFloat = 240
        public static let listPadding: CGFloat = 8
        public static let listRowGap: CGFloat = 1
        public static let listRowPaddingY: CGFloat = 4
        public static let listThumbnail: CGFloat = 32
        public static let listWidth: CGFloat = 300
        public static let photoSide: CGFloat = 120
        public static let searchWidth: CGFloat = 200
        public static let settingsBackHeight: CGFloat = 28
        public static let settingsHeight: CGFloat = 484
        public static let settingsIcon: CGFloat = 18
        public static let settingsWidth: CGFloat = 640
        public static let sheetHeight: CGFloat = 440
        public static let sheetWidth: CGFloat = 520
        public static let sidebarIcon: CGFloat = 17
        public static let sidebarMaxWidth: CGFloat = 280
        public static let sidebarMinWidth: CGFloat = 180
        public static let sidebarWidth: CGFloat = 210
        public static let statusBadgeGap: CGFloat = 5
        public static let statusIcon: CGFloat = 17
        public static let stepLineGap: CGFloat = 10
        public static let stepLinePaddingX: CGFloat = 8
        public static let stepLinePaddingY: CGFloat = 4
        public static let stepLineRadius: CGFloat = 7
        public static let toolbarAvatar: CGFloat = 32
        public static let toolbarGap: CGFloat = 10
        public static let toolbarIcon: CGFloat = 16
        public static let windowHeight: CGFloat = 700
        public static let windowMinHeight: CGFloat = 460
        public static let windowMinWidth: CGFloat = 620
        public static let windowWidth: CGFloat = 1080
    }

    public enum Watch {
        public static let answerLineHeight: CGFloat = 20
        public static let answerSize: CGFloat = 16
        public static let buttonGap: CGFloat = 6
        public static let buttonHeight: CGFloat = 44
        public static let cardButtonTop: CGFloat = 6
        public static let cardGap: CGFloat = 6
        public static let glanceCircle: CGFloat = 76
        public static let glanceGap: CGFloat = 8
        public static let glanceHeight: CGFloat = 68
        public static let glanceMarkInset: CGFloat = 4
        public static let glancePadding: CGFloat = 6
        public static let glanceRadius: CGFloat = 20
        public static let glanceWidth: CGFloat = 160
        public static let markHalo: CGFloat = 96
        public static let markMedium: CGFloat = 56
        public static let markPairing: CGFloat = 64
        public static let markQuiet: CGFloat = 80
        public static let markSmall: CGFloat = 28
        public static let markWidget: CGFloat = 30
        public static let saidLines: CGFloat = 3
        public static let screenPadding: CGFloat = 12
        public static let talkInsetHeight: CGFloat = 24
        public static let talkInsetWidth: CGFloat = 16
        public static let talkPadding: CGFloat = 8
    }

    public enum Chat {
        #if os(macOS)
        public static let answerBlockGap: CGFloat = 8
        #else
        public static let answerBlockGap: CGFloat = 12
        #endif
        public static let answerBulletInset: CGFloat = 3
        public static let answerCodeHeight: CGFloat = 1.35
        public static let answerCodeLine: CGFloat = 1.45
        public static let answerCodeMargin: CGFloat = 2
        public static let answerCodePadding: CGFloat = 4
        public static let answerCodeRadius: CGFloat = 6
        public static let answerCodeShare: CGFloat = 0.875
        public static let answerHeadingBottom: CGFloat = 6
        public static let answerHeadingLastLine: CGFloat = 3
        public static let answerHeadingLine: CGFloat = 1.4
        #if os(macOS)
        public static let answerHeadingTop: CGFloat = 14
        #else
        public static let answerHeadingTop: CGFloat = 20
        #endif
        public static let answerItemColumn: CGFloat = 20
        #if os(macOS)
        public static let answerItemGap: CGFloat = 4
        #else
        public static let answerItemGap: CGFloat = 6
        #endif
        public static let answerLastLine: CGFloat = 2
        public static let answerNumberGap: CGFloat = 6
        public static let answerSectionStep: CGFloat = 2
        public static let answerTitleStep: CGFloat = 4
        public static let attachCloseButton: CGFloat = 48
        public static let attachRecentCheck: CGFloat = 24
        public static let attachRecentCount: CGFloat = 30
        public static let attachRecentHeight: CGFloat = 120
        public static let attachRecentMaxWidth: CGFloat = 160
        public static let attachRecentRadius: CGFloat = 12
        public static let attachRowIcon: CGFloat = 19
        public static let attachRowIconStroke: CGFloat = 1.7
        public static let attachRowTileRadius: CGFloat = 10
        public static let attachSheetGap: CGFloat = 16
        public static let attachTileColumns: CGFloat = 3
        public static let attachTileFontSize: CGFloat = 15
        public static let attachTileGap: CGFloat = 10
        public static let attachTileHeight: CGFloat = 92
        public static let attachTileIcon: CGFloat = 26
        public static let attachTileIconGap: CGFloat = 8
        public static let attachTitleSize: CGFloat = 18
        public static let backgroundAlertDot: CGFloat = 6
        public static let backgroundCardGap: CGFloat = 16
        #if os(macOS)
        public static let backgroundCardHeaderPaddingY: CGFloat = 6
        #else
        public static let backgroundCardHeaderPaddingY: CGFloat = 14
        #endif
        public static let backgroundCardPaddingY: CGFloat = 6
        #if os(macOS)
        public static let backgroundLayerIndent: CGFloat = 16
        public static let backgroundPageGap: CGFloat = 16
        #else
        public static let backgroundLayerIndent: CGFloat = 20
        public static let backgroundPageGap: CGFloat = 20
        #endif
        public static let backgroundRowLineGap: CGFloat = 3
        #if os(macOS)
        public static let backgroundRowPaddingY: CGFloat = 6
        #else
        public static let backgroundRowPaddingY: CGFloat = 12
        #endif
        public static let backgroundSectionGap: CGFloat = 8
        #if os(macOS)
        public static let backgroundStepPaddingY: CGFloat = 6
        #else
        public static let backgroundStepPaddingY: CGFloat = 10
        #endif
        public static let backgroundTagPaddingX: CGFloat = 8
        public static let backgroundTagPaddingY: CGFloat = 3
        public static let backgroundTreeLineOpacity: CGFloat = 0.5
        public static let bubbleAnswerGap: CGFloat = 16
        #if os(macOS)
        public static let bubbleEdge: CGFloat = 28
        #else
        public static let bubbleEdge: CGFloat = 16
        #endif
        public static let bubbleGapLargestScale: CGFloat = 1.5
        public static let bubbleNewMatterGap: CGFloat = 28
        public static let bubbleOwnerShare: CGFloat = 0.78
        public static let bubblePaddingX: CGFloat = 14
        #if os(macOS)
        public static let bubblePaddingY: CGFloat = 8
        public static let bubbleRadius: CGFloat = 16
        #else
        public static let bubblePaddingY: CGFloat = 9
        public static let bubbleRadius: CGFloat = 20
        #endif
        public static let bubbleSameMatterGap: CGFloat = 8
        public static let bubbleTimePaddingY: CGFloat = 6
        public static let callBarGap: CGFloat = 3
        public static let callBarWidth: CGFloat = 3
        public static let callBars: CGFloat = 9
        public static let callCutEdge: CGFloat = 14
        public static let callWaveGap: CGFloat = 2
        public static let callWaveHeight: CGFloat = 14
        public static let cardGroupGap: CGFloat = 10
        public static let codeHeaderPaddingTop: CGFloat = 8
        #if os(macOS)
        public static let codePadding: CGFloat = 10
        public static let codeRadius: CGFloat = 8
        #else
        public static let codePadding: CGFloat = 12
        public static let codeRadius: CGFloat = 12
        #endif
        public static let composerSwapSeconds: CGFloat = 0.2
        public static let copiedToastLift: CGFloat = 10
        public static let copiedToastPaddingHorizontal: CGFloat = 14
        #if os(macOS)
        public static let copiedToastPaddingVertical: CGFloat = 5
        #else
        public static let copiedToastPaddingVertical: CGFloat = 7
        #endif
        public static let copiedToastSeconds: CGFloat = 1.2
        public static let drawingFade: CGFloat = 44
        public static let drawingRadius: CGFloat = 16
        public static let drawingStart: CGFloat = 0.7
        public static let drawingTallest: CGFloat = 2
        public static let drawingZoomGlyph: CGFloat = 16
        public static let edgeHaloRing: CGFloat = 16
        public static let edgeJump: CGFloat = 44
        public static let edgeJumpGap: CGFloat = 8
        public static let edgeLatestWithin: CGFloat = 60
        public static let edgeSoft: CGFloat = 22
        public static let emptyFadeSeconds: CGFloat = 0.4
        #if os(macOS)
        public static let emptyMark: CGFloat = 84
        #else
        public static let emptyMark: CGFloat = 120
        #endif
        public static let emptyWordmarkGap: CGFloat = 14
        #if os(macOS)
        public static let emptyWordmarkSize: CGFloat = 18
        public static let fileCardPadding: CGFloat = 9
        public static let fileTile: CGFloat = 32
        #else
        public static let emptyWordmarkSize: CGFloat = 22
        public static let fileCardPadding: CGFloat = 10
        public static let fileTile: CGFloat = 44
        #endif
        public static let fileTileLabelShrink: CGFloat = 0.7
        #if os(macOS)
        public static let fileTileRadius: CGFloat = 7
        #else
        public static let fileTileRadius: CGFloat = 10
        #endif
        public static let inputBottom: CGFloat = 30
        public static let inputDotInset: CGFloat = 6
        public static let inputDotMax: CGFloat = 48
        public static let inputFadeRise: CGFloat = 22
        public static let inputIconShare: CGFloat = 0.6875
        public static let inputInsetX: CGFloat = 16
        public static let inputKeyboardGap: CGFloat = 8
        public static let inputLines: CGFloat = 6
        public static let inputPressedOpacity: CGFloat = 0.75
        public static let inputPressedScale: CGFloat = 0.92
        public static let inputRadius: CGFloat = 22
        public static let inputTextBesideButton: CGFloat = 8
        public static let inputTextEdge: CGFloat = 16
        public static let inputTextInset: CGFloat = 10
        #if os(macOS)
        public static let inputTile: CGFloat = 56
        #else
        public static let inputTile: CGFloat = 68
        #endif
        public static let inputTileGap: CGFloat = 8
        #if os(macOS)
        public static let inputTileInset: CGFloat = 6
        public static let inputTileRemove: CGFloat = 16
        public static let inputTileRemoveIcon: CGFloat = 8
        #else
        public static let inputTileInset: CGFloat = 10
        public static let inputTileRemove: CGFloat = 20
        public static let inputTileRemoveIcon: CGFloat = 10
        #endif
        public static let inputTileRemoveInset: CGFloat = 4
        public static let inputTranscriptGap: CGFloat = 24
        public static let inputWaveFloor: CGFloat = 0.25
        public static let inputWaveSeconds: CGFloat = 0.1
        public static let inputWaveShare: CGFloat = 0.55
        public static let launchFadeSeconds: CGFloat = 0.25
        public static let launchSeconds: CGFloat = 0.6
        public static let launchSize: CGFloat = 160
        public static let liftCloseSeconds: CGFloat = 0.15
        public static let liftGap: CGFloat = 12
        public static let liftIconGap: CGFloat = 14
        public static let liftMargin: CGFloat = 16
        public static let liftMenuHeader: CGFloat = 34
        public static let liftMenuRadius: CGFloat = 22
        public static let liftMenuRow: CGFloat = 44
        public static let liftMenuWidth: CGFloat = 250
        public static let liftOpenSeconds: CGFloat = 0.25
        public static let liftPressDelay: CGFloat = 0.08
        public static let liftPressSeconds: CGFloat = 0.35
        public static let liftPressShrink: CGFloat = 8
        public static let liftReadySeconds: CGFloat = 0.15
        public static let listGap: CGFloat = 4
        public static let listMarkerGap: CGFloat = 6
        public static let liveActivityButton: CGFloat = 44
        public static let liveActivityIslandCircle: CGFloat = 36.67
        public static let liveActivityIslandMark: CGFloat = 18
        public static let liveActivityIslandTiny: CGFloat = 28
        public static let liveActivityIslandTinyScale: CGFloat = 0.7
        public static let liveActivityIslandTrailing: CGFloat = 52
        public static let liveActivityMark: CGFloat = 40
        public static let liveCalendarWidth: CGFloat = 320
        public static let liveCardPicture: CGFloat = 210
        public static let liveCardQuality: CGFloat = 50
        public static let liveCardRadius: CGFloat = 22
        public static let liveDoubleTapZoom: CGFloat = 2.5
        public static let liveHostRoom: CGFloat = 72
        public static let livePointsPerPagePixel: CGFloat = 2
        public static let liveQuality: CGFloat = 70
        public static let liveSpotPadding: CGFloat = 12
        public static let pickMenuGap: CGFloat = 14
        public static let pickedPhotoLine: CGFloat = 3
        public static let placeMapMeters: CGFloat = 600
        public static let puckBannerGap: CGFloat = 8
        public static let puckGrowSeconds: CGFloat = 0.3
        public static let puckLargestSize: CGFloat = 130
        public static let puckLine: CGFloat = 0.5
        public static let puckMark: CGFloat = 72
        public static let puckRestLargestSize: CGFloat = 78
        public static let puckRestSize: CGFloat = 52
        public static let puckSeeds: CGFloat = 105
        public static let puckSize: CGFloat = 87
        public static let puckTop: CGFloat = 6
        public static let quoteBar: CGFloat = 3
        public static let quoteGap: CGFloat = 10
        public static let replyBarWidth: CGFloat = 3
        public static let replyFlashOpacity: CGFloat = 0.18
        public static let replyFlashSeconds: CGFloat = 0.6
        public static let replyQuoteGap: CGFloat = 8
        public static let replyWordsFlashOwn: CGFloat = 0.45
        public static let replyWordsFlashSeconds: CGFloat = 1.6
        public static let sentPageGap: CGFloat = 16
        public static let sentPageIcon: CGFloat = 56
        public static let sentStripBorder: CGFloat = 2
        public static let sentStripGap: CGFloat = 4
        public static let sentStripTile: CGFloat = 44
        public static let sentTileColumns: CGFloat = 4
        public static let sentTileGap: CGFloat = 6
        #if os(macOS)
        public static let sentTileRadius: CGFloat = 10
        #else
        public static let sentTileRadius: CGFloat = 14
        #endif
        public static let sightButton: CGFloat = 44
        public static let sightButtonGap: CGFloat = 8
        public static let sightButtonIcon: CGFloat = 22
        public static let sightButtonInset: CGFloat = 10
        public static let sightEdge: CGFloat = 12
        public static let sightHeight: CGFloat = 330
        public static let sightMiniHeight: CGFloat = 150
        public static let sightMiniRadius: CGFloat = 20
        public static let sightMiniWidth: CGFloat = 112
        public static let sightRadius: CGFloat = 26
        public static let sightSeconds: CGFloat = 0.3
        public static let sightShare: CGFloat = 0.43
        public static let skillOffersMaxHeight: CGFloat = 264
        public static let skillTagIcon: CGFloat = 12
        public static let skillTagOnBubbleOpacity: CGFloat = 0.18
        public static let stepFieldLines: CGFloat = 6
        public static let stepOutputLines: CGFloat = 12
        #if os(macOS)
        public static let stepThumbHeight: CGFloat = 30
        public static let stepThumbWidth: CGFloat = 48
        #else
        public static let stepThumbHeight: CGFloat = 40
        public static let stepThumbWidth: CGFloat = 64
        #endif
        public static let swipeReplyArrow: CGFloat = 32
        public static let swipeReplyGive: CGFloat = 0.2
        public static let swipeReplyNeed: CGFloat = 60
        public static let swipeReplySlack: CGFloat = 12
        public static let tableColumnGap: CGFloat = 16
        #if os(macOS)
        public static let tableFontSize: CGFloat = 13
        #else
        public static let tableFontSize: CGFloat = 15
        #endif
        public static let tableLabelGap: CGFloat = 12
        public static let tableRecordPadding: CGFloat = 10
        #if os(macOS)
        public static let tableRowPadding: CGFloat = 6
        #else
        public static let tableRowPadding: CGFloat = 8
        #endif
        public static let uploadRingSize: CGFloat = 38
        public static let uploadRingStroke: CGFloat = 3
        public static let uploadTrackOpacity: CGFloat = 0.35
        public static let uploadVeilOpacity: CGFloat = 0.42
        public static let whyCardRadius: CGFloat = 12
        public static let whyCollapseDelayMs: CGFloat = 450
    }

    public enum Her {
        public static let diffDigitWidth: CGFloat = 8
        public static let diffImageRadius: CGFloat = 12
        public static let heroAvatar: CGFloat = 60
        public static let heroAvatarRadius: CGFloat = 30
        public static let heroFadeStart: CGFloat = 0.6
        public static let heroGap: CGFloat = 6
        public static let heroMark: CGFloat = 49
        public static let heroPaddingTop: CGFloat = 18
        public static let heroPaddingHorizontal: CGFloat = 0
        public static let heroPaddingBottom: CGFloat = 4
        public static let heroWordmarkSize: CGFloat = 24
        public static let pageGap: CGFloat = 18
        public static let pagePaddingTop: CGFloat = 58
        public static let pagePaddingHorizontal: CGFloat = 16
        public static let pagePaddingBottom: CGFloat = 40
        public static let pillPaddingX: CGFloat = 24
        public static let rowSubtitleGap: CGFloat = 2
        public static let rowSymbolWidth: CGFloat = 28
        public static let rowTileRadius: CGFloat = 10
        public static let titleAvatar: CGFloat = 24
        public static let titleMark: CGFloat = 20
    }

    public enum Avatar {
        #if os(macOS)
        public static let backgroundPillFontSize: CGFloat = 12
        public static let backgroundPillGap: CGFloat = 6
        public static let backgroundPillHeight: CGFloat = 26
        #else
        public static let backgroundPillFontSize: CGFloat = 14
        public static let backgroundPillGap: CGFloat = 8
        public static let backgroundPillHeight: CGFloat = 36
        #endif
        public static let backgroundPillMarginTop: CGFloat = 12
        #if os(macOS)
        public static let backgroundPillPaddingLeft: CGFloat = 10
        #else
        public static let backgroundPillPaddingLeft: CGFloat = 14
        #endif
        public static let backgroundPillPaddingRight: CGFloat = 8
        #if os(macOS)
        public static let backgroundPillRadius: CGFloat = 13
        #else
        public static let backgroundPillRadius: CGFloat = 18
        #endif
        public static let busyGlowInset: CGFloat = -14
        public static let busyGlowOpacityMin: CGFloat = 0.45
        public static let busyGlowOpacityMax: CGFloat = 0.95
        public static let busyGlowScaleMin: CGFloat = 0.92
        public static let busyGlowScaleMax: CGFloat = 1.14
        public static let busyGlowSeconds: CGFloat = 2.4
        public static let mark: CGFloat = 38
        public static let radius: CGFloat = 24
        public static let size: CGFloat = 48
        public static let top: CGFloat = 52
        public static let wordmarkGap: CGFloat = 3
        public static let wordmarkLineHeight: CGFloat = 1.1
        public static let wordmarkSize: CGFloat = 18
    }

    public enum Options {
        public static let chosenCaptionGap: CGFloat = 4
        public static let chosenCaptionInset: CGFloat = 8
        public static let dash: CGFloat = 2.5
        #if os(macOS)
        public static let gap: CGFloat = 6
        public static let height: CGFloat = 30
        public static let icon: CGFloat = 14
        #else
        public static let gap: CGFloat = 8
        public static let height: CGFloat = 44
        public static let icon: CGFloat = 16
        #endif
        public static let iconGap: CGFloat = 8
        public static let labelInsetX: CGFloat = 14
        public static let labelInsetY: CGFloat = 8
        public static let lineWidth: CGFloat = 1.2
        #if os(macOS)
        public static let paddingVertical: CGFloat = 6
        public static let paddingHorizontal: CGFloat = 14
        public static let radius: CGFloat = 15
        #else
        public static let paddingVertical: CGFloat = 10
        public static let paddingHorizontal: CGFloat = 16
        public static let radius: CGFloat = 22
        #endif
        public static let staleOpacity: CGFloat = 0.42
    }

    public enum Allowance {
        public static let actionsGap: CGFloat = 14
        public static let footInset: CGFloat = 6
        public static let lockedOpacity: CGFloat = 0.5
        public static let noteGap: CGFloat = 8
        public static let pageGap: CGFloat = 20
        public static let segmentGap: CGFloat = 3
        #if os(macOS)
        public static let segmentHeight: CGFloat = 26
        public static let segmentInset: CGFloat = 2
        #else
        public static let segmentHeight: CGFloat = 38
        public static let segmentInset: CGFloat = 3
        #endif
    }

    public enum BubbleOwnerPresets {
        public static let all: [BubbleOwnerPreset] = [
            BubbleOwnerPreset(id: "sunflower", titleZh: "向日葵金", titleJa: "ひまわり", titleEn: "Sunflower", bubble: PaletteToken(light: RGBA(red: 154 / 255, green: 98 / 255, blue: 0 / 255, alpha: 1), dark: RGBA(red: 154 / 255, green: 98 / 255, blue: 0 / 255, alpha: 1)), onBubble: PaletteToken(light: RGBA(red: 252 / 255, green: 252 / 255, blue: 251 / 255, alpha: 1), dark: RGBA(red: 252 / 255, green: 252 / 255, blue: 251 / 255, alpha: 1))),
            BubbleOwnerPreset(id: "graphite", titleZh: "石墨灰", titleJa: "グラファイト", titleEn: "Graphite", bubble: PaletteToken(light: RGBA(red: 63 / 255, green: 63 / 255, blue: 61 / 255, alpha: 1), dark: RGBA(red: 85 / 255, green: 85 / 255, blue: 79 / 255, alpha: 1)), onBubble: PaletteToken(light: RGBA(red: 252 / 255, green: 252 / 255, blue: 251 / 255, alpha: 1), dark: RGBA(red: 252 / 255, green: 252 / 255, blue: 251 / 255, alpha: 1))),
            BubbleOwnerPreset(id: "moss", titleZh: "苔绿", titleJa: "モス", titleEn: "Moss", bubble: PaletteToken(light: RGBA(red: 74 / 255, green: 107 / 255, blue: 58 / 255, alpha: 1), dark: RGBA(red: 74 / 255, green: 107 / 255, blue: 58 / 255, alpha: 1)), onBubble: PaletteToken(light: RGBA(red: 252 / 255, green: 252 / 255, blue: 251 / 255, alpha: 1), dark: RGBA(red: 252 / 255, green: 252 / 255, blue: 251 / 255, alpha: 1))),
            BubbleOwnerPreset(id: "ocean", titleZh: "海蓝", titleJa: "オーシャン", titleEn: "Ocean", bubble: PaletteToken(light: RGBA(red: 47 / 255, green: 95 / 255, blue: 143 / 255, alpha: 1), dark: RGBA(red: 47 / 255, green: 95 / 255, blue: 143 / 255, alpha: 1)), onBubble: PaletteToken(light: RGBA(red: 252 / 255, green: 252 / 255, blue: 251 / 255, alpha: 1), dark: RGBA(red: 252 / 255, green: 252 / 255, blue: 251 / 255, alpha: 1))),
            BubbleOwnerPreset(id: "plum", titleZh: "梅紫", titleJa: "プラム", titleEn: "Plum", bubble: PaletteToken(light: RGBA(red: 122 / 255, green: 74 / 255, blue: 122 / 255, alpha: 1), dark: RGBA(red: 122 / 255, green: 74 / 255, blue: 122 / 255, alpha: 1)), onBubble: PaletteToken(light: RGBA(red: 252 / 255, green: 252 / 255, blue: 251 / 255, alpha: 1), dark: RGBA(red: 252 / 255, green: 252 / 255, blue: 251 / 255, alpha: 1))),
            BubbleOwnerPreset(id: "terracotta", titleZh: "陶土红", titleJa: "テラコッタ", titleEn: "Terracotta", bubble: PaletteToken(light: RGBA(red: 160 / 255, green: 80 / 255, blue: 47 / 255, alpha: 1), dark: RGBA(red: 160 / 255, green: 80 / 255, blue: 47 / 255, alpha: 1)), onBubble: PaletteToken(light: RGBA(red: 252 / 255, green: 252 / 255, blue: 251 / 255, alpha: 1), dark: RGBA(red: 252 / 255, green: 252 / 255, blue: 251 / 255, alpha: 1))),
        ]
    }

    public enum TypeScale {
        #if os(macOS)
        public static let answer = TypeToken(size: 14, weight: 400, lineHeight: 14 * 1.6, face: .system, tracking: 0)
        public static let badge = TypeToken(size: 11, weight: 700, lineHeight: nil, face: .system, tracking: 0)
        public static let body = TypeToken(size: 13, weight: 400, lineHeight: 13 * 1.4, face: .system, tracking: 0)
        public static let bubble = TypeToken(size: 14, weight: 400, lineHeight: 14 * 1.6, face: .system, tracking: 0)
        public static let caption = TypeToken(size: 11, weight: 400, lineHeight: 11 * 1.4, face: .system, tracking: 0)
        public static let emptyTitle = TypeToken(size: 17, weight: 600, lineHeight: nil, face: .system, tracking: 0)
        public static let groupLabel = TypeToken(size: 11, weight: 600, lineHeight: nil, face: .system, tracking: 0)
        #else
        public static let answer = TypeToken(size: 16, weight: 400, lineHeight: 16 * 1.6, face: .system, tracking: 0)
        public static let badge = TypeToken(size: 12, weight: 700, lineHeight: nil, face: .system, tracking: 0)
        public static let body = TypeToken(size: 17, weight: 400, lineHeight: 17 * 1.35, face: .system, tracking: 0)
        public static let bubble = TypeToken(size: 16, weight: 400, lineHeight: 16 * 1.5, face: .system, tracking: 0)
        public static let caption = TypeToken(size: 13, weight: 400, lineHeight: 13 * 1.4, face: .system, tracking: 0)
        public static let emptyTitle = TypeToken(size: 24, weight: 600, lineHeight: nil, face: .system, tracking: 0)
        public static let groupLabel = TypeToken(size: 15, weight: 400, lineHeight: nil, face: .system, tracking: 0)
        #endif
        public static let macAnswer = TypeToken(size: 14, weight: 400, lineHeight: 14 * 1.6, face: .system, tracking: 0)
        public static let macButtonSmall = TypeToken(size: 13, weight: 400, lineHeight: nil, face: .system, tracking: 0)
        public static let macChecklistTitle = TypeToken(size: 15, weight: 600, lineHeight: 15 * 1.4, face: .system, tracking: 0)
        public static let macChip = TypeToken(size: 12, weight: 400, lineHeight: nil, face: .system, tracking: 0)
        public static let macDetailTitle = TypeToken(size: 20, weight: 600, lineHeight: 20 * 1.35, face: .system, tracking: 0)
        public static let macInput = TypeToken(size: 18, weight: 400, lineHeight: nil, face: .system, tracking: 0)
        public static let macLabel = TypeToken(size: 11, weight: 600, lineHeight: nil, face: .system, tracking: 0)
        public static let macRow = TypeToken(size: 13, weight: 400, lineHeight: nil, face: .system, tracking: 0)
        public static let macSetting = TypeToken(size: 13, weight: 400, lineHeight: nil, face: .system, tracking: 0)
        public static let macSmall = TypeToken(size: 11, weight: 400, lineHeight: nil, face: .system, tracking: 0)
        public static let macToolbarTitle = TypeToken(size: 15, weight: 600, lineHeight: nil, face: .system, tracking: 0)
        #if os(macOS)
        public static let navTitle = TypeToken(size: 13, weight: 600, lineHeight: nil, face: .system, tracking: 0)
        public static let offlineBanner = TypeToken(size: 12, weight: 400, lineHeight: nil, face: .system, tracking: 0)
        public static let option = TypeToken(size: 13, weight: 400, lineHeight: 13 * 1.35, face: .system, tracking: 0)
        public static let rowAction = TypeToken(size: 13, weight: 600, lineHeight: nil, face: .system, tracking: 0)
        public static let secondary = TypeToken(size: 12, weight: 400, lineHeight: 12 * 1.45, face: .system, tracking: 0)
        public static let senseTime = TypeToken(size: 12, weight: 600, lineHeight: nil, face: .rounded, tracking: 0)
        public static let senseTitle = TypeToken(size: 20, weight: 600, lineHeight: 20 * 1.35, face: .system, tracking: 0)
        public static let sheetTitle = TypeToken(size: 15, weight: 700, lineHeight: nil, face: .system, tracking: 0)
        public static let title1 = TypeToken(size: 26, weight: 700, lineHeight: 32, face: .system, tracking: 0)
        #else
        public static let navTitle = TypeToken(size: 17, weight: 600, lineHeight: nil, face: .system, tracking: 0)
        public static let offlineBanner = TypeToken(size: 14, weight: 400, lineHeight: nil, face: .system, tracking: 0)
        public static let option = TypeToken(size: 15, weight: 400, lineHeight: 15 * 1.35, face: .system, tracking: 0)
        public static let rowAction = TypeToken(size: 15, weight: 600, lineHeight: nil, face: .system, tracking: 0)
        public static let secondary = TypeToken(size: 15, weight: 400, lineHeight: 15 * 1.45, face: .system, tracking: 0)
        public static let senseTime = TypeToken(size: 15, weight: 600, lineHeight: nil, face: .rounded, tracking: 0)
        public static let senseTitle = TypeToken(size: 26, weight: 600, lineHeight: 26 * 1.4, face: .system, tracking: 0)
        public static let sheetTitle = TypeToken(size: 18, weight: 700, lineHeight: nil, face: .system, tracking: 0)
        public static let title1 = TypeToken(size: 34, weight: 700, lineHeight: 44, face: .system, tracking: 0)
        #endif
        public static let watchAnswer = TypeToken(size: 16, weight: 400, lineHeight: nil, face: .system, tracking: 0)
        public static let watchAnswerStrong = TypeToken(size: 16, weight: 600, lineHeight: nil, face: .rounded, tracking: 0)
        public static let watchButton = TypeToken(size: 16, weight: 500, lineHeight: nil, face: .rounded, tracking: 0)
        public static let watchCaption = TypeToken(size: 12, weight: 400, lineHeight: nil, face: .system, tracking: 0)
        public static let watchFootnote = TypeToken(size: 13, weight: 400, lineHeight: nil, face: .system, tracking: 0)
        public static let watchNumber = TypeToken(size: 34, weight: 700, lineHeight: nil, face: .rounded, tracking: 0)
        public static let watchSentence = TypeToken(size: 17, weight: 600, lineHeight: nil, face: .rounded, tracking: 0)
        public static let watchTime = TypeToken(size: 13, weight: 600, lineHeight: nil, face: .rounded, tracking: 0)
    }
}
