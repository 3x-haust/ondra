use crate::engine::{data_dir, home, user_path};
use std::{
    path::{Path, PathBuf},
    process::{Command, Stdio},
};
use tauri::{AppHandle, Emitter, Manager};

#[cfg(windows)]
mod windows;
#[cfg(target_os = "linux")]
pub(crate) mod linux;

fn state_file(app: &AppHandle) -> PathBuf {
    data_dir(app).join("state.json")
}

static MEMORY_FOLDER: std::sync::Mutex<()> = std::sync::Mutex::new(());
fn memory_folder_lock() -> std::sync::MutexGuard<'static, ()> {
    MEMORY_FOLDER.lock().unwrap_or_else(|e| e.into_inner())
}

#[tauri::command(async)]
pub fn memory_mirror(app: AppHandle, files: Vec<MirrorFile>, space: Option<String>) -> Result<String, String> {
    let _one = memory_folder_lock();
    let root = match space {
        Some(dir) => {
            let dir = PathBuf::from(dir);
            if !dir.is_absolute() || !dir.is_dir() || dir == home() {
                return Err("not a space folder".into());
            }
            dir.join(".ondra").join("memory")
        }
        None => data_dir(&app).join("memory"),
    };
    std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    let mut keep = std::collections::HashSet::new();
    for f in &files {
        let rel = Path::new(&f.path);
        let settings = f.path.starts_with(".obsidian/") && rel.extension().is_some_and(|x| x == "json");
        if rel.components().any(|c| !matches!(c, std::path::Component::Normal(_))) || (!settings && rel.extension().is_none_or(|x| x != "md")) {
            continue;
        }
        let path = root.join(rel);
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        if f.once && path.exists() {
            continue;
        }
        if std::fs::read_to_string(&path).ok().as_deref() != Some(f.text.as_str()) {
            std::fs::write(&path, &f.text).map_err(|e| e.to_string())?;
        }
        keep.insert(path);
    }
    fn sweep(dir: &Path, keep: &std::collections::HashSet<PathBuf>) {
        let Ok(rd) = std::fs::read_dir(dir) else { return };
        for e in rd.flatten() {
            let p = e.path();
            if p.file_name().is_some_and(|n| n.to_string_lossy().starts_with('.')) {
                continue;
            }
            if p.is_dir() {
                sweep(&p, keep);
                let _ = std::fs::remove_dir(&p);
            } else if p.extension().is_some_and(|x| x == "md") && !keep.contains(&p) {
                let _ = std::fs::remove_file(&p);
            }
        }
    }
    sweep(&root, &keep);
    Ok(root.display().to_string())
}

#[derive(serde::Serialize)]
pub struct MemoryVersion {
    sha: String,
    at: i64,
    msg: String,
}

fn memory_git(root: &Path, args: &[&str]) -> Result<String, String> {
    let out = crate::engine::background_command("git")
        .arg("-C")
        .arg(root)
        .args(["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "-c", "user.name=Ondra", "-c", "user.email=memory@ondra.local"])
        .args(args)
        .stdin(Stdio::null())
        .output()
        .map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).to_string())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

#[tauri::command(async)]
pub fn memory_git_commit(app: AppHandle, msg: String, snapshot: String) -> Result<Option<String>, String> {
    let _one = memory_folder_lock();
    let root = data_dir(&app).join("memory");
    std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    if !root.join(".git").exists() {
        memory_git(&root, &["init", "-q"])?;
    }
    std::fs::write(root.join(".ondra-memory.json"), snapshot).map_err(|e| e.to_string())?;
    memory_git(&root, &["add", "-A"])?;
    if memory_git(&root, &["diff", "--cached", "--quiet"]).is_ok() {
        return Ok(None);
    }
    memory_git(&root, &["commit", "-q", "-m", &msg])?;
    Ok(Some(memory_git(&root, &["rev-parse", "--short", "HEAD"])?.trim().to_string()))
}

#[tauri::command(async)]
pub fn memory_git_log(app: AppHandle, limit: Option<u32>) -> Vec<MemoryVersion> {
    let _one = memory_folder_lock();
    let root = data_dir(&app).join("memory");
    if !root.join(".git").exists() {
        return vec![];
    }
    let n = format!("-{}", limit.unwrap_or(60));
    memory_git(&root, &["log", &n, "--format=%h%x09%ct%x09%s"])
        .unwrap_or_default()
        .lines()
        .filter_map(|l| {
            let mut p = l.splitn(3, '\t');
            Some(MemoryVersion { sha: p.next()?.to_string(), at: p.next()?.parse::<i64>().ok()? * 1000, msg: p.next().unwrap_or("").to_string() })
        })
        .collect()
}

#[tauri::command(async)]
pub fn memory_git_show(app: AppHandle, sha: String) -> Result<String, String> {
    let _one = memory_folder_lock();
    if !sha.chars().all(|c| c.is_ascii_hexdigit()) || sha.len() < 4 {
        return Err("bad version".into());
    }
    let root = data_dir(&app).join("memory");
    memory_git(&root, &["show", &format!("{sha}:.ondra-memory.json")])
}

#[tauri::command]
pub fn paths_exist(paths: Vec<String>) -> Vec<bool> {
    paths
        .iter()
        .map(|p| match p.strip_prefix("~/") {
            Some(rest) => home().join(rest).exists(),
            None => Path::new(p).exists(),
        })
        .collect()
}

#[tauri::command]
pub fn memory_folder(app: AppHandle) -> String {
    let root = data_dir(&app).join("memory");
    let _ = std::fs::create_dir_all(&root);
    root.display().to_string()
}

#[derive(serde::Serialize)]
pub struct NoteFile {
    path: String,
    text: String,
}

#[tauri::command]
pub async fn memory_sources(folder: String) -> Vec<NoteFile> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = std::path::PathBuf::from(&folder);
        let mut out = Vec::new();
        let mut push = |p: std::path::PathBuf| {
            if out.len() >= 60 || !p.is_file() {
                return;
            }
            let Ok(meta) = std::fs::metadata(&p) else { return };
            if meta.len() > 600_000 {
                return;
            }
            if let Ok(text) = std::fs::read_to_string(&p) {
                if !text.trim().is_empty() {
                    out.push(NoteFile { path: p.display().to_string(), text });
                }
            }
        };
        let dir_files = |d: std::path::PathBuf, exts: &[&str]| -> Vec<std::path::PathBuf> {
            let mut v: Vec<_> = std::fs::read_dir(&d)
                .map(|it| it.filter_map(|e| e.ok().map(|e| e.path())).collect())
                .unwrap_or_default();
            v.retain(|p| p.extension().and_then(|x| x.to_str()).is_some_and(|x| exts.contains(&x)));
            v.sort();
            v
        };
        for d in ["context", "context/projects", "memory-bank", ".cursor/rules", ".windsurf/rules", ".clinerules"] {
            for p in dir_files(root.join(d), &["md", "mdc"]) {
                push(p);
            }
        }
        for f in [".cursorrules", ".windsurfrules", ".clinerules", ".github/copilot-instructions.md", "GEMINI.md"] {
            push(root.join(f));
        }
        let slug: String = folder.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
        for cfg in claude_dirs() {
            for p in dir_files(cfg.join("projects").join(&slug).join("memory"), &["md"]) {
                if p.file_name().is_some_and(|n| n != "MEMORY.md") {
                    push(p);
                }
            }
        }
        out
    })
    .await
    .unwrap_or_default()
}

