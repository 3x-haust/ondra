use serde_json::{json, Value};
use std::time::Duration;
use tauri::AppHandle;

const API: &str = "https://api.telegram.org";
pub const TOKEN_ITEM: &str = "@telegram/bot";
const NO_TOKEN: &str = "텔레그램 봇 토큰이 없어요";

fn token() -> Result<String, String> {
    super::token(TOKEN_ITEM, NO_TOKEN)
}

pub fn method_ok(m: &str) -> bool {
    !m.is_empty() && m.len() <= 40 && m.chars().all(|c| c.is_ascii_alphanumeric()) && !["setWebhook", "logOut", "close"].contains(&m)
}

enum Failed {
    Fatal(String),
    Again(String),
}

async fn call_with(http: &reqwest::Client, token: &str, method: &str, body: &Value) -> Result<Value, Failed> {
    for _ in 0..3 {
        let res = http
            .post(format!("{API}/bot{token}/{method}"))
            .json(body)
            .send()
            .await
            .map_err(|e| Failed::Again(format!("텔레그램에 닿지 못했어요: {}", e.without_url())))?;
        let status = res.status().as_u16();
        let v: Value = res.json().await.unwrap_or(Value::Null);
        if v["ok"].as_bool() == Some(true) {
            return Ok(v["result"].clone());
        }
        if status == 429 {
            let wait = v["parameters"]["retry_after"].as_u64().unwrap_or(1).min(30);
            tokio::time::sleep(Duration::from_secs(wait)).await;
            continue;
        }
        let why = v["description"].as_str().unwrap_or("").to_string();
        return Err(match status {
            401 | 404 => Failed::Fatal("텔레그램 봇 토큰이 맞지 않아요".into()),
            409 => Failed::Fatal("다른 곳에서 이 봇을 받고 있어요. 그쪽을 끄고 다시 켜 주세요".into()),
            _ => Failed::Again(format!("텔레그램이 거절했어요 ({status}): {why}")),
        });
    }
    Err(Failed::Again("텔레그램이 잠시 막았어요. 조금 뒤에 다시 해 주세요".into()))
}

async fn call(method: &str, body: &Value) -> Result<Value, String> {
    let token = crate::secrets::off_main(token).await??;
    let http = super::http(Duration::from_secs(30))?;
    call_with(&http, &token, method, body).await.map_err(|e| match e {
        Failed::Fatal(s) | Failed::Again(s) => s,
    })
}

#[tauri::command]
pub async fn telegram_token_set(token: String) -> Result<(), String> {
    super::token_set(TOKEN_ITEM, token).await
}

#[tauri::command]
pub async fn telegram_token_from_secret(name: String) -> Result<(), String> {
    super::token_from_secret(TOKEN_ITEM, name).await
}

#[tauri::command]
pub async fn telegram_token_has() -> bool {
    super::token_has(TOKEN_ITEM).await
}

#[tauri::command]
pub async fn telegram_api(method: String, body: Option<Value>) -> Result<Value, String> {
    if !method_ok(&method) {
        return Err(format!("텔레그램 메서드가 아니에요: {method}"));
    }
    call(&method, &body.unwrap_or_else(|| json!({}))).await
}

pub fn send_kind(name: &str, mime: &str, size: usize) -> (&'static str, &'static str) {
    let lower = name.to_ascii_lowercase();
    if mime.starts_with("image/") && !lower.ends_with(".gif") && size <= 10 * 1024 * 1024 {
        ("sendPhoto", "photo")
    } else if lower.ends_with(".gif") {
        ("sendAnimation", "animation")
    } else if mime.starts_with("video/") {
        ("sendVideo", "video")
    } else {
        ("sendDocument", "document")
    }
}

