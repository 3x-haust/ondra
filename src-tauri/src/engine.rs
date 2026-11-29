//! Agent processes. Every agent (the captain, each worker) is one
//! `ondra-engine --no-extensions --mode rpc` child: JSON commands go in on
//! stdin, JSON events come out on stdout and are forwarded to the UI as
//! `agent:event`. The engine is 3xhaustPi's coding agent compiled into a
//! single binary and shipped inside the app. All orchestration lives in the
//! UI; this file only owns processes.

use serde::Serialize;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Write},
    path::PathBuf,
    process::{Child, ChildStdin, Command, Stdio},
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, State};

#[cfg(windows)]
mod prompt_files;
#[cfg(windows)]
mod windows_bash;

struct Proc {
    #[cfg(windows)]
    _prompt_files: Vec<tempfile::NamedTempFile>,
    child: Child,
    stdin: ChildStdin,
    /// Tells a process apart from the one it replaced under the same id.
    generation: u64,
    /// What it was started with (no secret values: those are added at start), so the secrets
    /// saved later can be worked out for it the same way.
    env: Vec<(String, String)>,
}

impl Proc {
    #[cfg(windows)]
    fn terminate(&mut self) {
        if matches!(self.child.try_wait(), Ok(None)) {
            // Stop the commands still attached to this job, not just its RPC reader.
            let _ = system_command("taskkill.exe").args(["/T", "/F", "/PID", &self.child.id().to_string()]).output();
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }

    #[cfg(not(windows))]
    fn terminate(&mut self) {
        // What its shell is running right then (a wait loop, a build, a crawl of a
        // dev server) would run on with nobody reading it, while the resumed job
        // runs it again. A server an earlier call started is no longer below the
        // engine (that call ended), so it stays.
        let rows = ps_rows();
        let running = match self.child.try_wait() {
            Ok(None) => below(&rows, self.child.id() as i32),
            _ => vec![],
        };
        // The Mac-app helper quits the background apps it opened when it is asked to stop;
        // killed outright, it leaves them running with nobody to stop them. It gets a
        // SIGTERM and a moment, so do the apps it runs (they are below it).
        let (now, helpers, theirs) = stop_plan(&rows, &running);
        let _ = self.child.kill();
        let _ = self.child.wait();
        for pid in now {
            signal("-KILL", pid);
        }
        if helpers.is_empty() {
            return;
        }
        for &pid in &helpers {
            signal("-TERM", pid);
        }
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(5));
            let now = ps_rows();
            for pid in helpers.iter().chain(theirs.iter()) {
                // the same process (a pid can be reused): still running what it ran
                if now.iter().any(|r| r.pid == *pid && rows.iter().any(|o| o.pid == *pid && o.command == r.command)) {
                    signal("-KILL", *pid);
                }
            }
        });
    }

    fn finish(&mut self) -> Option<i32> {
        self.child.wait().ok().and_then(|status| status.code())
    }
}

impl Drop for Proc {
    fn drop(&mut self) {
        self.terminate();
    }
}

static GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
/// Generations replaced by a restart under the same id. Their exit is not news:
/// the listeners already belong to the new process.
static RETIRED: std::sync::Mutex<Vec<u64>> = std::sync::Mutex::new(Vec::new());

#[derive(Default)]
pub struct Engine {
    procs: Mutex<HashMap<String, Proc>>,
}

impl Engine {
    /// The jobs' engine processes, for telling apps they start apart from the user's.
    pub fn pids(&self) -> Vec<i32> {
        self.procs.lock().map(|p| p.values().map(|p| p.child.id() as i32).collect()).unwrap_or_default()
    }

    pub fn kill_all(&self) {
        if let Ok(mut procs) = self.procs.lock() {
            for (_, mut p) in procs.drain() {
                p.terminate();
            }
        }
    }
}

// Processes, from `ps`: what a job's engine runs (its shell's commands) is
// stopped with it, and one stalled command can be stopped on its own.
/// One process from `ps`.
struct PsRow {
    pid: i32,
    ppid: i32,
    command: String,
}

