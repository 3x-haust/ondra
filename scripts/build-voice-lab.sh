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
for dir in model qwen-asr whisper transport; do test -d "$voice/$dir"; done
test -f "$voice/transport/yamnet.tflite"
test -d "$voice/transport/ai_edge_litert"
test -d "$base/components"
test "$base" != "$resources"
sh src-tauri/helpers/build.sh
node_modules/.bin/vite build
node_modules/.bin/tauri build --bundles app --config '{"productName":"Ondra Lab","identifier":"dev.3xhaust.ondralab","build":{"beforeBuildCommand":null},"bundle":{"createUpdaterArtifacts":false}}'
cp -cR "$base/components" "$resources/"
bash scripts/prepare-voice.sh "$voice" "$resources/lab-voice" "$signer" "${ONDRA_TELEGRAM_CALLS:-$voice/telegram}"
if test -d "$resources/lab-voice/telegram"; then
    cp docs/telegram-dependencies.md "$resources/telegram-dependencies.md"
fi
codesign --force --sign "$signer" --entitlements src-tauri/Entitlements.plist "$dest"
codesign --verify --strict "$dest"
