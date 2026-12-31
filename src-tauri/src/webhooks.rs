use reqwest::{Client, Url, header};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex},
    time::Duration,
};
use tauri::ipc::Channel;
use tokio::sync::watch;

#[cfg(unix)]
const CONFIG_LIMIT: u64 = 16 * 1024;
const LINE_LIMIT: usize = 64 * 1024;
const CONFIG_ERROR: &str = "웹훅 설정을 다시 확인해 주세요";
const NETWORK_ERROR: &str = "웹훅 서버에 연결할 수 없어요";
const EVENT_ERROR: &str = "웹훅 이벤트 형식이 올바르지 않아요";
const CHANNEL_ERROR: &str = "웹훅 이벤트를 전달할 수 없어요";

type Fingerprint = [u8; 32];
type Listed = HashMap<String, Fingerprint>;
static LISTED: LazyLock<Mutex<Listed>> = LazyLock::new(Default::default);
static STREAMS: LazyLock<Mutex<HashMap<String, watch::Sender<()>>>> = LazyLock::new(Default::default);

#[derive(Serialize)]
pub struct Webhook {
    name: String,
    project: String,
    channel: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Config {
    url: String,
    token: String,
    project: String,
    channel: String,
}

fn valid_name(name: &str) -> bool {
    name.len() <= 64
        && name.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

#[cfg(unix)]
fn user_id() -> u32 {
    unsafe extern "C" {
        fn geteuid() -> u32;
    }
    unsafe { geteuid() }
}

#[cfg(unix)]
fn directory(home: &Path) -> Option<PathBuf> {
    use std::os::unix::fs::MetadataExt;
    if !home.is_absolute() {
        return None;
    }
    let uid = user_id();
    let config = home.join(".config");
    let ondra = config.join("ondra");
    let dir = ondra.join("webhooks");
    for path in [home, &config, &ondra, &dir] {
        let meta = path.symlink_metadata().ok()?;
        if !meta.is_dir() || meta.uid() != uid || meta.mode() & 0o022 != 0 {
            return None;
        }
        if path == dir.as_path() && !matches!(meta.mode() & 0o777, 0o500 | 0o700) {
            return None;
        }
    }
    Some(dir)
}

#[cfg(unix)]
fn read_file(dir: &Path, name: &str) -> Option<Vec<u8>> {
    use std::{fs::OpenOptions, io::Read, os::unix::fs::MetadataExt};
    let path = dir.join(format!("{name}.json"));
    let before = path.symlink_metadata().ok()?;
    if !before.is_file() || before.len() > CONFIG_LIMIT {
        return None;
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(target_os = "macos")]
    std::os::unix::fs::OpenOptionsExt::custom_flags(&mut options, libc::O_NOFOLLOW | libc::O_NONBLOCK);
    let file = options.open(path).ok()?;
    let meta = file.metadata().ok()?;
    if meta.dev() != before.dev()
        || meta.ino() != before.ino()
        || meta.nlink() != 1
        || meta.uid() != user_id()
        || !matches!(meta.mode() & 0o777, 0o400 | 0o600)
    {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(CONFIG_LIMIT + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() as u64 <= CONFIG_LIMIT).then_some(bytes)
}

#[cfg(not(unix))]
fn directory(_: &Path) -> Option<PathBuf> {
    None
}

#[cfg(not(unix))]
fn read_file(_: &Path, _: &str) -> Option<Vec<u8>> {
    None
}

fn config(dir: &Path, name: &str) -> Option<(Config, Fingerprint)> {
    if !valid_name(name) {
        return None;
    }
    let bytes = read_file(dir, name)?;
    let config: Config = serde_json::from_slice(&bytes).ok()?;
    let url = Url::parse(&config.url).ok()?;
    let project = Path::new(&config.project);
    if url.scheme() != "https"
        || url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
        || config.url.chars().any(char::is_whitespace)
        || config.token.is_empty()
        || !config.token.bytes().all(|b| b.is_ascii_graphic())
        || !project.is_absolute()
        || !project.is_dir()
        || !config.channel.bytes().all(|b| b.is_ascii_digit())
        || config.channel.starts_with('0')
        || config.channel.parse::<u64>().is_err()
    {
        return None;
    }
    Some((config, Sha256::digest(bytes).into()))
}

fn config_dir() -> Option<PathBuf> {
    directory(&crate::engine::user_home()?)
}

#[tauri::command]
pub async fn webhook_list() -> Vec<Webhook> {
    let (hooks, listed) = list(config_dir());
    *LISTED.lock().unwrap() = listed;
    hooks
}

fn list(dir: Option<PathBuf>) -> (Vec<Webhook>, Listed) {
    let mut listed = Listed::new();
    let mut hooks = Vec::new();
    if let Some(dir) = dir {
        let Ok(entries) = dir.read_dir() else { return (hooks, listed) };
        for entry in entries.flatten() {
            let file = entry.file_name();
            let Some(name) = file.to_str().and_then(|s| s.strip_suffix(".json")) else { continue };
            let Some((cfg, fingerprint)) = config(&dir, name) else { continue };
            listed.insert(name.to_owned(), fingerprint);
            hooks.push(Webhook { name: name.to_owned(), project: cfg.project, channel: cfg.channel });
        }
    }
    hooks.sort_by(|a, b| a.name.cmp(&b.name));
    (hooks, listed)
}

fn approved(name: &str, project: &str, channel: &str) -> Result<(Config, Fingerprint), &'static str> {
    let expected = LISTED.lock().unwrap().get(name).copied().ok_or(CONFIG_ERROR)?;
    let cfg = verify(&config_dir().ok_or(CONFIG_ERROR)?, name, project, channel, expected)?;
    Ok((cfg, expected))
}

fn verify(dir: &Path, name: &str, project: &str, channel: &str, expected: Fingerprint) -> Result<Config, &'static str> {
    let (cfg, fingerprint) = config(dir, name).ok_or(CONFIG_ERROR)?;
    if cfg.project != project || cfg.channel != channel || fingerprint != expected {
        return Err(CONFIG_ERROR);
    }
    Ok(cfg)
}

fn client() -> Result<Client, &'static str> {
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(120))
        .build()
        .map_err(|_| NETWORK_ERROR)
}

