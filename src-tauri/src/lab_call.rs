use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};

#[derive(Default, serde::Serialize, serde::Deserialize)]
#[serde(default)]
pub struct LabOptions {
    images: bool,
    camera: bool,
    computer: bool,
    profile: Option<VoiceProfile>,
}

#[derive(serde::Serialize, serde::Deserialize)]
struct VoiceProfile {
    account: String,
    model: String,
}

struct Bridge {
    child: Child,
    status: Value,
    pending: std::collections::HashMap<String, tokio::sync::oneshot::Sender<Option<bool>>>,
}

static LIVE: Mutex<Option<Bridge>> = Mutex::new(None);

pub fn stop() {
    if let Some(mut bridge) = LIVE.lock().unwrap().take() {
        bridge.child.stdin.take();
        std::thread::spawn(move || {
            for _ in 0..30 {
                if let Ok(Some(_)) = bridge.child.try_wait() {
                    return;
                }
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
            let _ = bridge.child.kill();
            let _ = bridge.child.wait();
        });
    }
}

#[tauri::command]
pub fn lab_call(action: String, options: Option<LabOptions>) -> Result<Value, String> {
    let mut guard = LIVE.lock().unwrap();
    let Some(bridge) = guard.as_mut() else {
        return if matches!(action.as_str(), "status" | "configure") { Ok(json!({"phase":"offline"})) } else { Err("offline".into()) };
    };
    match action.as_str() {
        "leave" | "disable" => {
            let input = bridge.child.stdin.as_mut().ok_or("closed")?;
            writeln!(input, "{action}").map_err(|_| "closed")?;
        }
        "configure" => {
            let options = options.ok_or("missing options")?;
            let input = bridge.child.stdin.as_mut().ok_or("closed")?;
            writeln!(input, "{}", json!({"options":options})).map_err(|_| "closed")?;
        }
        "status" => {}
        _ => return Err("invalid".into()),
    }
    Ok(bridge.status.clone())
}

pub const MODELS: [(&str, &str, &str); 3] = [
    ("model", "voice-tts", "ONDRA_VOICE_TTS"),
    ("qwen-asr", "voice-asr", "ONDRA_VOICE_ASR"),
    ("whisper", "voice-whisper", "ONDRA_VOICE_WHISPER"),
];

pub fn runs_here(version: &str) -> bool {
    let mut parts = version.trim().split('.').map(|p| p.parse::<u32>().unwrap_or(0));
    (parts.next().unwrap_or(0), parts.next().unwrap_or(0)) >= (14, 2)
}

pub fn supported() -> bool {
    cfg!(all(target_os = "macos", target_arch = "aarch64"))
        && std::process::Command::new("/usr/bin/sw_vers").arg("-productVersion").output().is_ok_and(|o| runs_here(&String::from_utf8_lossy(&o.stdout)))
}

pub fn complete_runtime(dir: &Path) -> bool {
    ["python/bin/python3.13", "phone_call.py", "call-native", "telegram_voice.py", "discord_live.py", "lab_dialog.py", "lab_presence.py", "lab_media.py",
     "lab_computer.py", "lab_camera.py", "lab-share", "transport/yamnet.tflite"].iter()
        .all(|name| dir.join(name).symlink_metadata().is_ok_and(|m| m.is_file()))
        && dir.join("transport/ai_edge_litert").is_dir()
}

pub fn complete(dir: &Path) -> bool {
    complete_runtime(dir) && MODELS.iter().all(|(inside, _, _)| dir.join(inside).is_dir())
}

pub fn models(root: &Path, component: impl Fn(&str) -> Option<PathBuf>) -> Option<Vec<(&'static str, PathBuf)>> {
    MODELS.iter().map(|(inside, name, var)| {
        let bundled = root.join(inside);
        if bundled.is_dir() { Some((*var, bundled)) } else { component(name).map(|dir| (*var, dir)) }
    }).collect()
}

pub fn runtime(app: &AppHandle) -> Option<PathBuf> {
    if !cfg!(target_os = "macos") { return None; }
    app.path().resource_dir().ok().map(|d| d.join("lab-voice")).filter(|d| complete(d))
        .or_else(|| crate::components::path(app, "voice").filter(|root| models(root, |name| crate::components::path(app, name)).is_some()))
}

pub fn launch(app: &AppHandle, helper: &str) -> Result<Child, String> {
    launch_with(app, helper, vec![])
}

pub fn launch_with(app: &AppHandle, helper: &str, env: Vec<(String, String)>) -> Result<Child, String> {
    let root = runtime(app).ok_or("runtime")?;
    let voices = models(&root, |name| crate::components::path(app, name)).ok_or("runtime")?;
    let engine = crate::engine::engine_bin(app).ok_or("model")?;
    let resources = app.path().resource_dir().map_err(|_| "runtime")?;
    let mut cmd = crate::engine::background_command(root.join("python/bin/python3.13"));
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    let lab = option_env!("ONDRA_LAB_BUILD") == Some("1") && app.config().identifier == "dev.3xhaust.ondralab";
    cmd.arg("-IB")
        .arg(root.join(helper))
        .env("ONDRA_CALL_LAB", if lab { "1" } else { "0" })
        .env("ONDRA_CALL_DATA", crate::engine::data_dir(app))
        .env("ONDRA_CALL_ENGINE", engine)
        .env("ONDRA_CALL_RESOURCES", resources)
        .envs(voices)
        .env("HF_HUB_OFFLINE", "1")
        .env("TRANSFORMERS_OFFLINE", "1")
        .envs(env)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "runtime".into())
}

