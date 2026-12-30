"""Exercise archive policy against private, synthetic products without signing or running them."""
import importlib.util
import json
from pathlib import Path
import plistlib
import struct
import subprocess
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("archive", Path(__file__).resolve().parents[1] / "Tools/verify-archive.py")
archive = importlib.util.module_from_spec(spec)
spec.loader.exec_module(archive)

# Independent of archive.SDKS so an outdated checker fails against the
# resource bundles produced for iOS by Swift Crypto 5.2.0 and SwiftNIO.
SDK_BUNDLES = (
    "swift-crypto_CCryptoBoringSSL", "swift-crypto_Crypto", "swift-crypto_CryptoBoringWrapper",
    "swift-crypto_CryptoExtras", "swift-nio_NIOPosix",
)


def save(path, value):
    path.write_bytes(plistlib.dumps(value, fmt=plistlib.FMT_BINARY))


class IconTests(unittest.TestCase):
    def test_only_opaque_alpha_is_normalized(self):
        # One row is a multiple of four bytes in both BMP encodings.
        with tempfile.TemporaryDirectory() as tmp:
            output = Path(tmp) / "decoded.bmp"

            def decode(pixel):
                bmp = bytearray(54)
                bmp[:2] = b"BM"
                struct.pack_into("<I", bmp, 10, 54)
                struct.pack_into("<iiHH", bmp, 18, 4, -4, 1, 8 * len(pixel))
                output.write_bytes(bmp + pixel * 16)
                with patch.object(archive, "tool", return_value="pixelWidth: 4\npixelHeight: 4"):
                    return archive.pixels(Path("icon.png"), 4, output, 4)

            self.assertEqual(decode(b"bgr"), decode(b"bgr\xff"))
            with self.assertRaisesRegex(ValueError, "transparency"):
                decode(b"bgr\xfe")


class ArchiveTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.archive = self.root / "test.xcarchive"
        self.app = self.archive / "Products/Applications/NerdSSHell.app"
        self.app.mkdir(parents=True)
        self.resources = self.root / "resources"
        self.resources.mkdir()
        (self.root / "iPad").mkdir()
        (self.root / "iPad/project.yml").write_text("    CURRENT_PROJECT_VERSION: 5\n")
        (self.root / "package.json").write_text('{"version":"1.8.3"}')
        for f in [self.root / "LICENSE", self.resources / "ThirdParty.txt", self.resources / "PrivacyInfo.xcprivacy"]:
            f.write_bytes(plistlib.dumps({"fixture": f.name}))
            (self.app / f.name).write_bytes(f.read_bytes())
        (self.app / "NerdSSHell").write_bytes(b"fixture")
        identity = dict(CFBundleIdentifier="app.nerdsshell.ipad", CFBundleShortVersionString="1.8.3", CFBundleVersion="5")
        self.properties = dict(identity, ApplicationPath="Applications/NerdSSHell.app", Architectures=["arm64"])
        save(self.archive / "Info.plist", {"ApplicationProperties": self.properties, "SchemeName": "NerdSSHell"})
        self.info = dict(identity, CFBundlePackageType="APPL", CFBundleExecutable="NerdSSHell",
                         CFBundleDisplayName="NerdSSHell", UIDeviceFamily=[2])
        self.info["CFBundleIcons~ipad"] = {"CFBundlePrimaryIcon": {
            "CFBundleIconName": "AppIcon", "CFBundleIconFiles": ["AppIcon76x76"]}}
        self.catalog = [{"AssetType": "Icon Image", "Name": "AppIcon", "Idiom": "pad",
                         "Opaque": True, "PixelWidth": 1024, "PixelHeight": 1024}]
        self.product("iPhoneOS")
        self.stub(archive, "ROOT", self.root)
        self.stub(archive, "RESOURCES", self.resources)
        self.stub(archive, "pixels", lambda *args: b"pixels")
        self.stub(archive, "tool", self.tools)
        self.stub(subprocess, "run", self.codesign)
        self.object = self.root / "SwiftTerm.o"
        self.object.touch()
        self.link = self.root / "map.txt"
        self.map = ("# Path: /Build/NerdSSHell.app/NerdSSHell\n# Arch: arm64\n# Object files:\n"
                    f"[ 65] {self.object}\n# Symbols:\n0x1000 0x10 [ 65] _$s9SwiftTermFoo\n")
        self.link.write_text(self.map)
        self.symbols = "_$s9SwiftTermFoo\n"
        self.signature = None
        self.arch = "arm64"
        self.libraries = []

    def stub(self, module, name, value):
        context = patch.object(module, name, value)
        context.start()
        self.addCleanup(context.stop)

    def product(self, platform, bundles=SDK_BUNDLES):
        self.platform = "IOS" if platform == "iPhoneOS" else "IOSSIMULATOR"
        self.info.update(CFBundleSupportedPlatforms=[platform], DTPlatformName=platform.lower())
        save(self.app / "Info.plist", self.info)
        for name in bundles:
            bundle = self.app / (name + ".bundle")
            bundle.mkdir(exist_ok=True)
            package, target = name.split("_", 1)
            save(bundle / "Info.plist", dict(CFBundleName=name, CFBundleSupportedPlatforms=[platform],
                                             CFBundleIdentifier=package + "." + target.replace("_", "-") + ".resources"))
            reasons = [] if package == "swift-crypto" else [
                dict(NSPrivacyAccessedAPIType="NSPrivacyAccessedAPICategoryFileTimestamp",
                     NSPrivacyAccessedAPITypeReasons=["0A2A.1"])]
            save(bundle / "PrivacyInfo.xcprivacy", dict(NSPrivacyTracking=False, NSPrivacyTrackingDomains=[],
                                                        NSPrivacyCollectedDataTypes=[], NSPrivacyAccessedAPITypes=reasons))

    def tools(self, name, *args):
        if name == "lipo":
            return self.arch
        if name == "otool":
            if args[0] == "-L":
                return "NerdSSHell:\n" + "".join(f"\t{lib} (compatibility version 1.0.0)\n" for lib in self.libraries)
            if args[:4] == ("-v", "-s", "__TEXT", "__cstring"):
                fields = args[-1].read_bytes().split(b"\0")
                return "".join(f"00000001007ed1b0  {entry.decode()}\n" for entry in fields[:4])
            kind = "OBJECT" if args[-1].suffix == ".o" else "EXECUTE"
            signature = "LC_CODE_SIGNATURE" if self.signature else ""
            return f"MH_MAGIC_64 ARM64 ALL 0x00 {kind}\n platform {self.platform}\n{signature}"
        if name == "assetutil":
            return json.dumps(self.catalog)
        if name == "nm":
            return self.symbols
        if name == "codesign":
            self.assertIn("--verify", args)
            return ""
        self.fail(name)

    def codesign(self, command, **kwargs):
        self.assertEqual(command[:2], ["/usr/bin/codesign", "-d"])
        return subprocess.CompletedProcess(command, 0 if self.signature else 1,
                                            stderr=self.signature or b"code object is not signed at all")

    def test_realistic_version_and_unsigned_status(self):
        before = {p: p.read_bytes() for p in self.archive.rglob("*") if p.is_file()}
        result = archive.verify(self.archive)
        self.assertIn("1.8.3 (5) · iPad iPhoneOS arm64 · unsigned", result)
        self.assertIn("6 privacy manifests", result)
        self.assertEqual(before, {p: p.read_bytes() for p in self.archive.rglob("*") if p.is_file()})

    def test_simulator_and_unexpected_identity(self):
        self.product("iPhoneSimulator")
        self.signature = b"Signature=adhoc\nTeamIdentifier=not set\n"
        self.assertIn("ad hoc simulator", archive.verify(self.app))
        self.signature = b"Signature=adhoc\nTeamIdentifier=unexpected\n"
        with self.assertRaisesRegex(ValueError, "Unexpected signature"):
            archive.verify(self.app)

    def test_spoofed_signing(self):
        self.signature = b"Signature=adhoc"
        with self.assertRaisesRegex(ValueError, "Unexpected signature"):
            archive.verify(self.archive)
        self.signature = None
        save(self.archive / "Info.plist", {"ApplicationProperties": dict(self.properties, SigningIdentity="fake"),
                                           "SchemeName": "NerdSSHell"})
        with self.assertRaisesRegex(ValueError, "signing claim"):
            archive.verify(self.archive)

    def test_wrong_metadata_or_executable(self):
        for key, value in (("UIDeviceFamily", [1, 2]), ("CFBundleIdentifier", "wrong"),
                           ("CFBundleVersion", "4"), ("CFBundleShortVersionString", "0.1.1")):
            with self.subTest(key=key), self.assertRaises(ValueError):
                save(self.app / "Info.plist", dict(self.info, **{key: value}))
                archive.verify(self.archive)
        save(self.app / "Info.plist", self.info)
        self.platform = "IOSSIMULATOR"
        with self.assertRaisesRegex(ValueError, "Mach-O platform"):
            archive.verify(self.archive)
        self.arch = "arm64 x86_64"
        with self.assertRaisesRegex(ValueError, "only arm64"):
            archive.verify(self.archive)

    def test_no_profile_preview_or_links(self):
        for name in ("embedded.mobileprovision", "test.STOREKIT", "keys.p12", "tests.xctest", "profiles.json"):
            item = self.app / name
            item.touch()
            with self.subTest(name=name), self.assertRaisesRegex(ValueError, "Unexpected profile"):
                archive.verify(self.archive)
            item.unlink()
        (self.app / "Nested").symlink_to(self.resources)
        with self.assertRaisesRegex(ValueError, "link or special"):
            archive.verify(self.archive)

    def test_hidden_preview_products(self):
        (self.app / "NerdSSHell.debug.dylib").write_bytes(b"\0app.nerdsshell.ipad.preview.full\0")
        with self.assertRaisesRegex(ValueError, "preview data"):
            archive.verify(self.archive)

    def store_candidate(self):
        save(self.archive / "Info.plist", {"ApplicationProperties": self.properties, "SchemeName": "NerdSSHell App Store"})
        self.libraries = ["/System/Library/Frameworks/StoreKit.framework/StoreKit"]
        executable = self.app / "NerdSSHell"
        executable.write_bytes(b"fixture\0app.nerdsshell.ipad.v1\0app.nerdsshell.ipad.full\0app.nerdsshell.ipad.trial14\0")
        return executable

    def test_unsigned_store_device_only(self):
        self.store_candidate()
        self.assertIn("unsigned · store staging", archive.verify(self.archive, self.object, self.link, store=True))
        with self.assertRaisesRegex(ValueError, "scheme"):
            archive.verify(self.archive)
        with self.assertRaisesRegex(ValueError, "device archive"):
            archive.verify(self.app, store=True)
        self.signature = b"Signature=adhoc"
        with self.assertRaisesRegex(ValueError, "Unexpected signature"):
            archive.verify(self.archive, store=True)

    def test_standard_mode_refuses_store_code_and_ids(self):
        with self.assertRaisesRegex(ValueError, "scheme"):
            archive.verify(self.archive, store=True)
        self.libraries = ["/System/Library/Frameworks/StoreKit.framework/StoreKit"]
        with self.assertRaisesRegex(ValueError, "Unexpected StoreKit link"):
            archive.verify(self.archive)
        self.libraries = []
        for product in (b"app.nerdsshell.ipad.trial14", b"app.nerdsshell.ipad.full"):
            (self.app / "NerdSSHell").write_bytes(b"fixture\0" + product + b"\0")
            with self.subTest(product=product), self.assertRaisesRegex(ValueError, "product identifier"):
                archive.verify(self.archive)

    def test_store_link_must_be_real_system_dependency(self):
        executable = self.store_candidate()
        executable.write_bytes(executable.read_bytes() + self.libraries[0].encode())
        for libraries in ([], ["@rpath/StoreKit.framework/StoreKit"], [self.libraries[0] + "Test"]):
            self.libraries = libraries
            with self.subTest(libraries=libraries), self.assertRaisesRegex(ValueError, "system StoreKit link"):
                archive.verify(self.archive, store=True)

    def test_store_ids_exact_and_in_executable(self):
        executable = self.store_candidate()
        good = executable.read_bytes()
        (self.app / "decoy").write_bytes(good)
        for product in (b"app.nerdsshell.ipad.trial14", b"app.nerdsshell.ipad.full"):
            executable.write_bytes(good.replace(product, b""))
            with self.subTest(missing=product), self.assertRaisesRegex(ValueError, "main executable"):
                archive.verify(self.archive, store=True)
        # A complete pair appended outside the fixture's compiled string section must also fail.
        executable.write_bytes(b"fake\0\0\0\0" + good)
        with self.assertRaisesRegex(ValueError, "main executable"):
            archive.verify(self.archive, store=True)
        for bad in (good + b"app.nerdsshell.ipad.full.extra\0", good + b"app.nerdsshell.ipad.other\0"):
            executable.write_bytes(bad)
            with self.subTest(bad=bad), self.assertRaisesRegex(ValueError, "product identifier"):
                archive.verify(self.archive, store=True)

    def test_store_rejects_preview_enrollment_and_test_controls(self):
        self.store_candidate()
        for marker in (b"app.nerdsshell.ipad.preview.full", b"app.nerdsshell.ipad.preview.trial14",
                       b"NERD_STORE_PREVIEW", b"StoreKitTest.framework", b"SKTestSession",
                       b"NERD_TEST_SHOWCASE", b"NERD_TEST_PIN", b"NERD_TEST_PORT", b"--enroll-test-key",
                       b"fixture-key.pub", b"NERD_QA_AWAKE", b"NERD_OWNER_ACCEPTANCE"):
            (self.app / "nested-resource").write_bytes(b"\0" + marker + b"\0")
            with self.subTest(marker=marker), self.assertRaisesRegex(ValueError, "preview data|QA switch"):
                archive.verify(self.archive, store=True)

    def test_store_rejects_debug_and_fixture_payloads(self):
        self.store_candidate()
        for name in ("NerdSSHell.storekit", "NerdSSHell.debug.dylib", "__preview.dylib", "fixture.xctest"):
            item = self.app / name
            item.touch()
            with self.subTest(name=name), self.assertRaisesRegex(ValueError, "debug or test|StoreKit configuration"):
                archive.verify(self.archive, store=True)
            item.unlink()

    def test_byte_changes(self):
        for name in ("LICENSE", "ThirdParty.txt", "PrivacyInfo.xcprivacy"):
            item = self.app / name
            original = item.read_bytes()
            item.write_bytes(original + b" ")
            with self.subTest(name=name), self.assertRaisesRegex(ValueError, "differs from source"):
                archive.verify(self.archive)
            item.write_bytes(original)

    def test_manifest_or_icon_change(self):
        self.catalog[0]["Opaque"] = False
        with self.assertRaisesRegex(ValueError, "icon"):
            archive.verify(self.archive)
        nio = self.app / "swift-nio_NIOPosix.bundle/PrivacyInfo.xcprivacy"
        save(nio, dict(archive.plist(nio), NSPrivacyAccessedAPITypes=[]))
        with self.assertRaisesRegex(ValueError, "declarations"):
            archive.verify(self.archive)
        nio.unlink()
        with self.assertRaisesRegex(ValueError, "privacy manifest"):
            archive.verify(self.archive)

    def test_legacy_swift_crypto_layout_rejected_on_current_build(self):
        extras = self.app / "swift-crypto_CryptoExtras.bundle"
        extras.rename(self.app / "swift-crypto__CryptoExtras.bundle")
        self.product("iPhoneOS", ("swift-crypto__CryptoExtras", "swift-crypto_CCryptoBoringSSLShims"))
        with self.assertRaisesRegex(ValueError, "privacy manifest"):
            archive.verify(self.archive)

    def test_each_required_manifest_and_unexpected_manifest(self):
        self.store_candidate()
        bundles = [self.app / (name + ".bundle") for name in SDK_BUNDLES]
        for bundle in [self.app, *bundles]:
            item = bundle / "PrivacyInfo.xcprivacy"
            original = item.read_bytes()
            item.unlink()
            with self.subTest(missing=bundle.name), self.assertRaisesRegex(ValueError, "privacy manifest"):
                archive.verify(self.archive, store=True)
            item.write_bytes(original)
        extras = self.app / "swift-crypto_CryptoExtras.bundle"
        for name in ("Other.xcprivacy", "Other.XCPRIVACY"):
            item = extras / name
            item.write_bytes((extras / "PrivacyInfo.xcprivacy").read_bytes())
            with self.subTest(unexpected=name), self.assertRaisesRegex(ValueError, "privacy manifest"):
                archive.verify(self.archive, store=True)
            item.unlink()

    def test_crypto_extras_requires_correct_metadata_and_declarations(self):
        bundle = self.app / "swift-crypto_CryptoExtras.bundle"
        info = bundle / "Info.plist"
        original = info.read_bytes()
        save(info, dict(archive.plist(info), CFBundleIdentifier="swift-crypto.-CryptoExtras.resources"))
        with self.assertRaisesRegex(ValueError, "SDK bundle metadata"):
            archive.verify(self.archive)
        info.write_bytes(original)
        manifest = bundle / "PrivacyInfo.xcprivacy"
        save(manifest, dict(archive.plist(manifest), NSPrivacyTracking=True))
        with self.assertRaisesRegex(ValueError, "declarations"):
            archive.verify(self.archive)

    def test_wrong_artwork(self):
        def wrong_image(source, *args):
            return b"xxxxxx" if source.parent == self.app else b"pixels"

        with patch.object(archive, "pixels", wrong_image), self.assertRaisesRegex(ValueError, "Brand image"):
            archive.verify(self.archive)

    def test_one_changed_icon_channel_is_rejected(self):
        def changed_pixel(source, *args):
            return b"bgs" if source.name == "AppIcon76x76@2x~ipad.png" else b"bgr"

        with patch.object(archive, "pixels", changed_pixel), self.assertRaisesRegex(ValueError, "Compiled icon"):
            archive.verify(self.archive)

    def test_paired_evidence(self):
        self.assertIn("link map checked", archive.verify(self.archive, self.object, self.link))
        with self.assertRaisesRegex(ValueError, "Supply both"):
            archive.verify(self.archive, self.object)
        self.link.write_text(self.map.replace("0x10 [ 65]", "0x10 [ 42]"))
        with self.assertRaisesRegex(ValueError, "Missing SwiftTerm"):
            archive.terminal(self.object, self.link)

    def test_media_detection_and_dead_stripping(self):
        for symbol in ("_stat", "_fstat", "_fstat$INODE64", "_shm_open", "_$s9SwiftTerm17readKittyFileData"):
            self.symbols = "_$s9SwiftTermFoo\n" + symbol + "\n"
            with self.subTest(symbol=symbol), self.assertRaisesRegex(ValueError, "Kitty"):
                archive.terminal(self.object, self.link)
        self.symbols = "_$s9SwiftTermFoo"
        forbidden = "0x1001 0x10 [ 65] _$s9SwiftTerm21readKittySharedMemory\n"
        self.link.write_text(self.map + forbidden)
        with self.assertRaisesRegex(ValueError, "local media"):
            archive.terminal(self.object, self.link)
        self.link.write_text(self.map + "# Dead Stripped Symbols:\n" + forbidden)
        archive.terminal(self.object, self.link)


if __name__ == "__main__":
    unittest.main()
