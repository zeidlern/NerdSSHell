"""Prepare the iPad subset of SwiftTerm without touching a SwiftPM checkout."""
import argparse
import hashlib
from io import BytesIO
from pathlib import Path, PurePosixPath
import subprocess
import tarfile
import tempfile

VERSION = "1.99.6"
REVISION = "2ac12e98beadedc67cd56e622285a38f369075b8"
ORIGIN = "https://github.com/migueldeicaza/SwiftTerm"
UPSTREAM = "82d70cf8e108273707bfbe9effcac18621ba50507f89958c9489d327d4c34ff0"
PREPARED = "63173d9f14b693b6e548e6a2dba74becc36e25ec20f17433630d2e1f3ed404c0"
LICENSE = "b64a677c3f0796f04320483c8ade4a59c593c086df33cc741b34a8b65c583edd"
PACKAGE = Path(__file__).resolve().parents[1] / "Packages/SwiftTerm"
OUTPUT = PACKAGE / "Sources/Upstream"


def digest(files):
    entries = (key.encode() + b"\0" + hashlib.sha256(files[key]).digest() for key in sorted(files))
    return hashlib.sha256(b"".join(entries)).hexdigest()


def verify(package=PACKAGE):
    source = package / "Sources"
    root = source / "Upstream"
    if (package.is_symlink() or source.is_symlink() or root.is_symlink() or not root.is_dir()
            or {p.name for p in source.iterdir()} != {"Upstream", "BuildInfo.swift", "Terminfo.swift"}):
        raise SystemExit("Missing or unexpected terminal source. Run python3 iPad/Tools/swiftterm.py.")
    files = {}
    for file in root.rglob("*"):
        if file.is_symlink():
            raise SystemExit("Unexpected link in terminal sources.")
        if file.is_file():
            files[file.relative_to(root).as_posix()] = file.read_bytes()
    if digest(files) != PREPARED:
        raise SystemExit("Changed terminal sources. Preserve and inspect them before regenerating.")
    if hashlib.sha256((package / "LICENSE").read_bytes()).hexdigest() != LICENSE:
        raise SystemExit("Unexpected SwiftTerm license.")
    if hashlib.sha256((source / "Terminfo.swift").read_bytes()).hexdigest() != "12c79d1c68e69711c4157c22272eaa95db0415074f17a9da090a0291502b4166":
        raise SystemExit("The reviewed terminal capability table has changed.")
    return len(files)


def prepare(data):
    files = {}
    with tarfile.open(mode="r:gz", fileobj=BytesIO(data)) as archive:
        for item in archive:
            parts = PurePosixPath(item.name).parts
            if (parts[1:3] != ("Sources", "SwiftTerm") or not item.name.endswith(".swift")):
                continue
            if not item.isfile() or ".." in parts or item.size > 4_000_000 or len(files) >= 132:
                raise SystemExit("Unexpected input in SwiftTerm archive.")
            files["/".join(parts[3:])] = archive.extractfile(item).read()
    if digest(files) != UPSTREAM:
        raise SystemExit("SwiftTerm source digest differs from the reviewed revision.")
    # Use upstream's unsupported-platform path for local and shared media.
    begin_marker = "    private func loadKittyFilePayload"
    data = files["KittyGraphics.swift"].decode()
    begin = data.index(begin_marker)
    end = data.index("    #endif", data.index("    private func readKittySharedMemory"))
    block = data[begin:end]
    block = block.replace("#if os(Windows) || os(WASI)", "#if os(iOS) || os(Windows) || os(WASI)")
    block = block.replace("#if !os(Windows) && !os(WASI)", "#if !os(iOS) && !os(Windows) && !os(WASI)")
    files["KittyGraphics.swift"] = (data[:begin] + block + data[end:]).encode()
    if digest(files) != PREPARED:
        raise SystemExit("Unexpected prepared terminal source.")
    return files


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, help="Local tar.gz of the pinned SwiftTerm commit")
    parser.add_argument("--check", action="store_true", help="Verify offline without preparing any files")
    args = parser.parse_args()
    if not args.check and not OUTPUT.exists():
        if OUTPUT.is_symlink() or OUTPUT.parent.is_symlink() or PACKAGE.is_symlink():
            raise SystemExit("Unexpected terminal output link.")
        data = args.archive.read_bytes() if args.archive else subprocess.check_output([
            "/usr/bin/curl", "-q", "--fail", "--silent", "--show-error", "--proto", "=https",
            "--max-time", "120", "--max-filesize", "64000000",
            "https://codeload.github.com/migueldeicaza/SwiftTerm/tar.gz/" + REVISION])
        with tempfile.TemporaryDirectory(dir=PACKAGE) as temp:
            root = Path(temp) / "Upstream"
            for name, content in prepare(data).items():
                path = root / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(content)
            root.rename(OUTPUT)
    print(f"Verified SwiftTerm {VERSION}, {verify()} prepared source files and license.")


if __name__ == "__main__":
    main()
