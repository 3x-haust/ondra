use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, Stdio};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};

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
pub fn lab_call(action: String) -> Result<Value, String> {
    let mut guard = LIVE.lock().unwrap();
    let Some(bridge) = guard.as_mut() else {
        return if action == "status" { Ok(json!({"phase":"offline"})) } else { Err("offline".into()) };
    };
    match action.as_str() {
        "join" | "leave" | "disable" => {
            let input = bridge.child.stdin.as_mut().ok_or("closed")?;
            writeln!(input, "{action}").map_err(|_| "closed")?;
        }
        "status" => {}
        _ => return Err("invalid".into()),
    }
    Ok(bridge.status.clone())
}

pub fn start(app: AppHandle, token: String) -> Result<(), String> {
    let root = app.path().resource_dir().map_err(|e| e.to_string())?.join("lab-voice");
    let mut child = crate::engine::background_command(root.join("python/bin/python3.13"))
        .arg("-IB")
        .arg(root.join("discord_live.py"))
        .env("HF_HUB_OFFLINE", "1")
        .env("TRANSFORMERS_OFFLINE", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    let output = child.stdout.take().ok_or("no stdout")?;
    let input = child.stdin.as_mut().ok_or("no stdin")?;
    writeln!(input, "{}", json!({"token":token,"enabled":true})).map_err(|_| "closed")?;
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
                Some("interaction") => {
                    if let Some(ev) = crate::discord::interaction_event(&event["data"]) {
                        tauri::async_runtime::spawn(crate::discord::acknowledge(event["data"].clone()));
                        let _ = app.emit("discord", ev);
                    }
                }
                Some("spoken") => {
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
            let _ = app.emit("discord", json!({"kind":"stopped","why":"디스코드 실험 연결이 종료됐어요."}));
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
pub fn lab_reply(id: String, style: String, memory: String, skip: bool) -> Result<(), String> {
    let mut guard = LIVE.lock().unwrap();
    let bridge = guard.as_mut().ok_or("closed")?;
    let input = bridge.child.stdin.as_mut().ok_or("closed")?;
    let data = json!({"id":id,"style":style,"memory":memory,"skip":skip});
    writeln!(input, "{data}").map_err(|_| "closed".into())
}

#[tauri::command]
pub async fn lab_speak(id: String, uid: String, room: String, reply: String, origin: String) -> Result<Option<bool>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    {
        let mut guard = LIVE.lock().unwrap();
        let bridge = guard.as_mut().ok_or("closed")?;
        let input = bridge.child.stdin.as_mut().ok_or("closed")?;
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|_| "clock")?;
        let data = json!({"id":id,"uid":uid,"room":room,"reply":reply,"origin":origin,"expires":now.as_secs_f64()+29.0});
        writeln!(input, "{data}").map_err(|_| "closed")?;
        bridge.pending.insert(id.clone(), tx);
    }
    let started = tokio::time::timeout(std::time::Duration::from_secs(30), rx).await;
    if let Some(bridge) = LIVE.lock().unwrap().as_mut() {
        bridge.pending.remove(&id);
    }
    Ok(started.ok().and_then(Result::ok).unwrap_or(Some(false)))
}