#[cfg(windows)]
fn ps_rows() -> Vec<PsRow> {
    // Only for stopping one selected shell command. Image names stay separate
    // from their quoted command lines (the executable may live in Program Files).
    let script = "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CommandLine | Select-Object ProcessId,ParentProcessId,Name,CommandLine)";
    let Ok(out) = system_command(r"WindowsPowerShell\v1.0\powershell.exe").args(["-NoProfile", "-NonInteractive", "-Command", script]).output() else { return vec![] };
    let Ok(rows) = serde_json::from_slice::<Vec<Value>>(&out.stdout) else { return vec![] };
    rows.iter().filter_map(|r| Some(PsRow {
        pid: r["ProcessId"].as_i64()?.try_into().ok()?,
        ppid: r["ParentProcessId"].as_i64()?.try_into().ok()?,
        command: format!("{} {}", r["Name"].as_str()?.trim_end_matches(".exe"), r["CommandLine"].as_str().unwrap_or_default()),
    })).collect()
}

#[cfg(not(windows))]
fn ps_rows() -> Vec<PsRow> {
    let Ok(out) = std::process::Command::new("/bin/ps").args(["-A", "-o", "pid=,ppid=,command="]).stdin(std::process::Stdio::null()).stderr(std::process::Stdio::null()).output() else {
        return vec![];
    };
    String::from_utf8_lossy(&out.stdout).lines().filter_map(parse_ps).collect()
}

fn parse_ps(line: &str) -> Option<PsRow> {
    let (pid, rest) = line.trim_start().split_once(char::is_whitespace)?;
    let (ppid, command) = rest.trim_start().split_once(char::is_whitespace).unwrap_or((rest.trim(), ""));
    Some(PsRow { pid: pid.parse().ok()?, ppid: ppid.parse().ok()?, command: command.trim().to_string() })
}

/// Every process below `root` (never `root` itself).
fn below(rows: &[PsRow], root: i32) -> Vec<i32> {
    let mut below = vec![root];
    let mut i = 0;
    while i < below.len() {
        let parent = below[i];
        i += 1;
        for r in rows {
            if r.ppid == parent && r.pid > 1 && !below.contains(&r.pid) {
                below.push(r.pid);
            }
        }
    }
    below.remove(0);
    below
}

/// What stopping a job's engine does to what runs below it: (killed at once, the Mac-app
/// helpers asked to stop, the apps those helpers run and stop themselves).
fn stop_plan(rows: &[PsRow], running: &[i32]) -> (Vec<i32>, Vec<i32>, Vec<i32>) {
    let helpers: Vec<i32> = running
        .iter()
        .copied()
        .filter(|&p| rows.iter().any(|r| r.pid == p && runs_program(&r.command, "ondra-cuhost", None)))
        .collect();
    let theirs: Vec<i32> = helpers.iter().flat_map(|&h| below(rows, h)).collect();
    let now = running.iter().copied().filter(|p| !helpers.contains(p) && !theirs.contains(p)).collect();
    (now, helpers, theirs)
}

#[cfg(windows)]
fn signal(_sig: &str, pid: i32) {
    let _ = system_command("taskkill.exe").args(["/F", "/PID", &pid.to_string()]).output();
}

#[cfg(not(windows))]
fn signal(sig: &str, pid: i32) {
    let _ = std::process::Command::new("/bin/kill").args([sig, &pid.to_string()]).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).status();
}

/// An RPC, git or helper command with pipes is not an interactive terminal window.
pub(crate) fn background_command(program: impl AsRef<std::ffi::OsStr>) -> Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let mut cmd = Command::new(program);
        cmd.creation_flags(0x08000000) // CREATE_NO_WINDOW; credential prompts must not open a window either
            .env("GCM_INTERACTIVE", "never").env("GIT_TERMINAL_PROMPT", "0").env("GH_PROMPT_DISABLED", "1");
        cmd
    }
    #[cfg(not(windows))]
    { Command::new(program) }
}

#[cfg(windows)]
pub(crate) fn system_command(name: &str) -> Command {
    let root = std::env::var_os("SystemRoot").expect("Windows system directory");
    background_command(PathBuf::from(root).join("System32").join(name))
}

#[cfg(windows)]
fn login_env() -> &'static HashMap<String, String> {
    static ENV: OnceLock<HashMap<String, String>> = OnceLock::new();
    ENV.get_or_init(|| ["PATH", "LANG"].iter().chain(crate::LOGIN_VARS)
        .filter_map(|&k| std::env::var(k).ok().map(|v| (k.to_owned(), v))).collect())
}

