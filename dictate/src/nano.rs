use ort::memory::Allocator;
use ort::session::{builder::GraphOptimizationLevel, Session, SessionInputValue, SessionOutputs};
use ort::tensor::TensorElementType;
use ort::value::{DynValue, Tensor, ValueType};
use rustfft::{num_complex::Complex, Fft, FftPlanner};
use std::{borrow::Cow, collections::HashMap, fs, path::Path, sync::Arc};

const BINS: usize = 128;
const FFT: usize = 512;
const SPECTRUM: usize = FFT / 2 + 1;
const WINDOW: usize = 400;
const HOP: usize = 160;
const DITHER: f32 = 1e-5;
const PREEMPHASIS: f32 = 0.97;
const EOS: i64 = 3;
const MAX_LENGTH: usize = 512;
const TOKENS_PER_SECOND: usize = 12;
const REPEATS: usize = 4;
const PROMPT: [i64; 5] = [13764, 7, 4, 5, 222];

pub fn language_token(tag: &str) -> i64 {
    match tag.split(['-', '_']).next().unwrap_or("").to_ascii_lowercase().as_str() {
        "ar" => 28,
        "de" => 76,
        "el" => 77,
        "en" => 62,
        "es" => 169,
        "fr" => 69,
        "it" => 97,
        "ja" => 98,
        "ko" => 110,
        "nl" => 60,
        "pl" => 148,
        "pt" => 149,
        "vi" => 194,
        "zh" => 50,
        _ => 21,
    }
}

pub struct Nano {
    encoder: Session,
    cache_init: Session,
    decoder: Session,
    window: Vec<f32>,
    mel: Vec<f32>,
    fft: Arc<dyn Fft<f32>>,
    pieces: Vec<Option<Vec<u8>>>,
    prompt: Vec<i64>,
}

fn session(path: &Path, threads: usize) -> Result<Session, String> {
    Session::builder()
        .and_then(|b| b.with_optimization_level(GraphOptimizationLevel::Level3))
        .and_then(|b| b.with_intra_threads(threads))
        .and_then(|b| b.with_inter_threads(1))
        .and_then(|b| b.commit_from_file(path))
        .map_err(|e| format!("{}: {e}", path.display()))
}

fn pieces(tokenizer: &str) -> Result<Vec<Option<Vec<u8>>>, String> {
    let json: serde_json::Value = serde_json::from_str(tokenizer).map_err(|e| e.to_string())?;
    let vocab = json["model"]["vocab"].as_object().ok_or("tokenizer.json has no vocab")?;
    let size = vocab.values().filter_map(|v| v.as_u64()).max().map_or(0, |m| m as usize + 1);
    let mut out: Vec<Option<Vec<u8>>> = vec![None; size];
    for (token, id) in vocab {
        let Some(id) = id.as_u64() else { continue };
        out[id as usize] = Some(match token.strip_prefix("<0x").and_then(|t| t.strip_suffix('>')).and_then(|h| u8::from_str_radix(h, 16).ok()) {
            Some(byte) if token.len() == 6 => vec![byte],
            _ => token.replace('\u{2581}', " ").into_bytes(),
        });
    }
    for added in json["added_tokens"].as_array().into_iter().flatten() {
        if let (Some(id), Some(true)) = (added["id"].as_u64(), added["special"].as_bool()) {
            if let Some(slot) = out.get_mut(id as usize) {
                *slot = None;
            }
        }
    }
    Ok(out)
}

fn canonical(name: &str) -> &str {
    name.strip_prefix("input.").or_else(|| name.strip_prefix("output.")).unwrap_or(name)
}

fn owned(mut outputs: SessionOutputs) -> HashMap<String, DynValue> {
    let names: Vec<String> = outputs.keys().map(str::to_string).collect();
    names.into_iter().filter_map(|n| outputs.remove(&n).map(|v| (canonical(&n).to_string(), v))).collect()
}

fn mask_tensor(ty: &ValueType, mask: &[bool]) -> Result<DynValue, String> {
    let shape = [1usize, mask.len()];
    let value = match ty {
        ValueType::Tensor { ty: TensorElementType::Int64, .. } => Tensor::from_array((shape, mask.iter().map(|&m| m as i64).collect::<Vec<_>>())).map(|t| t.into_dyn()),
        ValueType::Tensor { ty: TensorElementType::Int32, .. } => Tensor::from_array((shape, mask.iter().map(|&m| m as i32).collect::<Vec<_>>())).map(|t| t.into_dyn()),
        _ => Tensor::from_array((shape, mask.to_vec())).map(|t| t.into_dyn()),
    };
    value.map_err(|e| e.to_string())
}

