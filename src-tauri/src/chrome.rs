use std::cell::RefCell;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU16, AtomicU64, Ordering};
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use cef::*;
use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject, Bool, Imp, Sel};
use objc2::{msg_send, sel, Encode, MainThreadOnly};
use objc2_app_kit::{NSApp, NSView, NSWindow, NSWindowCollectionBehavior, NSWindowOrderingMode};
use objc2_foundation::{MainThreadMarker, NSPoint, NSRect, NSSize};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

const FRAMEWORK: &str = "Chromium Embedded Framework.framework";
const HOME: &str = "https://www.google.com";
pub const MARK: &str = "about:blank#ondra-tab-";

static APP: OnceLock<AppHandle> = OnceLock::new();
static PORT: AtomicU16 = AtomicU16::new(0);
static READY: AtomicBool = AtomicBool::new(false);
static STARTED: AtomicBool = AtomicBool::new(false);
static HANDLING: AtomicBool = AtomicBool::new(false);
static SEND_EVENT: OnceLock<usize> = OnceLock::new();
static NEXT: AtomicU64 = AtomicU64::new(1);
static CORNERS: std::sync::Mutex<Corners> = std::sync::Mutex::new(Corners { radius: 0.0, mask: 0, border: 0.0, edge: [0.0; 3], outside: [0.0; 3] });

#[derive(Clone, Serialize)]
struct PageState {
    url: String,
    loading: bool,
    space: String,
}

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Panel,
    Agent,
    Popup,
}

struct Tab {
    window: Window,
    view: Option<BrowserView>,
    kind: Kind,
    profile: String,
    docked: bool,
}

thread_local! {
    static TABS: RefCell<HashMap<String, Tab>> = RefCell::new(HashMap::new());
    static CONTEXTS: RefCell<HashMap<String, RequestContext>> = RefCell::new(HashMap::new());
    static SHOWN: RefCell<Option<String>> = const { RefCell::new(None) };
    static JOB: RefCell<Option<String>> = const { RefCell::new(None) };
    static PANES: RefCell<HashMap<String, Pane>> = RefCell::new(HashMap::new());
    static PANE_CAPS: RefCell<Vec<(u8, Retained<NSView>)>> = const { RefCell::new(Vec::new()) };
}

pub fn complete(dir: &std::path::Path) -> bool {
    dir.join(FRAMEWORK).join("Chromium Embedded Framework").exists() && dir.join("Ondra Helper.app/Contents/MacOS/Ondra Helper").is_file()
}

fn frameworks(app: &AppHandle) -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?.canonicalize().ok()?;
    let bundled = exe.parent()?.join("../Frameworks");
    if complete(&bundled) {
        return bundled.canonicalize().ok();
    }
    crate::components::path(app, "cef").and_then(|p| p.canonicalize().ok())
}

pub fn launch(app: &AppHandle) {
    if frameworks(app).is_some() {
        start(app);
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let until = Instant::now() + Duration::from_secs(6 * 60 * 60);
        while Instant::now() < until {
            if frameworks(&app).is_some() {
                let handle = app.clone();
                let _ = app.run_on_main_thread(move || {
                    start(&handle);
                });
                return;
            }
            std::thread::sleep(Duration::from_secs(5));
        }
    });
}

pub fn ready() -> bool {
    READY.load(Ordering::SeqCst)
}

pub fn port() -> Option<u16> {
    let p = PORT.load(Ordering::SeqCst);
    (ready() && p != 0).then_some(p)
}

extern "C-unwind" fn is_handling_send_event(_this: *mut AnyObject, _cmd: Sel) -> Bool {
    Bool::new(HANDLING.load(Ordering::SeqCst))
}

extern "C-unwind" fn set_handling_send_event(_this: *mut AnyObject, _cmd: Sel, value: Bool) {
    HANDLING.store(value.as_bool(), Ordering::SeqCst);
}

extern "C-unwind" fn send_event(this: *mut AnyObject, cmd: Sel, event: *mut AnyObject) {
    let was = HANDLING.swap(true, Ordering::SeqCst);
    if let Some(orig) = SEND_EVENT.get() {
        let f: extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject) = unsafe { std::mem::transmute(*orig) };
        f(this, cmd, event);
    }
    HANDLING.store(was, Ordering::SeqCst);
}

unsafe fn adopt_app_protocols(mtm: MainThreadMarker) {
    unsafe {
        let app = NSApp(mtm);
        let cls: &AnyClass = app.class();
        let cls_ptr = cls as *const AnyClass as *mut AnyClass;
        let b = <Bool as Encode>::ENCODING.to_string();
        let get_types = std::ffi::CString::new(format!("{b}@:")).unwrap();
        let set_types = std::ffi::CString::new(format!("v@:{b}")).unwrap();
        objc2::ffi::class_addMethod(cls_ptr, sel!(isHandlingSendEvent), std::mem::transmute::<_, Imp>(is_handling_send_event as extern "C-unwind" fn(_, _) -> _), get_types.as_ptr());
        objc2::ffi::class_addMethod(cls_ptr, sel!(setHandlingSendEvent:), std::mem::transmute::<_, Imp>(set_handling_send_event as extern "C-unwind" fn(_, _, _)), set_types.as_ptr());
        let method = objc2::ffi::class_getInstanceMethod(cls_ptr, sel!(sendEvent:));
        if !method.is_null() {
            if let Some(orig) = objc2::ffi::method_getImplementation(method) {
                let _ = SEND_EVENT.set(orig as usize);
                objc2::ffi::class_replaceMethod(cls_ptr, sel!(sendEvent:), std::mem::transmute::<_, Imp>(send_event as extern "C-unwind" fn(_, _, _)), c"v@:@".as_ptr());
            }
        }
        for name in [c"CrAppProtocol", c"CrAppControlProtocol", c"CefAppProtocol"] {
            let p = objc2::ffi::objc_getProtocol(name.as_ptr());
            if !p.is_null() {
                objc2::ffi::class_addProtocol(cls_ptr, p);
            }
        }
    }
}

struct Pump {
    due: Mutex<Option<Instant>>,
    wake: Condvar,
    queued: AtomicBool,
}

fn pump() -> &'static Pump {
    static P: OnceLock<Pump> = OnceLock::new();
    P.get_or_init(|| Pump { due: Mutex::new(None), wake: Condvar::new(), queued: AtomicBool::new(false) })
}

fn schedule(delay_ms: i64) {
    let p = pump();
    let at = Instant::now() + Duration::from_millis(delay_ms.max(0) as u64);
    let mut due = p.due.lock().unwrap();
    if due.is_none_or(|d| at < d) {
        *due = Some(at);
        p.wake.notify_one();
    }
}

fn run_pump(app: AppHandle) {
    std::thread::spawn(move || {
        let p = pump();
        let most = Duration::from_millis(33);
        loop {
            let mut due = p.due.lock().unwrap();
            let now = Instant::now();
            let wait = due.map(|d| d.saturating_duration_since(now)).unwrap_or(most).min(most);
            if !wait.is_zero() {
                due = p.wake.wait_timeout(due, wait).unwrap().0;
                if due.is_some_and(|d| d > Instant::now()) {
                    continue;
                }
            }
            *due = None;
            drop(due);
            if p.queued.swap(true, Ordering::SeqCst) {
                continue;
            }
            let _ = app.run_on_main_thread(|| {
                pump().queued.store(false, Ordering::SeqCst);
                do_message_loop_work();
            });
        }
    });
}

wrap_app! {
    struct OndraChrome {}

    impl App {
        fn on_before_command_line_processing(&self, _process_type: Option<&CefString>, command_line: Option<&mut CommandLine>) {
            let Some(cl) = command_line else { return };
            if cfg!(debug_assertions) {
                cl.append_switch(Some(&CefString::from("use-mock-keychain")));
            }
            for s in ["disable-backgrounding-occluded-windows", "disable-renderer-backgrounding", "disable-background-timer-throttling", "disable-session-crashed-bubble", "hide-crash-restore-bubble", "no-default-browser-check", "no-first-run", "enable-unsafe-extension-debugging", "remote-allow-origins=*"] {
                match s.split_once('=') {
                    Some((k, v)) => cl.append_switch_with_value(Some(&CefString::from(k)), Some(&CefString::from(v))),
                    None => cl.append_switch(Some(&CefString::from(s))),
                }
            }
            let name = CefString::from("disable-features");
            let had = CefString::from(&cl.switch_value(Some(&name))).to_string();
            let off = [had.as_str(), "MachPortRendezvousValidatePeerRequirements,MachPortRendezvousEnforcePeerRequirements,GatherProcessRequirementMetrics"].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(",");
            cl.append_switch_with_value(Some(&name), Some(&CefString::from(off.as_str())));
        }

        fn browser_process_handler(&self) -> Option<BrowserProcessHandler> {
            Some(Process::new())
        }
    }
}

