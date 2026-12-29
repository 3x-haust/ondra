use std::path::Path;

#[derive(serde::Serialize, Clone, Debug)]
pub struct App {
    pub name: String,
    pub path: String,
    pub icon: String,
}

#[cfg(target_os = "macos")]
const MOST: usize = 8;

#[cfg(target_os = "macos")]
mod mac {
    use super::App;
    use base64::Engine as _;
    use objc2::rc::{autoreleasepool, Retained};
    use objc2::runtime::AnyObject;
    use objc2::AnyThread;
    use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSDeviceRGBColorSpace, NSGraphicsContext, NSWorkspace};
    use objc2_foundation::{NSDictionary, NSPoint, NSRect, NSSize, NSString, NSURL};
    use std::collections::{HashMap, HashSet};
    use std::io::Read;
    use std::path::Path;
    use std::sync::Mutex;

    const PX: isize = 40;
    const EDITORS: [&str; 3] = ["com.todesktop.230313mzl4w4u92", "com.microsoft.VSCode", "dev.zed.Zed"];
    const VIDEO_TOO: [&str; 2] = ["ts", "mts"];

    fn draw(app: &str) -> Option<String> {
        let icon = NSWorkspace::sharedWorkspace().iconForFile(&NSString::from_str(app));
        let rep = unsafe {
            NSBitmapImageRep::initWithBitmapDataPlanes_pixelsWide_pixelsHigh_bitsPerSample_samplesPerPixel_hasAlpha_isPlanar_colorSpaceName_bytesPerRow_bitsPerPixel(
                NSBitmapImageRep::alloc(), std::ptr::null_mut(), PX, PX, 8, 4, true, false, NSDeviceRGBColorSpace, 0, 0,
            )
        }?;
        let ctx = NSGraphicsContext::graphicsContextWithBitmapImageRep(&rep)?;
        NSGraphicsContext::saveGraphicsState_class();
        NSGraphicsContext::setCurrentContext(Some(&ctx));
        icon.drawInRect(NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(PX as f64, PX as f64)));
        NSGraphicsContext::restoreGraphicsState_class();
        let png = unsafe { rep.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::<NSString, AnyObject>::new()) }?;
        Some(format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(png.to_vec())))
    }

    fn icon(app: &str) -> String {
        static KEPT: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);
        let mut kept = KEPT.lock().unwrap_or_else(|e| e.into_inner());
        kept.get_or_insert_with(HashMap::new).entry(app.to_string()).or_insert_with(|| draw(app).unwrap_or_default()).clone()
    }

    fn is_text(file: &Path) -> bool {
        let mut head = Vec::new();
        std::fs::File::open(file).is_ok_and(|f| f.take(8192).read_to_end(&mut head).is_ok()) && !head.contains(&0) && !head.starts_with(b"%PDF")
    }

    fn hidden(app: &str) -> bool {
        app.contains("/Library/Caches/") || app.contains(".app/Contents/")
    }

    pub fn paths(file: &str) -> Vec<String> {
        let ext = Path::new(file).extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
        let text = is_text(Path::new(file));
        let page = ["html", "htm", "svg"].contains(&ext.as_str());
        autoreleasepool(|_| {
            let ws = NSWorkspace::sharedWorkspace();
            let place = |u: Retained<NSURL>| u.path().map(|p| p.to_string());
            let url = NSURL::fileURLWithPath(&NSString::from_str(file));
            let known = |ids: &[&str]| ids.iter().filter_map(|id| ws.URLForApplicationWithBundleIdentifier(&NSString::from_str(id)).and_then(place)).collect::<Vec<_>>();
            let editors = if text { known(&EDITORS) } else { vec![] };
            let own = if text && VIDEO_TOO.contains(&ext.as_str()) {
                known(&["com.apple.TextEdit"])
            } else {
                ws.URLForApplicationToOpenURL(&url).into_iter().chain(ws.URLsForApplicationsToOpenURL(&url).to_vec()).filter_map(place).collect()
            };
            let mut seen = HashSet::new();
            let lead = if page { own.iter().take(1).cloned().collect() } else { vec![] };
            lead.into_iter()
                .chain(editors)
                .chain(own)
                .filter(|p| !hidden(p) && Path::new(p).file_stem().is_some_and(|n| seen.insert(n.to_os_string())))
                .take(super::MOST)
                .collect()
        })
    }

    pub fn apps(file: &str) -> Vec<App> {
        paths(file)
            .into_iter()
            .map(|path| App {
                name: Path::new(&path).file_stem().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
                icon: autoreleasepool(|_| icon(&path)),
                path,
            })
            .collect()
    }
}

#[tauri::command]
pub async fn apps_for(path: String) -> Vec<App> {
    #[cfg(target_os = "macos")]
    if Path::new(&path).is_file() {
        return tauri::async_runtime::spawn_blocking(move || mac::apps(&path)).await.unwrap_or_default();
    }
    let _ = &path;
    Vec::new()
}

#[tauri::command]
pub async fn open_with(path: String, app: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        if !Path::new(&path).is_file() || !mac::paths(&path).contains(&app) {
            return Err("파일을 열지 못했어요".into());
        }
        let ok = std::process::Command::new("/usr/bin/open").args(["-a", &app, "--", &path]).status().is_ok_and(|s| s.success());
        ok.then_some(()).ok_or_else(|| "파일을 열지 못했어요".into())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        crate::store::open_in_editor(path)
    }
}

#[tauri::command]
pub async fn save_copy(path: String) -> Result<bool, String> {
    let name = Path::new(&path).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    #[cfg(not(target_os = "macos"))]
    let to = rfd::AsyncFileDialog::new().set_file_name(name).save_file().await.map(|f| f.path().to_path_buf());
    #[cfg(target_os = "macos")]
    let to = {
        let out = std::process::Command::new("/usr/bin/osascript")
            .args(["-e", "on run argv", "-e", "POSIX path of (choose file name default name (item 1 of argv))", "-e", "end run", "--", &name])
            .output()
            .map_err(|e| e.to_string())?;
        let to = String::from_utf8_lossy(&out.stdout).trim_end_matches('\n').to_string();
        (out.status.success() && !to.is_empty()).then(|| std::path::PathBuf::from(to))
    };
    let Some(to) = to else { return Ok(false) };
    if to.canonicalize().ok().is_some_and(|t| Path::new(&path).canonicalize().is_ok_and(|p| p == t)) {
        return Ok(true);
    }
    std::fs::copy(&path, &to).map(|_| true).map_err(|e| e.to_string())
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::mac;

    #[test]
    fn lists_what_opens_a_text_file_with_its_icon() {
        let file = std::env::temp_dir().join(format!("ondra-open-{}.txt", std::process::id()));
        std::fs::write(&file, "hi").unwrap();
        let apps = mac::apps(file.to_str().unwrap());
        std::fs::remove_file(&file).unwrap();
        assert!(apps.iter().any(|a| a.name == "TextEdit"));
        assert!(apps.len() <= super::MOST);
        assert!(apps.iter().all(|a| a.path.ends_with(".app") && a.icon.starts_with("data:image/png")));
    }

    #[test]
    fn typescript_is_not_a_video() {
        let file = std::env::temp_dir().join(format!("ondra-open-{}.ts", std::process::id()));
        std::fs::write(&file, "export {}").unwrap();
        let apps = mac::paths(file.to_str().unwrap());
        std::fs::remove_file(&file).unwrap();
        assert!(apps.iter().any(|a| a.ends_with("TextEdit.app")));
        assert!(!apps.iter().any(|a| a.ends_with("QuickTime Player.app")));
    }
}
