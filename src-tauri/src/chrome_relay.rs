use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::AppHandle;
use tungstenite::handshake::server::{Request, Response};
use tungstenite::protocol::Role;
use tungstenite::{Message, WebSocket};

fn relays() -> &'static Mutex<HashMap<String, u16>> {
    static R: OnceLock<Mutex<HashMap<String, u16>>> = OnceLock::new();
    R.get_or_init(Default::default)
}

fn targets() -> &'static Mutex<HashMap<String, String>> {
    static T: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    T.get_or_init(Default::default)
}

pub fn tab_of_target(target: &str) -> Option<String> {
    targets().lock().ok()?.get(target).cloned()
}

fn http_get(port: u16, path: &str) -> Option<String> {
    let mut s = TcpStream::connect_timeout(&([127, 0, 0, 1], port).into(), Duration::from_millis(500)).ok()?;
    let _ = s.set_read_timeout(Some(Duration::from_secs(3)));
    s.write_all(format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n").as_bytes()).ok()?;
    let mut buf = Vec::new();
    let mut chunk = [0u8; 16384];
    loop {
        if let Some(end) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            let head = String::from_utf8_lossy(&buf[..end]).to_ascii_lowercase();
            if !head.lines().next().is_some_and(|l| l.contains(" 200")) {
                return None;
            }
            let len = head.lines().find_map(|l| l.strip_prefix("content-length:")).and_then(|v| v.trim().parse::<usize>().ok());
            if len.is_some_and(|n| buf.len() >= end + 4 + n) {
                return Some(String::from_utf8_lossy(&buf[end + 4..end + 4 + len.unwrap_or(0)]).into_owned());
            }
        }
        match s.read(&mut chunk) {
            Ok(0) | Err(_) => break,
            Ok(n) => buf.extend_from_slice(&chunk[..n]),
        }
    }
    let text = String::from_utf8_lossy(&buf).into_owned();
    if !text.lines().next().is_some_and(|l| l.contains(" 200")) {
        return None;
    }
    Some(text.split_once("\r\n\r\n")?.1.to_string())
}

fn find_target(port: u16, url: &str) -> Option<String> {
    let until = Instant::now() + Duration::from_secs(8);
    while Instant::now() < until {
        if let Some(body) = http_get(port, "/json/list") {
            if let Ok(Value::Array(list)) = serde_json::from_str::<Value>(&body) {
                if let Some(id) = list.iter().find(|t| t.get("url").and_then(Value::as_str) == Some(url)).and_then(|t| t.get("id")).and_then(Value::as_str) {
                    return Some(id.to_string());
                }
            }
        }
        std::thread::sleep(Duration::from_millis(60));
    }
    None
}

pub struct Cdp {
    ws: WebSocket<TcpStream>,
    next: i64,
}

impl Cdp {
    pub fn browser() -> Result<Self, String> {
        let real = crate::chrome::port().ok_or("크롬이 아직 준비 안 됐어요")?;
        let version: Value = serde_json::from_str(&http_get(real, "/json/version").ok_or("크롬 응답 없음")?).map_err(|e| e.to_string())?;
        let url = version.get("webSocketDebuggerUrl").and_then(Value::as_str).ok_or("크롬 주소 없음")?.to_string();
        let tcp = TcpStream::connect(("127.0.0.1", real)).map_err(|e| e.to_string())?;
        let _ = tcp.set_read_timeout(Some(Duration::from_secs(60)));
        let (ws, _) = tungstenite::client(url, tcp).map_err(|e| e.to_string())?;
        Ok(Cdp { ws, next: 0 })
    }

    pub fn call(&mut self, method: &str, params: Value, session: Option<&str>) -> Result<Value, String> {
        self.next += 1;
        let id = self.next;
        let mut msg = json!({ "id": id, "method": method, "params": params });
        if let Some(s) = session {
            msg["sessionId"] = json!(s);
        }
        self.ws.send(Message::text(msg.to_string())).map_err(|e| e.to_string())?;
        loop {
            let Message::Text(t) = self.ws.read().map_err(|e| e.to_string())? else { continue };
            let v: Value = serde_json::from_str(&t).map_err(|e| e.to_string())?;
            if v.get("id").and_then(Value::as_i64) != Some(id) {
                continue;
            }
            if let Some(err) = v.get("error") {
                return Err(err.get("message").and_then(Value::as_str).unwrap_or("CDP 오류").to_string());
            }
            return Ok(v.get("result").cloned().unwrap_or_default());
        }
    }

    pub fn eval(&mut self, session: &str, expression: &str) -> Result<Value, String> {
        let r = self.call("Runtime.evaluate", json!({ "expression": expression, "awaitPromise": true, "returnByValue": true }), Some(session))?;
        if let Some(e) = r.get("exceptionDetails") {
            return Err(e.pointer("/exception/description").and_then(Value::as_str).unwrap_or("스크립트 오류").to_string());
        }
        Ok(r.pointer("/result/value").cloned().unwrap_or_default())
    }
}

impl Drop for Cdp {
    fn drop(&mut self) {
        let _ = self.ws.close(None);
    }
}

