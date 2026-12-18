use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::time::Duration;
use tauri::AppHandle;
use tokio_tungstenite::tungstenite::Message;

const API: &str = "https://slack.com/api";
pub const BOT_ITEM: &str = "@slack/bot";
pub const APP_ITEM: &str = "@slack/app";

fn bot() -> Result<String, String> {
    super::token(BOT_ITEM, "슬랙 봇 토큰(xoxb-)이 없어요")
}

fn app_token() -> Result<String, String> {
    super::token(APP_ITEM, "슬랙 앱 토큰(xapp-)이 없어요")
}

pub fn method_ok(m: &str) -> bool {
    !m.is_empty() && m.len() <= 60 && m.chars().all(|c| c.is_ascii_alphanumeric() || c == '.') && !m.starts_with("admin.") && !m.starts_with("apps.") && !m.starts_with("auth.revoke")
}

pub fn form_of(body: &Value) -> Vec<(String, String)> {
    body.as_object()
        .map(|o| o.iter().filter(|(_, v)| !v.is_null()).map(|(k, v)| (k.clone(), v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string()))).collect())
        .unwrap_or_default()
}

pub fn encoded(pairs: &[(String, String)]) -> String {
    let enc = |s: &str| -> String {
        s.bytes()
            .map(|b| match b {
                b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
                b' ' => "+".into(),
                _ => format!("%{b:02X}"),
            })
            .collect()
    };
    pairs.iter().map(|(k, v)| format!("{}={}", enc(k), enc(v))).collect::<Vec<_>>().join("&")
}

enum Failed {
    Fatal(String),
    Again(String),
}

const FATAL: [&str; 6] = ["invalid_auth", "not_authed", "account_inactive", "token_revoked", "token_expired", "missing_scope"];

async fn call_with(http: &reqwest::Client, token: &str, method: &str, body: &Value) -> Result<Value, Failed> {
    for _ in 0..3 {
        let res = http
            .post(format!("{API}/{method}"))
            .bearer_auth(token)
            .header("content-type", "application/x-www-form-urlencoded")
            .body(encoded(&form_of(body)))
            .send()
            .await
            .map_err(|e| Failed::Again(format!("슬랙에 닿지 못했어요: {}", e.without_url())))?;
        if res.status().as_u16() == 429 {
            let wait = res.headers().get("retry-after").and_then(|v| v.to_str().ok()).and_then(|v| v.parse::<u64>().ok()).unwrap_or(1).min(30);
            tokio::time::sleep(Duration::from_secs(wait)).await;
            continue;
        }
        let v: Value = res.json().await.unwrap_or(Value::Null);
        if v["ok"].as_bool() == Some(true) {
            return Ok(v);
        }
        let why = v["error"].as_str().unwrap_or("unknown").to_string();
        let need = v["needed"].as_str().map(|n| format!(" (필요한 권한: {n})")).unwrap_or_default();
        return Err(if FATAL.contains(&why.as_str()) { Failed::Fatal(format!("슬랙 토큰이 맞지 않거나 권한이 모자라요: {why}{need}")) } else { Failed::Again(format!("슬랙이 거절했어요: {why}{need}")) });
    }
    Err(Failed::Again("슬랙이 잠시 막았어요. 조금 뒤에 다시 해 주세요".into()))
}

fn said(e: Failed) -> String {
    match e {
        Failed::Fatal(s) | Failed::Again(s) => s,
    }
}

async fn call(method: &str, body: &Value) -> Result<Value, String> {
    let token = crate::secrets::off_main(bot).await??;
    let http = super::http(Duration::from_secs(30))?;
    call_with(&http, &token, method, body).await.map_err(said)
}

#[tauri::command]
pub async fn slack_token_set(which: String, token: String) -> Result<(), String> {
    let t = token.trim().to_string();
    match which.as_str() {
        "bot" if t.is_empty() || t.starts_with("xoxb-") => super::token_set(BOT_ITEM, t).await,
        "app" if t.is_empty() || t.starts_with("xapp-") => super::token_set(APP_ITEM, t).await,
        "bot" => Err("봇 토큰은 xoxb-로 시작해요".into()),
        "app" => Err("앱 토큰은 xapp-로 시작해요".into()),
        _ => Err("bot이나 app이에요".into()),
    }
}