fn mask_values(value: &DynValue) -> Result<Vec<bool>, String> {
    if let Ok((_, v)) = value.try_extract_tensor::<bool>() {
        return Ok(v.to_vec());
    }
    if let Ok((_, v)) = value.try_extract_tensor::<i32>() {
        return Ok(v.iter().map(|&x| x != 0).collect());
    }
    if let Ok((_, v)) = value.try_extract_tensor::<i64>() {
        return Ok(v.iter().map(|&x| x != 0).collect());
    }
    Err("the encoder's mask has an unexpected type".into())
}

fn empty_cache(ty: &ValueType) -> Result<DynValue, String> {
    let dims: Vec<i64> = ty.tensor_shape().map(|s| s.to_vec()).unwrap_or_default();
    let dim = |i: usize, or: usize| dims.get(i).copied().filter(|&d| d > 0).map_or(or, |d| d as usize);
    Tensor::<f32>::new(&Allocator::default(), [1usize, dim(1, 4), 0, dim(3, 128)]).map(|t| t.into_dyn()).map_err(|e| e.to_string())
}

fn budget(samples: usize, prompt: usize) -> usize {
    (16 + TOKENS_PER_SECOND * samples / 16_000).min(MAX_LENGTH - prompt)
}

fn looping(ids: &[i64]) -> Option<usize> {
    (1..=12).find_map(|span| {
        let need = span * REPEATS;
        let tail = ids.len().checked_sub(need).map(|at| &ids[at..])?;
        tail.chunks(span).all(|c| c == &tail[..span]).then(|| ids.len() - need + span)
    })
}

struct Rng(u64);

impl Rng {
    fn unit(&mut self) -> f32 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        ((self.0 >> 40) as f32 + 0.5) / (1u64 << 24) as f32
    }

    fn gauss(&mut self) -> f32 {
        (-2.0 * self.unit().ln()).sqrt() * (std::f32::consts::TAU * self.unit()).cos()
    }
}

impl Nano {
    pub fn load(dir: &Path, lang: &str) -> Result<Self, String> {
        let threads = std::thread::available_parallelism().map_or(4, |n| n.get()).clamp(1, 4);
        let tables: Vec<f32> = fs::read(dir.join("frontend.f32")).map_err(|e| e.to_string())?.as_chunks::<4>().0.iter().map(|b| f32::from_le_bytes(*b)).collect();
        if tables.len() != WINDOW + BINS * SPECTRUM {
            return Err("frontend.f32 has an unexpected size".into());
        }
        let tokenizer = fs::read_to_string(dir.join("tokenizer.json")).map_err(|e| e.to_string())?;
        let mut window = vec![0f32; FFT];
        let left = (FFT - WINDOW) / 2;
        window[left..left + WINDOW].copy_from_slice(&tables[..WINDOW]);
        Ok(Nano {
            encoder: session(&dir.join("encoder/model.onnx"), threads)?,
            cache_init: session(&dir.join("cache_init/model.onnx"), threads)?,
            decoder: session(&dir.join("decoder/model.onnx"), threads)?,
            window,
            mel: tables[WINDOW..].to_vec(),
            fft: FftPlanner::new().plan_fft_forward(FFT),
            pieces: pieces(&tokenizer)?,
            prompt: PROMPT.iter().copied().chain([language_token(lang)]).collect(),
        })
    }