pub fn snapshot(app: &AppHandle, job: bool) -> Result<String, String> {
    let (key, url) = crate::chrome::shown(app, job).filter(|(_, u)| !u.is_empty()).ok_or("보이는 페이지가 없어요")?;
    let mut cdp = Cdp::browser()?;
    let owned = targets().lock().ok().and_then(|t| t.iter().find(|(_, k)| **k == key).map(|(id, _)| id.clone()));
    let list = if owned.is_some() { Value::Null } else { cdp.call("Target.getTargets", json!({}), None)? };
    let agents: Vec<String> = targets().lock().map(|t| t.keys().cloned().collect()).unwrap_or_default();
    let target = match owned {
        Some(id) => id,
        None => list
        .get("targetInfos")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|t| t.get("type").and_then(Value::as_str) == Some("page") && t.get("url").and_then(Value::as_str) == Some(url.as_str()))
        .filter_map(|t| t.get("targetId").and_then(Value::as_str))
        .find(|id| !agents.iter().any(|a| a == id))
        .ok_or("페이지를 못 찾았어요")?
        .to_string(),
    };
    let session = cdp.call("Target.attachToTarget", json!({ "targetId": target, "flatten": true }), None)?;
    let session = session.get("sessionId").and_then(Value::as_str).ok_or("연결 실패")?.to_string();
    let shot = cdp.call("Page.captureScreenshot", json!({ "format": "jpeg", "quality": 85 }), Some(&session));
    let _ = cdp.call("Target.detachFromTarget", json!({ "sessionId": session }), None);
    let data = shot?.get("data").and_then(Value::as_str).ok_or("사진을 못 찍었어요")?.to_string();
    Ok(format!("data:image/jpeg;base64,{data}"))
}

#[tauri::command]
pub async fn chrome_snapshot(app: AppHandle, job: Option<bool>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || snapshot(&app, job.unwrap_or(false))).await.map_err(|e| e.to_string())?
}

pub fn browser_call(method: &str, params: Value) -> Result<Value, String> {
    Cdp::browser()?.call(method, params, None)
}

pub fn with_tab<T>(app: &AppHandle, profile: &str, url: Option<&str>, f: impl FnOnce(&mut Cdp, &str) -> Result<T, String>) -> Result<T, String> {
    let real = crate::chrome::port().ok_or("크롬이 아직 준비 안 됐어요")?;
    let (key, mark) = crate::chrome::open_agent_tab(app, profile.to_string())?;
    let run = || -> Result<T, String> {
        let until = Instant::now() + Duration::from_secs(10);
        while !crate::chrome::is_settled(app, &key) && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(30));
        }
        let target = find_target(real, &mark).ok_or("탭이 늦게 떠요")?;
        let mut cdp = Cdp::browser()?;
        let session = cdp.call("Target.attachToTarget", json!({ "targetId": target, "flatten": true }), None)?;
        let session = session.get("sessionId").and_then(Value::as_str).ok_or("탭에 붙지 못했어요")?.to_string();
        if let Some(u) = url {
            cdp.call("Page.navigate", json!({ "url": u }), Some(&session))?;
            let until = Instant::now() + Duration::from_secs(20);
            while Instant::now() < until {
                let state = cdp.eval(&session, "location.href + ' ' + document.readyState").unwrap_or_default();
                if state.as_str().is_some_and(|s| !s.starts_with("about:") && s.ends_with("complete")) {
                    break;
                }
                std::thread::sleep(Duration::from_millis(100));
            }
        }
        f(&mut cdp, &session)
    };
    let out = run();
    crate::chrome::close_tab(app, key);
    out
}

pub fn ensure(app: &AppHandle, space: &str) -> Result<u16, String> {
    let key = crate::chrome_profiles::active(app, space);
    ensure_profile(app, key)
}

pub fn ensure_profile(app: &AppHandle, key: String) -> Result<u16, String> {
    if let Some(p) = relays().lock().map_err(|e| e.to_string())?.get(&key) {
        return Ok(*p);
    }
    let want = crate::browser::relay_port(app, &key.replace('~', "-p"));
    let listener = TcpListener::bind(("127.0.0.1", want)).or_else(|_| TcpListener::bind(("127.0.0.1", 0))).map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    relays().lock().map_err(|e| e.to_string())?.insert(key.clone(), port);
    let app = app.clone();
    let space = key;
    std::thread::spawn(move || {
        for conn in listener.incoming().flatten() {
            let app = app.clone();
            let space = space.clone();
            std::thread::spawn(move || serve(app, space, port, conn));
        }
    });
    Ok(port)
}

