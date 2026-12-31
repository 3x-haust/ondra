import argparse, datetime, html, io, json, os, re, subprocess, sys, tempfile, time, urllib.error, urllib.parse, urllib.request, zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import numpy as np
from scipy.signal import butter, fftconvolve, resample, sosfilt

SR = 48000
LIB = Path(os.environ.get('FILM_SOUNDS', Path.home() / '.cache' / 'film-sounds'))
OPENVERSE = 'https://api.openverse.org/v1/audio/'
COMMONS = 'https://commons.wikimedia.org/w/api.php'
ARCHIVE = 'https://archive.org'
PACKS = {'https://opengameart.org/sites/default/files/100-CC0-SFX_0.zip': 'https://opengameart.org/content/100-cc0-sfx',
         'https://opengameart.org/sites/default/files/sfx_100_v2.zip': 'https://opengameart.org/content/100-cc0-sfx-2'}
NEXT = {}
SPOKEN = re.compile(r'^(LL-Q|[A-Z][a-z]{1,2}(-[a-z]{2})?-)')
STOCK = re.compile(r'whoosh|woosh|swoosh|swish|riser|uplifter|impact|boom|braam|shimmer|sparkle|chime|twinkle|magic|\bpops?\b|plop|bubble|glitch|cinematic|trailer|transition', re.I)


def read_json(path, default):
    return json.loads(path.read_text(encoding='utf8')) if path.exists() else default


def index(): return read_json(LIB / 'index.json', {})
def history(): return read_json(LIB / 'history.json', [])


def save(name, data):
    LIB.mkdir(parents=True, exist_ok=True)
    tmp = LIB / f'.{name}.{os.getpid()}'
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding='utf8')
    tmp.replace(LIB / name)


def load(path, start=0.0, dur=None, tempo=1.0):
    cmd = ['ffmpeg', '-v', 'error'] + (['-ss', str(start)] if start else []) + (['-t', str(dur)] if dur else [])
    cmd += ['-i', str(path), '-vn'] + (['-af', f'aresample={SR},asetrate={round(SR * tempo)}' if abs(tempo - 1) < .04 else f'atempo={tempo}'] if tempo != 1 else []) + ['-ac', '2', '-ar', str(SR), '-f', 'f32le', '-']
    raw = subprocess.run(cmd, capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.float32).reshape(-1, 2).astype(float)


def sound_of(r, dur=None):
    a, b = r.get('clip', (0, None)); n = min(v for v in (dur, b and b - a, 1e9) if v)
    return load(r['file'], a, None if n == 1e9 else n)


