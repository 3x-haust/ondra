use serde::{Deserialize, Serialize};
use std::{
    cmp::Ordering,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{Condvar, Mutex, OnceLock},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager};

#[derive(Deserialize, Serialize, Clone, Debug, PartialEq)]
pub struct Piece {
    pub path: String,
    pub size: u64,
    pub sha256: String,
}

#[derive(Deserialize, Serialize, Clone, Debug, PartialEq)]
pub struct Component {
    pub name: String,
    pub version: String,
    pub sha256: String,
    pub size: u64,
    pub url: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub lazy: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub files: Vec<Piece>,
}

#[derive(Deserialize, Serialize, Default, Debug, PartialEq)]
pub struct Manifest {
    #[serde(default)]
    pub components: Vec<Component>,
}

impl Manifest {
    pub fn get(&self, name: &str) -> Option<&Component> {
        self.components.iter().find(|c| c.name == name)
    }
}

fn plain(s: &str) -> bool {
    !s.is_empty() && s.len() <= 96 && !s.starts_with('.') && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

fn hex(s: &str) -> bool {
    s.len() == 64 && s.chars().all(|x| matches!(x, '0'..='9' | 'a'..='f'))
}

pub fn parse_manifest(text: &str) -> Result<Manifest, String> {
    let m: Manifest = serde_json::from_str(text).map_err(|e| format!("components.json: {e}"))?;
    for (i, c) in m.components.iter().enumerate() {
        if !plain(&c.name) || !plain(&c.version) {
            return Err(format!("components.json: bad name or version: {} {}", c.name, c.version));
        }
        if !hex(&c.sha256) {
            return Err(format!("components.json: {} has no sha256", c.name));
        }
        if !c.url.starts_with("https://") || c.size == 0 {
            return Err(format!("components.json: {} has no https url or size", c.name));
        }
        if c.files.iter().any(|f| !f.path.split('/').all(plain) || !hex(&f.sha256)) || (!c.files.is_empty() && c.files.iter().map(|f| f.size).sum::<u64>() != c.size) {
            return Err(format!("components.json: {} has a bad file list", c.name));
        }
        if m.components[..i].iter().any(|o| o.name == c.name) {
            return Err(format!("components.json: {} twice", c.name));
        }
    }
    Ok(m)
}

pub fn compare_versions(a: &str, b: &str) -> Ordering {
    let (an, ar) = a.split_once('-').unwrap_or((a, ""));
    let (bn, br) = b.split_once('-').unwrap_or((b, ""));
    let (mut x, mut y) = (an.split('.'), bn.split('.'));
    loop {
        match (x.next(), y.next()) {
            (None, None) => return ar.cmp(br),
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (Some(p), Some(q)) => {
                let o = match (p.parse::<u64>(), q.parse::<u64>()) {
                    (Ok(m), Ok(n)) => m.cmp(&n),
                    _ => p.cmp(q),
                };
                if o != Ordering::Equal {
                    return o;
                }
            }
        }
    }
}

pub fn sha256_file(path: &Path) -> std::io::Result<String> {
    use sha2::{Digest, Sha256};
    let mut file = std::fs::File::open(path)?;
    let mut hash = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hash.update(&buf[..n]);
    }
    Ok(hash.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

pub fn verify(path: &Path, size: u64, sha256: &str) -> Result<(), String> {
    let len = std::fs::metadata(path).map_err(|e| e.to_string())?.len();
    if len != size {
        return Err(format!("size {len}, expected {size}"));
    }
    let got = sha256_file(path).map_err(|e| e.to_string())?;
    if got != sha256 {
        return Err(format!("checksum {got}, expected {sha256}"));
    }
    Ok(())
}

pub fn complete(name: &str, dir: &Path) -> bool {
    match name {
        "engine" => dir.join(if cfg!(windows) { "ondra-engine.exe" } else { "ondra-engine" }).is_file() && dir.join("package.json").is_file(),
        "chrome" => crate::tools::chrome_in(dir).is_some(),
        "binary-analysis" => dir.join("bin/radare2").is_file(),
        "voice" => crate::lab_call::complete_runtime(dir),
        "voice-tts" | "voice-asr" => dir.join("config.json").is_file(),
        #[cfg(target_os = "macos")]
        "cef" => crate::chrome::complete(dir),
        _ => dir.is_dir(),
    }
}

pub fn resolve(candidates: impl IntoIterator<Item = PathBuf>, complete: impl Fn(&Path) -> bool) -> Option<PathBuf> {
    candidates.into_iter().find(|d| complete(d))
}

pub fn installed(dir: &Path) -> Vec<String> {
    let mut list: Vec<String> = std::fs::read_dir(dir)
        .map(|r| r.flatten().filter(|e| e.path().is_dir()).filter_map(|e| e.file_name().into_string().ok()).filter(|n| plain(n)).collect())
        .unwrap_or_default();
    list.sort_by(|a, b| compare_versions(b, a));
    list
}

pub fn candidates(root: Option<&Path>, want: Option<&str>, bundle: Option<&Path>, dev: Option<&Path>, name: &str) -> Vec<PathBuf> {
    let mut list = Vec::new();
    if let (Some(root), Some(v)) = (root, want) {
        list.push(root.join(name).join(v));
    }
    if let Some(b) = bundle {
        list.push(b.join("components").join(name));
    }
    if let Some(d) = dev {
        list.push(d.join(name));
    }
    if let Some(root) = root {
        list.extend(installed(&root.join(name)).into_iter().filter(|v| Some(v.as_str()) != want).map(|v| root.join(name).join(v)));
    }
    list
}

static MANIFEST: OnceLock<Manifest> = OnceLock::new();

pub fn manifest(app: &AppHandle) -> &'static Manifest {
    MANIFEST.get_or_init(|| {
        if cfg!(debug_assertions) {
            return Manifest::default();
        }
        let file = app.path().resource_dir().ok().map(|d| d.join("components.json"));
        let text = file.and_then(|f| std::fs::read_to_string(f).ok()).unwrap_or_default();
        if text.is_empty() {
            return Manifest::default();
        }
        parse_manifest(&text).unwrap_or_else(|e| {
            eprintln!("{e}");
            Manifest::default()
        })
    })
}

fn root(app: &AppHandle) -> Option<PathBuf> {
    (!cfg!(debug_assertions)).then(|| crate::engine::data_dir(app).join("components"))
}

fn dev_dir() -> Option<PathBuf> {
    cfg!(debug_assertions).then(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources"))
}

pub fn path(app: &AppHandle, name: &str) -> Option<PathBuf> {
    #[cfg(not(target_os = "macos"))]
    if name == "engine" {
        return app.path().resource_dir().ok().map(|d| d.join("engine")).filter(|d| complete(name, d));
    }
    let want = manifest(app).get(name).map(|c| c.version.as_str());
    let bundle = app.path().resource_dir().ok();
    resolve(candidates(root(app).as_deref(), want, bundle.as_deref(), dev_dir().as_deref(), name), |d| complete(name, d))
}

pub fn expected(app: &AppHandle, name: &str) -> Option<PathBuf> {
    let c = manifest(app).get(name)?;
    Some(root(app)?.join(name).join(&c.version))
}

#[derive(Serialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Queued,
    Copying,
    Downloading,
    Ready,
    Failed,
    Absent,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub name: String,
    pub version: String,
    pub state: State,
    pub percent: i32,
    pub size: u64,
    pub error: Option<String>,
}

#[derive(Default)]
struct Board {
    list: Mutex<Vec<Status>>,
    changed: Condvar,
}

fn board() -> &'static Board {
    static B: OnceLock<Board> = OnceLock::new();
    B.get_or_init(Board::default)
}

