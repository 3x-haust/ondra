use ort::execution_providers::CPUExecutionProvider;
use ort::session::builder::GraphOptimizationLevel;
use ort::session::Session;
use ort::value::Value;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use tauri::AppHandle;
use tokenizers::{AddedToken, Encoding, PaddingParams, PaddingStrategy, Tokenizer, TruncationParams};

const REPO: &str = "intfloat/multilingual-e5-small";
const MAX_TOKENS: usize = 512;
const BATCH: usize = 16;

struct Embedder {
    session: Session,
    tokenizer: Tokenizer,
    type_ids: bool,
}

fn read_json(p: PathBuf) -> Result<serde_json::Value, String> {
    let b = std::fs::read(&p).map_err(|e| e.to_string())?;
    serde_json::from_slice(&b).map_err(|e| e.to_string())
}

fn added_token(v: &serde_json::Value) -> Option<AddedToken> {
    if let Some(s) = v.as_str() {
        return Some(AddedToken { content: s.into(), special: true, ..Default::default() });
    }
    Some(AddedToken {
        content: v.get("content")?.as_str()?.into(),
        special: true,
        single_word: v["single_word"].as_bool().unwrap_or(false),
        lstrip: v["lstrip"].as_bool().unwrap_or(false),
        rstrip: v["rstrip"].as_bool().unwrap_or(false),
        normalized: v["normalized"].as_bool().unwrap_or(false),
    })
}

fn matrix(enc: &[Encoding], cols: usize, f: impl Fn(&Encoding) -> &[u32]) -> Result<ndarray::Array2<i64>, String> {
    let flat: Vec<i64> = enc.iter().flat_map(|e| f(e).iter().map(|&x| x as i64)).collect();
    ndarray::Array2::from_shape_vec((enc.len(), cols), flat).map_err(|e| e.to_string())
}

impl Embedder {
    fn load(cache: &Path) -> Result<Self, String> {
        let api = hf_hub::api::sync::ApiBuilder::new()
            .with_cache_dir(cache.to_path_buf())
            .with_progress(false)
            .build()
            .map_err(|e| e.to_string())?;
        let repo = api.model(REPO.to_string());
        let get = |f: &str| repo.get(f).map_err(|e| e.to_string());
        let model = get("onnx/model.onnx")?;
        let config = read_json(get("config.json")?)?;
        let tok_config = read_json(get("tokenizer_config.json")?)?;
        let special = read_json(get("special_tokens_map.json")?)?;
        let mut tokenizer = Tokenizer::from_file(get("tokenizer.json")?).map_err(|e| e.to_string())?;
        let model_max = tok_config["model_max_length"].as_f64().unwrap_or(MAX_TOKENS as f64) as f32 as usize;
        tokenizer
            .with_padding(Some(PaddingParams {
                strategy: PaddingStrategy::BatchLongest,
                pad_token: tok_config["pad_token"].as_str().unwrap_or("<pad>").into(),
                pad_id: config["pad_token_id"].as_u64().unwrap_or(0) as u32,
                ..Default::default()
            }))
            .with_truncation(Some(TruncationParams { max_length: MAX_TOKENS.min(model_max), ..Default::default() }))
            .map_err(|e| e.to_string())?;
        if let Some(map) = special.as_object() {
            let tokens: Vec<AddedToken> = map.values().filter_map(added_token).collect();
            tokenizer.add_special_tokens(&tokens);
        }
        let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4);
        let session = Session::builder()
            .and_then(|b| b.with_execution_providers([CPUExecutionProvider::default().build()]))
            .and_then(|b| b.with_optimization_level(GraphOptimizationLevel::Level3))
            .and_then(|b| b.with_intra_threads(threads))
            .and_then(|b| b.with_memory_pattern(false))
            .and_then(|b| b.with_config_entry("session.intra_op.allow_spinning", "0"))
            .and_then(|b| b.commit_from_file(model))
            .map_err(|e| e.to_string())?;
        let type_ids = session.inputs.iter().any(|i| i.name == "token_type_ids");
        Ok(Self { session, tokenizer, type_ids })
    }

    fn embed(&self, texts: &[String]) -> Result<Vec<Vec<f32>>, String> {
        let mut order: Vec<usize> = (0..texts.len()).collect();
        order.sort_by_key(|&i| texts[i].len());
        let mut out = vec![Vec::new(); texts.len()];
        for chunk in order.chunks(BATCH) {
            let batch: Vec<&str> = chunk.iter().map(|&i| texts[i].as_str()).collect();
            let enc = self.tokenizer.encode_batch(batch, true).map_err(|e| e.to_string())?;
            let cols = enc.first().map(|e| e.len()).unwrap_or(0);
            let mask = matrix(&enc, cols, |e| e.get_attention_mask())?;
            let ids = matrix(&enc, cols, |e| e.get_ids())?;
            let mut inputs = ort::inputs![
                "input_ids" => Value::from_array(ids)?,
                "attention_mask" => Value::from_array(mask.clone())?,
            ]
            .map_err(|e| e.to_string())?;
            if self.type_ids {
                let types = Value::from_array(matrix(&enc, cols, |e| e.get_type_ids())?).map_err(|e| e.to_string())?;
                inputs.push(("token_type_ids".into(), types.into()));
            }
            let res = self.session.run(inputs).map_err(|e| e.to_string())?;
            let hidden = if res.len() == 1 { &res[0] } else { &res["last_hidden_state"] };
            let hidden = hidden.try_extract_tensor::<f32>().map_err(|e| e.to_string())?;
            let dim = hidden.shape()[2];
            for (r, &i) in chunk.iter().enumerate() {
                let mut v = vec![0f32; dim];
                let mut n = 0f32;
                for t in 0..cols {
                    if mask[[r, t]] == 0 {
                        continue;
                    }
                    n += 1.0;
                    for (d, x) in v.iter_mut().enumerate() {
                        *x += hidden[[r, t, d]];
                    }
                }
                let n = if n == 0.0 { 1.0 } else { n };
                v.iter_mut().for_each(|x| *x /= n);
                out[i] = v;
            }
        }
        Ok(out)
    }
}

