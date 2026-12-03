use serde::Serialize;
use std::{
    path::PathBuf,
    process::{Command, Stdio},
};
use tauri::AppHandle;

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    pub id: String,
    pub name: String,
    pub platform: String,
    pub kind: String,
    pub runtime: String,
    pub booted: bool,
    pub serial: Option<String>,
    pub last_used: Option<i64>,
}

fn user_sdk() -> PathBuf {
    std::env::var("ANDROID_HOME")
        .or_else(|_| std::env::var("ANDROID_SDK_ROOT"))
        .map(PathBuf::from)
        .unwrap_or_else(|_| {
            #[cfg(windows)]
            { dirs::data_local_dir().unwrap_or_else(|| dirs_home().join("AppData/Local")).join("Android/Sdk") }
            #[cfg(target_os = "linux")]
            { dirs_home().join("Android/Sdk") }
            #[cfg(target_os = "macos")]
            { dirs_home().join("Library/Android/sdk") }
        })
}

fn sdk() -> PathBuf {
    pick_sdk(user_sdk(), sdk::managed())
}

fn pick_sdk(user: PathBuf, ours: Option<PathBuf>) -> PathBuf {
    let has = |d: &std::path::Path, rel: &str| d.join(format!("{rel}{}", std::env::consts::EXE_SUFFIX)).is_file();
    let Some(ours) = ours else { return user };
    if has(&user, "emulator/emulator") {
        user
    } else if has(&ours, "emulator/emulator") {
        ours
    } else if has(&user, "platform-tools/adb") || !has(&ours, "platform-tools/adb") {
        user
    } else {
        ours
    }
}
pub const LEAN: [&str; 5] = ["-no-window", "-gpu", "auto-no-window", "-no-audio", "-no-boot-anim"];

#[cfg(not(target_os = "macos"))]
pub fn xcode_cache() -> Option<PathBuf> { None }

#[cfg(target_os = "macos")]
pub fn xcode_cache() -> Option<PathBuf> {
    let home = std::env::var_os("HOME")?;
    xcode_cache_in(&PathBuf::from(home).join("Library/Caches/dev.3xhaust.ondra/xcode"), std::env::var("XCODE_XCCONFIG_FILE").ok())
}

#[cfg(any(target_os = "macos", test))]
fn xcode_cache_in(dir: &std::path::Path, theirs: Option<String>) -> Option<PathBuf> {
    if theirs.is_some_and(|t| !t.is_empty()) {
        return None;
    }
    let file = dir.join("jobs.xcconfig");
    let body = format!(
        "// Ondra: jobs' builds share one compilation cache\nCOMPILATION_CACHE_ENABLE_CACHING = YES\nCOMPILATION_CACHE_CAS_PATH = {}\nCOMPILATION_CACHE_LIMIT_SIZE = 21474836480\nSWIFT_ENABLE_PREFIX_MAPPING = YES\nSWIFT_ENABLE_PROJECT_PREFIX_MAPPING = YES\nCLANG_ENABLE_PREFIX_MAPPING = YES\nCLANG_ENABLE_PROJECT_PREFIX_MAPPING = YES\n",
        dir.join("cas").display()
    );
    if std::fs::read_to_string(&file).ok().as_deref() != Some(body.as_str()) {
        std::fs::create_dir_all(dir).ok()?;
        std::fs::write(&file, body).ok()?;
    }
    Some(file)
}

#[cfg(windows)]
pub fn job_sdk(_data: &std::path::Path) -> Option<PathBuf> {
    let real = sdk();
    real.is_dir().then_some(real)
}

