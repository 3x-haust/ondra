set -euo pipefail

cd "$(dirname "$0")/.."
export VITE_ONDRA_LAB=1 ONDRA_LAB_BUILD=1
export PATH="$HOME/.cargo/bin:$PATH" RUSTUP_TOOLCHAIN="${RUSTUP_TOOLCHAIN:-1.99.1}"
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-3}"
base="${ONDRA_LAB_RESOURCES:-$HOME/Applications/Ondra Lab.app/Contents/Resources}"
voice="$base/lab-voice"
dest="src-tauri/target/release/bundle/macos/Ondra Lab.app"
resources="$dest/Contents/Resources"
signer="${ONDRA_LAB_IDENTITY:-$(security find-identity -v -p codesigning | awk '/Apple Development/ && !/REVOKED/ && !seen++ {print $2}')}"
test -n "$signer"
test -x "$voice/python/bin/python3.13"
for dir in model vision qwen-asr whisper transport; do test -d "$voice/$dir"; done
test -f "$voice/transport/yamnet.tflite"
test -d "$voice/transport/ai_edge_litert"
test -d "$base/components"
test "$base" != "$resources"
sh src-tauri/helpers/build.sh
node_modules/.bin/vite build
node_modules/.bin/tauri build --bundles app --config '{"productName":"Ondra Lab","identifier":"dev.3xhaust.ondralab","build":{"beforeBuildCommand":null},"bundle":{"createUpdaterArtifacts":false}}'
mkdir -p "$resources/lab-voice"
cp -cR "$base/components" "$resources/"
for dir in python model vision qwen-asr whisper transport; do cp -cR "$voice/$dir" "$resources/lab-voice/"; done
xcrun swiftc -O -swift-version 5 -target "$(uname -m)-apple-macos14.0" src-tauri/helpers/lab_share.swift -o "$resources/lab-voice/lab-share"
codesign --force --sign "$signer" "$resources/lab-voice/lab-share"
cp src-tauri/helpers/{lab_media,lab_dialog,discord_live}.py "$resources/lab-voice/"
"$resources/lab-voice/python/bin/python3.13" -IB src-tauri/helpers/tests/lab_call_test.py "$resources/lab-voice"
codesign --force --sign "$signer" --entitlements src-tauri/Entitlements.plist "$dest"
codesign --verify --strict "$dest"
