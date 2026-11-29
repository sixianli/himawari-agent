#if DEBUG
import Foundation
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif

public final class VirtualPasskeys: PasskeyCeremony, @unchecked Sendable {
    public static let originKey = "HIMAWARI_VIRTUAL_PASSKEY_ORIGIN"

    struct Credential {
        let key: P256.Signing.PrivateKey
        let relyingParty: String
        let userId: Data
        var counter: UInt32
    }

    private let origin: String
    private let lock = NSLock()
    private var credentials: [Data: Credential] = [:]

    public init(origin: String) {
        self.origin = origin
    }

    public static func launched(_ environment: [String: String] = ProcessInfo.processInfo.environment) -> VirtualPasskeys? {
        guard let origin = environment[originKey]?.trimmingCharacters(in: .whitespacesAndNewlines), !origin.isEmpty else { return nil }
        return VirtualPasskeys(origin: origin)
    }

    public func register(_ options: PasskeyRegistrationOptions) async throws -> PasskeyRegistration {
        let key = P256.Signing.PrivateKey()
        let credentialId = Data((0..<16).map { _ in UInt8.random(in: .min ... .max) })
        lock.withLock {
            credentials[credentialId] = Credential(key: key, relyingParty: options.relyingParty, userId: options.userId, counter: 0)
        }
        let raw = key.publicKey.rawRepresentation
        let coseKey = CBOR.map([
            (.int(1), .int(2)),
            (.int(3), .int(-7)),
            (.int(-1), .int(1)),
            (.int(-2), .bytes(raw.prefix(32))),
            (.int(-3), .bytes(raw.suffix(32))),
        ]).encoded
        var authenticatorData = Self.head(relyingParty: options.relyingParty, attested: true, counter: 0)
        authenticatorData.append(Data(count: 16))
        authenticatorData.append(contentsOf: [UInt8(credentialId.count >> 8), UInt8(credentialId.count & 0xff)])
        authenticatorData.append(credentialId)
        authenticatorData.append(coseKey)
        let attestationObject = CBOR.map([
            (.text("fmt"), .text("none")),
            (.text("attStmt"), .map([])),
            (.text("authData"), .bytes(authenticatorData)),
        ]).encoded
        return PasskeyRegistration(
            credentialId: credentialId,
            clientDataJSON: try clientData("webauthn.create", challenge: options.challenge),
            attestationObject: attestationObject
        )
    }

    public func assert(_ options: PasskeyAssertionOptions, immediatelyAvailableOnly: Bool) async throws -> PasskeyAssertion {
        let found: (id: Data, credential: Credential)? = lock.withLock {
            let match = credentials.first { entry in
                entry.value.relyingParty == options.relyingParty && (options.allowed.isEmpty || options.allowed.contains(entry.key))
            }
            guard let match else { return nil }
            var next = match.value
            next.counter += 1
            credentials[match.key] = next
            return (id: match.key, credential: next)
        }
        guard let found else { throw PasskeyCeremonyError.noCredential }
        let credentialId = found.id
        let credential = found.credential
        let clientDataJSON = try clientData("webauthn.get", challenge: options.challenge)
        let authenticatorData = Self.head(relyingParty: credential.relyingParty, attested: false, counter: credential.counter)
        let signed = authenticatorData + Data(SHA256.hash(data: clientDataJSON))
        let signature = try credential.key.signature(for: signed).derRepresentation
        return PasskeyAssertion(
            credentialId: credentialId,
            clientDataJSON: clientDataJSON,
            authenticatorData: authenticatorData,
            signature: signature,
            userHandle: credential.userId
        )
    }

    private func clientData(_ type: String, challenge: Data) throws -> Data {
        try JSONSerialization.data(withJSONObject: [
            "type": type,
            "challenge": challenge.base64URLEncodedString(),
            "origin": origin,
            "crossOrigin": false,
        ] as [String: Any], options: [.sortedKeys, .withoutEscapingSlashes])
    }

    static func head(relyingParty: String, attested: Bool, counter: UInt32) -> Data {
        let userPresent: UInt8 = 0x01
        let userVerified: UInt8 = 0x04
        let backupEligible: UInt8 = 0x08
        let backedUp: UInt8 = 0x10
        let attestedData: UInt8 = 0x40
        var data = Data(SHA256.hash(data: Data(relyingParty.utf8)))
        data.append(userPresent | userVerified | backupEligible | backedUp | (attested ? attestedData : 0))
        data.append(contentsOf: [UInt8(counter >> 24 & 0xff), UInt8(counter >> 16 & 0xff), UInt8(counter >> 8 & 0xff), UInt8(counter & 0xff)])
        return data
    }
}

indirect enum CBOR {
    case int(Int)
    case bytes(Data)
    case text(String)
    case map([(CBOR, CBOR)])

    var encoded: Data {
        switch self {
        case let .int(value):
            return value >= 0 ? Self.head(0, UInt64(value)) : Self.head(1, UInt64(-1 - value))
        case let .bytes(value):
            return Self.head(2, UInt64(value.count)) + value
        case let .text(value):
            let utf8 = Data(value.utf8)
            return Self.head(3, UInt64(utf8.count)) + utf8
        case let .map(entries):
            return entries.reduce(Self.head(5, UInt64(entries.count))) { $0 + $1.0.encoded + $1.1.encoded }
        }
    }

    static func head(_ major: UInt8, _ length: UInt64) -> Data {
        let kind = major << 5
        switch length {
        case ..<24: return Data([kind | UInt8(length)])
        case ..<0x100: return Data([kind | 24, UInt8(length)])
        case ..<0x10000: return Data([kind | 25, UInt8(length >> 8), UInt8(length & 0xff)])
        default: return Data([kind | 26, UInt8(length >> 24 & 0xff), UInt8(length >> 16 & 0xff), UInt8(length >> 8 & 0xff), UInt8(length & 0xff)])
        }
    }
}
#endif