wrap_browser_process_handler! {
    struct Process {}

    impl BrowserProcessHandler {
        fn on_context_initialized(&self) {
            READY.store(true, Ordering::SeqCst);
        }

        fn on_schedule_message_pump_work(&self, delay_ms: i64) {
            schedule(delay_ms);
        }
    }
}

fn emit(space: &str, url: String, loading: bool) {
    if let Some(app) = APP.get() {
        let _ = app.emit("inbrowser-page", PageState { url, loading, space: space.to_string() });
    }
}

fn url_of(browser: &Browser) -> String {
    browser.main_frame().map(|f| CefString::from(&f.url()).to_string()).unwrap_or_default()
}

fn is_shown(key: &str) -> bool {
    SHOWN.with(|s| s.borrow().as_deref() == Some(key))
}

wrap_display_handler! {
    struct Shown {
        key: String,
        space: String,
    }

    impl DisplayHandler {
        fn on_console_message(&self, _browser: Option<&mut Browser>, _level: LogSeverity, message: Option<&CefString>, _source: Option<&CefString>, _line: ::std::os::raw::c_int) -> ::std::os::raw::c_int {
            let text = message.map(|m| m.to_string()).unwrap_or_default();
            if let Some(rest) = text.strip_prefix(REC_MARK) {
                if let (true, Some(app)) = (RECORDING.load(Ordering::SeqCst) && self.key.starts_with("panel:"), APP.get()) {
                    let _ = app.emit("inbrowser-rec", serde_json::json!({ "space": self.space, "step": rest }));
                }
                return 1;
            }
            if let Some(rest) = text.strip_prefix(LOGIN_MARK) {
                if let (Some(profile), Some(app), Ok(v)) = (self.key.strip_prefix("panel:"), APP.get(), serde_json::from_str::<serde_json::Value>(rest)) {
                    let s = |k: &str| v.get(k).and_then(serde_json::Value::as_str).unwrap_or_default().to_string();
                    crate::chrome_data::offer_login(app, &self.space, profile, &s("o"), &s("u"), &s("p"));
                }
                return 1;
            }
            let Some(rest) = text.strip_prefix(FIND_MARK) else { return 0 };
            let (count, active) = rest.split_once('/').map(|(a, b)| (a.parse().unwrap_or(0), b.parse().unwrap_or(0))).unwrap_or((0, 0));
            if let Some(app) = APP.get() {
                let _ = app.emit("inbrowser-found", Found { space: self.space.clone(), count, active });
            }
            1
        }

        fn on_address_change(&self, _browser: Option<&mut Browser>, frame: Option<&mut Frame>, url: Option<&CefString>) {
            if is_shown(&self.key) && frame.is_some_and(|f| f.is_main() != 0) {
                emit(&self.space, url.map(|u| u.to_string()).unwrap_or_default(), false);
            }
        }
    }
}

wrap_load_handler! {
    struct Loads {
        key: String,
        space: String,
    }

    impl LoadHandler {
        fn on_load_end(&self, _browser: Option<&mut Browser>, frame: Option<&mut Frame>, _http_status_code: ::std::os::raw::c_int) {
            let Some(f) = frame else { return };
            if f.is_main() != 0 && self.key.starts_with("panel:") {
                f.execute_java_script(Some(&CefString::from(LOGIN_JS)), None, 0);
                if RECORDING.load(Ordering::SeqCst) {
                    f.execute_java_script(Some(&CefString::from(REC_JS)), None, 0);
                }
            }
        }

        fn on_loading_state_change(&self, browser: Option<&mut Browser>, is_loading: ::std::os::raw::c_int, _can_go_back: ::std::os::raw::c_int, _can_go_forward: ::std::os::raw::c_int) {
            let Some(b) = browser else { return };
            if is_loading == 0 {
                settle(b);
            }
            if is_shown(&self.key) {
                emit(&self.space, url_of(b), is_loading != 0);
            }
        }
    }
}

const FIND_MARK: &str = "\u{1}ondra-find:";
const LOGIN_MARK: &str = "\u{1}ondra-login:";
const REC_MARK: &str = "\u{1}ondra-rec:";
static RECORDING: AtomicBool = AtomicBool::new(false);

const REC_JS: &str = r#"(() => {
  if (window.__ondraRec) { window.__ondraRec = 1; return; }
  window.__ondraRec = 1;
  const send = (o) => window.__ondraRec === 1 && console.log("\u0001ondra-rec:" + JSON.stringify(o));
  const clean = (s) => (s || "").replace(/\s+/g, " ").trim().slice(0, 80);
  const labelOf = (i) => {
    const byFor = i.id && document.querySelector('label[for="' + CSS.escape(i.id) + '"]');
    const wrap = i.closest && i.closest("label");
    return clean((byFor && byFor.innerText) || (wrap && wrap.innerText) || i.getAttribute("aria-label") || i.placeholder || i.name || i.type);
  };
  const textOf = (el) => clean(el.getAttribute("aria-label") || el.innerText || el.value || el.title || el.getAttribute("alt") || labelOf(el));
  const roleOf = (el) => el.getAttribute("role") || { A: "link", BUTTON: "button", SUMMARY: "button", LABEL: "label" }[el.tagName] || (el.tagName === "INPUT" ? el.type : "element");
  const typing = "input:not([type]),input[type=text],input[type=email],input[type=password],input[type=search],input[type=tel],input[type=url],input[type=number],textarea,[contenteditable=true]";
  const typed = (i) => send({ t: "type", label: labelOf(i), value: i.type === "password" ? "" : String(i.value || "").slice(0, 200), secret: i.type === "password" });
  addEventListener("click", (e) => {
    const t = e.target;
    if (!t || !t.closest || t.closest(typing)) return;
    const el = t.closest("a,button,summary,label,[role=button],[role=link],[role=tab],[role=menuitem],[role=option],[role=checkbox],[role=switch],input,select") || (getComputedStyle(t).cursor === "pointer" ? t : null);
    if (!el || el.tagName === "SELECT") return;
    send({ t: "click", label: textOf(el), role: roleOf(el) });
  }, true);
  addEventListener("change", (e) => {
    const i = e.target;
    if (!i || !i.matches) return;
    if (i.tagName === "SELECT") return send({ t: "select", label: labelOf(i), value: clean((i.selectedOptions[0] || {}).text || i.value) });
    if (i.matches(typing)) typed(i);
  }, true);
  addEventListener("keydown", (e) => {
    const i = e.target;
    if (e.key !== "Enter" || !i || !i.matches || !i.matches(typing)) return;
    typed(i);
    send({ t: "key", key: "Enter", label: labelOf(i) });
  }, true);
})()"#;

const LOGIN_JS: &str = r#"(() => {
  if (window.__ondraLogin || !/^https?:$/.test(location.protocol)) return;
  window.__ondraLogin = 1;
  let last = 0;
  const shown = (i) => i.offsetParent !== null || i.getClientRects().length > 0;
  const grab = (root) => {
    const scope = root && root.querySelectorAll ? root : document;
    const pw = [...scope.querySelectorAll("input[type=password]")].find((i) => i.value);
    if (!pw || Date.now() - last < 2000) return;
    const fields = [...(pw.form || document).querySelectorAll("input")].filter((i) => /^(text|email|tel)$/.test(i.type) && i.value && shown(i));
    const before = fields.filter((i) => i.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING);
    const user = (before.pop() || fields[0] || { value: "" }).value;
    last = Date.now();
    console.log("\u0001ondra-login:" + JSON.stringify({ o: location.origin, u: user, p: pw.value }));
  };
  const words = /log ?in|sign ?in|continue|next|submit|로그인|계속|다음|확인|가입/i;
  addEventListener("submit", (e) => grab(e.target), true);
  addEventListener("click", (e) => {
    const b = e.target && e.target.closest && e.target.closest("button,input[type=submit],[role=button]");
    if (!b) return;
    const submits = b.type === "submit" || (b.tagName === "BUTTON" && !b.getAttribute("type") && b.form);
    if (submits || words.test(b.innerText || b.value || b.getAttribute("aria-label") || "")) setTimeout(() => grab(b.form || null), 0);
  }, true);
  addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target && e.target.type === "password") grab(e.target.form || null); }, true);
})()"#;

