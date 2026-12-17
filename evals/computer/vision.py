import argparse
import base64
import hashlib
import io
import json
from pathlib import Path
import random
import shutil
import subprocess
import tempfile

from PIL import Image, ImageDraw, ImageFont

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
FONT = "/System/Library/Fonts/Helvetica.ttc"
KOREAN = "/System/Library/Fonts/AppleSDGothicNeo.ttc"
REGION = dict(x=0.125, y=0.125, width=0.75, height=0.75)
DIRECTIONS = ["left", "right", "up", "down"]
TABLES = {"files": ["Forecast", "Design", "Agenda", "Budget"], "rooms": ["Willow", "Cedar", "Hazel", "Ash"]}
GROUPS = {
    **{name + suffix: (choices, None) for name, choices in TABLES.items() for suffix in ("", "-none", "-multiple")},
    "word": (["Lime", "Pear", "Plum", "Apple"], "Choose the fruit requested by the title."),
    "appeared": (["Red", "Blue", "Green", "Yellow"], "Which color circle appeared in the last frame?"),
    "vanished": (["Red", "Blue", "Green", "Yellow"], "Which color circle disappeared in the last frame?"),
    "motion": (DIRECTIONS, None),
    "diagonal": (DIRECTIONS, None),
    "color": (["Red", "Green", "Blue", "Yellow"], "What color is the circle?"),
    "tab": (["Photos", "Notes", "Audio", "Inbox"], "Which tab is highlighted in blue?"),
    "shape": (["Circle", "Square", "Triangle"], "What shape is shown above the buttons?"),
    "korean": (["서울", "부산", "대전", "광주"], "맨 위에 표시된 도시 이름을 골라."),
    "direction": (DIRECTIONS, "In which direction is the red dot from the blue square?"),
    "meter": (["Low", "Normal", "High"], None),
    "number": (["Low", "Normal", "High"], "Choose Low below 30%, High above 70%, Normal otherwise."),
    "missing": (["Red", "Green", "Blue", "Yellow"], "What color is the circle?"),
    "ocr": (["Lime", "Pear", "Plum", "Apple"], None),
    "ocr-ko": (["서울", "부산", "대전", "광주"], None),
}


def compile_host(folder):
    source = (ROOT / "src-tauri/helpers/cuhost.swift").read_text()
    source += (ROOT / "src-tauri/helpers/window_frames.swift").read_text()
    fixture = (HERE / "vision.swift").read_text()
    for marker in ("struct FrameSlot {", "func liveCrop(", "struct GridDigits {", "func livePixels(", "struct RegionMarks {", "struct NumberedReading {", "enum LiveReading: Equatable {", "final class CueReader:"):
        start = source.index(marker)
        fixture += "\n" + source[start:source.index("\n}\n", start) + 3]
    assert all(x not in fixture for x in ("NSApplication", "CGEvent", "NSWindow", "SCStream", "AXUIElement", "NSWorkspace"))
    code = folder / "vision.swift"
    binary = folder / "vision"
    code.write_text(fixture)
    subprocess.run(["xcrun", "swiftc", "-O", "-target", "arm64-apple-macos14.0", str(code), "-o", str(binary)], check=True)
    return binary


def cues(group, labels):
    prefix = "Open " if group == "ocr" else "도시 "
    return [prefix + t for t in labels]


