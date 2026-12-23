#!/usr/bin/env bash
# Generates app store screenshots for iOS and Android from an Expo build.
# Usage: ./scripts/generate-screenshots.sh [ios|android|all]
set -euo pipefail

PLATFORM="${1:-all}"
OUT_DIR="storelisting/screenshots"
SCREENS=("PetList" "HealthDashboard" "MedicationReminders" "QRScanner" "EmergencySOS" "Appointments")

# iOS device targets: 6.7", 6.5", 5.5" phones and 12.9" iPad
IOS_DEVICES=(
  "iPhone 15 Pro Max"
  "iPhone 11 Pro Max"
  "iPhone 8 Plus"
  "iPad Pro (12.9-inch) (6th generation)"
)

# Android device targets: phone and 10" tablet
ANDROID_DEVICES=(
  "Pixel 7"
  "Pixel Tablet"
)

capture_ios() {
  mkdir -p "$OUT_DIR/ios"
  for device in "${IOS_DEVICES[@]}"; do
    slug="$(echo "$device" | tr ' ()' '---' | tr -s '-')"
    mkdir -p "$OUT_DIR/ios/$slug"
    echo "Booting iOS simulator: $device"
    xcrun simctl boot "$device" 2>/dev/null || true
    xcrun simctl bootstatus "$device" -b || true
    for screen in "${SCREENS[@]}"; do
      echo "Capturing iOS $device -> $screen"
      xcrun simctl io "$device" screenshot "$OUT_DIR/ios/$slug/${screen}.png"
    done
  done
}

capture_android() {
  mkdir -p "$OUT_DIR/android"
  for device in "${ANDROID_DEVICES[@]}"; do
    slug="$(echo "$device" | tr ' ()' '---' | tr -s '-')"
    mkdir -p "$OUT_DIR/android/$slug"
    echo "Booting Android emulator: $device"
    adb shell input keyevent 82 || true
    for screen in "${SCREENS[@]}"; do
      echo "Capturing Android $device -> $screen"
      adb exec-out screencap -p > "$OUT_DIR/android/$slug/${screen}.png"
    done
  done
}

case "$PLATFORM" in
  ios) capture_ios ;;
  android) capture_android ;;
  all) capture_ios; capture_android ;;
  *) echo "Usage: $0 [ios|android|all]" >&2; exit 1 ;;
esac

echo "Screenshots written to $OUT_DIR"
