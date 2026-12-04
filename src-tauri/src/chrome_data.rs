use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use aes::cipher::{block_padding::Pkcs7, BlockDecryptMut, KeyIvInit};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::AppHandle;

type Decryptor = cbc::Decryptor<aes::Aes128>;

const BROWSERS: &[(&str, &str, &str)] = &[
    ("Chrome", "Google/Chrome", "Chrome Safe Storage"),
    ("Aside", "Aside", "Aside Safe Storage"),
    ("Chromium", "Chromium", "Chromium Safe Storage"),
    ("Arc", "Arc/User Data", "Arc Safe Storage"),
    ("Brave", "BraveSoftware/Brave-Browser", "Brave Safe Storage"),
    ("Edge", "Microsoft Edge", "Microsoft Edge Safe Storage"),
    ("Vivaldi", "Vivaldi", "Vivaldi Safe Storage"),
    ("Dia", "Dia/User Data", "Dia Safe Storage"),
];

#[derive(Clone, Serialize)]
pub struct Source {
    pub id: String,
    pub browser: String,
    pub name: String,
    pub cookies: usize,
    pub passwords: usize,
    pub extensions: usize,
}

#[derive(Default, Serialize)]
pub struct Imported {
    pub cookies: usize,
    pub passwords: usize,
    pub extensions: usize,
    pub skipped: Vec<String>,
}

fn support() -> Option<PathBuf> {
    std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Library/Application Support"))
}

fn sqlite(db: &Path, sql: &str) -> Vec<Value> {
    if !db.is_file() {
        return vec![];
    }
    let uri = format!("file:{}?immutable=1", db.display());
    let Ok(out) = Command::new("/usr/bin/sqlite3").args(["-json", &uri, sql]).stdin(Stdio::null()).stderr(Stdio::null()).output() else { return vec![] };
    serde_json::from_slice(&out.stdout).unwrap_or_default()
}

fn count(db: &Path, sql: &str) -> usize {
    sqlite(db, sql).first().and_then(|v| v.get("n")).and_then(Value::as_u64).unwrap_or(0) as usize
}