def level(x, win=.004):
    n = min(len(x), max(1, int(win * SR))); c = np.cumsum(np.r_[0, (x ** 2).mean(1)]); i = np.arange(len(x)); a = np.clip(i - n // 2, 0, len(x)); b = np.clip(a + n, 0, len(x))
    return np.sqrt(np.maximum(0, c[b] - c[a]) / n + 1e-14)


def takes(x, gap=.12, floor=-30, near=-14):
    e = level(x, .01); top = e.max(); on = e > top * 10 ** (floor / 20)
    edges = np.flatnonzero(np.diff(np.r_[0, on.astype(int), 0])); spans = []
    for a, b in zip(edges[::2], edges[1::2]):
        if spans and a - spans[-1][1] < gap * SR: spans[-1][1] = b
        else: spans.append([a, b])
    out = []
    for a, b in spans:
        if b - a < .008 * SR or e[a:b].max() < top * 10 ** (near / 20): continue
        out.append((max(0, a - int(.004 * SR)), a + int(np.argmax(e[a:b])), min(len(x), b + int(.03 * SR))))
    return out or [(0, int(np.argmax(e)), len(x))]


def describe(x, **how):
    ts = takes(x, **how); a, p, b = max(ts, key=lambda s: level(x[s[0]:s[2]]).max())
    seg = x[a:b].mean(1); spec = np.abs(np.fft.rfft(seg)) ** 2; f = np.fft.rfftfreq(len(seg), 1 / SR)
    bright = float((spec * f).sum() / (spec.sum() + 1e-12)); low = float(spec[f < 150].sum() / (spec.sum() + 1e-12))
    return {'seconds': round(len(x) / SR, 2), 'takes': len(ts), 'attack_ms': round((p - a) / SR * 1000), 'length': round(float(b - a) / SR, 2),
            'bright_hz': round(bright), 'low': round(low, 2)}


def beats(x):
    mono = x.mean(1); hop = 480; n = 2048
    frames = np.lib.stride_tricks.sliding_window_view(np.r_[mono, np.zeros(n)], n)[::hop]; win = np.hanning(n).astype(np.float32)
    mag = np.concatenate([np.log1p(200 * np.abs(np.fft.rfft(frames[i:i + 2000].astype(np.float32) * win, axis=1))[:, :400]) for i in range(0, len(frames), 2000)])
    flux = np.maximum(0, np.diff(mag, axis=0)).sum(1); flux = np.r_[0, flux]
    flux = np.maximum(0, flux - np.convolve(flux, np.ones(41) / 41, 'same')); fps = SR / hop; t = np.arange(len(flux))
    def score(bpm):
        per = fps * 60 / bpm; ph = np.arange(0, per, 1.0)
        grid = ph[:, None] + np.arange(int((len(flux) - per) / per)) * per
        s = np.interp(grid.ravel(), t, flux).reshape(grid.shape).mean(1); k = int(np.argmax(s))
        return s[k], ph[k] / fps
    cand = [(score(b)[0] * np.exp(-.5 * (np.log2(b / 112) / .9) ** 2), b) for b in np.arange(60, 180, .5)]
    best = max(cand)[1]; fine = max((score(b)[0], b) for b in np.arange(best - .6, best + .6, .02)); s, ph = score(fine[1])
    return round(float(fine[1]), 2), round(float((ph + n / 2 / SR) % (60 / fine[1])), 3), round(float(s / (flux.mean() + 1e-9)), 2), flux, fps


def fetch(url, params=None, timeout=40):
    head = {'User-Agent': 'film-sounds/1.0'}
    if url.startswith(OPENVERSE) and os.environ.get('OPENVERSE_TOKEN'): head['Authorization'] = 'Bearer ' + os.environ['OPENVERSE_TOKEN']
    req = urllib.request.Request(url + ('?' + urllib.parse.urlencode(params, doseq=True) if params else ''), headers=head)
    host = urllib.parse.urlparse(url).netloc
    for turn in range(4):
        time.sleep(max(0, NEXT.get(host, 0) - time.monotonic())); NEXT[host] = time.monotonic() + 1.0
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r: return r.read()
        except urllib.error.HTTPError as e:
            if e.code not in (429, 503) or url.startswith(OPENVERSE) or turn == 3: raise
            wait = e.headers.get('Retry-After') or ''; time.sleep(min(20, int(wait) if wait.isdigit() else 3 * 2 ** turn))


def ask(url, params=None):
    for turn in range(4):
        d = json.loads(fetch(url, params))
        if not (isinstance(d, dict) and 'error' in d): return d
        time.sleep(2 * 2 ** turn)
    raise OSError(str(d['error'])[:80])


def licence(text):
    t = (text or '').lower()
    if 'nc' in re.split(r'[^a-z]', t) or 'nd' in re.split(r'[^a-z]', t) or 'sa' in re.split(r'[^a-z]', t): return None
    if 'cc0' in t or 'zero' in t: return 'cc0'
    if 'public domain' in t or 'publicdomain' in t or t.startswith('pd'): return 'pdm'
    return 'by' if re.search(r'cc[ -]by|licenses/by/', t) else None


def openverse(words, a):
    p = {'q': words, 'license': 'cc0,pdm' + (',by' if a.by else ''), 'page_size': 20}
    if a.music: p['length'] = 'medium,long'
    return [('ov:' + r['id'], r['title'], r.get('creator'), r['license'], (r.get('duration') or 0) / 1000) for r in ask(OPENVERSE, p)['results']]


def commons_rows(pages):
    out = []
    for p in pages:
        i = p['imageinfo'][0]; m = i.get('extmetadata', {}); title = p['title'][5:]
        lic = licence(m.get('LicenseShortName', {}).get('value'))
        by = html.unescape(re.sub(r'<[^>]+>', '', m.get('Artist', {}).get('value', ''))).strip()
        if lic and not SPOKEN.match(title): out.append((title, by, lic, float(i.get('duration') or 0), i['url'], i['descriptionurl']))
    return out


INFO = {'action': 'query', 'format': 'json', 'prop': 'imageinfo', 'iiprop': 'url|extmetadata|size', 'iiextmetadatafilter': 'LicenseShortName|Artist'}


def commons(words, a):
    d = ask(COMMONS, {**INFO, 'generator': 'search', 'gsrsearch': words + ' filetype:audio', 'gsrnamespace': 6, 'gsrlimit': 40})
    pages = sorted(d.get('query', {}).get('pages', {}).values(), key=lambda p: p.get('index', 0))
    return [('wm:' + t, t, by, lic, sec) for t, by, lic, sec, _, _ in commons_rows(pages) if lic != 'by' or a.by]


def archive(words, a):
    if not a.music: return []
    q = f'mediatype:audio AND collection:netlabels AND licenseurl:*publicdomain* AND ({words})'
    d = ask(ARCHIVE + '/advancedsearch.php', {'q': q, 'fl[]': ['identifier', 'title', 'creator'], 'rows': 20, 'output': 'json'})
    return [('ia:' + r['identifier'], r.get('title', ''), str(r.get('creator') or ''), 'pdm', 0) for r in d['response']['docs']]


def mine(words, a):
    ws = words.lower().split()
    return [(n, r['title'], r['by'], r['license'], r['seconds']) for n, r in index().items() if any(w in (n + ' ' + r['title']).lower() for w in ws)]


def recent(n=10): return {f for h in history()[-n:] for f in h['files']}


def cmd_find(a):
    used = recent(); ids = {n: r['id'] for n, r in index().items()}
    for words in a.words:
        print(f'{words}:'); shown = 0; silent = 0
        for look in (mine, commons, archive, openverse):
            where = look.__name__
            if look is openverse and shown >= 3 and not a.wide: continue
            try: rows = look(words, a)
            except urllib.error.HTTPError as e: silent += 1; print(f'  ({where} did not answer: ' + ('its free searches are used up, about ten a day' if look is openverse and e.code in (401, 429) else f'error {e.code}') + ')'); continue
            except (OSError, ValueError, KeyError) as e: silent += look is not openverse; print(f'  ({where} did not answer: {e or type(e).__name__})'); continue
            rows = [r for r in rows if ids.get(r[0], r[0]) not in used and not (a.max and r[4] > a.max) and not (a.min and 0 < r[4] < a.min) and (r[0] in ids or r[0] not in ids.values())]
            for i, title, by, lic, sec in rows[:a.n]: print(f"  {i!r}  {f'{sec:.1f}s' if sec else 'album'}  {lic}  {(by or '?')[:20]} · {title[:60]}"); shown += 1
        if not shown: print('  nothing yet: try one plain word ("pencil", not "pencil writing")' + (', and the same search again in a minute' if silent else ''))


def source(ref):
    kind, _, rest = ref.partition(':')
    if kind == 'ov':
        m = ask(f'{OPENVERSE}{rest}/'); return m['url'], m['title'], m.get('creator'), licence('cc ' + m['license'] if m['license'] == 'by' else 'public domain' if m['license'] == 'pdm' else m['license']), m['foreign_landing_url']
    if kind == 'wm':
        d = ask(COMMONS, {**INFO, 'titles': 'File:' + rest}); t, by, lic, _, url, page = commons_rows(d['query']['pages'].values())[0]; return url, t, by, lic, page
    if kind == 'ia':
        item, _, name = rest.partition('/'); m = ask(f'{ARCHIVE}/metadata/{item}'); meta = m['metadata']; files = [f for f in m['files'] if 'MP3' in f.get('format', '')]
        if not name:
            print(f'{ref}: pick a track'); [print(f"  'ia:{item}/{f['name']}'  {f.get('length', '?')}  {f.get('title', '')}") for f in files[:40]]; return None
        by = meta.get('creator'); return f'{ARCHIVE}/download/{item}/{urllib.parse.quote(name)}', next((f.get('title') for f in files if f['name'] == name), None) or name, by if isinstance(by, str) else ', '.join(by or []), licence(meta.get('licenseurl')), f'{ARCHIVE}/details/{item}'
    raise ValueError(ref)


def cmd_get(a):
    for ref in a.ids:
        ref, _, name = ref.partition('=')
        try: got = source(ref)
        except (OSError, ValueError, KeyError, IndexError) as e: print(f'{ref}: not available ({type(e).__name__} {getattr(e, "code", "")})'); continue
        if not got: continue
        url, title, by, lic, page = got
        if not lic: print(f'{ref}: the licence does not allow this use, skipped'); continue
        name = name or re.sub(r'[^\w]+', '-', title.lower()).strip('-')[:40]; LIB.mkdir(parents=True, exist_ok=True)
        path = LIB / (re.sub(r'[^\w]+', '_', ref)[:120] + '.audio')
        try:
            if not path.exists(): path.write_bytes(fetch(url, timeout=90))
            d = describe(load(path, dur=60))
        except (OSError, subprocess.CalledProcessError, ValueError) as e: path.unlink(missing_ok=True); print(f'{ref}: no readable audio ({type(e).__name__})'); continue
        ix = index(); ix[name] = {'id': ref, 'file': str(path), 'title': title, 'by': by or '?', 'license': lic, 'page': page, **d}
        save('index.json', ix); print(f'{name}: {d}  {lic} · {title} · {page}')


def cmd_pack(a):
    new = {}
    for url, page in PACKS.items():
        with zipfile.ZipFile(io.BytesIO(fetch(url, timeout=120))) as z:
            for n in z.namelist():
                stem = Path(n).stem.replace('sfx100v2_', 'v2_')
                if not n.endswith('.ogg'): continue
                path = LIB / 'pack' / f'{stem}.ogg'; path.parent.mkdir(parents=True, exist_ok=True); path.write_bytes(z.read(n))
                new[stem] = {'id': 'pack:' + stem, 'file': str(path), 'title': stem, 'by': 'rubberduck', 'license': 'cc0', 'page': page}
    with ThreadPoolExecutor(8) as ex: facts = list(ex.map(lambda r: describe(load(r['file'])), new.values()))
    ix = index(); ix.update({n: {**r, **d} for (n, r), d in zip(new.items(), facts)}); save('index.json', ix)
    print(f'{len(new)} recordings: ' + ' '.join(sorted({re.sub(r"^v2_|_?\d+$", "", n) for n in new})))


def cmd_add(a):
    x = load(a.file); d = describe(x); ix = index()
    ix[a.name] = {'id': f'own:{a.name}', 'file': str(Path(a.file).resolve()), 'title': a.title or Path(a.file).name, 'by': a.by, 'license': a.license, 'page': a.page, **d}
    save('index.json', ix); print(f'{a.name}: {d}')
    for i, (s, p, e) in enumerate(takes(x)): print(f'  take {i}: {s / SR:.2f}–{e / SR:.2f}s')


def cmd_cut(a):
    ix = index(); r = {k: v for k, v in ix[a.name].items() if k not in ('takes_as',)}; base = r.get('clip', (0, None))[0]
    r['clip'] = (round(base + a.start, 3), round(base + a.end, 3)); r.update(describe(sound_of(r))); ix[a.new] = r; save('index.json', ix); print(f'{a.new}: {r["clip"]} of {r["title"]}')


def cmd_takes(a):
    ix = index(); r = ix[a.name]; how = {'gap': a.gap, 'near': a.near, 'floor': a.floor}; x = sound_of(r); r.update(describe(x, **how)); r['takes_as'] = how; save('index.json', ix)
    e = level(x, .01); top = e.max()
    for i, (s, p, b) in enumerate(takes(x, **how)): print(f'  take {i}: {s / SR:.3f}–{b / SR:.3f}s, loudest at {p / SR:.3f}s, {20 * np.log10(e[p] / top):.0f} dB')


def cmd_music(a):
    x = sound_of(index()[a.file]) if a.file in index() else load(a.file); bpm, off, conf, flux, fps = beats(x[:int(90 * SR)]); total = len(x) / SR
    print(f'{total:.1f}s · {bpm} BPM, first beat {off}s, beat strength {conf} ' + ('(steady)' if conf > 4 else '(loose: cut to the hits below, not to a grid)') + (f'; may really be {2 * bpm:.2f}: count along' if bpm < 90 else ''))
    step = 240 / bpm if conf > 4 else 2.0; e = level(x, .05); marks = np.arange(off if conf > 4 else 0, total - step, step)
    db = np.array([20 * np.log10(np.sqrt((x[int(m * SR):int((m + step) * SR)] ** 2).mean()) + 1e-7) for m in marks])
    print('level per ' + ('bar' if conf > 4 else '2 s') + ', dB: ' + ' '.join(f'{v:.0f}' for v in db[:90]))
    jumps = sorted(((db[i] - db[max(0, i - 2):i].mean(), marks[i]) for i in range(1, len(db))), reverse=True)[:5]
    print('it opens up at: ' + ', '.join(f'{m:.2f}s (+{j:.0f} dB)' for j, m in jumps if j > 2)); drops = sorted((db[i] - db[i - 1], marks[i]) for i in range(1, len(db)))[:4]
    print('it falls away at: ' + ', '.join(f'{m:.2f}s ({j:.0f} dB)' for j, m in drops if j < -3))
    if conf <= 4:
        k = [i for i in range(2, len(flux) - 2) if flux[i] == flux[i - 2:i + 3].max() and flux[i] > np.percentile(flux, 97)]
        print('strong hits: ' + ' '.join(f'{i / fps:.2f}' for i in k[:60]))
    quiet = np.flatnonzero(e > e.max() * .003); last = quiet[-1] / SR; h = 480; e2 = 20 * np.log10(level(x, .02)[::h] + 1e-6); top = np.percentile(e2, 95); hits = [i for i in range(8, len(e2) - 9) if e2[i:i + 4].max() > top - 10 and (r := e2[i:i + 4].max() - e2[i - 6:i].mean()) > 4 and all(r >= e2[j:j + 4].max() - e2[max(0, j - 6):j].mean() for j in range(i - 8, i + 9))]
    print(f'last strong hits: ' + ' '.join(f'{i * h / SR:.2f}' for i in hits[-4:]) + f', silent from {last:.2f}s; put the final one on the mark for a real ending')


def loudness(path):
    err = subprocess.run(['ffmpeg', '-hide_banner', '-i', str(path), '-vn', '-af', 'ebur128=peak=true', '-f', 'null', '-'], capture_output=True, text=True).stderr
    tail = err[err.rfind('Summary:'):]; return float(re.search(r'I:\s+(-?[\d.]+|-inf)', tail)[1]), float(re.search(r'Peak:\s+(-?[\d.]+|-inf)', tail)[1])


class Mix:
    def __init__(self, dur, seed=5):
        self.dur = dur; self.n = int(dur * SR); self.fx = np.zeros((self.n, 2)); self.bed = np.zeros((self.n, 2)); self.wet = np.zeros((self.n, 2)); self.floor = np.zeros((self.n, 2))
        self.ix = index(); self.cues = []; self.cache = {}; self.turn = {}; self.rng = np.random.default_rng(seed); self.ir = None; self.spots = []; self.loud = {}

    def _src(self, name):
        if name not in self.cache:
            if name not in self.ix: raise KeyError(f'{name} is not in the library: get or add it first')
            r = self.ix[name]; x = sound_of(r); self.cache[name] = (x, takes(x, **r.get('takes_as', {})))
        return self.cache[name]

    def _add(self, bus, x, i):
        if i < 0: x, i = x[-i:], 0
        e = min(self.n, i + len(x))
        if e > i: bus[i:e] += x[:e - i]

    def hit(self, t, name, db=-10, why='', take=None, land='peak', pitch=0.0, pan=0.0, hp=0, lp=0, dur=None, fade=.04, room=.0):
        x, ts = self._src(name); k = self.turn.get(name, 0); self.turn[name] = k + 1
        i = k % len(ts) if take is None else take; a, p, b = ts[i]
        seg = x[a:b].copy(); p -= a
        if k and len(ts) <= k: pitch += self.rng.uniform(-.7, .7); db += self.rng.uniform(-1.5, 0)
        if pitch: r = 2 ** (pitch / 12); seg = resample(seg, max(16, int(len(seg) / r))); p = int(p / r)
        if dur and land != 'end': seg = seg[:max(int(dur * SR), p + 64)]
        if dur and land == 'end': cut = max(0, len(seg) - int(dur * SR)); seg = seg[cut:]; p = max(0, p - cut)
        for f, kind in ((hp, 'high'), (lp, 'low')):
            if f: seg = sosfilt(butter(2, f, kind, fs=SR, output='sos'), seg, axis=0)
        n = min(len(seg), int(fade * SR)); seg[-n:] *= np.linspace(1, 0, n)[:, None]; m = min(48, len(seg)); seg[:m] *= np.linspace(0, 1, m)[:, None]
        seg *= 10 ** (db / 20) / (np.abs(seg).max() + 1e-9) * np.array([min(1, 1 - pan), min(1, 1 + pan)])
        at = int(t * SR) - {'peak': p, 'start': 0, 'end': len(seg)}[land]
        self._add(self.fx, seg, at); k = max(0, at + p - int(.03 * SR)); self.spots.append((len(self.cues), k, k + int(.08 * SR), float(np.sqrt((seg[max(0, p - int(.03 * SR)):p + int(.05 * SR)] ** 2).mean()))))
        if room: self._add(self.wet, seg * room, at)
        self.cues.append({'t': round(t, 3), 'name': name, 'take': i, 'db': round(db, 1), 'land': land, 'why': why})

    def music(self, name, src=0.0, at=0.0, until=None, db=-6, fade_in=.012, fade_out=.02, tempo=1.0, hp=0, lp=0):
        until = self.dur if until is None else until; r = self.ix.get(name, {'file': name}); path = r['file']; base = r.get('clip', (0, None))[0]
        if name not in self.loud: whole = level(sound_of(r, 400), .4)[::4800]; self.loud[name] = float(np.sqrt((np.sort(whole)[len(whole) // 2:] ** 2).mean()))
        x = load(path, base + src, (until - at) * tempo + .5, tempo)[:int((until - at) * SR)].copy()
        for f, kind in ((hp, 'high'), (lp, 'low')):
            if f: x = sosfilt(butter(2, f, kind, fs=SR, output='sos'), x, axis=0)
        a, b = max(1, int(fade_in * SR)), max(1, min(len(x), int(fade_out * SR))); x[:a] *= np.linspace(0, 1, a)[:, None]; x[-b:] *= (np.linspace(1, 0, b) ** 1.5)[:, None]
        self._add(self.bed, x * 10 ** ((db - 12) / 20) / self.loud[name], int(at * SR))
        self.cues.append({'t': round(at, 3), 'name': name, 'music': True, 'src': src, 'until': round(until, 3)})

    def tone(self, name, db=-50):
        x = sound_of(self.ix[name], 30); n = min(SR // 2, len(x) // 3); ramp = np.sqrt(np.linspace(0, 1, n))[:, None]; loop = x[:-n].copy(); loop[:n] = loop[:n] * ramp + x[-n:] * ramp[::-1]
        y = np.resize(loop, (self.n, 2)); self.floor += y * 10 ** (db / 20) / (np.sqrt((y ** 2).mean()) + 1e-9); self.cues.append({'t': 0, 'name': name, 'space': True})

    def duck(self, spans, db=-9.0, attack=.12, release=.45):
        t = np.arange(self.n) / SR; low = np.zeros(self.n)
        for a, b in spans: low = np.maximum(low, np.interp(t, [a - attack, a, b, b + release], [0, 1, 1, 0], left=0, right=0))
        self.bed *= 10 ** (db * (3 * low ** 2 - 2 * low ** 3) / 20)[:, None]

    def quiet(self, a, b): self.duck([(a, b)], db=-60, attack=.012, release=.012)

    def space(self, name):
        x, _ = self._src(name); k = int(np.argmax(np.abs(x).max(1))); ir = x[k:k + 3 * SR]; self.ir = ir / np.sqrt((ir ** 2).sum(0).max())
        self.cues.append({'t': 0, 'name': name, 'space': True})

    def write(self, path, film, lufs=-15.0, peak=-1.5):
        path = Path(path); y = self.bed + self.fx; path.parent.mkdir(parents=True, exist_ok=True)
        for c, a, b, own in self.spots: self.cues[c]['over_music'] = round(float(np.clip(20 * np.log10((own + 1e-9) / (np.sqrt((self.bed[a:b] ** 2).mean()) + 1e-9)), -60, 60)), 1) if b <= self.n else 60
        e = level(y, .05)[::480]; hush = np.r_[0, (e < np.percentile(e, 95) * 10 ** (-26 / 20)).astype(int), 0]; edge = np.flatnonzero(np.diff(hush)); runs = [((b - a) / 100, a / 100) for a, b in zip(edge[::2], edge[1::2])]; rest = max([r for r in runs if r[1] + r[0] < self.dur - .05] or [(0, 0)])
        y = y + self.floor
        if self.ir is not None: y += np.stack([fftconvolve(self.wet[:, c], self.ir[:, c])[:self.n] for c in (0, 1)], 1)
        n = int(.02 * SR); y[-n:] *= np.linspace(1, 0, n)[:, None]
        with tempfile.TemporaryDirectory() as d:
            raw = Path(d) / 'raw.wav'
            enc = ['-f', 'f32le', '-ar', str(SR), '-ac', '2', '-i', '-', '-c:a', 'pcm_f32le', str(raw)]
            subprocess.run(['ffmpeg', '-v', 'error', '-y'] + enc, input=y.astype(np.float32).tobytes(), check=True)
            gain = lufs - loudness(raw)[0]
            for _ in range(3):
                af = f'volume={gain}dB,aresample=192000,alimiter=limit={10 ** ((peak - .3) / 20)}:attack=3:release=90:level=false,aresample={SR}'
                subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', str(raw), '-af', af, '-c:a', 'pcm_s24le', str(path)], check=True)
                i, p = loudness(path)
                if abs(i - lufs) < .4: break
                gain += np.clip(lufs - i, -3, 3)
        names = list(dict.fromkeys(c['name'] for c in self.cues)); rows = list({self.ix[n]['id']: self.ix[n] for n in names if n in self.ix}.values())
        cues = {'film': film, 'dur': self.dur, 'lufs': i, 'peak': p, 'rest': rest, 'cues': sorted(self.cues, key=lambda c: c['t'])}
        path.with_suffix('.cues.json').write_text(json.dumps(cues, ensure_ascii=False, indent=1), encoding='utf8')
        path.with_suffix('.credits.txt').write_text('\n'.join(f"{r['title']} — {r['by']} ({r['license']}) {r['page']}" for r in rows) + '\n', encoding='utf8')
        past = [h for h in history() if h['film'] != film]; past.append({'film': film, 'date': str(datetime.date.today()), 'files': [r['id'] for r in rows], 'music': [c['name'] for c in self.cues if c.get('music')]})
        save('history.json', past); print(f'wrote {path} · {i} LUFS, peak {p} dBFS · {len(self.cues)} cues from {len(rows)} recordings'); need = [r for r in rows if r['license'] == 'by']
        if need: print('must be credited where the film is posted: ' + '; '.join(f"{r['title']} — {r['by']}" for r in need))


def cmd_check(a):
    d = json.loads(Path(a.cues).read_text(encoding='utf8')); ix = index(); hits = [c for c in d['cues'] if not c.get('music') and not c.get('space')]; bad = []
    title = lambda c: c['name'] + ' ' + ix.get(c['name'], {}).get('title', '')
    groups = [];
    for c in hits:
        if groups and c['t'] - groups[-1][-1]['t'] < .09: groups[-1].append(c)
        else: groups.append([c])
    rate = len(groups) / d['dur'] * 10; rest, when = d.get('rest', (0, 0))
    stock = [c for c in hits if STOCK.search(title(c))]
    if rate > 10: bad.append(f'{rate:.0f} moments per 10 s: every event is narrated. Keep the ones the story needs')
    if len(hits) > 4 and len(stock) / len(hits) > .15: bad.append(f'{len(stock)} of {len(hits)} are stock effects ({", ".join(sorted({c["name"] for c in stock}))}): replace with the thing itself')
    for g in groups:
        near = [c for c in hits if abs(c['t'] - g[0]['t']) < .12]
        if any(c['land'] == 'end' for c in near) and sum(c['land'] != 'end' for c in near) >= 2: bad.append(f't={g[0]["t"]}: riser into a stacked hit, the trailer ending'); break
    for p, q in zip(hits, hits[1:]):
        if (p['name'], p['take']) == (q['name'], q['take']) and ix.get(p['name'], {}).get('takes', 1) > 1: bad.append(f't={q["t"]}: same take of {q["name"]} twice in a row')
    parts = sorted([c for c in d['cues'] if c.get('music')], key=lambda c: c['t']); joins = [(p, q) for p, q in zip(parts, parts[1:])]
    holes = [(p['until'], q['t']) for p, q in joins if q['t'] - p['until'] > .15]; played = sum(c['until'] - c['t'] for c in parts)
    if holes: bad.append('the song stops and restarts at ' + ', '.join(f'{a:.1f}–{b:.1f} s' for a, b in holes) + ': people hear fragments, not music. One unbroken stretch')
    if len(joins) > 1: bad.append(f'{len(parts)} pieces of music in {d["dur"]:.0f} s: one stretch, at most one join to reach its real ending')
    if parts and played < d['dur'] * .8: bad.append(f'music plays {played:.1f} of {d["dur"]:.1f} s: let it run under the whole film')
    if not parts: bad.append('no music: only right when the user asked for a film without it')
    lost = [c for c in hits if c.get('over_music', 60) < -3]
    if lost: bad.append('under the music, likely unheard: ' + ', '.join(f't={c["t"]} {c["name"]} ({c["over_music"]:.0f} dB)' for c in lost) + '. Louder, or drop them')
    if any(not c['why'] for c in hits): bad.append(f'{sum(not c["why"] for c in hits)} cues have no `why`')
    old = {f: h['film'] for h in history()[-10:] if h['film'] != d['film'] for f in h['files']}
    again = sorted({f'{c["name"]} ({old[ix[c["name"]]["id"]]})' for c in d['cues'] if c['name'] in ix and ix[c['name']]['id'] in old})
    if again: bad.append('already in a recent film: ' + ', '.join(again))
    print(f'{len(groups)} moments, {rate:.1f} per 10 s · {len({c["name"] for c in hits})} recordings · longest quiet {rest:.1f} s at {when:.1f} s · {d["lufs"]} LUFS, peak {d["peak"]} dBFS')
    print('\n'.join('- ' + b for b in bad) or 'no habits found'); sys.exit(1 if bad else 0)


if __name__ == '__main__':
    ap = argparse.ArgumentParser(); sub = ap.add_subparsers(dest='cmd', required=True)
    p = sub.add_parser('find'); p.add_argument('words', nargs='+'); p.add_argument('--music', action='store_true'); p.add_argument('--by', action='store_true'); p.add_argument('--wide', action='store_true')
    p.add_argument('--min', type=float); p.add_argument('--max', type=float); p.add_argument('-n', type=int, default=8); p.set_defaults(run=cmd_find)
    p = sub.add_parser('get'); p.add_argument('ids', nargs='+', help='id or id=name'); p.set_defaults(run=cmd_get)
    p = sub.add_parser('pack'); p.set_defaults(run=cmd_pack)
    p = sub.add_parser('add'); p.add_argument('file'); p.add_argument('name'); p.add_argument('--title'); p.add_argument('--by', default='own recording'); p.add_argument('--license', default='own'); p.add_argument('--page', default=''); p.set_defaults(run=cmd_add)
    p = sub.add_parser('cut'); p.add_argument('name'); p.add_argument('start', type=float); p.add_argument('end', type=float); p.add_argument('new'); p.set_defaults(run=cmd_cut)
    p = sub.add_parser('takes'); p.add_argument('name'); p.add_argument('--gap', type=float, default=.12); p.add_argument('--near', type=float, default=-14); p.add_argument('--floor', type=float, default=-30); p.set_defaults(run=cmd_takes)
    p = sub.add_parser('music'); p.add_argument('file'); p.set_defaults(run=cmd_music)
    p = sub.add_parser('check'); p.add_argument('cues'); p.set_defaults(run=cmd_check)
    a = ap.parse_args(); a.run(a)
