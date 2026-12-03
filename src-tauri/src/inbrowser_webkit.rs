use std::process::Stdio;
use std::sync::atomic::{AtomicU32, Ordering};

use serde::Serialize;
use tauri::webview::{Cookie, NewWindowResponse, PageLoadEvent, WebviewBuilder};
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Rect, Url, Webview, WebviewUrl, WebviewWindowBuilder};

use super::store_id;

const LABEL: &str = "inbrowser";
const HOME: &str = "https://www.google.com";

#[derive(Clone, Serialize)]
struct PageState {
    url: String,
    loading: bool,
    space: String,
}

fn label(space: &str) -> String {
    format!("{LABEL}-{}", crate::browser::space_key(space))
}

fn webview(app: &AppHandle, space: &str) -> Option<Webview> {
    app.get_webview(&label(space))
}

fn all(app: &AppHandle) -> Vec<Webview> {
    app.webviews().into_iter().filter(|(l, _)| l.starts_with(LABEL)).map(|(_, w)| w).collect()
}

const POPUP: &str = "ondra-popup";
const CLOSE_URL: &str = "https://ondra-popup.invalid/close";

fn popups(app: &AppHandle) -> Vec<tauri::WebviewWindow> {
    app.webview_windows().into_iter().filter(|(l, _)| l.starts_with(POPUP)).map(|(_, w)| w).collect()
}

static OPENED_ON: std::sync::Mutex<std::collections::BTreeMap<String, String>> = std::sync::Mutex::new(std::collections::BTreeMap::new());

static PAGE_OF: std::sync::Mutex<std::collections::BTreeMap<String, String>> = std::sync::Mutex::new(std::collections::BTreeMap::new());

fn close_left_popups(app: &AppHandle, opener: &str, now: &Url) {
    PAGE_OF.lock().unwrap().insert(opener.to_string(), now.to_string());
    let mut on = OPENED_ON.lock().unwrap();
    for w in popups(app) {
        let l = w.label().to_string();
        if on.get(&l).is_some_and(|u| !u.is_empty() && u != now.as_str()) {
            on.remove(&l);
            let _ = w.close();
        }
    }
    on.retain(|l, _| app.get_webview_window(l).is_some());
}

fn open_popup(app: &AppHandle, opened_on: &str, url: Url, features: tauri::webview::NewWindowFeatures) -> NewWindowResponse<tauri::Wry> {
    static N: AtomicU32 = AtomicU32::new(1);
    let label = format!("{POPUP}-{}", N.fetch_add(1, Ordering::Relaxed));
    let close_script = format!(
        "(() => {{ const close = () => {{ location.href = {CLOSE_URL:?}; }}; try {{ Object.defineProperty(window, 'close', {{ value: close }}); }} catch {{ window.close = close; }} }})();"
    );
    let me = app.clone();
    let mine = label.clone();
    let positioned = features.position().is_some();
    let mut b = WebviewWindowBuilder::new(app, &label, WebviewUrl::External("about:blank".parse().expect("blank")))
        .window_features(features)
        .title(url.host_str().unwrap_or("로그인"))
        .initialization_script(&close_script)
        .on_navigation(move |u| {
            if u.as_str() == CLOSE_URL {
                if let Some(w) = me.get_webview_window(&mine) {
                    let _ = w.close();
                }
                return false;
            }
            true
        })
        .on_document_title_changed(|w, title| {
            if !title.is_empty() {
                let _ = w.set_title(&title);
            }
        });
    if !positioned {
        b = b.center();
    }
    match b.build() {
        Ok(window) => {
            OPENED_ON.lock().unwrap().insert(label, opened_on.to_string());
            NewWindowResponse::Create { window }
        }
        Err(_) => NewWindowResponse::Deny,
    }
}

fn parse(url: &str) -> Option<Url> {
    Url::parse(url).ok().filter(|u| matches!(u.scheme(), "http" | "https"))
}

fn bounds(x: f64, y: f64, w: f64, h: f64) -> Rect {
    Rect { position: LogicalPosition::new(x, y).into(), size: LogicalSize::new(w.max(1.0), h.max(1.0)).into() }
}