fn claude_dirs() -> Vec<std::path::PathBuf> {
    let Some(home) = crate::engine::user_home() else { return vec![] };
    let mut dirs = vec![home.join(".claude")];
    if let Some(d) = std::env::var_os("CLAUDE_CONFIG_DIR") {
        dirs.push(d.into());
    }
    let share = home.join(".local/share");
    for tool in std::fs::read_dir(&share).into_iter().flatten().flatten() {
        for d in std::fs::read_dir(tool.path().join("home")).into_iter().flatten().flatten() {
            if d.file_name().to_string_lossy().starts_with(".claude") && d.path().is_dir() {
                dirs.push(d.path());
            }
        }
    }
    dirs.sort();
    dirs.dedup();
    dirs.retain(|d| d.join("projects").is_dir());
    dirs
}

#[derive(serde::Deserialize)]
pub struct MirrorFile {
    path: String,
    text: String,
    #[serde(default)]
    once: bool,
}

#[tauri::command(async)]
pub fn sessions_prune(app: AppHandle, dir: String) -> Result<(), String> {
    let root = data_dir(&app).join("sessions");
    let dir = PathBuf::from(&dir);
    let canon = dir.canonicalize().map_err(|e| e.to_string())?;
    if !canon.starts_with(root.canonicalize().map_err(|e| e.to_string())?) {
        return Err("not a session folder".into());
    }
    let mut files: Vec<(std::time::SystemTime, PathBuf)> = std::fs::read_dir(&canon)
        .map_err(|e| e.to_string())?
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "jsonl"))
        .filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path())))
        .collect();
    files.sort();
    files.pop();
    for (_, p) in files {
        let _ = std::fs::remove_file(p);
    }
    Ok(())
}

fn state_dir(app: &AppHandle) -> PathBuf {
    data_dir(app).join("state")
}

#[derive(Default)]
pub struct Held {
    fields: std::collections::HashMap<String, String>,
    tasks: std::collections::HashMap<String, String>,
    index: String,
}
static HELD: std::sync::Mutex<Option<Held>> = std::sync::Mutex::new(None);

#[derive(serde::Serialize, Default, Debug, PartialEq)]
pub struct Missing {
    fields: Vec<String>,
    tasks: Vec<String>,
}

#[derive(serde::Deserialize, serde::Serialize)]
struct Index {
    fields: Vec<String>,
    tasks: Vec<String>,
}

fn part_file(kind: &str, name: &str) -> String {
    let mut out = format!("{kind}.");
    for b in name.bytes() {
        if b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_' {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out.push_str(".json");
    out
}

pub fn save_parts(
    dir: &Path,
    held: &mut Held,
    names: &[String],
    fields: std::collections::HashMap<String, String>,
    order: &[String],
    tasks: std::collections::HashMap<String, String>,
) -> Result<Missing, String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    for (k, v) in fields {
        if held.fields.get(&k) != Some(&v) {
            write_atomic(&dir.join(part_file("f", &k)), v.as_bytes())?;
            held.fields.insert(k, v);
        }
    }
    for (k, v) in tasks {
        if held.tasks.get(&k) != Some(&v) {
            write_atomic(&dir.join(part_file("t", &k)), v.as_bytes())?;
            held.tasks.insert(k, v);
        }
    }
    let missing = Missing {
        fields: names.iter().filter(|k| !held.fields.contains_key(*k)).cloned().collect(),
        tasks: order.iter().filter(|k| !held.tasks.contains_key(*k)).cloned().collect(),
    };
    if !missing.fields.is_empty() || !missing.tasks.is_empty() {
        return Ok(missing);
    }
    let index = serde_json::to_string(&Index { fields: names.to_vec(), tasks: order.to_vec() }).map_err(|e| e.to_string())?;
    if index != held.index {
        write_atomic(&dir.join("index.json"), index.as_bytes())?;
        held.index = index;
        let names: std::collections::HashSet<&String> = names.iter().collect();
        let order: std::collections::HashSet<&String> = order.iter().collect();
        held.fields.retain(|k, _| names.contains(k));
        held.tasks.retain(|k, _| order.contains(k));
        let keep: std::collections::HashSet<String> =
            held.fields.keys().map(|k| part_file("f", k)).chain(held.tasks.keys().map(|k| part_file("t", k))).collect();
        if let Ok(rd) = std::fs::read_dir(dir) {
            for e in rd.flatten() {
                let name = e.file_name().to_string_lossy().to_string();
                if (name.starts_with("f.") || name.starts_with("t.")) && name.ends_with(".json") && !keep.contains(&name) {
                    let _ = std::fs::remove_file(e.path());
                }
            }
        }
    }
    Ok(missing)
}

pub fn load_parts(dir: &Path, held: &mut Held) -> Option<String> {
    let index_text = std::fs::read_to_string(dir.join("index.json")).ok()?;
    let index: Index = serde_json::from_str(&index_text).ok()?;
    let mut out = String::from("{\"tasks\":[");
    let mut first = true;
    for slot in &index.tasks {
        let Ok(t) = std::fs::read_to_string(dir.join(part_file("t", slot))) else { continue };
        if !first {
            out.push(',');
        }
        first = false;
        out.push_str(&t);
        held.tasks.insert(slot.clone(), t);
    }
    out.push(']');
    for name in &index.fields {
        let Ok(f) = std::fs::read_to_string(dir.join(part_file("f", name))) else { continue };
        out.push(',');
        out.push_str(&serde_json::to_string(name).ok()?);
        out.push(':');
        out.push_str(&f);
        held.fields.insert(name.clone(), f);
    }
    out.push('}');
    held.index = index_text;
    Some(out)
}

