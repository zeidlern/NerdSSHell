"""Collect root and embedded notices for the resolved Swift packages."""
import argparse
from pathlib import Path
import json
import re
import subprocess
import swiftterm

# The package roots omit these embedded notices. Keep the terms offline
# so reproducing the notices needs only the pinned checkouts.
MIT = """Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE."""

USHET = """uSHET (cpp_magic.h in SwiftNIO's CNIOAtomics)
https://github.com/18sg/uSHET/blob/c09e0acafd86720efe42dc15c63e0cc228244c32/LICENSE

Copyright (c) 2014 Thomas Nixon, Jonathan Heathcote"""

LIBSIXEL = """libsixel (color conversion ported in SwiftTerm's SixelDcsHandler.swift)
https://github.com/saitoha/libsixel/blob/b7323c8a15f013a08d2c21c1624236f6c8609360/LICENSE

Copyright (c) 2014-2016 Hayaki Saito"""

UNICODE = """Unicode Character Database 17.0 and 18.0
SwiftTerm width, grapheme, Arabic shaping and bidirectional mirroring tables
https://www.unicode.org/license.txt

UNICODE LICENSE V3

COPYRIGHT AND PERMISSION NOTICE

Copyright © 1991-2026 Unicode, Inc.

NOTICE TO USER: Carefully read the following legal agreement. BY
DOWNLOADING, INSTALLING, COPYING OR OTHERWISE USING DATA FILES, AND/OR
SOFTWARE, YOU UNEQUIVOCALLY ACCEPT, AND AGREE TO BE BOUND BY, ALL OF THE
TERMS AND CONDITIONS OF THIS AGREEMENT. IF YOU DO NOT AGREE, DO NOT
DOWNLOAD, INSTALL, COPY, DISTRIBUTE OR USE THE DATA FILES OR SOFTWARE.

Permission is hereby granted, free of charge, to any person obtaining a
copy of data files and any associated documentation (the "Data Files") or
software and any associated documentation (the "Software") to deal in the
Data Files or Software without restriction, including without limitation
the rights to use, copy, modify, merge, publish, distribute, and/or sell
copies of the Data Files or Software, and to permit persons to whom the
Data Files or Software are furnished to do so, provided that either (a)
this copyright and permission notice appear with all copies of the Data
Files or Software, or (b) this copyright and permission notice appear in
associated Documentation.

THE DATA FILES AND SOFTWARE ARE PROVIDED "AS IS", WITHOUT WARRANTY OF ANY
KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT OF
THIRD PARTY RIGHTS.

IN NO EVENT SHALL THE COPYRIGHT HOLDER OR HOLDERS INCLUDED IN THIS NOTICE
BE LIABLE FOR ANY CLAIM, OR ANY SPECIAL INDIRECT OR CONSEQUENTIAL DAMAGES,
OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS,
WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION,
ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THE DATA
FILES OR SOFTWARE.

Except as contained in this notice, the name of a copyright holder shall
not be used in advertising or otherwise to promote the sale, use or other
dealings in these Data Files or Software without prior written
authorization of the copyright holder."""

# SwiftPM omits the version when the project pins the 5.2.0 release by commit.
CRYPTO_REVISION = "b0b1963823fe828065ef49c09c8c9489f43cf7be"
CRYPTO_VERSION = "5.2.0"
BORINGSSL_REVISION = "0226f30467f540a3f62ef48d453f93927da199b6"

BORINGSSL = f"""BoringSSL (CCryptoBoringSSL in Swift Crypto)
Apache License, Version 2.0, reproduced above for Swift Crypto
https://github.com/google/boringssl/blob/{BORINGSSL_REVISION}/LICENSE

Fiat-Crypto, included in BoringSSL
https://github.com/google/boringssl/blob/{BORINGSSL_REVISION}/third_party/fiat/LICENSE

The Apache License, Version 2.0 (Apache-2.0)

Copyright 2015-2020 the fiat-crypto authors (see the AUTHORS file)

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License."""

XKCP = f"""The eXtended Keccak Code Package (XKCP)
Vendored in Swift Crypto for non-Darwin platforms. These targets are excluded on iPad.
https://github.com/apple/swift-crypto/tree/{CRYPTO_REVISION}/Sources/CXKCP

Keccak and Keccak-p by Guido Bertoni, Joan Daemen, Michaël Peeters and Gilles Van Assche.
The XKCP source files bearing the CC0 dedication credit the designers,
Gilles Van Assche and Ronny Van Keer.
https://creativecommons.org/publicdomain/zero/1.0/

Separate terms for FIPS202-opt64/brg_endian.h"""


def crypto_notices(folder):
    sources = folder / "Sources"
    if not (sources / "CCryptoBoringSSL/hash.txt").read_text().strip().endswith("revision " + BORINGSSL_REVISION):
        raise SystemExit("Review the vendored BoringSSL and Fiat-Crypto notices.")
    header = (sources / "CXKCP/FIPS202-opt64/brg_endian.h").read_text()
    terms = re.match(r"/\*.*?\*/", header, re.S)
    if not terms or "Brian Gladman" not in terms[0] or "DISCLAIMER" not in terms[0]:
        raise SystemExit("Missing XKCP endian header terms.")
    return [BORINGSSL, XKCP, terms[0]]


# These attributions depend on the vendored sources in each reviewed revision.
embedded = {
    "swift-nio": ("ba59188d8fe2b3ae302e70d8836c62a0d50fc38d", [USHET, MIT]),
    "swiftterm": ("2ac12e98beadedc67cd56e622285a38f369075b8", [LIBSIXEL, MIT, UNICODE]),
}

