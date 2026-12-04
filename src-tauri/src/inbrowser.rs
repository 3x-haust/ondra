#[cfg(not(target_os = "macos"))]
#[path = "inbrowser_webkit.rs"]
mod imp;

#[cfg(target_os = "macos")]
mod imp {
    use tauri::{AppHandle, Url};

    fn parse(url: &str) -> Option<Url> {
        Url::parse(url).ok().filter(|u| matches!(u.scheme(), "http" | "https"))
    }

    fn waiting() -> Result<(), String> {
        if crate::chrome::ready() { Ok(()) } else { Err("내장 크롬을 준비하고 있어요".into()) }
    }

    pub async fn share(_app: AppHandle, _url: Option<String>, _space: Option<String>) -> Result<(), String> {
        Ok(())
    }

    pub async fn show(app: AppHandle, x: f64, y: f64, w: f64, h: f64, url: Option<String>, space: Option<String>) -> Result<(), String> {
        waiting()?;
        tauri::async_runtime::spawn_blocking(move || crate::chrome::show(&app, space.unwrap_or_default(), x, y, w, h, url)).await.map_err(|e| e.to_string())?
    }

    pub fn hide(app: AppHandle) {
        if crate::chrome::ready() {
            std::thread::spawn(move || crate::chrome::hide(&app));
        }
    }

    pub fn go(app: AppHandle, action: String, url: Option<String>, space: Option<String>) -> Result<(), String> {
        waiting()?;
        let url = match action.as_str() {
            "open" => Some(url.as_deref().and_then(parse).ok_or("주소가 올바르지 않아요")?.to_string()),
            "find" | "find-next" | "find-prev" => url,
            _ => None,
        };
        crate::chrome::go(&app, space.unwrap_or_default(), action, url)
    }
}

#[cfg_attr(target_os = "macos", allow(dead_code))]
fn store_id(space: &str) -> [u8; 16] {
    let mut out = [0u8; 16];
    for (half, seed) in [(0usize, 0xcbf2_9ce4_8422_2325u64), (8, 0x9e37_79b9_7f4a_7c15)] {
        let mut h = seed;
        for b in format!("ondra-browser-{}", crate::browser::space_key(space)).bytes() {
            h ^= b as u64;
            h = h.wrapping_mul(0x0100_0000_01b3);
        }
        out[half..half + 8].copy_from_slice(&h.to_be_bytes());
    }
    out
}

#[tauri::command]
pub async fn inbrowser_share(app: tauri::AppHandle, url: Option<String>, space: Option<String>) -> Result<(), String> {
    imp::share(app, url, space).await
}

#[tauri::command]
pub async fn inbrowser_show(app: tauri::AppHandle, x: f64, y: f64, w: f64, h: f64, url: Option<String>, space: Option<String>) -> Result<(), String> {
    imp::show(app, x, y, w, h, url, space).await
}

#[tauri::command]
pub fn inbrowser_hide(app: tauri::AppHandle) {
    imp::hide(app)
}

#[tauri::command]
pub fn inbrowser_go(app: tauri::AppHandle, action: String, url: Option<String>, space: Option<String>) -> Result<(), String> {
    imp::go(app, action, url, space)
}

#[cfg(target_os = "macos")]
pub fn migrate_webkit(app: &tauri::AppHandle) {
    use tauri::Manager;
    if cfg!(debug_assertions) {
        return;
    }
    let Ok(ids) = tauri::async_runtime::block_on(app.fetch_data_store_identifiers()) else { return };
    if ids.is_empty() {
        return;
    }
    let data = crate::engine::data_dir(app);
    let mut keys = vec!["home".to_string()];
    for dir in [data.join("spaces"), data.join("browser")] {
        for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
            keys.push(crate::browser::space_key(&e.file_name().to_string_lossy()));
        }
    }
    let Some(window) = app.get_window("main") else { return };
    for id in ids {
        let Some(key) = keys.iter().find(|k| store_id(k) == id).cloned() else { continue };
        let label = format!("inbrowser-old-{key}");
        let Ok(blank) = "about:blank".parse() else { return };
        let builder = tauri::webview::WebviewBuilder::new(&label, tauri::WebviewUrl::External(blank)).data_store_identifier(id);
        let Ok(wv) = window.add_child(builder, tauri::LogicalPosition::new(0.0, 0.0), tauri::LogicalSize::new(1.0, 1.0)) else { continue };
        let _ = wv.hide();
        let cookies = wv.cookies().unwrap_or_default();
        let _ = wv.close();
        let values: Vec<serde_json::Value> = cookies.iter().filter_map(cookie_value).collect();
        if crate::chrome_data::add_cookie_values(app, &key, &values).is_ok() {
            let _ = tauri::async_runtime::block_on(app.remove_data_store(id));
        }
    }
}

#[cfg(target_os = "macos")]
fn cookie_value(c: &tauri::webview::Cookie<'static>) -> Option<serde_json::Value> {
    let domain = c.domain().filter(|d| !d.is_empty())?.to_string();
    let secure = c.secure() == Some(true);
    let path = c.path().unwrap_or("/").to_string();
    let mut v = serde_json::json!({ "name": c.name(), "value": c.value(), "path": path, "secure": secure, "httpOnly": c.http_only() == Some(true) });
    if domain.starts_with('.') {
        v["domain"] = serde_json::json!(domain);
    } else {
        v["url"] = serde_json::json!(format!("{}://{}{}", if secure { "https" } else { "http" }, domain, path));
    }
    if let Some(s) = c.same_site() {
        v["sameSite"] = serde_json::json!(s.to_string());
    }
    if let Some(t) = c.expires_datetime() {
        if t.unix_timestamp() < time_now() {
            return None;
        }
        v["expires"] = serde_json::json!(t.unix_timestamp());
    }
    Some(v)
}

#[cfg(target_os = "macos")]
fn time_now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}
