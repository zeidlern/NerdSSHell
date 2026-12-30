import Citadel
import Crypto
import Foundation
import NIOCore
import NIOSSH

enum SSHCredential: Sendable {
    case password(String)
    case ed25519(Curve25519.Signing.PrivateKey)
}

enum SSHTrustError: Error, Equatable {
    case unknown(String)
    case changed(String)
}

/// The SSH client retains its authentication delegate for the life of the connection.
/// Remove the credential on the first offer, even if authentication subsequently fails.
final class SSHAuthentication: NIOSSHClientServerAuthenticationDelegate,
                               NIOSSHClientUserAuthenticationDelegate, @unchecked Sendable {
    private let username: String
    private let expectedFingerprint: String?
    private let reject: @Sendable () -> Void

    // NIO calls the delegates on its event loop. Cancellation can arrive on any thread.
    private let lock = NSLock()
    private var credential: SSHCredential?
    private var verified = false
    private var offered = false
    private var cancelled = false
    private var failure: SSHTrustError?

    init(username: String, credential: SSHCredential, expectedFingerprint: String?,
         reject: @escaping @Sendable () -> Void) {
        self.username = username
        self.credential = credential
        self.expectedFingerprint = expectedFingerprint
        self.reject = reject
    }

    static func fingerprint(_ key: NIOSSHPublicKey) throws -> String {
        // The second OpenSSH field contains the full SSH wire key, including its algorithm.
        let fields = String(openSSHPublicKey: key).split(separator: " ")
        guard fields.count == 2, let wire = Data(base64Encoded: String(fields[1])), !wire.isEmpty else {
            throw CitadelError.invalidKeySize
        }
        let digest = Data(SHA256.hash(data: wire)).base64EncodedString()
        return "SHA256:" + digest.dropLast() // A 32-byte digest has one padding character.
    }

    func validateHostKey(hostKey: NIOSSHPublicKey, validationCompletePromise: EventLoopPromise<Void>) {
        do {
            let observed = try Self.fingerprint(hostKey)
            try lock.withLock {
                guard !cancelled else { throw CancellationError() }
                guard let expectedFingerprint else { throw SSHTrustError.unknown(observed) }
                guard observed.utf8.elementsEqual(expectedFingerprint.utf8) else {
                    throw SSHTrustError.changed(observed)
                }
                verified = true
            }
            validationCompletePromise.succeed(())
        } catch {
            lock.withLock {
                if failure == nil { failure = error as? SSHTrustError }
                credential = nil
                cancelled = true
            }
            validationCompletePromise.fail(error)
            // Also retire an already-authenticated socket if verification fails during rekey.
            reject()
        }
    }

    func nextAuthenticationType(availableMethods: NIOSSHAvailableUserAuthenticationMethods,
                                nextChallengePromise: EventLoopPromise<NIOSSHUserAuthenticationOffer?>) {
        do {
            let offer = try lock.withLock { () -> NIOSSHUserAuthenticationOffer.Offer in
                defer { credential = nil }
                guard verified, !cancelled, let credential else {
                    throw SSHClientError.allAuthenticationOptionsFailed
                }
                switch credential {
                case .password(let password):
                    guard availableMethods.contains(.password) else {
                        throw SSHClientError.unsupportedPasswordAuthentication
                    }
                    offered = true
                    return .password(.init(password: password))
                case .ed25519(let key):
                    guard availableMethods.contains(.publicKey) else {
                        throw SSHClientError.unsupportedPrivateKeyAuthentication
                    }
                    offered = true
                    return .privateKey(.init(privateKey: .init(ed25519Key: key)))
                }
            }
            nextChallengePromise.succeed(.init(username: username, serviceName: "", offer: offer))
        } catch {
            cancel()
            nextChallengePromise.fail(error)
        }
    }

    var trustFailure: SSHTrustError? { lock.withLock { failure } }

    func checkAuthenticated() throws {
        try lock.withLock {
            if let failure { throw failure }
            guard verified, offered, !cancelled else { throw CitadelError.unauthorized }
        }
    }

    func cancel() {
        lock.withLock {
            cancelled = true
            credential = nil
        }
    }
}