# The vendored KDF omits the corresponding upstream copyright notice.
OPENBSD_KDF = """OpenBSD bcrypt_pbkdf (Citadel CCitadelBcrypt/bcrypt-kdf.c)
https://github.com/openbsd/src/blob/832bedbc19acba9d33aa4d33e3d47fe2719559fb/lib/libutil/bcrypt_pbkdf.c

/*
 * Copyright (c) 2013 Ted Unangst <tedu@openbsd.org>
 *
 * Permission to use, copy, modify, and distribute this software for any
 * purpose with or without fee is hereby granted, provided that the above
 * copyright notice and this permission notice appear in all copies.
 *
 * THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
 * WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
 * MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
 * ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
 * WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
 * ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
 * OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
 */"""


root = Path(__file__).resolve().parents[1]
lock = root / "NerdSSHell.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved"
entries = json.loads(lock.read_text())["pins"]
pins = {item["identity"]: item for item in entries}
if len(pins) != len(entries) or "swift-crypto" not in pins:
    raise SystemExit("Expected unique package identities including swift-crypto.")
crypto = pins["swift-crypto"]
if (crypto["kind"] != "remoteSourceControl" or crypto["location"] != "https://github.com/apple/swift-crypto.git"
        or crypto["state"] not in ({"revision": CRYPTO_REVISION},
                                   {"revision": CRYPTO_REVISION, "version": CRYPTO_VERSION})):
    raise SystemExit("Review Swift Crypto release provenance and embedded notices before changing its pin.")
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("checkout", type=Path, nargs="?", default=root.parent / ".local/xcode/SourcePackages/checkouts")
parser.add_argument("--check", action="store_true", help="Compare with the bundled text without changing it")
args = parser.parse_args()
checkout = args.checkout
sources = {path.name.lower(): path for path in checkout.iterdir() if path.is_dir()}
sections = ["NerdSSHell for iPad\nThird-party notices for the resolved Swift package graph\n"
            "Includes packages used by tools or other platforms. See Package.resolved for exact revisions.\n"
            "Tux was created by Larry Ewing (lewing@isc.tamu.edu) using GIMP.\n"
            "This product includes software developed by Niels Provos."]
for identity, pin in sorted(pins.items()):
    folder = sources[identity]
    revision = subprocess.check_output(["git", "--no-replace-objects", "rev-parse", "HEAD"], cwd=folder, text=True).strip()
    if revision != pin["state"]["revision"]:
        raise SystemExit(f"Unexpected revision for {identity}")
    if subprocess.check_output(["git", "--no-optional-locks", "status", "--porcelain"], cwd=folder):
        raise SystemExit(f"Local changes in {identity}. Verify against a clean checkout.")
    licenses = sorted(path for path in folder.iterdir() if path.is_file() and
                      path.stem.lower() in {"license", "notice", "copying"})
    if not any(path.stem.lower() in {"license", "copying"} for path in licenses):
        raise SystemExit(f"Missing license for {identity}")
    version = CRYPTO_VERSION if identity == "swift-crypto" else pin["state"].get("version")
    if not version:
        raise SystemExit(f"Unreviewed revision-only pin for {identity}")
    sections.append(f"{folder.name} {version}\n{pin['location']}\n{revision}")
    for path in licenses:
        sections.append(path.read_text().strip())
    if identity == "swift-crypto":
        sections.extend(crypto_notices(folder))
    if identity in embedded:
        reviewed_revision, notices = embedded[identity]
        if revision != reviewed_revision:
            raise SystemExit(f"Review embedded license notices for the new {identity} revision.")
        sections.extend(notices)
    if identity == "citadel":
        if revision != "ae8562f895de06ccb86fdb1cbb65fd99c8976e12":
            raise SystemExit("Review Citadel KDF attribution after a package change.")
        sections.append(OPENBSD_KDF)
        for name in ["blf.c", "blf.h", "bcrypt.c"]:
            code = (folder / "Sources/CCitadelBcrypt" / name).read_text()
            blocks = [block for block in re.findall(r"/\*.*?\*/", code, re.S) if "Copyright" in block]
            if not blocks:
                raise SystemExit(f"Missing Citadel notice in {name}")
            sections.extend(block for block in blocks if block not in sections)

swiftterm.verify()
revision, notices = embedded["swiftterm"]
if revision != swiftterm.REVISION or 'swiftterm' in pins:
    raise SystemExit("Review the prepared terminal and embedded notices.")
sections.extend([f"SwiftTerm {swiftterm.VERSION} (iPad adaptation)\n{swiftterm.ORIGIN}\n{revision}\n"
                 "Local file and shared memory graphics are disabled. Build information is pinned.",
                 (swiftterm.PACKAGE / "LICENSE").read_text().strip(), *notices])
resource = root / "NerdSSHell/Resources/ThirdParty.txt"
# swift-asn1's NOTICE contains a blank line padded with spaces.
expected = re.sub(r"^[ \t]+$", "", "\n\n".join(sections) + "\n", flags=re.M).encode("utf-8")
if args.check:
    if not resource.is_file() or resource.read_bytes() != expected:
        raise SystemExit("Stale ThirdParty.txt. Run python3 iPad/Tools/notices.py to regenerate.")
else:
    resource.write_bytes(expected)
print(f"{'Verified' if args.check else 'Included'} {len(pins)} remote package pins, SwiftTerm and embedded notices.")