#[tauri::command]
pub async fn telegram_send_file(chat: String, path: String, caption: Option<String>, thread: Option<i64>, reply_to: Option<i64>) -> Result<Value, String> {
    let (name, mime, bytes) = crate::discord::load_file(&path).await?;
    let token = crate::secrets::off_main(token).await??;
    let (method, field) = send_kind(&name, &mime, bytes.len());
    let part = reqwest::multipart::Part::bytes(bytes).file_name(name).mime_str(&mime).map_err(|e| e.to_string())?;
    let mut form = reqwest::multipart::Form::new().text("chat_id", chat).part(field, part);
    if let Some(c) = caption.filter(|c| !c.trim().is_empty()) {
        form = form.text("caption", c.chars().take(1024).collect::<String>());
    }
    if let Some(t) = thread {
        form = form.text("message_thread_id", t.to_string());
    }
    if let Some(r) = reply_to {
        form = form.text("reply_parameters", json!({ "message_id": r, "allow_sending_without_reply": true }).to_string());
    }
    send_form(&token, method, form).await
}

pub fn album_ok(fields: &[&str]) -> bool {
    (2..=10).contains(&fields.len()) && (fields.iter().all(|f| *f == "photo" || *f == "video") || fields.iter().all(|f| *f == "document"))
}

#[tauri::command]
pub async fn telegram_send_album(chat: String, paths: Vec<String>, caption: Option<String>, thread: Option<i64>) -> Result<Value, String> {
    let mut loaded = Vec::new();
    for p in &paths {
        loaded.push(crate::discord::load_file(p).await?);
    }
    let fields: Vec<&str> = loaded.iter().map(|(name, mime, bytes)| send_kind(name, mime, bytes.len()).1).collect();
    if !album_ok(&fields) {
        return Err("이 파일들은 한 묶음으로 보낼 수 없어요".into());
    }
    let token = crate::secrets::off_main(token).await??;
    let caption = caption.filter(|c| !c.trim().is_empty()).map(|c| c.chars().take(1024).collect::<String>());
    let media: Vec<Value> = fields
        .iter()
        .enumerate()
        .map(|(i, f)| match (i, &caption) {
            (0, Some(c)) => json!({ "type": f, "media": format!("attach://f{i}"), "caption": c }),
            _ => json!({ "type": f, "media": format!("attach://f{i}") }),
        })
        .collect();
    let mut form = reqwest::multipart::Form::new().text("chat_id", chat).text("media", Value::Array(media).to_string());
    if let Some(t) = thread {
        form = form.text("message_thread_id", t.to_string());
    }
    for (i, (name, mime, bytes)) in loaded.into_iter().enumerate() {
        let part = reqwest::multipart::Part::bytes(bytes).file_name(name).mime_str(&mime).map_err(|e| e.to_string())?;
        form = form.part(format!("f{i}"), part);
    }
    send_form(&token, "sendMediaGroup", form).await
}

async fn send_form(token: &str, method: &str, form: reqwest::multipart::Form) -> Result<Value, String> {
    let res = super::http(Duration::from_secs(120))?
        .post(format!("{API}/bot{token}/{method}"))
        .multipart(form)
        .send()
        .await
        .map_err(|e| format!("텔레그램에 닿지 못했어요: {}", e.without_url()))?;
    let v: Value = res.json().await.unwrap_or(Value::Null);
    if v["ok"].as_bool() == Some(true) {
        return Ok(v["result"].clone());
    }
    Err(format!("텔레그램이 파일을 거절했어요: {}", v["description"].as_str().unwrap_or("")))
}

#[tauri::command]
pub async fn telegram_save_file(app: AppHandle, file: String, name: Option<String>) -> Result<String, String> {
    let got = call("getFile", &json!({ "file_id": file })).await?;
    let path = got["file_path"].as_str().ok_or("텔레그램이 파일을 주지 않았어요 (20MB가 넘으면 못 받아요)")?.to_string();
    if path.contains("..") {
        return Err("이상한 파일 경로예요".into());
    }
    let token = crate::secrets::off_main(token).await??;
    let res = super::http(Duration::from_secs(120))?
        .get(format!("{API}/file/bot{token}/{path}"))
        .send()
        .await
        .map_err(|e| format!("텔레그램에 닿지 못했어요: {}", e.without_url()))?;
    if !res.status().is_success() {
        return Err(format!("{}", res.status()));
    }
    let bytes = res.bytes().await.map_err(|e| e.without_url().to_string())?;
    super::keep_file(&app, "telegram", name.as_deref().unwrap_or(&path), &bytes)
}

