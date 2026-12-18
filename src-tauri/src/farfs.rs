use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use std::{
    sync::atomic::{AtomicU64, Ordering},
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

const MAX_PIECE: u64 = 1 << 20;
const MAX_PUT: u64 = 256 << 20;
const CACHE_DAYS: u64 = 7;
static SITES_PRUNED: AtomicU64 = AtomicU64::new(0);

fn ms(t: std::io::Result<SystemTime>) -> u64 {
    t.ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64)
}

#[derive(Serialize)]
pub struct Stat {
    size: u64,
    modified: u64,
    dir: bool,
    sensitive: bool,
}

#[derive(Serialize)]
pub struct Piece {
    data: String,
    size: u64,
    modified: u64,
}

fn stat(path: &str) -> Option<Stat> {
    let m = std::fs::metadata(path).ok()?;
    Some(Stat { size: m.len(), modified: ms(m.modified()), dir: m.is_dir(), sensitive: crate::discord::secret_file(path) })
}

fn piece(path: &str, offset: u64, len: u64) -> Result<Piece, String> {
    let mut f = std::fs::File::open(path).map_err(|_| "파일이 없어요".to_string())?;
    let m = f.metadata().map_err(|e| e.to_string())?;
    if m.is_dir() {
        return Err("폴더예요".into());
    }
    let size = m.len();
    let len = len.min(MAX_PIECE);
    let mut buf = Vec::with_capacity(len.min(size.saturating_sub(offset)) as usize);
    if offset < size {
        f.seek(SeekFrom::Start(offset)).map_err(|e| e.to_string())?;
        f.take(len).read_to_end(&mut buf).map_err(|e| e.to_string())?;
    }
    Ok(Piece { data: STANDARD.encode(&buf), size, modified: ms(m.modified()) })
}

fn safe_name(name: &str) -> Option<String> {
    let s: String = name.chars().filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_')).take(120).collect();
    let s = s.trim_start_matches('.').to_string();
    (!s.is_empty() && local_name(&s)).then_some(s)
}

fn local_name(name: &str) -> bool {
    if !cfg!(windows) { return true; }
    let stem = name.split('.').next().unwrap_or_default().trim_end_matches(' ').to_ascii_uppercase();
    !name.ends_with(['.', ' ']) && !name.contains([':', '<', '>', '"', '|', '?', '*']) && !name.chars().any(char::is_control)
        && !matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$")
        && !stem.strip_prefix("COM").or_else(|| stem.strip_prefix("LPT")).is_some_and(|n| matches!(n, "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"))
}

fn dir_for(data: &Path, kind: &str) -> Result<PathBuf, String> {
    match kind {
        "cache" | "attachment" => Ok(data.join("remote").join("cache")),
        "upload" => Ok(data.join("attachments").join("remote")),
        "site" => Ok(data.join("remote").join("sites")),
        "move" => Ok(data.join("remote").join("moves")),
        _ => Err("unknown".into()),
    }
}

fn safe_rel(name: &str) -> Option<PathBuf> {
    let parts: Vec<&str> = name.split('/').filter(|p| !p.is_empty()).collect();
    if parts.is_empty() || parts.len() > 64 || name.contains('\0') || name.contains('\\') {
        return None;
    }
    let mut out = PathBuf::new();
    for p in parts {
        if p == "." || p == ".." || p.len() > 255 || !local_name(p) {
            return None;
        }
        out.push(p);
    }
    Some(out)
}

fn put(dir: &Path, name: &str, offset: u64, data: &str) -> Result<String, String> {
    put_at(dir, &PathBuf::from(safe_name(name).ok_or("이름이 잘못됐어요")?), offset, data, false)
}

fn put_at(dir: &Path, name: &Path, offset: u64, data: &str, attachment: bool) -> Result<String, String> {
    let bytes = STANDARD.decode(data).map_err(|e| e.to_string())?;
    if bytes.len() as u64 > MAX_PIECE || (!attachment && offset.saturating_add(bytes.len() as u64) > MAX_PUT) {
        return Err("파일이 너무 커요".into());
    }
    let path = dir.join(name);
    std::fs::create_dir_all(path.parent().unwrap_or(dir)).map_err(|e| e.to_string())?;
    let mut f = if offset == 0 {
        std::fs::File::create(&path).map_err(|e| e.to_string())?
    } else {
        let f = std::fs::OpenOptions::new().append(true).open(&path).map_err(|e| e.to_string())?;
        if f.metadata().map_err(|e| e.to_string())?.len() != offset {
            return Err("조각 순서가 맞지 않아요".into());
        }
        f
    };
    f.write_all(&bytes).map_err(|e| e.to_string())?;
    Ok(path.display().to_string())
}

