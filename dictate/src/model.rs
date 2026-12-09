use flate2::read::GzDecoder;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{BufWriter, Read, Write},
    path::{Path, PathBuf},
    time::Duration,
};

const REPO: &str = "https://huggingface.co/whisperian/cohere-transcribe-2.0-nano-onnx/resolve/0f160e8363f4febc59b4d8524a12239995f25b5f";
const FOLDER: &str = "cohere-transcribe-2.0-nano";
const RETIRED: [&str; 1] = ["sense-voice-2024-07-17"];
const BLOCK: usize = 1 << 20;

struct Packed {
    asset: &'static str,
    size: u64,
    sha256: &'static str,
}

struct Part {
    name: &'static str,
    size: u64,
    sha256: &'static str,
    packed: Option<Packed>,
}

impl Part {
    fn asset(&self) -> (&'static str, u64, &'static str) {
        match &self.packed {
            Some(p) => (p.asset, p.size, p.sha256),
            None => (self.name, self.size, self.sha256),
        }
    }
}

const PARTS: [Part; 8] = [
    Part { name: "encoder/model.onnx", size: 524_810, sha256: "b691c5c0c0c446a8fd6b44de428eff7041c0f49ca06c86ccb7fd0f9b5effaa33", packed: None },
    Part {
        name: "encoder/model.onnx.data",
        size: 339_908_608,
        sha256: "1d7d711fcf022efc109bc9bc76b683fb4dba174cc4af4b61cfe3155ff1b0b8f1",
        packed: Some(Packed { asset: "encoder/model.onnx.data.bsgz", size: 205_877_976, sha256: "c1bbe19608d61f0296c2c3e54b7423e68ead2a347bef7350dd688d5f434d4ea9" }),
    },
    Part { name: "cache_init/model.onnx", size: 11_955, sha256: "a890b3b7f34edc7a721852155380418f3cc95c8f88204c07a4005aa8756b7888", packed: None },
    Part {
        name: "cache_init/model.onnx.data",
        size: 4_874_240,
        sha256: "dd3593f02f13bdce47c0c2be0ec510dc55cc22c811b76e6c7292ec7f773187ab",
        packed: Some(Packed { asset: "cache_init/model.onnx.data.bsgz", size: 4_206_269, sha256: "95a43b7152f665fe9616e9fa5886bed9f3ed9b69bb99b214d4b811c4d2213cc6" }),
    },
    Part { name: "decoder/model.onnx", size: 235_381, sha256: "29a52b7c228dce41c68e9ca404449d29de05280aa237fe48c3ce655a6de3a8fa", packed: None },
    Part {
        name: "decoder/model.onnx.data",
        size: 142_659_584,
        sha256: "71b41f9a8fc277cb8a7b84960341ade869e37b64f9707d37a914aab3163d3ae6",
        packed: Some(Packed { asset: "decoder/model.onnx.data.bsgz", size: 70_880_047, sha256: "eedfd7c657c4ac80c3d81348776754c6d99d62d7480e07b7f0394064800c6225" }),
    },
    Part { name: "frontend.f32", size: 133_184, sha256: "9146ac7cbdcc9daa9d28e4ef7ee9959b44a6990a30e8af2698ead4ab49176f9f", packed: None },
    Part { name: "tokenizer.json", size: 1_816_684, sha256: "e1d0e811976d86979b8d4320d26b52c626b45588b1d9bb39846613bdb054fee5", packed: None },
];

pub fn ensure(models: &Path, progress: &mut dyn FnMut(f64)) -> Result<PathBuf, String> {
    for old in RETIRED {
        let _ = fs::remove_dir_all(models.join(old));
    }
    let dir = models.join(FOLDER);
    let missing: Vec<&Part> = PARTS.iter().filter(|p| fs::metadata(dir.join(p.name)).map(|m| m.len()).ok() != Some(p.size)).collect();
    if missing.is_empty() {
        return Ok(dir);
    }
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .user_agent(concat!("ondra-dictate/", env!("CARGO_PKG_VERSION")))
        .timeout_connect(Some(Duration::from_secs(20)))
        .timeout_recv_response(Some(Duration::from_secs(60)))
        .build()
        .into();
    let total: u64 = missing.iter().map(|p| p.asset().1).sum();
    let mut before = 0;
    for p in missing {
        let (asset, size, sha256) = p.asset();
        let file = dir.join(p.name);
        if let Some(parent) = file.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let part = dir.join(format!("{asset}.part"));
        let mut report = |have: u64| progress((before + have) as f64 / total as f64);
        download(&agent, asset, size, sha256, &part, &mut report)?;
        match &p.packed {
            None => fs::rename(&part, &file).map_err(|e| e.to_string())?,
            Some(_) => {
                let out = dir.join(format!("{}.unpacking", p.name));
                let unpacked = unpack(&part, &out, p.size, p.sha256);
                let _ = fs::remove_file(&part);
                if let Err(e) = unpacked {
                    let _ = fs::remove_file(&out);
                    return Err(e);
                }
                fs::rename(&out, &file).map_err(|e| e.to_string())?;
            }
        }
        before += size;
    }
    Ok(dir)
}

fn unshuffle(block: &[u8], out: &mut Vec<u8>) {
    out.clear();
    let aligned = block.len() / 4 * 4;
    let lane = aligned / 4;
    for i in 0..lane {
        out.extend_from_slice(&[block[i], block[lane + i], block[2 * lane + i], block[3 * lane + i]]);
    }
    out.extend_from_slice(&block[aligned..]);
}

