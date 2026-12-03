#!/bin/sh
space=""
case "$1" in --work) space=work; shift;; --home) space=home; shift;; esac
[ -n "$*" ] || { echo "usage: throw.sh [--work|--home] \"thought\"" >&2; exit 1; }
dir="$HOME/Library/Application Support/dev.3xhaust.ondra/inbox"
mkdir -p "$dir"
tmp="$dir/.$$.tmp"
{ [ -n "$space" ] && echo "space: $space"; printf '%s\n' "$*"; } > "$tmp"
mv "$tmp" "$dir/$(date +%s)-$$.txt"
