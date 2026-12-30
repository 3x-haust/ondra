use crate::lab_call::{self, LabOptions};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::process::Child;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

struct Talk {
    child: Child,
    status: Value,
}

static TALK: Mutex<Option<Talk>> = Mutex::new(None);

fn offline() -> Value {
    json!({"kind":"call","phase":"offline"})
}

fn reap(mut child: Child) {
    child.stdin.take();
    std::thread::spawn(move || {
        for _ in 0..40 {
            if let Ok(Some(_)) = child.try_wait() { return; }
            std::thread::sleep(Duration::from_millis(100));
        }
        #[cfg(target_os = "macos")]
        unsafe { libc::killpg(child.id() as i32, libc::SIGKILL); }
        let _ = child.kill();
        let _ = child.wait();
    });
}

pub fn stop() {
    if let Some(talk) = TALK.lock().unwrap().take() { reap(talk.child); }
}

fn hands_env(app: &AppHandle) -> Vec<(String, String)> {
    let mut env = crate::bridge::env();
    if let Some(host) = crate::tools::sidecar("ondra-cuhost") {
        env.push(("ONDRA_COMPUTER_HOST_BIN".into(), host.display().to_string()));
    }
    if let Some(guard) = crate::tools::guard_dylib(app) {
        env.push(("ONDRA_COMPUTER_HOST_GUARD".into(), guard.display().to_string()));
    }
    env
}

fn forwards(event: &Value) -> bool {
    matches!(event["kind"].as_str(), Some("call" | "confirm" | "turn"))
}

fn start(app: AppHandle, config: Value) -> Result<Value, String> {
    let mut guard = TALK.lock().unwrap();
    if let Some(talk) = guard.as_ref() { return Ok(talk.status.clone()); }
    if crate::phone_call::active() { return Err("busy".into()); }
    let root = lab_call::runtime(&app).ok_or("runtime")?;
    if !["pet_call.py", "pet-ears"].iter().all(|name| root.join(name).is_file()) { return Err("runtime".into()); }
    let mut child = lab_call::launch_with(&app, "pet_call.py", hands_env(&app))?;
    let output = child.stdout.take().ok_or("runtime")?;
    if !child.stdin.as_mut().is_some_and(|input| writeln!(input, "{config}").is_ok()) {
        reap(child);
        return Err("runtime".into());
    }
    let pid = child.id();
    let status = json!({"kind":"call","phase":"starting"});
    let _ = app.emit("pet-call", status.clone());
    *guard = Some(Talk { child, status: status.clone() });
    drop(guard);
    std::thread::spawn(move || {
        let mut failed = false;
        for line in BufReader::new(output).lines().map_while(Result::ok) {
            let Ok(event) = serde_json::from_str::<Value>(&line) else { continue };
            let mut guard = TALK.lock().unwrap();
            let Some(talk) = guard.as_mut().filter(|t| t.child.id() == pid) else { return };
            if event["kind"] == "call" {
                failed = event["phase"] == "failed";
                talk.status = event.clone();
            }
            if forwards(&event) { let _ = app.emit("pet-call", event); }
        }
        let mut guard = TALK.lock().unwrap();
        if guard.as_ref().is_some_and(|t| t.child.id() == pid) {
            if let Some(talk) = guard.take() { reap(talk.child); }
            if !failed { let _ = app.emit("pet-call", offline()); }
        }
    });
    Ok(status)
}

#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
pub fn pet_call(app: AppHandle, action: String, options: Option<LabOptions>, style: Option<String>, memory: Option<String>, name: Option<String>,
                id: Option<String>, approved: Option<bool>, said: Option<String>, question: Option<String>) -> Result<Value, String> {
    let data = match action.as_str() {
        "start" => return start(app, json!({"options":options.ok_or("invalid")?,"style":style.unwrap_or_default(),"memory":memory.unwrap_or_default(),"name":name.unwrap_or_default()})),
        "stop" => {
            stop();
            let _ = app.emit("pet-call", offline());
            return Ok(offline());
        }
        "status" => return Ok(TALK.lock().unwrap().as_ref().map_or_else(offline, |t| t.status.clone())),
        "configure" => json!({"options":options.ok_or("invalid")?,"style":style.unwrap_or_default(),"memory":memory.unwrap_or_default()}),
        "wake" => json!({"wake":approved == Some(true)}),
        "reply" => json!({"id":id.ok_or("invalid")?,"approved":approved == Some(true)}),
        "say" => json!({"said":said.ok_or("invalid")?,"origin":id,"question":question.unwrap_or_default()}),
        _ => return Err("invalid".into()),
    };
    let mut guard = TALK.lock().unwrap();
    let Some(talk) = guard.as_mut() else { return Ok(offline()) };
    writeln!(talk.child.stdin.as_mut().ok_or("closed")?, "{data}").map_err(|_| "closed")?;
    Ok(talk.status.clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_talk_events_reach_the_windows() {
        assert!(forwards(&json!({"kind":"call"})) && forwards(&json!({"kind":"confirm"})) && forwards(&json!({"kind":"turn"})));
        assert!(!forwards(&json!({"kind":"spoken"})) && !forwards(&json!({"kind":"message"})) && !forwards(&json!({})));
    }
}