#[derive(Default)]
struct Sse {
    line: Vec<u8>,
    pending: Option<Value>,
}

impl Sse {
    fn push(
        &mut self,
        chunk: &[u8],
        mut emit: impl FnMut(Value) -> Result<(), &'static str>,
    ) -> Result<(), &'static str> {
        for part in chunk.split_inclusive(|b| *b == b'\n') {
            let bytes = part.strip_suffix(b"\n").unwrap_or(part);
            if self.line.len() + bytes.len() > LINE_LIMIT {
                return Err(EVENT_ERROR);
            }
            self.line.extend_from_slice(bytes);
            if bytes.len() == part.len() {
                continue;
            }
            let line = self.line.strip_suffix(b"\r").unwrap_or(&self.line);
            if line.is_empty() {
                if let Some(event) = self.pending.take() {
                    emit(event)?;
                }
            } else if let Some(data) = line.strip_prefix(b"data:") {
                if self.pending.is_some() {
                    return Err(EVENT_ERROR);
                }
                let event: Value = serde_json::from_slice(data).map_err(|_| EVENT_ERROR)?;
                if !event.is_object() {
                    return Err(EVENT_ERROR);
                }
                self.pending = Some(event);
            }
            self.line.clear();
        }
        Ok(())
    }
}

struct Stream {
    name: String,
    stop: watch::Receiver<()>,
}

impl Stream {
    fn start(name: String) -> Result<Self, &'static str> {
        let mut streams = STREAMS.lock().unwrap();
        if streams.contains_key(&name) {
            return Err("이미 연결 중인 웹훅이에요");
        }
        let (tx, stop) = watch::channel(());
        streams.insert(name.clone(), tx);
        Ok(Self { name, stop })
    }
}