def panel(group, seed, index):
    rng = random.Random(seed)
    image = Image.new("RGB", (768, 480), "#f9fafc")
    draw = ImageDraw.Draw(image)

    def word(x, y, msg, n=21, color="#141b31", bold=False, anchor="lm"):
        font = ImageFont.truetype("/System/Library/Fonts/Helvetica.ttc", n, index=1 if bold else 0)
        draw.text((x, y), msg, fill=color, font=font, anchor=anchor)
    draw.rectangle((0, 0, 768, 51), fill="#24324b")
    word(22, 26, "Project files" if group == "files" else "Meeting rooms", 22, "white", True)
    word(650, 26, "View     ...", 17, "white")
    draw.rectangle((0, 52, 139, 480), fill="#e4e9f2")
    for k, title in enumerate(["Today", "All items", "Recent", "Favorites", "Archive"]):
        word(18, 92 + 42 * k, title, 17, "#485772")
    labels = TABLES[group]
    word(212, 94, "Name" if group == "files" else "Room", 16, "#425064")
    word(476, 94, "Modified" if group == "files" else "Status", 16, "#425064")
    word(641, 94, "Owner" if group == "files" else "Capacity", 16, "#425064")
    order = [0, 1, 2, 3]
    rng.shuffle(order)
    for k, j in enumerate(order):
        cy = 149 + 69 * k
        selected = group == "files" and (j == index or (index == 5 and j % 2 == 0))
        if selected:
            draw.rounded_rectangle((156, cy - 29, 748, cy + 30), 7, fill="#2159d2")
        else:
            draw.line((163, cy + 34, 743, cy + 34), fill="#d7dce6")
        draw.rounded_rectangle((175, cy - 11, 194, cy + 11), 4, fill="#f7bf52" if group == "files" else "#bac8e2")
        fg = "white" if selected else "#253452"
        word(213, cy, labels[j], rng.randint(21, 24), fg)
        if group == "files":
            word(474, cy, f"Jun {rng.randrange(1, 29)}", 17, fg)
            word(637, cy, ["Kit", "May", "Jay", "Lee"][k], 17, fg)
        else:
            draw.ellipse((465, cy - 8, 481, cy + 8), fill="#09955e" if j == index or (index == 5 and j % 2 == 0) else "#ec5342")
            word(490, cy, "Free" if j == index or (index == 5 and j % 2 == 0) else "Busy", 19, fg)
            word(644, cy, str(rng.choice([4, 6, 8, 10])), 18, fg)
    word(172, 445, "4 total", 15, "#536179")
    return image