/// GUI apps start with a bare environment, but the user's tools (git, node,
/// editors) live wherever their shell puts them. Ask a login shell once for
/// the variables we care about.
#[cfg(not(windows))]
fn login_env() -> &'static HashMap<String, String> {
    static ENV: OnceLock<HashMap<String, String>> = OnceLock::new();
    ENV.get_or_init(|| {
        let shell = std::env::var("SHELL").unwrap_or_else(|_| DEFAULT_SHELL.into());
        let vars = ["PATH", "LANG"].iter().chain(crate::LOGIN_VARS).copied().collect::<Vec<_>>().join(" ");
        let script = format!(r#"for v in {vars}; do printf '\n__ENV__%s=%s' "$v" "$(printenv $v)"; done; printf '\n'"#);
        let out = Command::new(shell).args(["-ilc", &script]).stdin(Stdio::null()).stderr(Stdio::null()).output();
        let mut map = HashMap::new();
        if let Ok(o) = out {
            for line in String::from_utf8_lossy(&o.stdout).lines() {
                if let Some((k, v)) = line.strip_prefix("__ENV__").and_then(|l| l.split_once('=')) {
                    if !v.is_empty() {
                        map.insert(k.to_string(), v.to_string());
                    }
                }
            }
        }
        if !map.contains_key("PATH") {
            map.insert("PATH".into(), std::env::var("PATH").unwrap_or_else(|_| "/usr/bin:/bin:/usr/sbin:/sbin".into()));
        }
        map
    })
}

/// The user's login-shell PATH.
pub fn user_path() -> &'static str {
    login_env().get("PATH").map(String::as_str).unwrap_or_default()
}

/// A variable from the user's login shell (falls back to this process's env).
pub fn user_var(name: &str) -> Option<String> {
    login_env().get(name).cloned().or_else(|| std::env::var(name).ok()).filter(|v| !v.is_empty())
}

pub(crate) fn user_home() -> Option<PathBuf> {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).filter(|h| !h.is_empty()).map(PathBuf::from)
}

pub fn home() -> PathBuf {
    user_home().unwrap_or_else(|| if cfg!(windows) { std::env::temp_dir() } else { PathBuf::from("/") })
}

/// The shell when $SHELL is unset: macOS's default, else the one every Linux has.
pub(crate) const DEFAULT_SHELL: &str = if cfg!(target_os = "macos") { "/bin/zsh" } else { "/bin/sh" };

pub(crate) const PATH_SEPARATOR: &str = if cfg!(windows) { ";" } else { ":" };

pub(crate) fn is_path_key(key: &str) -> bool {
    if cfg!(windows) { key.eq_ignore_ascii_case("PATH") } else { key == "PATH" }
}

/// PATH additions are already path lists (e.g. the space's shims and CLI bin).
/// Keep their order, quoted entries and drive letters intact.
fn path_with_prefixes<'a>(prefixes: impl Iterator<Item = &'a str>, base: &'a str) -> String {
    prefixes.chain(std::iter::once(base)).filter(|v| !v.is_empty()).collect::<Vec<_>>().join(PATH_SEPARATOR)
}

pub(crate) fn scoped_path(env: &[(String, String)], base: &str) -> String {
    path_with_prefixes(env.iter().filter(|(k, _)| is_path_key(k)).map(|(_, v)| v.as_str()), base)
}

/// The engine component's folder: the binary and the support files it reads (see components.rs).
fn engine_dir(app: &AppHandle) -> Option<PathBuf> {
    crate::components::path(app, "engine")
}

/// The engine binary: the engine component, or (an app built before components) next to the app executable.
/// While the component is still coming in, where it will be: a job's start waits for it (`components_wait`).
pub fn engine_bin(app: &AppHandle) -> Option<PathBuf> {
    #[cfg(windows)]
    { engine_dir(app).map(|d| d.join("ondra-engine.exe")) }
    #[cfg(not(windows))]
    engine_dir(app)
        .map(|d| d.join("ondra-engine"))
        .or_else(|| crate::tools::sidecar("ondra-engine"))
        .or_else(|| crate::components::expected(app, "engine").map(|d| d.join("ondra-engine")))
}

/// Support files the engine reads at runtime (themes, wasm, package.json).
fn engine_assets(app: &AppHandle) -> Option<PathBuf> {
    engine_dir(app).or_else(|| crate::tools::resource(app, "engine")).filter(|d| d.join("package.json").is_file())
}

/// A Command for the engine with everything it needs. Extensions are off so
/// the user's own pi setup never leaks in or breaks a run.
pub fn engine_command(app: &AppHandle) -> Result<Command, String> {
    let bin = engine_bin(app).filter(|b| b.is_file()).ok_or("엔진 파일이 앱에 없습니다. 앱을 다시 설치하세요.")?;
    let mut cmd = background_command(bin);
    for (k, v) in engine_env(app) {
        cmd.env(k, v);
    }
    cmd.arg("--no-extensions");
    Ok(cmd)
}