fn slot() -> &'static Mutex<Option<Embedder>> {
    static M: OnceLock<Mutex<Option<Embedder>>> = OnceLock::new();
    M.get_or_init(|| Mutex::new(None))
}

static LAST_USE: AtomicU64 = AtomicU64::new(0);
const IDLE_SECS: u64 = 180;

fn now_secs() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn load(app: &AppHandle) -> Result<(), String> {
    LAST_USE.store(now_secs(), Ordering::Relaxed);
    let mut g = slot().lock().map_err(|e| e.to_string())?;
    if g.is_none() {
        let dir = crate::engine::data_dir(app).join("models");
        let _ = std::fs::create_dir_all(&dir);
        let m = Embedder::load(&dir).map_err(|e| format!("임베딩 모델을 불러오지 못했어요: {e}"))?;
        *g = Some(m);
        std::thread::spawn(|| loop {
            std::thread::sleep(std::time::Duration::from_secs(30));
            if now_secs().saturating_sub(LAST_USE.load(Ordering::Relaxed)) < IDLE_SECS {
                continue;
            }
            let Ok(mut g) = slot().try_lock() else { continue };
            if now_secs().saturating_sub(LAST_USE.load(Ordering::Relaxed)) < IDLE_SECS {
                continue;
            }
            *g = None;
            return;
        });
    }
    Ok(())
}

#[tauri::command]
pub async fn embed_texts(app: AppHandle, texts: Vec<String>, query: Option<bool>) -> Result<Vec<Vec<f32>>, String> {
    if texts.is_empty() {
        return Ok(vec![]);
    }
    let tag = if query.unwrap_or(false) { "query: " } else { "passage: " };
    let texts: Vec<String> = texts.into_iter().map(|t| format!("{tag}{t}")).collect();
    tauri::async_runtime::spawn_blocking(move || {
        load(&app)?;
        let g = slot().lock().map_err(|e| e.to_string())?;
        let m = g.as_ref().ok_or("no model")?;
        let mut out = m.embed(&texts)?;
        LAST_USE.store(now_secs(), Ordering::Relaxed);
        for v in out.iter_mut() {
            let n = v.iter().map(|x| x * x).sum::<f32>().sqrt();
            if n > 0.0 {
                v.iter_mut().for_each(|x| *x /= n);
            }
        }
        Ok(out)
    })
    .await
    .map_err(|e| e.to_string())?
}
