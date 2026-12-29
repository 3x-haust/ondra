use crate::providers::{key_account, provider_entry, secret_delete, secret_exists, secret_get, secret_set, SERVICE};
use crate::store::{chrono_ms, Limit};
use serde::Serialize;
use serde_json::{json, Value};
use std::time::Duration;
use tauri::AppHandle;

const CODEX: &str = "https://chatgpt.com/backend-api/wham/usage";
const CLAUDE: &str = "https://api.anthropic.com/api/oauth/usage";

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HubAccount {
    id: String,
    name: String,
    service: &'static str,
    limits: Vec<Limit>,
    #[serde(skip_serializing_if = "Option::is_none")]
    fail: Option<String>,
}

pub fn hub_account(account_id: &str, provider: &str) -> String {
    format!("{}/hub", key_account(account_id, provider))
}

fn root(url: &str) -> &str {
    let u = url.trim().trim_end_matches('/');
    let u = u.strip_suffix("/management.html").unwrap_or(u);
    u.strip_suffix("/v1").unwrap_or(u).trim_end_matches('/')
}

fn client() -> Result<reqwest::Client, String> {
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    reqwest::Client::builder()
        .user_agent(concat!("Ondra/", env!("CARGO_PKG_VERSION")))
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|_| "http".to_string())
}

async fn manage(http: &reqwest::Client, base: &str, key: &str, path: &str, body: Option<Value>) -> Result<Value, String> {
    let url = format!("{}/v0/management/{path}", root(base));
    let req = match body {
        Some(b) => http.post(url).json(&b),
        None => http.get(url),
    };
    let r = req.bearer_auth(key).send().await.map_err(|e| if e.is_timeout() { "timeout" } else { "unreachable" }.to_string())?;
    match r.status().as_u16() {
        200..=299 => r.json().await.map_err(|_| "badResponse".to_string()),
        401 | 403 => Err("auth".into()),
        404 => Err("notFound".into()),
        s => Err(s.to_string()),
    }
}

fn codex_limits(j: &Value, now: u64) -> Vec<Limit> {
    ["primary_window", "secondary_window"]
        .iter()
        .filter_map(|k| {
            let w = &j["rate_limit"][*k];
            Some(Limit {
                provider: "openai-codex".into(),
                window: w["limit_window_seconds"].as_u64().unwrap_or(0) / 60,
                used: w["used_percent"].as_f64()?,
                resets_at: w["reset_at"].as_u64().map(|s| s * 1000).or_else(|| w["reset_after_seconds"].as_u64().map(|s| now + s * 1000)),
                credits: None,
            })
        })
        .collect()
}

fn claude_limits(j: &Value) -> Vec<Limit> {
    [("five_hour", 300u64), ("seven_day", 10080u64)]
        .iter()
        .filter_map(|(k, window)| {
            let w = &j[*k];
            Some(Limit { provider: "anthropic".into(), window: *window, used: w["utilization"].as_f64()?, resets_at: w["resets_at"].as_str().and_then(chrono_ms), credits: None })
        })
        .collect()
}

async fn read_one(http: &reqwest::Client, base: &str, key: &str, f: &Value, now: u64) -> Option<HubAccount> {
    let service = match f["provider"].as_str()? {
        "codex" => "ChatGPT",
        "claude" => "Claude",
        _ => return None,
    };
    if f["disabled"].as_bool() == Some(true) {
        return None;
    }
    let id = f["id"].as_str()?.to_string();
    let mut header = json!({ "Authorization": "Bearer $TOKEN$" });
    let url = if service == "Claude" {
        header["anthropic-beta"] = json!("oauth-2025-04-20");
        CLAUDE
    } else {
        if let Some(a) = f.pointer("/id_token/chatgpt_account_id").and_then(Value::as_str) {
            header["Chatgpt-Account-Id"] = json!(a);
        }
        CODEX
    };
    let name = f["email"].as_str().filter(|e| !e.is_empty()).unwrap_or(&id).to_string();
    let got = manage(http, base, key, "api-call", Some(json!({ "auth_index": f["auth_index"], "method": "GET", "url": url, "header": header }))).await;
    let read = got.and_then(|r| match r["status_code"].as_u64().unwrap_or(0) {
        200..=299 => serde_json::from_str::<Value>(r["body"].as_str().unwrap_or_default()).map_err(|_| "badResponse".to_string()),
        s => Err(s.to_string()),
    });
    Some(match read {
        Ok(j) => HubAccount { id, name, service, limits: if service == "Claude" { claude_limits(&j) } else { codex_limits(&j, now) }, fail: None },
        Err(e) => HubAccount { id, name, service, limits: vec![], fail: Some(e) },
    })
}

async fn read_all(base: &str, key: &str, now: u64) -> Result<Vec<HubAccount>, String> {
    let http = client()?;
    let list = manage(&http, base, key, "auth-files", None).await?;
    let files = list["files"].as_array().cloned().ok_or("badResponse")?;
    let mut out = Vec::new();
    for some in files.chunks(8) {
        let jobs = some.iter().map(|f| read_one(&http, base, key, f, now));
        out.extend(futures_util::future::join_all(jobs).await.into_iter().flatten());
    }
    Ok(out)
}