#[tauri::command(async)]
pub fn state_load(app: AppHandle) -> Option<String> {
    let mut guard = HELD.lock().unwrap_or_else(|e| e.into_inner());
    let held = guard.insert(Held::default());
    load_parts(&state_dir(&app), held).or_else(|| std::fs::read_to_string(state_file(&app)).ok())
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(".tmp");
    std::fs::write(&tmp, bytes).and_then(|_| std::fs::rename(&tmp, path)).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn state_save_parts(
    app: AppHandle,
    names: Vec<String>,
    fields: std::collections::HashMap<String, String>,
    order: Vec<String>,
    tasks: std::collections::HashMap<String, String>,
) -> Result<Missing, String> {
    let mut guard = HELD.lock().unwrap_or_else(|e| e.into_inner());
    let held = guard.get_or_insert_with(Default::default);
    let missing = save_parts(&state_dir(&app), held, &names, fields, &order, tasks)?;
    if missing.fields.is_empty() && missing.tasks.is_empty() {
        let old = state_file(&app);
        if old.exists() {
            let _ = std::fs::rename(&old, data_dir(&app).join("state-before-parts.json"));
        }
    }
    Ok(missing)
}

static QUIT_SAVED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static QUIT_WAITING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub fn hold_quit_for_save(app: &AppHandle, code: i32) -> bool {
    use std::sync::atomic::Ordering;
    if QUIT_SAVED.load(Ordering::SeqCst) {
        return false;
    }
    if QUIT_WAITING.swap(true, Ordering::SeqCst) {
        return true;
    }
    let Some(page) = app.get_webview("main") else { return false };
    if page.emit("state:flush", ()).is_err() {
        return false;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let start = std::time::Instant::now();
        while !QUIT_SAVED.load(Ordering::SeqCst) && start.elapsed() < std::time::Duration::from_millis(1500) {
            std::thread::sleep(std::time::Duration::from_millis(15));
        }
        QUIT_SAVED.store(true, Ordering::SeqCst);
        app.exit(code);
    });
    true
}

#[tauri::command]
pub fn state_flushed() {
    QUIT_SAVED.store(true, std::sync::atomic::Ordering::SeqCst);
}

fn safe_id(worker_id: &str) -> String {
    worker_id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').collect()
}

pub fn artifacts_dir(app: AppHandle, worker_id: String) -> String {
    let dir = data_dir(&app).join("artifacts").join(safe_id(&worker_id));
    let _ = std::fs::create_dir_all(&dir);
    dir.display().to_string()
}

pub fn scratch_dir(worker_id: &str) -> PathBuf {
    let dir = std::env::temp_dir().join("ondra-scratch").join(safe_id(worker_id));
    let _ = std::fs::create_dir_all(&dir);
    dir
}

pub fn account_dir(app: &AppHandle, account_id: &str) -> Option<PathBuf> {
    if account_id == "default" || account_id.is_empty() {
        return None;
    }
    let safe: String = account_id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').collect();
    Some(data_dir(app).join("accounts").join(safe))
}

pub(crate) fn default_agent_dir() -> PathBuf {
    home().join(".pi/agent")
}

#[tauri::command]
pub fn account_dir_path(app: AppHandle, account_id: String) -> Option<String> {
    account_dir(&app, &account_id).map(|d| {
        let _ = std::fs::create_dir_all(&d);
        d.display().to_string()
    })
}

#[tauri::command(async)]
pub fn account_providers(app: AppHandle, account_id: String) -> Vec<String> {
    let own = account_dir(&app, &account_id);
    let dir = own.clone().unwrap_or_else(default_agent_dir);
    let mut keys: Vec<String> = std::fs::read_to_string(dir.join("auth.json"))
        .ok()
        .and_then(|text| match serde_json::from_str(&text) {
            Ok(serde_json::Value::Object(map)) => Some(map.keys().cloned().collect()),
            _ => None,
        })
        .unwrap_or_default();
    if own.is_some() {
        if let Ok(text) = std::fs::read_to_string(dir.join("models.json")) {
            keys.extend(crate::providers::provider_ids(&text));
        }
    }
    keys.sort();
    keys.dedup();
    keys
}

#[tauri::command]
pub fn account_remove(app: AppHandle, account_id: String) {
    if let Some(dir) = account_dir(&app, &account_id) {
        if dir.starts_with(data_dir(&app)) {
            if let Ok(text) = std::fs::read_to_string(dir.join("models.json")) {
                for p in crate::providers::provider_ids(&text).iter().filter(|p| p.starts_with("direct-")) {
                    crate::providers::secret_delete(crate::providers::SERVICE, &crate::hub::hub_account(&account_id, p));
                }
            }
            crate::providers::forget_secrets(&dir);
            let _ = std::fs::remove_dir_all(dir);
        }
    }
}

#[tauri::command]
pub async fn pick_folder(prompt: String) -> Option<String> {
    #[cfg(not(target_os = "macos"))]
    { rfd::AsyncFileDialog::new().set_title(prompt).pick_folder().await.map(|f| f.path().display().to_string()) }
    #[cfg(target_os = "macos")]
    { pick_folder_mac(prompt) }
}

#[cfg(target_os = "macos")]
fn pick_folder_mac(prompt: String) -> Option<String> {
    let out = Command::new("/usr/bin/osascript")
        .arg("-e")
        .arg(format!("POSIX path of (choose folder with prompt \"{}\")", prompt.replace(['"', '\\'], "")))
        .output()
        .ok()?;
    let path = String::from_utf8_lossy(&out.stdout).trim().trim_end_matches('/').to_string();
    (out.status.success() && !path.is_empty()).then_some(path)
}

#[tauri::command]
pub async fn pick_files(prompt: String) -> Vec<String> {
    #[cfg(not(target_os = "macos"))]
    { rfd::AsyncFileDialog::new().set_title(prompt).pick_files().await.unwrap_or_default().into_iter().map(|f| f.path().display().to_string()).collect() }
    #[cfg(target_os = "macos")]
    { pick_files_mac(prompt) }
}

#[cfg(target_os = "macos")]
fn pick_files_mac(prompt: String) -> Vec<String> {
    let script = format!(
        "set fs to choose file with prompt \"{}\" with multiple selections allowed\nset out to \"\"\nrepeat with f in fs\nset out to out & POSIX path of f & linefeed\nend repeat\nout",
        prompt.replace(['"', '\\'], "")
    );
    let Ok(out) = Command::new("/usr/bin/osascript").arg("-e").arg(script).output() else { return vec![] };
    if !out.status.success() {
        return vec![];
    }
    String::from_utf8_lossy(&out.stdout).lines().map(str::trim).filter(|l| !l.is_empty()).map(String::from).collect()
}

#[tauri::command]
pub fn reveal_path(path: String) {
    #[cfg(windows)]
    windows::reveal(&path);
    #[cfg(target_os = "linux")]
    linux::reveal(&path);
    #[cfg(target_os = "macos")]
    let _ = Command::new("/usr/bin/open").arg("-R").arg(path).spawn();
}

