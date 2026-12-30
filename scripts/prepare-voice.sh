set -euo pipefail

source_dir="${1:?voice assets directory required}"
dest="${2:?new voice component directory required}"
signer="${3:--}"
test "$(uname -sm)" = "Darwin arm64"
test "$(sw_vers -productVersion | cut -d. -f1)" -ge 14
test -x "$source_dir/python/bin/python3.13"
parts="python transport"
test "${ONDRA_VOICE_RUNTIME_ONLY:-0}" = 1 || parts="$parts model qwen-asr whisper"
for dir in $parts; do
    test -d "$source_dir/$dir" && test ! -L "$source_dir/$dir" || exit 1
done
test -f "$source_dir/transport/yamnet.tflite"
test -d "$source_dir/transport/ai_edge_litert"
test ! -e "$dest" && test ! -L "$dest" || exit 1
helpers="$(cd "$(dirname "$0")/../src-tauri/helpers" && pwd)"
mkdir -p "$(dirname "$dest")"
stage="$(mktemp -d "$(dirname "$dest")/.voice.XXXXXXXX")"
trap 'rm -rf "$stage"' EXIT
for dir in $parts; do
    cp -cR "$source_dir/$dir" "$stage/"
done
cat "$helpers"/{window_frames,lab_share}.swift | xcrun swiftc -O -swift-version 5 -target arm64-apple-macos14.0 - -o "$stage/lab-share"
codesign --force --sign "$signer" "$stage/lab-share"
telegram="${4:-$source_dir/telegram}"
if test -d "$telegram" && test ! -L "$telegram"; then
    test -f "$telegram/pytgcalls/__init__.py"
    test -f "$telegram/telethon/__init__.py"
    cp -cR "$telegram" "$stage/telegram"
    for file in "$stage"/telegram/ntgcalls*.so; do
        codesign --force --sign "$signer" "$file"
    done
fi
cat "$helpers"/{call_audio,native_call}.swift | xcrun swiftc -O -swift-version 5 -target arm64-apple-macos14.2 - -o "$stage/call-native"
codesign --force --sign "$signer" "$stage/call-native"
"$stage/call-native" check
xcrun swiftc -O -swift-version 5 -target arm64-apple-macos14.0 "$helpers/pet_ears.swift" -o "$stage/pet-ears"
codesign --force --sign "$signer" "$stage/pet-ears"
cp "$helpers"/{lab_media,lab_dialog,lab_presence,lab_camera,lab_computer,discord_live,phone_call,pet_call,telegram_voice}.py "$stage/"
rm -rf "$stage/transport/bin" "$stage/telegram/bin"
cp "$helpers/../../docs/voice-dependencies.md" "$stage/"
cp -R "$helpers/../../docs/licenses" "$stage/licenses"
export HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1
for suite in lab_call phone_call pet_call; do
    "$stage/python/bin/python3.13" -IB "$helpers/tests/${suite}_test.py" "$stage"
done
mv "$stage" "$dest"
