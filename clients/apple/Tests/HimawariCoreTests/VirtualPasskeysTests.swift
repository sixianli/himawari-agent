#if DEBUG
import Foundation
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif
import Testing
@testable import HimawariCore

@Suite struct VirtualPasskeysTests {
    private static let origin = "https://localhost:8443"
    private static let options = PasskeyRegistrationOptions(
        relyingParty: "localhost",
        challenge: Data([1, 2, 3, 250]),
        userId: Data([4, 5, 6]),
        userName: "Himawari · localhost",
        excluded: []
    )

    private struct Registered {
        let authenticatorData: Data
        let publicKey: P256.Signing.PublicKey
    }

    private static func registered(_ registration: PasskeyRegistration) throws -> Registered {
        let object = [UInt8](registration.attestationObject)
        let prefix: [UInt8] = [0xA3, 0x63] + Array("fmt".utf8) + [0x64] + Array("none".utf8) + [0x67] + Array("attStmt".utf8) + [0xA0, 0x68] + Array("authData".utf8)
        #expect(Array(object.prefix(prefix.count)) == prefix)
        var index = prefix.count
        let head = object[index]
        index += 1
        var length = Int(head & 0x1f)
        if length == 24 { length = Int(object[index]); index += 1 } else if length == 25 { length = Int(object[index]) << 8 | Int(object[index + 1]); index += 2 }
        #expect(head >> 5 == 2)
        #expect(object.count == index + length)
        let authenticatorData = Data(object[index...])
        let idLength = Int(authenticatorData[53]) << 8 | Int(authenticatorData[54])
        #expect(authenticatorData.subdata(in: 55..<(55 + idLength)) == registration.credentialId)
        let cose = [UInt8](authenticatorData.subdata(in: (55 + idLength)..<authenticatorData.count))
        let coseHead: [UInt8] = [0xA5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20]
        #expect(Array(cose.prefix(coseHead.count)) == coseHead)
        let x = cose[coseHead.count..<(coseHead.count + 32)]
        #expect(Array(cose[(coseHead.count + 32)..<(coseHead.count + 34)]) == [0x22, 0x58])
        #expect(cose[coseHead.count + 34] == 0x20)
        let y = cose[(coseHead.count + 35)...]
        #expect(y.count == 32)
        return Registered(authenticatorData: authenticatorData, publicKey: try P256.Signing.PublicKey(rawRepresentation: Data(x) + Data(y)))
    }

    private static func clientData(_ data: Data) throws -> [String: Any] {
        try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    @Test func itIsOnlyTurnedOnByTheLaunchEnvironment() {
        #expect(VirtualPasskeys.launched([:]) == nil)
        #expect(VirtualPasskeys.launched([VirtualPasskeys.originKey: "  "]) == nil)
        #expect(VirtualPasskeys.launched([VirtualPasskeys.originKey: Self.origin]) != nil)
    }

    @Test func registeringMakesAnUnattestedP256CredentialForTheServersRelyingParty() async throws {
        let passkeys = VirtualPasskeys(origin: Self.origin)
        let registration = try await passkeys.register(Self.options)
        let client = try Self.clientData(registration.clientDataJSON)
        #expect(client["type"] as? String == "webauthn.create")
        #expect(client["challenge"] as? String == Self.options.challenge.base64URLEncodedString())
        #expect(client["origin"] as? String == Self.origin)
        let parsed = try Self.registered(registration)
        #expect(parsed.authenticatorData.prefix(32) == Data(SHA256.hash(data: Data("localhost".utf8))))
        #expect(parsed.authenticatorData[32] == 0x5D)
        #expect(parsed.authenticatorData.subdata(in: 33..<37) == Data([0, 0, 0, 0]))
    }

    @Test func signingInSignsWithTheRegisteredKeyAndCountsUp() async throws {
        let passkeys = VirtualPasskeys(origin: Self.origin)
        let registration = try await passkeys.register(Self.options)
        let parsed = try Self.registered(registration)
        let challenge = Data([9, 8, 7])
        for expected in [UInt8(1), 2] {
            let assertion = try await passkeys.assert(
                PasskeyAssertionOptions(relyingParty: "localhost", challenge: challenge, allowed: []),
                immediatelyAvailableOnly: true
            )
            #expect(assertion.credentialId == registration.credentialId)
            #expect(assertion.userHandle == Self.options.userId)
            let client = try Self.clientData(assertion.clientDataJSON)
            #expect(client["type"] as? String == "webauthn.get")
            #expect(client["challenge"] as? String == challenge.base64URLEncodedString())
            #expect(assertion.authenticatorData.count == 37)
            #expect(assertion.authenticatorData[32] == 0x1D)
            #expect(assertion.authenticatorData.subdata(in: 33..<37) == Data([0, 0, 0, expected]))
            let signed = assertion.authenticatorData + Data(SHA256.hash(data: assertion.clientDataJSON))
            let signature = try P256.Signing.ECDSASignature(derRepresentation: assertion.signature)
            #expect(parsed.publicKey.isValidSignature(signature, for: signed))
        }
    }

    @Test func signingInWithoutAMatchingCredentialSaysThereIsNone() async throws {
        let passkeys = VirtualPasskeys(origin: Self.origin)
        let empty = PasskeyAssertionOptions(relyingParty: "localhost", challenge: Data([1]), allowed: [])
        await #expect(throws: PasskeyCeremonyError.noCredential) {
            try await passkeys.assert(empty, immediatelyAvailableOnly: true)
        }
        _ = try await passkeys.register(Self.options)
        await #expect(throws: PasskeyCeremonyError.noCredential) {
            try await passkeys.assert(PasskeyAssertionOptions(relyingParty: "other.test", challenge: Data([1]), allowed: []), immediatelyAvailableOnly: false)
        }
        await #expect(throws: PasskeyCeremonyError.noCredential) {
            try await passkeys.assert(PasskeyAssertionOptions(relyingParty: "localhost", challenge: Data([1]), allowed: [Data([0])]), immediatelyAvailableOnly: false)
        }
    }
}
#endif
