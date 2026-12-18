import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { closeSync, copyFileSync, existsSync, openSync, readSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { files, pack } from "./components.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
export const VOICE_MODELS = [
  { name: "voice-tts", dir: "model" },
  { name: "voice-asr", dir: "qwen-asr" },
  { name: "voice-whisper", dir: "whisper" },
];
const RUNTIME = ["python", "transport", "telegram"];
const HELPERS = ["window_frames.swift", "lab_share.swift", "call_audio.swift", "native_call.swift", "lab_media.py", "lab_dialog.py", "lab_presence.py",
  "lab_camera.py", "lab_computer.py", "discord_live.py", "phone_call.py", "telegram_voice.py", "tests/lab_call_test.py", "tests/phone_call_test.py"];

export const voiceSource = () => process.env.ONDRA_VOICE_ASSETS ?? join(homedir(), "Applications/Ondra Lab.app/Contents/Resources/lab-voice");

export function contentHash(paths) {
  const h = createHash("sha256");
  const buf = Buffer.alloc(1 << 20);
  for (const [label, path] of paths) {
    h.update(label).update("\0");
    const fd = openSync(path, "r");
    try {
      for (let n; (n = readSync(fd, buf, 0, buf.length, null)) > 0; ) h.update(buf.subarray(0, n));
    } finally {
      closeSync(fd);
    }
    h.update("\0");
  }
  return h.digest("hex").slice(0, 12);
}

const tree = (base, dir) => (existsSync(join(base, dir)) ? files(join(base, dir)).map((f) => [`${dir}/${f}`, join(base, dir, f)]) : []);
const clone = (from) => (dir) => execFileSync("/bin/cp", ["-cR", `${from}/.`, dir]);

export function packVoice({ log = () => {} } = {}) {
  const source = voiceSource();
  if (!existsSync(join(source, "python/bin/python3.13")))
    throw new Error(`voice assets not found at ${source}: set ONDRA_VOICE_ASSETS to a folder with python, transport, model, qwen-asr and whisper`);
  const signer = process.env.APPLE_SIGNING_IDENTITY || "-";
  const helpers = join(root, "src-tauri/helpers");
  const recipe = [
    ["prepare-voice.sh", join(root, "scripts/prepare-voice.sh")],
    ["telegram-dependencies.md", join(root, "docs/telegram-dependencies.md")],
    ...HELPERS.map((f) => [`helpers/${f}`, join(helpers, f)]),
    ...RUNTIME.flatMap((dir) => tree(source, dir)),
  ];
  const runtime = pack({
    name: "voice",
    version: `1-${contentHash(recipe)}`,
    lazy: true,
    log,
    fill: (dir) => {
      rmSync(dir, { recursive: true, force: true });
      execFileSync("bash", [join(root, "scripts/prepare-voice.sh"), source, dir, signer, join(source, "telegram")], {
        env: { ...process.env, ONDRA_VOICE_RUNTIME_ONLY: "1" },
        stdio: "inherit",
      });
      if (existsSync(join(dir, "telegram"))) copyFileSync(join(root, "docs/telegram-dependencies.md"), join(dir, "telegram-dependencies.md"));
    },
  });
  const models = VOICE_MODELS.map(({ name, dir }) => {
    const from = join(source, dir);
    if (!existsSync(join(from, "config.json"))) throw new Error(`voice model ${dir} not found in ${source}`);
    return pack({ name, version: `1-${contentHash(files(from).map((f) => [f, join(from, f)]))}`, lazy: true, log, fill: clone(from) });
  });
  return [runtime, ...models];
}

