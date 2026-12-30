import Foundation
import HimawariCore
#if os(iOS)
import HimawariFiles
import HimawariPhotos
#endif
#if canImport(EventKit)
import EventKit
#endif

public enum AppleDeviceActions {
    @MainActor
    public static func handlers(isOn: @escaping @Sendable (SenseItem) -> Bool?, files: any DeviceActionFileSending & DeviceActionFileFetching) -> [DeviceActionHandler] {
        var handlers: [DeviceActionHandler] = []
        #if canImport(EventKit)
        let events = EKEventStore()
        handlers.append(CalendarActions(store: events))
        handlers.append(ReminderActions(store: events))
        #endif
        #if canImport(Contacts)
        handlers.append(ContactActions())
        #endif
        #if canImport(AlarmKit)
        handlers.append(AlarmActions())
        #endif
        #if os(iOS) && canImport(HomeKit)
        handlers.append(HomeActions())
        #endif
        #if os(iOS) && canImport(CoreLocation)
        handlers.append(LocationActions())
        #endif
        #if os(iOS) && canImport(HealthKit)
        handlers.append(HealthActions(isOn: { isOn(.health) }))
        #endif
        #if os(iOS)
        handlers.append(DeviceStatusActions())
        if let catalog = try? PhotoReadingTask.file() {
            handlers.append(PhotoActions(isOn: { isOn(.photos) }, finder: PhotoFinder(catalog: catalog, sender: files)))
        }
        if let folders = PhoneFiles.shared {
            handlers.append(FileActions(files: folders, server: files))
        }
        #endif
        return handlers
    }
}
