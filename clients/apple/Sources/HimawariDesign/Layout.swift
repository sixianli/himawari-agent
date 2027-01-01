import SwiftUI

private func pageType(phone: CGFloat, mac: CGFloat, weight: CGFloat, line: CGFloat? = nil, face: TypeFace = .system, tracking: CGFloat = 0) -> TypeToken {
    #if os(macOS)
    let size = mac
    #else
    let size = phone
    #endif
    return TypeToken(size: size, weight: weight, lineHeight: line.map { size * $0 }, face: face, tracking: tracking)
}

public enum PageLayout {
    public static let firstGroupTop: CGFloat = 8
    public static let closeSectionGap: CGFloat = 8
    public static let pictureSide: CGFloat = 130
    public static let pictureEdge: CGFloat = 0.5
    public static let captionGap: CGFloat = 3
    public static let photoGap: CGFloat = 2
    public static let fileThumbnail: CGFloat = 44
    public static let fileThumbnailRadius: CGFloat = 8
    public static let dayMapHeight: CGFloat = 200
    public static let placeMapHeight: CGFloat = 130
    public static let placeMapMeters: Double = 400
    public static let routeWidth: CGFloat = 4
    public static let timeColumn: CGFloat = 48
    public static let timeGap: CGFloat = 8
    public static let mapDot: CGFloat = 24
    public static let mapDotEdge: CGFloat = 2
}

public enum TasksLayout {
    public static let headingTop: CGFloat = 12
    public static let columnGap: CGFloat = 8
    public static let lineGap: CGFloat = 2
    public static let kindGap: CGFloat = 5
    public static let rowInset: CGFloat = 8
    public static let dayTop: CGFloat = 6
    public static let kindIconShare: CGFloat = 1
    public static let doneIconShare: CGFloat = 1.1
    public static let doneGap: CGFloat = 12
    public static let liveDot: CGFloat = 8
    public static let stopDot: CGFloat = 30
    public static let doorGap: CGFloat = 10
    public static let ringWidth: CGFloat = 2
    public static let ringOut: CGFloat = 2
    public static let ringShare: CGFloat = 0.5
    public static let ringSeconds: Double = 1.5
    public static let nameLines = 2
}

public enum HerLayout {
    public static let portraitSide: CGFloat = 64
    public static let portraitGap: CGFloat = 6
}

public enum LookLayout {
    public static let pencilSide: CGFloat = 24
    public static let pencilIcon: CGFloat = 14
    public static let pencilRim: CGFloat = 2
    public static let pickSide: CGFloat = 76
    public static let pickGap: CGFloat = 12
    public static let pickNameGap: CGFloat = 8
    public static let pickRing: CGFloat = 3
    public static let pickLine: CGFloat = 1
    public static let pickPixels = 228
    public static let sheetHeight: CGFloat = 190
    public static let firstSide: CGFloat = 270
    public static let firstGap: CGFloat = 24
    public static let makeHeight: CGFloat = 74
    public static let shutter: CGFloat = 74
    public static let shutterRim: CGFloat = 3
    public static let shutterGap: CGFloat = 4
    public static let aimWidth: CGFloat = 2.5
    public static let aimRadius: CGFloat = 26
    public static let aimStart: CGFloat = 0.18
    public static let aimShare: CGFloat = 0.64
    public static let photoShareBesideLargeText: CGFloat = 0.5
    public static let blur: CGFloat = 7
    public static let dimmed: Double = 0.5
    public static let bornSeconds: Double = 0.8
    public static let centredStart: CGFloat = 0.1
    public static let centredShare: CGFloat = 0.8
    public static let figurePixels = 720
}

public enum ButtonPairLayout {
    public static let gap: CGFloat = 8
}

public enum DeveloperLayout {
    public static let tileRadius: CGFloat = 26
    public static let tileGap: CGFloat = 12
    public static let tilePadding: CGFloat = 16
    public static let tileSparkHeight: CGFloat = 44
    public static let columnsChartHeight: CGFloat = 150
    public static let columnWidth: CGFloat = 0.62
    public static let columnRadius: CGFloat = 4
    public static let columnStackGap: CGFloat = 2
    public static let scatterChartHeight: CGFloat = 210
    public static let dotSide: CGFloat = 9
    public static let dotPickedSide: CGFloat = 14
    public static let dotStroke: CGFloat = 2
    public static let dotReach: CGFloat = 44
    public static let legendDotStroke: CGFloat = 1.5
    public static let shareBarHeight: CGFloat = 8
    public static let shareBarMinimum: CGFloat = 2
    public static let shareBarRadius: CGFloat = 4
    public static let shareBarTop: CGFloat = 5
    public static let lineWidth: CGFloat = 2
    public static let faded: Double = 0.35
}

public enum ManageLayout {
    public enum DetailSheetShape {
        public static let cornerRadius: CGFloat = 36
    }

    public enum SettingsSheet {
        public static let pageGap: CGFloat = 20
        public static let cardListGap: CGFloat = 14
        public static let headerButton: CGFloat = 48
        public static let groupGap: CGFloat = 10
        public static let groupLabelPadding: CGFloat = 16
        public static let rowsPaddingHorizontal: CGFloat = 20
        public static let rowPaddingVertical: CGFloat = 11
        public static let rowGap: CGFloat = 14
        public static let rowTextGap: CGFloat = 2
        public static let rowValue = pageType(phone: 17, mac: 13, weight: 400, line: 1.35)
    }

    public enum VaultSheet {
        public static let gap: CGFloat = 20
        public static let formGap: CGFloat = 16
        public static let buttonHeight: CGFloat = 52
        public static let buttonGap: CGFloat = 10
        public static let tagPaddingHorizontal: CGFloat = 8
        public static let tagPaddingVertical: CGFloat = 2
        public static let tile: CGFloat = 44
        public static let tileRadius: CGFloat = 12
        public static let warningIcon: CGFloat = 56
        public static let warningTop: CGFloat = 24
        public static let fieldMinHeight: CGFloat = 52
        public static let itemTitle = pageType(phone: 20, mac: 15, weight: 700)
        public static let warningTitle = pageType(phone: 24, mac: 17, weight: 700, line: 1.35)
        public static let note = pageType(phone: 13, mac: 11, weight: 400, line: 1.5)
    }

    public enum DeviceSheet {
        public static let rowGap: CGFloat = 16
        public static let rowTextGap: CGFloat = 10
        public static let addLinkPadding: CGFloat = 20
        public static let linkMinHeight: CGFloat = 44
        public static let detailGap: CGFloat = 22
        public static let buttonGap: CGFloat = 8
        public static let askTitle = pageType(phone: 24, mac: 17, weight: 600, line: 1.45)
        public static let hint = pageType(phone: 17, mac: 13, weight: 400, line: 1.5)
    }

}

public enum SignInLayout {
    public static let macWindowWidth: CGFloat = 460
    public static let macWindowHeight: CGFloat = 560
}
