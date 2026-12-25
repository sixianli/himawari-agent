import HimawariCore
import HimawariDesign

extension SenseItem {
    var icon: IconName {
        switch self {
        case .location: .mapPin
        case .calendar: .calendar
        case .health: .heartbeat
        case .contacts: .addressBook
        case .photos: .photo
        case .clipboard: .clipboard
        }
    }

    var largeIcon: IconName {
        switch self {
        case .location: .mapPinLarge
        case .calendar: .calendarLarge
        case .health: .heartbeatLarge
        case .contacts: .addressBookLarge
        case .photos: .photoLarge
        case .clipboard: .clipboardLarge
        }
    }
}
