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
python="$stage/python/bin/python3.13"
library="$stage/python/lib/python3.13"
built_in="$("$python" -IB -c 'import _sysconfigdata__darwin_darwin as d; print(d.build_time_vars["BINDIR"].removesuffix("/bin"))')"
test -n "$built_in"
LC_ALL=C grep -rlIF "$built_in" "$library" "$stage/python/lib/pkgconfig" | while IFS= read -r file; do
    LC_ALL=C sed -i '' "s|$built_in|/install|g" "$file"
done || true
chmod u+w "$stage/python/lib/libpython3.13.dylib"
install_name_tool -id @rpath/libpython3.13.dylib "$stage/python/lib/libpython3.13.dylib"
codesign --force --sign "$signer" "$stage/python/lib/libpython3.13.dylib"
modules="$(mktemp)"
trap 'rm -rf "$stage" "$modules"' EXIT
find "$stage" -name '*.cpython-313.pyc' | sed -E 's|/__pycache__/([^/]+)\.cpython-313\.pyc$|/\1.py|' | while IFS= read -r file; do
    test ! -f "$file" || printf '%s\n' "$file"
done > "$modules"
find "$stage" -name __pycache__ -type d -prune -exec rm -rf {} +
"$python" -IB -m compileall -q -f -j 0 -s "$stage" --invalidation-mode unchecked-hash -i "$modules"
if LC_ALL=C grep -rqaF -e "${built_in%%/.local/*}/" -e "$HOME/" "$library" "$stage/python/lib/libpython3.13.dylib" "$stage/transport" "$stage/telegram"; then
    echo "voice assets still name a folder of the computer that built them" >&2
    exit 1
fi
export HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1
for suite in lab_call phone_call pet_call; do
    "$stage/python/bin/python3.13" -IB "$helpers/tests/${suite}_test.py" "$stage"
done
mv "$stage" "$dest"
