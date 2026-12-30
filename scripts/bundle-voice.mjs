import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { closeSync, copyFileSync, existsSync, openSync, readFileSync, readSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { files, pack } from "./components.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
export const VOICE_MODELS = JSON.parse(readFileSync(join(root, "scripts/voice-models.json"), "utf8"));
const RUNTIME = ["python", "transport", "telegram"];
const HELPERS = ["window_frames.swift", "lab_share.swift", "call_audio.swift", "native_call.swift", "lab_media.py", "lab_dialog.py", "lab_presence.py",
  "lab_camera.py", "lab_computer.py", "discord_live.py", "phone_call.py", "telegram_voice.py", "pet_call.py", "pet_ears.swift", "tests/lab_call_test.py", "tests/phone_call_test.py", "tests/pet_call_test.py"];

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

export function remoteModel({ name, url, files }) {
  const sha256 = createHash("sha256").update(files.map((f) => `${f.path}\0${f.size}\0${f.sha256}\n`).join("")).digest("hex");
  return { name, version: `1-${sha256.slice(0, 12)}`, sha256, size: files.reduce((n, f) => n + f.size, 0), url, files, lazy: true };
}

export function packVoice({ log = () => {} } = {}) {
  const source = voiceSource();
  if (!existsSync(join(source, "python/bin/python3.13")))
    throw new Error(`voice assets not found at ${source}: set ONDRA_VOICE_ASSETS to a folder with python and transport`);
  const signer = process.env.APPLE_SIGNING_IDENTITY || "-";
  const helpers = join(root, "src-tauri/helpers");
  const recipe = [
    ["prepare-voice.sh", join(root, "scripts/prepare-voice.sh")],
    ["telegram-dependencies.md", join(root, "docs/telegram-dependencies.md")],
    ["voice-dependencies.md", join(root, "docs/voice-dependencies.md")],
    ...tree(join(root, "docs"), "licenses"),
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
  return [runtime, ...VOICE_MODELS.map(remoteModel)];
}
