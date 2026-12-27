#!/bin/bash
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
target="${1:-$HOME/Applications/AlmaStudio}"
python3 -IB "$here/tests/read.py"
python3 -IB "$here/tests/rollback.py"
python3 -IB "$here/tools/rebuild.py" verify "$target"
export GOMODCACHE="$(go env GOMODCACHE)" GOCACHE="$(go env GOCACHE)" GOTELEMETRY=off GOPROXY=off GOWORK=off GOTOOLCHAIN=local
work=$(mktemp -d)
export HOME="$work" ALMA_DATA_DIR="$work/data"
node "$here/tests/studio-test.cjs" "$target/alma"
node "$here/tests/reader.cjs" "$target"
cd "$target/alma"
node_modules/.bin/vitest run electron/phone-screen-access.test.ts electron/screen-live-mac-unlock.test.ts electron/screen-live-window-mode.test.ts electron/screen-live-phone-display.test.ts electron/plugins/perf-lightweight.test.ts
cd server-go
go test -mod=readonly -count=1 ./internal/screenlive ./internal/nativepower -run '^Test(PhoneScreen.*|G201e2SocketRevokedAndPhones|G201e2ParseQuery|G201cLockAndUnlock|G201d1Privacy.*|RelockOwedAcrossOverlappingSockets|ScreenLiveRTCDisconnectedResumesJPEGAndRebuilds)$'