/// Env every engine process gets (also used for the login terminal).
pub fn engine_env(app: &AppHandle) -> Vec<(String, String)> {
    let mut env = vec![
        ("PATH".to_string(), with_sidecars(user_path())),
        ("PI_SKIP_VERSION_CHECK".to_string(), "1".to_string()),
    ];
    // logins the user's shell sets (a space's own env overrides these)
    for k in crate::LOGIN_VARS {
        if let Some(v) = login_env().get(*k) {
            env.push((k.to_string(), v.clone()));
        }
    }
    if let Some(dir) = engine_assets(app) {
        env.push(("PI_PACKAGE_DIR".into(), dir.display().to_string()));
    }
    env
}

/// PATH with the bundled tools (ondra-browser, ondra-cuhost) first.
pub fn with_sidecars(path: &str) -> String {
    match crate::tools::sidecar_dir() {
        Some(dir) => path_with_prefixes(std::iter::once(dir.to_string_lossy().as_ref()), path),
        None => path.to_string(),
    }
}

pub fn data_dir(app: &AppHandle) -> PathBuf {
    // debug builds: a second copy can run beside the first on its own data (tests of 연결)
    #[cfg(debug_assertions)]
    if let Some(d) = std::env::var_os("ONDRA_DATA_DIR") {
        let dir = PathBuf::from(d);
        let _ = std::fs::create_dir_all(&dir);
        return dir;
    }
    let dir = app.path().app_data_dir().unwrap_or_else(|_| std::env::temp_dir().join("ondra"));
    let _ = std::fs::create_dir_all(&dir);
    dir
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineInfo {
    engine_path: Option<String>,
    engine_version: Option<String>,
    data_dir: String,
    home: String,
    /// the tools this app ships on this computer: ondra-browser, and ondra-cuhost for other apps
    browser: bool,
    computer: bool,
}

#[tauri::command]
pub async fn engine_info(app: AppHandle) -> EngineInfo {
    let version = engine_command(&app).ok().and_then(|mut c| {
        let out = c.arg("--version").stdin(Stdio::null()).stderr(Stdio::null()).output().ok()?;
        Some(String::from_utf8_lossy(&out.stdout).trim().to_string()).filter(|s| !s.is_empty())
    });
    EngineInfo {
        engine_path: engine_bin(&app).map(|p| p.display().to_string()),
        engine_version: version,
        data_dir: data_dir(&app).display().to_string(),
        home: home().display().to_string(),
        browser: crate::tools::sidecar("ondra-browser").is_some(),
        computer: crate::tools::sidecar("ondra-cuhost").is_some(),
    }
}

/// Keep IPC light: streaming updates repeat the whole partial message on every
/// token, and tool updates repeat the whole output so far. Send deltas and tails.
fn slim(mut ev: Value) -> Value {
    match ev.get("type").and_then(Value::as_str) {
        Some("message_update") => {
            if let Some(obj) = ev.as_object_mut() {
                obj.remove("message");
            }
            if let Some(ame) = ev.get_mut("assistantMessageEvent").and_then(Value::as_object_mut) {
                ame.remove("partial");
            }
        }
        Some("tool_execution_update") => {
            let tail = ev.pointer("/partialResult/content/0/text").and_then(Value::as_str).map(|t| tail_chars(t, 2400));
            if let Some(obj) = ev.as_object_mut() {
                obj.remove("partialResult");
                obj.insert("tail".into(), json!(tail));
            }
        }
        Some("agent_end") | Some("turn_end") => {
            if let Some(obj) = ev.as_object_mut() {
                obj.remove("messages");
                obj.remove("toolResults");
                obj.remove("message");
            }
        }
        Some("tool_execution_end") => {
            if let Some(text) = ev.pointer_mut("/result/content/0/text") {
                if let Some(s) = text.as_str() {
                    if s.chars().count() > 6000 {
                        *text = json!(format!("…{}", tail_chars(s, 6000)));
                    }
                }
            }
            // details can be large: only what src/engine/tasks.ts reads goes on (a background
            // command's id, a computer step's label and screen)
            if let Some(r) = ev.get_mut("result").and_then(Value::as_object_mut) {
                let kept: serde_json::Map<String, Value> = r
                    .remove("details")
                    .and_then(|d| d.as_object().cloned())
                    .map(|d| d.into_iter().filter(|(k, v)| matches!(k.as_str(), "background" | "label" | "screen") && v.is_string()).collect())
                    .unwrap_or_default();
                if !kept.is_empty() {
                    r.insert("details".into(), Value::Object(kept));
                }
            }
        }
        _ => {}
    }
    ev
}

fn tail_chars(s: &str, n: usize) -> String {
    let count = s.chars().count();
    if count <= n { s.to_string() } else { s.chars().skip(count - n).collect() }
}

/// Off the main thread, one start at a time: a job's saved secrets are read from the keychain here
/// (see `secrets::off_main`), and a restart ends the process it replaces.
#[tauri::command]
pub async fn agent_spawn(app: AppHandle, id: String, cwd: String, args: Vec<String>, env: Vec<(String, String)>) -> Result<(), String> {
    // a kill sent while this start waits (on the main thread it came after the start) wins
    let kills = |id: &str| KILLS.lock().unwrap().as_ref().and_then(|k| k.get(id).copied()).unwrap_or(0);
    let asked = kills(&id);
    crate::secrets::off_main(move || {
        if kills(&id) != asked {
            return Err("시작하기 전에 멈췄어요".to_string());
        }
        spawn_engine(app.clone(), &app.state::<Engine>(), id, cwd, args, env)
    })
    .await?
}

/// How many times each id was killed, so a start that waited past a kill doesn't run.
static KILLS: Mutex<Option<HashMap<String, u64>>> = Mutex::new(None);

fn spawn_engine(
    app: AppHandle,
    engine: &Engine,
    id: String,
    cwd: String,
    args: Vec<String>,
    env: Vec<(String, String)>,
) -> Result<(), String> {
    let mut cmd = engine_command(&app)?;
    if let Some(mut old) = engine.procs.lock().unwrap().remove(&id) {
        RETIRED.lock().unwrap().push(old.generation);
        old.terminate();
    }
    let generation = GEN.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let cwd = if cwd.is_empty() { home().display().to_string() } else { cwd };
    std::fs::create_dir_all(&cwd).map_err(|e| format!("폴더를 만들 수 없습니다: {e}"))?;

    #[cfg(windows)]
    let (args, prompt_files) = {
        let mut args = args;
        let dir = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
        let files = prompt_files::prepare(&mut args, &dir).map_err(|e| format!("엔진 지침 파일을 준비하지 못했습니다: {e}"))?;
        (args, files)
    };
    cmd.arg("--mode").arg("rpc").args(&args).current_dir(&cwd);
    // several parts may add to PATH (bundled tools, a space's CLI shims): all of them go first, in order
    for (k, v) in &env {
        if k != crate::secrets::MARKER && !is_path_key(k) {
            cmd.env(k, v);
        }
    }
    cmd.env("PATH", scoped_path(&env, &with_sidecars(user_path())));
    // a job's engine: the saved secrets, read here and never sent to the page
    crate::secrets::inject(&app, &mut cmd, &env);
    // and the client secrets its space's connected services name
    crate::mcp::inject(&mut cmd, &env);
    #[cfg(windows)]
    windows_bash::check(&cmd, &args, std::path::Path::new(&cwd), &home())?;
    let mut child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("엔진을 시작하지 못했습니다: {e}"))?;

    let pipes = (child.stdout.take(), child.stderr.take(), child.stdin.take());
    let (Some(stdout), Some(stderr), Some(stdin)) = pipes else {
        let _ = child.kill();
        let _ = child.wait();
        return Err("엔진 입출력 파이프를 열지 못했습니다".into());
    };
    engine.procs.lock().unwrap().insert(id.clone(), Proc {
        #[cfg(windows)]
        _prompt_files: prompt_files,
        child, stdin, generation, env,
    });

    {
        let app = app.clone();
        let id = id.clone();
        std::thread::spawn(move || {
            // Split on LF only (the RPC framing rule); JSON strings may hold U+2028.
            let mut reader = BufReader::new(stdout);
            let mut buf = Vec::new();
            loop {
                buf.clear();
                match reader.read_until(b'\n', &mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {
                        let line = String::from_utf8_lossy(&buf);
                        let line = line.trim_end_matches(['\n', '\r']);
                        if line.is_empty() {
                            continue;
                        }
                        if let Ok(ev) = serde_json::from_str::<Value>(line) {
                            crate::focus::on_event(&id, &ev);
                            let _ = app.emit("agent:event", json!({ "id": id, "ev": slim(ev) }));
                        }
                    }
                }
            }
            // Only this process's own entry: a newer one under the same id
            // (a restart) must stay, and its listeners must not hear this exit.
            {
                let mut retired = RETIRED.lock().unwrap();
                if let Some(i) = retired.iter().position(|g| *g == generation) {
                    retired.swap_remove(i);
                    return;
                }
            }
            let mine = {
                let engine = app.state::<Engine>();
                let mut m = engine.procs.lock().unwrap();
                match m.get(&id) {
                    Some(p) if p.generation != generation => None,
                    Some(_) => Some(m.remove(&id)),
                    None => Some(None),
                }
            };
            let Some(mine) = mine else { return };
            crate::focus::job_gone(&id);
            let code = mine.and_then(|mut p| p.finish());
            let _ = app.emit("agent:exit", json!({ "id": id, "code": code }));
        });
    }
    std::thread::spawn(move || {
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            if !line.trim().is_empty() {
                let _ = app.emit("agent:stderr", json!({ "id": id, "line": line }));
            }
        }
    });
    Ok(())
}