fn set(app: &AppHandle, name: &str, state: State, percent: i32, error: Option<String>) {
    let b = board();
    let list = {
        let mut list = b.list.lock().unwrap();
        let Some(s) = list.iter_mut().find(|s| s.name == name) else { return };
        if s.state == state && s.percent == percent && s.error == error {
            return;
        }
        (s.state, s.percent, s.error) = (state, percent, error);
        list.clone()
    };
    b.changed.notify_all();
    let _ = app.emit("components:status", list);
}

#[tauri::command]
pub fn components_status() -> Vec<Status> {
    board().list.lock().unwrap().clone()
}

pub fn wait(name: &str, limit: Duration) -> State {
    let b = board();
    let until = Instant::now() + limit;
    let mut list = b.list.lock().unwrap();
    loop {
        let state = list.iter().find(|s| s.name == name).map_or(State::Ready, |s| s.state);
        let now = Instant::now();
        if matches!(state, State::Ready | State::Failed | State::Absent) || now >= until {
            return state;
        }
        list = b.changed.wait_timeout(list, until - now).unwrap().0;
    }
}

pub fn wait_usable(app: &AppHandle, name: &str, limit: Duration) -> State {
    if path(app, name).is_some() {
        return State::Ready;
    }
    wait(name, limit)
}

#[tauri::command]
pub async fn components_wait(app: AppHandle, name: String) -> State {
    tauri::async_runtime::spawn_blocking(move || wait_usable(&app, &name, Duration::from_secs(15 * 60))).await.unwrap_or(State::Failed)
}

pub fn start(app: &AppHandle) {
    let Some(root) = root(app) else { return };
    let voice = crate::lab_call::supported();
    let wanted: Vec<Component> = manifest(app).components.iter().filter(|c| voice || !c.name.starts_with("voice")).cloned().collect();
    if wanted.is_empty() {
        return;
    }
    let absent = |c: &Component| c.lazy && installed(&root.join(&c.name)).is_empty();
    *board().list.lock().unwrap() = wanted
        .iter()
        .map(|c| {
            let ready = complete(&c.name, &root.join(&c.name).join(&c.version));
            let state = if ready { State::Ready } else if absent(c) { State::Absent } else { State::Queued };
            Status { name: c.name.clone(), version: c.version.clone(), state, percent: if ready { 100 } else { 0 }, size: c.size, error: None }
        })
        .collect();
    let wanted: Vec<Component> = wanted.into_iter().filter(|c| !absent(c)).collect();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut pending = wanted;
        let mut pause = Duration::from_secs(10);
        loop {
            let mut failed = Vec::new();
            for c in pending {
                match prepare(&app, &root, &c).await {
                    Ok(()) => set(&app, &c.name, State::Ready, 100, None),
                    Err(e) => {
                        eprintln!("component {} {}: {e}", c.name, c.version);
                        set(&app, &c.name, State::Failed, 0, Some(e));
                        failed.push(c);
                    }
                }
            }
            let (root2, keep) = (root.clone(), manifest(&app).components.clone());
            let _ = tauri::async_runtime::spawn_blocking(move || clean(&root2, &keep)).await;
            if failed.is_empty() {
                return;
            }
            tokio_sleep(pause).await;
            pause = (pause * 3).min(Duration::from_secs(10 * 60));
            pending = failed;
        }
    });
}

pub fn claim(names: &[String]) -> Vec<String> {
    let b = board();
    let mut list = b.list.lock().unwrap();
    let mut taken = Vec::new();
    for s in list.iter_mut().filter(|s| names.contains(&s.name) && matches!(s.state, State::Absent | State::Failed)) {
        (s.state, s.percent, s.error) = (State::Queued, 0, None);
        taken.push(s.name.clone());
    }
    if !taken.is_empty() {
        b.changed.notify_all();
    }
    taken
}

