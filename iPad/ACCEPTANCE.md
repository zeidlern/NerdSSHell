# iPad acceptance

## 1.6.0 build 6

December 29, 2026, Central Time. Two fresh iPadOS 27.3 simulators ran the same Swift source and dependency pins as 1.5.0 build 5. The build uses Xcode's ad hoc simulator signature.

| Test | Passed |
| --- | ---: |
| iPad Pro 13-inch M4 · code, SSH integration and UI | 73 of 73 |
| iPad mini A17 Pro · code, SSH integration and UI | 73 of 73 |
| StorePreview on iPad Pro · local StoreKit and workspace | 35 of 35 |
| AppStore configuration on iPad Pro · policy, workspace and files | 33 of 33 |
| Disposable SSH server harness | 6 of 6 |

The simulator test hosts opened isolated SSH fixtures to exercise host verification, Keychain login, terminal sessions, tmux, SFTP and UI. Local test transactions exercised the Store preview. All reported suites had zero failures and zero skipped tests. Real hardware, external SSH servers and Apple's Store sandbox were outside this run. The build 5 device results follow below.

## Build 5

NerdSSHell 1.5.0 build 5, December 29, 2026, Central Time. The [dependency review](../docs/DEPENDENCIES.md#150-release-review) covers the move to Swift Crypto 5.2.0. The full commit pin resolved in a fresh build with the original nine other package revisions. Citadel and swift-nio-ssh use their unchanged upstream sources. The 5.4.0 candidate did not compile with Citadel.

### Hardware and upgrade

- On the physical 13-inch iPad Pro M4 with iPadOS 27.3.1, the separate Debug QA app passed 62 of 62 tests with zero failures and zero skips. The run intentionally excluded the seven Mac loopback tests. QA was removed afterward.
- The unrestricted Apple Development client upgraded build 4 in place. Verification confirmed version 1.5.0 (5), the same application identifier, a single running client, **Full access**, the saved connection label and the absence of the QA app.
- No external SSH login, Apple sandbox purchase or charge was made in this hardware run. Build 2 remains the external Ed25519 login baseline.

### Simulator and archive checks

| Target | Passed | Coverage |
| --- | ---: | --- |
| 13-inch iPad Pro simulator | 73 of 73 | 70 code and integration tests and three UI tests |
| Fresh iPad mini A17 Pro simulator | 73 of 73 | The same suite, including keyboard routing and local terminal search |
| StorePreview simulator | 35 of 35 | Local StoreKit transactions, workspace, files and UI |
| AppStore simulator with testability enabled | 33 of 33 | Store policy, workspace, files and UI |
| Archive checker | 22 of 22 | Includes missing, unexpected and obsolete SDK privacy bundles |

Each simulator ran iPadOS 27.3. These suites overlap. The two main suites used isolated SSH servers to exercise changed-key rejection, Keychain login, two shells, tmux identity and SFTP collisions. A previous mini instance repeatedly delayed XCTest while waiting for animation notifications in Find. A fresh instance completed the same unmodified tests.

Both the standard and Store arm64 device archives passed the unsigned archive checks with six privacy manifests and the verified SwiftTerm object and link map. The ad hoc simulator ZIP was unpacked, verified, installed and launched on both sizes. The installed executables and notices matched the ZIP. The archives do not establish distribution signing or Store approval.

## Build 4

NerdSSHell 1.5.0 build 4, December 29, 2026, Central Time. The hardware checks used the unrestricted client. The Store configurations were tested separately.

### Physical iPad Pro, 13-inch M4, iPadOS 27.3.1

- **Debug tests.** A private QA app with a separate app ID passed 62 of 62 tests over a direct wired connection, with zero failures. This included in-process SSH tests. The run excluded seven tests that require the Mac-side loopback server. The QA app was uninstalled afterward.
- **Release upgrade.** The unrestricted Release configuration, signed with Apple Development, upgraded build 3 in place. The checks confirmed the same app ID, version 1.5.0 (4), a running process, the **Full access** indicator and the saved connection label.

The external Ed25519 sign-in described below was on build 2. No new external login, trial or purchase took place on build 4 hardware.

### Simulator and archive checks

| Target | Passed | What it covers |
| --- | ---: | --- |
| 13-inch iPad Pro simulator, Debug | 73 of 73 | 70 code and integration tests plus 3 UI flows |
| iPad mini A17 Pro simulator, Debug | 73 of 73 | The same suite on the smaller form factor |
| StorePreview simulator | 35 of 35 | 13 StoreKit tests, 15 file tests, 6 SSH workspace tests and the trial and unlock UI |
| AppStore simulator with testability enabled | 33 of 33 | 10 catalog and access tests, 15 file tests, 6 SSH workspace tests and 2 UI tests |
| Local Pro gallery | 1 of 1 | Seven synthetic-data screenshots from a verified local Xcode purchase and real loopback SSH |
| Archive checker | 19 of 19 | Includes wrong-catalog and preview contamination checks |

These suites overlap with one another and the hardware tests. All five simulator result bundles reported zero failures and zero skips. The simulator-only layout test measured seven toolbar controls for clipping, horizontal overlap and a minimum of 44 points in both dimensions at 320, 375, 380, 500, 600, 620, 710, 880 and 1024 points using an active isolated SSH connection. Actual window dragging and physical touch delivery still need a device check.

The preview exercised simulated purchases, refunds and the original trial date. The AppStore test build refused a local Xcode unlock even with the preview flag set. Verification failure did not expose purchase controls or prevent starting the free workflow. The simulator had no Apple sandbox purchase. No system purchase sheet, price registration, actual revenue or Apple approval is implied.

Additional checks cover preventing a second free connection across windows before credential use, preserving existing sessions after losing Pro, scrolling and selecting the final line of a long multilingual note without changing its contents, and finishing an approved upload or download after entitlement expiry. A fresh upload on a server reporting a nonempty new file is rejected before any write.

The unsigned AppStore device archive passed the Store check with both proposed product identifiers, StoreKit linkage, seven privacy manifests matching build 3, the adapted SwiftTerm object and link map, the license and the notices. The unrestricted validator rejected that same archive as the wrong scheme. It contains no preview catalog, StoreKit test fixture, pairing extension or private QA switch.

## Hardware baseline, build 3

NerdSSHell 1.5.0 build 3, December 29, 2026, Central Time. Xcode 27.3, Swift 6.4.4, arm64. This is a local test candidate. The release archive is unsigned. An Apple Development signature on a separate test identifier was used only for hardware tests.

### What ran on build 3

| Target | Result | Coverage |
| --- | --- | --- |
| iPad Pro 13-inch simulator, iPadOS 27.3 | 66 unit and integration tests, 3 UI tests passed | Real SSH and SFTP against a disposable loopback server, isolated tmux, Keychain, terminal rendering, responsive layout, keyboard routing and closing a tab |
| iPad mini A17 Pro simulator, iPadOS 27.3 | 66 unit and integration tests, 3 UI tests passed | Same suites on the smaller screen. The full-access toolbar opened Settings. |
| Physical iPad Pro M4 | 59 tests passed | Native test host with a distinct app ID. Includes six live in-process SSH workspace tests and two network diagnostics tests. Seven Mac-side loopback fixture tests were excluded. No physical UI suite ran. |
| Xcode local StoreKit | 8 policy and transaction tests, 1 UI test passed | Trial start and exact boundary, original date on restore, refund, invalid history, simulated cancellation, entitlement checks, and the offer, countdown and Pro badge. The UI test creates local transactions with SKTestSession. |
| Node 24.24.0 and tmux 3.8a | 6 fixture checks passed | Isolated protocol, identity, setup and cleanup including unsafe tmux options |
| Archive checker | 13 tests passed | Rejects invalid identity, signing, privacy, package, artwork and terminal composition. The arm64 device archive passed the object and link-map check. |

The 59 hardware tests overlap the simulator tests. The device ran the development build with full access, no payment and no trial. During the earlier build 2 test, a dedicated device-generated Ed25519 key authenticated to an owner-approved SSH server and opened a PTY. The server independently confirmed the matching public identity. That session subsequently ended. Build 3 installed over build 2, launched and displayed the saved connection and Full access. No device credentials or server settings are in this project.

The hardware loopback cases checked that refusing trust or receiving a changed key prevents a credential attempt, a rejected password is offered once, Ctrl and Alt are one-shot, terminal replies reach the correct peer, Find is literal, pane focus is respected, stale close requests are rejected and lost input is discarded before an explicit new shell. The simulator-only external server suite also tested file transfer collisions, two windows sharing pin protection, and tmux discovery and reattachment by stable identity. The fixture launched one explicitly requested tmux session per full run. Discovery and reattachment never launched another.

The Release simulator archive was unpacked, signature-checked and installed on two dedicated simulators. Both launched and their executables and bundled notices matched the exported files byte for byte. The Release device archive and simulator bundle each passed validation for seven privacy manifests, an iPad-only target, the app icon, licenses and absence of StoreKit test fixtures. The preparation check verified 132 adapted SwiftTerm sources and ten remote package pins.

## Remaining acceptance

- Test an external hardware keyboard, simultaneous apps in narrow windows, network changes, sleep and resume, local-network permission denial and retry, Files providers, and real-server tmux and SFTP on final physical builds. Simulator key events cannot establish all of these behaviors.
- The preview requires a verified Xcode StoreKit environment. It cannot charge anyone. Real product setup, system purchase sheets, sandbox purchases, refunds and distribution acceptance are outstanding.
- Apple distribution still requires final signed archives, current review access, licensing and export decisions, a reviewed privacy report and an approved listing. GitHub distribution for iPad is source only. There has been no App Store Connect upload, TestFlight distribution, App Store sale or Apple review. This record covers iPad testing only.

Run the [build and test instructions](README.md) against disposable fixtures. Do not use a production server or a personal terminal to exercise failure and teardown cases.
