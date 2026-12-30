# Security policy

## Report a vulnerability privately

Use [GitHub's private vulnerability report form](https://github.com/zeidlern/NerdSSHell/security/advisories/new). Do not put vulnerabilities, credentials, private keys or unredacted terminal recordings in public issues or pull requests. If the form is unavailable, use an already-established private channel with the maintainer; a public issue may ask for a private contact without disclosing technical details.

Include the affected version/commit, operating system and version, a minimal synthetic reproduction, expected impact and relevant sanitized logs. Do not include real credentials or test unrelated systems. The supported line is **v1.x**. Reports are handled as time permits; no response-time SLA, bug bounty or independent audit certification is promised.

## Trust boundaries

Treat SSH server output, escape sequences, names, SFTP replies and protocol responses as untrusted, even after verifying a server's identity. Host authentication does not establish that every remote program or file is safe.

The desktop renderer is sandboxed, with context isolation and no Node integration. Main-process IPC validates the sending window, main frame and exact application URL. Navigation, new windows and permission requests are denied. CSP blocks remote scripts and network connections. Terminal output is VT data, never HTML. Remote OSC 52 clipboard writes are blocked. Clipboard paste rejects terminal control characters other than tab/newline/carriage return; multiline paste requires confirmation.

Passwords and key passphrases remain in memory for an active connection and intentional reconnection. Disconnect releases application-held references. JavaScript, paging, crash dumps and the SSH library do not guarantee secure erasure. Key selection stores the path, rather than key contents. Prefer an SSH agent or a passphrase-protected key.

Remembering an SSH login password is explicit and off by default. After host-verified authentication, Electron `safeStorage` encrypts the password in a separate credential file using Windows DPAPI or macOS Keychain. Unsupported or unavailable encryption never falls back to plaintext. Credential identity binds the saved profile, server, port, username and password authentication method. Rejected saved authentication, endpoint/authentication changes, profile deletion and explicit Forget remove the saved credential. Forget also disables remembering and leaves an active connection intact. Private-key passphrases and keyboard-interactive answers are not persisted. Windows account protection does not prevent other software running as the same user from decrypting saved passwords. Same-user malware and OS compromise remain outside the protection boundary.

OpenSSH known_hosts is read without modification. User-approved fingerprints are pinned locally. Changed or revoked keys are blocked; cancellation and verification errors stop trust retries. Verify key changes independently rather than suppressing a trust failure.

## Sessions, commands and transfers

Persistent Close/Disconnect/Quit leaves remote work running. Discovery and reconnect never launch jobs or replay disconnected input. End requires explicit confirmation and a stable session identity. Standard SSH and local closure require confirmation because their work may stop. Standard network loss never silently creates a replacement shell.

Actions and Favorites execute immediately in their originating terminal context. The separate workbench reviews a command and creates a new selected console. Neither provides a command sandbox. Administrator consoles use Windows UAC; NerdSSHell does not collect a Windows password or change security policy.

Missing Persistent server support is installed only after explicit approval over a verified connection. Normal use does not change sudoers, global tmux configuration, firewalls or startup services.

SFTP uses APIs on the verified transport. Filenames are text, never HTML or shell commands. Uploads use exclusive temporary files and separately confirmed replacement. Downloads reject detectable final symlinks and publish exclusively to a new local name. SFTP v3 lacks portable atomic no-follow or identity binding: a server-side swap restored between checks or same-size/time replacement can evade detection. Confirmed upload replacement retains a concurrent-writer race. Downloaded files are never automatically executed.

Listings, transfers and outstanding channel opens have separate limits and timeouts. Cancelled opens retain reservations until actual completion or transport cleanup, with an app-wide combined cap of 20 outstanding opens/live SFTP channels. Hard disconnections can leave temporary files; cleanup targets only files owned by the operation.

## Local data and privacy

Settings and optional archives use Electron's per-user data directory; see [data location and compatibility](docs/IDENTITY-COMPATIBILITY.md). Windows roaming/profile policies may copy that data. Protection depends on actual Windows ACLs and disk protection. Same-user malware and a compromised OS are outside the application's protection boundary.

Recording is off by default and size-limited. Output can contain echoed secrets. Archives, exports and notes are plaintext; saved-password encryption does not encrypt these files. Backups can retain plaintext data and encrypted credentials. Turning recording off or removing a profile does not erase old archives. Forget cannot erase backup copies or guarantee physical disk erasure. Unsaved Scratchpad notes remain in memory. There is no archive-deletion control in the UI.

Copy-on-selection is enabled by default. Windows clipboard history/synchronization can retain copied data; the app does not control those OS features. Output-sharing previews require review and do not automatically redact secrets.

## Native iPad client

The [iPad project](iPad/README.md) targets iPadOS 18 or later. Its SwiftUI client makes SSH connections to servers you select. A new fingerprint stops the initial handshake before authentication. Check the fingerprint independently before approving a new connection. A changed fingerprint blocks sign-in. Confirm any rotation with the administrator before forgetting a pin.

Saved connections, approved fingerprints and Ed25519 private keys use device-only Keychain items. Login passwords and key import passphrases are transient. Import leaves the original file in place. Removing a saved connection leaves the associated pin and key. Delete those separately in Settings if appropriate. Removing a local key cannot revoke access on the server.

Terminal history and Scratchpad text stay in memory for the workspace. Copies made through Files, the clipboard or screenshots can outlive it. Servers can retain activity. Suspension or network loss can end a Standard shell. Persistent work runs on the server under tmux. The [acceptance record](iPad/ACCEPTANCE.md) distinguishes simulator checks, hardware testing and local StoreKit fixtures.

## Distribution

Use official [Releases](https://github.com/zeidlern/NerdSSHell/releases) and inspect the signing status of the exact version. Compare manual downloads with `SHA256SUMS.txt`. A matching digest identifies the bytes. Publisher authenticity requires a separate signature check. Stop if a checksum differs, a required signature is missing or a system security check fails.

**Windows 11 x64.** The 1.5.0 installer is unsigned and has no Authenticode-verified publisher. Packaged versions from 1.1.0 check GitHub at startup. The updater requires explicit **Upgrade** approval before downloading and verifies the stable version, installer identity, size and SHA-256. Normal quit confirmations still apply. Refusing the offer or canceling quit prevents installation. The installer and uninstaller refuse to force-close a running app.

**Apple silicon direct download.** From 1.4.0, packaged builds can download a newer disk image in the background. NerdSSHell verifies the release asset, size and SHA-256, applies quarantine and checks the image with macOS. Opening it requires approval and a fresh integrity check. The user replaces the app manually. For 1.5.0, require Developer ID signatures and Apple notarization for both the app and image. The legacy `-arm64-Preview.dmg` suffix keeps older updaters working. Earlier previews such as 1.4.6 used an ad hoc app signature and an unsigned, unnotarized disk image. Check the [installation guide](docs/wiki/Installation.md#macos-apple-silicon) for the direct release procedure.

Both desktop updaters check the official public GitHub release endpoint at launch and, starting with 1.4.6, hourly while open. GitHub and its download providers receive network information. Requests identify the app version and omit credentials, profiles, host pins and terminal content.

**Store development.** GitHub 1.5.0 covers iPad source only. The standard iPad build has full access. Local StoreKit simulations and the separate Store configuration do not authorize public installation, billing or distribution. The developer-only Mac App Store stage excludes local shells and external updates. Treat the unsigned stage as an inspection artifact.

Desktop builds use `npm ci --omit=optional`. [Dependency validation](docs/DEPENDENCIES.md) checks that installed graph and the complete lockfile separately. Electron fuse and ASAR-integrity checks, native-provider verification, secret scanning and adversarial regressions are part of validation, but cannot prove absence of vulnerabilities.

See [security architecture and regression coverage](docs/SECURITY-REVIEW.md), [release validation](docs/PUBLIC-RELEASE.md) and [current validation results](docs/VALIDATION.md).