#[tauri::command]
pub fn telegram_stop() {
    super::stop("telegram");
}

#[tauri::command]
pub async fn telegram_start(app: AppHandle) -> Result<(), String> {
    let token = crate::secrets::off_main(token).await??;
    let handle = tauri::async_runtime::spawn(async move {
        let tell = move |ev: Value| super::emit(&app, "telegram", ev);
        hold(&tell, &token).await
    });
    super::run("telegram", handle);
    Ok(())
}

async fn hold(tell: &(dyn Fn(Value) + Send + Sync), token: &str) {
    let mut wait = 1u64;
    let mut offset: Option<i64> = None;
    loop {
        let started = std::time::Instant::now();
        match once(tell, token, &mut offset).await {
            Err(Failed::Fatal(why)) => {
                tell(json!({ "kind": "stopped", "why": why }));
                return;
            }
            Err(Failed::Again(why)) => {
                tell(json!({ "kind": "trouble", "why": why }));
                super::backoff(tell, &mut wait, started).await;
            }
            Ok(()) => {}
        }
    }
}

async fn once(tell: &(dyn Fn(Value) + Send + Sync), token: &str, offset: &mut Option<i64>) -> Result<(), Failed> {
    let http = super::http(Duration::from_secs(75)).map_err(Failed::Again)?;
    let me = call_with(&http, token, "getMe", &json!({})).await?;
    call_with(&http, token, "deleteWebhook", &json!({ "drop_pending_updates": false })).await?;
    tell(json!({ "kind": "ready", "id": me["id"], "name": me["first_name"], "username": me["username"], "groups": me["can_read_all_group_messages"] }));
    loop {
        let mut body = json!({ "timeout": 50, "allowed_updates": ["message", "edited_message", "callback_query", "my_chat_member"] });
        if let Some(o) = offset {
            body["offset"] = json!(*o);
        }
        let got = call_with(&http, token, "getUpdates", &body).await?;
        for u in got.as_array().into_iter().flatten() {
            if let Some(id) = u["update_id"].as_i64() {
                *offset = Some(id + 1);
            }
            tell(json!({ "kind": "update", "update": u }));
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn only_plain_bot_methods_go_through() {
        for ok in ["sendMessage", "editMessageText", "getChat", "createForumTopic"] {
            assert!(super::method_ok(ok), "{ok}");
        }
        for bad in ["", "setWebhook", "logOut", "close", "../getMe", "send Message", "file/bot1/x"] {
            assert!(!super::method_ok(bad), "{bad}");
        }
    }

    #[test]
    fn a_picture_goes_as_a_photo_and_the_rest_as_what_it_is() {
        assert_eq!(super::send_kind("a.png", "image/png", 1000).0, "sendPhoto");
        assert_eq!(super::send_kind("a.png", "image/png", 11 * 1024 * 1024).0, "sendDocument");
        assert_eq!(super::send_kind("a.gif", "image/gif", 1000).0, "sendAnimation");
        assert_eq!(super::send_kind("a.mp4", "video/mp4", 1000).0, "sendVideo");
        assert_eq!(super::send_kind("a.pdf", "application/pdf", 1000).0, "sendDocument");
    }

    #[test]
    fn pictures_and_videos_go_as_one_album_and_documents_only_with_documents() {
        assert!(super::album_ok(&["photo", "video", "photo"]));
        assert!(super::album_ok(&["document", "document"]));
        assert!(!super::album_ok(&["photo"]));
        assert!(!super::album_ok(&["photo", "document"]));
        assert!(!super::album_ok(&["photo", "animation"]));
        assert!(!super::album_ok(&["photo"; 11]));
    }
}
