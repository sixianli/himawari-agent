import Foundation
import HimawariCore
import HimawariFiles
#if os(iOS)
import HimawariPhotos
#endif
#if canImport(EventKit)
import EventKit
#endif

public enum AppleDeviceActions {
    @MainActor
    public static func handlers(
        isOn: @escaping @Sendable (SenseItem) -> Bool?,
        turnOn: @escaping @Sendable (SenseItem) async -> Void,
        findsMessages: @escaping @Sendable () -> Bool,
        turnOnMessages: @escaping @Sendable () async -> Void,
        files: any DeviceActionFileSending & DeviceActionFileFetching,
        lookingInApps: DeviceActionHandler? = nil
    ) -> [DeviceActionHandler] {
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
        handlers.append(HealthActions(isOn: { isOn(.health) }, turnOn: { await turnOn(.health) }))
        #endif
        #if os(iOS)
        handlers.append(DeviceStatusActions())
        if let catalog = try? PhotoReadingTask.file() {
            handlers.append(PhotoActions(isOn: { isOn(.photos) }, turnOn: { await turnOn(.photos) }, finder: PhotoFinder(catalog: catalog, sender: files)))
        }
        #endif
        #if os(macOS)
        handlers.append(MessageActions(isOn: findsMessages, turnOn: turnOnMessages))
        #endif
        if let folders = DeviceFiles.shared {
            handlers.append(FileActions(files: folders, server: files))
        }
        if let lookingInApps { handlers.append(lookingInApps) }
        return handlers
    }
}
