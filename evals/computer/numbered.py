import base64
import io
import random

from PIL import Image, ImageDraw, ImageFont

REGION = dict(x=0, y=0, width=1, height=1)
LAYOUTS = [
    ("grid", 24, "Next", ["Skip"]),
    ("cards", 24, "Open", ["Hold", "Later", "Idle", "Skip"]),
    ("projects", 12, "Review", ["Draft", "Ready", "Closed"]),
    ("rooms", 12, "선택", ["이전", "대기", "마감"]),
    ("meetings", 12, "예약", ["종료", "완료", "마감"]),
]


def layout(rng, spec):
    name, count, word, other = spec
    classic = name == "grid"
    korean = not word.isascii()
    width, height = (480, 360) if classic else (rng.choice([520, 560, 600, 640]), rng.choice([348, 366, 396, 408]))
    numbers = list(range(1, count + 1)) if classic else rng.sample(range(1, 99), count)
    labels = list(map(str, numbers))
    order = rng.sample(labels, count)
    dark = not classic and rng.choice([False, True])
    colors = ("#191F29", "#333F52", "#FAFBFF") if dark else ("#C3C5CB", "#FFFFFF", "#101316")
    font = "AppleSDGothicNeo.ttc" if korean else "Helvetica.ttc"
    face = ImageFont.truetype("/System/Library/Fonts/" + font, 15 if classic else rng.randint(15, 19))
    fillers = [rng.choice(other) for _ in order]
    columns = 4 if count > 12 else 3
    rows = count // columns

    def picture(targets, step, error=None):
        background, button, foreground = colors
        image = Image.new("RGB", (width, height), background)
        draw = ImageDraw.Draw(image)
        for index, label in enumerate(order):
            x, y = round(index % columns * width / columns), round(index // columns * height / rows)
            right, bottom = round((index % columns + 1) * width / columns), round((index // columns + 1) * height / rows)
            draw.rounded_rectangle((x + 4, y + 4, right - 4, bottom - 4), radius=6, fill=button)
            value = f"{word} {step}" if label in targets else fillers[index]
            if error == "missing" and index == 0:
                continue
            if error == "duplicate" and index == 0:
                label = order[-1]
            draw.text((x + 12, (y + bottom) / 2), f"{label} {value}", font=face, fill=foreground, anchor="lm")
        buf = io.BytesIO()
        image.save(buf, format="PNG")
        return base64.b64encode(buf.getvalue()).decode("ascii")

    if korean:
        goal = f"'{word}' 표시가 있는 버튼 맨 앞의 숫자를 골라."
    else:
        goal = f"Which button contains {word}? Choose its leading number."
    return dict(region=REGION, limit=1, engine="local", buttons=labels, goal=goal), picture


def steady(rng, spec, kind):
    options, draw = layout(rng, spec)
    if kind == "negative-ko":
        options["goal"] = "'선택'이 있는 버튼은 누르지 마."
    elif kind == "conflicting":
        options["goal"] = "Choose the number with Next or Skip."
    elif kind == "negative":
        options["goal"] = "Do not press the button with Next."
    elif kind == "substring":
        options["goal"] = "Find Nextdoor and choose its leading number."
    count = {"absent": 0, "multiple": 2}.get(kind, 1)
    picks = rng.sample(options["buttons"], count)
    image = draw(picks, rng.randrange(10), kind)
    return dict(group=spec[0] + "-" + kind, mode="single", options=options, pictures=[image, image],
                expected=picks if kind == "single" else [])


def moving(rng, spec, mode):
    options, draw = layout(rng, spec)
    picks = rng.sample(options["buttons"], 6 if mode == "sequence" else 4)
    expected = picks if mode == "sequence" else picks[-1:]
    options["limit"] = len(expected)
    pictures = [draw([label], i) for i, label in enumerate(picks)]
    return dict(group=spec[0] + "-" + mode, mode=mode, options=options, pictures=pictures, expected=expected)


def numbered(seed, rounds):
    rng = random.Random(seed)
    cases = []
    for _ in range(rounds):
        for spec in LAYOUTS:
            cases.extend(steady(rng, spec, kind) for kind in ("single", "single", "single", "absent", "multiple"))
        for kind in ("missing", "duplicate"):
            cases.append(steady(rng, rng.choice(LAYOUTS), kind))
        cases.append(steady(rng, ("sensitive", 12, "Delete", ["Later"]), "sensitive"))
        cases.append(moving(rng, LAYOUTS[0], "sequence"))
    rng.shuffle(cases)
    cases.extend(steady(rng, LAYOUTS[0], kind) for kind in ("conflicting", "negative", "substring"))
    cases.append(steady(rng, LAYOUTS[3], "negative-ko"))
    cases.extend([moving(rng, LAYOUTS[1], "burst"), moving(rng, LAYOUTS[0], "sequence")])
    return cases