fn prune(dir: &Path) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    let old = SystemTime::now() - Duration::from_secs(CACHE_DAYS * 86_400);
    for e in rd.flatten() {
        let Ok(m) = std::fs::symlink_metadata(e.path()) else { continue };
        if m.is_dir() {
            prune(&e.path());
            let _ = std::fs::remove_dir(e.path());
            continue;
        }
        let used = m.accessed().or_else(|_| m.modified()).unwrap_or(SystemTime::now());
        if used < old {
            let _ = std::fs::remove_file(e.path());
        }
    }
}

#[tauri::command]
pub fn far_stat(path: String) -> Option<Stat> {
    stat(&path)
}

#[tauri::command]
pub async fn far_piece(path: String, offset: u64, len: u64) -> Result<Piece, String> {
    tauri::async_runtime::spawn_blocking(move || piece(&path, offset, len)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn far_real(paths: Vec<String>) -> Vec<Option<String>> {
    paths.iter().map(|p| std::fs::canonicalize(p).ok().map(|r| r.display().to_string())).collect()
}

#[tauri::command]
pub async fn far_put(app: tauri::AppHandle, kind: String, name: String, offset: u64, data: String) -> Result<String, String> {
    let dir = dir_for(&crate::engine::data_dir(&app), &kind)?;
    tauri::async_runtime::spawn_blocking(move || {
        if kind == "site" {
            let rel = safe_rel(&name).ok_or("이름이 잘못됐어요")?;
            if offset == 0 && rel.components().count() <= 1 {
                return Err("이름이 잘못됐어요".into());
            }
            let now = ms(Ok(SystemTime::now())) / 1000;
            if offset == 0 && now.saturating_sub(SITES_PRUNED.load(Ordering::Relaxed)) > 3600 {
                SITES_PRUNED.store(now, Ordering::Relaxed);
                prune(&dir);
            }
            return put_at(&dir, &rel, offset, &data, false);
        }
        if kind == "move" {
            let rel = safe_rel(&name).filter(|r| r.components().count() >= 3).ok_or("이름이 잘못됐어요")?;
            return put_at(&dir, &rel, offset, &data, false);
        }
        if offset == 0 && matches!(kind.as_str(), "cache" | "attachment") {
            prune(&dir);
        }
        if kind == "attachment" {
            let file = safe_name(&name).ok_or("이름이 잘못됐어요")?;
            return put_at(&dir, Path::new(&file), offset, &data, true);
        }
        put(&dir, &name, offset, &data)
    })
    .await
    .map_err(|e| e.to_string())?
}

const MOVE_KINDS: &[&str] = &["sessions", "artifacts", "skills", "accounts", "spaces"];

#[derive(serde::Deserialize)]
pub struct MoveItem {
    kind: String,
    from: String,
    to: String,
}

fn moves_in(data: &Path, transfer: &str, items: &[MoveItem]) -> Vec<bool> {
    let Some(t) = safe_name(transfer) else { return vec![false; items.len()] };
    let stage = data.join("remote").join("moves").join(t);
    items
        .iter()
        .map(|i| {
            let (Some(from), Some(to)) = (safe_name(&i.from), safe_name(&i.to)) else { return false };
            if !MOVE_KINDS.contains(&i.kind.as_str()) {
                return false;
            }
            let src = stage.join(&i.kind).join(from);
            let dst = data.join(&i.kind).join(to);
            if !src.exists() || dst.exists() || std::fs::create_dir_all(data.join(&i.kind)).is_err() {
                return false;
            }
            std::fs::rename(&src, &dst).is_ok()
        })
        .collect()
}

#[tauri::command]
pub async fn space_moves_in(app: tauri::AppHandle, transfer: String, items: Vec<MoveItem>) -> Vec<bool> {
    let data = crate::engine::data_dir(&app);
    tauri::async_runtime::spawn_blocking(move || moves_in(&data, &transfer, &items)).await.unwrap_or_default()
}

#[tauri::command]
pub fn space_move_clear(app: tauri::AppHandle, transfer: String) {
    if let Some(t) = safe_name(&transfer) {
        let _ = std::fs::remove_dir_all(crate::engine::data_dir(&app).join("remote").join("moves").join(t));
    }
}

#[tauri::command]
pub fn far_cached(app: tauri::AppHandle, name: String) -> Option<String> {
    let path = dir_for(&crate::engine::data_dir(&app), "cache").ok()?.join(safe_name(&name)?);
    path.is_file().then(|| path.display().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pieces_go_and_come_back() {
        let root = std::env::temp_dir().join(format!("farfs-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let src = root.join("a.bin");
        let bytes: Vec<u8> = (0..3000u32).map(|i| (i % 251) as u8).collect();
        std::fs::write(&src, &bytes).unwrap();
        let s = src.display().to_string();
        assert_eq!(stat(&s).unwrap().size, 3000);
        let a = piece(&s, 0, 1000).unwrap();
        let b = piece(&s, 1000, 5000).unwrap();
        assert_eq!(a.size, 3000);
        let out = root.join("out");
        assert!(put(&out, "x.bin", 0, &a.data).is_ok());
        assert!(put(&out, "x.bin", 5, &b.data).is_err());
        let p = put(&out, "x.bin", 1000, &b.data).unwrap();
        assert_eq!(std::fs::read(p).unwrap(), bytes);
        assert_eq!(piece(&s, 9999, 10).unwrap().data, "");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn attachments_keep_chunk_checks_but_not_the_preview_size_limit() {
        let dir = std::env::temp_dir().join(format!("ondra-attachment-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let name = Path::new("video.mp4");
        std::fs::File::create(dir.join(name)).unwrap().set_len(MAX_PUT).unwrap();
        assert!(put_at(&dir, name, MAX_PUT, "YQ==", false).is_err());
        assert!(put_at(&dir, name, MAX_PUT + 1, "YQ==", true).is_err());
        assert!(put_at(&dir, name, MAX_PUT, "YQ==", true).is_ok());
        std::fs::remove_file(dir.join(name)).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn site_components_are_regular_windows_names() {
        for name in ["C:", "aux.png", "image:other", ".. ", "COM1.txt", "LPT²"] {
            assert!(safe_rel(&format!("host/{name}/index.html")).is_none());
        }
        assert!(safe_name("NUL.log").is_none());
        assert!(safe_rel("host/C/site/img.png").is_some());
    }

    #[test]
    fn moves_never_replace_what_is_here() {
        let data = std::env::temp_dir().join(format!("farfs-move-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&data);
        let stage = data.join("remote/moves/x1");
        std::fs::create_dir_all(stage.join("sessions/t1")).unwrap();
        std::fs::create_dir_all(stage.join("sessions/t2")).unwrap();
        std::fs::write(stage.join("sessions/t1/a.jsonl"), "new").unwrap();
        std::fs::write(stage.join("sessions/t2/a.jsonl"), "new").unwrap();
        std::fs::create_dir_all(data.join("sessions/t2")).unwrap();
        std::fs::write(data.join("sessions/t2/a.jsonl"), "mine").unwrap();
        let item = |kind: &str, from: &str, to: &str| MoveItem { kind: kind.into(), from: from.into(), to: to.into() };
        let went = moves_in(&data, "x1", &[item("sessions", "t1", "t1"), item("sessions", "t2", "t2"), item("state", "t1", "t1"), item("sessions", "..", "t3")]);
        assert_eq!(went, vec![true, false, false, false]);
        assert_eq!(std::fs::read_to_string(data.join("sessions/t1/a.jsonl")).unwrap(), "new");
        assert_eq!(std::fs::read_to_string(data.join("sessions/t2/a.jsonl")).unwrap(), "mine");
        let _ = std::fs::remove_dir_all(&data);
    }

    #[test]
    fn names_stay_in_their_folder() {
        assert_eq!(safe_name("../../etc/passwd").as_deref(), Some("etcpasswd"));
        assert_eq!(safe_name("..").as_deref(), None);
        assert_eq!(safe_name("ok-1_a.png").as_deref(), Some("ok-1_a.png"));
        assert!(dir_for(Path::new("/d"), "elsewhere").is_err());
        assert_eq!(safe_rel("h1/Users/a/site/img/x.png"), Some(PathBuf::from("h1/Users/a/site/img/x.png")));
        assert!(safe_rel("h1/../../etc/passwd").is_none());
        assert!(safe_rel("h1/./x").is_none());
        assert!(safe_rel("").is_none());
    }
}
