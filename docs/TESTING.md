# Development and acceptance checks

Use Node 22 x64 version 22.23.5 or later within the 22.x line and the committed lockfile. Node 24 x64 version 24.22.3 or later within the 24.x line is also supported. Windows 11 x64 is the supported desktop target. Run from the repository root:

```powershell
npm.cmd ci --omit=optional
node .\scripts\Verify-Publication.cjs --installed
npm.cmd run check
npm.cmd test
```

`npm run check` checks JavaScript syntax, package/lock/branding consistency, UI references and publication regressions. The project uses JavaScript/CommonJS and C#; it has no separate TypeScript type-check or linter command. Do not report those unavailable commands as passes.

## Disposable SSH integration

`npm run test:integration` uses the isolated OpenSSH/tmux fixture configured by `scripts/ci-sshd.sh` in the Linux CI runner. That script is for an expendable CI environment; do not use it to change global SSH settings on a user's server or workstation. Tests without a configured fixture may skip and must be reported as skipped.

The suite covers verified authentication, two independent endpoints/session identities, stable process ownership through recovery, ordered input, mixed Persistent/Standard sessions and file transfer. Self-contained unit integrations also create ephemeral loopback SSH/SFTP servers with synthetic credentials. Never use production accounts, sessions or real terminal transcripts as fixtures.

## macOS build and packaged acceptance

Run on Apple Silicon with the supported arm64 Node/npm toolchain, Xcode and tmux 3.2 or newer available on PATH.

```sh
export TMPDIR="$(node -p "require('node:fs').realpathSync(require('node:os').tmpdir())")"
npm ci --omit=optional
npm run check
npm test
npm run dist:mac
npm run verify:package:mac
node scripts/Packaged-Mac-Smoke.cjs
```

Using the canonical temporary path keeps the existing fixture symlink checks in effect on macOS. The packaged smoke exercises the local Zsh launcher, PTY interaction, Standard SSH, SSH agent authentication, discovery and reattachment of an existing tmux session, and SFTP transfers against an isolated loopback fixture. The unit suite uses a synthetic asynchronous Keychain provider to cover consent, credential binding and failure handling. The packaged smoke signs in with a synthetic password and leaves Remember password cleared.

`node --test test/release-updater.test.cjs test/mac-preview-updater.test.cjs test/mac-update-main.test.cjs` covers preview selection, download integrity, disk image verification and quarantine invocation, the application menu, consent and cancellation. These tests use controlled release responses and stub the system opener. Record real `hdiutil verify`, Gatekeeper behavior and manual installation separately for the exact disk image.

Run live Keychain acceptance from an interactive Apple Silicon Mac with a disposable macOS account, a test app profile and a disposable SSH server with a synthetic password. Open the Developer ID–signed build from the verified DMG, opt in to remembering that password, quit and relaunch, and reconnect. Repeat after upgrading between two builds signed by the same Developer ID. Use Forget password and confirm the next sign-in prompts again. Record the source and DMG digests and whether those operations passed.

## Windows build and packaged acceptance

```powershell
npm exec --yes --package=npm@12.2.3 -- node scripts/Generate-SupplyChain.cjs
npm.cmd run dist
npm.cmd run verify:package
node .\scripts\Verify-Notices.cjs
node .\scripts\Prepare-Electron-SDK.cjs
$env:ELECTRON_OVERRIDE_DIST_PATH = Join-Path $PWD ('.local/electron-sdk-' + (Get-Content package.json -Raw | ConvertFrom-Json).electronRuntime.version + '-win32-x64')
node .\scripts\Elevated-Console-Smoke.cjs --asar dist/win-unpacked/resources/app.asar
node .\scripts\Packaged-Password-Smoke.cjs
node .\scripts\Packaged-Confirmation-Smoke.cjs
node .\scripts\Scratchpad-Spelling-Smoke.cjs
node .\scripts\Packaged-PerPane-Smoke.cjs
```

Run acceptance scripts only in an approved disposable Windows test environment. They use temporary profiles, synthetic output and owned loopback sessions; inspect each fixture before running it. Package verification checks real executable/resource bytes, rather than configuration alone. The packaged UI fixture exercises actual preload/IPC, shells, SSH, SFTP and workbench behavior.

Remembered-password acceptance launches the actual packaged application with a generated loopback SSH key and a separate explicit user-data directory. It verifies Windows-protected ciphertext, a genuine app restart without another password prompt, live-session preservation on Forget, declined/failed saving, rejected-password eviction and fresh replacement. Reports contain only check names, artifact digests and owned fixture metrics; never include real profiles, plaintext passwords or copied credential files.