#[tauri::command]
pub fn components_install(app: AppHandle, names: Vec<String>) -> Vec<Status> {
    let Some(root) = root(&app) else { return components_status() };
    let taken = claim(&names);
    let jobs: Vec<Component> = manifest(&app).components.iter().filter(|c| taken.contains(&c.name)).cloned().collect();
    if !jobs.is_empty() {
        let list = components_status();
        let _ = app.emit("components:status", list);
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            if let Err(e) = room(&root, jobs.iter().map(|c| needs(&root, c)).sum()) {
                for c in &jobs {
                    set(&app, &c.name, State::Failed, 0, Some(e.clone()));
                }
                return;
            }
            for c in jobs {
                match prepare(&app, &root, &c).await {
                    Ok(()) => set(&app, &c.name, State::Ready, 100, None),
                    Err(e) => {
                        eprintln!("component {} {}: {e}", c.name, c.version);
                        set(&app, &c.name, State::Failed, 0, Some(e));
                    }
                }
            }
        });
    }
    components_status()
}

const SPARE: u64 = 1_000_000_000;

pub fn free_space(dir: &Path) -> Option<u64> {
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::ffi::OsStrExt;
        let path = std::ffi::CString::new(dir.as_os_str().as_bytes()).ok()?;
        let mut stat: libc::statvfs = unsafe { std::mem::zeroed() };
        if unsafe { libc::statvfs(path.as_ptr(), &mut stat) } != 0 {
            return None;
        }
        #[allow(clippy::unnecessary_cast)]
        return Some(stat.f_bavail as u64 * stat.f_frsize as u64);
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = dir;
        None
    }
}

fn part_of(root: &Path, c: &Component) -> PathBuf {
    root.join(".downloads").join(format!("{}-{}.part", c.name, c.version))
}

fn needs(root: &Path, c: &Component) -> u64 {
    if complete(&c.name, &root.join(&c.name).join(&c.version)) {
        return 0;
    }
    if c.files.is_empty() {
        return c.size * 5;
    }
    let part = part_of(root, c);
    c.files.iter().map(|f| f.size.saturating_sub(std::fs::metadata(part.join(&f.path)).map_or(0, |m| m.len()))).sum()
}

fn short_by(free: u64, need: u64) -> Option<u64> {
    (need > 0 && free < need + SPARE).then(|| need + SPARE - free)
}

fn room(root: &Path, need: u64) -> Result<(), String> {
    let _ = std::fs::create_dir_all(root);
    match free_space(root).and_then(|free| short_by(free, need)) {
        Some(short) => Err(format!("space:{short}")),
        None => Ok(()),
    }
}

async fn download_files(c: &Component, part: &Path, progress: &(dyn Fn(i32) + Sync)) -> Result<(), String> {
    let mut done = 0;
    for f in &c.files {
        let (size, sha) = (f.size, f.sha256.clone());
        let url = format!("{}/{}", c.url.trim_end_matches('/'), f.path);
        fetch(&url, f.size, &part.join(&f.path), move |p| verify(p, size, &sha), &|have| progress((((done + have) * 100) / c.size.max(1)).min(99) as i32)).await?;
        done += f.size;
    }
    Ok(())
}

async fn tokio_sleep(d: Duration) {
    let _ = tauri::async_runtime::spawn_blocking(move || std::thread::sleep(d)).await;
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())
}

async fn prepare(app: &AppHandle, root: &Path, c: &Component) -> Result<(), String> {
    let home = root.join(&c.name);
    let dir = home.join(&c.version);
    if complete(&c.name, &dir) {
        return Ok(());
    }
    std::fs::create_dir_all(&home).map_err(|e| e.to_string())?;
    let lock = {
        let at = home.join(".lock");
        blocking(move || Lock::take(&at)).await??
    };
    let result = async {
        if complete(&c.name, &dir) {
            return Ok(());
        }
        sweep(&home);
        let bundled = app.path().resource_dir().ok().map(|d| d.join("components").join(&c.name)).filter(|d| complete(&c.name, d));
        if let Some(src) = bundled {
            set(app, &c.name, State::Copying, 0, None);
            let (name, dir2) = (c.name.clone(), dir.clone());
            return blocking(move || install_from(&name, &dir2, |tmp| clone_tree(&src, tmp))).await?;
        }
        set(app, &c.name, State::Downloading, 0, None);
        let part = part_of(root, c);
        let fetching = home.join(".fetching");
        if c.lazy {
            room(root, needs(root, c))?;
        }
        let moved = |percent| {
            set(app, &c.name, State::Downloading, percent, None);
            let _ = std::fs::write(&fetching, b"");
        };
        if !c.files.is_empty() {
            download_files(c, &part, &moved).await?;
            set(app, &c.name, State::Copying, 100, None);
            let (name, dir2) = (c.name.clone(), dir.clone());
            return blocking(move || install_from(&name, &dir2, |tmp| std::fs::rename(&part, tmp).map_err(|e| e.to_string()))).await?;
        }
        download(c, &part, &moved).await?;
        set(app, &c.name, State::Copying, 100, None);
        let (name, dir2, part2) = (c.name.clone(), dir.clone(), part.clone());
        blocking(move || install_from(&name, &dir2, |tmp| unpack(&part2, tmp))).await??;
        let _ = std::fs::remove_file(&part);
        Ok(())
    }
    .await;
    let _ = std::fs::remove_file(home.join(".fetching"));
    drop(lock);
    result
}