fn push_cookies(app: &AppHandle, space: &str, cookies: Vec<Cookie<'static>>) {
    let Some(port) = crate::browser::port(app, space) else { return };
    for c in cookies {
        let domain = c.domain().unwrap_or_default().to_string();
        if domain.is_empty() {
            continue;
        }
        let Some(mut cmd) = crate::tools::browser_command(app) else { return };
        for (k, v) in crate::browser::attach_env(port, &format!("ondra-cookies-{port}")) {
            cmd.env(k, v);
        }
        cmd.args(["--no-pin-tab", "cookies", "set", c.name(), c.value(), "--domain", &domain, "--path", c.path().unwrap_or("/")]);
        if c.secure() == Some(true) {
            cmd.arg("--secure");
        }
        if c.http_only() == Some(true) {
            cmd.arg("--http-only");
        }
        if let Some(s) = c.same_site() {
            cmd.args(["--same-site", &s.to_string()]);
        }
        if let Some(t) = c.expires_datetime() {
            cmd.args(["--expires", &t.unix_timestamp().to_string()]);
        }
        let _ = cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status();
    }
}

fn share_cookies(app: AppHandle, space: String, wv: Webview, url: Url) {
    std::thread::spawn(move || {
        if let Ok(cookies) = wv.cookies_for_url(url) {
            push_cookies(&app, &space, cookies);
        }
    });
}

pub async fn share(app: AppHandle, url: Option<String>, space: Option<String>) -> Result<(), String> {
    let space = space.unwrap_or_default();
    let Some(wv) = webview(&app, &space) else { return Ok(()) };
    tauri::async_runtime::spawn_blocking(move || {
        let cookies = match url.as_deref().and_then(parse) {
            Some(u) => wv.cookies_for_url(u),
            None => wv.cookies(),
        };
        if let Ok(c) = cookies {
            push_cookies(&app, &space, c);
        }
    })
    .await
    .map_err(|e| e.to_string())
}

pub async fn show(app: AppHandle, x: f64, y: f64, w: f64, h: f64, url: Option<String>, space: Option<String>) -> Result<(), String> {
    let space = space.unwrap_or_default();
    let target = url.as_deref().and_then(parse);
    for other in all(&app) {
        if other.label() != label(&space) {
            let _ = other.hide();
        }
    }
    if let Some(wv) = webview(&app, &space) {
        wv.set_bounds(bounds(x, y, w, h)).map_err(|e| e.to_string())?;
        wv.show().map_err(|e| e.to_string())?;
        if let Some(u) = target {
            wv.navigate(u).map_err(|e| e.to_string())?;
        }
        return Ok(());
    }
    let window = app.get_window("main").ok_or("창을 찾을 수 없어요")?;
    let start = target.unwrap_or_else(|| Url::parse(HOME).expect("home url"));
    let events = app.clone();
    let sp = space.clone();
    let popup_app = app.clone();
    let popup_label = label(&space);
    let builder = WebviewBuilder::new(label(&space), WebviewUrl::External(start));
    let builder = builder.data_directory(crate::engine::data_dir(&app).join("webviews").join(format!("space-{:x}", u128::from_be_bytes(store_id(&space)))));
    let builder = builder.on_new_window(move |url, features| {
            let on = PAGE_OF.lock().unwrap().get(&popup_label).cloned().unwrap_or_default();
            open_popup(&popup_app, &on, url, features)
        })
        .on_page_load(move |wv, p| {
            let loading = matches!(p.event(), PageLoadEvent::Started);
            if !loading {
                close_left_popups(&events, wv.label(), p.url());
            }
            let _ = events.emit("inbrowser-page", PageState { url: p.url().to_string(), loading, space: sp.clone() });
            if !loading {
                share_cookies(events.clone(), sp.clone(), wv, p.url().clone());
            }
        });
    window
        .add_child(builder, LogicalPosition::new(x, y), LogicalSize::new(w.max(1.0), h.max(1.0)))
        .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn hide(app: AppHandle) {
    for wv in all(&app) {
        let _ = wv.hide();
    }
}

pub fn go(app: AppHandle, action: String, url: Option<String>, space: Option<String>) -> Result<(), String> {
    let wv = webview(&app, &space.unwrap_or_default()).ok_or("브라우저가 아직 없어요")?;
    match action.as_str() {
        "open" => wv.navigate(url.as_deref().and_then(parse).ok_or("주소가 올바르지 않아요")?),
        "back" => wv.eval("history.back()"),
        "forward" => wv.eval("history.forward()"),
        "reload" => wv.reload(),
        _ => return Err("unknown action".into()),
    }
    .map_err(|e| e.to_string())
}