const REVIVE_SWIFT: &str = include_str!("../helpers/browser/Revive.swift");

const FIND_JS: &str = r#"(() => {
  const q = __Q__, step = __STEP__;
  const S = window.__ondraFind || (window.__ondraFind = { q: "", ranges: [], i: -1, sheet: null });
  const H = CSS.highlights;
  const say = () => console.log("\u0001ondra-find:" + S.ranges.length + "/" + (S.ranges.length ? S.i + 1 : 0));
  if (!q) { H && (H.delete("ondra-find"), H.delete("ondra-find-now")); S.q = ""; S.ranges = []; S.i = -1; return; }
  if (!S.sheet && H) {
    S.sheet = new CSSStyleSheet();
    S.sheet.replaceSync("::highlight(ondra-find){background:rgba(255,213,0,.45)} ::highlight(ondra-find-now){background:rgb(255,150,0);color:#000}");
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, S.sheet];
  }
  if (S.q !== q || step === 0) {
    const needle = q.toLowerCase(), found = [];
    const walk = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => { const p = n.parentElement; if (!p || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(p.tagName)) return 2; return p.getClientRects().length ? 1 : 2; },
    });
    for (let n; (n = walk.nextNode()) && found.length < 5000; ) {
      const hay = n.data.toLowerCase();
      for (let at = hay.indexOf(needle); at >= 0 && found.length < 5000; at = hay.indexOf(needle, at + needle.length)) {
        const r = new Range(); r.setStart(n, at); r.setEnd(n, at + needle.length); found.push(r);
      }
    }
    S.q = q; S.ranges = found; S.i = found.length ? 0 : -1;
  } else if (S.ranges.length) {
    S.i = (S.i + step + S.ranges.length) % S.ranges.length;
  }
  if (H) {
    H.set("ondra-find", new Highlight(...S.ranges));
    S.ranges.length ? H.set("ondra-find-now", new Highlight(S.ranges[S.i])) : H.delete("ondra-find-now");
  }
  const now = S.ranges[S.i];
  if (now) (now.startContainer.parentElement || document.body).scrollIntoView({ block: "center", inline: "nearest" });
  say();
})()"#;

#[derive(Clone, serde::Serialize)]
struct Found {
    space: String,
    count: i32,
    active: i32,
}

static PROXY_AUTH: std::sync::Mutex<Vec<(String, String, String)>> = std::sync::Mutex::new(Vec::new());

wrap_request_handler! {
    struct ProxyAuth {}

    impl RequestHandler {
        fn auth_credentials(&self, _browser: Option<&mut Browser>, _origin_url: Option<&CefString>, is_proxy: ::std::os::raw::c_int, host: Option<&CefString>, port: ::std::os::raw::c_int, _realm: Option<&CefString>, _scheme: Option<&CefString>, callback: Option<&mut AuthCallback>) -> ::std::os::raw::c_int {
            if is_proxy == 0 {
                return 0;
            }
            let at = format!("{}:{port}", host.map(|h| h.to_string()).unwrap_or_default().to_ascii_lowercase());
            let found = PROXY_AUTH.lock().ok().and_then(|l| l.iter().find(|(h, _, _)| *h == at).map(|(_, u, p)| (u.clone(), p.clone())));
            match (found, callback) {
                (Some((user, pass)), Some(cb)) => {
                    cb.cont(Some(&CefString::from(user.as_str())), Some(&CefString::from(pass.as_str())));
                    1
                }
                _ => 0,
            }
        }
    }
}

pub struct ProxySetting {
    pub server: Option<String>,
    pub auth: Option<(String, String, String)>,
}

fn apply_proxy(rc: &RequestContext, server: Option<&str>) -> Result<(), String> {
    let dict = dictionary_value_create().ok_or("설정을 만들 수 없어요")?;
    let s = |v: &str| CefString::from(v);
    match server {
        Some(server) => {
            dict.set_string(Some(&s("mode")), Some(&s("fixed_servers")));
            dict.set_string(Some(&s("server")), Some(&s(server)));
        }
        None => {
            dict.set_string(Some(&s("mode")), Some(&s("system")));
        }
    }
    let mut value = value_create().ok_or("설정을 만들 수 없어요")?;
    let mut dict = dict;
    value.set_dictionary(Some(&mut dict));
    let mut err = CefString::from(" ");
    if rc.set_preference(Some(&s("proxy")), Some(&mut value), Some(&mut err)) == 0 {
        return Err(format!("프록시를 바꾸지 못했어요: {}", err.to_string().trim()));
    }
    Ok(())
}

pub fn set_proxy(app: &AppHandle, profile: String, setting: ProxySetting) -> Result<(), String> {
    if let (Some((host, user, pass)), Ok(mut list)) = (setting.auth.clone(), PROXY_AUTH.lock()) {
        list.retain(|(h, _, _)| *h != host);
        list.push((host, user, pass));
    }
    if profile != "home" && !inited().lock().is_ok_and(|s| s.contains(&profile)) {
        return Ok(());
    }
    on_main(app, move || {
        let rc = context(&profile).ok_or("브라우저 계정을 열 수 없어요")?;
        apply_proxy(&rc, setting.server.as_deref())
    })?
}

wrap_keyboard_handler! {
    struct Keys {
        key: String,
        space: String,
    }

    impl KeyboardHandler {
        fn on_pre_key_event(&self, _browser: Option<&mut Browser>, event: Option<&KeyEvent>, _os_event: *mut u8, _is_keyboard_shortcut: Option<&mut ::std::os::raw::c_int>) -> ::std::os::raw::c_int {
            let Some(e) = event else { return 0 };
            let command = e.modifiers & (1 << 7) != 0;
            if !command || e.windows_key_code != 0x46 || !is_shown(&self.key) || e.type_ != KeyEventType::RAWKEYDOWN {
                return 0;
            }
            if let Some(app) = APP.get() {
                let _ = app.emit("inbrowser-find", self.space.clone());
            }
            1
        }
    }
}

wrap_client! {
    struct TabClient {
        key: String,
        space: String,
    }

    impl Client {
        fn request_handler(&self) -> Option<RequestHandler> {
            Some(ProxyAuth::new())
        }

        fn keyboard_handler(&self) -> Option<KeyboardHandler> {
            Some(Keys::new(self.key.clone(), self.space.clone()))
        }

        fn display_handler(&self) -> Option<DisplayHandler> {
            Some(Shown::new(self.key.clone(), self.space.clone()))
        }

        fn load_handler(&self) -> Option<LoadHandler> {
            Some(Loads::new(self.key.clone(), self.space.clone()))
        }
    }
}

wrap_window_delegate! {
    struct TabWindow {
        view: RefCell<Option<BrowserView>>,
        visible: bool,
        hidden: bool,
    }

    impl ViewDelegate {}

    impl PanelDelegate {}

    impl WindowDelegate {
        fn on_window_created(&self, window: Option<&mut Window>) {
            let held = self.view.borrow();
            let (Some(window), Some(view)) = (window, held.as_ref()) else { return };
            let mut v = View::from(view);
            window.add_child_view(Some(&mut v));
            if self.hidden {
                if let Some(win) = ns_window_of(window) {
                    conceal_ns(&win);
                }
            }
        }

        fn on_window_destroyed(&self, _window: Option<&mut Window>) {
            self.view.borrow_mut().take();
        }

        fn is_frameless(&self, _window: Option<&mut Window>) -> ::std::os::raw::c_int {
            (!self.visible) as _
        }

        fn initial_show_state(&self, _window: Option<&mut Window>) -> ShowState {
            ShowState::HIDDEN
        }

        fn initial_bounds(&self, _window: Option<&mut Window>) -> Rect {
            if self.visible { Rect { x: 0, y: 0, width: 520, height: 680 } } else { Rect { x: -20000, y: -20000, width: 1280, height: 820 } }
        }

        fn can_close(&self, _window: Option<&mut Window>) -> ::std::os::raw::c_int {
            let view = self.view.borrow();
            match view.as_ref().and_then(|v| v.browser()).and_then(|b| b.host()) {
                Some(host) => host.try_close_browser(),
                None => 1,
            }
        }

        fn window_runtime_style(&self) -> RuntimeStyle {
            RuntimeStyle::CHROME
        }
    }
}

