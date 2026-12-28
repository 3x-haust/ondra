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

pub fn safe_again(method: &str, never_left: bool) -> bool {
    never_left || !["send", "create", "copy", "forward"].iter().any(|p| method.starts_with(p))
}

async fn pause(tries: u64) {
    tokio::time::sleep(Duration::from_millis(700 * (tries + 1))).await;
}

async fn call_with(http: &reqwest::Client, token: &str, method: &str, body: &Value) -> Result<Value, Failed> {
    for tries in 0..4u64 {
        let res = match http.post(format!("{API}/bot{token}/{method}")).json(body).send().await {
            Ok(res) => res,
            Err(e) if tries < 3 && safe_again(method, e.is_connect()) => {
                pause(tries).await;
                continue;
            }
            Err(e) => return Err(Failed::Again(format!("텔레그램에 닿지 못했어요: {}", e.without_url()))),
        };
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
            400 if why.contains("file is too big") => Failed::Again("텔레그램 봇은 20MB가 넘는 파일을 받을 수 없어요".into()),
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

pub fn send_kind(name: &str, mime: &str, size: u64) -> (&'static str, &'static str) {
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

const MOST: u64 = 50 * 1024 * 1024;

async fn ready(path: &str) -> Result<crate::discord::Upload, String> {
    let upload = crate::discord::load_file(path).await?;
    fits(&upload.name, upload.size)?;
    Ok(upload)
}

pub fn fits(name: &str, size: u64) -> Result<(), String> {
    if size > MOST {
        return Err(format!("텔레그램 봇은 50MB까지만 올릴 수 있어요 ({name}, {}MB)", size.div_ceil(1024 * 1024)));
    }
    Ok(())
}

fn shaped(mut form: reqwest::multipart::Form, clip: &super::clip::Clip) -> Result<reqwest::multipart::Form, String> {
    form = form.text("supports_streaming", "true");
    if let Some(s) = clip.shape {
        form = form.text("width", s.width.to_string()).text("height", s.height.to_string()).text("duration", s.seconds.to_string());
    }
    if let Some(c) = &clip.cover {
        form = form.text("thumbnail", "attach://still").part("still", cover_part(c)?);
    }
    Ok(form)
}

fn cover_part(jpeg: &[u8]) -> Result<reqwest::multipart::Part, String> {
    reqwest::multipart::Part::bytes(jpeg.to_vec()).file_name("cover.jpg").mime_str("image/jpeg").map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn telegram_send_file(chat: String, path: String, caption: Option<String>, entities: Option<Value>, thread: Option<i64>, reply_to: Option<i64>) -> Result<Value, String> {
    let token = crate::secrets::off_main(token).await??;
    let caption = caption_of(caption);
    let mut clip: Option<super::clip::Clip> = None;
    let mut plain = false;
    let mut tries = 0u64;
    loop {
        let upload = ready(&path).await?;
        let (method, field) = if plain { ("sendDocument", "document") } else { send_kind(&upload.name, upload.mime, upload.size) };
        if field == "video" && clip.is_none() {
            clip = Some(super::clip::read(&upload.path).await);
        }
        let mut form = reqwest::multipart::Form::new().text("chat_id", chat.clone()).part(field, upload.part()?);
        if let (true, Some(c)) = (field == "video", &clip) {
            form = shaped(form, c)?;
        }
        if let Some(c) = &caption {
            form = form.text("caption", c.clone());
            if let Some(e) = &entities {
                form = form.text("caption_entities", e.to_string());
            }
        }
        form = placed(form, thread, reply_to);
        match send_form(&token, method, form).await {
            Ok(v) => return Ok(v),
            Err(Refused::Later(wait)) if tries < 3 => {
                tries += 1;
                tokio::time::sleep(wait).await;
            }
            Err(Refused::AsFile(_)) if field != "document" => plain = true,
            Err(e) => return Err(e.words()),
        }
    }
}

fn caption_of(caption: Option<String>) -> Option<String> {
    caption.filter(|c| !c.trim().is_empty()).map(|c| c.chars().take(1024).collect())
}

fn placed(mut form: reqwest::multipart::Form, thread: Option<i64>, reply_to: Option<i64>) -> reqwest::multipart::Form {
    if let Some(t) = thread {
        form = form.text("message_thread_id", t.to_string());
    }
    if let Some(r) = reply_to {
        form = form.text("reply_parameters", json!({ "message_id": r, "allow_sending_without_reply": true }).to_string());
    }
    form
}

pub fn album_ok(fields: &[&str]) -> bool {
    (2..=10).contains(&fields.len()) && (fields.iter().all(|f| *f == "photo" || *f == "video") || fields.iter().all(|f| *f == "document"))
}

#[tauri::command]
pub async fn telegram_send_album(chat: String, paths: Vec<String>, caption: Option<String>, entities: Option<Value>, thread: Option<i64>, reply_to: Option<i64>) -> Result<Value, String> {
    let token = crate::secrets::off_main(token).await??;
    let caption = caption_of(caption);
    let mut clips: Vec<super::clip::Clip> = Vec::new();
    let mut tries = 0u64;
    loop {
        let form = album(&chat, &paths, &mut clips, &caption, &entities, thread, reply_to).await?;
        match send_form(&token, "sendMediaGroup", form).await {
            Ok(v) => return Ok(v),
            Err(Refused::Later(wait)) if tries < 3 => {
                tries += 1;
                tokio::time::sleep(wait).await;
            }
            Err(e) => return Err(e.words()),
        }
    }
}

async fn album(chat: &str, paths: &[String], clips: &mut Vec<super::clip::Clip>, caption: &Option<String>, entities: &Option<Value>, thread: Option<i64>, reply_to: Option<i64>) -> Result<reqwest::multipart::Form, String> {
    let mut loaded = Vec::new();
    for p in paths {
        loaded.push(ready(p).await?);
    }
    let fields: Vec<&str> = loaded.iter().map(|upload| send_kind(&upload.name, upload.mime, upload.size).1).collect();
    if !album_ok(&fields) || loaded.iter().map(|u| u.size).sum::<u64>() > MOST {
        return Err("이 파일들은 한 묶음으로 보낼 수 없어요".into());
    }
    for (f, upload) in fields.iter().zip(&loaded).skip(clips.len()) {
        clips.push(if *f == "video" { super::clip::read(&upload.path).await } else { Default::default() });
    }
    let media: Vec<Value> = fields.iter().zip(clips.iter()).enumerate().map(|(i, (f, clip))| media_item(i, f, clip, caption, entities)).collect();
    let mut form = placed(reqwest::multipart::Form::new().text("chat_id", chat.to_string()).text("media", Value::Array(media).to_string()), thread, reply_to);
    for (i, upload) in loaded.into_iter().enumerate() {
        form = form.part(format!("f{i}"), upload.part()?);
        if let Some(c) = &clips[i].cover {
            form = form.part(format!("c{i}"), cover_part(c)?);
        }
    }
    Ok(form)
}

pub fn media_item(i: usize, field: &str, clip: &super::clip::Clip, caption: &Option<String>, entities: &Option<Value>) -> Value {
    let mut item = json!({ "type": field, "media": format!("attach://f{i}") });
    if field == "video" {
        item["supports_streaming"] = json!(true);
        if let Some(s) = clip.shape {
            item["width"] = json!(s.width);
            item["height"] = json!(s.height);
            item["duration"] = json!(s.seconds);
        }
        if clip.cover.is_some() {
            item["thumbnail"] = json!(format!("attach://c{i}"));
        }
    }
    if let (0, Some(c)) = (i, caption) {
        item["caption"] = json!(c);
        if let Some(e) = entities {
            item["caption_entities"] = e.clone();
        }
    }
    item
}

pub enum Refused {
    Later(Duration),
    AsFile(String),
    No(String),
}

impl Refused {
    fn words(self) -> String {
        match self {
            Refused::Later(_) => "텔레그램에 닿지 못했거나 잠시 막혔어요. 조금 뒤에 다시 해 주세요".into(),
            Refused::AsFile(s) | Refused::No(s) => s,
        }
    }
}

pub fn refused(status: u16, body: &Value) -> Refused {
    if status == 413 {
        return Refused::No("텔레그램이 첨부 용량을 초과했다고 응답했어요 (413)".into());
    }
    if status == 429 {
        return Refused::Later(Duration::from_secs(body["parameters"]["retry_after"].as_u64().unwrap_or(1).min(30)));
    }
    let why = body["description"].as_str().unwrap_or("");
    let said = format!("텔레그램이 파일을 거절했어요: {why}");
    let elsewhere = ["chat not found", "thread not found", "TOPIC_", "kicked", "blocked", "upgraded to a supergroup"].iter().any(|w| why.contains(w));
    if status == 400 && !elsewhere {
        return Refused::AsFile(said);
    }
    Refused::No(said)
}

async fn send_form(token: &str, method: &str, form: reqwest::multipart::Form) -> Result<Value, Refused> {
    let res = super::http(Duration::from_secs(300)).map_err(Refused::No)?
        .post(format!("{API}/bot{token}/{method}"))
        .multipart(form)
        .send()
        .await
        .map_err(|e| if e.is_connect() { Refused::Later(Duration::from_secs(1)) } else { Refused::No(format!("텔레그램에 닿지 못했어요: {}", e.without_url())) })?;
    let status = res.status().as_u16();
    let v: Value = res.json().await.unwrap_or(Value::Null);
    if v["ok"].as_bool() == Some(true) {
        return Ok(v["result"].clone());
    }
    Err(refused(status, &v))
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
    fn a_message_is_sent_again_only_when_it_surely_never_left() {
        assert!(super::safe_again("sendMessage", true));
        assert!(!super::safe_again("sendMessage", false));
        assert!(!super::safe_again("createForumTopic", false));
        assert!(super::safe_again("editMessageText", false));
        assert!(super::safe_again("getUpdates", false));
    }

    #[test]
    fn a_refused_picture_can_go_as_a_file_and_a_busy_answer_waits() {
        use super::{refused, Refused};
        use serde_json::json;
        assert!(matches!(refused(400, &json!({ "description": "Bad Request: PHOTO_INVALID_DIMENSIONS" })), Refused::AsFile(_)));
        assert!(matches!(refused(400, &json!({ "description": "Bad Request: not enough rights to send videos to the chat" })), Refused::AsFile(_)));
        assert!(matches!(refused(400, &json!({ "description": "Bad Request: chat not found" })), Refused::No(_)));
        assert!(matches!(refused(403, &json!({ "description": "Forbidden: bot was kicked" })), Refused::No(_)));
        assert!(matches!(refused(429, &json!({ "parameters": { "retry_after": 7 } })), Refused::Later(d) if d.as_secs() == 7));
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
    fn a_file_past_the_bot_limit_is_refused_before_it_goes_up() {
        assert!(super::fits("a.mp4", 50 * 1024 * 1024).is_ok());
        assert_eq!(super::fits("a.mp4", 77 * 1024 * 1024).unwrap_err(), "텔레그램 봇은 50MB까지만 올릴 수 있어요 (a.mp4, 77MB)");
    }

    #[test]
    fn a_video_in_an_album_tells_its_shape_and_the_words_go_on_the_first() {
        use super::super::clip::{Clip, Shape};
        use serde_json::json;
        let clip = Clip { shape: Some(Shape { width: 1080, height: 1920, seconds: 17 }), cover: Some(vec![1]) };
        let words = Some("완성".to_string());
        let marks = Some(json!([{ "type": "bold", "offset": 0, "length": 2 }]));
        assert_eq!(
            super::media_item(0, "video", &clip, &words, &marks),
            json!({ "type": "video", "media": "attach://f0", "supports_streaming": true, "width": 1080, "height": 1920, "duration": 17, "thumbnail": "attach://c0", "caption": "완성", "caption_entities": [{ "type": "bold", "offset": 0, "length": 2 }] })
        );
        assert_eq!(super::media_item(1, "photo", &Clip::default(), &words, &marks), json!({ "type": "photo", "media": "attach://f1" }));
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
