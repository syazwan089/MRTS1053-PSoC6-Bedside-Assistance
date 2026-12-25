#!/bin/bash
set -eu
cd "$(dirname "$0")"
app="$HOME/Applications/Bedside WiFi.app"
mkdir -p "$app/Contents/MacOS"
cat > "$app/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>BedsideWiFi</string>
<key>CFBundleName</key><string>Bedside WiFi</string>
<key>CFBundleIdentifier</key><string>local.mrts1053.bedside-wifi</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSUIElement</key><true/>
<key>NSLocationUsageDescription</key><string>Allow Bedside to identify nearby boards and compatible ward Wi-Fi networks during setup. No coordinates are collected.</string>
<key>NSLocationWhenInUseUsageDescription</key><string>Allow Bedside to identify nearby boards and compatible ward Wi-Fi networks during setup. No coordinates are collected.</string>
</dict></plist>
PLIST
xcrun swiftc -O BedsideWiFi.swift -o "$app/Contents/MacOS/BedsideWiFi"
codesign --force --sign - "$app"
open "$app"