fn unpack(packed: &Path, out: &Path, size: u64, sha256: &str) -> Result<(), String> {
    let mut input = GzDecoder::new(File::open(packed).map_err(|e| e.to_string())?);
    let mut output = BufWriter::new(File::create(out).map_err(|e| e.to_string())?);
    let mut hash = Sha256::new();
    let mut block = vec![0u8; BLOCK];
    let mut restored = Vec::with_capacity(BLOCK);
    let mut left = size;
    while left > 0 {
        let n = (left as usize).min(BLOCK);
        input.read_exact(&mut block[..n]).map_err(|e| format!("unpacking {}: {e}", packed.display()))?;
        unshuffle(&block[..n], &mut restored);
        output.write_all(&restored).map_err(|e| e.to_string())?;
        hash.update(&restored);
        left -= n as u64;
    }
    if input.read(&mut [0u8; 1]).map_err(|e| e.to_string())? != 0 {
        return Err(format!("{} holds more than expected", packed.display()));
    }
    output.flush().map_err(|e| e.to_string())?;
    if hex(hash) == sha256 {
        Ok(())
    } else {
        Err(format!("checksum mismatch for {}", out.display()))
    }
}

fn download(agent: &ureq::Agent, asset: &str, size: u64, sha256: &str, part: &Path, progress: &mut dyn FnMut(u64)) -> Result<(), String> {
    let mut fresh = false;
    loop {
        fetch(agent, asset, size, part, progress)?;
        match verify(part, sha256) {
            Ok(()) => return Ok(()),
            Err(e) => {
                let _ = fs::remove_file(part);
                if fresh {
                    return Err(e);
                }
                fresh = true;
            }
        }
    }
}

fn fetch(agent: &ureq::Agent, asset: &str, size: u64, part: &Path, progress: &mut dyn FnMut(u64)) -> Result<(), String> {
    let mut have = fs::metadata(part).map(|m| m.len()).unwrap_or(0);
    if have > size {
        let _ = fs::remove_file(part);
        have = 0;
    }
    if have == size {
        return Ok(());
    }
    let mut req = agent.get(format!("{REPO}/{asset}"));
    if have > 0 {
        req = req.header("Range", format!("bytes={have}-"));
    }
    let res = match req.call() {
        Ok(res) => res,
        Err(ureq::Error::StatusCode(416)) => {
            let _ = fs::remove_file(part);
            return Err("range not satisfiable".into());
        }
        Err(e) => return Err(e.to_string()),
    };
    let append = match res.status().as_u16() {
        206 if have > 0 => true,
        200 => false,
        s => return Err(format!("HTTP {s}")),
    };
    if !append {
        have = 0;
    }
    let mut file = OpenOptions::new().create(true).write(true).append(append).truncate(!append).open(part).map_err(|e| e.to_string())?;
    let mut body = res.into_body().into_reader();
    let mut buf = vec![0u8; 1 << 16];
    loop {
        let n = body.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        file.write_all(&buf[..n]).map_err(|e| e.to_string())?;
        have += n as u64;
        if have > size {
            drop(file);
            let _ = fs::remove_file(part);
            return Err("more bytes than expected".into());
        }
        progress(have);
    }
    file.flush().map_err(|e| e.to_string())
}

fn hex(hash: Sha256) -> String {
    hash.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

fn verify(path: &Path, sha256: &str) -> Result<(), String> {
    let mut file = File::open(path).map_err(|e| e.to_string())?;
    let mut hash = Sha256::new();
    let mut buf = vec![0u8; 1 << 16];
    loop {
        let n = file.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hash.update(&buf[..n]);
    }
    if hex(hash) == sha256 {
        Ok(())
    } else {
        Err(format!("checksum mismatch for {}", path.display()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{write::GzEncoder, Compression};

    fn scratch(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ondra-dictate-{tag}-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_part_is_checked_against_its_sha256() {
        let dir = scratch("test");
        let file = dir.join("abc");
        fs::write(&file, b"abc").unwrap();
        assert!(verify(&file, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad").is_ok());
        assert!(verify(&file, &"0".repeat(64)).is_err());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_model_already_there_downloads_nothing_and_the_old_one_goes() {
        let dir = scratch("here");
        let folder = dir.join(FOLDER);
        for p in &PARTS {
            let file = folder.join(p.name);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            File::create(file).unwrap().set_len(p.size).unwrap();
        }
        fs::create_dir_all(dir.join(RETIRED[0])).unwrap();
        let mut called = false;
        assert_eq!(ensure(&dir, &mut |_| called = true).unwrap(), folder);
        assert!(!called);
        assert!(!dir.join(RETIRED[0]).exists());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn packed_weights_come_back_byte_for_byte() {
        let dir = scratch("unpack");
        let original: Vec<u8> = (0..BLOCK + 4099).map(|i| (i * 31 % 251) as u8).collect();
        let mut shuffled = Vec::new();
        for block in original.chunks(BLOCK) {
            let aligned = block.len() / 4 * 4;
            for lane in 0..4 {
                shuffled.extend(block[..aligned].iter().skip(lane).step_by(4));
            }
            shuffled.extend_from_slice(&block[aligned..]);
        }
        let mut gz = GzEncoder::new(Vec::new(), Compression::fast());
        gz.write_all(&shuffled).unwrap();
        let packed = dir.join("w.bsgz");
        fs::write(&packed, gz.finish().unwrap()).unwrap();
        let mut hash = Sha256::new();
        hash.update(&original);
        let out = dir.join("w");
        unpack(&packed, &out, original.len() as u64, &hex(hash)).unwrap();
        assert_eq!(fs::read(&out).unwrap(), original);
        assert!(unpack(&packed, &out, original.len() as u64, &"0".repeat(64)).is_err());
        let _ = fs::remove_dir_all(dir);
    }
}