#[tauri::command]
pub fn agent_send(engine: State<'_, Engine>, id: String, command: Value) -> Result<(), String> {
    let mut procs = engine.procs.lock().unwrap();
    let p = procs.get_mut(&id).ok_or("에이전트가 실행 중이 아닙니다")?;
    let mut line = serde_json::to_string(&command).map_err(|e| e.to_string())?;
    line.push('\n');
    p.stdin.write_all(line.as_bytes()).and_then(|_| p.stdin.flush()).map_err(|e| e.to_string())
}

/// A secret just saved reaches every running engine now, without a restart (which would end what
/// it holds open: an app it launched, a window waiting for a password): its secret variables,
/// read again here, go to it as `/ondra-secrets` (extensions/secrets.ts), never through the page.
pub async fn push_secrets(app: AppHandle) {
    let _ = crate::secrets::off_main(move || {
        let engine = app.state::<Engine>();
        let started: Vec<(String, Vec<(String, String)>)> = engine.procs.lock().unwrap().iter().map(|(id, p)| (id.clone(), p.env.clone())).collect();
        for (id, env) in started {
            let Some(vars) = crate::secrets::engine_env(&app, &env) else { continue };
            let vars: serde_json::Map<String, Value> = vars.into_iter().map(|(k, v)| (k, Value::String(v))).collect();
            let mut line = json!({ "type": "prompt", "id": "ondra-secrets", "message": format!("/ondra-secrets {}", Value::Object(vars)) }).to_string();
            line.push('\n');
            if let Some(p) = engine.procs.lock().unwrap().get_mut(&id) {
                let _ = p.stdin.write_all(line.as_bytes()).and_then(|_| p.stdin.flush());
            }
        }
    })
    .await;
}

