#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
python3 Tools/swiftterm.py
node -e 'const {version} = require("../package.json"); if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error("Invalid version"); console.log("// Generated from package.json by Tools/generate.sh\nMARKETING_VERSION = " + version)' > Version.xcconfig
xcodegen generate --spec project.yml