pub fn install_from(name: &str, dir: &Path, fill: impl FnOnce(&Path) -> Result<(), String>) -> Result<(), String> {
    let home = dir.parent().ok_or("no parent")?;
    let version = dir.file_name().and_then(|n| n.to_str()).ok_or("no version")?;
    let tmp = home.join(format!(".{version}.{}.tmp", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp);
    let filled = fill(&tmp).and_then(|_| if complete(name, &tmp) { Ok(()) } else { Err(format!("{name} {version} is incomplete")) });
    #[cfg(target_os = "macos")]
    if filled.is_ok() {
        let _ = Command::new("/usr/bin/xattr").args(["-dr", "com.apple.quarantine"]).arg(&tmp).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status();
    }
    if let Err(e) = filled {
        let _ = std::fs::remove_dir_all(&tmp);
        return Err(e);
    }
    if complete(name, dir) {
        let _ = std::fs::remove_dir_all(&tmp);
        return Ok(());
    }
    if dir.exists() {
        let _ = std::fs::remove_dir_all(dir);
    }
    std::fs::rename(&tmp, dir).map_err(|e| {
        let _ = std::fs::remove_dir_all(&tmp);
        e.to_string()
    })
}

fn clone_tree(src: &Path, tmp: &Path) -> Result<(), String> {
    let quiet = |c: &mut Command| c.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status().is_ok_and(|s| s.success());
    if quiet(Command::new("/bin/cp").arg("-cRp").arg(src).arg(tmp)) {
        return Ok(());
    }
    let _ = std::fs::remove_dir_all(tmp);
    if quiet(Command::new("/usr/bin/ditto").arg(src).arg(tmp)) {
        return Ok(());
    }
    Err(format!("could not copy {}", src.display()))
}

fn unpack(archive: &Path, tmp: &Path) -> Result<(), String> {
    std::fs::create_dir_all(tmp).map_err(|e| e.to_string())?;
    #[cfg(not(target_os = "macos"))]
    {
        let file = std::fs::File::open(archive).map_err(|e| e.to_string())?;
        return zip::ZipArchive::new(file).and_then(|mut z| z.extract(tmp)).map_err(|e| format!("unpack: {e}"));
    }
    #[cfg(target_os = "macos")]
    {
    let out = Command::new("/usr/bin/tar").arg("-xf").arg(archive).arg("-C").arg(tmp).stdin(Stdio::null()).output().map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(format!("unpack: {}", String::from_utf8_lossy(&out.stderr).trim()));
    }
    Ok(())
    }
}

fn sweep(home: &Path) {
    for e in std::fs::read_dir(home).into_iter().flatten().flatten() {
        let n = e.file_name().to_string_lossy().into_owned();
        if n.starts_with('.') && n.ends_with(".tmp") {
            let _ = std::fs::remove_dir_all(e.path());
        }
    }
}

pub fn client() -> Result<reqwest::Client, String> {
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    reqwest::Client::builder()
        .user_agent(concat!("Ondra/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())
}

pub async fn download(c: &Component, part: &Path, progress: &(dyn Fn(i32) + Sync)) -> Result<(), String> {
    let (size, sha) = (c.size, c.sha256.clone());
    fetch(&c.url, c.size, part, move |p| verify(p, size, &sha), &|have| progress(((have * 100) / size.max(1)).min(99) as i32)).await
}

const DROPS: u32 = 5;
const PAUSE: Duration = Duration::from_secs(if cfg!(test) { 0 } else { 4 });

pub async fn fetch(url: &str, size: u64, part: &Path, check: impl Fn(&Path) -> Result<(), String> + Clone + Send + 'static, progress: &(dyn Fn(u64) + Sync)) -> Result<(), String> {
    std::fs::create_dir_all(part.parent().ok_or("no parent")?).map_err(|e| e.to_string())?;
    let http = client()?;
    let mut fresh = false;
    let len = || std::fs::metadata(part).map(|m| m.len()).unwrap_or(0);
    let (mut best, mut stuck) = (len(), DROPS);
    loop {
        if let Err(e) = fetch_part(&http, url, size, part, progress).await {
            let have = len();
            stuck = if have > best { 0 } else { stuck + 1 };
            best = best.max(have);
            if stuck >= DROPS {
                return Err(e);
            }
            tokio_sleep(PAUSE * stuck).await;
            continue;
        }
        let (p, check) = (part.to_path_buf(), check.clone());
        match blocking(move || check(&p)).await? {
            Ok(()) => return Ok(()),
            Err(e) if fresh => {
                let _ = std::fs::remove_file(part);
                return Err(e);
            }
            Err(_) => {
                let _ = std::fs::remove_file(part);
                fresh = true;
                (best, stuck) = (0, 0);
            }
        }
    }
}

async fn fetch_part(http: &reqwest::Client, url: &str, size: u64, part: &Path, progress: &(dyn Fn(u64) + Sync)) -> Result<(), String> {
    use futures_util::StreamExt;
    let mut have = std::fs::metadata(part).map(|m| m.len()).unwrap_or(0);
    if have > size {
        let _ = std::fs::remove_file(part);
        have = 0;
    }
    if have == size {
        return Ok(());
    }
    let mut req = http.get(url);
    if have > 0 {
        req = req.header(reqwest::header::RANGE, format!("bytes={have}-"));
    }
    let res = req.send().await.map_err(|e| e.to_string())?;
    let append = match res.status().as_u16() {
        206 if have > 0 => true,
        200 => false,
        416 => {
            let _ = std::fs::remove_file(part);
            return Err("range not satisfiable".into());
        }
        s => return Err(format!("HTTP {s}")),
    };
    if !append {
        have = 0;
    }
    let mut file = std::fs::OpenOptions::new().create(true).write(true).append(append).truncate(!append).open(part).map_err(|e| e.to_string())?;
    let mut stream = res.bytes_stream();
    let mut beat = Instant::now() - Duration::from_secs(10);
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| e.to_string())?;
        file.write_all(&chunk).map_err(|e| e.to_string())?;
        have += chunk.len() as u64;
        if have > size {
            drop(file);
            let _ = std::fs::remove_file(part);
            return Err("more bytes than expected".into());
        }
        if beat.elapsed() >= Duration::from_millis(500) {
            beat = Instant::now();
            progress(have);
        }
    }
    file.flush().map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(target_os = "macos")]
