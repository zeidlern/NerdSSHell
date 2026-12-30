# NerdSSHell for iPad

NerdSSHell is a native SwiftUI SSH client for **iPadOS 18 or later**. Use it to open a shell, reattach to tmux, search terminal history and move individual files over SFTP.

**GitHub provides the iPad source only.** [Build it in Xcode](#build-from-a-clean-checkout) with the **NerdSSHell** scheme for full access in Debug and Release. No iPad installer is included. There has been no TestFlight or App Store release.

The 1.6.0 (6) full suite passed on the iPad Pro and iPad mini simulators. The latest physical-device evidence is for 1.5.0 (5). On a 13-inch iPad Pro M4 running iPadOS 27.3.1, the separate Debug QA app passed 62 of 62 tests. The unrestricted Release build of 1.5.0 (5), signed with Apple Development, upgraded build 4 in place and displayed the saved connection and **Full access**. See the [acceptance record](ACCEPTANCE.md) for the test scope and remaining checks.

The [StoreKit preview](#storekit-preview) runs only in the simulator. The [dedicated Store candidate](#dedicated-store-candidate) uses a separate build configuration. Neither is needed for the unrestricted source build.

## Connect for the first time

1. Tap **New session**. Enter the hostname or IP address, username and port in separate fields. A blank port means 22. Turn off **Save connection** for a temporary profile.
2. Choose a password or an Ed25519 key. Under **Settings → SSH keys**, generate a key or import an OpenSSH private key from Files. Enter its passphrase before import if encrypted. Authorize the **public key** on the server through a trusted channel. Keep another way to sign in.
3. Choose **Standard SSH** or **Persistent**, then **Connect**. Allow local network access if needed for a LAN server.
4. Compare the full SHA256 host fingerprint with one obtained independently from the server administrator. Choose **Trust and connect** only on an exact match. The initial handshake stops before user authentication. Approval saves the pin for that host and port, then starts a fresh handshake. The prompt expires after two minutes.

A changed host key blocks sign-in. Verify any rotation independently, close connections to that endpoint in every window, then use **Settings → Verified hosts → Forget fingerprint** and verify again. Removing a saved profile keeps its pin.

Profiles, pins and private keys use device-only Keychain items. The app does not save SSH passwords or import passphrases. Import leaves the original file in place. Close sessions and remove saved profile references before deleting a key.

## Choose what survives a disconnect

| Mode | What happens |
| --- | --- |
| Standard SSH | Opens a regular shell. Closing its tab requires confirmation because work can stop. Network loss, closing the window or iPadOS suspension can also end it. Open a new connection to start again. |
| Persistent | Requires tmux 3.2+ on the server. Choose **Attach** or explicitly **Create new session**. **Detach** leaves the remote session running. After a disconnect, use **Reattach in new tab** or connect again and select the session. |

Discovery and reattachment never launch jobs. Discovery can add missing session UUIDs under `@nerdsshell-id` and the compatible `@betterssh-id` marker. Attachment rechecks identity, requires `exit-unattached off` and `detach-on-destroy on`, and sets `destroy-unattached off` for the selected session. The app leaves global tmux settings alone. If creation is interrupted, refresh the list before trying again. A server restart or server-side termination can still end the work.

Disconnected input is discarded. After a stall, check the remote prompt before resending anything. Some bytes may already have arrived.

## Use the workspace

Open up to 12 tabs per window. Long-press a different tab and select **Show alongside**, then drag the divider. Tap a pane to focus it. Narrow layouts can show only the focused pane.

| Action | Hardware keyboard |
| --- | --- |
| New connection, submit editor, close tab | ⌘T, ⌘Return, ⌘W |
| Switch tabs or select directly | `⌘[` / `⌘]`, ⌘1–9 |
| Toggle split, connections or settings | ⌘D, ⌥⌘S, `⌘,` |
| Find, next match, previous match, close search | ⌘F, ⌘G, ⇧⌘G, Esc |
| Files, Scratchpad, paste | ⇧⌘F, ⇧⌘N, ⌘V |
| Increase or decrease type size, interrupt | ⌘=, ⌘−, Ctrl+C |

**Find in terminal** also appears in the pane menu. It searches the selected terminal's local buffer, including up to 2,000 scrollback lines, even in an offline tab. Search is literal and case-insensitive, with a 256-byte query limit. Queries stay local.

The touch row includes one-shot Ctrl and Alt keys. Multiline paste and **Scratchpad → Review paste** show the destination and text before sending. Check the current program and partial command line. Paste and Scratchpad each have a 1 MiB limit. Scratchpad is shared within one window and kept in memory. Remote clipboard reads and writes are disabled.

**Files** requires an SFTP subsystem and uses the selected terminal's verified connection. Select a regular file to download or tap **Upload** to choose one from Files. Review the session, path and size before confirming. Files manages the local save location. Transfers are limited to 32 MiB per file. Listings show up to 1,000 safe, unique names. Links and special files are unavailable. Uploads require a new name. An interrupted upload can leave a partial remote file. Refresh before retrying.

## Build from a clean checkout

Start at the **repository root** on a Mac with Git, full Xcode selected, Swift 6.4, Python 3 and an installed iPad simulator runtime. Keep the whole repository together. The Xcode project uses the root license and shared artwork. You can run the checked-in project without Node.js or XcodeGen.

```sh
python3 iPad/Tools/swiftterm.py
python3 iPad/Tools/swiftterm.py --check
```

Prepare the local package **before opening Xcode**. The [preparation script](Tools/swiftterm.py) fetches [SwiftTerm 1.99.6 at the pinned commit](https://github.com/migueldeicaza/SwiftTerm/tree/2ac12e98beadedc67cd56e622285a38f369075b8), checks the upstream Swift sources, disables local-file and shared-memory graphics on iOS, and verifies the adapted sources. The generated `Packages/SwiftTerm/Sources/Upstream/` directory is ignored by Git. Local build metadata and the terminal capability table are supplied separately. No build plug-in is required. For offline preparation, pass `--archive /path/to/pinned-commit.tar.gz` to the first command. The second command verifies existing files offline.

For interactive use, open `iPad/NerdSSHell.xcodeproj`, select **NerdSSHell** and an iPad simulator, then Run. Xcode resolves the pinned remote packages on the first build. Installing on a physical iPad requires your own development signing and provisioning.

For acceptance, boot a fresh disposable iPad simulator and copy its UDID from `xcrun simctl list devices booted`. Use the same shell for the following blocks.

```sh
SIM='replace-with-booted-ipad-udid'
mkdir -p .local
RUN="$(mktemp -d "$PWD/.local/ipad.XXXXXXXX")"
DD="$RUN/derived"
PROJECT=iPad/NerdSSHell.xcodeproj
DEST="platform=iOS Simulator,id=$SIM"

xcodebuild -project "$PROJECT" -scheme NerdSSHell -configuration Debug \
  -destination "$DEST" -derivedDataPath "$DD" \
  -onlyUsePackageVersionsFromResolvedFile build-for-testing &&
python3 iPad/Tools/notices.py --check "$DD/SourcePackages/checkouts"
```

The [lockfile](NerdSSHell.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved) pins **10 remote packages**. SwiftTerm is the **one local package**. [project.yml](project.yml) defines the targets and schemes. After changing it or the root package version, use `sh iPad/Tools/generate.sh` with XcodeGen 2.49.1+ and Node.js. It prepares SwiftTerm, derives `Version.xcconfig` from [package.json](../package.json) and regenerates the project. Review dependency changes before regenerating [bundled notices](NerdSSHell/Resources/ThirdParty.txt) with `python3 iPad/Tools/notices.py "$DD/SourcePackages/checkouts"`.

Swift Crypto uses Apple's [5.2.0 release commit](https://github.com/apple/swift-crypto/releases/tag/5.2.0) in the project and the lockfile. The root revision overrides the older version ranges declared by Citadel 0.12.1 and swift-nio-ssh 0.3.8. Swift Crypto 5.4.0 failed to compile those Citadel bindings. The pinned 5.2.0 release includes both [reviewed fixes](../docs/DEPENDENCIES.md#150-release-review) and works without patching the SSH libraries. Keep strict resolution enabled. Repeat the SSH, Keychain, SFTP and archive tests when updating this dependency.

## Run isolated acceptance

The independent SSH fixture needs tmux 3.2+ on PATH and the root lockfile dependencies, including ssh2 and node-pty. Use Node 22.24+ in the 22.x line or 24.24+ in the 24.x line. Keep private profiles, keys and transcripts out of test devices and result bundles.

```sh
(
  set -e
  npm ci --omit=optional
  node --test iPad/Tests/loopback.test.cjs
  python3 iPad/Tools/acceptance.py --simulator "$SIM" \
    --products "$DD/Build/Products" --suite all \
    --output "$RUN/all.xcresult"
)
```

The runner expects exactly one matching simulator test manifest and a new output path per run. It starts a fresh loopback server and supplies its expected fingerprint to the test bundles. The full suite covers unit and integration tests plus the Full access, keyboard and workspace UI flows. The generated-key test uploads only the public Ed25519 key to the fixture's in-memory `/fixture-key.pub`, reopens the isolated Keychain and checks accepted and unregistered keys. Inspect the result bundle for failures and skips. Direct Xcode tests can skip fixture-dependent checks.

For a narrower run, choose `--suite unit` or `--suite keyboard`. For screenshots with synthetic workspace content, choose `--suite screens`. Give each run its own output path.

For manual practice on the simulator, run `node iPad/Tests/loopback.cjs --tmux`. Use the host and port printed on the first JSON line and the synthetic account listed at the top of the [fixture](Tests/loopback.cjs). Verify the fingerprint against that first line. The shell echoes text, the private tmux server runs `cat`, and fixture uploads are capped at 1 MiB. Stop the fixture with Ctrl+C.

## StoreKit preview

Select **NerdSSHell Store Preview** on a disposable simulator. In this scheme, one SSH session, key management and reattachment remain free. The [Xcode-only preview](StoreKit/README.md) simulates an opt-in 14-day trial and a one-time unlock for multiple terminals, split panes, SFTP and Scratchpad. There are no real charges or renewals. Run the tests serially with an empty local transaction history.

```sh
xcodebuild -project "$PROJECT" -scheme 'NerdSSHell Store Preview' \
  -configuration StorePreview -destination "$DEST" -derivedDataPath "$DD" \
  -onlyUsePackageVersionsFromResolvedFile -parallel-testing-enabled NO \
  -only-testing:NerdSSHellTests/StoreTests -only-testing:NerdSSHellTests/WorkspaceLocalTests \
  -only-testing:NerdSSHellTests/FilesTests -only-testing:NerdSSHellUITests/StorePreviewUITests \
  -resultBundlePath "$RUN/store.xcresult" test
```

## Dedicated Store candidate

**NerdSSHell App Store** archives the separate `AppStore` configuration. Verified Apple transactions for the proposed Store catalog determine Pro access in that build. No product or customer record is created by building it. The normal **NerdSSHell** scheme continues to include all features. See the [catalog and verification rules](StoreKit/README.md) before changing products or bundle identity.

To exercise the local Pro workspace on a fresh 13-inch simulator, use Xcode’s local test configuration and the isolated server. This route creates and removes its own synthetic non-consumable. It never uses a Store login. Keep personal profiles off screenshot simulators.

```sh
xcodebuild -project "$PROJECT" -scheme 'NerdSSHell Store Preview' \
  -configuration StorePreview -destination "$DEST" -derivedDataPath "$DD" \
  -onlyUsePackageVersionsFromResolvedFile build-for-testing
python3 iPad/Tools/acceptance.py --simulator "$SIM" \
  --products "$DD/Build/Products" --suite pro-screens --output "$RUN/pro-gallery.xcresult"
```

For local review of the actual device target, build the unsigned Store archive and check the linked code. The validation tool deliberately accepts unsigned device staging only. A signed distribution archive needs separate verification with the actual team, entitlements and provisioning profile.

```sh
xcodebuild -project "$PROJECT" -scheme 'NerdSSHell App Store' -configuration AppStore \
  -destination 'generic/platform=iOS' -derivedDataPath "$DD" \
  -onlyUsePackageVersionsFromResolvedFile -archivePath "$RUN/Store.xcarchive" \
  CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO LD_GENERATE_MAP_FILE=YES archive
OBJECTS="$DD/Build/Intermediates.noindex/ArchiveIntermediates/NerdSSHell App Store"
python3 -B iPad/Tools/verify-archive.py --store "$RUN/Store.xcarchive" \
  --swiftterm-object "$OBJECTS/BuildProductsPath/AppStore-iphoneos/SwiftTerm.o" \
  --link-map "$OBJECTS/IntermediateBuildFilesPath/NerdSSHell.build/AppStore-iphoneos/NerdSSHell.build/NerdSSHell-LinkMap-normal-arm64.txt"
python3 -B iPad/Tests/test_archive.py
```

## Check the Release build

This produces an unsigned device archive for inspection only. It provides no signing, installation or device-test evidence.

```sh
xcodebuild -project "$PROJECT" -scheme NerdSSHell -configuration Release \
  -destination 'generic/platform=iOS' -derivedDataPath "$DD" \
  -onlyUsePackageVersionsFromResolvedFile -archivePath "$RUN/NerdSSHell.xcarchive" \
  CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO LD_GENERATE_MAP_FILE=YES archive
```

## Source map

- [Model](NerdSSHell/Model) owns window state, immutable session destinations, host pins and Keychain identities.
- [Transport](NerdSSHell/Transport) uses Citadel and SwiftNIO SSH. Each tab owns one authenticated connection and one interactive PTY. Input drains in order with a bounded queue.
- [Persistence](NerdSSHell/Persistence) builds guarded tmux requests. [Files](NerdSSHell/Files) handles transfer review, path checks and bounded in-memory copies. SFTP cannot prove remote identity across a file swap restored between checks.
- [Terminal](NerdSSHell/Terminal) hosts SwiftTerm and handles paste, protocol replies and search. [Views](NerdSSHell/Views) provides the SwiftUI workspace and keyboard commands.

## First connection to a local server

The first attempt can fail while iPadOS is asking for Local Network access. After allowing access, choose **Open new connection** to retry manually. If the prompt is gone, check **Settings → Privacy & Security → Local Network → NerdSSHell** on the iPad. Also check the Wi-Fi network or VPN. A network error alone cannot confirm a permission denial.