wrap_browser_view_delegate! {
    struct TabView {
        key: String,
        space: String,
        profile: String,
        agent: bool,
    }

    impl ViewDelegate {}

    impl BrowserViewDelegate {
        fn on_popup_browser_view_created(&self, _browser_view: Option<&mut BrowserView>, popup: Option<&mut BrowserView>, _is_devtools: ::std::os::raw::c_int) -> ::std::os::raw::c_int {
            let Some(popup) = popup.cloned() else { return 0 };
            let key = format!("{}~{}", self.key, NEXT.fetch_add(1, Ordering::SeqCst));
            let visible = !self.agent;
            let mut d = TabWindow::new(RefCell::new(Some(popup.clone())), visible, !visible);
            let Some(window) = window_create_top_level(Some(&mut d)) else { return 0 };
            TABS.with(|t| t.borrow_mut().insert(key, Tab { window: window.clone(), view: Some(popup), kind: if visible { Kind::Popup } else { Kind::Agent }, profile: self.profile.clone(), docked: false }));
            if visible {
                present_popup(&window);
            } else {
                park(&window);
            }
            1
        }

        fn browser_runtime_style(&self) -> RuntimeStyle {
            RuntimeStyle::CHROME
        }

        fn chrome_toolbar_type(&self, _browser_view: Option<&mut BrowserView>) -> ChromeToolbarType {
            if self.agent { ChromeToolbarType::LOCATION } else { ChromeToolbarType::NORMAL }
        }
    }
}

fn forget_sessions(profile: &std::path::Path) {
    for d in ["Sessions", "Sessions_Encrypted"] {
        let _ = std::fs::remove_dir_all(profile.join(d));
    }
}

fn start_in_default(root: &std::path::Path) {
    let file = root.join("Local State");
    let Some(mut state) = std::fs::read(&file).ok().and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok()) else { return };
    let Some(profile) = state.get_mut("profile").and_then(|p| p.as_object_mut()) else { return };
    profile.insert("last_used".into(), "Default".into());
    profile.insert("last_active_profiles".into(), serde_json::json!([]));
    if let Some(cache) = profile.get_mut("info_cache").and_then(|c| c.as_object_mut()) {
        cache.retain(|k, _| k == "Default" || root.join(k).is_dir());
    }
    if let Ok(bytes) = serde_json::to_vec(&state) {
        let _ = std::fs::write(&file, bytes);
    }
}

pub fn profile_dir(app: &AppHandle, profile: &str) -> PathBuf {
    let root = profiles_dir(app);
    if profile == "home" { root.join("Default") } else { root.join(profile) }
}

pub fn extensions_dir(app: &AppHandle) -> PathBuf {
    profiles_dir(app).join("extensions")
}

pub fn installed_extensions(app: &AppHandle) -> Vec<PathBuf> {
    let Ok(rd) = std::fs::read_dir(extensions_dir(app)) else { return vec![] };
    let mut out: Vec<PathBuf> = rd.flatten().map(|e| e.path()).filter(|p| p.join("manifest.json").is_file() && !p.join(".off").exists()).collect();
    out.sort();
    out
}

fn profiles_dir(app: &AppHandle) -> PathBuf {
    crate::engine::data_dir(app).join("chrome")
}

fn inited() -> &'static Mutex<std::collections::HashSet<String>> {
    static S: OnceLock<Mutex<std::collections::HashSet<String>>> = OnceLock::new();
    S.get_or_init(Default::default)
}

wrap_request_context_handler! {
    struct Inited {
        profile: String,
    }

    impl RequestContextHandler {
        fn on_request_context_initialized(&self, request_context: Option<&mut RequestContext>) {
            if let (Some(rc), Some(app)) = (request_context, APP.get()) {
                if let Some(p) = crate::chrome_profiles::proxy_setting(app, &self.profile) {
                    let _ = apply_proxy(rc, p.server.as_deref());
                    if let (Some(auth), Ok(mut list)) = (p.auth, PROXY_AUTH.lock()) {
                        list.retain(|(h, _, _)| *h != auth.0);
                        list.push(auth);
                    }
                }
            }
            if let Ok(mut s) = inited().lock() {
                s.insert(self.profile.clone());
            }
        }
    }
}

fn prepare(app: &AppHandle, profile: &str) -> Result<(), String> {
    if profile == "home" || inited().lock().is_ok_and(|s| s.contains(profile)) {
        return Ok(());
    }
    let p = profile.to_string();
    on_main(app, move || {
        context(&p);
    })?;
    let until = Instant::now() + Duration::from_secs(15);
    while Instant::now() < until {
        if inited().lock().is_ok_and(|s| s.contains(profile)) {
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(30));
    }
    Err("브라우저 계정을 여는 데 오래 걸려요".into())
}

fn context(profile: &str) -> Option<RequestContext> {
    let key = profile.to_string();
    if key == "home" {
        return request_context_get_global_context();
    }
    CONTEXTS.with(|c| {
        if let Some(rc) = c.borrow().get(&key) {
            return Some(rc.clone());
        }
        let app = APP.get()?;
        let dir = profiles_dir(app).join(&key);
        let _ = std::fs::create_dir_all(&dir);
        forget_sessions(&dir);
        let settings = RequestContextSettings { cache_path: CefString::from(dir.to_string_lossy().as_ref()), persist_session_cookies: 1, ..Default::default() };
        let mut handler = Inited::new(key.clone());
        let rc = request_context_create_context(Some(&settings), Some(&mut handler))?;
        c.borrow_mut().insert(key, rc.clone());
        Some(rc)
    })
}

fn ns_window_of(window: &Window) -> Option<Retained<NSWindow>> {
    let handle = window.window_handle();
    if handle.is_null() {
        return None;
    }
    let view: &NSView = unsafe { &*(handle as *const NSView) };
    view.window()
}

fn main_ns_window(app: &AppHandle) -> Option<Retained<NSWindow>> {
    let w = app.get_window("main")?;
    let ptr = w.ns_window().ok()?;
    unsafe { Retained::retain(ptr as *mut NSWindow) }
}

fn quietly(f: impl FnOnce()) {
    let Some(mtm) = MainThreadMarker::new() else { return f() };
    let app = NSApp(mtm);
    let key = app.keyWindow();
    let active = app.isActive();
    f();
    if let Some(k) = key {
        if active {
            k.makeKeyWindow();
        }
    }
}

fn conceal_ns(win: &NSWindow) {
    if let Some(parent) = win.parentWindow() {
        parent.removeChildWindow(win);
    }
    win.setAlphaValue(0.0);
    win.setIgnoresMouseEvents(true);
    win.setExcludedFromWindowsMenu(true);
    win.setCollectionBehavior(NSWindowCollectionBehavior::Transient | NSWindowCollectionBehavior::IgnoresCycle);
    win.setFrameOrigin(NSPoint::new(-20000.0, -20000.0));
}

fn park(window: &Window) {
    if let Some(win) = ns_window_of(window) {
        conceal_ns(&win);
    }
    quietly(|| window.show());
    if let Some(win) = ns_window_of(window) {
        conceal_ns(&win);
        win.orderBack(None);
    }
}

fn settled() -> &'static Mutex<std::collections::HashSet<i32>> {
    static S: OnceLock<Mutex<std::collections::HashSet<i32>>> = OnceLock::new();
    S.get_or_init(Default::default)
}

fn settle(b: &Browser) {
    let id = b.identifier();
    if let Ok(mut s) = settled().lock() {
        s.insert(id);
    }
    TABS.with(|t| {
        let Ok(tabs) = t.try_borrow() else { return };
        for tab in tabs.values() {
            if tab.kind == Kind::Agent && !tab.docked && tab.view.as_ref().and_then(|v| v.browser()).is_some_and(|x| x.identifier() == id) {
                if let Some(win) = ns_window_of(&tab.window) {
                    conceal_ns(&win);
                }
            }
        }
    });
}

