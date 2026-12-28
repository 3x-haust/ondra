pub mod clip;
pub mod imessage;
pub mod slack;
pub mod telegram;

use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

static RUNS: Mutex<Option<HashMap<&'static str, tauri::async_runtime::JoinHandle<()>>>> = Mutex::new(None);

pub fn emit(app: &AppHandle, via: &str, mut ev: Value) {
    ev["via"] = json!(via);
    let _ = app.emit("messenger", ev);
}

pub fn http(timeout: Duration) -> Result<reqwest::Client, String> {
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    reqwest::Client::builder()
        .user_agent(concat!("Ondra/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(10))
        .timeout(timeout)
        .build()
        .map_err(|e| e.to_string())
}

pub fn token(item: &str, missing: &str) -> Result<String, String> {
    crate::secrets::vault_get(item).filter(|t| !t.trim().is_empty()).ok_or_else(|| missing.to_string())
}

pub async fn token_set(item: &'static str, token: String) -> Result<(), String> {
    crate::secrets::off_main(move || {
        let t = token.trim();
        if t.is_empty() {
            return crate::secrets::vault_delete(item);
        }
        crate::secrets::vault_set(item, t)
    })
    .await?
}

pub async fn token_from_secret(item: &'static str, name: String) -> Result<(), String> {
    crate::secrets::off_main(move || {
        let v = crate::secrets::saved_value(name.trim()).filter(|v| !v.trim().is_empty()).ok_or_else(|| format!("시크릿 {}이(가) 없어요", name.trim()))?;
        crate::secrets::vault_set(item, v.trim())
    })
    .await?
}

pub async fn token_has(item: &'static str) -> bool {
    crate::secrets::off_main(move || crate::secrets::vault_get(item).is_some_and(|t| !t.trim().is_empty())).await.unwrap_or(false)
}

pub fn run(name: &'static str, handle: tauri::async_runtime::JoinHandle<()>) {
    let mut runs = RUNS.lock().unwrap();
    if let Some(old) = runs.get_or_insert_with(HashMap::new).insert(name, handle) {
        old.abort();
    }
}

pub fn stop(name: &str) {
    if let Some(h) = RUNS.lock().unwrap().as_mut().and_then(|r| r.remove(name)) {
        h.abort();
    }
}

pub fn safe_name(raw: &str) -> String {
    let last = raw.split('?').next().unwrap_or("").rsplit('/').next().unwrap_or("");
    let name: String = last.chars().map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') { c } else { '_' }).take(80).collect();
    if name.trim_matches(|c| c == '.' || c == '_').is_empty() { "file".into() } else { name }
}

pub const MAX_FILE: usize = 30 * 1024 * 1024;

pub fn keep_file(app: &AppHandle, via: &str, name: &str, bytes: &[u8]) -> Result<String, String> {
    if bytes.len() > MAX_FILE {
        return Err("파일이 너무 커요".into());
    }
    let dir = crate::engine::data_dir(app).join("attachments").join(via);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let path = dir.join(format!("{stamp}-{}", safe_name(name)));
    std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

pub async fn backoff(tell: &(dyn Fn(Value) + Send + Sync), wait: &mut u64, started: std::time::Instant) {
    if started.elapsed() > Duration::from_secs(60) {
        *wait = 1;
    }
    tell(json!({ "kind": "reconnecting", "in": *wait }));
    tokio::time::sleep(Duration::from_secs(*wait)).await;
    *wait = (*wait * 2).min(60);
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_kept_file_keeps_a_plain_name() {
        assert_eq!(super::safe_name("photos/file_12.jpg?x=1"), "file_12.jpg");
        assert_eq!(super::safe_name("https://files.slack.com/files-pri/T1-F1/a b.png"), "a_b.png");
        assert_eq!(super::safe_name("../.."), "file");
    }
}
