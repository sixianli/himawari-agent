import Foundation
import SwiftUI
#if canImport(UIKit)
import UIKit
#else
import AppKit
#endif

public enum IconName: String, CaseIterable, Sendable {
    case addressBook = "address-book"
    case addressBookLarge = "address-book-large"
    case affiliate
    case alarm
    case alertCircle = "alert-circle"
    case alertCircleLarge = "alert-circle-large"
    case alertTriangle = "alert-triangle"
    case appWindow = "app-window"
    case apps
    case arrowBackUp = "arrow-back-up"
    case arrowsMaximize = "arrows-maximize"
    case arrowsMinimize = "arrows-minimize"
    case arrowUp = "arrow-up"
    case arrowUpRight = "arrow-up-right"
    case bell
    case bolt
    case book
    case brain
    case brandSafari = "brand-safari"
    case brandSafariLarge = "brand-safari-large"
    case calculator
    case calendar
    case calendarLarge = "calendar-large"
    case camera
    case car
    case check
    case clipboard
    case clipboardLarge = "clipboard-large"
    case clipboardList = "clipboard-list"
    case chevronDown = "chevron-down"
    case chevronLeft = "chevron-left"
    case chevronRight = "chevron-right"
    case circleCheck = "circle-check"
    case clock
    case compass
    case cloud
    case code
    case cornerDownRight = "corner-down-right"
    case creditCard = "credit-card"
    case currentLocation = "current-location"
    case deviceLaptop = "device-laptop"
    case deviceMobile = "device-mobile"
    case deviceMobilePlain = "device-mobile-plain"
    case deviceWatch = "device-watch"
    case download
    case ear
    case earLarge = "ear-large"
    case eye
    case faceId = "face-id"
    case filePencil = "file-pencil"
    case fileArchive = "file-zip"
    case fileAudio = "file-music"
    case fileCode = "file-code"
    case fileGeneric = "file"
    case fileHtml = "file-type-html"
    case filePdf = "file-type-pdf"
    case filePlain = "file-type-txt"
    case filePresentation = "presentation"
    case fileVideo = "movie"
    case fileSpreadsheet = "file-spreadsheet"
    case fileText = "file-text"
    case fingerprint
    case flower
    case folder
    case folderSymlink = "folder-symlink"
    case gitPullRequest = "git-pull-request"
    case handStop = "hand-stop"
    case heartbeat
    case heartbeatLarge = "heartbeat-large"
    case history
    case hourglass
    case infoCircle = "info-circle"
    case homeBolt = "home-bolt"
    case key
    case keyboard
    case listCheck = "list-check"
    case lock
    case mail
    case mapPin = "map-pin"
    case mapPinLarge = "map-pin-large"
    case message
    case message2 = "message-2"
    case messagePlus = "message-plus"
    case microphone
    case microphoneOff = "microphone-off"
    case number1 = "number-1"
    case number2 = "number-2"
    case number3 = "number-3"
    case pencil
    case pencilPlus = "pencil-plus"
    case phone
    case phoneOff = "phone-off"
    case photo
    case photoLarge = "photo-large"
    case plane
    case playerPause = "player-pause"
    case playerStop = "player-stop"
    case stop
    case plus
    case point
    case qrcodeOff = "qrcode-off"
    case receipt
    case refresh
    case scan
    case search
    case send
    case server
    case serverLarge = "server-large"
    case share2 = "share-2"
    case settings
    case shieldCheck = "shield-check"
    case shieldLock = "shield-lock"
    case stack2 = "stack-2"
    case subtask
    case table
    case terminal2 = "terminal-2"
    case thinking
    case puzzle
    case train
    case upload
    case trash
    case user
    case users
    case video
    case volume
    case volumeOff = "volume-off"
    case walk
    case waveform
    case working
    case world
    case worldSearch = "world-search"
    case x

    public static let systemGlyphs: Set<IconName> = [
        .arrowUp, .arrowUpRight, .chevronDown, .chevronLeft, .chevronRight, .playerPause, .playerStop, .point, .send, .stop, .waveform, .working, .x,
    ]

    public static let tabler: Set<IconName> = Set(allCases).subtracting(systemGlyphs)

    public var drawnFromTabler: Bool { Self.tabler.contains(self) }

    public var weight: Font.Weight {
        switch self {
        case .chevronDown, .chevronLeft, .chevronRight, .arrowUp, .arrowUpRight, .x: .semibold
        default: .regular
        }
    }

