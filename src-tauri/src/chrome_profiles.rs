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
        save(&app, &book)?;
    }
    crate::chrome::forget_profile(&app, key);
    Ok(profiles(&app, &space))
}