pub fn is_settled(app: &AppHandle, key: &str) -> bool {
    let key = key.to_string();
    on_main(app, move || {
        let id = TABS.with(|t| t.borrow().get(&key).and_then(|tab| tab.view.as_ref()?.browser()).map(|b| b.identifier()));
        id.is_some_and(|id| settled().lock().is_ok_and(|s| s.contains(&id)))
    })
    .unwrap_or(false)
}

fn present_popup(window: &Window) {
    let Some(app) = APP.get() else { return window.show() };
    window.show();
    let (Some(main), Some(win)) = (main_ns_window(app), ns_window_of(window)) else { return };
    let m = main.frame();
    let f = win.frame();
    win.setFrameOrigin(NSPoint::new(m.origin.x + (m.size.width - f.size.width) / 2.0, m.origin.y + (m.size.height - f.size.height) / 2.0));
    unsafe { main.addChildWindow_ordered(&win, NSWindowOrderingMode::Above) };
}

fn set_muted(tab: &Tab, on: bool) {
    if let Some(host) = tab.view.as_ref().and_then(|v| v.browser()).and_then(|b| b.host()) {
        host.set_audio_muted(on as ::std::os::raw::c_int);
    }
}

pub fn quiet_agent_tab(app: &AppHandle, key: String) {
    let _ = on_main(app, move || {
        TABS.with(|t| {
            if let Some(tab) = t.borrow().get(&key).filter(|tab| tab.kind == Kind::Agent && !tab.docked) {
                set_muted(tab, true);
            }
        })
    });
}

pub fn agent_tab_shown(app: &AppHandle, key: String) -> bool {
    on_main(app, move || TABS.with(|t| t.borrow().get(&key).is_some_and(|tab| tab.docked))).unwrap_or(false)
}

fn dock(app: &AppHandle, key: &str, tab: &mut Tab, x: f64, y: f64, w: f64, h: f64) {
    let Some(main) = main_ns_window(app) else { return };
    let Some(content) = main.contentView() else { return };
    let ch = content.frame().size.height;
    let local = NSRect::new(NSPoint::new(x, ch - y - h), NSSize::new(w.max(1.0), h.max(1.0)));
    let screen = main.convertRectToScreen(local);
    if tab.kind == Kind::Panel && !tab.docked {
        tab.window.show();
    }
    let Some(win) = ns_window_of(&tab.window) else { return };
    win.setFrame_display(screen, true);
    if tab.docked && win.alphaValue() < 1.0 {
        win.setAlphaValue(1.0);
        win.setIgnoresMouseEvents(false);
    }
    if !tab.docked {
        win.setAlphaValue(1.0);
        win.setIgnoresMouseEvents(false);
        unsafe { main.addChildWindow_ordered(&win, NSWindowOrderingMode::Above) };
        tab.docked = true;
        if tab.kind == Kind::Agent {
            set_muted(tab, false);
        }
    }
    place_caps(app, key, &win);
}

#[derive(Clone, Copy, PartialEq, Default)]
struct Corners {
    radius: f64,
    mask: u8,
    border: f64,
    edge: [f64; 3],
    outside: [f64; 3],
}

thread_local! {
    static CAPS: RefCell<Vec<(u8, Retained<NSWindow>)>> = const { RefCell::new(Vec::new()) };
    static CAP_OWNER: RefCell<Option<String>> = const { RefCell::new(None) };
}

fn corners() -> Corners {
    CORNERS.lock().map(|c| *c).unwrap_or_default()
}

fn cap_image(c: &Corners, bit: u8) -> *mut AnyObject {
    let r = c.radius;
    let (cx, cy) = match bit {
        1 => (r, r),
        2 => (0.0, r),
        4 => (r, 0.0),
        _ => (0.0, 0.0),
    };
    let c = *c;
    let draw = block2::RcBlock::new(move |rect: NSRect| -> Bool {
        unsafe {
            let Some(color) = AnyClass::get(c"NSColor") else { return Bool::NO };
            let Some(path) = AnyClass::get(c"NSBezierPath") else { return Bool::NO };
            let Some(gc) = AnyClass::get(c"NSGraphicsContext") else { return Bool::NO };
            let fill = |rgb: [f64; 3]| {
                let col: *mut AnyObject = msg_send![color, colorWithSRGBRed: rgb[0], green: rgb[1], blue: rgb[2], alpha: 1.0f64];
                let _: () = msg_send![col, setFill];
            };
            let oval = |radius: f64| -> *mut AnyObject { msg_send![path, bezierPathWithOvalInRect: NSRect::new(NSPoint::new(cx - radius, cy - radius), NSSize::new(radius * 2.0, radius * 2.0))] };
            fill(c.outside);
            let _: () = msg_send![path, fillRect: rect];
            if c.border > 0.0 {
                fill(c.edge);
                let _: () = msg_send![oval(c.radius + c.border), fill];
            }
            let ctx: *mut AnyObject = msg_send![gc, currentContext];
            let _: () = msg_send![ctx, setCompositingOperation: 0usize];
            let _: () = msg_send![oval(c.radius), fill];
        }
        Bool::YES
    });
    unsafe {
        let Some(image) = AnyClass::get(c"NSImage") else { return std::ptr::null_mut() };
        msg_send![image, imageWithSize: NSSize::new(r, r), flipped: false, drawingHandler: &*draw]
    }
}

fn make_cap(mtm: MainThreadMarker) -> Retained<NSWindow> {
    let win = unsafe {
        NSWindow::initWithContentRect_styleMask_backing_defer(
            NSWindow::alloc(mtm),
            NSRect::new(NSPoint::new(-20000.0, -20000.0), NSSize::new(12.0, 12.0)),
            objc2_app_kit::NSWindowStyleMask::Borderless,
            objc2_app_kit::NSBackingStoreType::Buffered,
            false,
        )
    };
    unsafe {
        win.setReleasedWhenClosed(false);
        let _: () = msg_send![&*win, setOpaque: false];
        if let Some(color) = AnyClass::get(c"NSColor") {
            let clear: *mut AnyObject = msg_send![color, clearColor];
            let _: () = msg_send![&*win, setBackgroundColor: clear];
        }
        let _: () = msg_send![&*win, setHasShadow: false];
    }
    win.setIgnoresMouseEvents(true);
    if let Some(view) = win.contentView() {
        view.setWantsLayer(true);
    }
    win
}

fn place_caps(app: &AppHandle, key: &str, chrome: &NSWindow) {
    let c = corners();
    let Some(mtm) = MainThreadMarker::new() else { return };
    let Some(main) = main_ns_window(app) else { return };
    CAP_OWNER.with(|o| *o.borrow_mut() = Some(key.to_string()));
    CAPS.with(|caps| {
        let mut caps = caps.borrow_mut();
        for (bit, win) in caps.iter() {
            if c.mask & bit == 0 || c.radius <= 0.0 {
                win.setAlphaValue(0.0);
            }
        }
        if c.radius <= 0.0 {
            return;
        }
        let f = chrome.frame();
        let r = c.radius;
        for bit in [1u8, 2, 4, 8] {
            if c.mask & bit == 0 {
                continue;
            }
            let at = match bit {
                1 => NSPoint::new(f.origin.x, f.origin.y),
                2 => NSPoint::new(f.origin.x + f.size.width - r, f.origin.y),
                4 => NSPoint::new(f.origin.x, f.origin.y + f.size.height - r),
                _ => NSPoint::new(f.origin.x + f.size.width - r, f.origin.y + f.size.height - r),
            };
            if !caps.iter().any(|(b, _)| *b == bit) {
                caps.push((bit, make_cap(mtm)));
            }
            let Some((_, win)) = caps.iter().find(|(b, _)| *b == bit) else { continue };
            unsafe {
                if let Some(view) = win.contentView() {
                    let layer: *mut AnyObject = msg_send![&*view, layer];
                    if !layer.is_null() {
                        let image = cap_image(&c, bit);
                        let _: () = msg_send![layer, setContents: image];
                        let _: () = msg_send![layer, setContentsScale: chrome.backingScaleFactor()];
                    }
                }
            }
            win.setFrame_display(NSRect::new(at, NSSize::new(r, r)), true);
            win.setAlphaValue(chrome.alphaValue());
            if win.parentWindow().is_none() {
                unsafe { main.addChildWindow_ordered(win, NSWindowOrderingMode::Above) };
            }
            win.orderWindow_relativeTo(NSWindowOrderingMode::Above, chrome.windowNumber());
        }
    });
}