#[tauri::command]
pub fn open_url(url: String) {
    if ["https://", "http://", "mailto:", "tel:"].iter().any(|p| url.starts_with(p)) {
        #[cfg(windows)]
        windows::open_url(&url);
        #[cfg(target_os = "linux")]
        let _ = linux::open(&url);
        #[cfg(target_os = "macos")]
        let _ = Command::new("/usr/bin/open").arg(url).spawn();
    }
}

#[cfg(windows)]
pub(crate) fn open_windows_settings(page: &str) {
    windows::open_url(&format!("ms-settings:{page}"));
}

#[tauri::command]
pub fn open_notices(app: tauri::AppHandle) -> Result<(), String> {
    use tauri::Manager;
    let dir = app.path().resource_dir().map_err(|e| e.to_string())?;
    let file = [dir.join("THIRD_PARTY_NOTICES.txt"), dir.join("resources").join("notices").join("THIRD_PARTY_NOTICES.txt")]
        .into_iter()
        .find(|p| p.is_file())
        .ok_or("라이선스 파일이 없어요")?;
    #[cfg(windows)]
    crate::engine::system_command("notepad.exe").arg(file).spawn().map_err(|e| e.to_string())?;
    #[cfg(target_os = "linux")]
    linux::open(&file.to_string_lossy())?;
    #[cfg(target_os = "macos")]
    Command::new("/usr/bin/open").arg("-t").arg(file).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

fn which(name: &str) -> Option<PathBuf> {
    std::env::split_paths(user_path()).filter(|d| !d.as_os_str().is_empty()).map(|d| d.join(name)).find(|p| p.is_file())
}

#[tauri::command]
pub fn open_in_editor(path: String) -> Result<(), String> {
    #[cfg(windows)]
    let path = windows::native(&path);
    #[cfg(windows)]
    let editors = [("cursor.cmd", "Cursor.exe"), ("code.cmd", "Code.exe"), ("zed.exe", "zed.exe")]
        .map(|(shim, exe)| which(shim).and_then(|s| s.ancestors().take(5).map(|d| d.join(exe)).find(|p| p.is_file())));
    #[cfg(not(windows))]
    let editors = ["cursor", "code", "zed"].map(which);
    for editor in editors {
        if let Some(bin) = editor {
            return Command::new(bin)
                .arg(&path)
                .env("PATH", user_path())
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map(|_| ())
                .map_err(|e| e.to_string());
        }
    }
    #[cfg(windows)]
    let mut fallback = windows::editor_fallback(Path::new(&path));
    #[cfg(target_os = "linux")]
    let mut fallback = linux::editor_fallback(Path::new(&path));
    #[cfg(target_os = "macos")]
    let mut fallback = Command::new("/usr/bin/open");
    fallback.arg(&path).spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[cfg(not(windows))]
fn shell_script(path: &str, env: &[(String, String)]) -> String {
    let q = |s: &str| format!("'{}'", s.replace('\'', "'\\''"));
    let sh = crate::engine::DEFAULT_SHELL;
    let mut lines = vec![format!("#!{sh}"), format!("cd {} || exit 1", q(path))];
    let mut shims = String::new();
    for (k, v) in env {
        if k == "PATH" {
            shims = v.clone();
        } else if k.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
            lines.push(format!("export {k}={}", q(v)));
        }
    }
    lines.push(format!(
        "exec \"${{SHELL:-{sh}}}\" -l -c {}",
        q(&format!("export PATH={}:\"$PATH\"; exec \"${{SHELL:-{sh}}}\" -i", q(&shims)))
    ));
    lines.join("\n") + "\n"
}

#[cfg(not(windows))]
fn space_shell_script(app: &AppHandle, path: &str, env: &[(String, String)]) -> Result<String, String> {
    let dir = data_dir(app).join("terminal");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let file = dir.join(format!("open-{}.command", std::process::id()));
    std::fs::write(&file, shell_script(path, env)).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o700)).map_err(|e| e.to_string())?;
    }
    Ok(file.display().to_string())
}

#[tauri::command]
pub fn open_in_terminal(app: AppHandle, path: String, env: Option<Vec<(String, String)>>) -> Result<(), String> {
    #[cfg(windows)]
    { let _ = app; windows::terminal(&path, &env.unwrap_or_default()) }
    #[cfg(target_os = "linux")]
    {
        let script = match env.filter(|e| !e.is_empty()) {
            Some(env) => Some(space_shell_script(&app, &path, &env)?),
            None => None,
        };
        linux::terminal(&path, script.as_deref())
    }
    #[cfg(target_os = "macos")]
    { open_mac_terminal(app, path, env) }
}

#[cfg(target_os = "macos")]
fn open_mac_terminal(app: AppHandle, path: String, env: Option<Vec<(String, String)>>) -> Result<(), String> {
    let has = |app: &str| Path::new(&format!("/Applications/{app}.app")).exists();
    let mut cmd = Command::new("/usr/bin/open");
    if let Some(env) = env.filter(|e| !e.is_empty()) {
        let script = space_shell_script(&app, &path, &env)?;
        if has("Ghostty") {
            cmd.args(["-na", "Ghostty", "--args", "-e", &script]);
        } else if has("iTerm") {
            cmd.args(["-a", "iTerm", &script]);
        } else {
            cmd.args(["-a", "Terminal", &script]);
        }
        return cmd.spawn().map(|_| ()).map_err(|e| e.to_string());
    }
    if has("Ghostty") {
        cmd.args(["-na", "Ghostty", "--args", &format!("--working-directory={path}")]);
    } else if has("iTerm") {
        cmd.args(["-a", "iTerm", &path]);
    } else if has("Warp") {
        cmd.args(["-a", "Warp", &path]);
    } else {
        cmd.args(["-a", "Terminal", &path]);
    }
    cmd.spawn().map(|_| ()).map_err(|e| e.to_string())
}

pub fn watch_inbox(app: AppHandle) {
    let dir = data_dir(&app).join("inbox");
    let _ = std::fs::create_dir_all(&dir);
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_millis(800));
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        let mut files: Vec<_> = entries
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.extension().is_some_and(|x| x == "txt"))
            .collect();
        files.sort();
        for path in files {
            let Ok(text) = std::fs::read_to_string(&path) else { continue };
            let _ = std::fs::remove_file(&path);
            let (space, body) = match text.split_once('\n') {
                Some((first, rest)) if first.trim_start().starts_with("space:") => {
                    (first.trim_start().trim_start_matches("space:").trim().to_string(), rest.to_string())
                }
                _ => (String::new(), text),
            };
            let body = body.trim();
            if !body.is_empty() {
                let _ = app.emit_to("main", "capture:submitted", serde_json::json!({ "text": body, "space": space }));
            }
        }
    });
}

#[derive(serde::Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Limit {
    pub(crate) provider: String,
    pub(crate) window: u64,
    pub(crate) used: f64,
    pub(crate) resets_at: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) credits: Option<String>,
}

