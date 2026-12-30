<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/branding/nerdsshell/production/wordmark-dark-tagline.svg">
  <source media="(prefers-color-scheme: light)" srcset="assets/branding/nerdsshell/production/wordmark-light-tagline.svg">
  <img alt="NerdSSHell — Built for nerds with server problems" src="assets/branding/nerdsshell/production/wordmark-light-tagline.svg" width="740">
</picture>

# NerdSSHell

**A better SSH workspace for AI work.**

NerdSSHell brings your remote AI servers, home lab, split terminals, SFTP transfers and shared notes into one workspace on Windows and Apple Silicon Macs. A persistent tmux session keeps remote work running when you close the client, so you can reconnect later. Open local PowerShell or Command Prompt on Windows, or Zsh on macOS.

[User manual](https://github.com/zeidlern/NerdSSHell/wiki) · [Download latest release](https://github.com/zeidlern/NerdSSHell/releases/latest) · [Report a bug](https://github.com/zeidlern/NerdSSHell/issues/new?template=bug_report.yml) · [Request a feature](https://github.com/zeidlern/NerdSSHell/issues/new?template=feature_request.yml)

## Get NerdSSHell

[**Latest stable release**](https://github.com/zeidlern/NerdSSHell/releases/latest) · [Product page](https://www.burningtokens.net/category/nerdsshell.html) · [Release history](https://github.com/zeidlern/NerdSSHell/releases)

Use the assets and checksums for the version shown on GitHub. The 1.5.0 release plan covers two desktop downloads and a native iPad project.

| Platform | What to look for in 1.5.0 |
| --- | --- |
| Windows 11 x64 | `NerdSSHell-1.5.0-x64-Setup.exe` is the unsigned Windows installer. Check its SHA-256 and follow your normal security policy. |
| Apple silicon Mac | `NerdSSHell-1.5.0-arm64-Preview.dmg` is the direct download. The release requires Developer ID signing and Apple notarization of both the app and the disk image. Older updaters require the `Preview` filename. |
| iPadOS 18 or later | [Native iPad project](iPad/README.md) in the source tree only. There is no public iPad installer, TestFlight invitation, App Store download or trial offer. |

The iPad client supports SSH tabs, split panes, Ed25519 keys in Keychain, SFTP, keyboard shortcuts and Scratchpad paste review. The regular development build includes all features. See [iPad testing and limitations](iPad/ACCEPTANCE.md) for the scope of device and StoreKit checks. The separate Mac App Store target is for developer inspection only.

## Screenshots

The screenshots below use the actual **NerdSSHell 1.4.6** application interface, rendered with Windows or macOS platform settings and synthetic demonstration sessions, folders and terminal output. They do not show private servers or measured performance. Click any image to view it at full size.

### Windows — remote AI workspaces, local PowerShell and Command Prompt

Monitor a model server and service logs side by side, with a syntax-highlighted shared scratchpad and Quick Connect available from the sidebar.

![NerdSSHell 1.4.6 Windows interface showing two remote SSH terminals, Quick Connect, PowerShell and Command Prompt launchers, and the shared scratchpad](docs/screenshots/v1.4.6-windows-workspace-dark.png)

### macOS — remote sessions and a native local Zsh option

The Mac interface replaces Windows-specific console launchers with Zsh. The same SSH layouts, connection list, commands and notes remain available.

![NerdSSHell 1.4.6 Mac interface showing remote terminals, the Zsh launcher and the shared scratchpad](docs/screenshots/v1.4.6-mac-workspace-dark.png)

Switch to a single local Zsh shell while retaining remote sessions in the other tabs.

![NerdSSHell 1.4.6 Mac interface with a local Zsh terminal, remote session tabs and Markdown notes](docs/screenshots/v1.4.6-mac-zsh-dark.png)

<details><summary>Single-terminal layout on Windows</summary>

![NerdSSHell 1.4.6 Windows interface with one selected SSH terminal and scratchpad](docs/screenshots/v1.4.6-windows-single-dark.png)

</details>

## Desktop features

| Feature | What it helps you do |
| --- | --- |
| Quick Connect | Enter an IP or DNS name and open a temporary SSH terminal for a router, switch or host, using reusable login defaults |
| Saved SSH connections | Keep server settings and approved host fingerprints together. Optionally remember passwords with Windows account protection or macOS Keychain encryption |
| Persistent sessions with tmux | Close the client and reconnect to remote work later |
| Standard SSH | Open an ordinary remote shell without requiring tmux |
| Local terminals | Run PowerShell and Command Prompt on Windows, including Administrator consoles, or Zsh on macOS |
| Tabs and split panes | Arrange one, two or four terminals with resizable dividers |
| File SFTP | Browse Local/Remote folders per terminal and copy files with upload/download confirmation |
| Actions and Favorites | Submit configured commands into their originating terminal |
| Command workbench | Review a script and run it in a new selected console |
| Scratchpad and alerts | Keep plain-text notes and receive optional alerts for recognized background prompts |
| Preferences | Customize terminal colors, clipboard behavior, commands and history |

## Install

Both desktop downloads include their runtime. You can use them without Node.js, Git or Codex. Before upgrading, save notes and finish work in local consoles and Standard SSH shells. Quitting can stop those jobs. Persistent sessions stay on the remote server.

**Windows.** Select **Upgrade** to download and verify the installer, then approve the normal quit prompts. Canceling a quit prompt cancels the upgrade. **Not now** dismisses the offer for this session. Starting with 1.4.6, the packaged app checks at launch and every hour while open.

<details><summary>Upgrading from older 1.2.x releases</summary>

Versions through 1.2.3 require a manual installer download to receive the updater repair in 1.2.4. Once installed, later upgrades use the corrected download path.

Versions 1.2.4–1.2.6 can also cancel an approved upgrade during app shutdown. If the app closes without completing the upgrade or restarting, manually install the latest official installer once to receive the handoff repair introduced in 1.2.7.

Versions 1.2.10 and 1.2.11 can finish downloading an update, then report “Windows update helper could not be prepared.” Quit normally and install 1.2.12 or later manually once. The fix applies to updates started by the new version.

</details>

For manual installation, compare your download with the matching entry in `SHA256SUMS.txt`. A matching hash confirms the bytes. The Windows installer has no Authenticode publisher signature. Keep the existing installation folder and scope. See [installation, upgrades and removal](docs/wiki/Installation.md).

**Mac.** Starting with 1.4.0, the app checks at launch and downloads a matching disk image in the background. Starting with 1.4.6, it also checks hourly. Choose **NerdSSHell → Check for Updates…** to check manually. After verification, choose **Open Disk Image**, quit NerdSSHell and drag the new app into Applications. Opening the disk image does not install it. Users of 1.3.0 can install the latest release manually. See [Mac verification and source builds](docs/wiki/Installation.md#macos-apple-silicon).

Remote connections require a reachable SSH server. Persistent sessions need **tmux 3.2 or newer**; file transfer needs the server's SFTP subsystem. Local consoles work without a server.

## Quick Connect

Use **Quick Connect** above the saved connections. Enter an IP address or DNS name and press Enter or Connect. Set a default username, port and password/key/agent authentication through its settings button. **Ctrl+Alt+Q** on Windows or **Command+Option+Q** on macOS focuses the address box. Examples include `core-r1`, `netops@router.example:2222` and `[2001:db8::10]:2222`.

Quick connections use plain SSH network-device mode without automatic Linux/tmux commands. They are temporary until **Save connection** is chosen. Host verification and Standard SSH close confirmations still apply. Recent destinations can be cleared or disabled; temporary passwords are not saved. See [Quick Connect and trust](docs/wiki/Connections-and-Trust.md).

## First connection

1. Add a connection with the server address, username and authentication method.
2. Verify the server's host fingerprint through an independent trusted source before accepting it.
3. Create a **Persistent session** to keep work on the server, or uncheck persistence for **Standard SSH**.
4. Choose a layout, open **File SFTP**, or use the **Scratchpad** as needed.

**Persistent Close/Disconnect leaves remote work running.** **End** terminates it after confirmation. A server reboot or server-side termination still stops that work. Standard SSH and local consoles cannot be reattached after closure and their work may stop.

**Actions and Favorites send a command plus Enter into the current terminal context.** Built-in updates, restart, shutdown, and service or container restarts ask for native confirmation before sending input. Check the host, account, program and partial input line before clicking. The separate workbench provides command review for a new console.

Disk recording is off by default. Archives, exports, saved notes and backups are plaintext. Copy-on-selection is on by default and can put terminal text into Windows clipboard history. Read [security and privacy](docs/wiki/Security-and-Privacy.md).

## Build from source

For Apple platforms, see the [Mac build steps](docs/wiki/Installation.md#macos-apple-silicon) or the [iPad build guide](iPad/README.md).

Use Windows 11 x64, Git and **Node 22 x64 version 22.24.0 or later within the 22.x line**. Node 24 x64 version 24.24.0 or later within the 24.x line is also supported. Clone the repository and select the release tag or commit you intend to build:

```powershell
git clone https://github.com/zeidlern/NerdSSHell.git
Set-Location NerdSSHell
git rev-parse HEAD
powershell.exe -NoProfile -File .\scripts\Install-Windows.ps1 -BuildOnly
if ($LASTEXITCODE -ne 0) { throw 'Build or verification failed.' }
node .\scripts\Verify-Notices.cjs
if ($LASTEXITCODE -ne 0) { throw 'License notice verification failed.' }
```

The helper installs locked dependencies with `npm ci --omit=optional`, runs source checks and tests, then builds and verifies the versioned installer. `-BuildOnly` stops before installation. Full commands, development launch, backups and policy-compatible alternatives are in the [installation guide](docs/wiki/Installation.md). Source use and redistribution remain subject to [LICENSE](LICENSE).

## Documentation and support

The [Wiki](https://github.com/zeidlern/NerdSSHell/wiki) covers connections, trust, sessions, SFTP, commands, notes, shortcuts, preferences and troubleshooting. Its [repository copy](docs/wiki/Home.md) is available with the source. The application's **Help and about** menu also opens the manual.

For help, see [SUPPORT.md](SUPPORT.md). Bugs and feature requests are welcome through [Issues](https://github.com/zeidlern/NerdSSHell/issues); focused pull requests are welcome through [CONTRIBUTING.md](CONTRIBUTING.md). Report security vulnerabilities [privately](SECURITY.md).

Windows ARM64, Intel Mac and Linux desktop builds, ProxyJump, a tunneling UI, recursive/resumable folder transfer, cloud sync and unattended updates are not implemented. Prompt detection can miss unfamiliar programs. See [known limits](docs/wiki/Troubleshooting.md).

## License

Copyright © 2026 Nicholas Zeidler.

NerdSSHell's project-owned source in this revision is licensed under the **GNU Affero General Public License version 3.0 only** (`AGPL-3.0-only`). Read the complete [LICENSE](LICENSE). Personal and corporate use, modification, redistribution and commercial distribution are permitted **subject to AGPLv3 obligations**, including corresponding source for covered binaries. Section 13 also requires modified covered versions of NerdSSHell to prominently offer their Corresponding Source at no charge to users interacting with those versions remotely over a computer network. AGPLv3 does **not** prohibit resale.

The NerdSSHell name and logos are not a grant of trademark rights or third-party endorsement. Third-party components retain their own licenses and [notices](docs/THIRD-PARTY-NOTICES.md). Connecting with NerdSSHell does not change the licensing of a remote SSH server or its software. Earlier published releases retain the terms supplied with them; for example, **v1.2.8** remains [GPL-3.0-only](https://github.com/zeidlern/NerdSSHell/blob/v1.2.8/LICENSE). This change does not retroactively alter those permissions.

[Changelog](CHANGELOG.md) · [Architecture](docs/ARCHITECTURE.md) · [Security policy](SECURITY.md) · [Release process](docs/PUBLIC-RELEASE.md) · [Identity compatibility](docs/IDENTITY-COMPATIBILITY.md)