fn store_extensions(profile: &Path) -> Vec<PathBuf> {
    let Ok(rd) = std::fs::read_dir(profile.join("Extensions")) else { return vec![] };
    let mut out = vec![];
    for e in rd.flatten() {
        let Ok(vers) = std::fs::read_dir(e.path()) else { continue };
        let mut vs: Vec<PathBuf> = vers.flatten().map(|v| v.path()).filter(|v| v.join("manifest.json").is_file()).collect();
        vs.sort_by_key(|v| version_key(&v.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default()));
        let Some(dir) = vs.pop() else { continue };
        let manifest: Value = std::fs::read(dir.join("manifest.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        if manifest.get("update_url").and_then(Value::as_str).is_some_and(|u| u.contains("google.com")) {
            out.push(dir);
        }
    }
    out
}

fn version_key(v: &str) -> Vec<u64> {
    v.split(['.', '_']).map(|p| p.parse().unwrap_or(0)).collect()
}

fn source_dir(id: &str) -> Option<(PathBuf, &'static str)> {
    let (browser, profile) = id.split_once('/')?;
    if profile.contains("..") || profile.contains('/') {
        return None;
    }
    let (_, dir, service) = BROWSERS.iter().find(|(name, _, _)| *name == browser)?;
    Some((support()?.join(dir).join(profile), service))
}

pub fn sources() -> Vec<Source> {
    let Some(base) = support() else { return vec![] };
    let mut out = vec![];
    for (browser, dir, _) in BROWSERS {
        let root = base.join(dir);
        let Ok(state) = std::fs::read(root.join("Local State")) else { continue };
        let state: Value = serde_json::from_slice(&state).unwrap_or_default();
        let Some(cache) = state.pointer("/profile/info_cache").and_then(Value::as_object) else { continue };
        let mut profiles: Vec<(&String, &Value)> = cache.iter().collect();
        profiles.sort_by_key(|(k, _)| (k.as_str() != "Default", version_key(k.trim_start_matches("Profile "))));
        for (key, info) in profiles {
            let p = root.join(key);
            if !p.is_dir() {
                continue;
            }
            let logins = |f: &str| count(&p.join(f), "select count(*) n from logins where blacklisted_by_user = 0 and signon_realm like 'http%'");
            out.push(Source {
                id: format!("{browser}/{key}"),
                browser: browser.to_string(),
                name: info.get("name").and_then(Value::as_str).unwrap_or(key).to_string(),
                cookies: count(&p.join("Cookies"), "select count(*) n from cookies"),
                passwords: logins("Login Data") + logins("Login Data For Account"),
                extensions: store_extensions(&p).len(),
            });
        }
    }
    out
}

fn keychain_account(service: &str) -> Option<String> {
    let out = Command::new("/usr/bin/security").args(["find-generic-password", "-s", service]).stdin(Stdio::null()).stderr(Stdio::null()).output().ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    let line = text.lines().find_map(|l| l.trim().strip_prefix("\"acct\"<blob>="))?;
    Some(line.trim().trim_matches('"').to_string())
}

#[derive(Clone, Copy)]
struct Keys {
    v10: [u8; 16],
    v11: [u8; 16],
}

fn keys(secret: &[u8]) -> Keys {
    Keys { v10: derive(secret, b"saltysalt"), v11: derive(secret, b"pepper") }
}

fn source_key(service: &str) -> Result<Keys, String> {
    let account = keychain_account(service).ok_or_else(|| format!("키체인에 {service} 항목이 없어요"))?;
    let secret = security_framework::passwords::get_generic_password(service, &account).map_err(|_| "키체인 접근을 허락하지 않았어요".to_string())?;
    Ok(keys(&secret))
}

fn unhex(h: &str) -> Vec<u8> {
    (0..h.len() / 2).filter_map(|i| u8::from_str_radix(h.get(i * 2..i * 2 + 2)?, 16).ok()).collect()
}

fn decrypt(keys: &Keys, blob: &[u8]) -> Option<Vec<u8>> {
    let (key, body) = match blob.get(..3)? {
        b"v10" => (&keys.v10, &blob[3..]),
        b"v11" => (&keys.v11, &blob[3..]),
        _ => return None,
    };
    Decryptor::new(key.into(), &[b' '; 16].into()).decrypt_padded_vec_mut::<Pkcs7>(body).ok()
}

struct Login {
    url: String,
    username: String,
    password: String,
}

fn read_logins(profile: &Path, key: &Keys) -> Vec<Login> {
    let mut out: Vec<Login> = vec![];
    for f in ["Login Data", "Login Data For Account"] {
        for row in sqlite(&profile.join(f), "select origin_url u, username_value n, hex(password_value) p from logins where blacklisted_by_user = 0 and signon_realm like 'http%'") {
            let url = row.get("u").and_then(Value::as_str).unwrap_or_default().to_string();
            let username = row.get("n").and_then(Value::as_str).unwrap_or_default().to_string();
            let Some(pw) = decrypt(key, &unhex(row.get("p").and_then(Value::as_str).unwrap_or_default())).and_then(|b| String::from_utf8(b).ok()) else { continue };
            if url.is_empty() || pw.is_empty() || out.iter().any(|l| l.url == url && l.username == username) {
                continue;
            }
            out.push(Login { url, username, password: pw });
        }
    }
    out
}

fn own_key() -> Option<Keys> {
    if cfg!(debug_assertions) {
        return Some(keys(b"mock_password"));
    }
    security_framework::passwords::get_generic_password("Ondra Safe Storage", "Ondra").ok().map(|s| keys(&s))
}

fn host_matches(realm: &str, host: &str) -> bool {
    let h = realm.split_once("://").map_or(realm, |(_, r)| r).split(['/', ':']).next().unwrap_or_default().to_ascii_lowercase();
    !h.is_empty() && (h == host || host.ends_with(&format!(".{h}")) || h.ends_with(&format!(".{host}")))
}

pub fn saved_login(profile: &Path, host: &str, account: Option<&str>) -> Option<(String, String)> {
    login_with(profile, host, account, &own_key()?)
}

fn login_with(profile: &Path, host: &str, account: Option<&str>, key: &Keys) -> Option<(String, String)> {
    let mut best: Option<(i64, String, String)> = None;
    for f in ["Login Data", "Login Data For Account"] {
        for row in sqlite(&profile.join(f), "select signon_realm r, username_value n, hex(password_value) p, date_last_used u from logins where blacklisted_by_user = 0") {
            let realm = row.get("r").and_then(Value::as_str).unwrap_or_default();
            let user = row.get("n").and_then(Value::as_str).unwrap_or_default();
            if !host_matches(realm, host) || account.is_some_and(|a| !a.eq_ignore_ascii_case(user)) {
                continue;
            }
            let used = row.get("u").and_then(Value::as_i64).unwrap_or(0);
            if best.as_ref().is_some_and(|(u, _, _)| *u >= used) {
                continue;
            }
            let Some(pw) = decrypt(key, &unhex(row.get("p").and_then(Value::as_str).unwrap_or_default())).and_then(|b| String::from_utf8(b).ok()) else { continue };
            best = Some((used, user.to_string(), pw));
        }
    }
    best.map(|(_, u, p)| (u, p))
}

fn read_cookies(profile: &Path, key: &Keys) -> Vec<Value> {
    let db = profile.join("Cookies");
    let version: u64 = sqlite(&db, "select value v from meta where key = 'version'").first().and_then(|v| v.get("v")).and_then(|v| v.as_str().and_then(|s| s.parse().ok()).or(v.as_u64())).unwrap_or(0);
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs_f64()).unwrap_or(0.0);
    let mut out = vec![];
    for row in sqlite(&db, "select host_key h, name n, path p, value v, hex(encrypted_value) e, expires_utc x, has_expires he, is_persistent ip, is_secure s, is_httponly ho, samesite ss from cookies") {
        let s = |k: &str| row.get(k).and_then(Value::as_str).unwrap_or_default().to_string();
        let i = |k: &str| row.get(k).and_then(Value::as_i64).unwrap_or(0);
        let host = s("h");
        let mut value = s("v");
        let enc = s("e");
        if value.is_empty() && !enc.is_empty() {
            let Some(mut plain) = decrypt(key, &unhex(&enc)) else { continue };
            if version >= 24 && plain.len() >= 32 {
                plain.drain(..32);
            }
            let Ok(v) = String::from_utf8(plain) else { continue };
            value = v;
        }
        let secure = i("s") != 0;
        let mut c = json!({ "name": s("n"), "value": value, "path": s("p"), "secure": secure, "httpOnly": i("ho") != 0 });
        if host.starts_with('.') {
            c["domain"] = json!(host);
        } else {
            c["url"] = json!(format!("{}://{}{}", if secure { "https" } else { "http" }, host, s("p")));
        }
        match i("ss") {
            0 if secure => c["sameSite"] = json!("None"),
            1 => c["sameSite"] = json!("Lax"),
            2 => c["sameSite"] = json!("Strict"),
            _ => {}
        }
        if i("he") != 0 || i("ip") != 0 {
            let expires = i("x") as f64 / 1_000_000.0 - 11_644_473_600.0;
            if expires < now {
                continue;
            }
            c["expires"] = json!(expires);
        }
        out.push(c);
    }
    out
}

