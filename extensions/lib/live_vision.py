import base64
import hashlib
import io
import json
import math
import os
import pathlib
import re
import string
import sys
import time
import unicodedata

os.environ.update(HF_HUB_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1", TOKENIZERS_PARALLELISM="false")

import numpy as np
from PIL import Image


def decode(encoded, limit=512):
    data = base64.b64decode(encoded, validate=True)
    if data.startswith(b"RGBX"):
        width, height = data[4] * 32, data[5] * 32
        if not 32 <= width <= 512 or not 32 <= height <= 512 or len(data) != 6 + width * height * 4:
            raise ValueError("Bad frame dimensions")
        return Image.frombytes("RGB", (width, height), data[6:], "raw", "RGBX")
    with Image.open(io.BytesIO(data), formats=["PNG"]) as frame:
        if frame.width > limit or frame.height > limit:
            raise ValueError("Image too large")
        return frame.convert("RGB")


def changed_area(before, after):
    a, b = np.asarray(before, dtype=np.int16), np.asarray(after, dtype=np.int16)
    y, x = np.where(np.max(np.abs(a - b), axis=2) > 24)
    if x.size < 20:
        return None
    w, h = before.size
    left, top, right, bottom = int(x.min()), int(y.min()), int(x.max()) + 1, int(y.max()) + 1
    margin = max(12, round((right - left + bottom - top) / 8))
    box = max(0, left - margin), max(0, top - margin), min(w, right + margin), min(h, bottom + margin)
    cw, ch = box[2] - box[0], box[3] - box[1]
    if cw * ch > w * h * 0.7 or x.size * 10 < cw * ch or not 0.4 < cw / ch < 2.5:
        return before, after
    scale = math.sqrt(cw / ch)
    grid = 32 * round(5 * scale), 32 * round(5 / scale)
    return tuple(frame.crop(box).resize(grid, Image.Resampling.BICUBIC) for frame in (before, after))


def movement(before, after, direction):
    a = np.asarray(before, dtype=np.float32)
    b = np.asarray(after, dtype=np.float32)
    h, w, _ = a.shape
    if a.shape != b.shape or min(w, h) < 32 or direction not in ("follow", "opposite"):
        return 0
    fa = np.fft.rfft2(a, axes=(0, 1))
    fb = np.fft.rfft2(b, axes=(0, 1))
    cross = np.sum(fb * np.conj(fa), axis=2)
    cross[0, 0] = 0
    phase = cross / np.maximum(np.abs(cross), 1e-6)
    scores = np.fft.irfft2(phase, s=(h, w))
    y, x = np.unravel_index(np.argmax(scores), scores.shape)
    peak = scores[y, x]
    dy = int((y + h // 2) % h - h // 2)
    dx = int((x + w // 2) % w - w // 2)
    if peak < 0.25 or abs(dx) > w * 0.42 or abs(dy) > h * 0.42:
        return 0
    if max(abs(dx), abs(dy)) < max(3, 1.8 * min(abs(dx), abs(dy))):
        return 0
    scores[np.ix_((y + np.arange(-2, 3)) % h, (x + np.arange(-2, 3)) % w)] = 0
    if np.max(scores) > peak * 0.58:
        return 0
    changed = np.max(np.abs(a - b), axis=2) > 24
    count = np.count_nonzero(changed)
    if count < max(20, h * w * 0.002):
        return 0
    source = np.s_[max(0, -dy):h - max(0, dy), max(0, -dx):w - max(0, dx)]
    target = np.s_[max(0, dy):h - max(0, -dy), max(0, dx):w - max(0, -dx)]
    moved = changed[source] | changed[target]
    if np.count_nonzero(moved) < count * 0.6:
        return 0
    residual = np.max(np.abs(a[source] - b[target]), axis=2)
    if np.mean(residual[moved] > 32) > 0.23:
        return 0
    sign = 1 if direction == "follow" else -1
    return (1 if dx * sign < 0 else 2) if abs(dx) > abs(dy) else (3 if dy * sign < 0 else 4)


class TextReader:
    def __init__(self, root, detect=True):
        import cv2
        cv2.setNumThreads(4)
        self.cv = cv2
        self.root = root
        self.detector = cv2.dnn.readNetFromONNX(str(root / "det.onnx")) if detect else None
        self.recognizers = {}
        self.previous = {}

    def detect(self, image, padding):
        cv = self.cv
        h, w = image.shape[:2]
        scale = min(1.35, 720 / max(w, h))
        width, height = [max(64, round(x * scale / 32) * 32) for x in (w, h)]
        pixels = cv.resize(image, (width, height)).astype(np.float32)
        pixels = (pixels / 255 - np.array([.485, .456, .406], dtype=np.float32)) / np.array([.229, .224, .225], dtype=np.float32)
        self.detector.setInput(pixels.transpose(2, 0, 1)[None])
        heat = self.detector.forward()[0, 0]
        contours = cv.findContours((heat > .3).astype(np.uint8), cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE)[0]
        boxes = []
        for contour in contours:
            x, y, a, b = cv.boundingRect(contour)
            if min(a, b) < 4 or heat[y:y + b, x:x + a].mean() < .45:
                continue
            pad = min(a, b) * padding
            left, top = max(0, round((x - pad) * w / width)), max(0, round((y - pad) * h / height))
            right, bottom = min(w, round((x + a + pad) * w / width)), min(h, round((y + b + pad) * h / height))
            if right > left and bottom > top:
                boxes.append((left, top, right, bottom))
            if len(boxes) > 48:
                return []
        return sorted(boxes, key=lambda b: (b[1], b[0]))

    def recognize(self, tiles, lang):
        if lang not in self.recognizers:
            import yaml
            config = yaml.safe_load((self.root / (lang + ".yml")).read_text())
            chars = [""] + config["PostProcess"]["character_dict"] + [" "]
            model = self.cv.dnn.readNetFromONNX(str(self.root / (lang + ".onnx")))
            self.recognizers[lang] = model, chars
        model, chars = self.recognizers[lang]
        model.setInput(tiles.transpose(0, 3, 1, 2))
        logits = model.forward()
        if logits.shape[2] != len(chars) or logits.shape[0] != len(tiles):
            raise ValueError("Unexpected character dictionary")
        for row in logits:
            ids = row.argmax(1)
            keep = (ids != 0) & (ids != np.roll(ids, 1))
            keep[0] = ids[0] != 0
            selected = ids[keep]
            text = "".join(chars[index] for index in selected)
            scores = row[np.flatnonzero(keep), selected]
            if len(text) != len(scores) or not np.isfinite(scores).all():
                yield "", 0
                continue
            meaningful = text.rstrip(" 0123456789") or text
            evidence = [float(p) for ch, p in zip(meaningful, scores) if not ch.isspace()]
            confidence = sum(evidence) / len(evidence) if evidence else 0
            digits = [float(p) for ch, p in zip(meaningful, scores) if ch.isdigit()]
            yield text.strip(), min(confidence, min(digits, default=1))

    def divided(self, tile):
        cv = self.cv
        gray = cv.cvtColor(tile, cv.COLOR_BGR2GRAY)
        _, mono = cv.threshold(gray, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU)
        foreground = mono != np.median(mono)
        rows, columns = foreground.nonzero()
        if not len(rows):
            return None
        height = int(np.ptp(rows)) + 1
        filled = np.unique(columns)
        for i in np.flatnonzero(np.diff(filled) >= max(3, round(.25 * height))):
            cut = (int(filled[i]) + int(filled[i + 1]) + 1) // 2
            if .26 <= (cut - filled[0]) / height <= 2.6:
                return tile[:, :cut], tile[:, cut:]
        return None

    def reread(self, tile, lang):
        parts = self.divided(tile)
        if not parts:
            return None
        values = []
        for patch, language in zip(parts, ("en", lang)):
            width = max(1, min(384, round(48 * patch.shape[1] / patch.shape[0])))
            batch = np.zeros((1, 48, max(64, 32 * math.ceil(width / 32)), 3), dtype=np.float32)
            batch[0, :, :width] = self.cv.resize(patch, (width, 48)).astype(np.float32) / 127.5 - 1
            values.append(next(self.recognize(batch, language)))
        (number, first), (caption, second) = values
        if not re.fullmatch("[0-9]{1,4}", number) or (not caption.isascii() and lang != "korean"):
            return None
        if not caption or not caption[0].isalpha() or min(first, second) < .92:
            return None
        return number + " " + caption, min(first, second)

    def read(self, image, lang, labels):
        count = len(labels)
        pixels = np.ascontiguousarray(np.asarray(image)[:, :, ::-1])
        boxes = self.detect(pixels, .37 if lang == "korean" else .62)
        if not count <= len(boxes) <= count * 2:
            return []
        widths = [max(1, min(384, round(48 * (r - x) / (b - y)))) for x, y, r, b in boxes]
        target = 32 * math.ceil(max(max(widths), 64) / 32)
        batch = np.zeros((len(boxes), 48, target, 3), dtype=np.uint8)
        keys = []
        for i, ((x, y, r, b), width) in enumerate(zip(boxes, widths)):
            batch[i, :, :width] = self.cv.resize(pixels[y:b, x:r], (width, 48))
            keys.append((lang, width, hashlib.blake2b(batch[i], digest_size=16).digest()))
        missing = [i for i, key in enumerate(keys) if key not in self.previous]
        if missing:
            tiles = batch[missing].astype(np.float32) / 127.5 - 1
            for i, j in enumerate(missing):
                tiles[i, :, widths[j]:] = 0
            self.previous.update(zip((keys[j] for j in missing), self.recognize(tiles, lang)))
        self.previous = {key: self.previous[key] for key in keys}
        ids = [re.match("[0-9]+", self.previous[key][0]) for key in keys]
        numbers = [match[0] if match else None for match in ids]
        for number, key, (x, y, r, b) in zip(numbers, keys, boxes):
            text, score = self.previous[key]
            if not text or (number in labels and numbers.count(number) == 1 and score >= .92):
                continue
            verified = self.reread(pixels[y:b, x:r], lang)
            if not verified:
                continue
            new_number = verified[0].split(" ", 1)[0]
            if number in labels and numbers.count(number) == 1 and new_number != number:
                return []
            self.previous[key] = verified
        return [self.previous[key] for key in keys]


def requested_caption(goal, captions):
    request = " ".join(unicodedata.normalize("NFKC", goal).casefold().split())
    if re.search(r"\b(?:not|never|except|avoid|exclude|don['’]t)\b|말고|제외|금지|지\s*(?:마|말)|아닌|않[는은고아]", request):
        return None
    matches = []
    for caption in captions:
        suffix = r"(?:을|를|이|가|인|으로|로)?" if re.search("[가-힣]", caption) else ""
        if re.search(r"(?<!\w)" + re.escape(caption) + suffix + r"(?!\w)", request):
            matches.append(caption)
    return matches[0] if len(matches) == 1 else None


def numbered_captions(lines, labels):
    groups = {}
    seen = set()
    for text, confidence in lines:
        if not text:
            continue
        line = " ".join(unicodedata.normalize("NFKC", text).split())
        match = re.fullmatch(r"([0-9]{1,4})\s*([^\W\d_]+(?: [^\W\d_]+)*)\s*[0-9]*", line)
        if not match or match[1] not in labels or match[1] in seen:
            return {}
        seen.add(match[1])
        groups.setdefault(match[2].casefold(), []).append((match[1], confidence))
    return groups if seen == set(labels) else {}


def slide(board, direction):
    size = len(board)
    columns = direction >= 2
    reverse = direction % 2
    moved = []
    gain = 0
    for line in zip(*board) if columns else board:
        values = [v for v in (line[::-1] if reverse else line) if v]
        merged = []
        i = 0
        while i < len(values):
            value = values[i]
            if i + 1 < len(values) and values[i + 1] == value:
                value *= 2
                gain += value
                i += 1
            merged.append(value)
            i += 1
        merged.extend([0] * (size - len(merged)))
        moved.append(tuple(merged[::-1] if reverse else merged))
    return (tuple(zip(*moved)) if columns else tuple(moved)), gain


def board_value(board):
    ranks = [[v.bit_length() - 1 if v else 0 for v in row] for row in board]
    best = max(map(max, ranks))
    corner = max(ranks[i][j] for i in (0, -1) for j in (0, -1))
    score = 14 * sum(row.count(0) for row in ranks) + 3 * (corner - best) * best
    for line in [*ranks, *zip(*ranks)]:
        up, down = 0, 0
        for a, b in zip(line, line[1:]):
            up += max(0, a - b)
            down += max(0, b - a)
            if a and b:
                score += 3 if a == b else -abs(a - b)
        score -= 2 * min(up, down)
    return score


def best_slide(board):
    candidates = []
    for direction in range(4):
        moved, gain = slide(board, direction)
        if moved == board:
            continue
        value = board_value(moved) + 1.5 * gain.bit_length()
        future = []
        for i, row in enumerate(moved):
            for j, cell in enumerate(row):
                if cell:
                    continue
                added = row[:j] + (2,) + row[j + 1:]
                child = moved[:i] + (added,) + moved[i + 1:]
                followups = [board_value(next_board) + reward.bit_length() for next_board, reward in
                             (slide(child, action) for action in range(4)) if next_board != child]
                future.append(max(followups, default=-500))
        if future:
            value += .8 * sum(future) / len(future)
        candidates.append((value, -direction, moved))
    if not candidates:
        return 0, None
    _, action, target = max(candidates)
    return 1 - action, target


def follows(expected, board):
    if not expected or len(expected) != len(board):
        return False
    changes = [(a, b) for line, row in zip(expected, board) for a, b in zip(line, row) if a != b]
    return len(changes) == 1 and changes[0] in ((0, 2), (0, 4))


class TileSelector:
    def __init__(self, root):
        self.root = root
        self.reader = None
        self.clear()

    def clear(self):
        self.previous = {}
        self.pending = self.expected = None

    def commit(self, frame):
        if not self.pending or self.pending[0] != frame:
            raise ValueError("Unexpected tile action")
        self.expected = self.pending[1]
        self.pending = None

    def warm(self):
        if self.reader is None:
            self.reader = TextReader(self.root, detect=False)
            next(self.reader.recognize(np.zeros((1, 48, 64, 3), dtype=np.float32), "en"))

    def glyph(self, cell):
        delta = np.abs(cell.astype(np.float32) - np.median(cell))
        peak = delta.max()
        if peak < 15:
            return 0
        if peak < 55:
            return None
        y, x = np.where(delta > peak * .33)
        left, top, right, bottom = x.min(), y.min(), x.max() + 1, y.max() + 1
        h, w = cell.shape
        if min(left, top, w - right, h - bottom) < 1 or bottom - top < h * .165:
            return None
        if abs(left + right - w) > .28 * w or abs(top + bottom - h) > .32 * h:
            return None
        return np.uint8(255 - np.minimum(255, 255 * delta[top:bottom, left:right] / peak))

    def digits(self, items, padding):
        scaled = []
        for item in items:
            margin = max(1, round(padding * item.shape[0]))
            tile = np.pad(item, margin, constant_values=255)
            w = max(1, min(256, round(tile.shape[1] / tile.shape[0] * 48)))
            scaled.append(self.reader.cv.resize(tile, (w, 48)))
        width = max(64, 32 * math.ceil(max(t.shape[1] for t in scaled) / 32))
        batch = np.zeros((len(scaled), 48, width, 3), dtype=np.float32)
        for i, tile in enumerate(scaled):
            batch[i, :, :tile.shape[1]] = tile[:, :, None].astype(np.float32) / 127.5 - 1
        return self.reader.recognize(batch, "en")

    def read(self, image, size):
        w, h = image.size
        if type(size) is not int or not 3 <= size <= 6 or min(w, h) < size * 32 or abs(w - h) > max(w, h) * .035:
            return None
        self.warm()
        gray = np.asarray(image.convert("L"))
        keys, pending = [], {}
        for i in range(size):
            for j in range(size):
                patch = gray[round((i + .095) * h / size):round((i + .905) * h / size),
                             round((j + .095) * w / size):round((j + .905) * w / size)]
                item = self.glyph(patch)
                if item is None:
                    return None
                if isinstance(item, int):
                    keys.append(None)
                    continue
                key = (item.shape, hashlib.blake2b(item, digest_size=16).digest())
                keys.append(key)
                if key not in self.previous:
                    pending[key] = item
        readings = {k: self.previous[k] for k in keys if k in self.previous}
        for padding in (.39, .18, .5):
            if not pending:
                break
            batch = list(pending)
            for key, (text, score) in zip(batch, self.digits([pending[k] for k in batch], padding)):
                if score < .92:
                    continue
                if not re.fullmatch(r"[1-9][0-9]{0,5}", text):
                    return None
                value = int(text)
                if value < 2 or value & (value - 1):
                    return None
                readings[key] = value, score
                del pending[key]
        if pending or keys.count(None) > len(keys) - 2:
            return None
        self.previous = readings
        values = [readings[key][0] if key else 0 for key in keys]
        board = tuple(tuple(values[i:i + size]) for i in range(0, len(keys), size))
        return board, min(score for _, score in readings.values())

    def predict(self, image, size, frame):
        result = self.read(image, size)
        self.pending = None
        if not result:
            return 0, 0
        board, score = result
        if self.expected and not follows(self.expected, board):
            return 0, 0
        choice, moved = best_slide(board)
        if not choice:
            return 0, 0
        self.pending = frame, moved
        return choice, score


class Selector:
    def __init__(self, path):
        import mlx.core as mx
        from mlx_vlm.utils import load_model
        from tokenizers import Tokenizer
        self.root = path.parent
        self.reader = None
        self.mx = mx
        self.model = load_model(path, trust_remote_code=False)
        self.tokenizer = Tokenizer.from_file(str(path / "tokenizer.json"))
        self.letters = [self.tokenizer.encode(c).ids[0] for c in string.ascii_uppercase]
        self.last = None
        self.ids = None

    def prepare(self, goal, labels, cells, paired):
        key = (goal, tuple(labels), cells, paired)
        if self.last == key:
            return self.ids
        if not goal or len(goal) > (500 if cells else 640) or not 1 <= len(labels) <= 24:
            raise ValueError("Invalid choices")
        if any("<|" in x or "|>" in x for x in [goal, *labels]):
            raise ValueError("Reserved token")
        choices = "\n".join(f"{letter}. {label}" for letter, label in zip(string.ascii_uppercase, labels))
        block = "<|vision_start|>" + "<|image_pad|>" * cells + "<|vision_end|>"
        visual = "Before: " + block + "\nAfter: " + block if paired else block
        if not cells:
            visual = ""
        text = ("<|im_start|>user\n" + visual + "\n" + goal + "\n" + choices +
                "\nZ. unclear\nAnswer with just one letter.<|im_end|>\n<|im_start|>assistant\n")
        ids = self.tokenizer.encode(text).ids
        if len(ids) > 384:
            raise ValueError("Live goal and labels too long")
        self.ids = self.mx.array([ids])
        self.last = key
        return self.ids

    def numbered(self, image, goal, labels):
        if not 2 <= len(labels) <= 24 or len(labels) != len(set(labels)) or not all(re.fullmatch(r"0|[1-9][0-9]{0,3}", s) for s in labels):
            raise ValueError("Unexpected numbered controls")
        if self.reader is None:
            self.reader = TextReader(self.root / "reading")
        lang = "korean" if re.search("[가-힣]", goal) else "en"
        lines = self.reader.read(image, lang, labels)
        groups = numbered_captions(lines, labels)
        if not groups:
            return 0, 0, None
        captions = list(groups)
        prompt = "Match the requested text to one of these captions. Choose Z if no phrase matches.\nRequest: " + goal
        ids = self.prepare(prompt, captions, 0, False)
        choice, score = self.selection(self.model(ids, logits_to_keep=1), captions)
        if not choice:
            return 0, score, None
        caption = captions[choice - 1]
        matches = groups[caption]
        if len(matches) != 1 or requested_caption(goal, captions) != caption:
            return 0, 0, None
        label, confidence = matches[0]
        score = min(score, confidence)
        return (labels.index(label) + 1, score, caption) if score >= .92 else (0, score, None)

    def predict(self, image, goal, labels, before=None):
        mx = self.mx
        cols, rows = image.width // 32, image.height // 32
        if not cols or not rows or cols * rows > 96 or image.size != (cols * 32, rows * 32):
            raise ValueError("Unexpected visual grid")
        images = [before, image] if before else [image]
        ids = self.prepare(goal, labels, rows * cols, len(images) == 2)
        pixels = np.stack([np.asarray(i, dtype=np.float32) for i in images]) / 127.5 - 1
        blocks = pixels.reshape(len(images), rows, 2, 16, cols, 2, 16, 3).transpose(0, 1, 4, 2, 5, 7, 3, 6)
        patches = mx.array(blocks.reshape(-1, 3, 1, 16, 16))
        values = mx.broadcast_to(patches, (patches.shape[0], 3, 2, 16, 16)).reshape(-1, 1536)
        grid = mx.array([[1, rows * 2, cols * 2]] * len(images))
        output = self.model(ids, values, image_grid_thw=grid, logits_to_keep=1)
        return self.selection(output, labels)

    def selection(self, output, labels):
        mx = self.mx
        probs = mx.softmax(output.logits[0, -1].astype(mx.float32))
        top = int(mx.argmax(probs).item())
        score = float(probs[top].item())
        if not math.isfinite(score):
            raise ValueError("Invalid score")
        valid = self.letters[:len(labels)]
        return (valid.index(top) + 1 if top in valid and score >= 0.92 else 0), round(score, 4)


def answer(model, message, tiles):
    started = time.perf_counter()
    before = decode(message["before"]) if message.get("before") else None
    numbered = message.get("numbered") is True
    caption = None
    size = message.get("tiles")
    image = decode(message["data"], 960 if numbered or size is not None else 512)
    if before and before.size != image.size:
        raise ValueError("Frame geometry changed")
    if size is not None:
        if before or numbered or message.get("motion") or message.get("goal"):
            raise ValueError("Unexpected tile rule")
        choice, score = tiles.predict(image, size, message["frame"])
    elif numbered:
        if before or message.get("motion"):
            raise ValueError("Unexpected second frame")
        choice, score, caption = model.numbered(image, message["goal"], message["labels"])
    elif message.get("motion"):
        choice = movement(before, image, message["motion"])
        score = float(bool(choice))
    else:
        pair = changed_area(before, image) if before else (None, image)
        if pair:
            choice, score = model.predict(pair[1], message["goal"], message["labels"], pair[0])
            if before and pair[1] is not image and not choice and score < .92:
                context, certainty = model.predict(image, message["goal"], message["labels"], before)
                if context and certainty >= .98:
                    choice, score = context, certainty
        else:
            choice, score = 0, 0
    elapsed = round((time.perf_counter() - started) * 1000, 1)
    return {"frame": message["frame"], "choice": choice, "score": score, "ms": elapsed, "caption": caption}


def serve():
    model = None
    tiles = TileSelector(pathlib.Path(sys.argv[1]).parent / "reading")
    if "--tiles" in sys.argv[2:]:
        tiles.warm()
    elif "--motion" in sys.argv[2:]:
        blank = Image.new("RGB", (256, 160), "white")
        movement(blank, blank, "follow")
    else:
        model = Selector(pathlib.Path(sys.argv[1]))
        model.predict(Image.new("RGB", (256, 160), "white"), "What color is shown?", ["white", "red"])
    print(json.dumps({"ready": True}), flush=True)
    while True:
        line = sys.stdin.buffer.readline(32 * 1024 * 1024)
        if not line or not line.endswith(b"\n"):
            break
        try:
            message = json.loads(line)
            if message.get("clear"):
                tiles.clear()
                if model:
                    if model.reader:
                        model.reader.previous.clear()
                    model.last = model.ids = None
            elif "commit" in message:
                tiles.commit(message["commit"])
            else:
                print(json.dumps(answer(model, message, tiles), allow_nan=False), flush=True)
            del message
        except Exception:
            print('{"error":"Local vision inference failed"}', flush=True)
            break
        finally:
            del line


if __name__ == "__main__":
    serve()