    fn features(&self, samples: &[f32]) -> (Vec<f32>, Vec<bool>) {
        let n = samples.len();
        let valid = n / HOP;
        let frames = n / HOP + 1;
        let mut rng = Rng(0x9e37_79b9_7f4a_7c15 ^ n as u64);
        let mut x: Vec<f32> = samples.iter().map(|s| s + DITHER * rng.gauss()).collect();
        for i in (1..n).rev() {
            x[i] -= PREEMPHASIS * x[i - 1];
        }
        let pad = FFT / 2;
        let at = |i: usize| if i < pad || i - pad >= n { 0.0 } else { x[i - pad] };
        let mut values = vec![0f32; frames * BINS];
        let mut buf = vec![Complex::new(0f32, 0f32); FFT];
        let mut power = vec![0f32; SPECTRUM];
        for f in 0..frames {
            for (k, c) in buf.iter_mut().enumerate() {
                *c = Complex::new(at(f * HOP + k) * self.window[k], 0.0);
            }
            self.fft.process(&mut buf);
            for (p, c) in power.iter_mut().zip(&buf) {
                *p = c.norm_sqr();
            }
            for b in 0..BINS {
                let row = &self.mel[b * SPECTRUM..(b + 1) * SPECTRUM];
                let e: f32 = row.iter().zip(&power).map(|(m, p)| m * p).sum();
                values[f * BINS + b] = (e + 2f32.powi(-24)).ln();
            }
        }
        for b in 0..BINS {
            let mean = (0..valid).map(|f| values[f * BINS + b]).sum::<f32>() / valid as f32;
            let var = (0..valid).map(|f| (values[f * BINS + b] - mean).powi(2)).sum::<f32>() / (valid - 1) as f32;
            let sd = var.sqrt() + 1e-5;
            for f in 0..frames {
                let v = &mut values[f * BINS + b];
                *v = if f < valid { (*v - mean) / sd } else { 0.0 };
            }
        }
        (values, (0..frames).map(|f| f < valid).collect())
    }

    pub fn text(&mut self, samples: &[f32]) -> Result<String, String> {
        if samples.len() / HOP < 2 {
            return Ok(String::new());
        }
        let ids = self.decode(samples).map_err(|e| e.to_string())?;
        let bytes: Vec<u8> = ids.iter().filter_map(|&id| self.pieces.get(id as usize).and_then(Option::as_ref)).flatten().copied().collect();
        let text = String::from_utf8_lossy(&bytes);
        Ok(text.strip_prefix(' ').unwrap_or(&text).trim().to_string())
    }

    fn decode(&mut self, samples: &[f32]) -> Result<Vec<i64>, String> {
        let (values, mask) = self.features(samples);
        let frames = mask.len();
        let mut feed: HashMap<String, DynValue> = HashMap::new();
        feed.insert("input_features".into(), Tensor::from_array(([1usize, frames, BINS], values)).map_err(|e| e.to_string())?.into_dyn());
        let mask_ty = self.encoder.inputs.iter().find(|i| canonical(&i.name) == "attention_mask").map(|i| i.input_type.clone());
        if let Some(ty) = mask_ty {
            feed.insert("attention_mask".into(), mask_tensor(&ty, &mask)?);
        }
        let encoded = run(&mut self.encoder, &feed)?;
        let hidden = encoded.get("last_hidden_state").ok_or("the encoder gave no last_hidden_state")?;
        let enc_mask = encoded.get("attention_mask").ok_or("the encoder gave no attention_mask")?;
        let mut init: HashMap<String, &DynValue> = HashMap::new();
        init.insert("encoder_outputs.last_hidden_state".into(), hidden);
        init.insert("encoder_outputs.attention_mask".into(), enc_mask);
        let cross = run_ref(&mut self.cache_init, &init)?;
        let bias: Vec<f32> = mask_values(enc_mask)?.into_iter().map(|m| if m { 0.0 } else { -1e4 }).collect();
        let s = bias.len();
        let cross_bias = Tensor::from_array(([1usize, 1, 1, s], bias)).map_err(|e| e.to_string())?.into_dyn();
        drop(encoded);

        let mut past: HashMap<String, DynValue> = HashMap::new();
        for input in &self.decoder.inputs {
            if input.name.starts_with("past_key_values.") {
                past.insert(input.name.clone(), empty_cache(&input.input_type)?);
            }
        }
        let names: Vec<String> = self.decoder.inputs.iter().map(|i| i.name.clone()).collect();
        let mut tokens = self.prompt.clone();
        let mut position = 0i64;
        let mut out = Vec::new();
        for _ in 0..budget(samples.len(), self.prompt.len()) {
            let len = tokens.len();
            let ids = Tensor::from_array(([1usize, len], tokens.clone())).map_err(|e| e.to_string())?.into_dyn();
            let pos = Tensor::from_array(([1usize, len], (position..position + len as i64).collect::<Vec<_>>())).map_err(|e| e.to_string())?.into_dyn();
            let mut inputs: Vec<(Cow<str>, SessionInputValue)> = Vec::with_capacity(names.len());
            for name in &names {
                let value: SessionInputValue = match canonical(name) {
                    "input_ids" => (&ids).into(),
                    "position_ids" => (&pos).into(),
                    "cross_bias" => (&cross_bias).into(),
                    n if n.starts_with("past_key_values.") => past.get(name).ok_or_else(|| format!("no cache for {name}"))?.into(),
                    n => cross.get(n).ok_or_else(|| format!("the decoder wants {name}, which nothing gives"))?.into(),
                };
                inputs.push((Cow::Borrowed(name.as_str()), value));
            }
            let mut result = owned(self.decoder.run(inputs).map_err(|e| e.to_string())?);
            let logits = result.get("logits").ok_or("the decoder gave no logits")?;
            let (shape, data) = logits.try_extract_tensor::<f32>().map_err(|e| e.to_string())?;
            let vocab = *shape.last().ok_or("logits have no shape")? as usize;
            let last = &data[data.len() - vocab..];
            let next = last.iter().enumerate().max_by(|a, b| a.1.total_cmp(b.1)).map_or(EOS, |(i, _)| i as i64);
            if next == EOS {
                break;
            }
            out.push(next);
            if let Some(keep) = looping(&out) {
                out.truncate(keep);
                break;
            }
            position += len as i64;
            tokens = vec![next];
            for (name, value) in result.drain() {
                if let Some(rest) = name.strip_prefix("present.") {
                    past.insert(format!("past_key_values.{rest}"), value);
                }
            }
        }
        Ok(out)
    }
}