#[cfg(unix)]
pub fn job_sdk(data: &std::path::Path) -> Option<PathBuf> {
    let real = sdk();
    let real_emu = real.join("emulator/emulator");
    if !real_emu.exists() {
        return real.join("platform-tools/adb").is_file().then_some(real);
    }
    let dir = data.join("android-sdk");
    let emu = dir.join("emulator");
    std::fs::create_dir_all(&emu).ok()?;
    let link_all = |from: &std::path::Path, to: &std::path::Path, skip: &str| {
        for e in std::fs::read_dir(from).into_iter().flatten().flatten() {
            let name = e.file_name();
            let at = to.join(&name);
            if name != skip && std::fs::symlink_metadata(&at).is_err() {
                let _ = std::os::unix::fs::symlink(e.path(), at);
            }
        }
    };
    link_all(&real, &dir, "emulator");
    link_all(&real.join("emulator"), &emu, "emulator");
    let real_emu = real_emu.display().to_string().replace('\'', "'\\''");
    let script = format!(
        "#!/bin/sh\n# Ondra: an emulator a job boots runs lean (no window, GPU drawing, no sound or boot animation); the device hub shows it\nreal='{real_emu}'\nboot=; win=; gpu=; audio=; anim=\nfor a in \"$@\"; do case \"$a\" in -avd|@*) boot=1;; -no-window|-qt-hide-window) win=1;; -gpu) gpu=1;; -no-audio|-audio) audio=1;; -no-boot-anim) anim=1;; esac; done\n[ -z \"$boot\" ] && exec \"$real\" \"$@\"\nextra=\n[ -z \"$win\" ] && extra=\"$extra -no-window\"\n[ -z \"$gpu\" ] && extra=\"$extra -gpu auto-no-window\"\n[ -z \"$audio\" ] && extra=\"$extra -no-audio\"\n[ -z \"$anim\" ] && extra=\"$extra -no-boot-anim\"\nexec \"$real\" $extra \"$@\"\n"
    );
    let path = emu.join("emulator");
    if std::fs::read_to_string(&path).ok().as_deref() != Some(script.as_str()) {
        let _ = std::fs::remove_file(&path);
        std::fs::write(&path, script).ok()?;
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).ok()?;
    }
    Some(dir)
}

fn dirs_home() -> PathBuf {
    crate::engine::home()
}
fn adb() -> PathBuf {
    sdk().join(format!("platform-tools/adb{}", std::env::consts::EXE_SUFFIX))
}
fn emulator() -> PathBuf {
    sdk().join(format!("emulator/emulator{}", std::env::consts::EXE_SUFFIX))
}
fn emulator_command() -> Command {
    let root = sdk();
    let mut c = crate::engine::background_command(emulator());
    c.env("ANDROID_HOME", &root).env("ANDROID_SDK_ROOT", &root);
    c
}
fn avd_names() -> Vec<String> {
    out(emulator_command().arg("-list-avds"))
        .map(|txt| txt.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with("INFO")).map(String::from).collect())
        .unwrap_or_default()
}

fn out(cmd: &mut Command) -> Option<String> {
    let o = cmd.stdin(Stdio::null()).stderr(Stdio::null()).output().ok()?;
    o.status.success().then(|| String::from_utf8_lossy(&o.stdout).into_owned())
}

#[cfg(target_os = "macos")]
fn chrono_like(s: &str) -> Option<i64> {
    let d: Vec<i64> = s.split(|c: char| !c.is_ascii_digit()).filter(|x| !x.is_empty()).take(6).filter_map(|x| x.parse().ok()).collect();
    if d.len() < 6 {
        return None;
    }
    let (y, m, day) = (d[0], d[1], d[2]);
    let a = (14 - m) / 12;
    let yy = y + 4800 - a;
    let mm = m + 12 * a - 3;
    let jdn = day + (153 * mm + 2) / 5 + 365 * yy + yy / 4 - yy / 100 + yy / 400 - 32045;
    let days = jdn - 2440588;
    Some(((days * 86400) + d[3] * 3600 + d[4] * 60 + d[5]) * 1000)
}

fn internal(name: &str) -> bool {
    name.starts_with("ondra-template-") || name.starts_with("ondra-base-") || name.starts_with("ondra-spare-")
}

fn job_on(root: &std::path::Path, serial: &str) -> Option<String> {
    std::fs::read_dir(root).ok()?.flatten().find_map(|e| {
        let m: Owned = serde_json::from_str(&std::fs::read_to_string(e.path().join(".device.json")).ok()?).ok()?;
        (m.serial.as_deref() == Some(serial)).then(|| format!("ondra-{}", e.file_name().to_string_lossy()))
    })
}

