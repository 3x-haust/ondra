use crate::lab_call::{self, LabOptions};
use crate::{messengers, secrets};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::Child;
use std::sync::{Mutex, atomic::{AtomicBool, Ordering}};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokio::sync::oneshot;

type Outcome = Result<Value, String>;

struct Room {
    child: Child,
    id: String,
    via: String,
    status: Value,
    app: AppHandle,
    pending: Option<oneshot::Sender<Outcome>>,
}

static ROOM: Mutex<Option<Room>> = Mutex::new(None);
static PAIRING: AtomicBool = AtomicBool::new(false);
static TESTING_AUDIO: AtomicBool = AtomicBool::new(false);
const SESSION: &str = "@telegram/private-calls";

fn valid_owner(via: &str, owner: &str) -> bool {
    match via {
        "imessage" => {
            let number = owner.strip_prefix('+').unwrap_or(owner);
            let email = owner.split_once('@').is_some_and(|(name, host)| {
                !name.is_empty() && host.contains('.') && !host.starts_with('.') && !host.ends_with('.')
                && name.bytes().all(|c| c.is_ascii_alphanumeric() || b"._+-".contains(&c))
                && host.bytes().all(|c| c.is_ascii_alphanumeric() || b".-".contains(&c))
            });
            owner.len() <= 254 && (email || (4..=15).contains(&number.len()) && number.bytes().all(|c| c.is_ascii_digit()))
        }
        "telegram" => owner.parse::<u64>().is_ok_and(|id| id > 0 && id < (1_u64 << 52) && id.to_string() == owner),
        "slack" => slack_id(owner, b"UW"),
        _ => false,
    }
}

fn slack_id(value: &str, prefix: &[u8]) -> bool {
    (3..=32).contains(&value.len()) && prefix.contains(&value.as_bytes()[0]) &&
        value.bytes().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
}

fn paired(settings: &Value, via: &str, owner: &str) -> bool {
    valid_owner(via, owner) && settings["agent"]["owners"][via].as_str() == Some(owner)
}

fn settings(app: &AppHandle) -> Value {
    std::fs::read(crate::engine::data_dir(app).join("state/f.settings.json")).ok()
        .and_then(|data| serde_json::from_slice(&data).ok()).unwrap_or(Value::Null)
}

fn permitted(app: &AppHandle, via: &str, owner: &str) -> bool {
    let saved = settings(app);
    paired(&saved, via, owner) && saved["phoneCalls"] == true && saved["agent"]["on"] == true &&
        saved["agent"]["messengers"][via] != false
}

fn has_slack() -> bool {
    Path::new("/Applications/Slack.app").is_dir() ||
        std::env::var_os("HOME").is_some_and(|h| Path::new(&h).join("Applications/Slack.app").is_dir())
}

#[tauri::command]
pub async fn call_support(app: AppHandle) -> Value {
    let saved = settings(&app);
    let runtime = lab_call::runtime(&app);
    let tg = runtime.as_ref().is_some_and(|root| root.join("telegram/pytgcalls").is_dir());
    let (registered, connected) = if tg {
        secrets::off_main(move || match account() {
            Ok(v) => (true, v["owner"] == saved["agent"]["owners"]["telegram"]),
            Err(_) => (false, false),
        }).await.unwrap_or_default()
    } else { (false, false) };
    json!({"runtime":runtime.is_some(),"telegram":tg,"connected":connected,"registered":registered,"slack":has_slack(),
           "facetime":Path::new("/System/Applications/FaceTime.app").is_dir()})
}

fn account() -> Outcome {
    secrets::vault_get(SESSION).and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .filter(|v| v["session"].is_string() && v["owner"].is_string()).ok_or_else(|| "account".into())
}

fn telegram_setup(app: AppHandle, owner: String, remove: bool) -> Result<bool, String> {
    let existing = account().ok();
    if remove {
        stop_matching(None, Some("telegram"));
    } else if !paired(&settings(&app), "telegram", &owner) || existing.is_some() {
        return Err("account".into());
    }
    let mut child = lab_call::launch(&app, "telegram_voice.py")?;
    let config = if remove { json!({"logout":existing}) } else { json!({"pair":owner}) };
    if !child.stdin.take().is_some_and(|mut stream| writeln!(stream, "{config}").is_ok()) {
        reap(child, None);
        return Err("runtime".into());
    }
    let output = child.wait_with_output().map_err(|_| "runtime")?;
    let result = serde_json::from_slice::<Value>(&output.stdout).unwrap_or(Value::Null);
    if remove {
        secrets::vault_delete(SESSION)?;
        return Ok(result["revoked"] == true);
    }
    if result["owner"] != owner || !result["session"].is_string() || !paired(&settings(&app), "telegram", &owner) {
        return Err(match result["error"].as_str() {
            Some("peer") => "peer",
            Some("self") => "self",
            Some("cancelled") => "cancelled",
            _ => "account",
        }.into());
    }
    secrets::vault_set(SESSION, &result.to_string())?;
    Ok(true)
}