fn add_passwords(app: &AppHandle, profile: &str, logins: &[Login]) -> Result<usize, String> {
    if logins.is_empty() {
        return Ok(0);
    }
    let list: Vec<Value> = logins.iter().map(|l| json!({ "u": l.url, "n": l.username, "p": l.password })).collect();
    let script = format!(
        "(async (list) => {{ let n = 0; for (const c of list) {{ const ok = await new Promise((r) => chrome.passwordsPrivate.addPassword({{ url: c.u, username: c.n, password: c.p, note: '', useAccountStore: false }}, () => r(!chrome.runtime.lastError))); if (ok) n++; }} return n; }})({})",
        serde_json::to_string(&list).map_err(|e| e.to_string())?
    );
    crate::chrome_relay::with_tab(app, profile, Some("chrome://password-manager/passwords"), |cdp, session| {
        Ok(cdp.eval(session, &script)?.as_u64().unwrap_or(0) as usize)
    })
}

pub fn add_cookie_values(app: &AppHandle, profile: &str, cookies: &[Value]) -> Result<usize, String> {
    add_cookies(app, profile, cookies)
}

fn add_cookies(app: &AppHandle, profile: &str, cookies: &[Value]) -> Result<usize, String> {
    if cookies.is_empty() {
        return Ok(0);
    }
    crate::chrome_relay::with_tab(app, profile, None, |cdp, session| {
        let mut n = 0;
        for chunk in cookies.chunks(200) {
            match cdp.call("Network.setCookies", json!({ "cookies": chunk }), Some(session)) {
                Ok(_) => n += chunk.len(),
                Err(_) => {
                    for c in chunk {
                        if cdp.call("Network.setCookies", json!({ "cookies": [c] }), Some(session)).is_ok() {
                            n += 1;
                        }
                    }
                }
            }
        }
        Ok(n)
    })
}

fn copy_dir(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for e in std::fs::read_dir(from)? {
        let e = e?;
        let dest = to.join(e.file_name());
        if e.file_type()?.is_dir() {
            copy_dir(&e.path(), &dest)?;
        } else {
            std::fs::copy(e.path(), dest)?;
        }
    }
    Ok(())
}

fn extension_id(dir: &Path) -> Option<String> {
    let id = dir.parent()?.file_name()?.to_string_lossy().to_string();
    (id.len() == 32 && id.bytes().all(|b| (b'a'..=b'p').contains(&b))).then_some(id)
}

fn load_extension(dir: &Path) -> Result<(), String> {
    crate::chrome_relay::browser_call("Extensions.loadUnpacked", json!({ "path": dir.to_string_lossy() })).map(|_| ())
}

