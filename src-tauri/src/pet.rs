use serde::Serialize;
use serde_json::Value;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};
#[cfg(not(target_os = "macos"))]
use tauri::{LogicalPosition, LogicalSize};

static CONFIG: Mutex<Option<Value>> = Mutex::new(None);
static HANDS: Mutex<Option<(String, std::time::Instant)>> = Mutex::new(None);
static JOBS: Mutex<Vec<Job>> = Mutex::new(Vec::new());
const HANDS_IDLE: std::time::Duration = std::time::Duration::from_secs(120);

fn hands_on(config: Option<&Value>) -> bool {
    let is = |k: &str| config.and_then(|c| c.get(k)).and_then(Value::as_bool).unwrap_or(false);
    is("on") && is("hands")
}

fn may_hold(held: Option<&(String, std::time::Instant)>, owner: &str, now: std::time::Instant) -> bool {
    held.is_none_or(|(who, at)| who == owner || now.duration_since(*at) > HANDS_IDLE)
}

#[derive(Clone, Debug, PartialEq)]
struct Job {
    owner: String,
    pid: i64,
    app: String,
    title: String,
    color: usize,
    window: Option<i64>,
}

fn join(jobs: &mut Vec<Job>, mut job: Job) -> Value {
    jobs.retain(|j| j.owner != job.owner);
    let apps: Vec<i64> = jobs.iter().filter_map(|j| j.window).collect();
    if let Some(other) = jobs.iter().find(|j| !job.app.is_empty() && j.app == job.app) {
        return serde_json::json!({ "busy": other.title });
    }
    job.color = (0..).find(|c| jobs.iter().all(|j| j.color != *c)).unwrap_or(0);
    let color = job.color;
    jobs.push(job);
    serde_json::json!({ "show": true, "color": color, "beside": apps })
}

fn alive(pid: i64) -> bool {
    #[cfg(target_os = "macos")]
    return pid > 0 && unsafe { libc::kill(pid as i32, 0) } == 0;
    #[cfg(not(target_os = "macos"))]
    return pid > 0;
}

fn jobs(args: &Value) -> Value {
    let text = |k: &str| args.get(k).and_then(Value::as_str).unwrap_or("").chars().take(200).collect::<String>();
    let owner = text("owner");
    if owner.is_empty() {
        return Value::Null;
    }
    let mut jobs = JOBS.lock().unwrap();
    jobs.retain(|j| alive(j.pid));
    match text("do").as_str() {
        "join" => join(&mut jobs, Job { owner, pid: args.get("pid").and_then(Value::as_i64).unwrap_or(0), app: text("app"), title: text("title"), color: 0, window: None }),
        "opened" => {
            let window = args.get("window").and_then(Value::as_i64);
            if let Some(other) = jobs.iter().find(|j| j.owner != owner && window.is_some() && j.window == window) {
                return serde_json::json!({ "busy": other.title });
            }
            if let Some(j) = jobs.iter_mut().find(|j| j.owner == owner) {
                j.window = window;
            }
            Value::Null
        }
        "leave" => {
            jobs.retain(|j| j.owner != owner);
            Value::Null
        }
        _ => Value::Null,
    }
}

pub fn hands(app: &AppHandle, args: &Value) -> Value {
    let text = |k: &str| args.get(k).and_then(Value::as_str).unwrap_or("");
    if text("do") == "join" && !hands_on(CONFIG.lock().unwrap().as_ref()) {
        return serde_json::json!({ "show": false });
    }
    if matches!(text("do"), "join" | "opened" | "leave") {
        return jobs(args);
    }
    let owner = text("owner");
    if owner.is_empty() || !hands_on(CONFIG.lock().unwrap().as_ref()) {
        return serde_json::json!({ "ok": false });
    }
    let now = std::time::Instant::now();
    let mut held = HANDS.lock().unwrap();
    let mine = held.as_ref().is_some_and(|(who, _)| who == owner);
    let word = match text("do") {
        "take" if may_hold(held.as_ref(), owner, now) => {
            *held = Some((owner.to_string(), now));
            return serde_json::json!({ "ok": app.get_webview_window("pet-0").is_some() });
        }
        "move" if mine => {
            *held = Some((owner.to_string(), now));
            args.get("hand").cloned().unwrap_or(Value::Null)
        }
        "release" if mine => {
            *held = None;
            serde_json::json!({ "done": true })
        }
        _ => return serde_json::json!({ "ok": false }),
    };
    drop(held);
    let _ = app.emit_to("pet-0", "pet:hand", word);
    serde_json::json!({ "ok": true })
}