#[tauri::command]
pub fn agent_kill(engine: State<'_, Engine>, id: String) {
    *KILLS.lock().unwrap().get_or_insert_with(HashMap::new).entry(id.clone()).or_default() += 1;
    if let Some(mut p) = engine.procs.lock().unwrap().remove(&id) {
        p.terminate();
    }
}

/// `command` runs `program` (any path to it) with `arg` somewhere in its arguments.
fn runs_program(command: &str, program: &str, arg: Option<&str>) -> bool {
    let (first, rest) = command.split_once(char::is_whitespace).unwrap_or((command, ""));
    first.rsplit('/').next() == Some(program) && arg.is_none_or(|a| rest.contains(a))
}

/// The processes below `root` (never `root` itself) that run `program` with `arg`.
fn matching_below(rows: &[PsRow], root: i32, program: &str, arg: Option<&str>) -> Vec<i32> {
    let below = below(rows, root);
    rows.iter()
        .filter(|r| below.contains(&r.pid) && runs_program(&r.command, program, arg))
        .map(|r| r.pid)
        .collect()
}

/// Stop one command a job's shell is running (a search walking all of ~), not the
/// job: only processes under that job's engine whose command line is `program`
/// with `arg`. SIGTERM, then SIGKILL after 2s for the ones still there. Returns
/// how many were signalled.
#[tauri::command(async)]
pub fn agent_stop_command(engine: State<'_, Engine>, id: String, program: String, arg: Option<String>) -> Result<usize, String> {
    let root = engine.procs.lock().unwrap().get(&id).map(|p| p.child.id() as i32).ok_or("에이전트가 실행 중이 아닙니다")?;
    if program.trim().is_empty() || program.contains('/') {
        return Ok(0);
    }
    // the shell expanded `~` before the program saw it
    let arg = arg.filter(|a| !a.is_empty()).map(|a| match a.strip_prefix('~') {
        Some(rest) if rest.is_empty() || rest.starts_with('/') => format!("{}{rest}", home().display()),
        _ => a,
    });
    let pids = matching_below(&ps_rows(), root, &program, arg.as_deref());
    for pid in &pids {
        signal("-TERM", *pid);
    }
    #[cfg(not(windows))] // Windows already forcibly stopped these PIDs.
    if !pids.is_empty() {
        let first = pids.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(2));
            // the same processes, still under the same engine (a pid can be reused)
            let still = matching_below(&ps_rows(), root, &program, arg.as_deref());
            for pid in first.iter().filter(|p| still.contains(p)) {
                signal("-KILL", *pid);
            }
        });
    }
    Ok(pids.len())
}

