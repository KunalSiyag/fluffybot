#!/bin/bash
set -e
# Expo + React Native dev inside the container, previewed in Expo Go on your phone.
# Phone + container must reach the Metro bundler. Two modes:
#  A) Same tailnet (recommended): start with --tunnel off, use Tailscale IP.
#  B) Anywhere: `npx expo start --tunnel` (ngrok-backed URL, scan QR in Expo Go).
cd /workspace
if [ ! -f package.json ]; then
  echo "[expo] no package.json — creating blank Expo app in /workspace/expo-app ..."
  npx create-expo-app@latest expo-app --template blank
  cd expo-app
fi
echo "[expo] installing expo dev deps..."
npx expo install expo-dev-client 2>/dev/null || true
echo ""
echo "Start one of:"
echo "  npx expo start --tunnel            # anywhere (QR works over internet)"
echo "  npx expo start --host lan          # same WiFi/tailnet, fastest"
echo "Then scan the QR with Expo Go (Android/iOS)."
echo "Metro ports needed open/tunneled: 8081, 19000-19002."