pub fn start(app: AppHandle, token: String, options: LabOptions) -> Result<(), String> {
    let mut child = launch(&app, "discord_live.py")?;
    let output = child.stdout.take().ok_or("no stdout")?;
    let input = child.stdin.as_mut().ok_or("no stdin")?;
    writeln!(input, "{}", json!({"token":token,"enabled":true,"options":options})).map_err(|_| "closed")?;
    let id = child.id();
    let status = json!({"phase":"starting"});
    *LIVE.lock().unwrap() = Some(Bridge { child, status: status.clone(), pending: Default::default() });
    let _ = app.emit("lab-call", status);
    std::thread::spawn(move || {
        for line in BufReader::new(output).lines().map_while(Result::ok) {
            let Ok(event) = serde_json::from_str::<Value>(&line) else { continue };
            let mut guard = LIVE.lock().unwrap();
            let Some(bridge) = guard.as_mut().filter(|b| b.child.id() == id) else { return };
            match event["kind"].as_str() {
                Some("call") => {
                    bridge.status = event.clone();
                    let _ = app.emit("lab-call", event);
                }
                Some("confirm") => {
                    let _ = app.emit("lab-confirm", event);
                }
                Some("interaction") => {
                    if let Some(ev) = crate::discord::interaction_event(&event["data"]) {
                        tauri::async_runtime::spawn(crate::discord::acknowledge(event["data"].clone()));
                        let _ = app.emit("discord", ev);
                    }
                }
                Some("spoken" | "callResult") => {
                    if let Some(tx) = event["id"].as_str().and_then(|key| bridge.pending.remove(key)) {
                        let _ = tx.send(event["ok"].as_bool());
                    }
                }
                Some("turn") => {
                    let _ = app.emit("lab-turn", event);
                }
                Some("ready" | "resumed" | "reconnecting" | "message") => {
                    let _ = app.emit("discord", event);
                }
                _ => {}
            }
        }
        let mut guard = LIVE.lock().unwrap();
        if guard.as_ref().is_some_and(|b| b.child.id() == id) {
            if let Some(mut b) = guard.take() {
                let _ = b.child.wait();
            }
            let _ = app.emit("lab-call", json!({"phase":"offline"}));
            let _ = app.emit("discord", json!({"kind":"stopped","why":"디스코드 연결이 종료됐어요."}));
        }
    });
    Ok(())
}


#[tauri::command]
pub async fn lab_restore(app: AppHandle, interactive: bool) -> Result<bool, String> {
    if option_env!("ONDRA_LAB_BUILD") != Some("1") || app.config().identifier != "dev.3xhaust.ondralab" {
        return Err("lab only".into());
    }
    #[cfg(target_os = "macos")]
    return crate::secrets::off_main(move || {
        use security_framework::os::macos::keychain::SecKeychain;
        use security_framework::passwords::get_generic_password;
        let item = crate::discord::TOKEN_ITEM;
        if crate::secrets::vault_get(item).is_some() {
            return Ok(true);
        }
        let bytes = {
            let _quiet = if interactive { None } else {
                Some(SecKeychain::disable_user_interaction().map_err(|e| e.to_string())?)
            };
            get_generic_password("ai.ondra.lab.secret", "vault")
        };
        let Ok(bytes) = bytes else { return Ok(false) };
        let vault: Value = serde_json::from_slice(&bytes).map_err(|_| "invalid vault")?;
        let Some(value) = vault[item].as_str().filter(|v| !v.is_empty()) else { return Ok(false) };
        crate::secrets::vault_set(item, value)?;
        Ok(true)
    }).await?;
    #[cfg(not(target_os = "macos"))]
    Ok(false)
}