#[tauri::command]
pub async fn call_account(app: AppHandle, owner: String, remove: bool) -> Result<bool, String> {
    if PAIRING.swap(true, Ordering::AcqRel) { return Err("busy".into()); }
    let result = secrets::off_main(move || {
        let result = telegram_setup(app, owner, remove);
        PAIRING.store(false, Ordering::Release);
        result
    }).await;
    if result.is_err() { PAIRING.store(false, Ordering::Release); }
    result?
}

fn offline() -> Value {
    json!({"phase":"offline"})
}

fn cleanup_call(root: &Path, lease: &str) {
    let _ = crate::engine::background_command(root.join("call-native"))
        .arg("clean").arg(lease).status();
}

fn audio_test_outcome(code: Option<i32>) -> Value {
    let error = match code {
        Some(0) => return json!({"ok":true}),
        Some(2) => "permission",
        Some(3) => "busy",
        Some(4) => "silence",
        _ => "route",
    };
    json!({"ok":false,"error":error})
}

fn check_audio(app: &AppHandle, lease: &str) -> Outcome {
    let root = lab_call::runtime(app).ok_or("runtime")?;
    let mut child = crate::engine::background_command(root.join("call-native"))
        .arg("test").arg(lease).spawn().map_err(|_| "runtime")?;
    let deadline = std::time::Instant::now() + Duration::from_secs(60);
    let result = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.code(),
            Ok(None) if std::time::Instant::now() < deadline => std::thread::sleep(Duration::from_millis(100)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
        }
    };
    cleanup_call(&root, lease);
    Ok(audio_test_outcome(result))
}

fn valid_lease(key: &str) -> bool {
    key.len() == 36 && key.bytes().enumerate().all(|(i,b)| {
        if matches!(i, 8 | 13 | 18 | 23) { b == b'-' } else { b.is_ascii_hexdigit() }
    })
}