fn install_dir(app: &AppHandle, id: &str, from: &Path) -> Result<PathBuf, String> {
    let dest = crate::chrome::extensions_dir(app).join(id);
    let _ = std::fs::remove_dir_all(&dest);
    copy_dir(from, &dest).map_err(|e| e.to_string())?;
    let _ = std::fs::remove_dir_all(dest.join("_metadata"));
    Ok(dest)
}

pub fn import(app: &AppHandle, space: &str, source: &str, cookies: bool, passwords: bool, extensions: bool) -> Result<Imported, String> {
    let (dir, service) = source_dir(source).ok_or("가져올 곳을 찾지 못했어요")?;
    if !dir.is_dir() {
        return Err("그 브라우저 프로필이 없어요".into());
    }
    let key = if cookies || passwords { Some(source_key(service)?) } else { None };
    import_dir(app, space, &dir, key, cookies, passwords, extensions)
}

fn derive(secret: &[u8], salt: &[u8]) -> [u8; 16] {
    let mut key = [0u8; 16];
    ring::pbkdf2::derive(ring::pbkdf2::PBKDF2_HMAC_SHA1, std::num::NonZeroU32::new(1003).unwrap(), salt, secret, &mut key);
    key
}

fn import_dir(app: &AppHandle, space: &str, dir: &Path, key: Option<Keys>, cookies: bool, passwords: bool, extensions: bool) -> Result<Imported, String> {
    let profile = crate::chrome_profiles::active(app, space);
    import_into(app, &profile, dir, key, cookies, passwords, extensions)
}

fn import_into(app: &AppHandle, profile: &str, dir: &Path, key: Option<Keys>, cookies: bool, passwords: bool, extensions: bool) -> Result<Imported, String> {
    let profile = profile.to_string();
    let mut done = Imported::default();
    if let Some(key) = key {
        if cookies {
            match add_cookies(app, &profile, &read_cookies(dir, &key)) {
                Ok(n) => done.cookies = n,
                Err(e) => done.skipped.push(format!("로그인 상태: {e}")),
            }
        }
        if passwords {
            match add_passwords(app, &profile, &read_logins(dir, &key)) {
                Ok(n) => done.passwords = n,
                Err(e) => done.skipped.push(format!("비밀번호: {e}")),
            }
        }
    }
    if extensions {
        for ext in store_extensions(dir) {
            let Some(id) = extension_id(&ext) else { continue };
            match install_dir(app, &id, &ext).and_then(|d| if profile == "home" { load_extension(&d) } else { Ok(()) }) {
                Ok(()) => done.extensions += 1,
                Err(e) => done.skipped.push(format!("확장 {id}: {e}")),
            }
        }
    }
    Ok(done)
}

pub fn migrate_old_browser(app: &AppHandle) {
    let root = crate::engine::data_dir(app).join("browser");
    let Ok(list) = std::fs::read_dir(&root) else { return };
    let mock = keys(b"mock_password");
    for e in list.flatten() {
        let path = e.path();
        if !path.is_dir() {
            let _ = std::fs::remove_file(&path);
            continue;
        }
        let name = e.file_name().to_string_lossy().to_string();
        let (profile, dir) = if name == "profile" { ("home".to_string(), path.join("Default")) } else { (crate::browser::space_key(&name), path.join("profile").join("Default")) };
        let moved = !dir.is_dir() || import_into(app, &profile, &dir, Some(mock), true, true, false).is_ok_and(|d| d.skipped.is_empty());
        if moved && !path.join("recipes").exists() {
            let _ = std::fs::remove_dir_all(&path);
        }
    }
    if std::fs::read_dir(&root).is_ok_and(|mut d| d.next().is_none()) {
        let _ = std::fs::remove_dir(&root);
    }
}

fn crx_key(crx: &[u8], id: &str) -> Option<(String, usize)> {
    if crx.get(..4)? != b"Cr24" || u32::from_le_bytes(crx.get(4..8)?.try_into().ok()?) != 3 {
        return None;
    }
    let len = u32::from_le_bytes(crx.get(8..12)?.try_into().ok()?) as usize;
    let header = crx.get(12..12 + len)?;
    let mut keys = vec![];
    proto_fields(header, &mut |field, bytes| {
        if field == 2 || field == 3 {
            proto_fields(bytes, &mut |f, b| {
                if f == 1 {
                    keys.push(b.to_vec());
                }
            });
        }
    });
    let key = keys.into_iter().find(|k| id_of(k) == id)?;
    use base64::Engine;
    Some((base64::engine::general_purpose::STANDARD.encode(key), 12 + len))
}

