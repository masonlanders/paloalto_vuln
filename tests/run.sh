#!/bin/sh
# Runs the matcher tests with Node if present, else macOS JavaScriptCore.
cd "$(dirname "$0")/.." || exit 1
if command -v node >/dev/null 2>&1; then exec node tests/match.test.js; fi
exec /System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc tests/match.test.js