#[cfg(test)]
mod hands_tests {
    use super::*;

    fn job(owner: &str, app: &str) -> Job {
        Job { owner: owner.into(), pid: 1, app: app.into(), title: format!("{owner} job"), color: 0, window: Some(owner.len() as i64) }
    }

    #[test]
    fn every_job_gets_its_own_color_and_app() {
        let mut jobs = Vec::new();
        assert_eq!(join(&mut jobs, job("a", "Mail"))["color"], 0);
        let b = join(&mut jobs, job("bb", "Numbers"));
        assert_eq!((b["color"].clone(), b["beside"].clone()), (serde_json::json!(1), serde_json::json!([1])));
        assert_eq!(join(&mut jobs, job("c", "Mail")), serde_json::json!({ "busy": "a job" }));
        assert_eq!(jobs.len(), 2);
        jobs.retain(|j| j.owner != "a");
        assert_eq!(join(&mut jobs, job("c", "Mail"))["color"], 0);
        assert_eq!(join(&mut jobs, job("bb", "Numbers"))["color"], 1);
    }

    #[test]
    fn the_pet_works_only_when_out_and_allowed() {
        assert!(hands_on(Some(&serde_json::json!({ "on": true, "hands": true }))));
        assert!(!hands_on(Some(&serde_json::json!({ "on": false, "hands": true }))));
        assert!(!hands_on(Some(&serde_json::json!({ "on": true }))));
        assert!(!hands_on(None));
    }

    #[test]
    fn one_job_holds_the_pet_until_it_goes_quiet() {
        let t = std::time::Instant::now();
        let held = Some(("a".to_string(), t));
        assert!(may_hold(None, "b", t));
        assert!(may_hold(held.as_ref(), "a", t));
        assert!(!may_hold(held.as_ref(), "b", t));
        assert!(may_hold(held.as_ref(), "b", t + HANDS_IDLE * 2));
    }
}