fn proto_fields(mut buf: &[u8], f: &mut dyn FnMut(u64, &[u8])) {
    let varint = |b: &mut &[u8]| -> Option<u64> {
        let mut v = 0u64;
        for i in 0..10 {
            let (&byte, rest) = b.split_first()?;
            *b = rest;
            v |= ((byte & 0x7f) as u64) << (7 * i);
            if byte & 0x80 == 0 {
                return Some(v);
            }
        }
        None
    };
    while !buf.is_empty() {
        let Some(tag) = varint(&mut buf) else { return };
        match tag & 7 {
            0 => {
                if varint(&mut buf).is_none() {
                    return;
                }
            }
            2 => {
                let Some(len) = varint(&mut buf) else { return };
                let len = len as usize;
                if buf.len() < len {
                    return;
                }
                f(tag >> 3, &buf[..len]);
                buf = &buf[len..];
            }
            5 => buf = buf.get(4..).unwrap_or_default(),
            1 => buf = buf.get(8..).unwrap_or_default(),
            _ => return,
        }
    }
}

fn id_of(key: &[u8]) -> String {
    Sha256::digest(key)[..16].iter().flat_map(|b| [b >> 4, b & 15]).map(|n| (b'a' + n) as char).collect()
}

pub fn parse_id(input: &str) -> Option<String> {
    let t = input.trim();
    let id = t.split(['/', '?', '#']).rev().find(|p| p.len() == 32 && p.bytes().all(|b| (b'a'..=b'p').contains(&b)))?;
    Some(id.to_string())
}

pub async fn install_from_store(app: &AppHandle, input: &str) -> Result<String, String> {
    let id = parse_id(input).ok_or("웹 스토어 주소나 확장 ID를 넣어 주세요")?;
    let url = format!("https://clients2.google.com/service/update2/crx?response=redirect&prodversion=158.0&acceptformat=crx2,crx3&x=id%3D{id}%26uc");
    let bytes = crate::components::client()?.get(url).send().await.map_err(|e| e.to_string())?.error_for_status().map_err(|e| e.to_string())?.bytes().await.map_err(|e| e.to_string())?;
    if bytes.is_empty() {
        return Err("웹 스토어에서 받을 수 없는 확장이에요".into());
    }
    let (key, offset) = crx_key(&bytes, &id).ok_or("확장 파일을 읽지 못했어요")?;
    let mut zip = zip::ZipArchive::new(std::io::Cursor::new(bytes[offset..].to_vec())).map_err(|e| e.to_string())?;
    let dest = crate::chrome::extensions_dir(app).join(&id);
    let _ = std::fs::remove_dir_all(&dest);
    for i in 0..zip.len() {
        let mut f = zip.by_index(i).map_err(|e| e.to_string())?;
        let Some(rel) = f.enclosed_name() else { continue };
        let out = dest.join(rel);
        if f.is_dir() {
            std::fs::create_dir_all(&out).map_err(|e| e.to_string())?;
            continue;
        }
        if let Some(p) = out.parent() {
            std::fs::create_dir_all(p).map_err(|e| e.to_string())?;
        }
        let mut buf = vec![];
        f.read_to_end(&mut buf).map_err(|e| e.to_string())?;
        std::fs::write(&out, buf).map_err(|e| e.to_string())?;
    }
    let _ = std::fs::remove_dir_all(dest.join("_metadata"));
    let mpath = dest.join("manifest.json");
    if let Some(mut m) = std::fs::read(&mpath).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()) {
        m["key"] = json!(key);
        std::fs::write(&mpath, serde_json::to_vec_pretty(&m).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    }
    let dir = dest.clone();
    tauri::async_runtime::spawn_blocking(move || load_extension(&dir)).await.map_err(|e| e.to_string())??;
    Ok(id)
}

#[derive(Serialize)]
pub struct Extension {
    pub id: String,
    pub name: String,
    pub version: String,
    pub on: bool,
    pub popup: Option<String>,
}

pub fn extensions(app: &AppHandle) -> Vec<Extension> {
    let loaded = crate::chrome_relay::browser_call("Extensions.getExtensions", json!({})).ok().and_then(|v| v.get("extensions").and_then(Value::as_array).cloned()).unwrap_or_default();
    let Ok(rd) = std::fs::read_dir(crate::chrome::extensions_dir(app)) else { return vec![] };
    let mut out = vec![];
    for e in rd.flatten() {
        let dir = e.path();
        let Some(m) = std::fs::read(dir.join("manifest.json")).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()) else { continue };
        let path = dir.to_string_lossy().to_string();
        let live = loaded.iter().find(|x| x.get("path").and_then(Value::as_str).is_some_and(|p| p.trim_end_matches('/') == path));
        let name = live.and_then(|x| x.get("name").and_then(Value::as_str)).map(str::to_string).unwrap_or_else(|| m.get("name").and_then(Value::as_str).unwrap_or_default().to_string());
        out.push(Extension {
            id: e.file_name().to_string_lossy().to_string(),
            name: if name.starts_with("__MSG_") { e.file_name().to_string_lossy().to_string() } else { name },
            version: m.get("version").and_then(Value::as_str).unwrap_or_default().to_string(),
            on: !dir.join(".off").exists(),
            popup: live.and_then(|x| x.get("id").and_then(Value::as_str)).zip(["action", "browser_action"].iter().find_map(|k| m.pointer(&format!("/{k}/default_popup")).and_then(Value::as_str).filter(|p| !p.is_empty()))).map(|(id, p)| format!("chrome-extension://{id}/{}", p.trim_start_matches('/'))),
        });
    }
    out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    out
}