impl Drop for Stream {
    fn drop(&mut self) {
        STREAMS.lock().unwrap().remove(&self.name);
    }
}

#[tauri::command]
pub async fn webhook_check(name: String, project: String, channel: String) -> Result<(), &'static str> {
    approved(&name, &project, &channel).map(|_| ())
}

#[tauri::command]
pub async fn webhook_stop(name: String) {
    let tx = STREAMS.lock().unwrap().get(&name).cloned();
    if let Some(tx) = tx {
        let _ = tx.send(());
        tx.closed().await;
    }
}

#[tauri::command]
pub async fn webhook_stream(
    name: String,
    project: String,
    channel: String,
    events: Channel<Value>,
) -> Result<(), &'static str> {
    let mut stream = Stream::start(name)?;
    let name = &stream.name;
    let (cfg, fingerprint) = approved(name, &project, &channel)?;
    let request = client()?.get(cfg.url).bearer_auth(cfg.token).header(header::ACCEPT, "text/event-stream");
    let mut response = tokio::select! {
        biased;
        _ = stream.stop.changed() => return Ok(()),
        result = request.send() => result.map_err(|_| NETWORK_ERROR)?,
    };
    let mime =
        response.headers().get(header::CONTENT_TYPE).and_then(|h| h.to_str().ok()).and_then(|s| s.split(';').next());
    if response.status() != reqwest::StatusCode::OK
        || !mime.is_some_and(|s| s.trim().eq_ignore_ascii_case("text/event-stream"))
    {
        return Err(NETWORK_ERROR);
    }
    let stop = stream.stop.clone();
    let emit = |event| {
        if stop.has_changed().unwrap_or(true) {
            return Ok(());
        }
        verify(&config_dir().ok_or(CONFIG_ERROR)?, name, &project, &channel, fingerprint)?;
        events.send(event).map_err(|_| CHANNEL_ERROR)
    };
    emit(Value::Null)?;
    let mut sse = Sse::default();
    loop {
        let chunk = tokio::select! {
            biased;
            _ = stream.stop.changed() => return Ok(()),
            result = response.chunk() => result.map_err(|_| NETWORK_ERROR)?,
        };
        let Some(chunk) = chunk else { return Ok(()) };
        sse.push(&chunk, emit)?;
    }
}

