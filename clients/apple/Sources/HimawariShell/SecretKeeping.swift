import HimawariChat
import HimawariCore
import HimawariDesign
import HimawariManage
import SwiftUI

@MainActor
public enum SecretKeeping {
    public static func form(api: DeviceAPI, confirmKey: DeviceKeySigner) -> KeepsSecret {
        { password, kept, close in
            AnyView(VaultKeepSheet(api: api, confirmKey: confirmKey, password: password, kept: kept, close: close).roomOnMac())
        }
    }
}
