#if os(iOS)
import HimawariActions
import HimawariCore

@MainActor
enum PhoneAppsHere {
    static func handler(server: any PhoneErrandServer, store: any LocalStore, sharing: PhoneSharingChoice, talking: @escaping @MainActor () -> Bool) -> DeviceActionHandler? {
        #if canImport(ScreenCaptureKit)
        guard #available(iOS 27.0, *) else { return nil }
        return PhoneAppActions(errands: PhoneErrandHost(server: server, store: store, sharing: sharing, talking: talking))
        #else
        return nil
        #endif
    }
}
#endif