fn loaded_id(dir: &Path) -> Option<String> {
    let path = dir.to_string_lossy().to_string();
    let v = crate::chrome_relay::browser_call("Extensions.getExtensions", json!({})).ok()?;
    v.get("extensions")?.as_array()?.iter().find(|x| x.get("path").and_then(Value::as_str).is_some_and(|p| p.trim_end_matches('/') == path))?.get("id")?.as_str().map(str::to_string)
}

pub fn set_extension(app: &AppHandle, id: &str, on: bool) -> Result<(), String> {
    if parse_id(id).as_deref() != Some(id) {
        return Err("확장 ID가 이상해요".into());
    }
    let dir = crate::chrome::extensions_dir(app).join(id);
    if !dir.join("manifest.json").is_file() {
        return Err("없는 확장이에요".into());
    }
    if on {
        let _ = std::fs::remove_file(dir.join(".off"));
        if loaded_id(&dir).is_none() {
            load_extension(&dir)?;
        }
    } else {
        std::fs::write(dir.join(".off"), b"").map_err(|e| e.to_string())?;
        if let Some(live) = loaded_id(&dir) {
            crate::chrome_relay::browser_call("Extensions.uninstall", json!({ "id": live }))?;
        }
    }
    Ok(())
}

pub fn remove_extension(app: &AppHandle, id: &str) -> Result<(), String> {
    set_extension(app, id, false)?;
    std::fs::remove_dir_all(crate::chrome::extensions_dir(app).join(id)).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn chrome_sources() -> Vec<Source> {
    tauri::async_runtime::spawn_blocking(sources).await.unwrap_or_default()
}

#[tauri::command]
pub async fn chrome_import(app: AppHandle, space: Option<String>, source: String, cookies: bool, passwords: bool, extensions: bool) -> Result<Imported, String> {
    let space = space.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || import(&app, &space, &source, cookies, passwords, extensions)).await.map_err(|e| e.to_string())?
}

