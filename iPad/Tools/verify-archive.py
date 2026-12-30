"""Check a local unsigned iPad archive or standalone simulator app without installing it."""
import argparse
import json
import plistlib
import re
import struct
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
RESOURCES = ROOT / "iPad/NerdSSHell/Resources"
IDENTIFIER = "app.nerdsshell.ipad"
# Swift Crypto 5.2.0 on iOS. The compatibility target _CryptoExtras
# forwards to CryptoExtras and no longer owns a resource bundle.
SDKS = {"swift-crypto_" + name for name in (
    "CCryptoBoringSSL", "Crypto", "CryptoBoringWrapper", "CryptoExtras"
)} | {"swift-nio_NIOPosix"}
MEDIA = re.compile(r"readKittyFileData|readKittySharedMemory|isKittyTrustedTemporaryPath")
PREVIEW = (b"app.nerdsshell.ipad.preview.", b"NERD_STORE_PREVIEW", b"StoreKitTest", b"SKTestSession")
TEST_ONLY = (b"NERD_TEST_", b"NERD_QA_", b"NERD_OWNER_ACCEPTANCE", b"NERD_DEBUG_", b"NERD_LOCAL_",
             b"NERD_ENROLL", b"--enroll-test-key", b"fixture-key.pub", b"XCTest.framework")
PRODUCTS = {b"app.nerdsshell.ipad.trial14", b"app.nerdsshell.ipad.full"}
NAMESPACE = re.compile(rb"app\.nerdsshell\.ipad\.[A-Za-z0-9_.-]+")
KEYCHAIN = b"app.nerdsshell.ipad.v1"
STOREKIT = "/System/Library/Frameworks/StoreKit.framework/StoreKit"


def require(ok, message):
    if not ok:
        raise ValueError(message)


def tool(name, *args):
    # Never echo paths, signing metadata, symbol tables or tool diagnostics.
    result = subprocess.run(["/usr/bin/" + name, *args], capture_output=True, timeout=60)
    require(result.returncode == 0, f"{name} could not inspect the supplied artifact")
    return result.stdout.decode()


def plist(path):
    value = plistlib.loads(path.read_bytes())
    require(isinstance(value, dict), "Expected a property list dictionary")
    return value


def macho(binary, simulator, kind):
    require(tool("lipo", "-archs", binary).strip() == "arm64", "Expected only arm64")
    headers = tool("otool", "-hvl", binary)
    require(re.search(r"^MH_MAGIC_64\s+ARM64\s+\S+\s+\S+\s+" + kind + r"\b", headers, re.M),
            "Unexpected Mach-O type")
    platform = re.findall(r"^\s*platform\s+(\S+)", headers, re.M)
    require(platform == ["IOSSIMULATOR" if simulator else "IOS"], "Mach-O platform mismatch")
    return headers


def signing(app, simulator, headers):
    result = subprocess.run(["/usr/bin/codesign", "-d", "--verbose=2", app],
                            capture_output=True, timeout=30, env={"LC_ALL": "C"})
    report = result.stderr
    if result.returncode:
        require(b"code object is not signed at all" in report and "LC_CODE_SIGNATURE" not in headers
                and not (app / "_CodeSignature").exists(), "Unrecognized or inconsistent signing state")
        return "unsigned"
    require(simulator and b"Signature=adhoc" in report.splitlines()
            and b"Authority=" not in report and "LC_CODE_SIGNATURE" in headers
            and not re.search(rb"^TeamIdentifier=(?!not set$)", report, re.M),
            "Unexpected signature, expected an unsigned archive or ad hoc simulator app")
    tool("codesign", "--verify", "--strict", app)
    return "ad hoc simulator signature"