fn curl_json(url: &str, headers: &[(String, String)]) -> Option<serde_json::Value> {
    use std::io::Write;
    #[cfg(windows)]
    let mut curl = crate::engine::system_command("curl.exe");
    #[cfg(not(windows))]
    let mut curl = Command::new("/usr/bin/curl");
    let mut child = curl
        .args(["-sS", "--max-time", "12", "-H", "@-", url])
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
        .ok()?;
    {
        let mut stdin = child.stdin.take()?;
        for (k, v) in headers {
            let _ = writeln!(stdin, "{k}: {v}");
        }
    }
    let out = child.wait_with_output().ok()?;
    serde_json::from_slice(&out.stdout).ok()
}

fn curl_post(url: &str, content_type: &str, body: &str) -> Option<(u16, String)> {
    use std::io::Write;
    #[cfg(windows)]
    let mut curl = crate::engine::system_command("curl.exe");
    #[cfg(not(windows))]
    let mut curl = Command::new("/usr/bin/curl");
    let mut child = curl
        .args(["-sS", "--max-time", "20", "-X", "POST", "-H", &format!("Content-Type: {content_type}"), "-H", "Accept: application/json", "-A", "Bun/1.3.4", "--data-binary", "@-", "-w", "\n%{http_code}", url])
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
        .ok()?;
    {
        let mut stdin = child.stdin.take()?;
        let _ = stdin.write_all(body.as_bytes());
    }
    let out = child.wait_with_output().ok()?;
    let text = String::from_utf8_lossy(&out.stdout).to_string();
    let (body, code) = text.rsplit_once('\n')?;
    let code = code.trim().parse::<u16>().ok().filter(|c| *c > 0)?;
    Some((code, body.to_string()))
}

struct AuthLock(PathBuf);

impl AuthLock {
    fn take(target: &Path, wait: std::time::Duration) -> Option<AuthLock> {
        let lock = PathBuf::from(format!("{}.lock", target.display()));
        let until = std::time::Instant::now() + wait;
        loop {
            match std::fs::create_dir(&lock) {
                Ok(()) => return Some(AuthLock(lock)),
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                    let stale = std::fs::metadata(&lock).and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|d| d > std::time::Duration::from_secs(30));
                    if stale {
                        let _ = std::fs::remove_file(format!("{}.owner", lock.display()));
                        if std::fs::remove_dir(&lock).is_ok() {
                            continue;
                        }
                    }
                }
                Err(_) => return None,
            }
            if std::time::Instant::now() > until {
                return None;
            }
            std::thread::sleep(std::time::Duration::from_millis(150));
        }
    }
}

impl Drop for AuthLock {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir(&self.0);
    }
}

#[derive(PartialEq, Debug)]
enum Renew {
    Fresh,
    SignedOut,
    Failed,
}

const RENEWABLE: [&str; 2] = ["anthropic", "openai-codex"];

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn ended(code: u16, body: &str) -> bool {
    let b = body.to_lowercase();
    (400..500).contains(&code) && code != 429 && ["invalid_grant", "session has ended", "log in again", "revoked", "expired", "refresh_token_reused", "refresh_token_invalidated", "invalid refresh"].iter().any(|w| b.contains(w))
}

fn due(provider: &str, cred: &serde_json::Value) -> bool {
    let lead = if provider == "openai-codex" { 2 * 24 * 60 * 60_000 } else { 10 * 60_000 };
    cred["type"].as_str() == Some("oauth") && !cred["expires"].as_u64().is_some_and(|e| e > now_ms() + lead)
}

fn read_auth(path: &Path) -> Option<serde_json::Value> {
    serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()
}

fn write_auth(path: &Path, auth: &serde_json::Value) -> std::io::Result<()> {
    use std::io::Write;
    let tmp = PathBuf::from(format!("{}.{}.ondra.tmp", path.display(), std::process::id()));
    let _ = std::fs::remove_file(&tmp);
    let mut open = std::fs::OpenOptions::new();
    open.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        open.mode(0o600);
    }
    let done = open
        .open(&tmp)
        .and_then(|mut f| f.write_all(serde_json::to_string_pretty(auth)?.as_bytes()).and_then(|_| f.sync_all()))
        .and_then(|_| std::fs::rename(&tmp, path));
    if done.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    done
}

fn slot_of(cred: &serde_json::Value) -> String {
    let same = |s: &&serde_json::Value| ["refresh", "access"].iter().any(|k| s[*k].is_string() && s[*k] == cred[*k]);
    cred["accounts"].as_array().and_then(|l| l.iter().find(same)).and_then(|s| s["name"].as_str()).unwrap_or("default").to_string()
}

fn refresh_lock_target(path: &Path, provider: &str, slot: &str) -> PathBuf {
    use sha2::{Digest, Sha256};
    let id = Sha256::digest(serde_json::json!([provider, slot]).to_string().as_bytes());
    let hex: String = id.iter().map(|b| format!("{b:02x}")).collect();
    PathBuf::from(format!("{}.refresh-{hex}", path.display()))
}

fn exchange(provider: &str, refresh: &str) -> Option<(u16, String)> {
    if provider == "anthropic" {
        let body = serde_json::json!({ "grant_type": "refresh_token", "client_id": "9d1c250a-e61b-44d9-88ed-5944d1962f5e", "refresh_token": refresh }).to_string();
        return curl_post("https://platform.claude.com/v1/oauth/token", "application/json", &body);
    }
    let body = format!("grant_type=refresh_token&client_id=app_EMoamEEZ73f0CkXaXp7hrann&refresh_token={}", form_escape(refresh));
    curl_post("https://auth.openai.com/oauth/token", "application/x-www-form-urlencoded", &body)
}

