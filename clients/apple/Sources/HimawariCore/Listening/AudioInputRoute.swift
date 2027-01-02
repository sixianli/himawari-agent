public enum AudioInputRoute: String, Codable, Sendable {
    case airpods
    case deviceMicrophone = "device_microphone"
    case wearableMicrophone = "wearable_microphone"
}
