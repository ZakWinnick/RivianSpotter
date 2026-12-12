#!/bin/sh
# App Store screenshots from the iOS Simulator, with a sample journal and a 9:41 status bar.
#
#   sh ios/Tools/capture-screenshots.sh            # iPhone and iPad, Light and Dark
#   sh ios/Tools/capture-screenshots.sh iphone     # one device family: iphone, ipad or duo
#
# iPhone Duo: only the outer display. The simulator boots folded, and Apple's command-line
# tools can't unfold it; take inner-display shots from Xcode's Device Hub.
#
# Builds the Debug app, creates throwaway simulators (yours are left alone), seeds a sample
# journal with -ScreenshotSample, and saves native-resolution PNGs under
# ios/AppStore/Screenshots/<date>/. The simulators are deleted afterwards.
set -eu
cd "$(dirname "$0")/.."

BUNDLE=com.rivianspotter.app
ONLY="${1:-all}"
STAMP="$(date +%Y-%m-%d)"
OUT="$PWD/AppStore/Screenshots/$STAMP"
DERIVED="$PWD/.build/screenshots"
CREATED=""
DISPLAY_ARG="" # set per device; iPhone Duo has two screens

cleanup() {
  [ -z "${CI:-}" ] || return 0 # CI machines are discarded; deleting simulators there only adds minutes.
  for udid in $CREATED; do
    xcrun simctl shutdown "$udid" >/dev/null 2>&1 || true
    xcrun simctl delete "$udid" >/dev/null 2>&1 || true
  done
}
trap cleanup EXIT

# Use full Xcode even when xcode-select points at the Command Line Tools.
if ! xcodebuild -version >/dev/null 2>&1; then
  for candidate in /Applications/Xcode.app /Applications/Xcode-beta.app /Applications/Xcode*.app; do
    if [ -x "$candidate/Contents/Developer/usr/bin/xcodebuild" ]; then
      export DEVELOPER_DIR="$candidate/Contents/Developer"; break
    fi
  done
fi
if ! xcodebuild -version >/dev/null 2>&1; then
  echo "Full Xcode is needed. Install it from the App Store, open it once, then run this again." >&2
  exit 1
fi
echo "Using $(xcodebuild -version | head -1) at ${DEVELOPER_DIR:-$(xcode-select -p)}"

echo "Building RivSpotter (Debug, Simulator)…"
xcodebuild -project RivianSpotter.xcodeproj -scheme RivianSpotter -configuration Debug \
  -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath "$DERIVED" -quiet \
  CODE_SIGN_STYLE=Manual CODE_SIGN_IDENTITY=- DEVELOPMENT_TEAM= PROVISIONING_PROFILE_SPECIFIER= \
  build # Signed to run locally: keeps the iCloud and App Group entitlements without an Apple account.
APP="$(find "$DERIVED/Build/Products/Debug-iphonesimulator" -maxdepth 1 -name '*.app' | head -1)"
[ -n "$APP" ] || { echo "Build finished but no .app was found." >&2; exit 1; }

# The newest installed iOS runtime.
RUNTIME="$(xcrun simctl list runtimes available | awk '/^iOS /{id=$NF} END{print id}')"
[ -n "$RUNTIME" ] || { echo "No iOS Simulator runtime is installed. Add one in Xcode > Settings > Components." >&2; exit 1; }

# First device type found from a list of names, so newer or older Xcode versions still work.
device_type() {
  for name in "$@"; do
    id="$(xcrun simctl list devicetypes | grep -F "$name (" | head -1 | sed -E 's/.*\((com\.apple[^)]+)\).*/\1/')"
    if [ -n "$id" ]; then echo "$id"; return 0; fi
  done
  return 0
}

shoot() { # udid file wait-seconds tab [open]
  udid="$1"; file="$2"; wait="$3"; tab="$4"; open="${5:-}"
  if [ -n "$open" ]; then
    xcrun simctl launch --terminate-running-process "$udid" "$BUNDLE" \
      -ScreenshotSample YES -ScreenshotTab "$tab" -ScreenshotOpen "$open" >/dev/null
  else
    xcrun simctl launch --terminate-running-process "$udid" "$BUNDLE" \
      -ScreenshotSample YES -ScreenshotTab "$tab" >/dev/null
  fi
  sleep "$wait" # launch splash, catalog check, photos and map tiles
  xcrun simctl io "$udid" screenshot --type=png $DISPLAY_ARG "$file" >/dev/null
  echo "  $(basename "$file")"
}

capture() { # label folder prefix device-type-names…
  label="$1"; folder="$2"; prefix="$3"; shift 3
  type="$(device_type "$@")"
  [ -n "$type" ] || { echo "No simulator for $label (tried: $*). Skipping." >&2; return; }
  # Without a runtime argument simctl picks the newest runtime that supports this device; some
  # installed runtimes are device-specific builds.
  udid="$(xcrun simctl create "RivSpotter Screenshots $label" "$type")"
  CREATED="$CREATED $udid"
  xcrun simctl boot "$udid"
  xcrun simctl bootstatus "$udid" -b >/dev/null
  xcrun simctl status_bar "$udid" override --time 9:41 --dataNetwork wifi --wifiMode active \
    --wifiBars 3 --cellularMode active --cellularBars 4 --batteryState charged --batteryLevel 100
  xcrun simctl install "$udid" "$APP"
  xcrun simctl privacy "$udid" grant location "$BUNDLE" || true
  xcrun simctl location "$udid" set 37.9256,-122.5150 || true # Corte Madera, the sample Base Camp
  mkdir -p "$OUT/$folder"
  echo "$label → $OUT/$folder"
  for look in light dark; do
    xcrun simctl ui "$udid" appearance "$look"
    shoot "$udid" "$OUT/$folder/$prefix-1-trips-$look.png" 12 trips trip
    shoot "$udid" "$OUT/$folder/$prefix-2-receipts-$look.png" 10 lists receipts
    shoot "$udid" "$OUT/$folder/$prefix-3-place-$look.png" 12 locations place:18
    shoot "$udid" "$OUT/$folder/$prefix-4-lists-$look.png" 9 lists
    shoot "$udid" "$OUT/$folder/$prefix-5-map-$look.png" 20 map
    shoot "$udid" "$OUT/$folder/$prefix-6-spaces-$look.png" 12 locations type:Space
  done
}

case "$ONLY" in all|iphone)
  capture "iPhone" "iPhone 6.3-inch" iphone "iPhone 17 Pro" "iPhone 16 Pro" ;; esac
case "$ONLY" in all|ipad)
  capture "iPad" "iPad 13-inch" ipad "iPad Pro 13-inch (M5)" "iPad Pro 13-inch (M4)" ;; esac
case "$ONLY" in all|duo)
  DISPLAY_ARG="--display=primary" # the outer display, 1398 x 2034
  capture "iPhone Duo" "iPhone Duo outer" duo-outer "iPhone Duo"
  DISPLAY_ARG="" ;; esac

echo "Done. Screenshots are in $OUT"
[ -n "${CI:-}" ] || open "$OUT" 2>/dev/null || true