#[tauri::command]
pub fn agent_alive(engine: State<'_, Engine>) -> Vec<String> {
    engine.procs.lock().unwrap().keys().cloned().collect()
}

/// Models this account can pick, asked from a short-lived engine.
#[tauri::command]
pub async fn engine_models(app: AppHandle, account_id: String) -> Result<Vec<String>, String> {
    let mut cmd = engine_command(&app)?;
    cmd.args(["--mode", "rpc", "--no-session", "--no-tools"]).current_dir(home());
    let own = crate::store::account_dir(&app, &account_id);
    if let Some(dir) = &own {
        let _ = std::fs::create_dir_all(dir);
        cmd.env("PI_CODING_AGENT_DIR", dir);
    }
    // the models newer than the engine's build come from the catalog it keeps there
    crate::catalog::refresh(&own.unwrap_or_else(crate::store::default_agent_dir)).await;
    let mut child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    let mut stdin = child.stdin.take().ok_or("stdin")?;
    let stdout = child.stdout.take().ok_or("stdout")?;
    stdin
        .write_all(b"{\"id\":\"m\",\"type\":\"get_available_models\"}\n")
        .map_err(|e| e.to_string())?;

    // Read on a thread so a silent engine can't hang us past the deadline.
    let (tx, rx) = std::sync::mpsc::channel::<Vec<String>>();
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        let mut buf = Vec::new();
        loop {
            buf.clear();
            if reader.read_until(b'\n', &mut buf).unwrap_or(0) == 0 {
                break;
            }
            let Ok(v) = serde_json::from_slice::<Value>(&buf) else { continue };
            if v.get("id").and_then(Value::as_str) == Some("m") {
                let list = v
                    .pointer("/data/models")
                    .or_else(|| v.get("data"))
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                let models = list
                    .iter()
                    .filter_map(|m| Some(format!("{}/{}", m.get("provider")?.as_str()?, m.get("id")?.as_str()?)))
                    .collect();
                let _ = tx.send(models);
                return;
            }
        }
        let _ = tx.send(vec![]);
    });
    let deadline = Instant::now() + Duration::from_secs(20);
    let models = rx.recv_timeout(deadline.saturating_duration_since(Instant::now())).unwrap_or_default();
    drop(stdin);
    let _ = child.kill();
    let _ = child.wait();
    Ok(models)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_jobs_path_keeps_each_prefix_in_order_and_then_the_user_path() {
        let entries = if cfg!(windows) { [r"D:\팀\bin", r"C:\Program Files\Git\cmd", r"C:\Windows"] } else { ["/팀/bin", "/a b/git", "/bin"] };
        let env = vec![("PATH".to_string(), entries[0].to_string()), ("PATH".to_string(), entries[1].to_string())];
        assert_eq!(std::env::split_paths(&scoped_path(&env, entries[2])).collect::<Vec<_>>(), entries.map(PathBuf::from));
    }

    fn rows(list: &[(i32, i32, &str)]) -> Vec<PsRow> {
        list.iter().map(|(pid, ppid, c)| PsRow { pid: *pid, ppid: *ppid, command: c.to_string() }).collect()
    }

    #[test]
    fn a_mac_app_helper_gets_to_quit_the_apps_it_opened() {
        let all = rows(&[
            (100, 1, "/Applications/Ondra.app/Contents/MacOS/ondra-engine --mode rpc"),
            (200, 100, "/bin/bash -c swift build"),
            (201, 200, "swift-build"),
            (300, 100, "/Applications/Ondra.app/Contents/MacOS/ondra-cuhost"),
            (301, 300, "/Users/me/Library/Caches/dev.3xhaust.ondra/Applications/Orbit.app/Contents/MacOS/Orbit"),
        ]);
        let (now, helpers, theirs) = stop_plan(&all, &below(&all, 100));
        assert_eq!(now, vec![200, 201]);
        assert_eq!(helpers, vec![300]);
        assert_eq!(theirs, vec![301]);
    }

    #[test]
    fn a_tool_end_keeps_the_details_the_app_reads_and_drops_the_rest() {
        let ev = json!({ "type": "tool_execution_end", "toolCallId": "t1", "result": { "content": [{ "type": "text", "text": "Started in the background as bg_1." }], "details": { "background": "bg_1", "label": "보내기", "screen": "Inbox", "output": "x".repeat(10_000) } } });
        assert_eq!(slim(ev).pointer("/result/details"), Some(&json!({ "background": "bg_1", "label": "보내기", "screen": "Inbox" })));
    }

    #[test]
    fn reads_ps_lines() {
        let r = parse_ps("  412     1 /usr/bin/find . -name *.html").unwrap();
        assert_eq!((r.pid, r.ppid, r.command.as_str()), (412, 1, "/usr/bin/find . -name *.html"));
        assert!(parse_ps("PID PPID COMMAND").is_none());
    }

    #[test]
    fn stops_only_the_search_under_the_job() {
        let all = rows(&[
            (100, 1, "/Applications/Ondra.app/Contents/MacOS/ondra-engine --mode rpc"),
            (200, 100, "/bin/bash -c list=$(find . -name '*.html')"),
            (201, 200, "find . -name *.html"),
            (300, 100, "/bin/bash -c pnpm dev"),
            (301, 300, "node vite"),
            (400, 1, "find . -name *.html"),
            (500, 1, "/usr/bin/find / -name x"),
        ]);
        assert_eq!(matching_below(&all, 100, "find", Some(".")), vec![201]);
        assert_eq!(matching_below(&all, 100, "find", None), vec![201]);
        assert!(matching_below(&all, 100, "ondra-engine", None).is_empty());
        assert!(matching_below(&all, 100, "rg", None).is_empty());
        assert!(matching_below(&all, 100, "find", Some("/Users")).is_empty());
        assert!(runs_program("/opt/homebrew/bin/rg --files /Users/me/src", "rg", Some("--files")));
        assert!(!runs_program("/bin/bash -c rg foo", "rg", None));
    }

    #[test]
    fn stops_only_the_wait_not_the_server_it_waits_for() {
        let all = rows(&[
            (100, 1, "/Applications/Ondra.app/Contents/MacOS/ondra-engine --mode rpc"),
            (200, 100, "/bin/bash -c for i in $(seq 1 60); do grep -q \"Ready\" /tmp/dev.log && break; sleep 2; done"),
            (201, 200, "sleep 2"),
            (300, 100, "/bin/bash -c pnpm build"),
            // started by an earlier call: that shell ended, the server is launchd's now
            (400, 1, "node /repo/node_modules/.bin/next dev"),
        ]);
        let wait = "for i in $(seq 1 60); do grep -q \"Ready\" /tmp/dev.log && break; sleep 2; done";
        assert_eq!(matching_below(&all, 100, "bash", Some(wait)), vec![200]);
        // the engine goes: what its calls run goes with it, the server stays
        let mut gone = below(&all, 100);
        gone.sort();
        assert_eq!(gone, vec![200, 201, 300]);
    }

    #[cfg(not(windows))]
    #[test]
    fn a_stopped_engine_takes_its_running_commands_along() {
        // an "engine" whose shell runs a command, and a server an earlier call left behind
        let mut child = Command::new("/bin/bash")
            .args(["-c", "/bin/bash -c 'sleep 31; true' & read _"])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        let mut left = Command::new("/bin/sleep").arg("32").spawn().unwrap();
        let stdin = child.stdin.take().unwrap();
        let mut running = vec![];
        for _ in 0..50 {
            running = below(&ps_rows(), child.id() as i32);
            if running.len() >= 2 {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(running.len() >= 2, "the command and its sleep run below the engine");
        let mut p = Proc { child, stdin, generation: 0, env: Vec::new() };
        p.terminate();
        std::thread::sleep(Duration::from_millis(100));
        let alive: Vec<i32> = ps_rows().iter().map(|r| r.pid).collect();
        assert!(running.iter().all(|pid| !alive.contains(pid)), "nothing it ran is left");
        assert!(left.try_wait().unwrap().is_none(), "what it didn't run stays");
        let _ = left.kill();
        let _ = left.wait();
    }
}
