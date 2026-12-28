use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Shape {
    pub width: u32,
    pub height: u32,
    pub seconds: u64,
}

#[derive(Default)]
pub struct Clip {
    pub shape: Option<Shape>,
    pub cover: Option<Vec<u8>>,
}

const MOST_HEAD: u64 = 32 * 1024 * 1024;

fn be32(b: &[u8], at: usize) -> Option<u32> {
    b.get(at..at + 4).map(|x| u32::from_be_bytes([x[0], x[1], x[2], x[3]]))
}

fn be64(b: &[u8], at: usize) -> Option<u64> {
    Some(((be32(b, at)? as u64) << 32) | be32(b, at + 4)? as u64)
}

fn inside<'a>(mut b: &'a [u8], kind: &[u8; 4]) -> Vec<&'a [u8]> {
    let mut out = Vec::new();
    while let Some(size) = be32(b, 0) {
        let (head, size) = match size {
            0 => (8, b.len()),
            1 => (16, be64(b, 8).unwrap_or(0) as usize),
            n => (8, n as usize),
        };
        if size < head || size > b.len() {
            break;
        }
        if &b[4..8] == kind {
            out.push(&b[head..size]);
        }
        b = &b[size..];
    }
    out
}

fn head_of(path: &Path) -> Option<Vec<u8>> {
    let mut f = std::fs::File::open(path).ok()?;
    let end = f.metadata().ok()?.len();
    let mut at = 0u64;
    while at + 8 <= end {
        f.seek(SeekFrom::Start(at)).ok()?;
        let mut h = [0u8; 16];
        let got = f.read(&mut h).ok()?;
        let (head, size) = match be32(&h[..got], 0)? {
            0 => (8, end - at),
            1 => (16, be64(&h[..got], 8)?),
            n => (8, n as u64),
        };
        if size < head || size > end - at {
            return None;
        }
        if h.get(4..8)? == b"moov" {
            if size > MOST_HEAD {
                return None;
            }
            f.seek(SeekFrom::Start(at + head)).ok()?;
            let mut body = vec![0u8; (size - head) as usize];
            f.read_exact(&mut body).ok()?;
            return Some(body);
        }
        at += size;
    }
    None
}

pub fn shape_in(moov: &[u8]) -> Option<Shape> {
    let mvhd = *inside(moov, b"mvhd").first()?;
    let (scale, length) = if *mvhd.first()? == 1 { (be32(mvhd, 20)?, be64(mvhd, 24)?) } else { (be32(mvhd, 12)?, be32(mvhd, 16)? as u64) };
    let (width, height) = inside(moov, b"trak").into_iter().find_map(|trak| {
        let tkhd = *inside(trak, b"tkhd").first()?;
        let n = tkhd.len().checked_sub(44)?;
        let (w, h) = (be32(tkhd, n + 36)? >> 16, be32(tkhd, n + 40)? >> 16);
        let turned = be32(tkhd, n)? == 0 && be32(tkhd, n + 16)? == 0;
        (w > 0 && h > 0).then_some(if turned { (h, w) } else { (w, h) })
    })?;
    Some(Shape { width, height, seconds: (length + scale as u64 / 2) / (scale.max(1) as u64) })
}

pub async fn read(path: &Path) -> Clip {
    let from = path.to_path_buf();
    let shape = tauri::async_runtime::spawn_blocking(move || head_of(&from).and_then(|m| shape_in(&m))).await.ok().flatten();
    Clip { shape, cover: cover(path).await }
}

#[cfg(target_os = "macos")]
async fn cover(path: &Path) -> Option<Vec<u8>> {
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).ok()?.as_nanos();
    let dir = std::env::temp_dir().join(format!("ondra-cover-{}-{stamp}", std::process::id()));
    tokio::fs::create_dir(&dir).await.ok()?;
    let made = drawn(path, &dir).await;
    let _ = tokio::fs::remove_dir_all(&dir).await;
    made
}

#[cfg(target_os = "macos")]
async fn drawn(path: &Path, dir: &Path) -> Option<Vec<u8>> {
    ran(tokio::process::Command::new("/usr/bin/qlmanage").args(["-t", "-s", "320", "-o"]).arg(dir).arg(path)).await?;
    let png = dir.join(format!("{}.png", path.file_name()?.to_str()?));
    let jpg = dir.join("cover.jpg");
    ran(tokio::process::Command::new("/usr/bin/sips").args(["-s", "format", "jpeg", "-Z", "320"]).arg(&png).arg("--out").arg(&jpg)).await?;
    tokio::fs::read(&jpg).await.ok().filter(|b| !b.is_empty() && b.len() <= 200 * 1024)
}

#[cfg(target_os = "macos")]
async fn ran(cmd: &mut tokio::process::Command) -> Option<()> {
    let done = cmd.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).kill_on_drop(true).status();
    tokio::time::timeout(std::time::Duration::from_secs(10), done).await.ok()?.ok()?.success().then_some(())
}

#[cfg(not(target_os = "macos"))]
async fn cover(_path: &Path) -> Option<Vec<u8>> {
    None
}

#[cfg(test)]
mod tests {
    use super::{shape_in, Shape};

    fn atom(kind: &[u8; 4], body: &[u8]) -> Vec<u8> {
        [&(body.len() as u32 + 8).to_be_bytes()[..], kind, body].concat()
    }

    fn track(w: u32, h: u32, turned: bool) -> Vec<u8> {
        let one = 0x0001_0000u32;
        let m = if turned { [0, one, 0, one, 0, 0, 0, 0, 0x4000_0000] } else { [one, 0, 0, 0, one, 0, 0, 0, 0x4000_0000] };
        let mut b = vec![0u8; 40];
        for x in m.into_iter().chain([w << 16, h << 16]) {
            b.extend(x.to_be_bytes());
        }
        atom(b"trak", &atom(b"tkhd", &b))
    }

    fn movie(tracks: &[Vec<u8>]) -> Vec<u8> {
        let mut head = vec![0u8; 12];
        head.extend(1000u32.to_be_bytes());
        head.extend(59_542u32.to_be_bytes());
        [atom(b"mvhd", &head), tracks.concat()].concat()
    }

    #[test]
    fn a_video_tells_its_size_and_length_past_its_sound_track() {
        assert_eq!(shape_in(&movie(&[track(0, 0, false), track(1080, 1920, false)])), Some(Shape { width: 1080, height: 1920, seconds: 60 }));
    }

    #[test]
    fn a_phone_video_kept_sideways_is_told_upright() {
        assert_eq!(shape_in(&movie(&[track(1920, 1080, true)])).map(|s| (s.width, s.height)), Some((1080, 1920)));
    }

    #[test]
    fn a_broken_video_tells_nothing() {
        assert_eq!(shape_in(&[0, 0, 0, 200, b'm', b'v', b'h', b'd']), None);
        assert_eq!(shape_in(&movie(&[])), None);
    }

    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn a_real_video_gets_a_cover() {
        let Ok(path) = std::env::var("ONDRA_TEST_VIDEO") else { return };
        let clip = super::read(std::path::Path::new(&path)).await;
        assert!(clip.shape.is_some_and(|s| s.width > 0 && s.seconds > 0), "{:?}", clip.shape);
        assert!(clip.cover.is_some_and(|c| c.starts_with(&[0xff, 0xd8])));
    }
}