def picture(group, index, seed, tick, position=None, readings=None):
    rng = random.Random(seed)
    labels, _ = GROUPS[group]
    dark = seed % 3 == 2
    bg = "#192333" if dark else "#eef2f7"
    fg = "#f6f8fa" if dark else "#172235"
    image = Image.new("RGB", (1024, 640), "#bfc6cc")
    outside = ImageDraw.Draw(image)
    outside.rectangle((0, 0, 1024, 62), fill="#132d41")
    outside.rectangle((8, 15, 85 + (tick * 37) % 899, 42), fill="#14c172")
    stage = Image.new("RGB", (768, 480), bg)
    draw = ImageDraw.Draw(stage)
    font = KOREAN if group in ("korean", "ocr-ko") else FONT
    big = ImageFont.truetype(font, rng.randint(52, 60))
    small = ImageFont.truetype(font, 32)
    x = rng.randint(197, 570)
    y = rng.randint(131, 176)
    if readings:
        for row, line in enumerate(readings):
            draw.text((384, y - 44 + 100 * row), line, fill=fg, font=big, anchor="mm")
    elif group in ("word", "korean", "ocr", "ocr-ko", "tab"):
        if group == "tab":
            title = "My Library"
        elif group.startswith("ocr"):
            title = cues(group, labels)[index]
        else:
            title = ("Choose " if group == "word" else "") + labels[index]
        draw.text((384, y), title, fill=fg, font=big, anchor="mm")
    elif group in ("appeared", "vanished"):
        positions = [116, 295, 474, 653]
        rng.shuffle(positions)
        center = rng.randint(129, 348)
        size = rng.randint(46, 73)
        for j, color in enumerate(["#ee1b34", "#164be6", "#1aa247", "#f9d11a"]):
            if j == index and tick == int(group == "vanished"):
                continue
            cx = positions[j]
            draw.ellipse((cx-size, center-size, cx+size, center+size), fill=color)
    elif group in ("motion", "diagonal"):
        dx, dy = [(-1, 0), (1, 0), (0, -1), (0, 1)][index]
        if group == "diagonal":
            dx, dy = (1 if index % 2 else -1), (1 if index > 1 else -1)
        distance = rng.randint(67, 153)
        cx = 384 - dx * distance * (1 - tick)
        cy = 240 - dy * distance * (1 - tick)
        if position is not None:
            cx, cy = position
        bounds = cx-47, cy-47, cx+47, cy+47
        if seed % 2:
            draw.ellipse(bounds, fill="#ef7622")
        else:
            draw.rectangle(bounds, fill="#1874ed")
    elif group == "color":
        draw.ellipse((x-76, y-76, x+76, y+76), fill=["#dc1627", "#16b044", "#1858f0", "#ffde00"][index])
    elif group == "missing":
        draw.text((384, y), "Waiting", fill=fg, font=big, anchor="mm")
    elif group == "shape":
        color = rng.choice(["#1f75fc", "#fd5621", "#28b665"])
        if index == 0:
            draw.ellipse((x-83, y-83, x+83, y+83), fill=color)
        elif index == 1:
            draw.rectangle((x-84, y-84, x+84, y+84), fill=color)
        else:
            draw.polygon(((x, y-92), (x-96, y+80), (x+96, y+80)), fill=color)
    elif group == "direction":
        draw.rectangle((352, 208, 416, 272), fill="#085bfa")
        x, y = [(111, 240), (661, 240), (384, 71), (384, 409)][index]
        draw.ellipse((x-37, y-37, x+37, y+37), fill="#ee2724")
    elif group in ("number", "meter"):
        lo, hi = [(3, 29), (30, 70), (71, 98)][index]
        value = rng.randint(lo, hi)
        draw.text((384, 105), str(value) + "%", font=big, fill=fg, anchor="mm")
        draw.rounded_rectangle((84, 191, 684, 209), 6, fill="#9faab8")
        draw.rounded_rectangle((84, 191, 84 + 6*value, 209), 6, fill="#2284ff")
    if group.split("-")[0] not in TABLES and group not in ("direction", "appeared", "vanished", "motion", "diagonal"):
        space = 744 / len(labels)
        for j, title in enumerate(labels):
            cx = 12 + (j + 0.5) * space
            hot = group == "tab" and j == index
            draw.rounded_rectangle((cx-space/2+5, 317, cx+space/2-5, 401), 13, fill="#156df0" if hot else "#ffffff")
            draw.text((cx, 359), title, font=small, fill="#ffffff" if hot else "#172235", anchor="mm")
    if group.split("-")[0] in TABLES:
        selected = 4 if group.endswith("-none") else 5 if group.endswith("-multiple") else index
        stage = panel(group.split("-")[0], seed, selected)
    image.paste(stage, (128, 80))
    output = io.BytesIO()
    image.save(output, format="PNG", compress_level=1)
    return base64.b64encode(output.getvalue()).decode()


def fixture(group, ids, seed, mode="single", readings=None):
    labels, goal = GROUPS[group]
    options = dict(region=REGION, limit=len(ids) if mode == "sequence" else 1)
    if goal:
        options.update(goal=goal, engine="local")
    elif group in ("motion", "diagonal"):
        options.update(motion="follow", engine="local")
    elif group.startswith("files"):
        options.update(row={"highlight": "blue"})
    elif group.startswith("rooms"):
        options.update(row={"match": "Free", "others": ["Busy"]})
    elif group == "meter":
        options.update(meter={"cuts": [30, 71], "unit": "%"})
    else:
        options.update(cues=cues(group, labels))
    if group in ("appeared", "vanished"):
        options.update(compare=True)
    if labels == DIRECTIONS:
        options.update(arrows=True)
    else:
        options.update(buttons=labels)
    if readings:
        pictures = [picture(group, ids[0], seed, i, readings=readings) for i in range(2)]
        suffix = "-multiple" if len(readings) > 1 else "-none"
        return dict(group=group + suffix, mode=mode, options=options, pictures=pictures, expected=[])
    pictures = [picture(group, n, seed + i, i) for i, n in enumerate(ids)]
    if mode == "single":
        pictures.append(picture(group, ids[0], seed, 1))
    if options.get("compare") or options.get("motion"):
        mode = "paired"
    return dict(group=group, mode=mode, options=options, pictures=pictures,
                expected=[] if group in ("missing", "diagonal") or group.endswith(("-none", "-multiple")) else [labels[n] for n in (ids if mode == "sequence" else ids[-1:])])