#[tauri::command]
pub fn lab_reply(id: String, style: String, memory: String, skip: bool, approved: Option<bool>) -> Result<(), String> {
    let mut guard = LIVE.lock().unwrap();
    let bridge = guard.as_mut().ok_or("closed")?;
    let input = bridge.child.stdin.as_mut().ok_or("closed")?;
    let data = json!({"id":id,"style":style,"memory":memory,"skip":skip,"approved":approved});
    writeln!(input, "{data}").map_err(|_| "closed".into())
}

#[tauri::command]
pub async fn lab_speak(id: String, uid: String, room: String, reply: String, origin: String) -> Result<Option<bool>, String> {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|_| "clock")?;
    let data = json!({"id":id,"uid":uid,"room":room,"reply":reply,"origin":origin,"expires":now.as_secs_f64()+29.0});
    request(id, data, 30).await
}

#[tauri::command]
pub async fn call_intent(app: AppHandle, options: LabOptions, context: Value) -> Result<String, String> {
    if context["words"].as_str().is_none_or(|s| s.is_empty()) || context.to_string().len() > 32000 {
        return Err("invalid".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let mut child = launch(&app, "lab_presence.py")?;
        let data = json!({"options":options,"context":context});
        let sent = child.stdin.take().is_some_and(|mut input| writeln!(input, "{data}").is_ok());
        let start = std::time::Instant::now();
        while sent && start.elapsed().as_secs() < 15 {
            match child.try_wait() {
                Ok(Some(status)) if status.success() => {
                    let stream = child.stdout.take().ok_or("closed")?;
                    let method: String = serde_json::from_reader(stream).map_err(|_| "invalid")?;
                    return Ok(method);
                }
                Ok(Some(_)) => return Err("failed".to_string()),
                Ok(None) => std::thread::sleep(std::time::Duration::from_millis(25)),
                Err(_) => break,
            }
        }
        #[cfg(target_os = "macos")]
        unsafe { libc::killpg(child.id() as i32, libc::SIGKILL); }
        let _ = child.kill();
        let _ = child.wait();
        Err("closed".to_string())
    }).await.map_err(|_| "failed")?
}

#[tauri::command]
pub async fn lab_voice(message: String, kind: String, seconds: Option<f64>) -> Result<bool, String> {
    let valid = message.strip_prefix("voice-").map_or_else(
        || !message.is_empty() && message.len() <= 24 && message.bytes().all(|b| b.is_ascii_digit()),
        |id| id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit()),
    );
    if !valid || !matches!(kind.as_str(), "join" | "leave" | "check")
        || (kind == "check") != seconds.is_some() || seconds.is_some_and(|s| !(1.0..=86400.0).contains(&s)) {
        return Err("invalid".into());
    }
    let id = format!("call-{message}");
    let data = json!({"id":id,"message":message,"callTool":kind,"seconds":seconds});
    Ok(request(id, data, 40).await? == Some(true))
}

async fn request(id: String, data: Value, timeout: u64) -> Result<Option<bool>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    {
        let mut guard = LIVE.lock().unwrap();
        let bridge = guard.as_mut().ok_or("closed")?;
        if bridge.pending.contains_key(&id) {
            return Err("busy".into());
        }
        let input = bridge.child.stdin.as_mut().ok_or("closed")?;
        writeln!(input, "{data}").map_err(|_| "closed")?;
        bridge.pending.insert(id.clone(), tx);
    }
    let started = tokio::time::timeout(std::time::Duration::from_secs(timeout), rx).await;
    if let Some(bridge) = LIVE.lock().unwrap().as_mut() {
        bridge.pending.remove(&id);
    }
    Ok(started.ok().and_then(Result::ok).unwrap_or(Some(false)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn runs_on_the_macos_the_native_call_helper_targets() {
        assert!(runs_here("14.2"));
        assert!(runs_here("15.0.1\n"));
        assert!(runs_here("27.2"));
        assert!(!runs_here("14.1.2"));
        assert!(!runs_here("13.6"));
        assert!(!runs_here(""));
    }

    #[test]
    fn finds_models_inside_the_bundle_or_in_their_own_components() {
        let root = std::env::temp_dir().join(format!("ondra-voice-models-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("model")).unwrap();
        let found = |name: &str| (name != "voice-whisper").then(|| PathBuf::from("/c").join(name));
        assert!(models(&root, found).is_none());
        let all = models(&root, |name| Some(PathBuf::from("/c").join(name))).unwrap();
        assert_eq!(all, vec![("ONDRA_VOICE_TTS", root.join("model")), ("ONDRA_VOICE_ASR", PathBuf::from("/c/voice-asr")), ("ONDRA_VOICE_WHISPER", PathBuf::from("/c/voice-whisper"))]);
        let _ = std::fs::remove_dir_all(&root);
    }
}