fn running() -> Option<Vec<String>> {
    let out = Command::new("/bin/ps").args(["-axww", "-o", "command="]).stderr(Stdio::null()).output().ok()?;
    Some(String::from_utf8_lossy(&out.stdout).lines().map(str::to_string).collect())
}

#[cfg(target_os = "linux")]
fn running() -> Option<Vec<String>> {
    let procs = std::fs::read_dir("/proc").ok()?.flatten().filter(|e| e.file_name().to_string_lossy().chars().all(|c| c.is_ascii_digit()));
    Some(procs.filter_map(|e| std::fs::read(e.path().join("cmdline")).ok()).map(|c| String::from_utf8_lossy(&c).replace('\0', " ")).collect())
}

#[cfg(windows)]
fn running() -> Option<Vec<String>> {
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS};
    let mut pids = Vec::new();
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == INVALID_HANDLE_VALUE {
            return None;
        }
        let mut e: PROCESSENTRY32W = std::mem::zeroed();
        e.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut more = Process32FirstW(snap, &mut e) != 0;
        while more {
            pids.push(e.th32ProcessID);
            more = Process32NextW(snap, &mut e) != 0;
        }
        CloseHandle(snap);
    }
    Some(pids.into_iter().filter_map(crate::keychain::exe_of).map(|p| p.display().to_string()).collect())
}

#[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
fn running() -> Option<Vec<String>> {
    None
}

pub fn removable(installed: &[String], want: &str, in_use: impl Fn(&str) -> bool) -> Vec<String> {
    let mut others = installed.iter().filter(|v| v.as_str() != want);
    let _previous = others.next();
    others.filter(|v| !in_use(v)).cloned().collect()
}

fn clean(root: &Path, keep: &[Component]) {
    let procs = running();
    for c in keep.iter().filter(|_| procs.is_some()) {
        let procs = procs.as_deref().unwrap_or_default();
        let home = root.join(&c.name);
        let list = installed(&home);
        for v in removable(&list, &c.version, |v| {
            let dir = format!("{}{}", home.join(v).display(), std::path::MAIN_SEPARATOR);
            procs.iter().any(|p| p.contains(&dir))
        }) {
            let _ = std::fs::remove_dir_all(home.join(v));
        }
    }
    for e in std::fs::read_dir(root).into_iter().flatten().flatten() {
        let n = e.file_name().to_string_lossy().into_owned();
        if !n.starts_with('.') && e.path().is_dir() && !keep.iter().any(|c| c.name == n) {
            let _ = std::fs::remove_dir_all(e.path());
        }
    }
    for e in std::fs::read_dir(root.join(".downloads")).into_iter().flatten().flatten() {
        let n = e.file_name().to_string_lossy().into_owned();
        if !keep.iter().any(|c| n == format!("{}-{}.part", c.name, c.version)) {
            let _ = if e.path().is_dir() { std::fs::remove_dir_all(e.path()) } else { std::fs::remove_file(e.path()) };
        }
    }
}