#[tauri::command]
pub async fn slack_token_from_secret(which: String, name: String) -> Result<(), String> {
    super::token_from_secret(if which == "app" { APP_ITEM } else { BOT_ITEM }, name).await
}

#[tauri::command]
pub async fn slack_token_has() -> Value {
    json!({ "bot": super::token_has(BOT_ITEM).await, "app": super::token_has(APP_ITEM).await })
}

#[tauri::command]
pub async fn slack_api(method: String, body: Option<Value>) -> Result<Value, String> {
    if !method_ok(&method) {
        return Err(format!("슬랙 메서드가 아니에요: {method}"));
    }
    call(&method, &body.unwrap_or_else(|| json!({}))).await
}

#[tauri::command]
pub async fn slack_send_file(channel: String, path: String, text: Option<String>, thread: Option<String>) -> Result<Value, String> {
    let crate::discord::Upload { name, size, file, .. } = crate::discord::load_file(&path).await?;
    let token = crate::secrets::off_main(bot).await??;
    let http = super::http(Duration::from_secs(120))?;
    let slot = call_with(&http, &token, "files.getUploadURLExternal", &json!({ "filename": name, "length": size })).await.map_err(said)?;
    let (Some(url), Some(id)) = (slot["upload_url"].as_str(), slot["file_id"].as_str()) else { return Err("슬랙이 올릴 곳을 주지 않았어요".into()) };
    let up = http.post(url).header(reqwest::header::CONTENT_LENGTH, size).body(file).send().await.map_err(|e| format!("슬랙에 올리지 못했어요: {}", e.without_url()))?;
    if !up.status().is_success() {
        return Err(format!("슬랙에 올리지 못했어요 ({})", up.status()));
    }
    let mut done = json!({ "files": [{ "id": id, "title": name }], "channel_id": channel });
    if let Some(t) = text.filter(|t| !t.trim().is_empty()) {
        done["initial_comment"] = json!(t);
    }
    if let Some(ts) = thread {
        done["thread_ts"] = json!(ts);
    }
    call_with(&http, &token, "files.completeUploadExternal", &done).await.map_err(said)
}

pub fn file_host_ok(url: &str) -> bool {
    url.strip_prefix("https://").and_then(|r| r.split('/').next()).is_some_and(|h| h == "files.slack.com")
}

#[tauri::command]
pub async fn slack_save_file(app: AppHandle, url: String, name: Option<String>) -> Result<String, String> {
    if !file_host_ok(&url) {
        return Err("슬랙 파일 링크가 아니에요".into());
    }
    let token = crate::secrets::off_main(bot).await??;
    let res = super::http(Duration::from_secs(120))?.get(&url).bearer_auth(token).send().await.map_err(|e| e.without_url().to_string())?;
    if !res.status().is_success() {
        return Err(format!("{}", res.status()));
    }
    if res.content_length().unwrap_or(0) > super::MAX_FILE as u64 {
        return Err("파일이 너무 커요".into());
    }
    let bytes = res.bytes().await.map_err(|e| e.without_url().to_string())?;
    super::keep_file(&app, "slack", name.as_deref().unwrap_or(&url), &bytes)
}

#[tauri::command]
pub fn slack_stop() {
    super::stop("slack");
}

#[tauri::command]
pub async fn slack_start(app: AppHandle) -> Result<(), String> {
    let bot = crate::secrets::off_main(bot).await??;
    let app_tok = crate::secrets::off_main(app_token).await??;
    let handle = tauri::async_runtime::spawn(async move {
        let tell = move |ev: Value| super::emit(&app, "slack", ev);
        hold(&tell, &bot, &app_tok).await
    });
    super::run("slack", handle);
    Ok(())
}

async fn hold(tell: &(dyn Fn(Value) + Send + Sync), bot: &str, app: &str) {
    let mut wait = 1u64;
    loop {
        let started = std::time::Instant::now();
        match once(tell, bot, app).await {
            Err(Failed::Fatal(why)) => {
                tell(json!({ "kind": "stopped", "why": why }));
                return;
            }
            Err(Failed::Again(why)) => tell(json!({ "kind": "trouble", "why": why })),
            Ok(()) => {}
        }
        super::backoff(tell, &mut wait, started).await;
    }
}

