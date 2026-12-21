#!/usr/bin/env python3
__doc__ = """Behaviour checks for one ondra-browser build on the local pages in checks/: each page is a
way the tool once went wrong (a press that landed on something else, a value the field did not
keep, a batch that went on after a step it should have stopped at). Both builds (the Swift one
macOS ships, the Rust one for Windows and Linux) must pass the same checks.

  checks.py <ondra-browser> <chrome> [--browse <browse>] [name ...]
                                                    a name runs only the checks that contain it;
                                                    --browse also checks that wrapper over it

It serves checks/ on a local port, starts the given Chrome headless with a debugging port, and
drives it as the app does (ONDRA_BROWSER_CDP, a tab of its own)."""

import base64
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

HERE = os.path.dirname(os.path.realpath(__file__))
PAGES = os.path.join(HERE, "checks")


REAL = "<!doctype html><title>Real page</title><h1>Welcome</h1>"
CHECK = "<!doctype html><title>Just a moment...</title><p>Checking your browser</p><script>window._cf_chl_opt = {};</script>"


class Pages(SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=PAGES, **k)

    def log_message(self, *a):
        pass

    def do_GET(self):
        u = urlparse(self.path)
        if u.path == "/chl-cookie":
            if "passed=1" in (self.headers.get("Cookie") or ""):
                return self.reply(200, "text/html", REAL)
            return self.reply(200, "text/html", CHECK, [("Set-Cookie", "passed=1; Path=/")])
        if u.path == "/slow":
            time.sleep(int(parse_qs(u.query).get("ms", ["300"])[0]) / 1000)
            return self.reply(200, "text/plain", "ok")
        super().do_GET()

    def reply(self, code, kind, body, headers=()):
        data = body.encode()
        self.send_response(code)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(data)))
        for k, v in headers:
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(data)


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class Run:
    def __init__(self, tool, chrome, browse=None):
        self.tool = tool
        self.browse_bin = browse
        self.tmp = tempfile.mkdtemp(prefix="ondra-checks-")
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Pages)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.base = f"http://127.0.0.1:{self.server.server_address[1]}"
        port = free_port()
        args = [chrome, f"--user-data-dir={self.tmp}/profile", f"--remote-debugging-port={port}", "--remote-debugging-address=127.0.0.1",
                "--no-first-run", "--no-default-browser-check", "--window-size=1280,800", "--use-mock-keychain", "--password-store=basic"]
        if not os.path.basename(chrome).startswith("chrome-headless-shell"):
            args.append("--headless=new")
        self.chrome = subprocess.Popen(args + ["about:blank"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(100):
            try:
                urllib.request.urlopen(f"http://127.0.0.1:{port}/json/version", timeout=1)
                break
            except OSError:
                time.sleep(0.1)
        else:
            sys.exit("Chrome did not start")
        self.env = dict(os.environ, BROWSE_BIN=tool, ONDRA_BROWSER_CDP=str(port), ONDRA_BROWSER_PIN_TAB="1", APP_SCRATCH_DIR=self.tmp,
                        ONDRA_BROWSER_SESSION=f"checks-{os.getpid()}", ONDRA_BROWSER_IDLE_TIMEOUT_MS="600000", ONDRA_BROWSER_HOLD_DIR=os.path.join(self.tmp, "held"))

    def close(self):
        try:
            subprocess.run([self.tool, "close"], env=self.env, capture_output=True, timeout=30)
        except subprocess.TimeoutExpired:
            pass
        self.chrome.terminate()
        try:
            self.chrome.wait(10)
        except subprocess.TimeoutExpired:
            self.chrome.kill()
        self.server.shutdown()
        shutil.rmtree(self.tmp, ignore_errors=True)

    def ab(self, *args, timeout=90):
        p = subprocess.run([self.tool, "--json", *args], env=self.env, capture_output=True, text=True, timeout=timeout)
        try:
            r = json.loads(p.stdout)
        except ValueError:
            return False, (p.stderr or p.stdout).strip(), ""
        return bool(r.get("success")), r.get("data") if r.get("success") else r.get("error"), r.get("text") or ""

    def batch(self, *cmds, timeout=120):
        p = subprocess.run([self.tool, "batch", "--json"], input=json.dumps([list(c) for c in cmds]), env=self.env, capture_output=True, text=True, timeout=timeout)
        return json.loads(p.stdout)

    def browse(self, *args):
        p = subprocess.run([self.browse_bin, *args], env=self.env, capture_output=True, text=True, timeout=120)
        return p.returncode, p.stdout + p.stderr

    def open(self, page):
        ok, data, _ = self.ab("open", f"{self.base}/{page}")
        assert ok, f"open {page}: {data}"
        return data

    def ev(self, js):
        ok, data, _ = self.ab("eval", js)
        assert ok, f"eval {js}: {data}"
        return data.get("result")

    def ref(self, role, name):
        ok, data, _ = self.ab("snapshot", "-i")
        assert ok, data
        for r, e in data["refs"].items():
            if e["role"] == role and e["name"] == name:
                return "@" + r
        raise AssertionError(f"no {role} {name!r} in the snapshot: {data['snapshot']}")


CHECKS = []


def check(fn):
    CHECKS.append(fn)
    return fn


def expect(cond, what):
    if not cond:
        raise AssertionError(what)



@check
def click_wrapped_control_not_its_link(b):
    b.open("click-wrapped.html")
    ok, out, _ = b.ab("click", b.ref("button", "terms and more"))
    hits = b.ev("JSON.stringify([hits, location.hash])")
    expect(ok and hits == '[{"s1":1,"s2":0,"bad":0},""]', f"{out} {hits}")


@check
def click_wrapped_control_not_its_clickable_child(b):
    b.open("click-wrapped.html")
    ok, out, _ = b.ab("click", b.ref("button", "rules and more"))
    hits = b.ev("JSON.stringify(hits)")
    expect(ok and hits == '{"s1":0,"s2":1,"bad":0}', f"{out} {hits}")


@check
def click_combobox_wrapper_reaches_its_input(b):
    b.open("click-wrapped.html")
    ok, out, _ = b.ab("click", b.ref("combobox", "City"))
    expect(ok and b.ev("document.activeElement.id") == "city", out)


@check
def click_beside_a_partial_cover(b):
    b.open("click-cover.html")
    ok, out, _ = b.ab("click", b.ref("button", "Add to cart"))
    hits = b.ev("JSON.stringify([hits.wide, hits.badge])")
    expect(ok and hits == "[1,0]", f"{out} {hits}")


@check
def click_stretched_card_link_is_a_cover(b):
    b.open("click-cover.html")
    ok, out, _ = b.ab("click", b.ref("button", "Save"))
    state = b.ev("JSON.stringify([hits.save, location.hash])")
    expect(not ok and "covered" in out and "Blue shirt" in out and state == '[0,""]', f"{ok} {out} {state}")


@check
def click_scrolls_clear_of_a_pinned_box(b):
    b.open("click-cover.html")
    ok, out, _ = b.ab("click", b.ref("button", "Checkout"))
    hits = b.ev("JSON.stringify([hits.far, hits.banner])")
    expect(ok and hits == "[1,0]", f"{out} {hits}")


@check
def click_hidden_checkbox_through_its_label(b):
    b.open("click-hidden.html")
    ok, out, _ = b.ab("click", b.ref("checkbox", "Size M"))
    expect(ok and b.ev("document.getElementById('m').checked") is True, out)


@check
def click_hidden_checkbox_not_the_link_in_its_label(b):
    b.open("click-hidden.html")
    ok, out, _ = b.ab("click", b.ref("checkbox", "I agree to the Terms"))
    state = b.ev("JSON.stringify([document.getElementById('agree').checked, location.hash])")
    expect(ok and state == '[true,""]', f"{out} {state}")


@check
def click_radio_not_its_neighbours_label(b):
    b.open("click-hidden.html")
    ok, out, _ = b.ab("click", b.ref("radio", "Plan A"))
    state = b.ev("JSON.stringify([ra.checked, rb.checked])")
    expect(ok and state == "[true,false]", f"{out} {state}")


@check
def click_drawn_toggle_that_stays_off_says_so(b):
    b.open("click-hidden.html")
    ok, out, text = b.ab("click", b.ref("checkbox", "Gift wrap"))
    expect(ok and "still off" in str(out.get("pause") if isinstance(out, dict) else out), f"{out} {text}")


@check
def click_closes_an_open_menu_first(b):
    b.open("click-menu.html")
    ok, out, _ = b.ab("click", b.ref("button", "Sort"))
    state = b.ev("JSON.stringify([hits.sort, document.querySelector('details').open])")
    expect(ok and state == "[1,false]" and "menu" in str(out.get("note")), f"{out} {state}")


@check
def click_refused_under_a_page_dialog(b):
    b.open("click-dialog.html")
    ok, out, _ = b.ab("click", "#pricing")
    hash_ = b.ev("location.hash")
    expect(not ok and all(w in out for w in ("Cookie settings", "Accept all", "Reject")) and hash_ == "", f"{ok} {out} {hash_}")


@check
def click_inside_a_shadow_root(b):
    b.open("click-hover.html")
    ok, out, _ = b.ab("click", b.ref("button", "Shadow button"))
    expect(ok and b.ev("hits.inner") == 1, out)


@check
def click_looks_again_after_hover(b):
    b.open("click-hover.html")
    ok, out, _ = b.ab("click", b.ref("button", "Add"))
    hits = b.ev("JSON.stringify([hits.add, hits.quick])")
    expect(ok and hits == "[1,0]", f"{out} {hits}")


@check
def click_far_down_a_smooth_scrolling_page(b):
    b.open("click-hover.html")
    ok, out, _ = b.ab("click", b.ref("button", "Far button"))
    expect(ok and b.ev("hits.down") == 1, out)


@check
def click_inside_a_frame(b):
    b.open("click-frame.html")
    ok, out, _ = b.ab("click", b.ref("button", "Inner button"))
    expect(ok and b.ev("hits.inner") == 1, out)


@check
def click_with_a_ref_from_before_a_navigation_is_stale(b):
    b.open("stale.html")
    ref = b.ref("button", "Next")
    ok, out, _ = b.ab("wait", "--url", "**/stale-b.html")
    expect(ok, out)
    ok, out, _ = b.ab("click", ref)
    expect(not ok and "stale" in out and b.ev("hits.next") == 0, f"{ok} {out}")



@check
def open_waits_out_a_bot_check_that_moves_on(b):
    data = b.open("chl-replace.html")
    expect(data.get("title") == "Real page" and "note" not in data, data)


@check
def open_loads_again_a_bot_check_that_passed_but_stays(b):
    data = b.open("chl-cookie")
    expect(data.get("title") == "Real page", data)


@check
def open_says_when_a_bot_check_never_clears(b):
    data = b.open("chl-stuck.html")
    expect("has not passed" in str(data.get("note")), data)



@check
def select_reaches_a_framework_that_tracks_the_value(b):
    b.open("select.html")
    ok, out, _ = b.ab("select", "#years", "2 years")
    shown = b.ev("document.getElementById('shown').textContent + ' ' + years.value")
    expect(ok and shown == "2 2", f"{out} {shown}")


@check
def select_reads_back_what_the_page_put_there(b):
    b.open("select.html")
    ok, out, _ = b.ab("select", "#size", "Medium")
    expect(not ok and "now holds" in out and "Small" in out, f"{ok} {out}")


@check
def select_rebuilt_by_the_page_pauses(b):
    b.open("select.html")
    ok, out, _ = b.ab("select", "#color", "Blue")
    expect(ok and "rebuilt" in str(out.get("pause")), f"{ok} {out}")


@check
def select_lists_the_options_when_none_matches(b):
    b.open("select.html")
    ok, out, _ = b.ab("select", "#ship", "Overnight")
    expect(not ok and all(w in out for w in ('"Standard"', '"Express"', '"Pickup"')), f"{ok} {out}")


@check
def select_refuses_a_disabled_option(b):
    b.open("select.html")
    ok, out, _ = b.ab("select", "#ship", "Express")
    expect(not ok and "disabled" in out and b.ev("ship.value") == "Standard", f"{ok} {out}")


def option_ref(b, name):
    ok, data, _ = b.ab("snapshot", "-i")
    for r, e in data["refs"].items():
        if e["role"] in ("option", "MenuListOption") and e["name"] == name:
            return "@" + r
    raise AssertionError(f"no option {name!r}: {data['snapshot']}")


@check
def click_on_an_option_of_a_closed_list_picks_it(b):
    b.open("select.html")
    ok, out, _ = b.ab("click", option_ref(b, "Pickup"))
    state = b.ev("ship.value + ' ' + changes.textContent")
    expect(ok and state == "Pickup 1", f"{out} {state}")


@check
def click_on_a_disabled_option_says_so(b):
    b.open("select.html")
    ok, out, _ = b.ab("click", option_ref(b, "Express"))
    expect(not ok and "disabled" in out, f"{ok} {out}")



def fill(b, field, text):
    ok, out, txt = b.ab("fill", field, text)
    return ok, out if ok else {"error": out}, txt


@check
def fill_says_what_the_field_reads(b):
    b.open("fill.html")
    ok, out, text = fill(b, "#name", "Kim Chulsoo")
    expect(ok and out.get("value") == "Kim Chulsoo" and "pause" not in out, f"{out} {text}")


@check
def fill_currency_sign_on_a_whole_number_is_taken(b):
    b.open("fill.html")
    ok, out, _ = fill(b, "#plain", "1250")
    expect(ok and out.get("value") == "$1250" and "pause" not in out, out)


@check
def fill_regrouped_digits_pause_unsure(b):
    b.open("fill.html")
    for field, shown in (("#us", "$174,250"), ("#eu", "174.250")):
        ok, out, _ = fill(b, field, "174250")
        expect(ok and out.get("value") == shown and "rewrote" in str(out.get("pause")), f"{field}: {out}")


@check
def fill_moved_point_dropped_sign_and_parentheses_are_errors(b):
    b.open("fill.html")
    for field, typed in (("#cents", "1250"), ("#unsigned", "-5"), ("#parens", "5")):
        ok, out, _ = fill(b, field, typed)
        expect(not ok and "did not take" in out["error"], f"{field}: {out}")


@check
def fill_keeps_a_mask_the_keys_made(b):
    b.open("fill.html")
    ok, out, _ = fill(b, "#phone", "01012345678")
    expect(ok and "rewrote" in str(out.get("pause")) and b.ev("phone.value") == "010-1234-5678", f"{out} {b.ev('phone.value')}")


@check
def fill_reads_again_after_the_page_settles(b):
    b.open("fill.html")
    ok, out, _ = fill(b, "#restored", "new")
    expect(not ok and "after settling" in out["error"] and '"old"' in out["error"], out)


@check
def fill_on_a_non_field_says_what_it_shows(b):
    b.open("fill.html")
    ok, out, _ = fill(b, "#app", "hello")
    expect(not ok and "0/500" in out["error"] and b.ev("'value' in app") is False, out)


@check
def fill_custom_element_through_its_own_setter(b):
    b.open("fill.html")
    ok, out, _ = fill(b, "#amount", "42")
    expect(ok and b.ev("amount.value") == "42", out)



def ran(rows):
    return [" ".join(r["command"][:2]) for r in rows]


@check
def batch_stops_after_typing_opens_a_list(b):
    b.open("combobox.html")
    rows = b.batch(["fill", "#city", "Seo"], ["click", "#search"])
    out = b.ev("out.textContent")
    expect(ran(rows) == ["fill #city"] and "pick one" in str(rows[0]["result"].get("pause")) and out == "0 0", f"{rows} {out}")


@check
def batch_reads_the_field_after_enter_picks_from_the_list(b):
    b.open("combobox.html")
    rows = b.batch(["fill", "#city", "Seo"], ["press", "ArrowDown"], ["press", "Enter"], ["click", "#save"])
    state = b.ev("city.value + ' ' + out.textContent")
    expect(ran(rows) == ["fill #city", "press ArrowDown", "press Enter"] and "Seoul" in str(rows[-1]["result"].get("pause")) and state == "Seoul 0 0", f"{rows} {state}")


@check
def batch_goes_on_when_enter_keeps_what_was_typed(b):
    b.open("combobox.html")
    rows = b.batch(["fill", "#city", "Seo"], ["press", "Enter"], ["click", "#search"])
    state = b.ev("city.value + ' ' + out.textContent")
    expect(len(rows) == 3 and state == "Seo 1 0", f"{rows} {state}")


@check
def batch_does_not_save_a_value_the_field_rewrote(b):
    b.open("fill.html")
    rows = b.batch(["fill", "#us", "1250"], ["click", "#save"])
    expect(ran(rows) == ["fill #us"] and b.ev("saved.textContent") == "0", rows)


@check
def batch_waits_for_the_page_between_steps(b):
    for button, field in (("#go", "#new"), ("#fetchgo", "#fetched")):
        b.open("settle.html")
        rows = b.batch(["click", button], ["fill", field, "1234"])
        expect(all(r["success"] for r in rows) and b.ev(f"document.querySelector('{field}').value") == "1234", rows)



@check
def click_that_opens_a_confirm_answers_cancel_and_says_so(b):
    b.open("dialog.html")
    ok, out, _ = b.ab("click", "#del", timeout=20)
    expect(ok and "Delete this draft?" in str(out.get("note")) and "Cancel" in str(out.get("note")) and b.ev("out.textContent") == "kept", out)
    ok, out, _ = b.ab("click", "#other", timeout=20)
    expect(ok and b.ev("out.textContent") == "other", out)


@check
def dialog_accept_answers_the_next_confirm_ok(b):
    b.open("dialog.html")
    rows = b.batch(["dialog", "accept"], ["click", "#del"], ["click", "#warn"], timeout=30)
    notes = " ".join(str(r["result"].get("note")) for r in rows if r["success"])
    expect(len(rows) == 3 and all(r["success"] for r in rows) and "answered OK" in notes and "Saved offline" in notes and b.ev("out.textContent") == "warned", rows)


@check
def batch_follows_a_popup_and_says_so(b):
    b.open("popup.html")
    rows = b.batch(["click", "#pop"], ["get", "title"], timeout=60)
    try:
        expect(len(rows) == 2 and "opened a popup" in str(rows[0]["result"].get("note")) and rows[1]["result"].get("title") == "Popup page", rows)
    finally:
        b.ab("eval", "window.close()")
        b.ab("get", "url")


LIGHT = ["network", "route", "*", "--abort", "--resource-type", "image,media,font"]
PICTURES = "JSON.stringify([...document.images].map((i) => i.naturalWidth))"


def pictures(b, want):
    got = None
    for _ in range(50):
        got = b.ev(PICTURES)
        if got == want:
            return
        time.sleep(0.1)
    raise AssertionError(f"picture widths: {got}, wanted {want}")


@check
def light_tab_shows_pictures_while_the_user_looks(b):
    held = os.path.join(b.tmp, "held")
    seen = os.path.join(held, b.env["ONDRA_BROWSER_SESSION"] + ".watched")
    b.ab("network", "unroute")
    ok, out, _ = b.ab(*LIGHT)
    expect(ok, out)
    try:
        b.open("pictures.html")
        pictures(b, "[0,0,0]")
        os.makedirs(held, exist_ok=True)
        open(seen, "w").close()
        b.open("pictures.html?seen")
        pictures(b, "[24,24,24]")
        os.remove(seen)
        b.open("pictures.html?left")
        pictures(b, "[0,0,0]")
    finally:
        if os.path.exists(seen):
            os.remove(seen)
        b.ab("network", "unroute")


@check
def light_tab_brings_blocked_pictures_back_without_a_reload(b):
    b.ab("network", "unroute")
    ok, out, _ = b.ab(*LIGHT)
    expect(ok, out)
    try:
        b.open("pictures.html")
        pictures(b, "[0,0,0]")
        b.ev("note.value = 'half typed'")
        ok, out, _ = b.ab("stream", "status")
        expect(ok and out.get("port"), out)
        with socket.create_connection(("127.0.0.1", out["port"]), timeout=15) as s:
            key = base64.b64encode(os.urandom(16)).decode()
            s.sendall(f"GET /?maxFps=1 HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n".encode())
            expect(b" 101 " in s.recv(4096), "the stream did not open")
            body = json.dumps({"type": "viewport", "width": 700, "height": 500}).encode()
            s.sendall(bytes([0x81, 0x80 | len(body)]) + bytes(4) + body)
            pictures(b, "[24,24,24]")
            expect(b.ev("note.value") == "half typed", "the page was loaded again")
        for _ in range(50):
            if b.ev("innerWidth") != 700:
                break
            time.sleep(0.1)
        b.open("pictures.html?left")
        pictures(b, "[0,0,0]")
    finally:
        b.ab("network", "unroute")


@check
def other_blocked_requests_stay_blocked_while_the_user_looks(b):
    held = os.path.join(b.tmp, "held")
    seen = os.path.join(held, b.env["ONDRA_BROWSER_SESSION"] + ".watched")
    os.makedirs(held, exist_ok=True)
    open(seen, "w").close()
    b.ab("network", "unroute")
    b.ab("network", "route", "*square.svg?a*", "--abort")
    try:
        b.open("pictures.html")
        pictures(b, "[0,24,24]")
    finally:
        os.remove(seen)
        b.ab("network", "unroute")


class Skip(Exception):
    pass


def browse_only(fn):
    def run(b):
        if not b.browse_bin:
            raise Skip("no --browse given")
        fn(b)

    run.__name__ = fn.__name__
    return check(run)


@browse_only
def browse_do_says_where_it_stopped_and_why(b):
    code, out = b.browse("open", f"{b.base}/fill.html")
    expect(code == 0, out)
    code, out = b.browse("do", "fill #us 1250", "click #save")
    expect(code == 0 and '⏸ fill #us 1250: typed "1250" into #us and the field rewrote it: it reads "$1,250"' in out
           and "stopped after step 1 of 2" in out and b.ev("saved.textContent") == "0", out)


@browse_only
def browse_do_shows_a_note(b):
    b.browse("open", f"{b.base}/click-menu.html")
    code, out = b.browse("do", "click #sort")
    expect(code == 0 and '→ click #sort: closed the open menu "Size" first' in out, out)


def main():
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    argv = sys.argv[1:]
    browse = None
    if "--browse" in argv:
        i = argv.index("--browse")
        browse = os.path.abspath(argv[i + 1])
        argv = argv[:i] + argv[i + 2:]
    tool, chrome, names = os.path.abspath(argv[0]), argv[1], argv[2:]
    run = Run(tool, chrome, browse)
    failed = []
    try:
        for fn in CHECKS:
            if names and not any(n in fn.__name__ for n in names):
                continue
            t = time.time()
            try:
                fn(run)
                print(f"ok    {fn.__name__} ({time.time() - t:.1f}s)", flush=True)
            except Skip as e:
                print(f"skip  {fn.__name__}: {e}", flush=True)
            except Exception as e:
                failed.append(fn.__name__)
                detail = str(e) if isinstance(e, AssertionError) else traceback.format_exc()
                print(f"FAIL  {fn.__name__} ({time.time() - t:.1f}s): {detail[:600]}", flush=True)
    finally:
        run.close()
    print(f"{len(failed)} failed" if failed else "all passed")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