The PowerShell acceptance fixture waits for a fresh native prompt after each completed command and for the corresponding renderer write to drain before submitting the next command. A result marker alone does not establish that the shell is ready for more input. Prompt observation binds the original view, generation and local shell identity; it never retries commands or synthesizes cursor replies. Commands deliberately left running for the Ctrl+C check require their result marker without waiting for completion. Command failures preserve bounded terminal/cursor diagnostics and a screenshot in the disposable acceptance evidence.

Source builds and tests must not overwrite installed user data. An ordinary `npm start` can use the installed app's default data directory; use a new explicit absolute `--user-data-dir` or a fixture's isolated profile. Close apps normally, save notes and finish local/Standard work before installation or upgrade.

A no-UAC administrator bridge fixture validates transport/provider ownership, rather than genuine Windows consent. CI cannot establish physical notification/audio behavior, native dialog interaction, alternate-account UAC, clean-user installation, IME/accessibility or every display setup. Record those manually against the exact source SHA, installer hash and Windows environment.

## Dependencies, secrets and results

See [dependency maintenance](DEPENDENCIES.md) for supported/full-lock audit policy, [security architecture](SECURITY-REVIEW.md) for adversarial coverage and [release process](PUBLIC-RELEASE.md) for distribution checks. Do not weaken a test, host verifier or scanner to obtain a pass.

Record actual commands, pass/failure/skip counts, platform, source SHA, package version and artifact hashes. Keep diagnostics containing private paths, clipboard text or terminal data outside tracked source. [Validation results](VALIDATION.md) records the current release's measured scope.

The shared-confirmation fixture loads the exact unmodified ASAR main/UI/preload under the locked Windows Electron SDK with a memory clipboard and hidden owned windows. The fixture uses an OS-assigned loopback port and seeds the disposable profile before the main startup callback. It never reads or writes the Windows clipboard or runs the fused production executable. It exercises real paste IPC, pointer/keyboard Continue and Cancel, exact original-destination input, queue/double-click/backdrop/stale-target behavior and OS-enabled parent state. The production-executable per-pane fixture separately verifies pointer approval/cancellation of owned Standard disconnects and preservation of its sibling connection. These complementary scopes must remain explicit.

## Startup updater acceptance

Run `node scripts/Startup-Update-Smoke.cjs` for exact-ASAR Windows SDK startup prompts. Its public-release transport, current app identity and installer handoff are controlled fixtures; no real release download, user profile, clipboard or installation is involved. Real pointer Upgrade/Not now and corrupt-download refusal are exercised.

Run `node scripts/Update-Handoff-Smoke.cjs` for owned inert Windows parent/installer/restart processes with explicit registry/process-enumeration fixtures. It must prove actual parent-exit persistence, nonce consent/cancellation, file integrity and conservative cleanup. It never modifies the installed user application or real registry. Source helper changes require a new exact-package receipt; do not infer native Windows passes from synthetic tests.

## Real release updater acceptance

`Published Windows update acceptance` runs in the official disposable GitHub-hosted Windows VM. It installs the digest-pinned 1.2.10 release, verifies its Electron 45 file layout and exercises its startup offer, decline and visible helper-preparation failure. A separate controller loads the exact candidate ASAR under its locked SDK and downloads the pinned public 1.2.11 installer over Chromium HTTPS. The controller stages the workflow-built candidate installer from disk and asks the candidate's unmodified helper to upgrade the running 1.2.10 installation. It checks normal parent exit, NSIS installation, restart, exact installed ASAR bytes and preservation of synthetic profiles, pins, preferences and archives. The controller supplies the source version and selects the installer. Diagnostic worker wrappers must be disabled for final acceptance. Workstation, self-hosted and fork guards apply.

The same hosted run installs and reinstalls the candidate for all users in a separate fixture directory. It checks the exact installed ASAR, both installation and uninstaller registrations, removal of a machine-only fixture file during reinstall, and preservation of the current-user installation, uninstaller and synthetic data. The fixture uses the runner's existing administrator token. Interactive UAC prompts and alternate-account installation need separate evidence.

The request adapter is covered by `test/release-transport.test.cjs`: reviewed redirects, refused authentication, cancellation, truncated/error responses, bounded backpressure and Electron's early Writable close. Public bytes and Windows helper behavior require separate real transport and native receipts.

## Quick Connect acceptance

Run `node --test test/generic-appliance.integration.test.cjs` on Windows or Linux for 300 real loopback appliance cycles, including password refusal, interactive MFA/cancel, transport loss and shell refusal. The fixture asserts zero exec requests, automatic input and unsolicited SFTP, then checks owned resource cleanup. This does not emulate an actual Cisco/Juniper/Arista release or prove renderer-memory behavior.

After a fresh package build, `node scripts/Packaged-Quick-Connect-Smoke.cjs` exercises actual main/preload/renderer pointer/keyboard interactions with generated SSH peers and explicit disposable data. It does not use owner profiles, physical clipboard, real network devices or global security settings. Its JSON receipt preserves actual scope and owned cleanup.
