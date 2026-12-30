# Changelog

## 1.6.0 - System Favorites and confirmation

- Add Install system updates, Restart this computer and Shut down this computer to the default desktop Favorites, where available. Keep custom Favorites and the existing settings format.
- Show the destination and command in a native confirmation before a disruptive built-in sends terminal input. The confirmation cancels when the pane, connection, input state or approved command changes.

- The iPad source now builds as 1.6.0 (6). The Favorites change applies to desktop terminals.

Desktop source validation passed 1,273 tests on macOS with five Windows-only skips. On iPadOS 27.3 simulators, build 6 passed 73 tests on the 13-inch Pro and 73 on the mini. The simulated StorePreview and AppStore policy suites passed 35 and 33 tests respectively. See the [iPad acceptance record](https://github.com/zeidlern/NerdSSHell/blob/v1.6.0/iPad/ACCEPTANCE.md) for the distinct hardware and simulator results.

The direct Mac image uses Developer ID signing and Apple notarization. Windows setup remains unsigned. Verify the downloaded file with `SHA256SUMS.txt`. iPad source builds use the [Xcode instructions](https://github.com/zeidlern/NerdSSHell/blob/v1.6.0/iPad/README.md).

## 1.5.0 - Signed Mac distribution and native iPad source

### Changes since 1.4.6

- Update the desktop runtime to Electron 45.8.3 with seven Chromium security backports. Update the build tools minimatch and tar, and pin the iPad app to Apple Swift Crypto 5.2.0. See the [dependency review](https://github.com/zeidlern/NerdSSHell/blob/v1.5.0/docs/DEPENDENCIES.md) for coverage.
- Replace the optional Pillow artwork tool with the project’s verified Electron SDK. Future exports go to a separate review directory. This tooling change preserves the approved artwork.
- Refresh the desktop icons and wordmarks. Open **Help and about → Licenses and third-party notices** to read the bundled license texts and credits offline. Packaging checks cover native dependencies and runtime notices.
- Keep the existing Windows x64 installer identity, saved settings, SSH behavior and update flow. Exclude unused native binaries from the desktop packages.
- Add Developer ID signing, separate Apple notarization and stapled-ticket checks for the Apple silicon app and disk image. Remove the Electron example app from the Mac package and explain local network access for connections to servers you select.
- Add the [native iPadOS 18+ project](https://github.com/zeidlern/NerdSSHell/blob/v1.5.0/iPad/README.md) as source only. It supports multiple windows, two-pane SSH sessions, Find, touch modifiers, hardware keyboard shortcuts, SFTP, Scratchpad and tmux reattachment. The app keeps Ed25519 keys and approved host fingerprints in device-only Keychain items.

### Install or upgrade

Save notes and finish local or Standard SSH work before quitting. Closing a Persistent view leaves its tmux session on the server. For manual downloads, compare the exact file with its entry in `SHA256SUMS.txt`. Stop on a mismatch or security warning.

- **Windows 11 x64.** The installer `NerdSSHell-1.5.0-x64-Setup.exe` is unsigned. SHA-256 checks the downloaded bytes. It cannot establish a Windows publisher identity. Choose **Upgrade** and confirm the normal quit prompts, or quit normally and run Setup in the existing installation folder and scope. Choose **Not now** to defer.
- **Apple silicon Mac.** The direct release requires the Developer ID–signed and notarized `NerdSSHell-1.5.0-arm64-Preview.dmg`. The filename preserves compatibility with the 1.4.6 updater. Choose **NerdSSHell → Check for Updates…**, approve **Open Disk Image**, quit the app and replace it in Applications. Keep Gatekeeper enabled.
- **iPad.** The standard development build has full access. The StoreKit preview and separate Store configuration are for development. No public iPad installation, trial or purchase is offered. The Mac App Store stage is also developer-only.

### iPad validation and limits

Build 5 passed 73 tests on each of two iPad simulator sizes, 35 StorePreview checks, 33 AppStore simulator checks and 22 archive-checker tests. The isolated hardware test host passed 62 of 62 tests under a separate identifier. The regular full-access development build upgraded build 4 in place on a physical iPad and retained the saved connection. The earlier external Ed25519 login and remote terminal check used build 2. Build 3 passed 69 tests per simulator, 59 hardware tests and nine local StoreKit checks. These suites overlap.

See [iPad acceptance](https://github.com/zeidlern/NerdSSHell/blob/v1.5.0/iPad/ACCEPTANCE.md) for coverage. Local StoreKit simulations do not establish Apple sandbox purchases, live billing or App Store approval.

## 1.4.8 - Three panes and a penguin

- Update the app icons and wordmarks across Windows and macOS. Add native attributions, package checks and a local license viewer.
- Keep the Windows installer identity, user data, SSH behavior and release updater unchanged. This is a local release candidate.
- Exclude unused native binaries and the Electron example app from the Apple Silicon package. Describe local network access when connecting to a user-selected host.
- Apple Silicon checks passed with 1,242 tests passing and five Windows-only skips. Both dependency audits reported zero known vulnerabilities. The isolated SSH test passed 300 cycles. The local package passed verification, Zsh, Standard SSH, agent sign-in, tmux reattachment and SFTP tests. Native Windows acceptance is pending.
- The separate [unsigned App Store stage](docs/TESTING.md#unsigned-mac-app-store-staging) includes the new artwork and offline licenses. It verifies the MAS runtime, FFmpeg and SSH files, and keeps desktop updates and local shells disabled. The branch passed 1,249 source tests with five Windows-only skips. Node tests using the extracted archive passed 300 loopback SSH cycles. A signed sandbox test remains pending.

## 1.4.7 - Apple Silicon distribution candidate

- Sign the application and disk image with Developer ID, notarize each artifact and validate both stapled tickets. Preserve the manual update prompt and the versioned preview filename expected by older clients.
- Keep the desktop settings, SSH and update behavior for Windows and direct macOS distribution. This local candidate is separate from preview CI and has not been published.
- Apple Silicon source checks passed with 1,231 tests passing, five Windows-only skips and no failures. Both lockfile audits returned zero advisories. The isolated SSH test passed all 300 appliance cycles.
- Add [unsigned Mac App Store staging](docs/TESTING.md#unsigned-mac-app-store-staging) for local inspection on Apple Silicon. The store variant keeps the remote workbench and omits desktop updates and local shells.
- Store staging passed static bundle, ASAR, fuse and notice checks. The Mac source suite passed 1,239 tests with five Windows-only skips. Signing, provisioning, sandboxed runtime and store acceptance remain open.

## 1.4.6 - Check for updates while NerdSSHell is open

- Check the official stable GitHub release at launch and every hour while packaged Windows and Apple Silicon builds remain open. A declined version is not repeatedly offered in the same session; a newer release can still appear. Mac users can check manually at any time.
- Keep the existing verified-download and explicit upgrade/quit confirmations. No background installation or new renderer permissions.
- Windows source validation: 1,242 tests passed, four platform-dependent skips, zero failures. Verified the unsigned 1.4.6 package and the exact-ASAR update UI with a simulated hour, an overlapping check, Not now, normal quit and bad checksum refusal. Apple Silicon packaged acceptance is covered by the release CI.

## 1.4.5 - Runtime and dependency maintenance

- Update the actual packaged Electron runtime to 45.8.2, with Chromium 156.0.8078.159 and embedded Node 24.24.0. Pin and verify both supported platform archives.
- Update ssh2 to 2.0.0 while retaining the reviewed authentication compatibility changes.
- Refresh compatible locked build and runtime dependencies, including the tar, glob, minimatch and optional proxy adapters. Require patched Node 22.24.0 or 24.24.0 for source builds and CI.
- Windows source checks: 1,237 passed, four platform-dependent skips, zero failures. Full and supported npm audits reported zero known vulnerabilities. The unsigned Windows installer built and passed packaged-runtime verification; macOS release acceptance remains pending.

## 1.4.4 — Build and security workflow maintenance

- Update both GitHub CodeQL steps to 4.39.7 and the installer builder's semver dependency to 7.8.6.
- Add a regression check for the builder's own version parser and release-channel selection. The desktop runtime, SSH behavior and update process are unchanged.
- On Linux x64, source checks passed with 1,211 tests passing, seven platform-specific skips and no failures. Both lockfile audits and the installed build and runtime audits reported no known vulnerabilities.

## 1.4.3 — Faster terminal output on Windows and Mac

- Decode terminal output and restored sessions directly into bytes, reducing pauses during heavy output. A Windows Electron test decoded a 4 MiB update in 1.1 ms at the median, down from 134.2 ms. This measures decoding alone.
- Skip screen reads for prompt detection when notifications are disabled. Turning notifications back on resumes detection.
- Clarify platform support and the Apple Silicon preview's macOS requirement in the manual.
- Windows source checks passed with 1,236 tests passing and four skipped. Both supported and complete dependency audits reported zero known vulnerabilities.

## 1.4.2 — SSH sign-in, host verification and desktop fixes

- Verify the server against both OpenSSH and saved NerdSSHell fingerprints, including after a first-use approval dialog.
- Follow the server's password and keyboard-interactive offers. Explain when a password profile needs an SSH key. Support a password after a successful private-key or agent factor.
- When the server requires an SSH password change, ask for the new password and confirmation. Cancelling or entering different values stops the change.
- Open a verified Standard shell without a spurious disconnected message. Keep long Favorite buttons readable in narrow panes and use platform-neutral wording in the trust prompt.
- Update Electron to 45.7.0 with Chromium 156.0.8078.129. Apple Silicon source checks passed with 1,210 tests passing and five platform-specific skips. The 300-cycle SSH fixture and all 59 browser UI checks passed.

## 1.4.1 — Password sign-in compatibility

- Password profiles follow the SSH server's offered methods after host verification. A server that uses keyboard-interactive for password sign-in shows its prompt directly.
- Cancelling a password or interactive prompt stops that sign-in. A failed interactive challenge leaves an unused remembered password available for a future direct login.
- Apple Silicon source checks passed with 1,198 tests passed, 5 Windows-only skips and zero failures. The 300-cycle appliance fixture passed. A verified local Mac preview opened Standard SSH shells through both direct password and keyboard-interactive sign-in against disposable servers. Native Windows acceptance is pending.

## 1.4.0 — Mac preview updates

- Apple Silicon previews check for updates at launch and download the matching disk image in the background. Choose **NerdSSHell → Check for Updates…** to check again.
- NerdSSHell verifies the disk image's published size and SHA-256 and checks it with macOS before offering to open it. You finish the upgrade by replacing NerdSSHell in Applications.
- Apple Silicon source checks passed with 1,190 tests passing and 5 skipped.

## 1.3.0 — Apple Silicon macOS support

- Add a native macOS arm64 build with local Zsh terminals, Mac keyboard shortcuts, and the shared SSH, tmux, split-pane and SFTP workspace.
- Use macOS Keychain-backed encryption for opt-in remembered SSH passwords. SSH can also use the Mac's OpenSSH agent or a private key file.
- Add a macOS disk-image build, package verification, and a packaged loopback acceptance test. The Apple Silicon download is an ad hoc signed preview. macOS updates are installed manually.
- Remove vulnerable legacy glob copies from the installer build dependencies. Use ASAR 4.3.4 for packaging and Node's literal-path removal API for the Windows installer's temporary files.

## 1.2.14 — Dependency security and Windows maintenance

- Update Electron to 45.6.0, including embedded Node 24.23.0 and Chromium 156.0.8078.114. Update the Windows console provider to node-pty 1.2.0-beta.19.
- Refresh the build dependency graph, including fixes for the `tar` and `cross-spawn` advisories. Update the dependency inventories and keep CodeQL initialization and analysis on the same pinned release.
- Keep Windows installer upgrades within the selected current-user or all-users installation scope.
- Check the listed remote file size before an SFTP download begins. If the size changed, refresh the folder and select the file again.
- Coalesce overlapping Persistent terminal display refreshes after tmux pauses output, and keep each resume tied to its original pane and connection.
- Keep additional terminal control sequences out of history search and export, including sequences split across SSH output chunks.
- See [validation results](docs/VALIDATION.md) for the measured Windows and dependency checks.

## 1.2.13 — Terminal upload approval and lifecycle fixes

- Cancel pending terminal upload approval when its originating pane closes. Reopening the pane or replying to the old prompt cannot approve the upload.
- Share File SFTP transfer cleanup and keep each operation tied to its reviewed pane and selection.
- Consolidate Persistent SSH identity checks and bind terminal launch reservations to the exact shell record. Opening an existing terminal and launching a new one use the same capacity accounting.
- Verify the built Windows package against the updater's versioned recovery layout before publication.
- Add NerdSSHell's coding standards and agent review guidance. The architecture candidate passed real OpenSSH/tmux integration and the disposable Windows installer upgrade in [PR #45](https://github.com/zeidlern/NerdSSHell/pull/45).

## 1.2.12 — Windows update helper repair

- Fix update preparation on the Electron 45 package layout introduced in 1.2.10. The Windows helper now checks the recovery files for the installed application's version and verifies that their state is consistent before an old installation can be reopened.
- **Upgrading from 1.2.10 or 1.2.11:** save any unsaved work, quit NerdSSHell normally, and run the official 1.2.12 Windows installer once. Those clients run their own older helper and can stop after downloading the update. Later updates use the repaired helper.
- Add Windows regression coverage for the installed package layout and a link to manual-update guidance in the helper failure message. See [validation results](docs/VALIDATION.md).

## 1.2.11 — Ubuntu tmux compatibility and security fixes

- Restore Persistent SSH discovery on Ubuntu 26.04 LTS with tmux 3.6a. Reconnecting can find sessions left running by an earlier failed attempt. Session names containing spaces, underscores and pipes retain their identity.
- Make concurrent first-use host approvals respect the first saved fingerprint. A failed settings write leaves the endpoint untrusted so the next connection asks again.
- Bind SFTP uploads to the local file the user reviewed. Reject path controls that can disguise names or extensions, while preserving ordinary Unicode filenames.
- Update the packaged runtime and development SDK to Electron 45.3.4. Remove the affected picomatch dependency from node-gyp's build-file lookup and refresh the dependency inventories.
- Verified discovery, attachment and reconnection against real Ubuntu OpenSSH and tmux. See [validation results](docs/VALIDATION.md) for the test environment and Windows release checks.

## 1.2.10 — November dependency maintenance

- Ship official Electron 45.3.3 with Node 24.22.3 and Chromium 156.0.8078.100, including the November Node security fixes and upstream security backports. Pin the official Windows archive SHA-256 independently of the npm launcher package, whose latest available version remains 45.3.2 at this review.
- Prepare a separately verified 45.3.3 SDK for development and Windows acceptance. Check the actual Electron, Node and Chromium versions before application startup and SDK tests; reject an older runtime, corrupted SDK or missing/altered binary inventory provenance. Preserve existing installer, data and session identity.
- Require patched source-build Node 22.23.5+ or 24.22.3+ within the supported major lines, pin CI to 22.23.5, and add regressions rejecting earlier security levels and prereleases.
- Update ASAR to 4.3.2, the optional build proxy to global-agent 4.1.7, minimatch to 11.0.8, and compatible locked transitive dependencies. Remove the glob override because ASAR now declares a patched version range; retain the remaining scoped security overrides and adversarial build-consumer tests.
- Refresh dependency inventories and notices. Pin inventory generation to npm 12.2.2 and reject duplicate SPDX package IDs before writing an inventory. Actual Windows validation and remaining release gates are recorded in [validation results](docs/VALIDATION.md).

## 1.2.9 — Dependency security maintenance and AGPLv3 licensing

- Update Electron from 44.10.0 to 44.10.2 on the supported 44.x line. The runtime now includes Node 24.22.2 and additional Chromium, V8 and related upstream fixes.
- Repair the build dependency graph for CVE-2026-118773 (glob cancellation does not stop filesystem traversal) and CVE-2026-118764 (minimatch pattern amplification). Use version-qualified overrides for glob 14.0.4 and minimatch 11.0.5, preserving older unaffected API consumers and the existing optional build-proxy repair.
- Exercise the actual ASAR and electron-builder consumers with focused compatibility and adversarial regressions, and regenerate the full and runtime dependency inventories.
- Keep both Local and Remote file lists fully visible inside their scrollable viewports in compact terminal panes. Account for wrapped controls/status text without letting long directories expand the drawer, and cover list scrolling and transfer-button access in packaged Windows acceptance.
- Update the SHA-pinned CodeQL Action from 4.39.1 to 4.39.3, including its fix for missed alerts in changed paths containing spaces, special characters or non-ASCII characters.
- License the project-owned source in this release under GNU Affero General Public License version 3.0 only (`AGPL-3.0-only`). Include the complete license in the application, installer and release assets, and align package metadata and current documentation. The [matching source archive](https://github.com/zeidlern/NerdSSHell/archive/refs/tags/v1.2.9.zip) includes the [build instructions](https://github.com/zeidlern/NerdSSHell/blob/v1.2.9/README.md#build-from-source). Earlier releases retain their original terms; third-party components retain their respective licenses.
- Record local validation, GitHub alert observations and remaining Windows/release gates in [validation results](docs/VALIDATION.md). The announced November 11 Node security releases are not yet available and are not claimed as included; see [dependency maintenance](docs/DEPENDENCIES.md).

## 1.2.8 — Embedded runtime and dependency security maintenance

- Update Electron from 44.9.3 to 44.10.0, incorporating Node 24.22.1 and Chromium 152.0.7977.169. This closes the embedded-Node security follow-up recorded for 1.2.6 and 1.2.7 and includes upstream malformed-ASAR, archive-path and File System Access fixes.
- Update node-pty from 1.2.0-beta.15 to 1.2.0-beta.18 and pin the reviewed native module bytes. The ConPTY DLL and OpenConsole executable are byte-identical; preserve elevated-provider integrity, session ownership and shutdown protections.
- Update electron-builder from 26.15.3 to 26.18.1, including ASAR path-containment and NSIS extraction fixes. Refresh the lockfile, dependency inventories and runtime notices while retaining the scoped optional build-proxy override.
- Update the full-SHA pins for setup-node 7.1.0, upload-artifact 7.0.2 and CodeQL 4.39.1. Retain required Linux/Windows, dependency, secret and code-analysis gates; repeat exact Windows package and real-installer acceptance for the new dependencies.
- Preserve user data, installer identity, host verification, persistent sessions and the 1.2.7 updater shutdown repair. Versions through 1.2.6 may need one manual installation of the latest official installer. Release artifacts remain unsigned; current evidence and acceptance limits are recorded in [validation results](docs/VALIDATION.md).

## 1.2.7 — Updater shutdown handoff

- Fix a shutdown race where the app's update-control pipe closes just before the original app process exits, cancelling an already approved upgrade and leaving the app closed. After acknowledged release, allow up to five seconds for that same pinned process to exit before continuing the verified installation.
- Preserve explicit cancellation, bounded refusal when the app remains alive, process and installation identity checks, and protection against installing after a later unrelated quit. Add native Windows regressions for pipe closure before/after release, a parent that remains alive, and cancellation during the shutdown grace.
- An affected 1.2.4–1.2.6 client may need one manual installation of the latest official installer to receive this handoff repair. Older clients through 1.2.3 also require a manual upgrade for the earlier download repair.

## 1.2.6 — October dependency security updates

- Update Electron from 44.5.1 to 44.9.3, including the compromised eMudhra certificate mitigation and Chromium security backports. Preserve the existing installer identity, user data, SSH trust checks and session behavior.
- Update the locked build dependencies fast-uri to 3.1.9 and Undici to 6.29.1/7.30.1. Both supported and complete npm dependency audits report zero advisories at this review.
- Pin CI to Node 22.23.4 and require patched Node 22.23.4+ or 24.22.1+ within those supported major lines for source builds. Reject older build runtimes before dependency installation. Update the optional branding exporter to Pillow 13.0.0 on Python 3.11+.
- Keep Windows confirmation acceptance tied to the exact Electron version selected by the source, and refresh dependency inventories.
- Direct manual upgrades to the latest official Windows x64 installer, including the updater repair introduced in 1.2.4.
- Known remaining upstream dependency: Electron 44.9.3 still embeds Node 24.22.0. This update does not claim to incorporate every October 21 Node.js fix; see [dependency maintenance and exposure assessment](docs/DEPENDENCIES.md). Current validation and publication status are recorded in [validation results](docs/VALIDATION.md).

## 1.2.5 — GNU GPL v3 licensing

- License the project-owned NerdSSHell source in this release under GNU General Public License version 3.0 only (`GPL-3.0-only`), replacing the custom source-available license for this revision. Full license text is packaged with the Windows installer and published with the release assets.
- Permit personal and corporate use, modification and redistribution under GPLv3, including commercial redistribution subject to GPL source and notice obligations. Keep pre-1.2.5 release licensing unchanged.
- Align package metadata, source-build guidance, contributor guidance and public documentation. No application-runtime behavior or user-data format changes; Windows artifacts remain unsigned unless a particular asset states otherwise.

## 1.2.4 — Verified update downloads and installation

- Handle GitHub installer redirects through Electron's request API so the updater can validate each destination and stream the installer. Preserve credential omission, cancellation, download bounds and published size/SHA-256 checks.
- Wait for the original application's child processes to finish normal shutdown before the final running-app check. Keep the wait bounded and refuse unrelated or reopened instances; never terminate a process to install an update.
- Add real public download and disposable Windows installation/restart acceptance, alongside adversarial transport and consent regressions. Validation results are recorded in DEVELOPMENT-PROGRESS.md.
- Install 1.2.4 manually using its Windows installer once. Versions through 1.2.3 cannot download this repair through their existing updater. Future upgrades still require Upgrade approval and normal work/notes confirmations.

## Maintenance — Draft release discovery

- Discover existing drafts through GitHub's authenticated paginated release list when the published-tag endpoint returns 404. Reject ambiguous drafts and conflicting source metadata, retain existing release/asset identities and keep public verification credentialless.
- This publisher-only repair does not change application version 1.2.3 or any published tag or asset. Actual validation and publication recovery are recorded in DEVELOPMENT-PROGRESS.md.

## 1.2.3 — Persistent editing-key latency

- Batch adjacent pending Backspace and arrow-key events with typing in Persistent sessions, including normal/application cursor sequences and Shift/Alt/Ctrl arrow combinations. Preserve the first-key dispatch, exact input order, 512-byte request limit and per-event queue accounting.
- Keep Enter, Tab, other control/unknown escape events and multi-chunk pastes as separate acknowledgement barriers. Failures, input locking, snapshots, view/control replacement and disconnect still discard queued input rather than replay it.
- At 150 ms simulated RTT, 30 editing-key events over 957 ms finish echoing at 1,200 ms instead of 4,500 ms. This is a deterministic transport reproduction, not a measurement on the reporter's server. Actual validation and acceptance scope are recorded in DEVELOPMENT-PROGRESS.md.
- Install this update manually using the release's Windows installer. The existing automatic-download problem remains under separate investigation; this release does not include the unfinished updater experiment.

## Maintenance — Release publication

- Require an owner-created protected stable tag before automated publication; reuse the exact validated main Windows build and verify consumer asset checksums. Retire the one-off 1.2.2 publisher and preserve published release/tag bytes on retries.
- Document release recovery and the separate authorization needed for unattended tag creation. Application version and the published 1.2.2 installer remain unchanged; measured results are recorded in DEVELOPMENT-PROGRESS.md.

## 1.2.2 — Persistent-session typing latency

- Combine adjacent queued printable input into acknowledged batches of at most 512 bytes. The first key sends without an added timer; high-latency links no longer build a separate round-trip backlog for every printable key.
- Keep Enter, other control events and multi-chunk pastes as separate acknowledgement barriers. Preserve event/byte limits, Unicode byte order, per-view/control/snapshot identity checks, input-lock invalidation and discard-after-failure behavior. Standard SSH is unchanged.
- Add twelve deterministic latency/lifecycle regressions and a disposable real SSH/tmux delayed-reply test. At 150 ms simulated RTT, 80 keys typed over 790 ms finish echoing at 1,050 ms instead of 12,000 ms. This is not an EC2 or Windows end-to-end latency measurement. See [investigation and validation scope](docs/PERSISTENT-INPUT-LATENCY.md).

## 1.2.1 — Bounded display flush latency

- Preserve the first pending output chunk’s flush deadline instead of restarting it on every arrival. Continuous small output can no longer wait for a quiet gap or the 32 KiB threshold before display delivery.
- Keep renderer acknowledgements, byte limits, epoch/sequence validation and disconnect/recovery guards intact; chunks received during an outstanding frame wait for its acknowledgement.
- Add deterministic steady-stream, delayed/stale acknowledgement, threshold and discard regression coverage. This repairs a reproduced app buffering issue; the reported EC2/tmux lag and physical mouse failure are not yet attributed or certified fixed.

## 1.2.0 — Quick Connect for network devices

- Add an inline Quick Connect bar above saved connections, Enter/Connect and Ctrl+Alt+Q, reusable nonsecret login defaults, IP/DNS/IPv6 and account/port overrides.
- Open temporary Standard SSH terminals without saved profiles. Keep a bounded successful-destination history with clear/disable controls; promote a live connection to saved without replacing its terminal.
- Preserve host fingerprint approval and changed/revoked-key blocking. Temporary passwords/challenge answers stay in transport memory and never create remembered-password records.
- Add explicit generic/network-device mode that suppresses automatic Linux/tmux inspection, startup/task commands and persistence, including after Save and reload. SFTP remains an explicit user action.
- Bound pending attempts and live/retained views; retire temporary transport, secrets, prompts and workspace metadata safely on cancellation, loss and final closure. Preserve normal Standard close confirmations.
- Add appliance and lifecycle regressions, 300-cycle stress, and exact Windows pointer/keyboard acceptance. Actual measured results are recorded in the development progress and PR.

## 1.1.0 — Approved startup upgrades

- Check the official latest published stable Windows release at startup and offer Upgrade or Not now. No installer is fetched or launched until approval.
- Verify fixed repository/asset identity, bounded HTTPS downloads, declared size and SHA-256 before using a hidden, cancellable parent-exit handoff. Preserve normal Standard/local work and unsaved-note quit confirmations, exact install directory, data identity and Windows permission controls.
- Refuse ambiguous install registrations, canceled/stale approvals, corrupt downloads and reopened apps. New installers and uninstallers refuse running apps instead of terminating them.
- Existing 1.0.4 installations need the new version installed once before startup checks are available. Published 1.0.4 remains unchanged.
- This feature does not establish publisher signing or suppress Windows security/UAC policy.


## 1.0.4 — Interactive confirmations and connection recovery

- Add an advanced saved Standard SSH terminal baud rate and independent new-window override. Request both SSH PTY speed modes only when creating the terminal; preserve the server default, existing profiles and inherited task settings. Explain tmux/local restrictions and new-terminal/reconnect requirements.
- Present app-owned confirmations, including multiline paste and session/quit consequences, in one serialized themed dialog. Keep Continue/Paste and Cancel mouse/keyboard accessible, preserve response IDs and caller ownership checks, and keep the Windows parent enabled. Guard trailing double-clicks, reload/destruction and queue limits.
- Serialize first-use host-key approval through the existing in-app prompt with explicit Trust and connect, Cancel focused and stale-target cancellation. Keep changed/revoked-key blocking and Windows-protected password consent intact.
- Dismiss About on completed backdrop clicks while preserving inside clicks, selection, Close/Escape, focus return and background-control isolation.
- Cancel disconnected sign-in prompts and pending command collectors; release retired transport/view references and temporary listeners. Preserve Persistent work, ordered input and Standard SSH's explicit new-shell requirement.
- Add bounded runtime/operation diagnostics and 120 synthetic plus 100 real loopback lifecycle cycles. The original lengthy-session lag report and exact Win32 cursor/capture mechanism remain unverified; no speculative Electron change.
- Establish the current official development checkout and owner-requested recovery checkpoints. Existing v1.0.3 release, tag and assets remain unchanged. The owner authorized publication and local upgrade as 1.0.4.
- Measured validation and pending limitations are recorded in [development progress](DEVELOPMENT-PROGRESS.md).

## 1.0.3 — Remember SSH passwords

- Add an opt-in **Remember password on this Windows account** preference in saved connections and SSH password sign-in prompts.
- Encrypt remembered login passwords with Windows account protection in a separate bounded credential file. Keep plaintext passwords out of profiles, ordinary settings/backups, renderer state and diagnostics.
- Reuse remembered passwords after app restart while preserving host verification. Save only passwords accepted during a successful verified sign-in; never save private-key passphrases or interactive one-time responses.
- Add **Forget password** without disconnecting active sessions. Remove stored credentials when the server, port, username or authentication method changes, remembering is disabled, the profile is deleted, or remembered authentication is rejected.
- Guard canceled prompts, stale sign-in results, concurrent Forget/profile edits, unavailable encryption and failed storage writes. Add adversarial regressions and packaged Windows restart/readback acceptance.

## 1.0.2 — Documentation, Help and resource limits

- Open the Wiki manual, connection guide, troubleshooting, repository, issues and releases from **Help and about**, using validated fixed browser destinations.
- Bound discovery to 1,024 panes per server and terminal views to 64 across the application. Preserve existing view identities and remote work; additional sessions remain available in the sidebar.
- Keep a Standard connection's reserved first view available without a transient overflow warning.
- Refresh the README, manual, support and contributor guides, bug/feature forms and pull-request template. Welcome focused contributions through the maintainer's review process.
- Remove obsolete working notes from the documentation and retain current technical guides and release validation.
- Remove the vulnerable optional build logging dependency by selecting compatible `global-agent` 4.1.3. Require audits of both supported and complete dependency graphs; test proxy forwarding, cache, exclusions and checksum rejection.
- Require Node.js 22.12.0 or newer for source builds; synchronize package, application, installer and dependency inventory metadata.
- Bound abandoned SSH transport cleanup after graceful disconnect; cleanup remains tied to the original socket and leaves persistent work running.
- Bundle the project license and third-party notices in the application and verify their exact bytes during packaging.
- See [validation](docs/VALIDATION.md) for measured checks and distribution status.

## 1.0.1 — Compatible application identity

- Use package `nerdsshell`, Windows app ID `app.nerdsshell.desktop`, the `nerdsshell` UI/IPC protocol and the NerdSSHell native bridge.
- Preserve the installer GUID and existing settings directory for upgrades; use the current directory for new installations. Keep explicitly isolated profiles separate and reject unsafe paths.
- Retain persistent-session tokens and keys across compatible clients. Discovery and reconnect do not launch jobs.

## 1.0.0 — NerdSSHell desktop workspace

- Combine persistent tmux sessions, Standard SSH, local PowerShell and Command Prompt in tabs and resizable split panes.
- Include per-pane File SFTP, Actions and Favorites, a separate command workbench, and configurable terminal/application colors.
- Add background waiting alerts and a Scratchpad with local spelling, syntax highlighting, word wrap and explicit text-file saving.
- Use Electron 44.5.1 and hardened packaged resources. Installers are unsigned unless the specific artifact is identified as signed.
- Include source-available license terms and third-party notices. Source use and distribution are governed by [LICENSE](LICENSE).