fn run(session: &mut Session, feed: &HashMap<String, DynValue>) -> Result<HashMap<String, DynValue>, String> {
    let refs: HashMap<String, &DynValue> = feed.iter().map(|(k, v)| (k.clone(), v)).collect();
    run_ref(session, &refs)
}

fn run_ref(session: &mut Session, feed: &HashMap<String, &DynValue>) -> Result<HashMap<String, DynValue>, String> {
    let names: Vec<String> = session.inputs.iter().map(|i| i.name.clone()).collect();
    let mut inputs: Vec<(Cow<str>, SessionInputValue)> = Vec::with_capacity(names.len());
    for name in &names {
        let value = feed.get(canonical(name)).or_else(|| feed.get(name.as_str())).ok_or_else(|| format!("nothing to give {name}"))?;
        inputs.push((Cow::Owned(name.clone()), (*value).into()));
    }
    Ok(owned(session.run(inputs).map_err(|e| e.to_string())?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn languages_map_to_their_prompt_tokens() {
        assert_eq!(language_token("ko-KR"), 110);
        assert_eq!(language_token("EN_gb"), 62);
        assert_eq!(language_token("ja"), 98);
        assert_eq!(language_token("ru-RU"), 21);
        assert_eq!(language_token(""), 21);
    }

    #[test]
    fn tokens_turn_back_into_text() {
        let tokenizer = r#"{"model":{"vocab":{"<|x|>":0,"▁안녕":1,"<0xEC>":2,"<0x9A>":3,"<0x94>":4,"!":5}},"added_tokens":[{"id":0,"special":true}]}"#;
        let p = pieces(tokenizer).unwrap();
        assert!(p[0].is_none());
        let bytes: Vec<u8> = [0usize, 1, 2, 3, 4, 5].iter().filter_map(|&i| p[i].as_ref()).flatten().copied().collect();
        assert_eq!(String::from_utf8(bytes).unwrap(), " 안녕요!");
    }

    #[test]
    fn a_loop_is_cut_back_to_its_first_turn() {
        assert_eq!(looping(&[1, 2, 3]), None);
        assert_eq!(looping(&[9, 5, 5, 5, 5]), Some(2));
        assert_eq!(looping(&[9, 1, 2, 1, 2, 1, 2]), None);
        assert_eq!(looping(&[9, 1, 2, 1, 2, 1, 2, 1, 2]), Some(3));
        assert_eq!(looping(&[1, 2, 3, 4, 5, 6, 7, 1, 2, 3, 4, 5, 6, 7]), None);
    }

    #[test]
    fn a_short_stretch_gets_a_short_budget() {
        assert_eq!(budget(16_000, 6), 28);
        assert_eq!(budget(20 * 16_000, 6), 256);
        assert_eq!(budget(60 * 16_000, 6), 506);
    }

    #[test]
    fn noise_is_close_to_unit_gaussian() {
        let mut rng = Rng(42);
        let v: Vec<f32> = (0..20_000).map(|_| rng.gauss()).collect();
        let mean = v.iter().sum::<f32>() / v.len() as f32;
        let var = v.iter().map(|x| (x - mean).powi(2)).sum::<f32>() / v.len() as f32;
        assert!(mean.abs() < 0.05 && (var - 1.0).abs() < 0.05, "{mean} {var}");
    }
}
