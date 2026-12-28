import SwiftUI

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

public enum HerLayout {
    public static let portraitSide: CGFloat = 64
    public static let portraitGap: CGFloat = 6
    public static let latestFileHeight: CGFloat = 52
    public static let latestFileRadius: CGFloat = 10
    public static let latestFileGap: CGFloat = 10
    public static let latestFileNameGap: CGFloat = 6
    public static let latestFilesLeading: CGFloat = 36
    public static let latestFilesInsets = EdgeInsets(top: 0, leading: 16, bottom: 8, trailing: 16)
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
        public static let rowValue = TypeToken(size: 17, weight: 400, lineHeight: 17 * 1.35, face: .system, tracking: 0)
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
        public static let itemTitle = TypeToken(size: 20, weight: 700, lineHeight: nil, face: .system, tracking: 0)
        public static let warningTitle = TypeToken(size: 24, weight: 700, lineHeight: 24 * 1.35, face: .system, tracking: 0)
        public static let note = TypeToken(size: 13, weight: 400, lineHeight: 13 * 1.5, face: .system, tracking: 0)
    }

    public enum DeviceSheet {
        public static let rowGap: CGFloat = 16
        public static let rowTextGap: CGFloat = 10
        public static let addLinkPadding: CGFloat = 20
        public static let linkMinHeight: CGFloat = 44
        public static let detailGap: CGFloat = 22
        public static let buttonGap: CGFloat = 8
        public static let askTitle = TypeToken(size: 24, weight: 600, lineHeight: 24 * 1.45, face: .system, tracking: 0)
        public static let hint = TypeToken(size: 17, weight: 400, lineHeight: 17 * 1.5, face: .system, tracking: 0)
    }

}

public enum SignInLayout {
    public static let macWindowWidth: CGFloat = 460
    public static let macWindowHeight: CGFloat = 560
}