async fn once(tell: &(dyn Fn(Value) + Send + Sync), bot: &str, app: &str) -> Result<(), Failed> {
    let http = super::http(Duration::from_secs(30)).map_err(Failed::Again)?;
    let me = call_with(&http, bot, "auth.test", &json!({})).await?;
    let open = call_with(&http, app, "apps.connections.open", &json!({})).await?;
    let url = open["url"].as_str().ok_or_else(|| Failed::Again("슬랙이 연결 주소를 주지 않았어요".into()))?.to_string();
    let Ok(Ok((ws, _))) = tokio::time::timeout(Duration::from_secs(20), tokio_tungstenite::connect_async(url.as_str())).await else {
        return Err(Failed::Again("슬랙에 연결하지 못했어요".into()));
    };
    let (mut tx, mut rx) = ws.split();
    let mut ping = tokio::time::interval(Duration::from_secs(30));
    ping.tick().await;
    let mut said_ready = false;
    loop {
        tokio::select! {
            _ = ping.tick() => {
                if tx.send(Message::Ping(Vec::new().into())).await.is_err() {
                    return Ok(());
                }
            }
            msg = tokio::time::timeout(Duration::from_secs(120), rx.next()) => {
                let text = match msg {
                    Ok(Some(Ok(Message::Text(t)))) => t.to_string(),
                    Ok(Some(Ok(Message::Ping(p)))) => {
                        let _ = tx.send(Message::Pong(p)).await;
                        continue;
                    }
                    Ok(Some(Ok(Message::Close(_)))) | Ok(None) | Err(_) => return Ok(()),
                    Ok(Some(Ok(_))) => continue,
                    Ok(Some(Err(_))) => return Ok(()),
                };
                let v: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
                if let Some(id) = v["envelope_id"].as_str() {
                    if tx.send(Message::Text(json!({ "envelope_id": id }).to_string().into())).await.is_err() {
                        return Ok(());
                    }
                }
                match v["type"].as_str() {
                    Some("hello") if !said_ready => {
                        said_ready = true;
                        tell(json!({ "kind": "ready", "id": me["user_id"], "bot": me["bot_id"], "name": me["user"], "team": me["team"], "team_id": me["team_id"] }));
                    }
                    Some("disconnect") => return Ok(()),
                    Some(kind @ ("events_api" | "interactive" | "slash_commands")) => tell(json!({ "kind": "event", "type": kind, "payload": v["payload"] })),
                    _ => {}
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn only_slack_web_methods_go_through() {
        for ok in ["chat.postMessage", "conversations.history", "reactions.add", "views.open"] {
            assert!(super::method_ok(ok), "{ok}");
        }
        for bad in ["", "admin.users.remove", "apps.connections.open", "auth.revoke", "chat/postMessage", "../x", "chat postMessage"] {
            assert!(!super::method_ok(bad), "{bad}");
        }
    }

    #[test]
    fn a_body_goes_as_a_form_with_objects_as_json() {
        let f = super::form_of(&serde_json::json!({ "channel": "C1", "blocks": [{ "type": "section" }], "skip": null, "n": 5 }));
        assert!(f.contains(&("channel".into(), "C1".into())));
        assert!(f.contains(&("blocks".into(), "[{\"type\":\"section\"}]".into())));
        assert!(f.contains(&("n".into(), "5".into())));
        assert!(!f.iter().any(|(k, _)| k == "skip"));
    }

    #[test]
    fn a_form_is_encoded_safely() {
        assert_eq!(super::encoded(&[("text".into(), "a b&c=d/한".into())]), "text=a+b%26c%3Dd%2F%ED%95%9C");
    }

    #[test]
    fn files_come_only_from_slack() {
        assert!(super::file_host_ok("https://files.slack.com/files-pri/T1-F1/a.png"));
        assert!(!super::file_host_ok("https://files.slack.com.evil.example/a.png"));
        assert!(!super::file_host_ok("http://files.slack.com/a.png"));
    }
}