pub fn pets_dir(app: &AppHandle) -> std::path::PathBuf {
    let dir = crate::engine::data_dir(app).join("pets");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

#[derive(Serialize)]
pub struct PetOnDisk {
    id: String,
    dir: String,
    json: String,
}

#[tauri::command(async)]
pub fn pet_list(app: AppHandle) -> Vec<PetOnDisk> {
    let dir = pets_dir(&app);
    let mut out = vec![];
    let Ok(rd) = std::fs::read_dir(&dir) else { return out };
    for e in rd.flatten() {
        let p = e.path();
        let Ok(json) = std::fs::read_to_string(p.join("pet.json")) else { continue };
        let id = e.file_name().to_string_lossy().to_string();
        if id.starts_with('.') {
            continue;
        }
        out.push(PetOnDisk { id, dir: p.display().to_string(), json });
    }
    out.sort_by(|a, b| a.id.cmp(&b.id));
    out
}

#[tauri::command]
pub fn pet_delete(app: AppHandle, id: String) -> Result<(), String> {
    if !pet_id_ok(&id) {
        return Err("bad pet id".into());
    }
    let dir = pets_dir(&app).join(&id);
    if !dir.join("pet.json").exists() {
        return Err("no such pet".into());
    }
    std::fs::remove_dir_all(&dir).map_err(|e| e.to_string())
}

const SHARE_EXT: &str = "ondrapet";
const SHARE_KINDS: [&str; 4] = ["json", "gif", "png", "webp"];
const SHARE_MAX_FILE: u64 = 10 * 1024 * 1024;
const SHARE_MAX_ALL: u64 = 60 * 1024 * 1024;
const SHARE_MAX_FILES: usize = 64;

fn pet_id_ok(id: &str) -> bool {
    !id.is_empty() && !id.starts_with('.') && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
}

struct Scratch(std::path::PathBuf);
impl Scratch {
    fn new(what: &str) -> Result<Self, String> {
        let n = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
        let p = std::env::temp_dir().join(format!("ondra-{what}-{}-{n}", std::process::id()));
        std::fs::create_dir_all(&p).map_err(|e| e.to_string())?;
        Ok(Self(p))
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn share_files(dir: &std::path::Path) -> Result<Vec<std::path::PathBuf>, String> {
    let mut out = vec![];
    let mut all = 0u64;
    for e in std::fs::read_dir(dir).map_err(|e| e.to_string())?.flatten() {
        let p = e.path();
        let name = e.file_name().to_string_lossy().to_string();
        let Ok(meta) = std::fs::symlink_metadata(&p) else { continue };
        let kind = p.extension().and_then(|x| x.to_str()).unwrap_or("").to_ascii_lowercase();
        if !meta.is_file() || name.starts_with('.') || name == "preview.png" || !SHARE_KINDS.contains(&kind.as_str()) {
            continue;
        }
        if meta.len() > SHARE_MAX_FILE {
            return Err(format!("{name}: 파일이 너무 커요"));
        }
        all += meta.len();
        out.push(p);
    }
    if all > SHARE_MAX_ALL || out.len() > SHARE_MAX_FILES {
        return Err("펫이 너무 커요".into());
    }
    if !out.iter().any(|p| p.file_name().is_some_and(|n| n == "pet.json")) {
        return Err("pet.json이 없어요".into());
    }
    Ok(out)
}

#[tauri::command]
pub async fn pet_export(app: AppHandle, id: String) -> Result<String, String> {
    if !pet_id_ok(&id) {
        return Err("bad pet id".into());
    }
    let dir = pets_dir(&app).join(&id);
    let files = share_files(&dir)?;
    let name = std::fs::read_to_string(dir.join("pet.json"))
        .ok()
        .and_then(|j| serde_json::from_str::<Value>(&j).ok())
        .and_then(|v| v.get("name").and_then(|n| n.as_str()).map(str::to_string))
        .unwrap_or_else(|| id.clone());
    let clean: String = name.chars().filter(|c| !matches!(c, '/' | '\\' | ':' | '\0' | '.')).take(60).collect();
    let clean = if clean.trim().is_empty() { id.clone() } else { clean.trim().to_string() };
    let scratch = Scratch::new("pet-export")?;
    let stage = scratch.0.join(&id);
    std::fs::create_dir_all(&stage).map_err(|e| e.to_string())?;
    for f in &files {
        std::fs::copy(f, stage.join(f.file_name().unwrap_or_default())).map_err(|e| e.to_string())?;
    }
    let out_dir = crate::engine::home().join("Downloads");
    std::fs::create_dir_all(&out_dir).map_err(|e| e.to_string())?;
    let mut out = out_dir.join(format!("{clean}.{SHARE_EXT}"));
    let mut n = 2;
    while out.exists() {
        out = out_dir.join(format!("{clean} {n}.{SHARE_EXT}"));
        n += 1;
    }
    let ok = std::process::Command::new("/usr/bin/ditto")
        .args(["-c", "-k", "--norsrc", "--keepParent"])
        .arg(&stage)
        .arg(&out)
        .status()
        .map_err(|e| e.to_string())?;
    if !ok.success() {
        return Err("펫 파일을 만들지 못했어요".into());
    }
    Ok(out.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn pet_import(app: AppHandle, path: String) -> Result<String, String> {
    let src = std::path::PathBuf::from(&path);
    let meta = std::fs::metadata(&src).map_err(|_| "파일을 찾지 못했어요".to_string())?;
    if !meta.is_file() || meta.len() > SHARE_MAX_ALL {
        return Err("펫 파일이 아니에요".into());
    }
    let scratch = Scratch::new("pet-import")?;
    let ok = std::process::Command::new("/usr/bin/ditto").args(["-x", "-k"]).arg(&src).arg(&scratch.0).status().map_err(|e| e.to_string())?;
    if !ok.success() {
        return Err("펫 파일이 아니에요".into());
    }
    let root = if scratch.0.join("pet.json").is_file() {
        scratch.0.clone()
    } else {
        let dirs: Vec<_> = std::fs::read_dir(&scratch.0)
            .map_err(|e| e.to_string())?
            .flatten()
            .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()) && !e.file_name().to_string_lossy().starts_with("__MACOSX"))
            .map(|e| e.path())
            .collect();
        match dirs.as_slice() {
            [d] if d.join("pet.json").is_file() => d.clone(),
            _ => return Err("펫 파일이 아니에요 (pet.json이 없어요)".into()),
        }
    };
    let json = std::fs::read_to_string(root.join("pet.json")).map_err(|e| e.to_string())?;
    let spec: Value = serde_json::from_str(&json).map_err(|_| "pet.json을 읽지 못했어요".to_string())?;
    if !spec.get("actions").is_some_and(|a| a.is_object()) {
        return Err("pet.json에 동작이 없어요".into());
    }
    let files = share_files(&root)?;
    let base = if root != scratch.0 { root.file_name() } else { src.file_stem() }.map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let mut id: String = base.to_ascii_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    id = id.trim_matches('-').chars().take(48).collect();
    if !pet_id_ok(&id) || id == "default" {
        id = "pet".into();
    }
    let pets = pets_dir(&app);
    let mut dest = pets.join(&id);
    let mut n = 2;
    while dest.exists() {
        dest = pets.join(format!("{id}-{n}"));
        n += 1;
    }
    std::fs::create_dir_all(&dest).map_err(|e| e.to_string())?;
    for f in &files {
        if let Err(e) = std::fs::copy(f, dest.join(f.file_name().unwrap_or_default())) {
            let _ = std::fs::remove_dir_all(&dest);
            return Err(e.to_string());
        }
    }
    Ok(dest.file_name().unwrap_or_default().to_string_lossy().into_owned())
}

static OPENED: Mutex<Vec<String>> = Mutex::new(Vec::new());

pub fn opened(app: &AppHandle, paths: Vec<std::path::PathBuf>) {
    let pets: Vec<String> = paths
        .into_iter()
        .filter(|p| p.extension().is_some_and(|e| e.eq_ignore_ascii_case(SHARE_EXT)))
        .map(|p| p.to_string_lossy().into_owned())
        .collect();
    if pets.is_empty() {
        return;
    }
    if let Ok(mut q) = OPENED.lock() {
        q.extend(pets);
    }
    let _ = app.emit_to("main", "pet:opened", ());
}

#[tauri::command]
pub fn pet_opened() -> Vec<String> {
    OPENED.lock().map(|mut q| std::mem::take(&mut *q)).unwrap_or_default()
}

const MAX_PETS: usize = 5;

fn open_pet(app: &AppHandle, i: usize) -> Option<tauri::WebviewWindow> {
    let label = format!("pet-{i}");
    if let Some(w) = app.get_webview_window(&label) {
        return Some(w);
    }
    tauri::WebviewWindowBuilder::new(app, &label, tauri::WebviewUrl::App(format!("index.html#pet/{i}").into()))
        .title("Ondra 펫")
        .inner_size(96.0, 96.0)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .visible_on_all_workspaces(true)
        .accept_first_mouse(true)
        .shadow(false)
        .visible(false)
        .build()
        .ok()
}

#[tauri::command]
pub async fn pet_set(app: AppHandle, config: Value) {
    let on = config.get("on").and_then(|v| v.as_bool()).unwrap_or(false);
    let n = if on { config.get("ids").and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(1).clamp(1, MAX_PETS) } else { 0 };
    *CONFIG.lock().unwrap() = Some(config.clone());
    for (label, w) in app.webview_windows() {
        let Some(i) = label.strip_prefix("pet-").and_then(|s| s.parse::<usize>().ok()) else { continue };
        if i >= n {
            let _ = w.close();
        }
    }
    for i in 0..n {
        if let Some(w) = open_pet(&app, i) {
            let _ = w.emit_to(w.label(), "pet:config", config.clone());
            if !w.is_visible().unwrap_or(false) {
                let _ = w.show();
            }
        }
    }
}

#[tauri::command]
pub fn pet_get() -> Option<Value> {
    CONFIG.lock().unwrap().clone()
}

#[tauri::command]
pub fn pet_say(app: AppHandle, word: Value) {
    for (label, w) in app.webview_windows() {
        if label.starts_with("pet-") {
            let _ = w.emit_to(w.label(), "pet:say", word.clone());
        }
    }
}

#[tauri::command]
pub fn pet_clicked(app: AppHandle, word: Value) {
    let _ = app.emit_to("main", "pet:open", word);
    if let Some(w) = app.get_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

#[tauri::command]
pub fn pet_tell(app: AppHandle, word: Value) {
    let _ = app.emit_to("main", "pet:tell", word);
}

#[tauri::command]
pub fn pet_frame(app: AppHandle, window: tauri::WebviewWindow, x: f64, y: f64, w: f64, h: f64) {
    let win = window;
    let (w, h) = (w.max(1.0), h.max(1.0));
    #[cfg(target_os = "macos")]
    {
        let Ok(ns) = win.ns_window() else { return };
        let addr = ns as usize;
        let _ = app.run_on_main_thread(move || mac::set_frame(addr, x, y, w, h));
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = win.set_size(LogicalSize::new(w, h));
        let _ = win.set_position(LogicalPosition::new(x, y));
    }
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Rect {
    id: i64,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

#[tauri::command]
pub fn pet_windows() -> Vec<Rect> {
    #[cfg(target_os = "macos")]
    {
        mac::windows()
    }
    #[cfg(not(target_os = "macos"))]
    {
        vec![]
    }
}

#[cfg(target_os = "macos")]
mod mac {
    use super::Rect;
    use objc2::runtime::AnyObject;
    use objc2::msg_send;
    use objc2_foundation::NSString;
    use std::ffi::c_void;

    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGWindowListCopyWindowInfo(option: u32, relative_to: u32) -> *const c_void;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        fn CFRelease(cf: *const c_void);
    }
    pub fn set_frame(ns: usize, x: f64, y: f64, w: f64, h: f64) {
        use objc2::runtime::AnyClass;
        use objc2_foundation::{NSPoint, NSRect, NSSize};
        let Some(ns) = (unsafe { (ns as *mut AnyObject).as_ref() }) else { return };
        let Some(screen_cls) = AnyClass::get(c"NSScreen") else { return };
        unsafe {
            let screens: *mut AnyObject = msg_send![screen_cls, screens];
            let Some(screens) = screens.as_ref() else { return };
            let main: *mut AnyObject = msg_send![screens, firstObject];
            let Some(main) = main.as_ref() else { return };
            let f: NSRect = msg_send![main, frame];
            let now: NSRect = msg_send![ns, frame];
            let r = NSRect::new(NSPoint::new(x, f.size.height - y - h), NSSize::new(w, h));
            if (now.origin.x - r.origin.x).abs() < 0.5 && (now.origin.y - r.origin.y).abs() < 0.5 && (now.size.width - w).abs() < 0.5 && (now.size.height - h).abs() < 0.5 {
                return;
            }
            let _: () = msg_send![ns, setFrame: r, display: true];
        }
    }

    const OPTIONS: u32 = 1 | 16;

    unsafe fn get(dict: &AnyObject, key: &str) -> Option<&'static AnyObject> {
        let k = NSString::from_str(key);
        let v: *mut AnyObject = msg_send![dict, objectForKey: &*k];
        unsafe { v.as_ref() }
    }
    unsafe fn num(o: Option<&AnyObject>) -> Option<f64> {
        let o = o?;
        Some(msg_send![o, doubleValue])
    }

    pub fn windows() -> Vec<Rect> {
        let me = std::process::id() as f64;
        let mut out = vec![];
        unsafe {
            let list = CGWindowListCopyWindowInfo(OPTIONS, 0);
            if list.is_null() {
                return out;
            }
            let arr = &*(list as *const AnyObject);
            let n: usize = msg_send![arr, count];
            for i in 0..n {
                let d: *mut AnyObject = msg_send![arr, objectAtIndex: i];
                let Some(d) = d.as_ref() else { continue };
                if num(get(d, "kCGWindowLayer")) != Some(0.0) {
                    continue;
                }
                if num(get(d, "kCGWindowOwnerPID")) == Some(me) {
                    continue;
                }
                if num(get(d, "kCGWindowAlpha")).unwrap_or(1.0) < 0.1 {
                    continue;
                }
                let Some(b) = get(d, "kCGWindowBounds") else { continue };
                let (Some(x), Some(y), Some(w), Some(h)) = (num(get(b, "X")), num(get(b, "Y")), num(get(b, "Width")), num(get(b, "Height"))) else { continue };
                if w < 80.0 || h < 40.0 {
                    continue;
                }
                let id = num(get(d, "kCGWindowNumber")).unwrap_or(0.0) as i64;
                out.push(Rect { id, x, y, w, h });
            }
            CFRelease(list);
        }
        out
    }
}