    public var symbol: String {
        switch self {
        case .addressBook: "person.text.rectangle"
        case .addressBookLarge: "person.text.rectangle"
        case .affiliate: "point.3.connected.trianglepath.dotted"
        case .alarm: "alarm"
        case .alertCircle: "exclamationmark.circle"
        case .alertCircleLarge: "exclamationmark.circle"
        case .alertTriangle: "exclamationmark.triangle"
        case .appWindow: "macwindow"
        case .apps: "square.grid.2x2"
        case .arrowBackUp: "arrow.uturn.backward"
        case .arrowsMaximize: "arrow.up.left.and.arrow.down.right"
        case .arrowsMinimize: "arrow.down.right.and.arrow.up.left"
        case .arrowUp: "arrow.up"
        case .arrowUpRight: "arrow.up.right"
        case .bell: "bell"
        case .bolt: "bolt"
        case .book: "book"
        case .brain: "brain"
        case .brandSafari: "safari"
        case .brandSafariLarge: "safari"
        case .calculator: "plus.forwardslash.minus"
        case .calendar: "calendar"
        case .calendarLarge: "calendar"
        case .camera: "camera"
        case .car: "car"
        case .check: "checkmark"
        case .clipboard: "clipboard"
        case .clipboardLarge: "clipboard"
        case .clipboardList: "list.clipboard"
        case .chevronDown: "chevron.down"
        case .chevronLeft: "chevron.left"
        case .chevronRight: "chevron.right"
        case .circleCheck: "checkmark.circle"
        case .clock: "clock"
        case .compass: "location.north.line"
        case .cloud: "cloud"
        case .code: "chevron.left.forwardslash.chevron.right"
        case .cornerDownRight: "arrow.turn.down.right"
        case .creditCard: "creditcard"
        case .currentLocation: "location"
        case .deviceLaptop: "laptopcomputer"
        case .deviceMobile: "iphone"
        case .deviceMobilePlain: "iphone"
        case .deviceWatch: "applewatch"
        case .download: "arrow.down.circle"
        case .ear: "ear"
        case .earLarge: "ear"
        case .eye: "eye"
        case .faceId: "faceid"
        case .filePencil: "square.and.pencil"
        case .fileArchive: "archivebox"
        case .fileAudio: "waveform"
        case .fileCode: "chevron.left.forwardslash.chevron.right"
        case .fileGeneric: "doc"
        case .fileHtml: "globe"
        case .filePdf: "doc.richtext"
        case .filePlain: "doc.plaintext"
        case .filePresentation: "rectangle.on.rectangle"
        case .fileVideo: "film"
        case .fileSpreadsheet: "tablecells"
        case .fileText: "doc.text"
        case .fingerprint: "touchid"
        case .flower: "camera.macro"
        case .folder: "folder"
        case .folderSymlink: "folder.badge.person.crop"
        case .gitPullRequest: "arrow.triangle.pull"
        case .handStop: "hand.raised"
        case .heartbeat: "waveform.path.ecg"
        case .heartbeatLarge: "waveform.path.ecg"
        case .history: "clock.arrow.circlepath"
        case .hourglass: "hourglass"
        case .infoCircle: "info.circle"
        case .homeBolt: "homekit"
        case .key: "key"
        case .keyboard: "keyboard"
        case .listCheck: "checklist"
        case .lock: "lock"
        case .mail: "envelope"
        case .mapPin: "mappin"
        case .mapPinLarge: "mappin"
        case .message: "message"
        case .message2: "text.bubble"
        case .messagePlus: "plus.message"
        case .microphone: "mic"
        case .microphoneOff: "mic.slash"
        case .number1: "1.circle"
        case .number2: "2.circle"
        case .number3: "3.circle"
        case .pencil: "pencil"
        case .pencilPlus: "pencil.line"
        case .phone: "phone"
        case .phoneOff: "phone.down"
        case .photo: "photo"
        case .photoLarge: "photo"
        case .plane: "airplane"
        case .playerPause: "pause.fill"
        case .playerStop: "stop.fill"
        case .stop: "stop"
        case .plus: "plus"
        case .point: "circle.fill"
        case .qrcodeOff: "qrcode"
        case .receipt: "list.bullet.rectangle.portrait"
        case .refresh: "arrow.clockwise"
        case .scan: "viewfinder"
        case .search: "magnifyingglass"
        case .send: "paperplane"
        case .server: "server.rack"
        case .serverLarge: "server.rack"
        case .share2: "square.and.arrow.up"
        case .settings: "gearshape"
        case .shieldCheck: "checkmark.shield"
        case .shieldLock: "lock.shield"
        case .stack2: "square.stack"
        case .subtask: "list.bullet.indent"
        case .table: "tablecells"
        case .terminal2: "apple.terminal"
        case .puzzle: "puzzlepiece"
        case .thinking: "hurricane"
        case .train: "tram"
        case .upload: "arrow.up.circle"
        case .trash: "trash"
        case .user: "person"
        case .users: "person.2"
        case .video: "video"
        case .volume: "speaker.wave.2"
        case .volumeOff: "speaker.slash"
        case .walk: "figure.walk"
        case .waveform: "waveform"
        case .working: "ellipsis"
        case .world: "globe"
        case .worldSearch: "text.magnifyingglass"
        case .x: "xmark"
        }
    }
}

public struct Icon: View {
    private let name: IconName
    private let size: CGFloat
    private let words: TypeToken?

    public init(_ name: IconName, size: CGFloat = 26) {
        self.name = name
        self.size = size
        words = nil
    }

    public init(_ name: IconName, share: CGFloat, of words: TypeToken) {
        self.name = name
        size = words.size * share
        self.words = words
    }