#[tauri::command(async)]
pub fn hub_key_save(app: AppHandle, account_id: String, provider: String, key: String) -> Result<(), String> {
    crate::store::account_dir(&app, &account_id).ok_or("bad account")?;
    let acct = hub_account(&account_id, &provider);
    if key.trim().is_empty() {
        if secret_exists(SERVICE, &acct) {
            secret_delete(SERVICE, &acct);
        }
        return Ok(());
    }
    secret_set(SERVICE, &acct, key.trim())
}

#[tauri::command]
pub async fn hub_limits(app: AppHandle, account_id: String, provider: String) -> Result<Vec<HubAccount>, String> {
    let dir = crate::store::account_dir(&app, &account_id).ok_or("bad account")?;
    let text = std::fs::read_to_string(dir.join("models.json")).ok();
    let base = provider_entry(text.as_deref(), &provider).and_then(|e| e["baseUrl"].as_str().map(str::to_string)).ok_or("no hub")?;
    let acct = hub_account(&account_id, &provider);
    let key = tauri::async_runtime::spawn_blocking(move || secret_get(SERVICE, &acct)).await.ok().flatten().ok_or("no key")?;
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
    read_all(&base, &key, now).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Read, Write};

    fn hub(n: usize) -> (String, std::sync::mpsc::Receiver<(String, String, String)>) {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            for s in l.incoming().take(n) {
                let mut s = s.unwrap();
                let mut r = BufReader::new(s.try_clone().unwrap());
                let (mut line, mut len, mut auth) = (String::new(), 0usize, String::new());
                r.read_line(&mut line).unwrap();
                loop {
                    let mut h = String::new();
                    r.read_line(&mut h).unwrap();
                    let h = h.trim_end();
                    if h.is_empty() {
                        break;
                    }
                    let low = h.to_lowercase();
                    if let Some(v) = low.strip_prefix("content-length:") {
                        len = v.trim().parse().unwrap();
                    }
                    if low.starts_with("authorization:") {
                        auth = h.to_string();
                    }
                }
                let mut body = vec![0; len];
                r.read_exact(&mut body).unwrap();
                let body = String::from_utf8(body).unwrap();
                let path = line.split_whitespace().nth(1).unwrap().to_string();
                let (code, reply) = if !auth.ends_with(" manage-1") {
                    (401, json!({ "error": "no" }))
                } else if path.ends_with("/auth-files") {
                    (200, json!({ "files": [
                        { "id": "a.json", "auth_index": "1", "provider": "codex", "email": "a@example.com", "id_token": { "chatgpt_account_id": "acc-a" } },
                        { "id": "b.json", "auth_index": "2", "provider": "claude", "email": "b@example.com" },
                        { "id": "c.json", "auth_index": "3", "provider": "claude" },
                        { "id": "d.json", "auth_index": "4", "provider": "claude", "disabled": true },
                        { "id": "e.json", "auth_index": "5", "provider": "gemini" }
                    ] }))
                } else {
                    let v: Value = serde_json::from_str(&body).unwrap();
                    match v["auth_index"].as_str().unwrap() {
                        "1" => (200, json!({ "status_code": 200, "body": json!({ "rate_limit": { "primary_window": { "used_percent": 12, "limit_window_seconds": 18000, "reset_after_seconds": 60 }, "secondary_window": { "used_percent": 40, "limit_window_seconds": 604800, "reset_at": 2000 } } }).to_string() })),
                        "2" => (200, json!({ "status_code": 200, "body": json!({ "five_hour": { "utilization": 30.0, "resets_at": "1970-01-01T00:00:10Z" }, "seven_day": null }).to_string() })),
                        _ => (200, json!({ "status_code": 429, "body": "secret words" })),
                    }
                };
                let _ = tx.send((path, body, auth));
                let reply = reply.to_string();
                let _ = write!(s, "HTTP/1.1 {code} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}", reply.len());
            }
        });
        (format!("http://127.0.0.1:{port}"), rx)
    }

    #[test]
    fn reads_every_account_behind_the_hub() {
        let (base, seen) = hub(4);
        let got = tauri::async_runtime::block_on(read_all(&format!("{base}/management.html"), "manage-1", 1_000)).unwrap();
        assert_eq!(got.iter().map(|a| (a.name.as_str(), a.service)).collect::<Vec<_>>(), vec![("a@example.com", "ChatGPT"), ("b@example.com", "Claude"), ("c.json", "Claude")]);
        assert_eq!(got[0].limits.iter().map(|l| (l.window, l.used, l.resets_at)).collect::<Vec<_>>(), vec![(300, 12.0, Some(61_000)), (10080, 40.0, Some(2_000_000))]);
        assert_eq!(got[1].limits.iter().map(|l| (l.window, l.used, l.resets_at)).collect::<Vec<_>>(), vec![(300, 30.0, Some(10_000))]);
        assert_eq!((got[2].limits.len(), got[2].fail.as_deref()), (0, Some("429")));
        assert_eq!(seen.recv().unwrap().0, "/v0/management/auth-files");
        for (path, body, _) in seen.iter().take(3) {
            assert_eq!(path, "/v0/management/api-call");
            assert!(body.contains("Bearer $TOKEN$") && !body.contains("manage-1"));
        }
    }

    #[test]
    fn says_why_a_hub_cannot_be_read() {
        let (base, _seen) = hub(1);
        assert_eq!(tauri::async_runtime::block_on(read_all(&base, "wrong", 0)).unwrap_err(), "auth");
        assert_eq!(root(" http://h:8317/v1/ "), "http://h:8317");
        assert_eq!(root("http://h:8317/management.html"), "http://h:8317");
    }
}