fn serve(app: AppHandle, space: String, me: u16, conn: TcpStream) {
    let Some(real) = crate::chrome::port() else { return };
    let mut peek = [0u8; 1024];
    let Ok(n) = conn.peek(&mut peek) else { return };
    let head = String::from_utf8_lossy(&peek[..n]).to_string();
    let upgrade = head.to_ascii_lowercase().contains("upgrade: websocket");
    if !upgrade {
        answer_http(conn, real, me);
        return;
    }
    let mut path = String::from("/");
    let Ok(client) = tungstenite::accept_hdr(conn, |req: &Request, resp: Response| {
        path = req.uri().path().to_string();
        Ok(resp)
    }) else {
        return;
    };
    let Ok(up_tcp) = TcpStream::connect(("127.0.0.1", real)) else { return };
    let Ok((upstream, _)) = tungstenite::client(format!("ws://127.0.0.1:{real}{path}"), up_tcp) else { return };
    let (Ok(client_raw), Ok(up_raw)) = (client.get_ref().try_clone(), upstream.get_ref().try_clone()) else { return };
    let to_client = Arc::new(Mutex::new(WebSocket::from_raw_socket(client_raw, Role::Server, None)));
    let to_up = Arc::new(Mutex::new(WebSocket::from_raw_socket(up_raw, Role::Client, None)));
    {
        let to_client = to_client.clone();
        let mut upstream = upstream;
        std::thread::spawn(move || loop {
            match upstream.read() {
                Ok(Message::Text(t)) => {
                    if to_client.lock().map(|mut c| c.send(Message::Text(t))).map_or(true, |r| r.is_err()) {
                        break;
                    }
                }
                Ok(Message::Binary(b)) => {
                    let _ = to_client.lock().map(|mut c| c.send(Message::Binary(b)));
                }
                Ok(Message::Close(_)) | Err(_) => {
                    let _ = to_client.lock().map(|mut c| c.close(None));
                    break;
                }
                Ok(_) => {}
            }
        });
    }
    let mut client = client;
    let mut mine: Vec<String> = vec![];
    loop {
        let msg = match client.read() {
            Ok(Message::Text(t)) => t.to_string(),
            Ok(Message::Binary(b)) => String::from_utf8_lossy(&b).to_string(),
            Ok(Message::Close(_)) | Err(_) => {
                let _ = to_up.lock().map(|mut u| u.close(None));
                break;
            }
            Ok(_) => continue,
        };
        let parsed: Option<Value> = serde_json::from_str(&msg).ok();
        let reply = parsed.as_ref().filter(|v| v.get("sessionId").is_none()).and_then(|v| intercept(&app, &space, real, v, &mut mine));
        match reply {
            Some(r) => {
                let _ = to_client.lock().map(|mut c| c.send(Message::text(r.to_string())));
            }
            None => {
                if to_up.lock().map(|mut u| u.send(Message::text(msg))).map_or(true, |r| r.is_err()) {
                    break;
                }
            }
        }
    }
    close_left(&app, mine);
}

fn close_left(app: &AppHandle, mine: Vec<String>) {
    for target in mine {
        let key = targets().lock().ok().and_then(|t| t.get(&target).cloned());
        let Some(key) = key else { continue };
        if crate::chrome::agent_tab_shown(app, key.clone()) {
            continue;
        }
        if let Ok(mut t) = targets().lock() {
            t.remove(&target);
        }
        crate::chrome::close_tab(app, key);
    }
}

fn intercept(app: &AppHandle, space: &str, real: u16, v: &Value, mine: &mut Vec<String>) -> Option<Value> {
    let id = v.get("id")?.clone();
    match v.get("method")?.as_str()? {
        "Target.createTarget" => {
            let result = crate::chrome::open_agent_tab(app, space.to_string()).and_then(|(key, mark)| {
                let until = Instant::now() + Duration::from_secs(10);
                while !crate::chrome::is_settled(app, &key) && Instant::now() < until {
                    std::thread::sleep(Duration::from_millis(30));
                }
                let target = find_target(real, &mark).ok_or("탭이 늦게 떠요")?;
                targets().lock().map_err(|e| e.to_string())?.insert(target.clone(), key.clone());
                crate::chrome::quiet_agent_tab(app, key);
                mine.push(target.clone());
                Ok(target)
            });
            Some(match result {
                Ok(t) => json!({ "id": id, "result": { "targetId": t } }),
                Err(e) => json!({ "id": id, "error": { "code": -32000, "message": e } }),
            })
        }
        "Target.closeTarget" => {
            let target = v.pointer("/params/targetId")?.as_str()?.to_string();
            let key = targets().lock().ok()?.remove(&target)?;
            crate::chrome::close_tab(app, key);
            Some(json!({ "id": id, "result": { "success": true } }))
        }
        _ => None,
    }
}

fn answer_http(conn: TcpStream, real: u16, me: u16) {
    let mut reader = BufReader::new(match conn.try_clone() {
        Ok(c) => c,
        Err(_) => return,
    });
    let mut first = String::new();
    if reader.read_line(&mut first).is_err() {
        return;
    }
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
            break;
        }
    }
    let path = first.split_whitespace().nth(1).unwrap_or("/json/version").to_string();
    let body = http_get(real, &path).unwrap_or_else(|| "{}".into()).replace(&format!("127.0.0.1:{real}"), &format!("127.0.0.1:{me}")).replace(&format!("localhost:{real}"), &format!("127.0.0.1:{me}"));
    let mut conn = conn;
    let _ = write!(conn, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", body.len(), body);
}