fn caps_alpha(key: &str, alpha: f64) {
    if CAP_OWNER.with(|o| o.borrow().as_deref() != Some(key)) {
        return;
    }
    CAPS.with(|caps| {
        let mask = corners().mask;
        for (bit, win) in caps.borrow().iter() {
            win.setAlphaValue(if mask & bit != 0 { alpha } else { 0.0 });
        }
    });
}

fn caps_off(key: &str) {
    if CAP_OWNER.with(|o| o.borrow().as_deref() != Some(key)) {
        return;
    }
    CAPS.with(|caps| {
        for (_, win) in caps.borrow().iter() {
            win.setAlphaValue(0.0);
            if let Some(parent) = win.parentWindow() {
                parent.removeChildWindow(win);
            }
            win.orderOut(None);
        }
    });
}

fn set_corners(app: &AppHandle, next: Corners) {
    if let Ok(mut c) = CORNERS.lock() {
        if *c == next {
            return;
        }
        *c = next;
    }
    let handle = app.clone();
    let _ = on_main(app, move || {
        shown_pane(|pane| pane_caps(&pane.holder));
        let Some(key) = CAP_OWNER.with(|o| o.borrow().clone()) else { return };
        TABS.with(|t| {
            if let Some(win) = t.borrow().get(&key).filter(|tab| tab.docked).and_then(|tab| ns_window_of(&tab.window)) {
                place_caps(&handle, &key, &win);
            }
        })
    });
}

#[tauri::command]
pub fn chrome_corners(app: AppHandle, radius: f64, corners: u8, border: f64, edge: [f64; 3], outside: [f64; 3]) {
    set_corners(&app, Corners { radius, mask: corners, border, edge, outside });
}

fn undock(key: &str, tab: &mut Tab) {
    if !tab.docked {
        return;
    }
    tab.docked = false;
    caps_off(key);
    if tab.kind == Kind::Agent {
        set_muted(tab, true);
    }
    match tab.kind {
        Kind::Agent => park(&tab.window),
        _ => {
            if let Some(win) = ns_window_of(&tab.window) {
                if let Some(parent) = win.parentWindow() {
                    parent.removeChildWindow(&win);
                }
                win.orderOut(None);
            }
            tab.window.hide();
        }
    }
}

fn make_tab(key: &str, space: &str, profile: &str, url: &str, kind: Kind) -> Option<Tab> {
    let agent = kind == Kind::Agent;
    let mut client = TabClient::new(key.to_string(), space.to_string());
    let mut rc = context(profile);
    let mut delegate = TabView::new(key.to_string(), space.to_string(), profile.to_string(), agent);
    let view = browser_view_create(Some(&mut client), Some(&CefString::from(url)), Some(&BrowserSettings::default()), None, rc.as_mut(), Some(&mut delegate))?;
    let mut wd = TabWindow::new(RefCell::new(Some(view.clone())), false, agent);
    let window = window_create_top_level(Some(&mut wd))?;
    if agent {
        park(&window);
    }
    Some(Tab { window, view: Some(view), kind, profile: profile.to_string(), docked: false })
}

pub fn start(app: &AppHandle) -> bool {
    let Some(mtm) = MainThreadMarker::new() else { return false };
    if STARTED.swap(true, Ordering::SeqCst) {
        return false;
    }
    let Some(dir) = frameworks(app) else {
        STARTED.store(false, Ordering::SeqCst);
        return false;
    };
    let _ = APP.set(app.clone());
    let lib = dir.join(FRAMEWORK).join("Chromium Embedded Framework");
    let Ok(lib_c) = std::ffi::CString::new(lib.to_string_lossy().as_bytes()) else {
        STARTED.store(false, Ordering::SeqCst);
        return false;
    };
    if load_library(Some(unsafe { &*lib_c.as_ptr() })) != 1 {
        STARTED.store(false, Ordering::SeqCst);
        return false;
    }
    let _ = api_hash(sys::CEF_API_VERSION_LAST, 0);
    unsafe { adopt_app_protocols(mtm) };
    crate::chrome_profiles::sweep(app);
    let root = profiles_dir(app);
    let home = root.join("home");
    let _ = std::fs::create_dir_all(&home);
    forget_sessions(&root.join("Default"));
    start_in_default(&root);
    let port = crate::browser::chrome_port(app);
    PORT.store(port, Ordering::SeqCst);
    let helper = dir.join("Ondra Helper.app/Contents/MacOS/Ondra Helper");
    let main_bundle = std::env::current_exe().ok().and_then(|e| e.canonicalize().ok()).and_then(|e| e.parent().and_then(|p| p.parent()).map(|p| p.to_path_buf()));
    let settings = Settings {
        no_sandbox: 1,
        external_message_pump: 1,
        multi_threaded_message_loop: 0,
        browser_subprocess_path: CefString::from(helper.to_string_lossy().as_ref()),
        framework_dir_path: CefString::from(dir.join(FRAMEWORK).to_string_lossy().as_ref()),
        main_bundle_path: CefString::from(main_bundle.map(|p| p.to_string_lossy().to_string()).unwrap_or_default().as_str()),
        root_cache_path: CefString::from(root.to_string_lossy().as_ref()),
        cache_path: CefString::from(home.to_string_lossy().as_ref()),
        persist_session_cookies: 1,
        remote_debugging_port: port as _,
        log_severity: LogSeverity::WARNING,
        log_file: CefString::from(root.join("chrome.log").to_string_lossy().as_ref()),
        keychain_service_name: CefString::from("Ondra Safe Storage"),
        keychain_account_name: CefString::from("Ondra"),
        ..Default::default()
    };
    let args = cef::args::Args::new();
    let mut ondra = OndraChrome::new();
    if initialize(Some(args.as_main_args()), Some(&settings), Some(&mut ondra), std::ptr::null_mut()) != 1 {
        STARTED.store(false, Ordering::SeqCst);
        return false;
    }
    run_pump(app.clone());
    let handle = app.clone();
    std::thread::spawn(move || warm_up(&handle));
    true
}

fn warm_up(app: &AppHandle) {
    let until = Instant::now() + Duration::from_secs(30);
    while !ready() && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(50));
    }
    let Ok((key, _)) = open_agent_tab(app, "home".into()) else { return };
    let until = Instant::now() + Duration::from_secs(10);
    while !is_settled(app, &key) && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(30));
    }
    for dir in installed_extensions(app) {
        let _ = crate::chrome_relay::browser_call("Extensions.loadUnpacked", serde_json::json!({ "path": dir.to_string_lossy() }));
    }
    if let Some(p) = crate::chrome_profiles::proxy_setting(app, "home") {
        let _ = set_proxy(app, "home".into(), p);
    }
    close_tab(app, key);
    crate::chrome_data::migrate_old_browser(app);
    crate::inbrowser::migrate_webkit(app);
}

pub fn stop() {
    if !ready() {
        return;
    }
    TABS.with(|t| {
        for (_, tab) in t.borrow_mut().drain() {
            if let Some(host) = tab.view.as_ref().and_then(|v| v.browser()).and_then(|b| b.host()) {
                host.close_browser(1);
            }
            tab.window.close();
        }
    });
    for _ in 0..50 {
        do_message_loop_work();
        std::thread::sleep(Duration::from_millis(10));
    }
    shutdown();
}

pub fn on_main<T: Send + 'static>(app: &AppHandle, f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(f());
    })
    .map_err(|e| e.to_string())?;
    rx.recv_timeout(Duration::from_secs(10)).map_err(|e| e.to_string())
}

struct Pane {
    holder: Retained<NSView>,
    browser: Browser,
}

fn content_view(app: &AppHandle) -> Option<Retained<NSView>> {
    main_ns_window(app)?.contentView()
}

fn local_rect(content: &NSView, x: f64, y: f64, w: f64, h: f64) -> NSRect {
    let size = NSSize::new(w.max(1.0), h.max(1.0));
    if content.isFlipped() {
        NSRect::new(NSPoint::new(x, y), size)
    } else {
        NSRect::new(NSPoint::new(x, content.frame().size.height - y - h), size)
    }
}