fn renew_one(path: &Path, provider: &str, ask: &dyn Fn(&str, &str) -> Option<(u16, String)>) -> Renew {
    use std::time::Duration;
    let Some(auth) = read_auth(path) else { return Renew::Failed };
    let slot = slot_of(&auth[provider]);
    let Some(_turn) = AuthLock::take(&refresh_lock_target(path, provider, &slot), Duration::from_secs(30)) else { return Renew::Failed };
    let Some(auth) = read_auth(path) else { return Renew::Failed };
    let cred = &auth[provider];
    if !due(provider, cred) {
        return Renew::Fresh;
    }
    if slot_of(cred) != slot {
        return Renew::Failed;
    }
    let live = cred["expires"].as_u64().is_some_and(|e| e > now_ms());
    let Some(old) = cred["refresh"].as_str().map(str::to_string) else { return if live { Renew::Fresh } else { Renew::SignedOut } };
    let Some((code, body)) = ask(provider, &old) else { return Renew::Failed };
    if !(200..300).contains(&code) {
        if !ended(code, &body) {
            return Renew::Failed;
        }
        let rotated = read_auth(path).is_some_and(|a| a[provider]["refresh"].as_str().is_some_and(|r| r != old));
        return if rotated || live { Renew::Fresh } else { Renew::SignedOut };
    }
    let Ok(j) = serde_json::from_str::<serde_json::Value>(&body) else { return Renew::Failed };
    let (Some(access), Some(secs)) = (j["access_token"].as_str(), j["expires_in"].as_u64()) else { return Renew::Failed };
    let next = j["refresh_token"].as_str().unwrap_or(&old);
    let margin = if provider == "anthropic" { 5 * 60_000 } else { 0 };
    let expires = (now_ms() + secs * 1000).saturating_sub(margin);
    let put = |c: &mut serde_json::Value| {
        c["access"] = access.into();
        c["refresh"] = next.into();
        c["expires"] = expires.into();
    };
    for _ in 0..3 {
        let Some(_lock) = AuthLock::take(path, Duration::from_secs(35)) else { continue };
        let Some(mut auth) = read_auth(path) else { continue };
        let Some(c) = auth.get_mut(provider) else { return Renew::Fresh };
        if c["refresh"].as_str() != Some(old.as_str()) {
            return Renew::Fresh;
        }
        if let Some(s) = c["accounts"].as_array_mut().and_then(|l| l.iter_mut().find(|s| s["refresh"].as_str() == Some(old.as_str()))) {
            put(s);
        }
        put(c);
        if write_auth(path, &auth).is_ok() {
            return Renew::Fresh;
        }
    }
    Renew::Failed
}

fn form_escape(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

fn renew_auth(dir: &Path, ask: &dyn Fn(&str, &str) -> Option<(u16, String)>) -> &'static str {
    let path = dir.join("auth.json");
    let Some(auth) = read_auth(&path) else { return "none" };
    if !RENEWABLE.iter().any(|p| auth.get(*p).is_some()) {
        return "none";
    }
    let seen: Vec<Renew> = RENEWABLE.iter().filter(|p| due(p, &auth[**p])).map(|p| renew_one(&path, p, ask)).collect();
    if seen.contains(&Renew::SignedOut) {
        "signedOut"
    } else if seen.contains(&Renew::Failed) {
        "failed"
    } else {
        "fresh"
    }
}

#[tauri::command]
pub async fn account_renew(app: AppHandle, account_id: String) -> String {
    let dir = account_dir(&app, &account_id).unwrap_or_else(default_agent_dir);
    tauri::async_runtime::spawn_blocking(move || renew_auth(&dir, &exchange).to_string()).await.unwrap_or_else(|_| "failed".into())
}

#[tauri::command]
pub async fn account_limits(app: AppHandle, account_id: String) -> Vec<Limit> {
    let dir = account_dir(&app, &account_id).unwrap_or_else(default_agent_dir);
    let Ok(text) = std::fs::read_to_string(dir.join("auth.json")) else { return vec![] };
    let Ok(auth) = serde_json::from_str::<serde_json::Value>(&text) else { return vec![] };
    let mut out = Vec::new();
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);

    if let Some(c) = auth.get("openai-codex") {
        if let (Some(tok), Some(acc)) = (c["access"].as_str(), c["accountId"].as_str()) {
            let h = vec![
                ("Authorization".into(), format!("Bearer {tok}")),
                ("chatgpt-account-id".into(), acc.to_string()),
                ("User-Agent".into(), "ondra".into()),
            ];
            if let Some(j) = curl_json("https://chatgpt.com/backend-api/wham/usage", &h) {
                for key in ["primary_window", "secondary_window"] {
                    let w = &j["rate_limit"][key];
                    if let Some(used) = w["used_percent"].as_f64() {
                        out.push(Limit {
                            provider: "openai-codex".into(),
                            window: w["limit_window_seconds"].as_u64().unwrap_or(0) / 60,
                            used,
                            resets_at: w["reset_after_seconds"].as_u64().map(|s| now + s * 1000),
                            credits: None,
                        });
                    }
                }
                let c = &j["credits"];
                let credits = if c["unlimited"].as_bool() == Some(true) {
                    Some("무제한".to_string())
                } else if c["has_credits"].as_bool() == Some(true) {
                    Some(c["balance"].as_str().map(|b| b.to_string()).unwrap_or_else(|| "있음".into()))
                } else {
                    None
                };
                if credits.is_some() {
                    out.push(Limit { provider: "openai-codex".into(), window: 0, used: 0.0, resets_at: None, credits });
                }
            }
        }
    }
    if let Some(a) = auth.get("anthropic") {
        if let Some(tok) = a["access"].as_str() {
            let h = vec![
                ("Authorization".into(), format!("Bearer {tok}")),
                ("anthropic-beta".into(), "oauth-2025-04-20".into()),
                ("User-Agent".into(), "ondra".into()),
            ];
            if let Some(j) = curl_json("https://api.anthropic.com/api/oauth/usage", &h) {
                for (key, mins) in [("five_hour", 300u64), ("seven_day", 10080u64)] {
                    let w = &j[key];
                    if let Some(used) = w["utilization"].as_f64() {
                        let resets_at = w["resets_at"].as_str().and_then(|s| chrono_ms(s));
                        out.push(Limit { provider: "anthropic".into(), window: mins, used, resets_at, credits: None });
                    }
                }
                let x = &j["extra_usage"];
                if x["is_enabled"].as_bool() == Some(true) {
                    let dollars = |v: &serde_json::Value| v.as_f64().map(|c| format!("${:.2}", c / 100.0));
                    let label = match (dollars(&x["used_credits"]), dollars(&x["monthly_limit"])) {
                        (Some(u), Some(l)) => format!("{u} / {l}"),
                        (Some(u), None) => u,
                        _ => "켜짐".into(),
                    };
                    out.push(Limit { provider: "anthropic".into(), window: 0, used: x["utilization"].as_f64().unwrap_or(0.0), resets_at: None, credits: Some(label) });
                }
            }
        }
    }
    out
}

