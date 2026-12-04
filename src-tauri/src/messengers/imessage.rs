use serde_json::{json, Value};
use tauri::AppHandle;

pub const APPLE_EPOCH: i64 = 978_307_200;

pub fn text_of(body_hex: &str) -> Option<String> {
    let bytes: Vec<u8> = (0..body_hex.len() / 2).filter_map(|i| u8::from_str_radix(body_hex.get(i * 2..i * 2 + 2)?, 16).ok()).collect();
    let at = bytes.windows(8).position(|w| w == b"NSString")? + 8;
    let rest = bytes.get(at..)?;
    let plus = rest.iter().take(8).position(|&b| b == 0x2b)? + 1;
    let rest = rest.get(plus..)?;
    let (len, from) = match *rest.first()? {
        0x81 => (u16::from_le_bytes([*rest.get(1)?, *rest.get(2)?]) as usize, 3),
        0x82 => (u32::from_le_bytes([*rest.get(1)?, *rest.get(2)?, *rest.get(3)?, 0]) as usize, 4),
        0x83 => (u32::from_le_bytes([*rest.get(1)?, *rest.get(2)?, *rest.get(3)?, *rest.get(4)?]) as usize, 5),
        n => (n as usize, 1),
    };
    let raw = rest.get(from..from + len)?;
    String::from_utf8(raw.to_vec()).ok()
}

pub fn unix_ms(apple: i64) -> i64 {
    let secs = if apple > 1_000_000_000_000 { apple / 1_000_000_000 } else { apple };
    (secs + APPLE_EPOCH) * 1000
}

pub fn quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

const COLUMNS: &str = "m.ROWID AS row, m.guid AS guid, m.text AS text, hex(m.attributedBody) AS body, m.is_from_me AS mine, m.date AS date, \
    m.cache_has_attachments AS att, m.associated_message_type AS assoc, m.thread_originator_guid AS reply, \
    h.id AS handle, c.guid AS chat, c.chat_identifier AS ident, c.display_name AS title, c.style AS style, \
    (SELECT group_concat(a.filename, char(10)) FROM message_attachment_join maj JOIN attachment a ON a.ROWID = maj.attachment_id WHERE maj.message_id = m.ROWID) AS files";
const FROM: &str = "FROM message m JOIN chat_message_join j ON j.message_id = m.ROWID JOIN chat c ON c.ROWID = j.chat_id LEFT JOIN handle h ON h.ROWID = m.handle_id";

pub fn after_sql(row: i64) -> String {
    format!("SELECT {COLUMNS} {FROM} WHERE m.ROWID > {row} AND m.item_type = 0 ORDER BY m.ROWID LIMIT 200;")
}

pub fn history_sql(chat: &str, before: Option<i64>, limit: u32) -> String {
    let before = before.map(|b| format!(" AND m.ROWID < {b}")).unwrap_or_default();
    format!("SELECT * FROM (SELECT {COLUMNS} {FROM} WHERE c.guid = {} AND m.item_type = 0 AND m.associated_message_type = 0{before} ORDER BY m.ROWID DESC LIMIT {limit}) ORDER BY row;", quote(chat))
}

pub fn shaped(r: &Value) -> Option<Value> {
    let text = r["text"].as_str().filter(|t| !t.trim().is_empty()).map(str::to_string).or_else(|| r["body"].as_str().and_then(text_of)).unwrap_or_default();
    let text = text.replace('\u{fffc}', "").trim().to_string();
    let files: Vec<String> = r["files"]
        .as_str()
        .unwrap_or("")
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|f| match f.strip_prefix("~/") {
            Some(rest) => format!("{}/{rest}", std::env::var("HOME").unwrap_or_default()),
            None => f.to_string(),
        })
        .collect();
    Some(json!({
        "row": r["row"].as_i64()?,
        "guid": r["guid"].as_str()?,
        "chat": r["chat"].as_str()?,
        "ident": r["ident"],
        "title": r["title"],
        "group": r["style"].as_i64() == Some(43),
        "handle": r["handle"],
        "mine": r["mine"].as_i64() == Some(1),
        "text": text,
        "files": files,
        "at": unix_ms(r["date"].as_i64().unwrap_or(0)),
        "reaction": r["assoc"].as_i64().unwrap_or(0) != 0,
        "reply": r["reply"],
    }))
}