struct Lock(#[allow(dead_code)] std::fs::File);

impl Lock {
    fn take(at: &Path) -> Result<Lock, String> {
        let file = std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(at).map_err(|e| e.to_string())?;
        #[cfg(target_os = "macos")]
        {
            use std::os::fd::AsRawFd;
            if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX) } != 0 {
                return Err(std::io::Error::last_os_error().to_string());
            }
        }
        Ok(Lock(file))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("ondra-components-{tag}-{}-{:?}", std::process::id(), std::thread::current().id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    const SHA: &str = "b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9";

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn chrome_zip_unpacks_into_a_runnable_browser() {
        use std::io::Write;
        let dir = tmp("zip");
        let archive = dir.join("chrome.zip");
        let exe = format!("chrome-headless-shell{}", std::env::consts::EXE_SUFFIX);
        let mut z = zip::ZipWriter::new(std::fs::File::create(&archive).unwrap());
        let opts = zip::write::SimpleFileOptions::default().unix_permissions(0o755);
        z.start_file(format!("chrome-headless-shell-x/{exe}"), opts).unwrap();
        z.write_all(b"#!/bin/sh\n").unwrap();
        z.finish().unwrap();
        let out = dir.join("out");
        unpack(&archive, &out).unwrap();
        let bin = crate::tools::chrome_in(&out).expect("the browser in the unpacked folder");
        assert!(complete("chrome", &out));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&bin).unwrap().permissions().mode() & 0o111, 0o111);
        }
        let _ = bin;
    }

    fn entry(name: &str, version: &str) -> String {
        format!(r#"{{"name":"{name}","version":"{version}","sha256":"{SHA}","size":11,"url":"https://github.com/3x-haust/ondra/releases/download/v1.0.0/{name}-{version}.tar.xz"}}"#)
    }

    #[test]
    fn reads_the_manifest() {
        let m = parse_manifest(&format!(r#"{{"components":[{},{}]}}"#, entry("chrome", "157.0.8103.38"), entry("engine", "1.5.0-ab12cd34ef56"))).unwrap();
        assert_eq!(m.components.len(), 2);
        assert_eq!(m.get("engine").unwrap().version, "1.5.0-ab12cd34ef56");
        assert!(m.get("nothing").is_none());
        assert_eq!(parse_manifest("{}").unwrap(), Manifest::default());
    }

    #[test]
    fn marks_components_fetched_only_on_request() {
        let lazy = entry("voice-tts", "1").replace("\"size\":11", "\"size\":11,\"lazy\":true");
        let m = parse_manifest(&format!(r#"{{"components":[{},{lazy}]}}"#, entry("engine", "1"))).unwrap();
        assert!(!m.get("engine").unwrap().lazy);
        assert!(m.get("voice-tts").unwrap().lazy);
        assert!(!serde_json::to_string(m.get("engine").unwrap()).unwrap().contains("lazy"));
    }

    #[test]
    fn claims_only_components_that_are_absent_or_failed() {
        let status = |name: &str, state| Status { name: name.into(), version: "1".into(), state, percent: 0, size: 1, error: Some("x".into()) };
        board().list.lock().unwrap().extend([status("claim-a", State::Absent), status("claim-b", State::Failed), status("claim-c", State::Downloading), status("claim-d", State::Ready)]);
        let names: Vec<String> = ["claim-a", "claim-b", "claim-c", "claim-d", "claim-e"].map(String::from).to_vec();
        assert_eq!(claim(&names), ["claim-a", "claim-b"]);
        assert!(claim(&names).is_empty());
        let list = components_status();
        let a = list.iter().find(|s| s.name == "claim-a").unwrap();
        assert_eq!((a.state, a.error.clone()), (State::Queued, None));
        assert_eq!(wait("claim-d", Duration::ZERO), State::Ready);
        board().list.lock().unwrap().push(status("claim-f", State::Absent));
        assert_eq!(wait("claim-f", Duration::from_secs(5)), State::Absent);
    }

    #[test]
    fn refuses_a_manifest_that_could_escape_or_lie() {
        for bad in [
            entry("../x", "1"),
            entry("chrome", "../../etc"),
            entry("chrome", ".hidden"),
            entry("chrome", "a/b"),
            entry("", "1"),
            entry("chrome", "1").replace(SHA, "abc"),
            entry("chrome", "1").replace(SHA, &SHA.to_uppercase()),
            entry("chrome", "1").replace("https://", "http://"),
            entry("chrome", "1").replace("\"size\":11", "\"size\":0"),
        ] {
            assert!(parse_manifest(&format!(r#"{{"components":[{bad}]}}"#)).is_err(), "{bad}");
        }
        assert!(parse_manifest(&format!(r#"{{"components":[{},{}]}}"#, entry("chrome", "1"), entry("chrome", "2"))).is_err());
        assert!(parse_manifest("not json").is_err());
    }

    #[test]
    fn compares_versions_as_numbers() {
        assert_eq!(compare_versions("157.0.8103.38", "157.0.8103.9"), Ordering::Greater);
        assert_eq!(compare_versions("6.2.6", "6.10.0"), Ordering::Less);
        assert_eq!(compare_versions("1.5.0-aaaa", "1.5.0-aaaa"), Ordering::Equal);
        assert_eq!(compare_versions("1.5.0-bbbb", "1.5.0-aaaa"), Ordering::Greater);
        assert_eq!(compare_versions("1.5.0-zzzz", "1.6.0-aaaa"), Ordering::Less);
        assert_eq!(compare_versions("1.5", "1.5.1"), Ordering::Less);
        assert_eq!(compare_versions("2", "10"), Ordering::Less);
    }

    #[test]
    fn checks_the_archive() {
        let d = tmp("verify");
        let f = d.join("a.tar.xz");
        std::fs::write(&f, b"hello world").unwrap();
        assert_eq!(sha256_file(&f).unwrap(), SHA);
        assert!(verify(&f, 11, SHA).is_ok());
        assert!(verify(&f, 12, SHA).unwrap_err().contains("size"));
        std::fs::write(&f, b"hello worle").unwrap();
        assert!(verify(&f, 11, SHA).unwrap_err().contains("checksum"));
        assert!(verify(&d.join("missing"), 11, SHA).is_err());
        let _ = std::fs::remove_dir_all(&d);
    }

    fn analyzer(dir: &Path) {
        std::fs::create_dir_all(dir.join("bin")).unwrap();
        std::fs::write(dir.join("bin/radare2"), b"").unwrap();
    }

    #[test]
    fn bundled_engine_needs_the_platform_executable_and_its_assets() {
        let d = tmp("engine");
        std::fs::write(d.join(if cfg!(windows) { "ondra-engine" } else { "ondra-engine.exe" }), []).unwrap();
        std::fs::write(d.join("package.json"), "{}").unwrap();
        assert!(!complete("engine", &d));
        std::fs::write(d.join(if cfg!(windows) { "ondra-engine.exe" } else { "ondra-engine" }), []).unwrap();
        assert!(complete("engine", &d));
        std::fs::remove_file(d.join("package.json")).unwrap();
        assert!(!complete("engine", &d));
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn finds_the_installed_version_first_then_the_bundle_then_the_repo() {
        let d = tmp("resolve");
        let (root, bundle, dev) = (d.join("data"), d.join("Resources"), d.join("repo"));
        let want = root.join("binary-analysis/6.2.6-new");
        let in_bundle = bundle.join("components/binary-analysis");
        let in_repo = dev.join("binary-analysis");
        let found = |dev: Option<&Path>| resolve(candidates(Some(&root), Some("6.2.6-new"), Some(&bundle), dev, "binary-analysis"), |p| complete("binary-analysis", p));
        assert_eq!(found(Some(&dev)), None);
        analyzer(&in_repo);
        assert_eq!(found(Some(&dev)), Some(in_repo.clone()));
        assert_eq!(found(None), None);
        analyzer(&in_bundle);
        assert_eq!(found(Some(&dev)), Some(in_bundle.clone()));
        std::fs::create_dir_all(&want).unwrap();
        assert_eq!(found(Some(&dev)), Some(in_bundle.clone()));
        analyzer(&want);
        assert_eq!(found(Some(&dev)), Some(want.clone()));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn falls_back_to_the_newest_version_installed_before() {
        let d = tmp("older");
        let root = d.join("data");
        for v in ["6.2.5-a", "6.2.9-b", "6.2.10-c"] {
            analyzer(&root.join("binary-analysis").join(v));
        }
        analyzer(&root.join("binary-analysis/.6.3.0-d.1.tmp"));
        assert_eq!(installed(&root.join("binary-analysis")), vec!["6.2.10-c", "6.2.9-b", "6.2.5-a"]);
        let found = resolve(candidates(Some(&root), Some("7.0.0-new"), None, None, "binary-analysis"), |p| complete("binary-analysis", p));
        assert_eq!(found, Some(root.join("binary-analysis/6.2.10-c")));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn keeps_the_wanted_and_previous_versions_and_any_in_use() {
        let list: Vec<String> = ["9", "8", "7", "6"].iter().map(|s| s.to_string()).collect();
        assert_eq!(removable(&list, "9", |_| false), vec!["7", "6"]);
        assert_eq!(removable(&list, "9", |v| v == "6"), vec!["7"]);
        assert_eq!(removable(&list, "10", |_| false), vec!["8", "7", "6"]);
        assert!(removable(&list[..1], "9", |_| false).is_empty());
    }

    #[test]
    fn moves_a_finished_copy_into_place_and_leaves_nothing_of_a_failed_one() {
        let d = tmp("install");
        let dir = d.join("binary-analysis/6.2.6-x");
        std::fs::create_dir_all(dir.parent().unwrap()).unwrap();
        assert!(install_from("binary-analysis", &dir, |tmp| {
            std::fs::create_dir_all(tmp).unwrap();
            Ok(())
        })
        .unwrap_err()
        .contains("incomplete"));
        assert!(!dir.exists());
        assert!(install_from("binary-analysis", &dir, |_| Err("cut".into())).is_err());
        assert!(std::fs::read_dir(dir.parent().unwrap()).unwrap().next().is_none(), "nothing left behind");
        install_from("binary-analysis", &dir, |tmp| {
            analyzer(tmp);
            Ok(())
        })
        .unwrap();
        assert!(complete("binary-analysis", &dir));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn unpacks_an_archive_and_clones_a_bundled_copy() {
        let d = tmp("unpack");
        let src = d.join("src");
        analyzer(&src);
        std::fs::write(src.join("bin/radare2"), b"r2").unwrap();
        let archive = d.join("a.tar.xz");
        let ok = Command::new("/usr/bin/tar").arg("-cJf").arg(&archive).arg("-C").arg(&src).arg(".").status().unwrap();
        assert!(ok.success());
        let dir = d.join("binary-analysis/1");
        std::fs::create_dir_all(dir.parent().unwrap()).unwrap();
        install_from("binary-analysis", &dir, |tmp| unpack(&archive, tmp)).unwrap();
        assert_eq!(std::fs::read(dir.join("bin/radare2")).unwrap(), b"r2");
        let cloned = d.join("binary-analysis/2");
        install_from("binary-analysis", &cloned, |tmp| clone_tree(&src, tmp)).unwrap();
        assert_eq!(std::fs::read(cloned.join("bin/radare2")).unwrap(), b"r2");
        let _ = std::fs::remove_dir_all(&d);
    }

    fn serve(body: Vec<u8>, ranges: bool, requests: usize) -> (String, std::sync::Arc<Mutex<Vec<Option<String>>>>) {
        serve_dropping(body, ranges, requests, usize::MAX)
    }

    fn serve_dropping(body: Vec<u8>, ranges: bool, requests: usize, after: usize) -> (String, std::sync::Arc<Mutex<Vec<Option<String>>>>) {
        use std::io::{BufRead, BufReader};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/c.tar.xz", listener.local_addr().unwrap());
        let seen = std::sync::Arc::new(Mutex::new(Vec::new()));
        let log = seen.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming().take(requests) {
                let mut stream = stream.unwrap();
                let mut range = None;
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                loop {
                    let mut line = String::new();
                    if reader.read_line(&mut line).unwrap() == 0 || line == "\r\n" {
                        break;
                    }
                    if let Some(v) = line.to_ascii_lowercase().strip_prefix("range: bytes=") {
                        range = Some(v.trim().trim_end_matches('-').to_string());
                    }
                }
                log.lock().unwrap().push(range.clone());
                let from = range.filter(|_| ranges).and_then(|r| r.parse::<usize>().ok());
                let (status, part) = match from {
                    Some(n) => ("206 Partial Content", &body[n..]),
                    None => ("200 OK", &body[..]),
                };
                let head = format!("HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", part.len());
                stream.write_all(head.as_bytes()).unwrap();
                stream.write_all(&part[..part.len().min(after)]).unwrap();
            }
        });
        (url, seen)
    }

    fn component(url: &str, body: &[u8]) -> Component {
        use sha2::{Digest, Sha256};
        let sha256 = Sha256::digest(body).iter().map(|b| format!("{b:02x}")).collect();
        Component { name: "chrome".into(), version: "1".into(), sha256, size: body.len() as u64, url: url.into(), lazy: false, files: vec![] }
    }

    #[test]
    fn fetches_a_model_file_by_file_and_moves_it_into_place() {
        let d = tmp("files");
        let body: Vec<u8> = (0..50_000u32).map(|i| (i % 249) as u8).collect();
        let (url, seen) = serve(body.clone(), true, 2);
        let one = component(&url, &body);
        let piece = |path: &str| Piece { path: path.into(), size: one.size, sha256: one.sha256.clone() };
        let c = Component { name: "voice-tts".into(), size: one.size * 2, lazy: true, files: vec![piece("config.json"), piece("speech/model.bin")], ..one.clone() };
        assert_eq!(needs(&d, &c), 100_000);
        let part = part_of(&d, &c);
        std::fs::create_dir_all(&part).unwrap();
        std::fs::write(part.join("config.json"), &body[..20_000]).unwrap();
        assert_eq!(needs(&d, &c), 80_000);
        let told = Mutex::new(Vec::new());
        tauri::async_runtime::block_on(download_files(&c, &part, &|p| told.lock().unwrap().push(p))).unwrap();
        assert_eq!(*seen.lock().unwrap(), vec![Some("20000".to_string()), None]);
        assert!(told.lock().unwrap().iter().all(|p| (0..100).contains(p)));
        let dir = d.join("voice-tts/1");
        std::fs::create_dir_all(dir.parent().unwrap()).unwrap();
        install_from("voice-tts", &dir, |tmp| std::fs::rename(&part, tmp).map_err(|e| e.to_string())).unwrap();
        assert_eq!(std::fs::read(dir.join("speech/model.bin")).unwrap(), body);
        assert_eq!(needs(&d, &c), 0);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn says_how_much_storage_is_missing_before_it_downloads() {
        assert_eq!(short_by(10_000_000_000, 5_000_000_000), None);
        assert_eq!(short_by(3_000_000_000, 5_000_000_000), Some(3_000_000_000));
        assert_eq!(short_by(0, 0), None);
        let d = tmp("room");
        assert!(room(&d, 1).is_ok() || cfg!(not(target_os = "macos")) || free_space(&d).unwrap() < SPARE + 1);
        assert!(!cfg!(target_os = "macos") || room(&d, u64::MAX / 4).unwrap_err().starts_with("space:"));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn refuses_a_file_list_that_could_escape_or_lie() {
        let with = |path: &str, size: u64| {
            entry("voice-tts", "1").replace("\"size\":11", &format!(r#""size":11,"files":[{{"path":"{path}","size":{size},"sha256":"{SHA}"}}]"#))
        };
        let read = |e: String| parse_manifest(&format!(r#"{{"components":[{e}]}}"#));
        assert_eq!(read(with("speech/model.bin", 11)).unwrap().components[0].files.len(), 1);
        for (path, size) in [("../x", 11), ("/etc/x", 11), ("a//b", 11), (".hidden", 11), ("a", 12)] {
            assert!(read(with(path, size)).is_err(), "{path} {size}");
        }
    }

    #[test]
    fn picks_a_dropped_download_up_by_itself() {
        let body: Vec<u8> = (0..200_000u32).map(|i| (i * 7 % 251) as u8).collect();
        let d = tmp("dropped");
        let part = d.join("chrome-1.part");
        let run = |c: &Component| tauri::async_runtime::block_on(download(c, &part, &|_| {}));

        let (url, seen) = serve_dropping(body.clone(), true, 3, 80_000);
        run(&component(&url, &body)).unwrap();
        assert_eq!(std::fs::read(&part).unwrap(), body);
        assert_eq!(*seen.lock().unwrap(), vec![None, Some("80000".to_string()), Some("160000".to_string())]);

        std::fs::remove_file(&part).unwrap();
        let (url, seen) = serve_dropping(body.clone(), true, 9, 0);
        assert!(run(&component(&url, &body)).is_err());
        assert_eq!(seen.lock().unwrap().len(), 1);

        let _ = std::fs::remove_file(&part);
        let (url, _) = serve_dropping(body.clone(), true, 1, 80_000);
        assert!(run(&component(&url, &body)).is_err());
        assert_eq!(std::fs::metadata(&part).unwrap().len(), 80_000);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn downloads_resumes_and_starts_over_when_the_part_is_wrong() {
        let body: Vec<u8> = (0..200_000u32).map(|i| (i * 7 % 251) as u8).collect();
        let d = tmp("download");
        let part = d.join(".downloads/chrome-1.part");
        let run = |c: &Component| tauri::async_runtime::block_on(download(c, &part, &|_| {}));

        let (url, seen) = serve(body.clone(), true, 1);
        run(&component(&url, &body)).unwrap();
        assert_eq!(std::fs::read(&part).unwrap(), body);
        assert_eq!(*seen.lock().unwrap(), vec![None]);

        std::fs::write(&part, &body[..80_000]).unwrap();
        let (url, seen) = serve(body.clone(), true, 1);
        run(&component(&url, &body)).unwrap();
        assert_eq!(std::fs::read(&part).unwrap(), body);
        assert_eq!(*seen.lock().unwrap(), vec![Some("80000".to_string())]);

        let mut bad = body[..80_000].to_vec();
        bad[10] ^= 0xff;
        std::fs::write(&part, &bad).unwrap();
        let (url, seen) = serve(body.clone(), true, 2);
        run(&component(&url, &body)).unwrap();
        assert_eq!(std::fs::read(&part).unwrap(), body);
        assert_eq!(*seen.lock().unwrap(), vec![Some("80000".to_string()), None]);

        std::fs::write(&part, &body[..80_000]).unwrap();
        let (url, _) = serve(body.clone(), false, 1);
        run(&component(&url, &body)).unwrap();
        assert_eq!(std::fs::read(&part).unwrap(), body);

        let (url, _) = serve(body.clone(), true, 2);
        let mut other = component(&url, &body);
        other.sha256 = SHA.into();
        let _ = std::fs::remove_file(&part);
        assert!(run(&other).unwrap_err().contains("checksum"));
        assert!(!part.exists());
        let _ = std::fs::remove_dir_all(&d);
    }
}