def pixels(source, size, output, icon_size=None):
    # Xcode writes optimized CgBI PNGs. Decode in a private temporary directory.
    info = tool("sips", "-g", "pixelWidth", "-g", "pixelHeight", source)
    require(re.findall(r"pixel(?:Width|Height): (\d+)", info) == [str(size)] * 2, "Wrong image size")
    resize = ["-Z", str(icon_size)] if icon_size and size != icon_size else []
    tool("sips", "-s", "format", "bmp", *resize, source, "--out", output)
    bmp = output.read_bytes()
    offset, = struct.unpack_from("<I", bmp, 10)
    width, height, planes, bits = struct.unpack_from("<iiHH", bmp, 18)
    length = icon_size or size
    require(bmp[:2] == b"BM" and width == abs(height) == length and planes == 1
            and bits in (24, 32) and len(bmp) - offset == length * length * (bits // 8),
            "Invalid decoded image")
    data = bmp[offset:]
    # sips decodes opaque CgBI icons as BGR and simulator PNGs as BGRA.
    # Keep alpha on the separate, intentionally transparent brand mark.
    if icon_size and bits == 32:
        require(all(a == 255 for a in data[3::4]), "Compiled icon contains transparency")
        return bytes(value for i, value in enumerate(data) if i % 4 != 3)
    return data


def branding(app, info):
    primary = info["CFBundleIcons~ipad"]["CFBundlePrimaryIcon"]
    require(primary["CFBundleIconName"] == "AppIcon" and "AppIcon76x76" in primary["CFBundleIconFiles"],
            "Missing iPad icon declaration")
    catalog = json.loads(tool("assetutil", "--info", app / "Assets.car"))
    require(any(x.get("AssetType") == "Icon Image" and x.get("Name") == "AppIcon"
                and x.get("Idiom") == "pad" and x.get("Opaque") is True
                and x.get("PixelWidth") == x.get("PixelHeight") == 1024 for x in catalog),
            "Missing opaque 1024px iPad icon in asset catalog")
    with tempfile.TemporaryDirectory() as tmp:
        output = Path(tmp) / "decoded.bmp"
        reference = pixels(ROOT / "ui/branding/app-dark-256.png", 256, output)
        actual = pixels(app / "app-dark-256.png", 256, output)
        # Alpha premultiplication can change individual color channels by one.
        require(len(reference) == len(actual) and max(abs(a - b) for a, b in zip(reference, actual)) <= 1,
                "Brand image differs from canonical artwork")
        icon = RESOURCES / "Assets.xcassets/AppIcon.appiconset/AppIcon.png"
        for name, size in (("AppIcon76x76@2x~ipad.png", 152), ("AppIcon60x60@2x.png", 120)):
            # Resize the master once to the native rendition, preserving every compiled pixel.
            reference = pixels(icon, 1024, output, size)
            require(pixels(app / name, size, output, size) == reference,
                    "Compiled icon differs from iPad artwork")


def privacy(app, platform):
    expected = {"PrivacyInfo.xcprivacy"} | {f"{sdk}.bundle/PrivacyInfo.xcprivacy" for sdk in SDKS}
    manifests = {str(p.relative_to(app)) for p in app.rglob("*") if p.suffix.lower() == ".xcprivacy"}
    require(manifests == expected,
            "Missing or unexpected privacy manifest")
    for sdk in SDKS:
        bundle = app / (sdk + ".bundle")
        info = plist(bundle / "Info.plist")
        package, module = sdk.split("_", 1)
        bundle_id = f"{package}.{module.replace('_', '-')}.resources"
        require(info["CFBundleName"] == sdk and info["CFBundleSupportedPlatforms"] == [platform]
                and info["CFBundleIdentifier"] == bundle_id,
                "Wrong SDK bundle metadata")
        data = plist(bundle / "PrivacyInfo.xcprivacy")
        reasons = []
        if sdk == "swift-nio_NIOPosix":
            reasons = [{"NSPrivacyAccessedAPIType": "NSPrivacyAccessedAPICategoryFileTimestamp",
                        "NSPrivacyAccessedAPITypeReasons": ["0A2A.1"]}]
        require(data.get("NSPrivacyTracking") is False and data.get("NSPrivacyTrackingDomains") == []
                and data.get("NSPrivacyCollectedDataTypes") == [] and data.get("NSPrivacyAccessedAPITypes") == reasons,
                f"Unexpected declarations in {sdk}")


def terminal(obj, link_map):
    obj = obj.resolve(strict=True)
    macho(obj, False, "OBJECT")
    symbols = tool("nm", "-j", obj)
    require("9SwiftTerm" in symbols, "Object lacks SwiftTerm symbols")
    require(not re.search(r"^_(?:[fl]?stat(?:at)?|shm_open|shm_unlink)(?:\$\S+)?$", symbols, re.M)
            and not MEDIA.search(symbols), "SwiftTerm references local Kitty media APIs")
    live = link_map.read_text().split("# Dead Stripped Symbols:", 1)[0]
    objects, separator, symbols = live.partition("# Symbols:")
    require(separator and re.search(r"^# Path: .*/NerdSSHell\.app/NerdSSHell$", objects, re.M)
            and "# Arch: arm64" in objects.splitlines(), "Expected arm64 NerdSSHell app link map")
    entries = re.findall(r"^\[\s*(\d+)\] (.+/SwiftTerm\.o)$", objects, re.M)
    require(len(entries) == 1 and Path(entries[0][1]).resolve() == obj,
            "Link map does not identify this SwiftTerm object")
    require(re.search(r"^0x\w+\s+0x\w+\s+\[\s*" + entries[0][0] + r"\].*9SwiftTerm", symbols, re.M)
            and not MEDIA.search(symbols), "Missing SwiftTerm code or unexpected local media in link map")


def check_store(app, store):
    # The Swift compilation condition itself need not survive optimization.
    # Check the system dependency and the literals emitted by the selected branch.
    executable = app / "NerdSSHell"
    libraries = tool("otool", "-L", executable).splitlines()[1:]
    linked = any(line.strip().split(" (", 1)[0] == STOREKIT for line in libraries)
    require(linked == store, "Expected system StoreKit link" if store else "Unexpected StoreKit link")
    if store:
        # Appending IDs to the file or placing them in a resource cannot supply compiled constants.
        section = tool("otool", "-v", "-s", "__TEXT", "__cstring", executable)
        literals = set(re.findall(rb"^[0-9a-fA-F]+[ \t]+(\S+)$", section.encode(), re.M))
        require(PRODUCTS <= literals, "Both store product identifiers must be present in the main executable")
    for file in app.rglob("*"):
        if not file.is_file():
            continue
        data = file.read_bytes()
        require(not any(marker in data for marker in PREVIEW), "StoreKit preview data in app")
        require(not any(marker in data for marker in TEST_ONLY), "Test, enrollment or QA switch in app")
        # The existing Keychain service shares the purchase identifier prefix.
        identifiers = set(NAMESPACE.findall(data)) - {KEYCHAIN}
        require(identifiers <= (PRODUCTS if store else set()), "Unexpected iPad product identifier")


def verify(target, obj=None, link_map=None, *, store=False):
    require(not target.is_symlink() and target.is_dir() and target.suffix in {".xcarchive", ".app"},
            "Supply a device .xcarchive or simulator .app directory")
    simulator = target.suffix == ".app"
    require(not (store and simulator), "--store requires an unsigned device archive")
    require((obj is None) == (link_map is None) and not (obj and simulator),
            "Supply both --swiftterm-object and --link-map for a device archive")
    for path in target.rglob("*"):
        require(not path.is_symlink() and (path.is_dir() or path.is_file()), "Unexpected link or special file")
        if store:
            require(path.name.lower() not in {"__preview.dylib", "nerdsshell.debug.dylib"}
                    and not path.name.lower().endswith((".xctestrun", ".xctestplan")),
                    "Unexpected debug or test payload")
        require(path.suffix.lower() not in {".mobileprovision", ".provisionprofile", ".mobileconfig",
                                            ".p12", ".p8", ".pem", ".key", ".storekit", ".xctest"}
                and path.name.lower() not in {"profiles.json", "remembered-passwords.json", "id_ed25519", "id_rsa"},
                "Unexpected profile, key, StoreKit configuration or test bundle")
    version = json.loads((ROOT / "package.json").read_text())["version"]
    build = re.findall(r"^\s*CURRENT_PROJECT_VERSION: (\d+)$", (ROOT / "iPad/project.yml").read_text(), re.M)
    require(len(build) == 1 and re.fullmatch(r"\d+\.\d+\.\d+", version), "Invalid source versions")
    identity = {"CFBundleIdentifier": IDENTIFIER, "CFBundleShortVersionString": version, "CFBundleVersion": build[0]}
    app = target
    signing_keys = ("SigningIdentity", "Team", "TeamIdentifier", "ProvisioningProfile", "ProvisioningProfileUUID")
    if not simulator:
        metadata = plist(target / "Info.plist")
        expected_scheme = "NerdSSHell App Store" if store else "NerdSSHell"
        require(metadata.get("SchemeName") == expected_scheme,
                "Archive scheme does not match the selected store mode")
        archive = metadata["ApplicationProperties"]
        require(archive["ApplicationPath"] == "Applications/NerdSSHell.app" and archive["Architectures"] == ["arm64"]
                and identity.items() <= archive.items(), "Archive identity or version mismatch")
        require(not any(record.get(k) for record in (archive, metadata) for k in signing_keys),
                "Unexpected archive signing claim")
        app = target / "Products/Applications/NerdSSHell.app"
        require(list(app.parent.iterdir()) == [app], "Expected one archived application")
    info = plist(app / "Info.plist")
    require(not any(info.get(k) for k in signing_keys), "Unexpected application signing claim")
    platform = "iPhoneSimulator" if simulator else "iPhoneOS"
    require(identity.items() <= info.items() and info["CFBundlePackageType"] == "APPL"
            and info["CFBundleExecutable"] == info["CFBundleDisplayName"] == "NerdSSHell",
            "Application identity or version mismatch")
    require(info["UIDeviceFamily"] == [2] and info["CFBundleSupportedPlatforms"] == [platform]
            and info["DTPlatformName"] == platform.lower(), "Expected an iPad-only product on the correct platform")
    privacy(app, platform)
    for file in [ROOT / "LICENSE", RESOURCES / "ThirdParty.txt", RESOURCES / "PrivacyInfo.xcprivacy"]:
        require(file.read_bytes() == (app / file.name).read_bytes(), f"Packaged {file.name} differs from source")
    headers = macho(app / "NerdSSHell", simulator, "EXECUTE")
    check_store(app, store)
    status = signing(app, simulator, headers)
    branding(app, info)
    if obj:
        terminal(obj, link_map)
    variant = "store staging" if store else "standard"
    return (f"NerdSSHell {version} ({build[0]}) · iPad {platform} arm64 · {status} · {variant} · "
            f"{len(SDKS) + 1} privacy manifests · SwiftTerm object and link map {'checked' if obj else 'not supplied'}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("artifact", type=Path)
    parser.add_argument("--store", action="store_true",
                        help="Require the unsigned NERD_APP_STORE device candidate and its two product IDs")
    parser.add_argument("--swiftterm-object", type=Path, help="Matching Release-iphoneos or AppStore-iphoneos SwiftTerm.o")
    parser.add_argument("--link-map", type=Path, help="Matching arm64 app link map")
    args = parser.parse_args()
    try:
        print(verify(args.artifact.absolute(), args.swiftterm_object, args.link_map, store=args.store))
    except ValueError as exc:
        parser.exit(1, f"Verification failed — {exc}\n")
    except (OSError, KeyError, TypeError, AttributeError, plistlib.InvalidFileException, struct.error, subprocess.TimeoutExpired):
        parser.exit(1, "Verification failed — missing, unreadable or malformed input\n")