#[tauri::command]
pub async fn webhook_ack(
    name: String,
    project: String,
    channel: String,
    id: String,
    task: String,
) -> Result<(), &'static str> {
    if [&id, &task].iter().any(|v| v.trim().is_empty() || v.len() > 256 || v.chars().any(char::is_control)) {
        return Err("웹훅 확인 정보가 올바르지 않아요");
    }
    let (cfg, _) = approved(&name, &project, &channel)?;
    let response = client()?
        .post(cfg.url)
        .bearer_auth(cfg.token)
        .timeout(Duration::from_secs(20))
        .header(header::CONTENT_TYPE, "application/json")
        .body(json!({"id": id, "task": task}).to_string())
        .send()
        .await
        .map_err(|_| NETWORK_ERROR)?;
    if !response.status().is_success() {
        return Err("웹훅 확인 요청이 거절됐어요");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_simple_file_stems() {
        assert!(valid_name("A-1_b"));
        assert!(valid_name(&"x".repeat(64)));
        for name in ["", ".", "..", "../a", "a/b", "a\\b", "a.json", " a", "a\0", &"x".repeat(65)] {
            assert!(!valid_name(name), "{name:?}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn lists_only_private_files_and_rechecks_the_approved_target() {
        use std::{
            fs,
            os::unix::fs::{DirBuilderExt, PermissionsExt, symlink},
        };
        let home = std::env::temp_dir().join(format!("ondra-webhooks-{}", std::process::id()));
        fs::DirBuilder::new().mode(0o700).create(&home).unwrap();
        let dir = home.join(".config/ondra/webhooks");
        fs::DirBuilder::new().recursive(true).mode(0o700).create(&dir).unwrap();
        let file = dir.join("demo.json");
        let mut data = json!({"url":"https://example.invalid/events", "token":"test", "project":home, "channel":"123"});
        fs::write(&file, data.to_string()).unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o644)).unwrap();
        assert!(list(directory(&home)).0.is_empty());
        fs::set_permissions(&file, fs::Permissions::from_mode(0o600)).unwrap();
        symlink(&file, dir.join("link.json")).unwrap();
        let (hooks, listed) = list(directory(&home));
        assert_eq!(serde_json::to_value(hooks).unwrap(), json!([{"name":"demo", "project":home, "channel":"123"}]));
        let project = home.to_str().unwrap();
        let check = |path: &str, channel: &str| verify(&dir, "demo", path, channel, listed["demo"]).map(|_| ());
        assert_eq!(check(project, "123"), Ok(()));
        assert_eq!(check("other", "123"), Err(CONFIG_ERROR));
        assert_eq!(check(project, "456"), Err(CONFIG_ERROR));
        data["url"] = json!("https://example.invalid/changed");
        fs::write(&file, data.to_string()).unwrap();
        assert_eq!(check(project, "123"), Err(CONFIG_ERROR));
        for (key, value) in [
            ("url", "http://example.invalid"),
            ("url", "https://u:p@example.invalid"),
            ("token", "a\nb"),
            ("project", "."),
            ("channel", "x"),
        ] {
            let mut invalid = data.clone();
            invalid[key] = json!(value);
            fs::write(&file, invalid.to_string()).unwrap();
            assert!(list(directory(&home)).0.is_empty(), "{key}");
        }
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(directory(&home).is_none());
        let moved = home.join("moved");
        fs::rename(&dir, &moved).unwrap();
        fs::set_permissions(&moved, fs::Permissions::from_mode(0o700)).unwrap();
        symlink(&moved, &dir).unwrap();
        assert!(directory(&home).is_none());
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn emits_complete_objects_across_chunk_boundaries_and_ignores_heartbeats() {
        let wire = ": heartbeat\r\n\r\ndata: {\"id\":\"가\"}\r\n\r\ndata:{\"id\":2}\n\ndata:{}\n";
        for split in 0..=wire.len() {
            let mut received = Vec::new();
            let mut sse = Sse::default();
            let (a, b) = wire.as_bytes().split_at(split);
            for chunk in [a, b] {
                sse.push(chunk, |value| {
                    received.push(value);
                    Ok(())
                })
                .unwrap();
            }
            assert_eq!(received, [json!({"id":"가"}), json!({"id":2})], "split {split}");
        }
    }

    #[test]
    fn rejects_invalid_or_oversize_data_without_forwarding_it() {
        for input in ["data: null\n\n", "data: []\n\n", "data: x\n\n", "data:{}\ndata:{}\n\n"] {
            assert_eq!(Sse::default().push(input.as_bytes(), |_| panic!()), Err(EVENT_ERROR));
        }
        let mut sse = Sse::default();
        sse.push(&vec![b'x'; LINE_LIMIT], |_| panic!()).unwrap();
        assert_eq!(sse.push(b"x", |_| panic!()), Err(EVENT_ERROR));
    }

    #[tokio::test]
    async fn stop_waits_for_exclusive_stream_and_allows_restart() {
        let name = String::from("test-stream");
        let first = Stream::start(name.clone()).unwrap();
        assert!(Stream::start(name.clone()).is_err());
        let stop = webhook_stop(name.clone());
        tokio::pin!(stop);
        assert!(futures_util::poll!(&mut stop).is_pending());
        assert!(first.stop.has_changed().unwrap());
        assert!(Stream::start(name.clone()).is_err());
        drop(first);
        assert!(futures_util::poll!(&mut stop).is_ready());
        let second = Stream::start(name).unwrap();
        assert!(!second.stop.has_changed().unwrap());
    }
}
