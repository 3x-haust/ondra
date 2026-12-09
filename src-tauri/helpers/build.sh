#!/bin/sh
set -e
here="$(cd "$(dirname "$0")" && pwd)"
arch="$(uname -m)"
case "$arch" in arm64) triple=aarch64-apple-darwin ;; *) triple=x86_64-apple-darwin ;; esac
mkdir -p "$here/../binaries"

build() {
  name="$1"; src="$2"; ents="$3"; plist="$4"
  out="$here/../binaries/$name-$triple"
  header="$here/${src%.swift}.h"
  [ -f "$header" ] || header=""
  if [ -f "$out" ] && [ "$out" -nt "$here/$src" ] && { [ -z "$ents" ] || [ "$out" -nt "$here/$ents" ]; } && { [ -z "$header" ] || [ "$out" -nt "$header" ]; } && { [ -z "$plist" ] || [ "$out" -nt "$here/$plist" ]; }; then
    echo "$name: up to date"
    return 0
  fi
  xcrun swiftc -O -target "$arch-apple-macos13.0" ${header:+-import-objc-header "$header"} \
    ${plist:+-Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker "$here/$plist"} \
    "$here/$src" -o "$out"
  if [ -n "$ents" ]; then
    /usr/bin/codesign --force --sign "${CODE_SIGN_IDENTITY:--}" --entitlements "$here/$ents" "$out"
    /usr/bin/codesign --verify --strict "$out"
  fi
  chmod 755 "$out"
  echo "$name: built $out"
}

build_browser() {
  out="$here/../binaries/ondra-browser-$triple"
  newest=$(find "$here/browser" -name '*.swift' -newer "$out" 2>/dev/null | head -1)
  if [ -f "$out" ] && [ -z "$newest" ]; then echo "ondra-browser: up to date"; return 0; fi
  xcrun swiftc -swift-version 5 -O -target "$arch-apple-macos13.0" "$here"/browser/*.swift -o "$out"
  chmod 755 "$out"
  echo "ondra-browser: built $out"
}

build_guard() {
  out="$here/../binaries/ondra-bgguard.dylib"
  src="$here/bgguard.m"
  if [ -f "$out" ] && [ "$out" -nt "$src" ]; then echo "ondra-bgguard: up to date"; return 0; fi
  xcrun clang -dynamiclib -arch arm64 -arch x86_64 -fobjc-arc -Wno-deprecated-declarations \
    -framework AppKit -framework ApplicationServices \
    -o "$out" "$src"
  identity="${APPLE_SIGNING_IDENTITY:-${CODE_SIGN_IDENTITY:--}}"
  if [ "$identity" = "-" ]; then
    /usr/bin/codesign --force --sign - "$out"
  else
    /usr/bin/codesign --force --sign "$identity" --options runtime --timestamp "$out"
  fi
  /usr/bin/codesign --verify --strict "$out"
  echo "ondra-bgguard: built $out"
}

build_remote() {
  out="$here/../binaries/ondra-remote-$triple"
  crate="$here/../../remote/host"
  newest=$(find "$crate/src" "$crate/Cargo.toml" "$crate/Cargo.lock" -type f -newer "$out" 2>/dev/null | head -1)
  if [ -f "$out" ] && [ -z "$newest" ]; then echo "ondra-remote: up to date"; return 0; fi
  (cd "$crate" && RUSTUP_TOOLCHAIN="${RUSTUP_TOOLCHAIN_REMOTE:-1.91.0}" cargo build -q --release --target "$triple")
  cp "$crate/target/$triple/release/ondra-remote" "$out"
  chmod 755 "$out"
  echo "ondra-remote: built $out"
}

build_dictate() {
  out="$here/../binaries/ondra-dictate-$triple"
  crate="$here/../../dictate"
  newest=$(find "$crate/src" "$crate/build.rs" "$crate/Info.plist" "$crate/Cargo.toml" "$crate/Cargo.lock" "$here/dictate.entitlements" -type f -newer "$out" 2>/dev/null | head -1)
  if [ -f "$out" ] && [ -z "$newest" ]; then echo "ondra-dictate: up to date"; return 0; fi
  (cd "$crate" && RUSTUP_TOOLCHAIN="${RUSTUP_TOOLCHAIN_DICTATE:-1.91.0}" cargo build -q --locked --release --target "$triple")
  cp "$crate/target/$triple/release/ondra-dictate" "$out"
  /usr/bin/codesign --force --sign "${CODE_SIGN_IDENTITY:--}" --entitlements "$here/dictate.entitlements" "$out"
  /usr/bin/codesign --verify --strict "$out"
  chmod 755 "$out"
  echo "ondra-dictate: built $out"
}

build ondra-simhelper simhelper.swift ""
build ondra-cuhost cuhost.swift cuhost.entitlements
build_dictate
build_browser
build_guard
build_remote