def tracking(seed, fps, opposite):
    rng = random.Random(seed)
    options = dict(region=REGION, limit=6, arrows=True, engine="local", motion="opposite" if opposite else "follow")
    positions = [(384, 240)]
    truth = [None]
    for _ in range(26):
        x, y = positions[-1]
        step = rng.randint(30, 49)
        moves = [(x - step, y), (x + step, y), (x, y - step), (x, y + step)]
        direction = rng.choice([i for i, (a, b) in enumerate(moves) if 92 < a < 676 and 78 < b < 402])
        positions.append(moves[direction])
        truth.append(DIRECTIONS[direction ^ int(opposite)])
    reverse = [DIRECTIONS[DIRECTIONS.index(value) ^ 1] for value in reversed(truth[1:])]
    truth = [reverse[-1], *truth[1:], *reverse[:-1]]
    pictures = [picture("motion", 0, seed, i, point) for i, point in enumerate(positions)]
    return dict(group="track-" + str(fps), mode="track", fps=fps, truth=truth, options=options, pictures=pictures)


def fixed_grid(binary, seed):
    state = seed
    expected = []
    while len(expected) < 6:
        state = (state * 6364136223846793005 + 1) % 2**64
        label = str((state >> 32) % 24 + 1)
        if not expected or expected[-1] != label:
            expected.append(label)
    pictures = subprocess.check_output([str(binary), "--fixed-grid", *expected], text=True).splitlines()
    options = dict(region=dict(x=0, y=0, width=1, height=1), engine="local", buttons=list(map(str, range(1, 25))),
                   goal="Which button contains Next? Choose its leading number.")
    cases = []
    for i, (image, label) in enumerate(zip(pictures, expected, strict=True)):
        digest = hashlib.sha256(base64.b64decode(image)).hexdigest()
        cases.append(dict(mode="single", group="fixed-" + str(i), digest=digest, options=options,
                          pictures=[image, image], expected=[label]))
    cases.extend([fixture("color", [0, 1, 2, 3], seed, "burst"),
                  dict(group="fixed-series", mode="sequence", options=dict(options, limit=len(expected)), pictures=pictures, expected=expected)])
    return cases