fn db() -> String {
    format!("{}/Library/Messages/chat.db", std::env::var("HOME").unwrap_or_default())
}

const NO_ACCESS: &str = "메시지 기록을 못 읽어요. 시스템 설정 › 개인정보 보호 및 보안 › 전체 디스크 접근에서 Ondra를 켜 주세요";

async fn query(sql: String) -> Result<Vec<Value>, String> {
    let out = tokio::process::Command::new("/usr/bin/sqlite3")
        .args(["-readonly", "-json", &db(), &sql])
        .output()
        .await
        .map_err(|e| format!("sqlite3를 못 켰어요: {e}"))?;
    if !out.status.success() {
        let why = String::from_utf8_lossy(&out.stderr);
        return Err(if why.contains("authorization denied") || why.contains("unable to open") { NO_ACCESS.into() } else { why.trim().to_string() });
    }
    let text = String::from_utf8_lossy(&out.stdout);
    if text.trim().is_empty() {
        return Ok(Vec::new());
    }
    serde_json::from_str::<Vec<Value>>(&text).map_err(|e| e.to_string())
}

pub fn send_script(file: bool) -> &'static str {
    if file {
        "on run argv\ntell application \"Messages\" to send (POSIX file (item 1 of argv)) to chat id (item 2 of argv)\nend run"
    } else {
        "on run argv\ntell application \"Messages\" to send (item 1 of argv) to chat id (item 2 of argv)\nend run"
    }
}

async fn osa(file: bool, what: &str, chat: &str) -> Result<(), String> {
    let out = tokio::process::Command::new("/usr/bin/osascript")
        .args(["-e", send_script(file), what, chat])
        .output()
        .await
        .map_err(|e| format!("osascript를 못 켰어요: {e}"))?;
    if out.status.success() {
        return Ok(());
    }
    let why = String::from_utf8_lossy(&out.stderr).trim().to_string();
    Err(if why.contains("-1743") { "메시지 앱을 다룰 권한이 없어요. 시스템 설정 › 개인정보 보호 및 보안 › 자동화에서 Ondra의 메시지를 켜 주세요".into() } else { format!("메시지 앱이 보내지 못했어요: {why}") })
}

#[tauri::command]
pub async fn imessage_send(chat: String, text: String) -> Result<(), String> {
    if text.trim().is_empty() {
        return Ok(());
    }
    osa(false, &text, &chat).await
}

#[tauri::command]
pub async fn imessage_send_file(chat: String, path: String) -> Result<(), String> {
    let full = match path.strip_prefix("~/") {
        Some(rest) => format!("{}/{rest}", std::env::var("HOME").unwrap_or_default()),
        None => path,
    };
    if crate::discord::secret_file(&full) {
        return Err("키나 로그인 정보가 든 파일은 보내지 않아요".into());
    }
    if !std::path::Path::new(&full).is_file() {
        return Err("파일을 못 찾았어요".into());
    }
    osa(true, &full, &chat).await
}

#[tauri::command]
pub async fn imessage_history(chat: String, before: Option<i64>, limit: Option<u32>) -> Result<Vec<Value>, String> {
    Ok(query(history_sql(&chat, before, limit.unwrap_or(20).clamp(1, 60))).await?.iter().filter_map(shaped).collect())
}

#[tauri::command]
pub async fn imessage_chats() -> Result<Vec<Value>, String> {
    let rows = query("SELECT c.guid AS chat, c.chat_identifier AS ident, c.display_name AS title, c.style AS style, max(m.date) AS last FROM chat c JOIN chat_message_join j ON j.chat_id = c.ROWID JOIN message m ON m.ROWID = j.message_id GROUP BY c.ROWID ORDER BY last DESC LIMIT 40;".into()).await?;
    Ok(rows.iter().map(|r| json!({ "chat": r["chat"], "ident": r["ident"], "title": r["title"], "group": r["style"].as_i64() == Some(43) })).collect())
}

#[tauri::command]
pub async fn imessage_save_file(app: AppHandle, path: String) -> Result<String, String> {
    let home = std::env::var("HOME").unwrap_or_default();
    let full = path.strip_prefix("~/").map(|r| format!("{home}/{r}")).unwrap_or(path);
    let real = std::fs::canonicalize(&full).map_err(|e| format!("파일을 못 찾았어요: {e}"))?;
    if !real.starts_with(format!("{home}/Library/Messages/Attachments")) {
        return Err("메시지 첨부 파일이 아니에요".into());
    }
    let bytes = std::fs::read(&real).map_err(|e| e.to_string())?;
    super::keep_file(&app, "imessage", &real.to_string_lossy(), &bytes)
}