fn browser_ns_view(browser: &Browser) -> Option<*mut AnyObject> {
    let handle = browser.host()?.window_handle();
    (!handle.is_null()).then_some(handle as *mut AnyObject)
}

fn make_pane(app: &AppHandle, key: &str, space: &str, profile: &str, url: &str, rect: NSRect) -> Option<Pane> {
    let mtm = MainThreadMarker::new()?;
    let content = content_view(app)?;
    let holder = NSView::initWithFrame(NSView::alloc(mtm), rect);
    holder.setWantsLayer(true);
    content.addSubview(&holder);
    let bounds = Rect { x: 0, y: 0, width: rect.size.width as i32, height: rect.size.height as i32 };
    let info = WindowInfo { runtime_style: RuntimeStyle::ALLOY, ..WindowInfo::default() }.set_as_child(Retained::as_ptr(&holder) as *mut _, &bounds);
    let mut client = TabClient::new(key.to_string(), space.to_string());
    let mut rc = context(profile);
    let Some(browser) = browser_host_create_browser_sync(Some(&info), Some(&mut client), Some(&CefString::from(url)), Some(&BrowserSettings::default()), None, rc.as_mut()) else {
        holder.removeFromSuperview();
        return None;
    };
    if let Some(view) = browser_ns_view(&browser) {
        unsafe {
            let _: () = msg_send![view, setAutoresizingMask: 18usize];
            let _: () = msg_send![view, setFrame: NSRect::new(NSPoint::new(0.0, 0.0), rect.size)];
        }
    }
    Some(Pane { holder, browser })
}

fn focus_app(app: &AppHandle, holder: &NSView) {
    let Some(win) = main_ns_window(app) else { return };
    let Some(first) = win.firstResponder() else { return };
    let inside = first.downcast_ref::<NSView>().is_some_and(|v| v.isDescendantOf(holder));
    if !inside {
        return;
    }
    if let Some(content) = win.contentView() {
        let target = content.subviews().iter().find(|v| !std::ptr::eq(&**v as *const NSView, holder as *const NSView)).map(|v| v.clone()).unwrap_or(content);
        win.makeFirstResponder(Some(&target));
    }
}

fn pane_caps(holder: &NSView) {
    let c = corners();
    let Some(mtm) = MainThreadMarker::new() else { return };
    PANE_CAPS.with(|caps| {
        let mut caps = caps.borrow_mut();
        for (_, v) in caps.iter() {
            v.removeFromSuperview();
        }
        if c.radius <= 0.0 || c.mask == 0 {
            return;
        }
        let f = holder.frame();
        let r = c.radius;
        let scale = holder.window().map(|w| w.backingScaleFactor()).unwrap_or(2.0);
        for bit in [1u8, 2, 4, 8] {
            if c.mask & bit == 0 {
                continue;
            }
            let at = match bit {
                1 => NSPoint::new(0.0, 0.0),
                2 => NSPoint::new(f.size.width - r, 0.0),
                4 => NSPoint::new(0.0, f.size.height - r),
                _ => NSPoint::new(f.size.width - r, f.size.height - r),
            };
            let at = if holder.isFlipped() { NSPoint::new(at.x, f.size.height - r - at.y) } else { at };
            if !caps.iter().any(|(b, _)| *b == bit) {
                let v = NSView::initWithFrame(NSView::alloc(mtm), NSRect::new(at, NSSize::new(r, r)));
                v.setWantsLayer(true);
                caps.push((bit, v));
            }
            let Some((_, v)) = caps.iter().find(|(b, _)| *b == bit) else { continue };
            v.setFrame(NSRect::new(at, NSSize::new(r, r)));
            let mask = match bit {
                1 => 36usize,
                2 => 33,
                4 => 12,
                _ => 9,
            };
            unsafe {
                let _: () = msg_send![&**v, setAutoresizingMask: mask];
                let layer: *mut AnyObject = msg_send![&**v, layer];
                if !layer.is_null() {
                    let _: () = msg_send![layer, setContents: cap_image(&c, bit)];
                    let _: () = msg_send![layer, setContentsScale: scale];
                }
            }
            holder.addSubview(v);
        }
    });
}

fn place_pane(app: &AppHandle, key: &str, x: f64, y: f64, w: f64, h: f64) {
    let Some(content) = content_view(app) else { return };
    let rect = local_rect(&content, x, y, w, h);
    PANES.with(|p| {
        let panes = p.borrow();
        for (k, pane) in panes.iter() {
            if k != key && !pane.holder.isHidden() {
                pane.holder.setHidden(true);
                if let Some(host) = pane.browser.host() {
                    host.was_hidden(1);
                }
            }
        }
        let Some(pane) = panes.get(key) else { return };
        let moved = pane.holder.frame().size.width != rect.size.width || pane.holder.frame().size.height != rect.size.height;
        pane.holder.setFrame(rect);
        let was_hidden = pane.holder.isHidden();
        if was_hidden {
            pane.holder.setHidden(false);
        }
        if let Some(host) = pane.browser.host() {
            if was_hidden {
                host.was_hidden(0);
            }
            if moved {
                host.was_resized();
            }
        }
        pane_caps(&pane.holder);
    });
    SHOWN.with(|s| *s.borrow_mut() = Some(key.to_string()));
}

fn shown_pane<T>(f: impl FnOnce(&Pane) -> T) -> Option<T> {
    let key = SHOWN.with(|s| s.borrow().clone())?;
    PANES.with(|p| p.borrow().get(&key).map(f))
}

fn panel_key(profile: &str) -> String {
    format!("panel:{profile}")
}

fn slot(job: bool) -> &'static std::thread::LocalKey<RefCell<Option<String>>> {
    if job { &JOB } else { &SHOWN }
}

fn show_key(app: &AppHandle, job: bool, key: &str, x: f64, y: f64, w: f64, h: f64) {
    let before = slot(job).with(|s| s.borrow().clone());
    TABS.with(|t| {
        let mut tabs = t.borrow_mut();
        if let Some(p) = before.filter(|p| p != key) {
            if let Some(prev) = tabs.get_mut(&p) {
                undock(&p, prev);
            }
        }
        if let Some(tab) = tabs.get_mut(key) {
            dock(app, key, tab, x, y, w, h);
        }
    });
    slot(job).with(|s| *s.borrow_mut() = Some(key.to_string()));
}

fn dim_slot(app: &AppHandle, job: bool) {
    if !job {
        shown_pane(|pane| {
            focus_app(app, &pane.holder);
            pane.holder.setHidden(true);
        });
        return;
    }
    let Some(key) = slot(job).with(|s| s.borrow().clone()) else { return };
    TABS.with(|t| {
        if let Some(tab) = t.borrow().get(&key).filter(|tab| tab.docked) {
            if let Some(win) = ns_window_of(&tab.window) {
                win.setAlphaValue(0.0);
                win.setIgnoresMouseEvents(true);
                caps_alpha(&key, 0.0);
                if win.isKeyWindow() {
                    if let Some(main) = main_ns_window(app) {
                        main.makeKeyWindow();
                    }
                }
            }
        }
    });
}

#[tauri::command]
pub fn chrome_dim(app: AppHandle, job: Option<bool>) {
    let job = job.unwrap_or(false);
    let handle = app.clone();
    let _ = on_main(&app, move || dim_slot(&handle, job));
}

fn hide_slot(job: bool) {
    let Some(key) = slot(job).with(|s| s.borrow_mut().take()) else { return };
    TABS.with(|t| {
        if let Some(tab) = t.borrow_mut().get_mut(&key) {
            undock(&key, tab);
        }
    });
}

pub fn show(app: &AppHandle, space: String, x: f64, y: f64, w: f64, h: f64, url: Option<String>) -> Result<(), String> {
    let handle = app.clone();
    let profile = crate::chrome_profiles::active(app, &space);
    prepare(app, &profile)?;
    on_main(app, move || {
        let key = panel_key(&profile);
        let exists = PANES.with(|p| p.borrow().contains_key(&key));
        if !exists {
            let content = content_view(&handle).ok_or("창을 찾을 수 없어요")?;
            let pane = make_pane(&handle, &key, &space, &profile, url.as_deref().unwrap_or(HOME), local_rect(&content, x, y, w, h)).ok_or("브라우저를 열 수 없어요")?;
            PANES.with(|p| p.borrow_mut().insert(key.clone(), pane));
        } else if let Some(u) = url.as_deref() {
            PANES.with(|p| {
                if let Some(f) = p.borrow().get(&key).and_then(|pane| pane.browser.main_frame()) {
                    f.load_url(Some(&CefString::from(u)));
                }
            });
        }
        place_pane(&handle, &key, x, y, w, h);
        Ok(())
    })?
}

