from pathlib import Path
import argparse
import subprocess
import tempfile


def definition(source, marker):
    start = source.index(marker)
    return source[start:source.index("\n}\n", start) + 3]


parser = argparse.ArgumentParser()
parser.add_argument("--live", action="store_true")
args = parser.parse_args()
here = Path(__file__).resolve().parent
source = (here.parents[1] / "src-tauri/helpers/cuhost.swift").read_text()
source += (here.parents[1] / "src-tauri/helpers/window_frames.swift").read_text()
with tempfile.TemporaryDirectory() as folder:
    fixture = Path(folder) / "frames.swift"
    binary = Path(folder) / "frames"
    fixture.write_text(here.joinpath("frames.swift").read_text() + "\n" + "".join(
        definition(source, marker) for marker in (
            "func nearlySame(", "struct PixelTiles {", "struct WindowImage {", "func windowPNG(", "struct GridDigits {", "func livePixels(", "struct FrameSlot {", "final class WindowFeed:", "func cgWindowBounds(", "func cgWindowID(", "func feedImage("
        )
    ))
    subprocess.run(["xcrun", "swiftc", "-target", "arm64-apple-macos14.0", str(fixture), "-o", str(binary)], check=True)
    for _ in range(3):
        subprocess.run([str(binary)] + (["--live"] if args.live else []), check=True, timeout=8)