#[cfg(not(target_os = "macos"))]
fn ios() -> Vec<Device> { Vec::new() }

#[cfg(target_os = "macos")]
fn ios() -> Vec<Device> {
    let Some(json) = out(Command::new("xcrun").args(["simctl", "list", "devices", "-j"])) else { return vec![] };
    let Ok(v) = serde_json::from_str::<serde_json::Value>(&json) else { return vec![] };
    let mut list = vec![];
    if let Some(map) = v["devices"].as_object() {
        for (runtime, devs) in map {
            let rt = runtime.rsplit('.').next().unwrap_or(runtime).replacen('-', " ", 1).replace('-', ".");
            for d in devs.as_array().into_iter().flatten() {
                if d["isAvailable"].as_bool() == Some(false) || internal(d["name"].as_str().unwrap_or_default()) {
                    continue;
                }
                list.push(Device {
                    id: d["udid"].as_str().unwrap_or_default().into(),
                    name: d["name"].as_str().unwrap_or_default().into(),
                    platform: "ios".into(),
                    kind: "simulator".into(),
                    runtime: rt.clone(),
                    booted: d["state"].as_str() == Some("Booted"),
                    serial: None,
                    last_used: d["lastBootedAt"].as_str().or(d["lastUsedAt"].as_str()).and_then(chrono_like),
                });
            }
        }
    }
    list
}

fn avd_of(serial: &str, key: &str, model: &str, live: &[String]) -> String {
    static NAMES: std::sync::Mutex<Vec<(String, String)>> = std::sync::Mutex::new(Vec::new());
    let mut names = NAMES.lock().unwrap_or_else(|e| e.into_inner());
    names.retain(|(k, _)| live.iter().any(|l| l == k));
    if let Some((_, n)) = names.iter().find(|(k, _)| k == key) {
        return n.clone();
    }
    let asked = out(crate::engine::background_command(adb()).args(["-s", serial, "emu", "avd", "name"])).and_then(|s| s.lines().next().map(|l| l.trim().to_string())).filter(|s| !s.is_empty());
    match asked {
        Some(n) => {
            names.push((key.to_string(), n.clone()));
            n
        }
        None => model.to_string(),
    }
}

fn android(root: &std::path::Path) -> Vec<Device> {
    let mut list: Vec<Device> = vec![];
    let mut running: Vec<(String, String, String)> = vec![];
    if let Some(txt) = out(crate::engine::background_command(adb()).args(["devices", "-l"])) {
        let key = |l: &str| format!("{} {}", l.split_whitespace().next().unwrap_or(""), l.split_whitespace().find(|p| p.starts_with("transport_id:")).unwrap_or(""));
        let live: Vec<String> = txt.lines().skip(1).map(key).collect();
        for line in txt.lines().skip(1) {
            let mut parts = line.split_whitespace();
            let (Some(serial), Some(state)) = (parts.next(), parts.next()) else { continue };
            if state != "device" {
                continue;
            }
            let model = line.split_whitespace().find_map(|p| p.strip_prefix("model:")).unwrap_or(serial).to_string();
            if serial.starts_with("emulator-") {
                running.push((serial.into(), avd_of(serial, &key(line), &model, &live), "emulator".into()));
            } else {
                running.push((serial.into(), model, "phone".into()));
            }
        }
    }
    {
        for avd in avd_names().iter().map(String::as_str).filter(|l| !internal(l)) {
            let run = running.iter().find(|r| r.2 == "emulator" && r.1 == avd);
            list.push(Device {
                id: avd.into(),
                name: avd.replace('_', " "),
                platform: "android".into(),
                kind: "emulator".into(),
                runtime: "Android 에뮬레이터".into(),
                booted: run.is_some(),
                serial: run.map(|r| r.0.clone()),
                last_used: None,
            });
        }
    }
    for (serial, avd, _) in running.iter().filter(|r| r.2 == "emulator" && internal(&r.1)) {
        list.push(Device {
            id: serial.clone(),
            name: job_on(root, serial).unwrap_or_else(|| avd.clone()),
            platform: "android".into(),
            kind: "emulator".into(),
            runtime: "Android 에뮬레이터".into(),
            booted: true,
            serial: Some(serial.clone()),
            last_used: None,
        });
    }
    for (serial, model, kind) in running.iter().filter(|r| r.2 == "phone") {
        list.push(Device {
            id: serial.clone(),
            name: model.replace('_', " "),
            platform: "android".into(),
            kind: kind.clone(),
            runtime: "Android 기기".into(),
            booted: true,
            serial: Some(serial.clone()),
            last_used: None,
        });
    }
    list
}

