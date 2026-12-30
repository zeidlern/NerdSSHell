"""Run the simulator tests against a new ssh2 server. Never takes a network destination."""
from pathlib import Path
import argparse
import json
import os
import plistlib
import subprocess
import tempfile

root = Path(__file__).resolve().parents[2]
os.chdir(root)
p = argparse.ArgumentParser()
p.add_argument("--simulator", required=True, help="Booted disposable iPad simulator UDID")
p.add_argument("--products", type=Path, default=Path(".local/xcode/Build/Products"))
p.add_argument("--output", type=Path, required=True, help="New xcresult bundle")
p.add_argument("--suite", choices=["unit", "all", "ui", "network", "keyboard", "screens", "pro-screens"], default="all")
args = p.parse_args()
devices = json.loads(subprocess.check_output(["xcrun", "simctl", "list", "devices", "booted", "-j"]))["devices"]
if not any(item["udid"] == args.simulator and "iPad" in item["deviceTypeIdentifier"]
           for runtime in devices.values() for item in runtime):
    raise SystemExit("A booted iPad simulator is required")
if args.output.exists():
    raise SystemExit("Choose a new output path")
scheme = "NerdSSHell Store Preview" if args.suite == "pro-screens" else "NerdSSHell"
files = list(args.products.glob(f"{scheme}_iphonesimulator*.xctestrun"))
if len(files) != 1:
    raise SystemExit("Build for testing on the iPad simulator first")
template = plistlib.loads(files[0].read_bytes())
arguments = ["node", "iPad/Tests/loopback.cjs", "--tmux", "--exit-on-eof"]
if args.suite in ("screens", "pro-screens"):
    arguments.append("--showcase")
else:
    arguments.append("--enroll-test-key")
fixture = subprocess.Popen(arguments,
                           stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
try:
    data = json.loads(fixture.stdout.readline())
    if data.get("event") != "ready" or data["host"] != "127.0.0.1":
        raise SystemExit("Loopback SSH fixture not ready")
    settings = {"NERD_TEST_PORT": str(data["port"]), "NERD_TEST_PIN": data["fingerprint"]}
    if "--showcase" in arguments:
        settings["NERD_TEST_SHOWCASE"] = "1"
    for name in ["NerdSSHellTests", "NerdSSHellUITests"]:
        template[name]["EnvironmentVariables"].update(settings)
    flags = {"keyboard": ["-only-testing:NerdSSHellUITests/WorkspaceUITests/testHardwareKeyboardRouting"],
             "screens": ["-only-testing:NerdSSHellUITests/WorkspaceUITests/testWorkspace"],
             "pro-screens": ["-only-testing:NerdSSHellUITests/WorkspaceUITests/testWorkspace"],
             "unit": ["-only-testing:NerdSSHellTests"], "network": ["-only-testing:NerdSSHellTests/LoopbackTests"],
             "ui": ["-only-testing:NerdSSHellUITests"], "all": []}
    with tempfile.NamedTemporaryFile(dir=args.products, suffix=".xctestrun") as test:
        test.write(plistlib.dumps(template))
        test.flush()
        result = subprocess.run(["xcodebuild", "test-without-building", "-xctestrun", test.name,
                                 "-destination", f"platform=iOS Simulator,id={args.simulator}",
                                 "-parallel-testing-enabled", "NO", "-resultBundlePath", str(args.output),
                                 *flags[args.suite]], timeout=600)
    raise SystemExit(result.returncode)
finally:
    fixture.stdin.close()
    try:
        fixture.wait(timeout=8)
    except subprocess.TimeoutExpired:
        fixture.terminate()
        fixture.wait(timeout=4)
    events = [json.loads(line)["event"] for line in fixture.stdout]
    print("Fixture requests", {kind: events.count(kind) for kind in sorted(set(events))})
