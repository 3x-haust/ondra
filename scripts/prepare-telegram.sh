set -euo pipefail

source="$1"
dest="$2"
test ! -e "$dest" && test ! -L "$dest" || exit 1
root="$(cd "$(dirname "$0")" && pwd)"
"$source/python/bin/python3.13" -IB -m pip install --disable-pip-version-check --no-input --no-cache-dir --no-compile --no-deps --require-hashes --target "$dest" -r "$root/telegram-calls.txt"
