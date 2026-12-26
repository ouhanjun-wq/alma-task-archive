#!/bin/sh
# sh tests/check.sh /path/to/fresh-build
set -eu
src=$(CDPATH='' cd "$(dirname "$0")/.." && pwd -P)
dst=$(CDPATH='' cd "$1" && pwd -P)
python3 -IB "$src/tools/rebuild.py" verify "$dst"
test -d "$dst/alma/node_modules"
work=$(mktemp -d "$dst/.checks.XXXXXX")
export HOME="$work/home" TMPDIR="$work" F="$work" SHOTS="$work/screens" XDG_CACHE_HOME="$work/cache" NODE_DISABLE_COMPILE_CACHE=1
mkdir -p "$SHOTS" "$HOME"
python3 -IB "$src/tests/fixture.py" "$work"
for f in "$dst"/hud-suite/web/*.js;do node --check "$f"; done
cd "$dst/alma"
node --import tsx scripts/build-server.ts
node --check bin/server.mjs
node node_modules/typescript/bin/tsc --strict --noEmit --target ES2022 --module ESNext --moduleResolution bundler --types node --typeRoots "$PWD/node_modules/@types" --esModuleInterop ../hud-suite/main.ts
node node_modules/vitest/vitest.mjs run --config "$src/tests/vitest.config.mjs" --configLoader runner
test ! -e "$dst/package.json"
echo '{"private":true,"type":"module"}' > "$dst/package.json"
cp "$src/tests/meter.ts" "$dst/check-meter.mts"
node --import tsx ../check-meter.mts
export GOENV=off GOTOOLCHAIN=local GOWORK=off GOPROXY=off GOSUMDB=off GOTELEMETRY=off GOCACHE="${ADDONS_GO_CACHE:-$work/gocache}"
: "${NATIVE_MODS:?Provide a local Go module cache}"
: "${SERVER_MODS:?Provide a local Go module cache}"
(cd desktop-native
 export GOMODCACHE="$NATIVE_MODS"
 cp "$src/tests/inline_test.go" internal/app/inline_test.go
 go build -mod=readonly -o "$work/Alma" .
 go test -mod=readonly -count=1 ./internal/hud
 go test -mod=readonly -count=1 -run '^Test(InlineHUD|Folio|FolioPicker|R417|SessionMeter|LocalStore.*|Ux2Draft.*|Hud.*|SrcOverlays.*)$' ./internal/app)
(cd server-go
 export GOMODCACHE="$SERVER_MODS"
 go build -mod=readonly -o "$work/alma-server" ./cmd/alma-server
 go test -mod=readonly -count=1 -run '^Test(LocalComposer|G159LeadGoRegister|G159LeadErrStatus|ParseThreadSend|LeadThread|SendsInFlight|ThreadSendContext)' ./internal/threads ./internal/server
 go test -mod=readonly -count=1 -run 'TestBudget|TestLeadSendAndHandoffEffort' ./internal/lead)
echo 'PASS'