pub(crate) fn chrono_ms(s: &str) -> Option<u64> {
    let b = s.as_bytes();
    if b.len() < 19 {
        return None;
    }
    let n = |r: std::ops::Range<usize>| s.get(r)?.parse::<i64>().ok();
    let (y, mo, d, h, mi, se) = (n(0..4)?, n(5..7)?, n(8..10)?, n(11..13)?, n(14..16)?, n(17..19)?);
    let y2 = if mo <= 2 { y - 1 } else { y };
    let era = y2.div_euclid(400);
    let yoe = y2 - era * 400;
    let doy = (153 * (if mo > 2 { mo - 3 } else { mo + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    Some(((days * 86400 + h * 3600 + mi * 60 + se) * 1000) as u64)
}

fn jwt_claims(token: &str) -> Option<serde_json::Value> {
    let part = token.split('.').nth(1)?;
    let mut bits: u32 = 0;
    let mut n = 0;
    let mut out = Vec::with_capacity(part.len() * 3 / 4);
    for c in part.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'-' | b'+' => 62,
            b'_' | b'/' => 63,
            _ => continue,
        } as u32;
        bits = (bits << 6) | v;
        n += 6;
        if n >= 8 {
            n -= 8;
            out.push((bits >> n) as u8);
            bits &= (1 << n) - 1;
        }
    }
    serde_json::from_slice(&out).ok()
}

#[tauri::command]
pub async fn account_email(app: AppHandle, account_id: String) -> Option<String> {
    let dir = account_dir(&app, &account_id).unwrap_or_else(default_agent_dir);
    let text = std::fs::read_to_string(dir.join("auth.json")).ok()?;
    let auth = serde_json::from_str::<serde_json::Value>(&text).ok()?;
    if let Some(tok) = auth["openai-codex"]["access"].as_str() {
        if let Some(c) = jwt_claims(tok) {
            let e = c["https://api.openai.com/profile"]["email"].as_str().or(c["email"].as_str());
            if let Some(e) = e {
                return Some(e.to_string());
            }
        }
    }
    if let Some(tok) = auth["anthropic"]["access"].as_str() {
        let h = vec![
            ("Authorization".into(), format!("Bearer {tok}")),
            ("anthropic-beta".into(), "oauth-2025-04-20".into()),
            ("User-Agent".into(), "ondra".into()),
        ];
        if let Some(j) = curl_json("https://api.anthropic.com/api/oauth/profile", &h) {
            if let Some(e) = j["account"]["email"].as_str() {
                return Some(e.to_string());
            }
        }
    }
    None
}

#[derive(serde::Serialize)]
pub struct ArtifactFile {
    path: String,
    name: String,
    size: u64,
    modified: u64,
}

#[tauri::command(async)]
pub fn artifacts_list(app: AppHandle, worker_id: String) -> Vec<ArtifactFile> {
    let dir = artifacts_dir(app, worker_id);
    let mut out: Vec<ArtifactFile> = std::fs::read_dir(&dir)
        .map(|rd| {
            rd.flatten()
                .filter_map(|e| {
                    let m = e.metadata().ok()?;
                    if !m.is_file() {
                        return None;
                    }
                    let name = e.file_name().to_string_lossy().into_owned();
                    if name.starts_with('.') {
                        return None;
                    }
                    let modified = m.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis() as u64;
                    Some(ArtifactFile { path: e.path().to_string_lossy().into_owned(), name, size: m.len(), modified })
                })
                .collect()
        })
        .unwrap_or_default();
    out.sort_by(|a, b| b.modified.cmp(&a.modified));
    out
}

#[derive(serde::Serialize)]
pub struct TraceChunk {
    text: String,
    end: u64,
}

#[tauri::command]
pub async fn reverse_trace(app: AppHandle, worker_id: String, from: u64) -> TraceChunk {
    let path = std::path::PathBuf::from(artifacts_dir(app, worker_id)).join(".reverse/trace.jsonl");
    tauri::async_runtime::spawn_blocking(move || read_lines_from(&path, from)).await.unwrap_or(TraceChunk { text: String::new(), end: from })
}

const TRACE_CHUNK: u64 = 32 * 1024 * 1024;

fn read_lines_from(path: &std::path::Path, from: u64) -> TraceChunk {
    use std::io::{Read, Seek, SeekFrom};
    let empty = |end| TraceChunk { text: String::new(), end };
    let Ok(mut f) = std::fs::File::open(path) else { return empty(0) };
    let len = f.metadata().map_or(0, |m| m.len());
    let from = if from > len { 0 } else { from };
    if f.seek(SeekFrom::Start(from)).is_err() {
        return empty(from);
    }
    let mut buf = Vec::new();
    if f.take(TRACE_CHUNK).read_to_end(&mut buf).is_err() {
        return empty(from);
    }
    let whole = buf.iter().rposition(|b| *b == b'\n').map_or(0, |i| i + 1);
    buf.truncate(whole);
    TraceChunk { text: String::from_utf8_lossy(&buf).into_owned(), end: from + whole as u64 }
}

#[cfg(test)]
mod renew_tests {
    use super::{now_ms, read_auth, refresh_lock_target, renew_auth, write_auth, AuthLock};
    use std::cell::Cell;
    use std::path::PathBuf;
    use std::time::Duration;

    fn home(name: &str, expires: u64) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ondra-renew-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        write_auth(&dir.join("auth.json"), &serde_json::json!({ "anthropic": { "type": "oauth", "access": "a1", "refresh": "r1", "expires": expires } })).unwrap();
        dir
    }
    const OK: &str = r#"{"access_token":"a2","refresh_token":"r2","expires_in":28800}"#;
    const ENDED: &str = r#"{"error":"invalid_grant"}"#;

    #[test]
    fn the_engine_and_the_app_wait_on_the_same_lock() {
        let p = refresh_lock_target(&PathBuf::from("/x/auth.json"), "anthropic", "default");
        assert_eq!(p, PathBuf::from("/x/auth.json.refresh-6e994a16031b7f3ab1f304c81eb523a0d593a6330edb73e5fb4443e30985bb33"));
    }

    #[test]
    fn a_due_sign_in_is_renewed_and_saved() {
        let dir = home("due", now_ms() + 60_000);
        assert_eq!(renew_auth(&dir, &|_, r| (r == "r1").then(|| (200, OK.into()))), "fresh");
        let a = read_auth(&dir.join("auth.json")).unwrap();
        assert_eq!((a["anthropic"]["access"].as_str(), a["anthropic"]["refresh"].as_str()), (Some("a2"), Some("r2")));
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(dir.join("auth.json")).unwrap().permissions().mode() & 0o777, 0o600);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_token_the_engine_renews_meanwhile_is_not_spent_again() {
        let dir = home("race", 1);
        let path = dir.join("auth.json");
        let held = AuthLock::take(&refresh_lock_target(&path, "anthropic", "default"), Duration::from_secs(1)).unwrap();
        let other = {
            let path = path.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(400));
                write_auth(&path, &serde_json::json!({ "anthropic": { "type": "oauth", "access": "a9", "refresh": "r9", "expires": now_ms() + 28_800_000 } })).unwrap();
                drop(held);
            })
        };
        let asked = Cell::new(0);
        assert_eq!(renew_auth(&dir, &|_, _| { asked.set(asked.get() + 1); Some((200, OK.into())) }), "fresh");
        other.join().unwrap();
        assert_eq!(asked.get(), 0);
        assert_eq!(read_auth(&path).unwrap()["anthropic"]["refresh"], "r9");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn only_a_refusal_of_the_current_token_signs_out() {
        let dir = home("ended", 1);
        let path = dir.join("auth.json");
        assert_eq!(renew_auth(&dir, &|_, _| None), "failed");
        assert_eq!(renew_auth(&dir, &|_, _| Some((503, "busy".into()))), "failed");
        assert_eq!(renew_auth(&dir, &|_, _| Some((400, ENDED.into()))), "signedOut");
        let login = |_: &str, _: &str| {
            write_auth(&path, &serde_json::json!({ "anthropic": { "type": "oauth", "access": "n", "refresh": "new", "expires": now_ms() + 28_800_000 } })).unwrap();
            Some((400, ENDED.to_string()))
        };
        assert_eq!(renew_auth(&dir, &login), "fresh");
        assert_eq!(read_auth(&path).unwrap()["anthropic"]["refresh"], "new");
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod scratch_tests {
    use super::scratch_dir;

    #[test]
    fn scratch_is_a_per_job_folder_in_the_system_temp_folder() {
        let id = format!("job-{}", std::process::id());
        let dir = scratch_dir(&id);
        assert!(dir.is_dir());
        assert_eq!(dir, std::env::temp_dir().join("ondra-scratch").join(&id));
        assert_eq!(scratch_dir("../../x").file_name().unwrap(), "x");
        let _ = std::fs::remove_dir(&dir);
    }
}

#[cfg(test)]
mod trace_tests {
    use super::read_lines_from;

    #[test]
    fn state_is_saved_part_by_part_and_read_back_whole() {
        use super::{load_parts, part_file, save_parts, Held};
        let dir = std::env::temp_dir().join(format!("ondra-state-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let m = |kv: &[(&str, &str)]| kv.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect::<std::collections::HashMap<_, _>>();
        let s = |l: &[&str]| l.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        let mut held = Held::default();
        let missing = save_parts(&dir, &mut held, &s(&["version", "space"]), m(&[("version", "3"), ("space", "\"home\"")]), &s(&["b", "a"]), m(&[("a", r#"{"id":"a"}"#), ("b", r#"{"id":"b"}"#)])).unwrap();
        assert!(missing.fields.is_empty() && missing.tasks.is_empty());
        let text = load_parts(&dir, &mut Held::default()).unwrap();
        assert_eq!(text, r#"{"tasks":[{"id":"b"},{"id":"a"}],"version":3,"space":"home"}"#);
        let v: serde_json::Value = serde_json::from_str(&text).unwrap();
        assert_eq!(v["tasks"][1]["id"], "a");

        let a = dir.join(part_file("t", "a"));
        let before = std::fs::metadata(&a).unwrap().modified().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        save_parts(&dir, &mut held, &s(&["version", "space"]), m(&[("space", "\"work\"")]), &s(&["b", "a"]), m(&[("a", r#"{"id":"a"}"#), ("b", r#"{"id":"b","x":1}"#)])).unwrap();
        assert_eq!(std::fs::metadata(&a).unwrap().modified().unwrap(), before);
        assert_eq!(load_parts(&dir, &mut Held::default()).unwrap(), r#"{"tasks":[{"id":"b","x":1},{"id":"a"}],"version":3,"space":"work"}"#);

        let mut fresh = Held::default();
        let missing = save_parts(&dir, &mut fresh, &s(&["version"]), m(&[]), &s(&["a", "c"]), m(&[("c", r#"{"id":"c"}"#)])).unwrap();
        assert_eq!((missing.fields, missing.tasks), (s(&["version"]), s(&["a"])));
        assert!(load_parts(&dir, &mut Held::default()).unwrap().contains(r#""space":"work""#));

        let mut back = Held::default();
        load_parts(&dir, &mut back).unwrap();
        let missing = save_parts(&dir, &mut back, &s(&["version", "space"]), m(&[]), &s(&["a"]), m(&[])).unwrap();
        assert!(missing.fields.is_empty() && missing.tasks.is_empty());
        assert!(!dir.join(part_file("t", "b")).exists());
        assert_eq!(load_parts(&dir, &mut Held::default()).unwrap(), r#"{"tasks":[{"id":"a"}],"version":3,"space":"work"}"#);

        assert_ne!(part_file("f", "memoryNow"), part_file("f", "memorynow"));
        assert_eq!(part_file("t", "tmw1#2"), "t.tmw1%232.json");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn reads_whole_new_lines_only() {
        let path = std::env::temp_dir().join(format!("ondra-trace-{}.jsonl", std::process::id()));
        std::fs::write(&path, "{\"a\":1}\n{\"b\":2}\n{\"c\"").unwrap();
        let first = read_lines_from(&path, 0);
        assert_eq!(first.text, "{\"a\":1}\n{\"b\":2}\n");
        assert_eq!(first.end, 16);
        std::fs::write(&path, "{\"a\":1}\n{\"b\":2}\n{\"c\":3}\n").unwrap();
        assert_eq!(read_lines_from(&path, first.end).text, "{\"c\":3}\n");
        std::fs::write(&path, "{\"d\":4}\n").unwrap();
        assert_eq!(read_lines_from(&path, 40).text, "{\"d\":4}\n");
        let _ = std::fs::remove_file(&path);
        assert_eq!(read_lines_from(&path, 0).end, 0);
    }
}

#[cfg(all(test, not(windows)))]
mod terminal_tests {
    use super::shell_script;

    #[test]
    fn space_shell_starts_in_the_folder_with_the_space_env() {
        let dir = std::env::temp_dir().join(format!("ondra-term-{}", std::process::id()));
        let odd = dir.join("it's here");
        std::fs::create_dir_all(&odd).unwrap();
        let env = vec![
            ("GH_CONFIG_DIR".to_string(), "/x/it's gh".to_string()),
            ("PATH".to_string(), "/x/shims".to_string()),
            ("BAD KEY".to_string(), "no".to_string()),
        ];
        let script = shell_script(&odd.display().to_string(), &env);
        assert!(!script.contains("BAD KEY"));
        let file = dir.join("t.command");
        std::fs::write(&file, &script).unwrap();
        let out = std::process::Command::new(crate::engine::DEFAULT_SHELL)
            .arg(&file)
            .env("SHELL", "/bin/sh")
            .env("ENV", "/dev/null")
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .spawn()
            .and_then(|mut c| {
                use std::io::Write;
                c.stdin.take().unwrap().write_all(b"pwd; echo \"$GH_CONFIG_DIR\"; echo \"$PATH\" | cut -d: -f1\n")?;
                c.wait_with_output()
            })
            .unwrap();
        let text = String::from_utf8_lossy(&out.stdout);
        let lines: Vec<&str> = text.lines().collect();
        assert!(lines[0].ends_with("it's here"), "{text}");
        assert_eq!(lines[1], "/x/it's gh");
        assert_eq!(lines[2], "/x/shims");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
