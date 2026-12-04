use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

#[derive(Default, Clone, Serialize, Deserialize)]
struct Space {
    active: Option<String>,
    names: BTreeMap<String, String>,
}

#[derive(Default, Serialize, Deserialize)]
struct Book {
    spaces: BTreeMap<String, Space>,
    gone: Vec<String>,
    #[serde(default)]
    proxies: BTreeMap<String, String>,
}

#[derive(Clone, Serialize)]
pub struct Profile {
    pub key: String,
    pub name: String,
}

#[derive(Clone, Serialize)]
pub struct Profiles {
    pub active: String,
    pub list: Vec<Profile>,
}

static LOCK: Mutex<()> = Mutex::new(());

fn path(app: &AppHandle) -> PathBuf {
    crate::engine::data_dir(app).join("chrome").join("profiles.json")
}

fn load(app: &AppHandle) -> Book {
    std::fs::read(path(app)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn save(app: &AppHandle, book: &Book) -> Result<(), String> {
    let p = path(app);
    if let Some(d) = p.parent() {
        std::fs::create_dir_all(d).map_err(|e| e.to_string())?;
    }
    std::fs::write(&p, serde_json::to_vec_pretty(book).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
}

fn base(space: &str) -> String {
    crate::browser::space_key(space)
}

fn listed(space: &str, s: &Space) -> Profiles {
    let main = base(space);
    let mut list = vec![Profile { key: main.clone(), name: s.names.get(&main).cloned().unwrap_or_else(|| "기본".into()) }];
    for (k, n) in &s.names {
        if *k != main {
            list.push(Profile { key: k.clone(), name: n.clone() });
        }
    }
    let active = s.active.clone().filter(|a| list.iter().any(|p| &p.key == a)).unwrap_or(main);
    Profiles { active, list }
}

pub fn profiles(app: &AppHandle, space: &str) -> Profiles {
    let _g = LOCK.lock();
    let book = load(app);
    listed(space, &book.spaces.get(&base(space)).cloned().unwrap_or_default())
}

pub fn active(app: &AppHandle, space: &str) -> String {
    profiles(app, space).active
}

pub fn sweep(app: &AppHandle) {
    let _g = LOCK.lock();
    let mut book = load(app);
    if book.gone.is_empty() {
        return;
    }
    let root = crate::engine::data_dir(app).join("chrome");
    for key in std::mem::take(&mut book.gone) {
        if key.contains('~') && !key.contains('/') && !key.contains("..") {
            let _ = std::fs::remove_dir_all(root.join(&key));
        }
    }
    let _ = save(app, &book);
}

#[tauri::command]
pub fn chrome_profiles(app: AppHandle, space: Option<String>) -> Profiles {
    profiles(&app, &space.unwrap_or_default())
}

#[tauri::command]
pub fn chrome_profile_add(app: AppHandle, space: Option<String>, name: String) -> Result<Profiles, String> {
    let space = space.unwrap_or_default();
    let name = name.trim().to_string();
    if name.is_empty() {
        return Err("이름을 적어 주세요".into());
    }
    let _g = LOCK.lock();
    let mut book = load(&app);
    let main = base(&space);
    let entry = book.spaces.entry(main.clone()).or_default();
    let key = (2..).map(|n| format!("{main}~{n}")).find(|k| !entry.names.contains_key(k) && !book.gone.contains(k)).unwrap_or_default();
    let entry = book.spaces.entry(main).or_default();
    entry.names.insert(key.clone(), name);
    entry.active = Some(key);
    save(&app, &book)?;
    let s = book.spaces.get(&base(&space)).cloned().unwrap_or_default();
    Ok(listed(&space, &s))
}

#[tauri::command]
pub fn chrome_profile_use(app: AppHandle, space: Option<String>, key: String) -> Result<Profiles, String> {
    let space = space.unwrap_or_default();
    let _g = LOCK.lock();
    let mut book = load(&app);
    let main = base(&space);
    let entry = book.spaces.entry(main.clone()).or_default();
    if key != main && !entry.names.contains_key(&key) {
        return Err("없는 계정이에요".into());
    }
    entry.active = Some(key);
    let s = entry.clone();
    save(&app, &book)?;
    Ok(listed(&space, &s))
}

#[tauri::command]
pub fn chrome_profile_rename(app: AppHandle, space: Option<String>, key: String, name: String) -> Result<Profiles, String> {
    let space = space.unwrap_or_default();
    let name = name.trim().to_string();
    if name.is_empty() {
        return Err("이름을 적어 주세요".into());
    }
    let _g = LOCK.lock();
    let mut book = load(&app);
    let main = base(&space);
    let entry = book.spaces.entry(main.clone()).or_default();
    if key != main && !entry.names.contains_key(&key) {
        return Err("없는 계정이에요".into());
    }
    entry.names.insert(key, name);
    let s = entry.clone();
    save(&app, &book)?;
    Ok(listed(&space, &s))
}

#[tauri::command]
pub fn chrome_profile_remove(app: AppHandle, space: Option<String>, key: String) -> Result<Profiles, String> {
    let space = space.unwrap_or_default();
    let main = base(&space);
    if key == main {
        return Err("기본 계정은 지울 수 없어요".into());
    }
    {
        let _g = LOCK.lock();
        let mut book = load(&app);
        let entry = book.spaces.entry(main.clone()).or_default();
        if entry.names.remove(&key).is_none() {
            return Err("없는 계정이에요".into());
        }
        if entry.active.as_deref() == Some(key.as_str()) {
            entry.active = None;
        }
        book.gone.push(key.clone());
        book.proxies.remove(&key);
        save(&app, &book)?;
        let _ = crate::secrets::vault_delete(&format!("@proxy:{key}"));
    }
    crate::chrome::forget_profile(&app, key);
    Ok(profiles(&app, &space))
}

struct Parsed {
    shown: String,
    server: String,
    host: String,
    user: Option<String>,
    pass: Option<String>,
}

fn parse_proxy(input: &str) -> Result<Parsed, String> {
    let raw = input.trim();
    let with_scheme = if raw.contains("://") { raw.to_string() } else { format!("http://{raw}") };
    let url = tauri::Url::parse(&with_scheme).map_err(|_| "프록시 주소가 올바르지 않아요 (예: http://1.2.3.4:8080)".to_string())?;
    let scheme = url.scheme().to_ascii_lowercase();
    if !["http", "https", "socks4", "socks5"].contains(&scheme.as_str()) {
        return Err("프록시는 http, https, socks4, socks5 만 돼요".into());
    }
    let host = url.host_str().filter(|h| !h.is_empty()).ok_or("프록시 주소에 호스트가 없어요")?.to_ascii_lowercase();
    let port = url.port_or_known_default().ok_or("프록시 주소에 포트를 적어 주세요 (예: :1080)")?;
    let decode = |s: &str| percent_decode(s);
    let user = Some(decode(url.username())).filter(|u| !u.is_empty());
    let pass = url.password().map(decode).filter(|p| !p.is_empty());
    if user.is_some() && scheme.starts_with("socks") {
        return Err("SOCKS 프록시의 아이디·비밀번호는 크롬이 지원하지 않아요".into());
    }
    let server = format!("{scheme}://{host}:{port}");
    let shown = match &user {
        Some(_) => format!("{scheme}://{}@{host}:{port}", url.username()),
        None => server.clone(),
    };
    Ok(Parsed { shown, server, host: format!("{host}:{port}"), user, pass })
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn vault_item(key: &str) -> String {
    format!("@proxy:{key}")
}

pub fn proxy_setting(app: &AppHandle, key: &str) -> Option<crate::chrome::ProxySetting> {
    let shown = {
        let _g = LOCK.lock();
        load(app).proxies.get(key).cloned()?
    };
    let p = parse_proxy(&shown).ok()?;
    let auth = p.user.and_then(|u| {
        let saved = crate::secrets::vault_get(&vault_item(key))?;
        let (su, sp) = saved.split_once('\n')?;
        (su == u).then(|| (p.host.clone(), u, sp.to_string()))
    });
    Some(crate::chrome::ProxySetting { server: Some(p.server), auth })
}

#[tauri::command]
pub fn chrome_profile_proxy(app: AppHandle, key: String) -> String {
    let _g = LOCK.lock();
    load(&app).proxies.get(&key).cloned().unwrap_or_default()
}

#[tauri::command]
pub async fn chrome_profile_set_proxy(app: AppHandle, key: String, proxy: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let parsed = if proxy.trim().is_empty() { None } else { Some(parse_proxy(&proxy)?) };
        let mut auth = None;
        if let Some(p) = &parsed {
            if let (Some(u), Some(pw)) = (&p.user, &p.pass) {
                crate::secrets::vault_set(&vault_item(&key), &format!("{u}\n{pw}"))?;
                auth = Some((p.host.clone(), u.clone(), pw.clone()));
            } else if let Some(u) = &p.user {
                let saved = crate::secrets::vault_get(&vault_item(&key)).and_then(|s| s.split_once('\n').map(|(a, b)| (a.to_string(), b.to_string())));
                match saved {
                    Some((su, sp)) if su == *u => auth = Some((p.host.clone(), su, sp)),
                    _ => return Err("프록시 비밀번호도 적어 주세요 (http://아이디:비밀번호@주소:포트)".to_string()),
                }
            } else {
                let _ = crate::secrets::vault_delete(&vault_item(&key));
            }
        } else {
            let _ = crate::secrets::vault_delete(&vault_item(&key));
        }
        let shown = parsed.as_ref().map(|p| p.shown.clone()).unwrap_or_default();
        {
            let _g = LOCK.lock();
            let mut book = load(&app);
            if shown.is_empty() {
                book.proxies.remove(&key);
            } else {
                book.proxies.insert(key.clone(), shown.clone());
            }
            save(&app, &book)?;
        }
        crate::chrome::set_proxy(&app, key, crate::chrome::ProxySetting { server: parsed.map(|p| p.server), auth })?;
        Ok(shown)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::parse_proxy;

    #[test]
    fn reads_proxy_addresses() {
        let p = parse_proxy("1.2.3.4:8080").unwrap();
        assert_eq!((p.server.as_str(), p.host.as_str(), p.user), ("http://1.2.3.4:8080", "1.2.3.4:8080", None));
        let p = parse_proxy("socks5://Proxy.example:1080").unwrap();
        assert_eq!(p.server, "socks5://proxy.example:1080");
        let p = parse_proxy("http://me:p%40ss@h.example:3128").unwrap();
        assert_eq!((p.shown.as_str(), p.user.as_deref(), p.pass.as_deref()), ("http://me@h.example:3128", Some("me"), Some("p@ss")));
        assert!(parse_proxy("socks5://me:x@h:1080").is_err());
        assert!(parse_proxy("ftp://h:21").is_err());
        assert!(parse_proxy("socks5://h").is_err());
    }
}
