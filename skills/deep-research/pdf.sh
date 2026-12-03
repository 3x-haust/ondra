#!/bin/sh
# Print an HTML report to PDF with Ondra's built-in Chrome (or a headless Chrome).
#   pdf.sh <report.html> [out.pdf]   → prints the PDF path
set -e
[ -f "$1" ] || { echo "usage: pdf.sh <report.html> [out.pdf]" >&2; exit 2; }
in="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
out="${2:-${in%.*}.pdf}"
url="file://$(printf '%s' "$in" | sed -e 's/%/%25/g' -e 's/ /%20/g' -e 's/#/%23/g')"
rm -f "$out"
if [ -z "${ONDRA_BROWSER_EXECUTABLE_PATH:-}" ] && [ -n "${ONDRA_BROWSER_CDP:-}" ] && command -v ondra-browser >/dev/null 2>&1; then
  s="pdf-$$"
  ONDRA_BROWSER_SESSION="$s" ondra-browser open "$url" --wait-until load >/dev/null 2>&1 \
    && sleep 1 && ONDRA_BROWSER_SESSION="$s" ondra-browser pdf "$out" >/dev/null 2>&1 || true
  ONDRA_BROWSER_SESSION="$s" ondra-browser tab close >/dev/null 2>&1 || true
  ONDRA_BROWSER_SESSION="$s" ondra-browser close >/dev/null 2>&1 || true
else
  chrome="${ONDRA_BROWSER_EXECUTABLE_PATH:-}"
  [ -x "$chrome" ] || chrome="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
  [ -x "$chrome" ] || { echo "no Chrome found (ONDRA_BROWSER_EXECUTABLE_PATH is empty)" >&2; exit 1; }
  "$chrome" --headless --disable-gpu --no-pdf-header-footer --virtual-time-budget=3000 --print-to-pdf="$out" "$url" >/dev/null 2>&1 || true
fi
[ -s "$out" ] || { echo "PDF was not written: $out" >&2; exit 1; }
echo "$out"
