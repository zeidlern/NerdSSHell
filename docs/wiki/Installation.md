# Installation, upgrades and removal

[Manual home](Home.md) · [Codex prompts](Install-with-Codex.md)

## Choose your installation route

For Windows 11 x64, use the Setup executable. For an Apple silicon Mac, use the direct disk image. Both include their runtime and work without Node.js, Git or Codex.

The [iPadOS 18+ project](https://github.com/zeidlern/NerdSSHell/blob/main/iPad/README.md) is available as source only in 1.5.0. There is no public iPad installer, TestFlight invitation, App Store download or trial offer. The Mac App Store staging target is developer-only.

Desktop source builds require Git, Node.js/npm and network access for dependencies and packaging tools.

Project-owned source starting with NerdSSHell 1.2.9 uses [AGPLv3 only](https://github.com/zeidlern/NerdSSHell/blob/main/LICENSE) (`AGPL-3.0-only`), including its source-delivery and notice obligations and Section 13's source offer for modified covered versions of NerdSSHell that users interact with remotely over a network. Earlier published releases retain their original terms; for example, [v1.2.8 remains GPL-3.0-only](https://github.com/zeidlern/NerdSSHell/blob/v1.2.8/LICENSE). Use the license belonging to the revision you build. Third-party components retain their own licenses.

Check [Releases](https://github.com/zeidlern/NerdSSHell/releases) for available assets, signing status and known limitations. A source archive is not a Windows installer. Use source builds when no Windows asset is available.

## macOS (Apple Silicon)

Use an Apple silicon Mac with [macOS 13 Ventura or later](https://www.electronjs.org/blog/electron-44-0#removed-macos-12-support). The 1.5.0 direct download requires Developer ID signing and Apple notarization of both the app and disk image. The exact filename `NerdSSHell-1.5.0-arm64-Preview.dmg` lets older versions recognize the update. Some update prompts still say “preview.” Earlier previews such as 1.4.6 used an ad hoc app signature and an unsigned, unnotarized disk image.

### Install or replace the app

Save your Scratchpad and finish local Zsh or Standard SSH work. Quitting can stop those jobs. Persistent tmux sessions stay on the server. Keep a private backup of your settings. Choose one download route.

- **In-app update.** Choose **NerdSSHell → Check for Updates…**. After verification, select **Open Disk Image** or defer with **Not Now**. Starting with 1.4.0 the app checks at launch and downloads a newer image in the background. Starting with 1.4.6 it also checks hourly and suppresses repeat offers for a dismissed version during that session.
- **Manual download.** For a new install or an upgrade from 1.3.0, download the matching DMG and `SHA256SUMS.txt` from the same [GitHub release](https://github.com/zeidlern/NerdSSHell/releases). In Terminal, type `shasum -a 256` followed by a space, drag the downloaded image into Terminal and press Return. Compare the complete digest with the line for the exact filename before opening the image.

Quit NerdSSHell normally. Drag NerdSSHell from the mounted image into Applications and confirm replacement if prompted. Eject the disk image and open the copy in Applications. Check **Help and about** for the intended version. Stop on any unexpected publisher, Gatekeeper warning or checksum mismatch. Keep security controls enabled.

Opening a disk image alone never replaces the installed app. A fresh direct installation stores its profile under `~/Library/Application Support/nerdsshell`. An existing legacy `betterssh` profile takes precedence. Keep both folders intact if both exist. When moving from Windows, add the connections on the Mac, check the fingerprints, choose the local key files and re-enter passwords. Connect to the same SSH account and tmux socket to find existing Persistent sessions.

### Build a local Mac copy

Use an arm64 build of Node **22.24.0+ within 22.x** or **24.24.0+ within 24.x**, npm and Xcode. In a clean checkout, use the canonical temporary path for the Mac test fixtures.

```sh
export TMPDIR="$(node -p "require('node:fs').realpathSync(require('node:os').tmpdir())")"
npm ci --omit=optional
npm run check
npm test
npm run dist:mac
npm run verify:package:mac
```

The local `npm run dist:mac` command creates an ad hoc–signed `dist/mac-arm64/NerdSSHell.app` and an unsigned `dist/NerdSSHell-<version>-arm64.dmg`. Developer ID signing and notarization use a separate release process. See [Mac acceptance](https://github.com/zeidlern/NerdSSHell/blob/main/docs/TESTING.md#macos-build-and-packaged-acceptance) for disposable testing and [release procedures](https://github.com/zeidlern/NerdSSHell/blob/main/docs/PUBLIC-RELEASE.md) for signing.

## Windows requirements

Use Windows 11 x64, a normal Windows user account, and adequate free disk space. Source builds need substantially more disk space than the installed application. The project's CI uses **Node 22.24.0 x64**; for source builds, use **22.24.0 or later within Node 22.x**, or **24.24.0 or later within Node 24.x**, on x64. Reopen PowerShell after installing Git/Node so PATH updates take effect.

For remote work, you need a reachable SSH server, an authorized username and password/key/agent. File transfer requires the server's SFTP subsystem. Persistent mode needs tmux 3.2 or newer and a suitable Unix-like shell. Local PowerShell/Command Prompt do not require a remote server.

Do not expose a home server's SSH port to the internet just to use NerdSSHell; a trusted LAN or properly managed VPN is enough when it provides connectivity.

## Route A: an official installer

The 1.5.0 Windows asset is `NerdSSHell-1.5.0-x64-Setup.exe`. It has no Authenticode signature. Verify the file against `SHA256SUMS.txt` and follow your normal security policy.

**Upgrading from 1.2.10 or 1.2.11:** these versions can finish downloading an update and then report “Windows update helper could not be prepared.” Their helper expects a DLL absent from the official Electron 45 package. Save your notes, finish local or Standard SSH work, quit normally, and install 1.2.12 or later once using the steps below. Persistent sessions stay on the server and can be reattached after startup.

Versions through 1.2.3 can announce a newer release but fail to download it. Download and install the latest official Windows x64 installer from [Releases](https://github.com/zeidlern/NerdSSHell/releases) manually once; it includes the updater repair introduced in 1.2.4. Save notes, finish local/Standard SSH work and exit normally before installing.

Versions 1.2.4–1.2.6 can cancel an approved upgrade when their control pipe closes during normal app shutdown. If the app closes but does not finish upgrading or restart, manually install the latest official installer once to receive the handoff repair introduced in 1.2.7. Reopening the old client and retrying its update offer may encounter the same race.

1. Open the project's [Releases](https://github.com/zeidlern/NerdSSHell/releases) page. Choose a release whose notes describe the Windows x64 artifact, its signing status and known limitations. Download the `...-x64-Setup.exe` asset, not GitHub's automatic source-code ZIP.
2. Compare the download's SHA-256 with the checksum published for that exact asset. In PowerShell, using your real download path:

   ```powershell
   $installerPath = Read-Host 'Full path to the downloaded installer'
   Get-FileHash -LiteralPath $installerPath -Algorithm SHA256
   Get-AuthenticodeSignature -LiteralPath $installerPath |
       Format-List Status,StatusMessage,SignerCertificate
   ```

   A matching hash checks byte identity, rather than publisher identity. For a signed release, the signature must be valid and the publisher must match the release documentation. An unexpected publisher or invalid signature is a reason to stop.
3. Save notes and finish local/Standard SSH work. Exit an existing NerdSSHell normally. Do not use Task Manager to kill it as a routine upgrade step.
4. Run the installer interactively as your normal user. Keep the existing installation directory on upgrades unless release instructions say otherwise. A per-user install is the normal route.
5. Launch NerdSSHell from Start, open **? / Help and about**, and verify the version. Begin with a disposable test session.

**Unsigned builds:** Windows may report an unknown publisher or apply reputation-based blocking. Check the release's documented provenance and signing status through your normal security process. Do not disable Defender, SmartScreen, signature checks or organizational controls. Stop on security detection or a checksum mismatch.

## Route B: build from reviewed source

Open a normal Windows PowerShell terminal in a directory where you keep source projects. The public repository can be cloned without credentials. If a tool requests authentication for another operation, use normal Git/Git Credential Manager prompts; never embed tokens in clone URLs or AI chat.

```powershell
git clone https://github.com/zeidlern/NerdSSHell.git
if ($LASTEXITCODE -ne 0) { throw 'Clone failed.' }
Set-Location NerdSSHell
git status --short
git rev-parse HEAD
node --version
npm.cmd --version
```

For a reproducible release build, check out the published tag or full commit SHA for the intended version, then record `git rev-parse HEAD`. Preserve local changes in existing checkouts; use a new directory rather than resetting or overwriting them.

Inspect `AGENTS.md`, `SECURITY.md`, `package.json` and `scripts/Install-Windows.ps1`. The supplied helper runs locked dependency installation, source checks, unit tests, Windows packaging and package verification:

```powershell
powershell.exe -NoProfile -File .\scripts\Install-Windows.ps1 -BuildOnly
if ($LASTEXITCODE -ne 0) { throw 'Build or verification failed; do not install.' }
node .\scripts\Verify-Notices.cjs
if ($LASTEXITCODE -ne 0) { throw 'License notice verification failed.' }
```

`-BuildOnly` stops before installation. The helper prints the exact versioned installer location and SHA-256. It does **not** run every packaged UI acceptance fixture, create a settings backup, enable signing or prove that the application is secure. It uses `npm ci --omit=optional`; replacing this with unrestricted `npm install` changes the supported dependency graph.

Inspect the generated artifact, then run that exact installer interactively. Alternatively, the helper without `-BuildOnly` rebuilds, verifies and installs silently for the current user; `-NoLaunch` prevents automatic launch. It refuses to install while the current application or a legacy executable runs. For first-time users, build first and run the installer interactively to review the steps.

If PowerShell policy blocks the helper, do not use `-ExecutionPolicy Bypass` or disable policy. Use the manual commands below only where your machine's policy permits development, or consult its administrator:

```powershell
npm.cmd ci --omit=optional
if ($LASTEXITCODE -ne 0) { throw 'Dependencies failed.' }
npm.cmd run check
if ($LASTEXITCODE -ne 0) { throw 'Source checks failed.' }
npm.cmd test
if ($LASTEXITCODE -ne 0) { throw 'Tests failed.' }
npm.cmd run dist
if ($LASTEXITCODE -ne 0) { throw 'Packaging failed.' }
npm.cmd run verify:package
if ($LASTEXITCODE -ne 0) { throw 'Package verification failed.' }
node .\scripts\Verify-Notices.cjs
if ($LASTEXITCODE -ne 0) { throw 'Notices failed.' }
```

From an already prepared checkout, `npm.cmd start` launches the development app. It is not a sandboxed substitute for an isolated test profile: it can use the same application data as the installed app. Do not run development and installed copies against real settings concurrently.

## Upgrade and rollback

Before an upgrade, locate the actual data folder, close the application and copy the entire folder privately. Fresh installations use `%APPDATA%\nerdsshell`; upgrades retain an existing `%APPDATA%\betterssh` legacy folder. Confirm which contains `settings.json`. Startup does not copy, merge or delete either folder. The UI has no visible Data folder button. Do not create/delete directories based only on the display name. Backups contain private profiles, trust pins and possibly terminal output. The installer helper does not create this backup.

After upgrading, check About, saved connections, trust behavior, Favorites and disposable persistence. Package/app ID use current NerdSSHell identity; the original installer GUID and existing data directory preserve upgrades. If both default folders exist, startup selects legacy data and leaves the current folder untouched. Review that state deliberately; do not merge or delete either copy blindly.

For rollback, stop and retain both the old backup and current data. Install only an earlier verified artifact, and do not assume newer settings can be read by older builds. Restore a compatible backup only deliberately while the app is closed. Rollback does not restore a terminated remote process.

## Uninstall

Use **Windows Settings > Apps > Installed apps > NerdSSHell > Uninstall**. Save notes and close local work first. The configured uninstaller preserves application data. That is useful for reinstalling, but it is not a privacy wipe. Review and remove retained data/backups separately after confirming you no longer need them. Uninstalling the Windows app does not itself delete server-side tmux sessions; never terminate remote jobs merely to remove a local installation.

## Automatic update checks (1.1.0 and later)

Packaged Windows x64 launches check the latest published stable release on the official GitHub repository. Starting with 1.4.6, they also check every hour while open. If newer, choose **Upgrade** or **Not now**. Not now downloads nothing and dismisses that version for this session; a newer release can still be offered. Source, SDK and debugging acceptance launches do not run this check.

Upgrade downloads the matching installer, verifies its size and published SHA-256, then uses normal quitting. Unsaved notes and Standard/local console consequences still require their existing confirmations; canceling them cancels the upgrade. Persistent remote work remains running. The helper waits for the app to exit, refuses reopened/other app instances, installs into the exact registered current directory and reopens the new version. Separate custom data directories are retained; ambiguous registrations or unsafe data/install overlaps require a manual upgrade.

If both a current-user and an all-users installation are registered, upgrade each copy manually with the official installer. Choose the matching scope and keep the two installation folders separate. Exit NerdSSHell normally before running setup.

Windows security or UAC prompts still apply, and unsigned packages have no verified publisher identity. A failed check/download leaves the app usable. Version 1.0.4 has no startup checker. Install a newer version manually to enable future offers.