#[tauri::command]
pub async fn devices_list(app: AppHandle) -> Vec<Device> {
    let root = crate::engine::data_dir(&app).join("artifacts");
    let a = tauri::async_runtime::spawn_blocking(ios);
    let b = tauri::async_runtime::spawn_blocking(move || android(&root));
    let mut all = a.await.unwrap_or_default();
    all.extend(b.await.unwrap_or_default());
    all
}

fn run(cmd: &mut Command) -> Result<(), String> {
    let o = cmd.stdin(Stdio::null()).output().map_err(|e| e.to_string())?;
    if o.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&o.stderr).trim().chars().take(300).collect())
    }
}

#[tauri::command]
pub async fn device_boot(platform: String, id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        if platform == "ios" {
            match run(Command::new("xcrun").args(["simctl", "boot", &id])) {
                Err(e) if !e.contains("current state: Booted") => Err(e),
                _ => Ok(()),
            }
        } else {
            emulator_command()
                .args(["-avd", &id])
                .args(LEAN)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map(|_| ())
                .map_err(|e| e.to_string())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn device_shutdown(platform: String, id: String, serial: Option<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        if platform == "ios" {
            run(Command::new("xcrun").args(["simctl", "shutdown", &id]))
        } else {
            let s = serial.ok_or("실행 중이 아니에요")?;
            run(crate::engine::background_command(adb()).args(["-s", &s, "emu", "kill"]))
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn device_delete(platform: String, id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        if platform == "ios" {
            run(Command::new("xcrun").args(["simctl", "delete", &id]))
        } else {
            let avdmanager = sdk().join(if cfg!(windows) { "cmdline-tools/latest/bin/avdmanager.bat" } else { "cmdline-tools/latest/bin/avdmanager" });
            if avdmanager.is_file() {
                run(crate::engine::background_command(avdmanager).args(["delete", "avd", "-n", &id]))
            } else {
                let dir = avd_home();
                std::fs::remove_dir_all(dir.join(format!("{id}.avd"))).map_err(|e| e.to_string())?;
                std::fs::remove_file(dir.join(format!("{id}.ini"))).map_err(|e| e.to_string())
            }
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn device_shot(app: AppHandle, platform: String, id: String, serial: Option<String>) -> Result<String, String> {
    let dir = crate::engine::data_dir(&app).join("devices");
    tauri::async_runtime::spawn_blocking(move || {
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let safe: String = id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').collect();
        let path = dir.join(format!("{safe}.{}", if platform == "ios" { "jpg" } else { "png" }));
        let p = path.display().to_string();
        if platform == "ios" {
            run(Command::new("xcrun").args(["simctl", "io", &id, "screenshot", "--type=jpeg", &p]))?;
        } else {
            let s = serial.ok_or("실행 중이 아니에요")?;
            let o = crate::engine::background_command(adb()).args(["-s", &s, "exec-out", "screencap", "-p"]).stdin(Stdio::null()).output().map_err(|e| e.to_string())?;
            if !o.status.success() || o.stdout.is_empty() {
                return Err("화면을 못 가져왔어요".into());
            }
            std::fs::write(&path, o.stdout).map_err(|e| e.to_string())?;
        }
        Ok(p)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(serde::Deserialize)]
struct Owned {
    platform: String,
    udid: Option<String>,
    serial: Option<String>,
    name: String,
    made: bool,
    #[serde(default)]
    clone: Option<String>,
}

fn avd_home() -> PathBuf {
    std::env::var("ANDROID_AVD_HOME").map(PathBuf::from).unwrap_or_else(|_| dirs_home().join(".android/avd"))
}

fn drop_clone(home: &std::path::Path, name: &str) {
    if !name.starts_with("ondra-") || name.contains('/') || name.contains("..") {
        return;
    }
    let _ = std::fs::remove_dir_all(home.join(format!("{name}.avd")));
    let _ = std::fs::remove_file(home.join(format!("{name}.ini")));
}

fn within(cmd: &mut Command, secs: u64) -> Option<String> {
    let mut child = cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().ok()?;
    let end = std::time::Instant::now() + std::time::Duration::from_secs(secs);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if std::time::Instant::now() < end => std::thread::sleep(std::time::Duration::from_millis(100)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
    let mut s = String::new();
    std::io::Read::read_to_string(child.stdout.as_mut()?, &mut s).ok()?;
    Some(s)
}

fn release_owned(worker: &str, m: &Owned) {
    let session: String = format!("ondra-{worker}").chars().take(60).collect();
    let mut close = Command::new("agent-device");
    close.args(["close", "--session", &session]).env("PATH", crate::engine::user_path());
    if let Some(state) = sdk::agent_device_state() {
        close.env("AGENT_DEVICE_STATE_DIR", state);
    }
    let _ = within(&mut close, 20);
    if !m.made {
        return;
    }
    if m.platform == "ios" {
        if let Some(udid) = m.udid.as_deref() {
            let _ = within(Command::new("xcrun").args(["simctl", "shutdown", udid]), 60);
            let _ = within(Command::new("xcrun").args(["simctl", "delete", udid]), 60);
        }
    } else if let Some(serial) = m.serial.as_deref() {
        let avd = within(crate::engine::background_command(adb()).args(["-s", serial, "emu", "avd", "name"]), 5).unwrap_or_default();
        if avd.lines().next().map(str::trim) == Some(m.name.as_str()) {
            let _ = within(crate::engine::background_command(adb()).args(["-s", serial, "emu", "kill"]), 15);
            for _ in 0..20 {
                if within(crate::engine::background_command(adb()).args(["-s", serial, "get-state"]), 3).is_none_or(|s| !s.contains("device")) {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(500));
            }
        }
    }
    if let Some(c) = m.clone.as_deref() {
        drop_clone(&avd_home(), c);
    }
}

#[tauri::command]
pub async fn job_devices_release(app: AppHandle, keep: Vec<String>) -> Vec<String> {
    let root = crate::engine::data_dir(&app).join("artifacts");
    tauri::async_runtime::spawn_blocking(move || release_in(&root, &keep)).await.unwrap_or_default()
}

fn release_in(root: &std::path::Path, keep: &[String]) -> Vec<String> {
    let mut done = vec![];
    for e in std::fs::read_dir(root).into_iter().flatten().flatten() {
        let worker = e.file_name().to_string_lossy().to_string();
        let file = e.path().join(".device.json");
        if keep.contains(&worker) || !file.is_file() {
            continue;
        }
        let Some(m) = std::fs::read_to_string(&file).ok().and_then(|t| serde_json::from_str::<Owned>(&t).ok()) else {
            let _ = std::fs::remove_file(&file);
            continue;
        };
        release_owned(&worker, &m);
        let _ = std::fs::remove_file(&file);
        done.push(m.name);
    }
    done
}

pub mod live;
pub mod sdk;

fn android_size(serial: &str) -> Option<(f64, f64)> {
    let txt = out(crate::engine::background_command(adb()).args(["-s", serial, "shell", "wm", "size"]))?;
    let line = txt.lines().find(|l| l.starts_with("Override")).or_else(|| txt.lines().find(|l| l.contains("size")))?;
    let (w, h) = line.rsplit(' ').next()?.split_once('x')?;
    Some((w.trim().parse().ok()?, h.trim().parse().ok()?))
}

fn android_text(t: &str) -> String {
    t.replace(' ', "%s").replace(['\'', '"', '`', '$', '\\', ';', '&', '|', '<', '>', '(', ')'], "")
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn device_input(
    platform: String,
    id: String,
    serial: Option<String>,
    action: String,
    x: Option<f64>,
    y: Option<f64>,
    x2: Option<f64>,
    y2: Option<f64>,
    text: Option<String>,
    ms: Option<u32>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (fx, fy, fx2, fy2) = (x.unwrap_or(0.5), y.unwrap_or(0.5), x2.unwrap_or(0.5), y2.unwrap_or(0.5));
        if platform == "ios" {
            return live::ios_input(&id, &action, (fx, fy, fx2, fy2), text);
        }
        let s = serial.ok_or("실행 중이 아니에요")?;
        let (w, h) = android_size(&s).ok_or("화면 크기를 못 읽었어요")?;
        let (w, h) = if live::landscape(&id) { (w.max(h), w.min(h)) } else { (w, h) };
        let p = |f: f64, n: f64| ((f.clamp(0.0, 1.0) * n).round() as i64).to_string();
        let args: Vec<String> = match action.as_str() {
            "tap" => vec!["tap".into(), p(fx, w), p(fy, h)],
            "swipe" => vec!["swipe".into(), p(fx, w), p(fy, h), p(fx2, w), p(fy2, h), ms.unwrap_or(250).clamp(80, 2000).to_string()],
            "text" => vec!["text".into(), android_text(&text.unwrap_or_default())],
            "home" => vec!["keyevent".into(), "3".into()],
            "back" => vec!["keyevent".into(), "4".into()],
            "enter" => vec!["keyevent".into(), "66".into()],
            _ => return Err("모르는 조작이에요".into()),
        };
        let mut cmd = crate::engine::background_command(adb());
        cmd.args(["-s", &s, "shell", "input"]).args(&args);
        run(&mut cmd)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_users_sdk_first_and_ondras_whole_when_it_has_what_theirs_lacks() {
        let root = std::env::temp_dir().join(format!("ondra-pick-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (user, ours) = (root.join("user"), root.join("ours"));
        let put = |d: &std::path::Path, rel: &str| {
            let f = d.join(format!("{rel}{}", std::env::consts::EXE_SUFFIX));
            std::fs::create_dir_all(f.parent().unwrap()).unwrap();
            std::fs::write(f, "").unwrap();
        };
        let pick = || pick_sdk(user.clone(), Some(ours.clone()));
        assert_eq!(pick(), user);
        put(&ours, "platform-tools/adb");
        assert_eq!(pick(), ours);
        put(&user, "platform-tools/adb");
        assert_eq!(pick(), user);
        put(&ours, "emulator/emulator");
        assert_eq!(pick(), ours);
        put(&user, "emulator/emulator");
        assert_eq!(pick(), user);
        assert_eq!(pick_sdk(user.clone(), None), user);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn jobs_share_one_xcode_cache_that_doesnt_care_which_folder_builds() {
        let root = std::env::temp_dir().join(format!("ondra-xc-{}", std::process::id()));
        let file = xcode_cache_in(&root, None).unwrap();
        let body = std::fs::read_to_string(&file).unwrap();
        for s in ["COMPILATION_CACHE_ENABLE_CACHING = YES", "SWIFT_ENABLE_PREFIX_MAPPING = YES", "CLANG_ENABLE_PREFIX_MAPPING = YES", "COMPILATION_CACHE_LIMIT_SIZE"] {
            assert!(body.contains(s), "{s}");
        }
        assert!(body.contains(&format!("COMPILATION_CACHE_CAS_PATH = {}", root.join("cas").display())));
        assert_eq!(xcode_cache_in(&root, Some("/x/mine.xcconfig".into())), None);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn the_tools_own_devices_stay_out_of_the_hub_and_a_snapshot_boot_goes_by_its_job() {
        assert!(internal("ondra-template-iPhone-17-iOS-26-3") && internal("ondra-base-Pixel_9"));
        assert!(!internal("ondra-tmwabc123") && !internal("Pixel_9"));
        let root = std::env::temp_dir().join(format!("ondra-jobon-{}", std::process::id()));
        std::fs::create_dir_all(root.join("tmwjob1")).unwrap();
        std::fs::write(root.join("tmwjob1/.device.json"), r#"{"platform":"android","serial":"emulator-5556","name":"ondra-base-Pixel_9","made":true}"#).unwrap();
        assert_eq!(job_on(&root, "emulator-5556").as_deref(), Some("ondra-tmwjob1"));
        assert_eq!(job_on(&root, "emulator-5558"), None);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    #[cfg(unix)]
    fn a_job_emulator_boots_without_a_window() {
        let root = std::env::temp_dir().join(format!("ondra-sdk-test-{}", std::process::id()));
        let real = root.join("real");
        std::fs::create_dir_all(real.join("emulator")).unwrap();
        std::fs::create_dir_all(real.join("platform-tools")).unwrap();
        let fake = real.join("emulator/emulator");
        std::fs::write(&fake, "#!/bin/sh\necho \"$@\"\n").unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&fake, std::fs::Permissions::from_mode(0o755)).unwrap();
        unsafe { std::env::set_var("ANDROID_HOME", &real) };

        let sdk = job_sdk(&root.join("data")).unwrap();
        let run = |args: &[&str]| String::from_utf8(Command::new(sdk.join("emulator/emulator")).args(args).output().unwrap().stdout).unwrap();

        let lean = "-no-window -gpu auto-no-window -no-audio -no-boot-anim";
        assert_eq!(run(&["-avd", "pixel", "-port", "5600"]).trim(), format!("{lean} -avd pixel -port 5600"));
        assert_eq!(run(&["@pixel"]).trim(), format!("{lean} @pixel"));
        assert_eq!(run(&["-avd", "pixel", "-no-window", "-gpu", "swiftshader_indirect"]).trim(), "-no-audio -no-boot-anim -avd pixel -no-window -gpu swiftshader_indirect");
        assert_eq!(run(&["-list-avds"]).trim(), "-list-avds");
        assert!(sdk.join("platform-tools").exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn devices_of_ended_jobs_are_let_go() {
        let root = std::env::temp_dir().join(format!("ondra-jobdev-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let put = |job: &str, body: &str| {
            std::fs::create_dir_all(root.join(job)).unwrap();
            std::fs::write(root.join(job).join(".device.json"), body).unwrap();
        };
        put("ended", r#"{"platform":"ios","udid":"00000000-0000-0000-0000-000000000000","name":"lent","made":false}"#);
        put("running", r#"{"platform":"android","serial":"emulator-5554","name":"busy","made":true}"#);
        put("broken", "not json");
        std::fs::create_dir_all(root.join("nothing")).unwrap();
        let gone = release_in(&root, &["running".to_string()]);
        assert_eq!(gone, vec!["lent".to_string()]);
        assert!(!root.join("ended/.device.json").exists());
        assert!(!root.join("broken/.device.json").exists());
        assert!(root.join("running/.device.json").exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn only_a_jobs_own_avd_copy_is_deleted() {
        let home = std::env::temp_dir().join(format!("ondra-avd-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        for n in ["ondra-tjob", "acme-test"] {
            std::fs::create_dir_all(home.join(format!("{n}.avd"))).unwrap();
            std::fs::write(home.join(format!("{n}.ini")), "").unwrap();
        }
        drop_clone(&home, "acme-test");
        drop_clone(&home, "ondra-../acme-test");
        drop_clone(&home, "ondra-tjob");
        assert!(home.join("acme-test.avd").exists() && home.join("acme-test.ini").exists());
        assert!(!home.join("ondra-tjob.avd").exists() && !home.join("ondra-tjob.ini").exists());
        let _ = std::fs::remove_dir_all(&home);
    }
}