#[tauri::command]
pub fn imessage_stop() {
    super::stop("imessage");
}

#[tauri::command]
pub async fn imessage_start(app: AppHandle) -> Result<(), String> {
    if !cfg!(target_os = "macos") {
        return Err("아이메시지는 맥에서만 돼요".into());
    }
    let top = query("SELECT ifnull(max(ROWID), 0) AS row FROM message;".into()).await?;
    let mut row = top.first().and_then(|r| r["row"].as_i64()).unwrap_or(0);
    let handle = tauri::async_runtime::spawn(async move {
        let tell = |ev: Value| super::emit(&app, "imessage", ev);
        tell(json!({ "kind": "ready" }));
        let mut failing = false;
        loop {
            tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
            match query(after_sql(row)).await {
                Ok(rows) => {
                    if failing {
                        failing = false;
                        tell(json!({ "kind": "ready" }));
                    }
                    for r in &rows {
                        if let Some(n) = r["row"].as_i64() {
                            row = row.max(n);
                        }
                        if let Some(m) = shaped(r) {
                            tell(json!({ "kind": "message", "message": m }));
                        }
                    }
                }
                Err(why) => {
                    if !failing {
                        tell(json!({ "kind": "trouble", "why": why }));
                    }
                    failing = true;
                    tokio::time::sleep(std::time::Duration::from_secs(10)).await;
                }
            }
        }
    });
    super::run("imessage", handle);
    Ok(())
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    fn hex(b: &[u8]) -> String {
        b.iter().map(|x| format!("{x:02X}")).collect()
    }

    #[test]
    fn a_message_without_plain_text_is_read_from_its_body() {
        let mut body = b"\x04\x0bstreamtyped\x81\xe8\x03\x84\x01@\x84\x84\x84\x12NSAttributedString\x00\x84\x84\x08NSObject\x00\x85\x92\x84\x84\x84\x08NSString\x01\x94\x84\x01+".to_vec();
        let said = "안녕 메타몽".as_bytes();
        body.push(said.len() as u8);
        body.extend_from_slice(said);
        body.extend_from_slice(b"\x86\x84\x02iI");
        assert_eq!(super::text_of(&hex(&body)).as_deref(), Some("안녕 메타몽"));

        let long = "가".repeat(100);
        let mut body2 = b"\x84\x08NSString\x01\x94\x84\x01+\x81".to_vec();
        body2.extend_from_slice(&(long.len() as u16).to_le_bytes());
        body2.extend_from_slice(long.as_bytes());
        assert_eq!(super::text_of(&hex(&body2)), Some(long));
        assert_eq!(super::text_of("00FF"), None);
    }

    #[test]
    fn apple_time_becomes_unix_time() {
        assert_eq!(super::unix_ms(0), 978_307_200_000);
        assert_eq!(super::unix_ms(700_000_000_000_000_000), (700_000_000 + 978_307_200) * 1000);
        assert_eq!(super::unix_ms(700_000_000), (700_000_000 + 978_307_200) * 1000);
    }

    #[test]
    fn a_chat_name_cannot_break_out_of_the_query() {
        assert_eq!(super::quote("iMessage;-;a'b"), "'iMessage;-;a''b'");
        assert!(super::history_sql("x'; DROP TABLE message; --", None, 5).contains("'x''; DROP TABLE message; --'"));
    }

    #[test]
    fn a_row_becomes_one_message() {
        let r = json!({ "row": 9, "guid": "G", "chat": "iMessage;-;+8210", "ident": "+8210", "title": "", "style": 45, "handle": "+8210", "mine": 0, "text": "hi\u{fffc}", "body": null, "date": 0, "assoc": 0, "files": "~/Library/Messages/Attachments/a.png" });
        let m = super::shaped(&r).unwrap();
        assert_eq!(m["text"], "hi");
        assert_eq!(m["group"], false);
        assert_eq!(m["mine"], false);
        assert!(m["files"][0].as_str().unwrap().ends_with("/Library/Messages/Attachments/a.png"));
    }
}