def matrices(seed, rounds):
    rng = random.Random(seed)
    cases = []
    for _ in range(rounds):
        for n in (3, 4, 4, 4, 5, 6):
            values = [0] * (n * n // 2) + rng.choices([2, 4, 8, 16, 32, 64], k=n * n - n * n // 2)
            rng.shuffle(values)
            faces = ["Helvetica", "HelveticaNeue-Bold", "Arial-BoldMT", "Verdana-Bold", "Menlo", "AvenirNext-DemiBold"]
            scene = dict(side=rng.randint(370, 580), values=values, seed=rng.randrange(1000000), typeface=rng.choice(faces), dark=rng.choice([True, False]))
            opts = dict(tiles=n, region=dict(x=0, y=0, width=1, height=1), arrows=True, limit=8, engine="local")
            cases.append(dict(mode="matrix", group="tiles-" + str(n), matrix=scene, options=opts, count=8))
        base = cases[-3]
        for name, count, changes in [
            ("unexpected", 1, {"disrupt": True}),
            ("invalid", 0, {"values": [7] + base["matrix"]["values"][1:]}),
            ("blocked", 0, {"values": [2, 4, 2, 4, 4, 2, 4, 2] * 2}),
            ("empty", 0, {"values": [0] * 16}),
        ]:
            cases.append(dict(base, group="tiles-" + name, count=count, matrix=dict(base["matrix"], **changes)))
    cases.insert(-1, fixture("color", [0, 1, 2, 3], seed, "burst"))
    cases[-1], cases[2] = cases[2], cases[-1]
    return cases


def standard(args):
    rng = random.Random(args.seed)
    cases = []
    for i in range(args.rounds):
        for group in args.groups:
            indices = list(range(len(GROUPS[group][0])))
            rng.shuffle(indices)
            for index in indices:
                cases.append(fixture(group, [index], rng.randrange(1000000)))
    rng.shuffle(cases)
    for i in range(args.tracking):
        for fps in (30, 60):
            cases.append(tracking(rng.randrange(1000000), fps, bool(i % 2)))
    for group, absent, pair in [
        ("ocr", "Open Peach", ["Open Pear", "Open Lime"]),
        ("ocr-ko", "도시 인천", ["도시 서울", "도시 부산"]),
        ("meter", "48 px", ["18%", "82%"]),
    ]:
        if group in args.groups:
            for _ in range(args.rounds):
                for readings in ([absent], pair):
                    cases.append(fixture(group, [0], rng.randrange(1000000), readings=readings))
    cases.extend([fixture("color", [0, 1, 2, 3], args.seed, "burst"),
                  fixture("tab", [2, 0, 1, 3, 1, 0], args.seed, "sequence")])
    return cases


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--rounds", type=int, default=2)
    parser.add_argument("--seed", type=int, default=128)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--fixed-grid", action="store_true")
    mode.add_argument("--native-grid", action="store_true")
    mode.add_argument("--native-rules", action="store_true")
    mode.add_argument("--tiles", action="store_true")
    mode.add_argument("--long-tiles", action="store_true")
    mode.add_argument("--numbered", action="store_true")
    parser.add_argument("--compare", action="store_true")
    parser.add_argument("--tool", action="store_true")
    parser.add_argument("--tracking", type=int, default=0)
    parser.add_argument("--groups", nargs="+", choices=GROUPS, default=list(GROUPS))
    args = parser.parse_args()
    if args.native_grid:
        with tempfile.TemporaryDirectory() as directory:
            binary = compile_host(Path(directory))
            subprocess.run([str(binary), "--native-grid"], check=True)
        return
    if args.rounds < 1:
        parser.error("At least one round is required")
    if args.native_rules:
        args.groups = ["motion", "diagonal"]
        cases = [case for case in standard(args) + matrices(args.seed, args.rounds)
                 if "motion" in case["options"] or "tiles" in case["options"]]
        for case in cases:
            case["options"].pop("engine", None)
    elif args.fixed_grid:
        if args.compare or args.tracking or args.groups != list(GROUPS):
            parser.error("--fixed-grid requires a standalone run")
    elif args.long_tiles:
        if args.compare or args.tracking or args.groups != list(GROUPS):
            parser.error("--long-tiles requires a standalone run")
        values = [2, 0, 0, 0, 0, 0, 2] + [0] * 9
        scene = dict(side=464, seed=args.seed, typeface="HelveticaNeue-Bold", dark=True, values=values)
        opts = dict(tiles=4, region=dict(x=0, y=0, width=1, height=1), arrows=True, limit=8, engine="local")
        cases = [fixture("color", [0, 1, 2, 3], args.seed, "burst"),
                 dict(mode="matrix", group="series", series=True, matrix=scene, options=opts, count=8)]
    elif args.tiles:
        if args.compare or args.tracking or args.groups != list(GROUPS):
            parser.error("--tiles requires a standalone run")
        cases = matrices(args.seed, args.rounds)
    elif args.numbered:
        import runpy
        if args.compare or args.tracking or args.groups != list(GROUPS):
            parser.error("--numbered requires a standalone run")
        cases = runpy.run_path(str(HERE / "numbered.py"))["numbered"](args.seed, args.rounds)
    else:
        cases = standard(args)
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        binary = compile_host(folder)
        if args.fixed_grid:
            cases = fixed_grid(binary, args.seed)
        node = subprocess.check_output([shutil.which("node"), "-p", "process.execPath"], text=True).strip()
        env = {"PATH": "/usr/bin:/bin", "HOME": tmp, "TMPDIR": tmp, "APP_WORKER_ID": "in-memory", "APP_ARTIFACTS_DIR": str(folder.resolve()), "NODE_NO_WARNINGS": "1"}
        subprocess.run([node, "--experimental-transform-types", str(HERE / "vision.mjs"),
                        str(binary), "rules" if args.native_rules else "compare" if args.compare else "png", *(["--tool"] if args.tool else [])], input=json.dumps(cases), cwd=ROOT,
                       text=True, check=True, timeout=600, env=env)


if __name__ == "__main__":
    main()
