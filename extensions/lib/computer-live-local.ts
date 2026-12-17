import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { directions, unsafeLiveLabel, VisionUnavailable, type Decision, type LiveOptions, type LiveSample, type FrameModel } from "./computer-live";

const here = dirname(fileURLToPath(import.meta.url));
const component = "live-vision-v1";
const revision = "9c4f5209e57b31f4b9dfba735de3fb983739c9cc";
const worker = join(here, "live_vision.py");
const bundledRoot = join(homedir(), "Library", "Application Support", "dev.3xhaust.ondra", "components", component);

export function visionRoot() {
  if (process.platform !== "darwin" || process.arch !== "arm64" || !existsSync(worker)) return;
  const roots = [bundledRoot];
  if (basename(dirname(here)) === "extensions") roots.unshift(join(here, "../../src-tauri/target", component));
  for (const root of roots) {
    try {
      const info = JSON.parse(readFileSync(join(root, "ready.json"), "utf8"));
      if (info.format === 1 && info.revision === revision && [
        "venv/bin/python", "model/model.safetensors", "model/config.json", "model/tokenizer.json", "model/model.safetensors.index.json",
      ].every(name => existsSync(join(root, name)))) return root;
    } catch { }
  }
}

type Pending = { frame: number; numbered: boolean; resolve: (decision: Decision) => void; reject: (error: Error) => void };

export class LocalVision implements FrameModel {
  private child?: ChildProcess;
  private startup?: Promise<void>;
  private light = false;
  private ready?: () => void;
  private reject?: (error: Error) => void;
  private pending?: Pending;
  private options?: LiveOptions;
  private off?: () => void;
  private timer?: ReturnType<typeof setTimeout>;
  private timeout?: ReturnType<typeof setTimeout>;

  private readonly reading: boolean;

  constructor(private readonly root: string) {
    this.reading = ["det.onnx", "en.onnx", "en.yml", "korean.onnx", "korean.yml"].every(
      file => existsSync(join(root, "reading", file))
    );
  }

  detail(options: LiveOptions) {
    if (options.tiles) {
      if (!this.reading) throw new VisionUnavailable("Run scripts/setup-live-vision.py to install local number recognition.");
      return "tiles" as const;
    }
    const buttons = options.buttons;
    if (!options.goal || !buttons || options.arrows || options.compare || options.motion) return;
    if (this.reading && buttons.length >= 2 && buttons.every(b => /^(?:0|[1-9][0-9]{0,3})$/.test(b))) return "labels" as const;
    if (buttons.length >= 8) return "dense" as const;
  }

  private receive(line: string) {
    try {
      const r = JSON.parse(line);
      if (this.ready && r.ready === true) {
        clearTimeout(this.timeout);
        this.ready();
        this.ready = this.reject = undefined;
        return;
      }
      const p = this.pending;
      if (!p || p.frame !== r.frame || !Number.isSafeInteger(r.choice) || r.choice < 0 ||
          !Number.isFinite(r.score) || r.score < 0 || r.score > 1 || !Number.isFinite(r.ms) || r.ms < 0) throw new Error();
      if (p.numbered && r.choice && (typeof r.caption !== "string" || !r.caption.trim() || unsafeLiveLabel(r.caption))) {
        r.choice = 0;
        r.score = 0;
      }
      this.pending = undefined;
      p.resolve({ frame: p.frame, choice: r.choice, score: r.score, ms: r.ms });
    } catch { this.stop(new Error("Local vision returned an invalid decision")); }
  }

  warm(mode: boolean | "tiles" = false) {
    if (this.startup) return this.startup;
    this.light = !!mode;
    const child = spawn(join(this.root, "venv/bin/python"), ["-I", "-B", worker, join(this.root, "model"), ...(mode === "tiles" ? ["--tiles"] : mode ? ["--motion"] : [])], {
      cwd: this.root, stdio: ["pipe", "pipe", "ignore"],
      env: { HOME: homedir(), PATH: "/usr/bin:/bin", TMPDIR: tmpdir(), HF_HOME: join(this.root, "hf"), HF_HUB_OFFLINE: "1" },
    });
    this.child = child;
    const failed = () => {
      if (this.child === child) this.stop(new VisionUnavailable("Local vision unavailable. Verify the live vision component."));
    };
    child.on("error", failed);
    child.on("close", failed);
    child.stdin.on("error", failed);
    child.stdout.on("error", failed);
    createInterface({ input: child.stdout }).on("line", line => {
      if (this.child === child) this.receive(line);
    });
    this.timeout = setTimeout(failed, 45000);
    this.startup = new Promise<void>((resolve, reject) => { this.ready = resolve; this.reject = reject; });
    this.idle();
    return this.startup;
  }

  needsWarmup(options: LiveOptions) {
    return !this.child || !!this.ready || (this.light && !options.motion && !options.tiles);
  }

  async open(options: LiveOptions, signal: AbortSignal) {
    signal.throwIfAborted();
    if (this.options) throw new Error("Local vision is busy");
    if (this.light && !options.motion && !options.tiles) this.stop();
    this.options = options;
    const abort = () => this.stop(new Error("Local vision cancelled"));
    this.off = () => signal.removeEventListener("abort", abort);
    signal.addEventListener("abort", abort, { once: true });
    await this.warm(options.tiles ? "tiles" : !!options.motion);
    clearTimeout(this.timer);
    signal.throwIfAborted();
  }

  async predict(sample: LiveSample, before?: LiveSample): Promise<Decision> {
    const child = this.child, opts = this.options;
    if (this.pending || !child?.stdin || !opts || !sample.data || sample.data.length > 30_000_000) throw new Error("Invalid local frame or unavailable model");
    const labels = opts.arrows ? directions : opts.buttons;
    if (before && (!before.data || before.revision >= sample.revision)) throw new Error("Invalid frame order");
    const numbered = this.detail(opts) === "labels";
    const request = JSON.stringify({ frame: sample.revision, ...(numbered && { numbered }), data: sample.data, before: before?.data, motion: opts.motion, tiles: opts.tiles, goal: opts.goal, labels });
    return new Promise<Decision>((resolve, reject) => {
      this.pending = { frame: sample.revision, numbered, resolve, reject };
      child.stdin!.write(request + "\n");
    });
  }

  acted(frame: LiveSample) {
    if (this.options?.tiles) this.child?.stdin?.write(JSON.stringify({ commit: frame.revision }) + "\n");
  }

  private idle() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.stop(), 60000);
    this.timer.unref?.();
  }

  close() {
    if (this.options && (this.options.tiles || this.detail(this.options) === "labels") && !this.ready && !this.pending) {
      this.child?.stdin?.write('{"clear":true}\n');
    }
    this.off?.();
    this.off = undefined;
    this.options = undefined;
    if (this.pending || this.ready) this.stop();
    else if (this.child) this.idle();
  }

  stop(reason = new Error("Local vision stopped")) {
    this.off?.();
    this.off = undefined;
    clearTimeout(this.timer);
    clearTimeout(this.timeout);
    this.options = undefined;
    this.pending?.reject(reason);
    this.pending = undefined;
    this.reject?.(reason);
    this.ready = this.reject = this.startup = undefined;
    const child = this.child;
    this.child = undefined;
    if (child) {
      child.stdin?.end();
      child.kill();
    }
  }
}