fn reap(mut child: Child, cleanup: Option<(std::path::PathBuf, String)>) {
    child.stdin.take();
    std::thread::spawn(move || {
        for _ in 0..50 {
            if let Ok(Some(_)) = child.try_wait() {
                if let Some((root, key)) = cleanup { cleanup_call(&root, &key); }
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        #[cfg(target_os = "macos")]
        unsafe { libc::killpg(child.id() as i32, libc::SIGKILL); }
        let _ = child.kill();
        let _ = child.wait();
        if let Some((root, key)) = cleanup { cleanup_call(&root, &key); }
    });
}

pub fn active() -> bool {
    ROOM.lock().unwrap().is_some() || TESTING_AUDIO.load(Ordering::Acquire)
}

pub fn stop(id: Option<&str>) {
    stop_matching(id, None);
}

fn stop_matching(id: Option<&str>, via: Option<&str>) {
    let mut guard = ROOM.lock().unwrap();
    if (id.is_some() && guard.as_ref().map(|r| r.id.as_str()) != id)
        || (via.is_some() && guard.as_ref().map(|r| r.via.as_str()) != via) {
        return;
    }
    if let Some(room) = guard.take() {
        let cleanup = lab_call::runtime(&room.app).filter(|_| room.via != "telegram").map(|root| (root, room.id));
        reap(room.child, cleanup);
        let _ = room.app.emit("phone-call", offline());
    }
}

fn dial(app: AppHandle, id: String, via: String, owner: &str, config: Value) -> Result<oneshot::Receiver<Outcome>, String> {
    let mut guard = ROOM.lock().unwrap();
    if guard.is_some() || TESTING_AUDIO.load(Ordering::Acquire) { return Err("busy".into()); }
    if !permitted(&app, &via, owner) { return Err("peer".into()); }
    let mut child = lab_call::launch(&app, "phone_call.py")?;
    let output = child.stdout.take().ok_or("runtime")?;
    if writeln!(child.stdin.as_mut().ok_or("runtime")?, "{config}").is_err() {
        reap(child, None);
        return Err("runtime".into());
    }
    let pid = child.id();
    let (tx, rx) = oneshot::channel();
    let status = json!({"phase":"starting","id":id,"via":via});
    let _ = app.emit("phone-call", status.clone());
    *guard = Some(Room { child, id: id.clone(), via, app: app.clone(), status, pending: Some(tx) });
    std::thread::spawn(move || {
        for line in BufReader::new(output).lines().map_while(Result::ok) {
            let Ok(mut event) = serde_json::from_str::<Value>(&line) else { continue };
            let mut guard = ROOM.lock().unwrap();
            let Some(room) = guard.as_mut().filter(|r| r.id == id && r.child.id() == pid) else { return };
            match event["kind"].as_str() {
                Some("dial") => {
                    if let Some(tx) = room.pending.take() {
                        let result = if event["phase"] == "dialing" { Ok(json!({"phase":"dialing"})) }
                        else { Err(event["error"].as_str().unwrap_or("client").to_string()) };
                        let _ = tx.send(result);
                    }
                }
                Some("call") => {
                    event["via"] = json!(room.via);
                    event["id"] = json!(room.id);
                    room.status = event.clone();
                    let _ = app.emit("phone-call", event);
                }
                Some("confirm") => {
                    event["phone"] = json!(true);
                    let _ = app.emit("lab-confirm", event);
                }
                _ => {}
            }
        }
        stop(Some(&id));
    });
    Ok(rx)
}

#[tauri::command]
pub async fn phone_call(app: AppHandle, action: String, id: Option<String>, via: Option<String>, video: Option<bool>,
                        owner: Option<String>, options: Option<LabOptions>, approved: Option<bool>) -> Outcome {
    match action.as_str() {
        "test" => {
            let lease = id.filter(|s| valid_lease(s)).ok_or("invalid")?;
            {
                let room = ROOM.lock().unwrap();
                if room.is_some() || TESTING_AUDIO.swap(true, Ordering::AcqRel) { return Err("busy".into()); }
            }
            let result = secrets::off_main(move || {
                let result = check_audio(&app, &lease);
                TESTING_AUDIO.store(false, Ordering::Release);
                result
            }).await;
            if result.is_err() { TESTING_AUDIO.store(false, Ordering::Release); }
            result?
        }
        "dial" => {
            let key = id.ok_or("invalid")?;
            let owner = owner.ok_or("peer")?;
            let via = via.ok_or("invalid")?;
            if !valid_lease(&key) || !permitted(&app, &via, &owner) {
                return Err("invalid".into());
            }
            let mut config = json!({"via":via, "owner":owner, "lease":key, "video":video == Some(true), "options":options.ok_or("invalid")?});
            if via == "telegram" {
                let session = secrets::off_main(account).await??;
                if session["owner"] != owner { return Err("account".into()); }
                config["telegram"] = session;
            } else if via == "slack" {
                if !has_slack() { return Err("client".into()); }
                let auth = messengers::slack::slack_api("auth.test".into(), None).await.map_err(|_| "client")?;
                let team = auth["team_id"].as_str().filter(|s| slack_id(s, b"T")).ok_or("peer")?;
                if auth["user_id"] == owner { return Err("peer".into()); }
                config["team"] = json!(team);
            }
            let rx = dial(app, key.clone(), via, &owner, config)?;
            match tokio::time::timeout(Duration::from_secs(32), rx).await {
                Ok(Ok(Ok(started))) => Ok(started),
                error => {
                    stop(Some(&key));
                    Err(match error { Ok(Ok(Err(name))) => name, _ => "client".into() })
                }
            }
        }
        "stop" => {
            stop_matching(id.as_deref(), via.as_deref());
            Ok(offline())
        }
        "status" | "configure" | "reply" => {
            let mut guard = ROOM.lock().unwrap();
            let Some(room) = guard.as_mut() else { return Ok(offline()) };
            let data = match action.as_str() {
                "configure" => json!({"options":options.ok_or("invalid")?}),
                "reply" => json!({"id":id.ok_or("invalid")?,"approved":approved == Some(true)}),
                _ => return Ok(room.status.clone()),
            };
            writeln!(room.child.stdin.as_mut().ok_or("closed")?, "{data}").map_err(|_| "closed")?;
            Ok(room.status.clone())
        }
        _ => Err("invalid".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports_different_audio_failures_without_claiming_a_call() {
        assert_eq!(audio_test_outcome(Some(0)), json!({"ok":true}));
        for (code, why) in [(Some(2), "permission"), (Some(3), "busy"), (Some(4), "silence"), (None, "route")] {
            assert_eq!(audio_test_outcome(code), json!({"ok":false,"error":why}));
        }
    }

    #[test]
    fn only_native_peer_identifiers() {
        for s in ["+821012345678", "user+test@icloud.com", "abc-2@example.co.kr"] {
            assert!(valid_owner("imessage", s));
        }
        for s in ["", "facetime:abc", "a?b@example.com", "+82#1", "a@x.com&b@example.com", "a@localhost", "tel:1234567"] {
            assert!(!valid_owner("imessage", s));
        }
        assert!(valid_owner("telegram", "5123456789"));
        assert!(!valid_owner("telegram", "-100234"));
        assert!(!valid_owner("telegram", "@name"));
        assert!(valid_owner("slack", "U123ABC"));
        assert!(!valid_owner("slack", "D123ABC"));
        assert!(!valid_owner("slack", "U123&team=X"));
    }

    #[test]
    fn matches_only_the_registered_account() {
        let settings = json!({"agent":{"owners":{"imessage":"a@example.org","telegram":"456"}}});
        assert!(paired(&settings, "imessage", "a@example.org"));
        assert!(!paired(&settings, "imessage", "b@example.org"));
        assert!(!paired(&settings, "telegram", "457"));
        assert!(!paired(&settings, "slack", "U12345"));
    }
}
