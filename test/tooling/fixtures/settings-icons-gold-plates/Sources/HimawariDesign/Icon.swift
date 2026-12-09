import Foundation
import SwiftUI
#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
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
    case arrowUp = "arrow-up"
    case bell
    case bolt
    case brain
    case brandSafari = "brand-safari"
    case brandSafariLarge = "brand-safari-large"
    case bulb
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
    case fileSpreadsheet = "file-spreadsheet"
    case fileText = "file-text"
    case fingerprint
    case folder
    case folderSymlink = "folder-symlink"
    case handStop = "hand-stop"
    case heartbeat
    case heartbeatLarge = "heartbeat-large"
    case history
    case hourglass
    case infoCircle = "info-circle"
    case homeBolt = "home-bolt"
    case key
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
    case photo
    case photoLarge = "photo-large"
    case plane
    case playerPause = "player-pause"
    case playerStop = "player-stop"
    case stop
    case plus
    case point
    case qrcodeOff = "qrcode-off"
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
    case table
    case terminal2 = "terminal-2"
    case puzzle
    case train
    case upload
    case trash
    case user
    case users
    case walk
    case working
    case world
    case worldSearch = "world-search"
    case x

    public static let tabler: Set<IconName> = [
        .affiliate, .bulb, .calendar, .calendarLarge, .creditCard, .deviceMobile, .deviceMobilePlain,
        .heartbeat, .heartbeatLarge, .hourglass, .mapPin, .mapPinLarge, .photo, .photoLarge,
        .plane, .train, .walk, .worldSearch,
    ]

    public var drawnFromTabler: Bool { Self.tabler.contains(self) }

    public var weight: Font.Weight {
        switch self {
        case .chevronDown, .chevronLeft, .chevronRight, .arrowUp, .x: .semibold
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
        case .arrowUp: "arrow.up"
        case .bell: "bell"
        case .bolt: "bolt"
        case .brain: "brain"
        case .brandSafari: "safari"
        case .brandSafariLarge: "safari"
        case .bulb: "lightbulb"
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
        case .fileSpreadsheet: "tablecells"
        case .fileText: "doc.text"
        case .fingerprint: "touchid"
        case .folder: "folder"
        case .folderSymlink: "folder.badge.person.crop"
        case .handStop: "hand.raised"
        case .heartbeat: "waveform.path.ecg"
        case .heartbeatLarge: "waveform.path.ecg"
        case .history: "clock.arrow.circlepath"
        case .hourglass: "hourglass"
        case .infoCircle: "info.circle"
        case .homeBolt: "homekit"
        case .key: "key"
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
        case .photo: "photo"
        case .photoLarge: "photo"
        case .plane: "airplane"
        case .playerPause: "pause.fill"
        case .playerStop: "stop.fill"
        case .stop: "stop"
        case .plus: "plus"
        case .point: "circle.fill"
        case .qrcodeOff: "qrcode"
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
        case .table: "tablecells"
        case .terminal2: "apple.terminal"
        case .puzzle: "puzzlepiece"
        case .train: "tram"
        case .upload: "arrow.up.circle"
        case .trash: "trash"
        case .user: "person"
        case .users: "person.2"
        case .walk: "figure.walk"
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

    public init(_ name: IconName, size: CGFloat = 26) {
        self.name = name
        self.size = size
    }

    public var body: some View {
        Group {
            if name.drawnFromTabler {
                ScaledTablerIcon(name: name.rawValue, size: size)
            } else {
                ScaledSymbol(symbol: name.symbol, weight: name.weight, size: size)
            }
        }
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .accessibilityHidden(true)
    }
}

public struct RowIcon: View {
    public static let size = DesignTokens.IconSize.listRow
    public static let glyphShare: CGFloat = 0.62
    public static let cornerShare: CGFloat = 0.225
    public static let glyphFitShare: CGFloat = 0.8
    public static let weight = Font.Weight.regular

    private let name: IconName

    public init(_ name: IconName) {
        self.name = name
    }

    public var body: some View {
        RowIconGlyph(name: name)
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            .accessibilityHidden(true)
    }
}

struct RowIconGlyph: View {
    static let weight = RowIcon.weight

    let name: IconName
    @ScaledMetric(relativeTo: .body) private var unit: CGFloat = 1

    var body: some View {
        let plate = RowIcon.size * unit
        let point = plate * RowIcon.glyphShare
        Group {
            if name.drawnFromTabler {
                let side = SymbolMatchedTabler.side(point: point)
                Image(name.rawValue, bundle: .module)
                    .renderingMode(.template)
                    .resizable()
                    .frame(width: side, height: side)
            } else {
                Image(systemName: name.symbol)
                    .font(.system(size: SymbolFit.point(name.symbol, point: point, box: plate * RowIcon.glyphFitShare), weight: Self.weight))
                    .symbolRenderingMode(.monochrome)
            }
        }
        .foregroundStyle(DesignTokens.Colors.onRowIconPlate.color)
        .frame(width: plate, height: plate)
        .background(DesignTokens.Colors.rowIconPlate.color, in: RoundedRectangle(cornerRadius: plate * RowIcon.cornerShare, style: .continuous))
    }
}

public enum SymbolFit {
    public static func point(_ symbol: String, point: CGFloat, box: CGFloat) -> CGFloat {
        guard let size = naturalSize(symbol, point: point), size.width > 0, size.height > 0 else { return point }
        return point * min(1, box / size.width, box / size.height)
    }

    public static func naturalSize(_ symbol: String, point: CGFloat) -> CGSize? {
        #if canImport(UIKit)
        let configuration = UIImage.SymbolConfiguration(pointSize: point, weight: .regular)
        return UIImage(systemName: symbol, withConfiguration: configuration)?.size
        #elseif canImport(AppKit)
        let configuration = NSImage.SymbolConfiguration(pointSize: point, weight: .regular)
        return NSImage(systemSymbolName: symbol, accessibilityDescription: nil)?.withSymbolConfiguration(configuration)?.size
        #else
        return nil
        #endif
    }
}

public enum SymbolMatchedTabler {
    public static let reference = "square"
    public static let tablerGrid: CGFloat = 24
    public static let tablerFrame: CGFloat = 18

    public static func side(point: CGFloat) -> CGFloat {
        referenceSide(point: point) * tablerGrid / tablerFrame
    }

    public static func referenceSide(point: CGFloat) -> CGFloat {
        guard let size = SymbolFit.naturalSize(reference, point: point), size.height > 0 else { return point }
        return size.height
    }
}

struct ScaledTablerIcon: View {
    let name: String
    let size: CGFloat
    @ScaledMetric(relativeTo: .body) private var unit: CGFloat = 1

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
    @ScaledMetric(relativeTo: .body) private var unit: CGFloat = 1

    var body: some View {
        Image(systemName: symbol)
            .font(.system(size: size * unit * Self.glyphShare, weight: weight))
            .symbolRenderingMode(.monochrome)
            .frame(width: size * unit, height: size * unit)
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