pub fn show_tab(app: &AppHandle, key: String, x: f64, y: f64, w: f64, h: f64) -> Result<bool, String> {
    let handle = app.clone();
    on_main(app, move || {
        if !TABS.with(|t| t.borrow().contains_key(&key)) {
            return false;
        }
        show_key(&handle, true, &key, x, y, w, h);
        true
    })
}

pub fn shown(app: &AppHandle, job: bool) -> Option<(String, String)> {
    on_main(app, move || {
        if !job {
            let key = SHOWN.with(|s| s.borrow().clone())?;
            return shown_pane(|pane| (key.clone(), url_of(&pane.browser)));
        }
        let key = slot(job).with(|s| s.borrow().clone())?;
        let url = TABS.with(|t| t.borrow().get(&key).and_then(|tab| tab.view.as_ref()?.browser()).map(|b| url_of(&b)))?;
        Some((key, url))
    })
    .ok()
    .flatten()
}

pub fn hide(app: &AppHandle) {
    let handle = app.clone();
    let _ = on_main(app, move || {
        shown_pane(|pane| {
            focus_app(&handle, &pane.holder);
            pane.holder.setHidden(true);
            if let Some(host) = pane.browser.host() {
                host.was_hidden(1);
            }
        });
        SHOWN.with(|s| *s.borrow_mut() = None);
    });
}

pub fn revive_tab(app: &AppHandle, key: String) {
    let Some(code) = REVIVE_SWIFT.split("\"\"\"").nth(1) else { return };
    let _ = on_main(app, move || {
        let page = TABS.with(|t| t.borrow().get(&key).and_then(|tab| tab.view.as_ref()?.browser()).and_then(|b| b.main_frame()));
        if let Some(f) = page {
            f.execute_java_script(Some(&CefString::from(code)), None, 0);
        }
    });
}

pub fn hide_tab(app: &AppHandle) {
    let _ = on_main(app, || hide_slot(true));
}

pub fn go(app: &AppHandle, space: String, action: String, url: Option<String>) -> Result<(), String> {
    let fallback = panel_key(&crate::chrome_profiles::active(app, &space));
    on_main(app, move || {
        let key = SHOWN.with(|s| s.borrow().clone()).unwrap_or(fallback);
        PANES.with(|p| {
            let panes = p.borrow();
            let browser = panes.get(&key).map(|pane| pane.browser.clone()).ok_or("브라우저가 아직 없어요")?;
            match action.as_str() {
                "open" => browser.main_frame().ok_or("페이지가 없어요")?.load_url(Some(&CefString::from(url.unwrap_or_default().as_str()))),
                "back" => browser.go_back(),
                "forward" => browser.go_forward(),
                "reload" => browser.reload(),
"find" | "find-next" | "find-prev" | "find-stop" => {
                    let text = if action == "find-stop" { String::new() } else { url.unwrap_or_default() };
                    let step = match action.as_str() { "find-next" => 1, "find-prev" => -1, _ => 0 };
                    let code = FIND_JS.replace("__Q__", &serde_json::to_string(&text).unwrap_or_default()).replace("__STEP__", &step.to_string());
                    browser.main_frame().ok_or("페이지가 없어요")?.execute_java_script(Some(&CefString::from(code.as_str())), None, 0);
                }
                "rec-start" | "rec-stop" => {
                    let on = action == "rec-start";
                    RECORDING.store(on, Ordering::SeqCst);
                    let code = if on { REC_JS } else { "window.__ondraRec && (window.__ondraRec = 2)" };
                    browser.main_frame().ok_or("페이지가 없어요")?.execute_java_script(Some(&CefString::from(code)), None, 0);
                }
                _ => return Err("unknown action".to_string()),
            }
            Ok(())
        })
    })?
}

pub fn run_shown(app: &AppHandle, code: String) -> Result<(), String> {
    on_main(app, move || {
        shown_pane(|pane| pane.browser.main_frame().map(|f| f.execute_java_script(Some(&CefString::from(code.as_str())), None, 0)))
            .flatten()
            .ok_or_else(|| "열린 페이지가 없어요".to_string())
    })?
}

pub fn open_window(app: &AppHandle, space: String, profile: String, url: String, size: (i32, i32)) -> Result<(), String> {
    prepare(app, &profile)?;
    on_main(app, move || {
        let key = format!("window:{}", NEXT.fetch_add(1, Ordering::SeqCst));
        let mut client = TabClient::new(key.clone(), space.clone());
        let mut rc = context(&profile);
        let mut delegate = TabView::new(key.clone(), space, profile.clone(), false);
        let view = browser_view_create(Some(&mut client), Some(&CefString::from(url.as_str())), Some(&BrowserSettings::default()), None, rc.as_mut(), Some(&mut delegate)).ok_or("창을 열 수 없어요")?;
        let mut wd = TabWindow::new(RefCell::new(Some(view.clone())), true, false);
        let window = window_create_top_level(Some(&mut wd)).ok_or("창을 열 수 없어요")?;
        window.set_size(Some(&Size { width: size.0, height: size.1 }));
        TABS.with(|t| {
            let mut t = t.borrow_mut();
            t.retain(|k, tab| !k.starts_with("window:") || tab.window.is_closed() == 0);
            t.insert(key, Tab { window: window.clone(), view: Some(view), kind: Kind::Popup, profile, docked: false });
        });
        present_popup(&window);
        Ok(())
    })?
}

pub fn open_agent_tab(app: &AppHandle, profile: String) -> Result<(String, String), String> {
    prepare(app, &profile)?;
    on_main(app, move || {
        let n = NEXT.fetch_add(1, Ordering::SeqCst);
        let key = format!("agent:{n}");
        let mark = format!("{MARK}{n}");
        let tab = make_tab(&key, "", &profile, &mark, Kind::Agent).ok_or("탭을 열 수 없어요")?;
        TABS.with(|t| t.borrow_mut().insert(key.clone(), tab));
        Ok((key, mark))
    })?
}

pub fn has_tab(app: &AppHandle, key: String) -> bool {
    on_main(app, move || TABS.with(|t| t.borrow().contains_key(&key))).unwrap_or(false)
}

pub fn close_tab(app: &AppHandle, key: String) {
    let _ = on_main(app, move || {
        let tab = TABS.with(|t| t.borrow_mut().remove(&key));
        if let Some(mut tab) = tab {
            undock(&key, &mut tab);
            if let Some(host) = tab.view.as_ref().and_then(|v| v.browser()).and_then(|b| b.host()) {
                host.close_browser(1);
            }
            tab.window.close();
        }
        for job in [false, true] {
            slot(job).with(|s| {
                let mut s = s.borrow_mut();
                if s.as_deref() == Some(key.as_str()) {
                    *s = None;
                }
            });
        }
    });
}

#[derive(Serialize)]
pub struct State {
    ready: bool,
}

#[tauri::command]
pub fn chrome_state() -> State {
    State { ready: ready() }
}

pub fn forget_profile(app: &AppHandle, profile: String) {
    let keys: Vec<String> = on_main(app, {
        let profile = profile.clone();
        move || TABS.with(|t| t.borrow().iter().filter(|(_, tab)| tab.profile == profile).map(|(k, _)| k.clone()).collect())
    })
    .unwrap_or_default();
    for k in keys {
        close_tab(app, k);
    }
    if let Ok(mut s) = inited().lock() {
        s.remove(&profile);
    }
    let _ = on_main(app, move || CONTEXTS.with(|c| c.borrow_mut().remove(&profile)));
}

#[cfg(debug_assertions)]
#[tauri::command]
pub fn chrome_windows(app: AppHandle) -> Vec<String> {
    on_main(&app, || {
        let Some(mtm) = MainThreadMarker::new() else { return vec![] };
        NSApp(mtm).windows().iter().filter(|w| w.isVisible()).map(|w| format!("{} '{}' alpha={} child={} {:?}", w.windowNumber(), w.title(), w.alphaValue(), w.parentWindow().is_some(), w.frame()))
            .collect()
    })
    .unwrap_or_default()
}