    public var body: some View {
        Group {
            if name.drawnFromTabler {
                ScaledTablerIcon(name: name.rawValue, size: size, textStyle: textStyle)
            } else {
                ScaledSymbol(symbol: name.symbol, weight: name.weight, size: size, textStyle: textStyle)
            }
        }
        .dynamicTypeSize(...(words == nil ? DynamicTypeSize.xxxLarge : .accessibility5))
        .accessibilityHidden(true)
    }

    private var textStyle: Font.TextStyle { words?.textStyle ?? .body }
}

#if os(macOS)
extension Icon {
    public static func forTab(_ name: IconName) -> Image {
        name.drawnFromTabler ? Image(name.rawValue, bundle: .module).renderingMode(.template) : Image(systemName: name.symbol)
    }
}
#endif

public struct RowChevron: View {
    public init() {}

    public var body: some View {
        Icon(.chevronRight, size: DesignTokens.IconSize.chevron)
            .foregroundStyle(Self.color)
    }

    #if canImport(UIKit)
    private static let color = Color(uiColor: .tertiaryLabel)
    #else
    private static let color = Color(nsColor: .tertiaryLabelColor)
    #endif
}

public struct RowIcon: View {
    public static let size = DesignTokens.IconSize.listRow

    private let name: IconName
    private let color: Color

    public init(_ name: IconName) {
        self.init(name, statusColor: DesignTokens.Colors.rowIcon.color)
    }

    public init(_ name: IconName, statusColor: Color) {
        self.name = name
        color = statusColor
    }

    public var body: some View {
        RowIconGlyph(name: name, color: color)
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            .accessibilityHidden(true)
    }
}

struct RowIconGlyph: View {
    let name: IconName
    let color: Color
    @ScaledMetric(relativeTo: .body) private var unit: CGFloat = 1

    var body: some View {
        let side = RowIcon.size * unit
        Image(name.rawValue, bundle: .module)
            .renderingMode(.template)
            .resizable()
            .frame(width: side, height: side)
            .foregroundStyle(color)
    }
}

struct ScaledTablerIcon: View {
    let name: String
    let size: CGFloat
    @ScaledMetric private var unit: CGFloat

    init(name: String, size: CGFloat, textStyle: Font.TextStyle) {
        self.name = name
        self.size = size
        _unit = ScaledMetric(wrappedValue: 1, relativeTo: textStyle)
    }

    var body: some View {
        Image(name, bundle: .module)
            .renderingMode(.template)
            .resizable()
            .scaledToFit()
            .frame(width: size * unit, height: size * unit)
    }
}

struct ScaledSymbol: View {
    static let glyphShare: CGFloat = 0.82

    let symbol: String
    let weight: Font.Weight
    let size: CGFloat
    @ScaledMetric private var unit: CGFloat

    init(symbol: String, weight: Font.Weight, size: CGFloat, textStyle: Font.TextStyle) {
        self.symbol = symbol
        self.weight = weight
        self.size = size
        _unit = ScaledMetric(wrappedValue: 1, relativeTo: textStyle)
    }

    var body: some View {
        Image(systemName: symbol)
            .font(.system(size: size * unit * Self.glyphShare, weight: weight))
            .symbolRenderingMode(.monochrome)
            .frame(width: size * unit, height: size * unit)
    }
}

extension Label where Title == WholeTitle, Icon == Image {
    public init(wholeTitle: String, systemImage: String) {
        self.init {
            WholeTitle(wholeTitle)
        } icon: {
            Image(systemName: systemImage)
        }
    }
}

public struct ThirdPartyLicense: Identifiable, Sendable {
    public let id: String
    public let name: String
    public let version: String
    public let text: String

    public static var all: [ThirdPartyLicense] {
        [load(id: "tabler-icons", name: "Tabler Icons"), load(id: "cormorant-garamond", name: "Cormorant Garamond")].compactMap { $0 }
    }

    private static func load(id: String, name: String) -> ThirdPartyLicense? {
        guard
            let textURL = Bundle.module.url(forResource: id, withExtension: "txt"),
            let text = try? String(contentsOf: textURL, encoding: .utf8)
        else { return nil }
        let version = Bundle.module.url(forResource: id, withExtension: "version")
            .flatMap { try? String(contentsOf: $0, encoding: .utf8) }?
            .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return ThirdPartyLicense(id: id, name: name, version: version, text: text)
    }
}

public enum MenuGlyph: String, CaseIterable, Sendable {
    case reply = "arrowshape.turn.up.left"
    case copy = "doc.on.doc"
    case copied = "checkmark"
    case select = "text.cursor"
    case why = "questionmark.circle"
    case steps = "list.bullet"
    case delete = "trash"
    case unfold = "list.bullet.indent"
    case moveInto = "arrow.turn.down.right"
    case standApart = "arrow.triangle.branch"
    case wordsWent = "info.circle"

    public var symbol: Image { Image(systemName: rawValue) }
}

#if canImport(UIKit)
extension MenuGlyph {
    public var image: UIImage? { UIImage(systemName: rawValue) }

    public func image(textStyle: UIFont.TextStyle) -> UIImage? {
        UIImage(systemName: rawValue, withConfiguration: UIImage.SymbolConfiguration(textStyle: textStyle))
    }
}
#endif