#[cfg(debug_assertions)]
#[tauri::command]
pub async fn chrome_import_dir(app: AppHandle, space: Option<String>, dir: String, secret: String) -> Result<Imported, String> {
    let space = space.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || import_dir(&app, &space, Path::new(&dir), Some(keys(secret.as_bytes())), true, true, true)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn chrome_extensions(app: AppHandle) -> Vec<Extension> {
    tauri::async_runtime::spawn_blocking(move || extensions(&app)).await.unwrap_or_default()
}

#[tauri::command]
pub async fn chrome_extension_open(app: AppHandle, space: Option<String>, id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let url = extensions(&app).into_iter().find(|e| e.id == id && e.on).and_then(|e| e.popup).ok_or("이 확장 프로그램은 열 창이 없어요")?;
        let profile = crate::chrome_profiles::active(&app, &space.clone().unwrap_or_default());
        crate::chrome::open_window(&app, space.unwrap_or_default(), profile, url, (380, 600))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn chrome_extension_add(app: AppHandle, input: String) -> Result<String, String> {
    install_from_store(&app, &input).await
}

#[tauri::command]
pub async fn chrome_extension_set(app: AppHandle, id: String, on: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || set_extension(&app, &id, on)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn chrome_extension_remove(app: AppHandle, id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || remove_extension(&app, &id)).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use aes::cipher::BlockEncryptMut;

    #[test]
    fn decrypts_v10() {
        let key = [7u8; 16];
        let enc = cbc::Encryptor::<aes::Aes128>::new(&key.into(), &[b' '; 16].into()).encrypt_padded_vec_mut::<Pkcs7>(b"hello");
        let blob = [b"v10".as_slice(), &enc].concat();
        let both = Keys { v10: key, v11: [9u8; 16] };
        assert_eq!(decrypt(&both, &blob).as_deref(), Some(b"hello".as_slice()));
        assert_eq!(decrypt(&both, b"v11abc"), None);
        let enc11 = cbc::Encryptor::<aes::Aes128>::new(&[9u8; 16].into(), &[b' '; 16].into()).encrypt_padded_vec_mut::<Pkcs7>(b"hi");
        assert_eq!(decrypt(&both, &[b"v11".as_slice(), &enc11].concat()).as_deref(), Some(b"hi".as_slice()));
    }

    #[test]
    fn finds_saved_login() {
        let dir = std::env::temp_dir().join(format!("ondra-login-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let key = keys(b"test-secret");
        let enc = |s: &str| {
            let e = cbc::Encryptor::<aes::Aes128>::new(&key.v10.into(), &[b' '; 16].into()).encrypt_padded_vec_mut::<Pkcs7>(s.as_bytes());
            [b"v10".as_slice(), &e].concat().iter().map(|b| format!("{b:02x}")).collect::<String>()
        };
        let sql = format!(
            "create table logins (signon_realm text, username_value text, password_value blob, date_last_used integer, blacklisted_by_user integer); insert into logins values ('https://accounts.example.com/', 'a@x.dev', x'{}', 5, 0), ('https://accounts.example.com/', 'b@x.dev', x'{}', 9, 0), ('https://other.dev/', 'c@x.dev', x'{}', 99, 0);",
            enc("pa"),
            enc("pb"),
            enc("pc")
        );
        let db = dir.join("Login Data");
        let _ = std::fs::remove_file(&db);
        assert!(Command::new("/usr/bin/sqlite3").arg(&db).arg(sql).status().unwrap().success());
        assert_eq!(login_with(&dir, "accounts.example.com", None, &key), Some(("b@x.dev".into(), "pb".into())));
        assert_eq!(login_with(&dir, "example.com", Some("A@x.dev"), &key), Some(("a@x.dev".into(), "pa".into())));
        assert_eq!(login_with(&dir, "nothing.dev", None, &key), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn ids() {
        assert_eq!(parse_id("https://chromewebstore.google.com/detail/ublock-origin-lite/ddkjiahejlhfcafbddmgiahcphecmpfh?hl=ko").as_deref(), Some("ddkjiahejlhfcafbddmgiahcphecmpfh"));
        assert_eq!(parse_id("ddkjiahejlhfcafbddmgiahcphecmpfh").as_deref(), Some("ddkjiahejlhfcafbddmgiahcphecmpfh"));
        assert_eq!(parse_id("https://example.com"), None);
        assert_eq!(id_of(b"").len(), 32);
    }

    #[test]
    fn versions_sort() {
        let mut v = vec!["1.10.0_0", "1.9.2_0", "1.10.0_1"];
        v.sort_by_key(|s| version_key(s));
        assert_eq!(v, vec!["1.9.2_0", "1.10.0_0", "1.10.0_1"]);
    }
}

struct Offer {
    profile: String,
    origin: String,
    username: String,
    password: String,
}

static OFFERS: std::sync::Mutex<Vec<(String, Offer)>> = std::sync::Mutex::new(Vec::new());

#[derive(Serialize, Clone)]
struct Asked {
    space: String,
    host: String,
    username: String,
    update: bool,
}

fn host_of(origin: &str) -> String {
    origin.split_once("://").map_or(origin, |(_, r)| r).split(['/', ':']).next().unwrap_or_default().to_ascii_lowercase()
}

fn never_file(app: &AppHandle) -> PathBuf {
    crate::engine::data_dir(app).join("chrome").join("never-save.json")
}

fn never_list(app: &AppHandle) -> Vec<String> {
    std::fs::read_to_string(never_file(app)).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

fn site_users(profile: &Path, host: &str) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    for f in ["Login Data", "Login Data For Account"] {
        for row in sqlite(&profile.join(f), "select signon_realm r, username_value n from logins where blacklisted_by_user = 0") {
            let realm = row.get("r").and_then(Value::as_str).unwrap_or_default();
            let user = row.get("n").and_then(Value::as_str).unwrap_or_default().to_string();
            if host_matches(realm, host) && !out.contains(&user) {
                out.push(user);
            }
        }
    }
    out
}

pub fn offer_login(app: &AppHandle, space: &str, profile: &str, origin: &str, username: &str, password: &str) {
    let host = host_of(origin);
    if host.is_empty() || password.is_empty() || never_list(app).contains(&host) {
        return;
    }
    let dir = crate::chrome::profile_dir(app, profile);
    let known = site_users(&dir, &host);
    let username = match known.as_slice() {
        [only] if username.is_empty() => only.as_str(),
        _ => username,
    };
    let saved = own_key().and_then(|k| login_with(&dir, &host, Some(username), &k));
    if saved.as_ref().is_some_and(|(_, p)| p == password) {
        return;
    }
    let offer = Offer { profile: profile.to_string(), origin: origin.to_string(), username: username.to_string(), password: password.to_string() };
    if let Ok(mut all) = OFFERS.lock() {
        all.retain(|(s, _)| s != space);
        all.push((space.to_string(), offer));
    }
    use tauri::Emitter;
    let _ = app.emit("inbrowser-login", Asked { space: space.to_string(), host, username: username.to_string(), update: saved.is_some() });
}

fn save_login(app: &AppHandle, o: &Offer) -> Result<String, String> {
    let item = json!({ "u": o.origin, "n": o.username, "p": o.password, "h": host_of(&o.origin) });
    let script = format!(
        "(async (c) => {{ const list = await new Promise((r) => chrome.passwordsPrivate.getSavedPasswordList(r)); const same = list.find((e) => e.username === c.n && (e.affiliatedDomains || []).some((d) => (d.signonRealm || '').includes(c.h))); if (same) {{ try {{ await chrome.passwordsPrivate.changeCredential({{ ...same, password: c.p }}); return 'changed'; }} catch (e) {{ return 'error: ' + e.message; }} }} return await new Promise((r) => chrome.passwordsPrivate.addPassword({{ url: c.u, username: c.n, password: c.p, note: '', useAccountStore: false }}, () => r(chrome.runtime.lastError ? 'error: ' + chrome.runtime.lastError.message : 'added'))); }})({})",
        serde_json::to_string(&item).map_err(|e| e.to_string())?
    );
    crate::chrome_relay::with_tab(app, &o.profile, Some("chrome://password-manager/passwords"), |cdp, session| {
        let r = cdp.eval(session, &script)?;
        let r = r.as_str().unwrap_or_default().to_string();
        if r.starts_with("error") { Err(r) } else { Ok(r) }
    })
}

#[tauri::command]
pub async fn chrome_login_answer(app: AppHandle, space: Option<String>, answer: String) -> Result<String, String> {
    let space = space.unwrap_or_default();
    let offer = {
        let mut all = OFFERS.lock().map_err(|e| e.to_string())?;
        all.iter().position(|(s, _)| *s == space).map(|i| all.remove(i).1)
    };
    let Some(offer) = offer else { return Ok(String::new()) };
    match answer.as_str() {
        "save" => tauri::async_runtime::spawn_blocking(move || save_login(&app, &offer)).await.map_err(|e| e.to_string())?,
        "never" => {
            let mut list = never_list(&app);
            let host = host_of(&offer.origin);
            if !list.contains(&host) {
                list.push(host);
            }
            let file = never_file(&app);
            let _ = std::fs::create_dir_all(file.parent().unwrap_or(Path::new(".")));
            std::fs::write(file, serde_json::to_string(&list).unwrap_or_default()).map_err(|e| e.to_string())?;
            Ok("never".into())
        }
        _ => Ok(String::new()),
    }
}

#[tauri::command]
pub async fn chrome_site_logins(app: AppHandle, space: Option<String>, url: String) -> Vec<String> {
    let host = host_of(&url);
    if host.is_empty() || !url.starts_with("http") {
        return vec![];
    }
    let profile = crate::chrome_profiles::active(&app, &space.unwrap_or_default());
    tauri::async_runtime::spawn_blocking(move || site_users(&crate::chrome::profile_dir(&app, &profile), &host)).await.unwrap_or_default()
}

#[tauri::command]
pub async fn chrome_login_fill(app: AppHandle, space: Option<String>, url: String, username: String) -> Result<(), String> {
    let host = host_of(&url);
    let profile = crate::chrome_profiles::active(&app, &space.unwrap_or_default());
    let app2 = app.clone();
    let found = tauri::async_runtime::spawn_blocking(move || own_key().and_then(|k| login_with(&crate::chrome::profile_dir(&app2, &profile), &host, Some(&username), &k)))
        .await
        .map_err(|e| e.to_string())?;
    let (user, pass) = found.ok_or("저장된 비밀번호를 찾지 못했어요")?;
    let code = format!(
        "((u, p) => {{ const set = (i, v) => {{ Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, v); i.dispatchEvent(new Event('input', {{ bubbles: true }})); i.dispatchEvent(new Event('change', {{ bubbles: true }})); }}; const shown = (i) => i.offsetParent !== null || i.getClientRects().length > 0; const pw = [...document.querySelectorAll('input[type=password]')].find(shown); const users = [...((pw && pw.form) || document).querySelectorAll('input')].filter((i) => /^(text|email|tel)$/.test(i.type) && shown(i) && !i.readOnly); const user = pw ? users.filter((i) => i.compareDocumentPosition(pw) & 4).pop() || users[0] : users[0]; if (user) set(user, u); if (pw) set(pw, p); }})({}, {})",
        serde_json::to_string(&user).map_err(|e| e.to_string())?,
        serde_json::to_string(&pass).map_err(|e| e.to_string())?
    );
    crate::chrome::run_shown(&app, code)
}
