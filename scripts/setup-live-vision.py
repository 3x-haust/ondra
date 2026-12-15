import argparse
import hashlib
import json
import pathlib
import platform
import shutil
import subprocess
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[1]
COMPONENT = "live-vision-v1"
REVISION = "9c4f5209e57b31f4b9dfba735de3fb983739c9cc"
ORIGIN = "https://huggingface.co/mlx-community/Qwen3-VL-2B-Instruct-4bit/resolve/" + REVISION
PACKAGES = ("mlx-vlm==0.8.4", "mlx==0.32.5", "transformers==5.27.1", "tokenizers==0.23.3", "numpy==2.5.5", "pillow==13.0.0",
            "opencv-python==5.1.0.95", "PyYAML==6.0.5")
READY = {"revision": REVISION, "format": 1}
FILES = {
    "model.safetensors": "4750d95a2162829e127a94e83ac350d498d02070aab216c4687da48804a06ffb",
    "config.json": "6e992843f82cbaf02e8eae2f1c803f8a56f70951fa8a1f30fc1bf8d9ec2d7ec3",
    "tokenizer.json": "aeb13307a71acd8fe81861d94ad54ab689df773318809eed3cbe794b4492dae4",
    "model.safetensors.index.json": "30ba24b1c93436450f2e202de402058ecea7417cf66785d4c73e52d1575e6d97",
}
READERS = {
    "korean": ("korean_PP-OCRv5_mobile_rec_onnx", "5c6f574b8e2230adf4287b33e736d71b9fabd28e", {
        "onnx": "92f0b7785e64fc9090106a241cf4c1eb97472824558272751b88a2a4476d3a08",
        "yml": "f757fa1c40e99edcf27e9cce879b93eb2a51fa46f5ef39095689b8c37dd75998",
    }),
    "en": ("en_PP-OCRv5_mobile_rec_onnx", "3fafbc3b5dcf93dd72add9f48368be8a3a2cd33b", {
        "onnx": "b5f833dfc5d0eb71da397b4efa06ebeee9b431b690a47d6af40d77d8eabc557f",
        "yml": "27e91d0582f40168aa218303c76e184bc78fa7a5d105aad0cfbad8458b441067",
    }),
    "det": ("PP-OCRv5_mobile_det_onnx", "e6f4fa85f00e168c862bc462aebca69eef9b3d3d", {
        "onnx": "a431985659dc921974177a95adcfbb90fd9e51989a5e04d70d0b75f597b6e61d",
    }),
}


def verify(model, files=FILES):
    for name, expected in files.items():
        digest = hashlib.sha256()
        with (model / name).open("rb") as f:
            for chunk in iter(lambda: f.read(1024 * 1024), b""):
                digest.update(chunk)
        if digest.hexdigest() != expected:
            raise ValueError("Checksum mismatch: " + name)


def verify_runtime(target):
    python = target / "venv/bin/python"
    if not python.is_file():
        raise SystemExit("Missing local Python runtime in " + str(target))
    probe = ("from importlib.metadata import version\n"
             "import sys\n"
             "assert sys.version_info[:2] == (3, 13)\n"
             "for dep in sys.argv[1:]:\n"
             "    name, pin = dep.split('==')\n"
             "    if version(name) != pin: raise SystemExit('Unexpected version of ' + name)\n")
    subprocess.run([str(python), "-I", "-B", "-c", probe, *PACKAGES], check=True)


def fetch(url, destination, source):
    if source:
        shutil.copyfile(source / destination.name, destination)
    else:
        subprocess.run(["/usr/bin/curl", "--disable", "--proto", "=https", "-fsSL", "--retry", "2",
                        "--max-time", "1800", "-o", str(destination), url], check=True)


def setup_reading(target, source):
    directory = target / "reading"
    files = {f"{name}.{ext}": sha for name, (_, _, hashes) in READERS.items() for ext, sha in hashes.items()}
    if directory.exists():
        verify(directory, files)
        return
    with tempfile.TemporaryDirectory(prefix=".reading-", dir=target) as tmp:
        stage = pathlib.Path(tmp)
        for name, (repo, revision, hashes) in READERS.items():
            for ext in hashes:
                url = f"https://huggingface.co/PaddlePaddle/{repo}/resolve/{revision}/inference.{ext}"
                fetch(url, stage / f"{name}.{ext}", source)
        verify(stage, files)
        stage.rename(directory)


def install(target, source, reading):
    if target.exists():
        ready = target / "ready.json"
        if not ready.is_file() or json.loads(ready.read_text()) != READY:
            raise SystemExit("Unrecognized component directory: " + str(target))
        verify_runtime(target)
        verify(target / "model")
        setup_reading(target, reading)
        return
    uv = shutil.which("uv")
    if not uv:
        raise SystemExit("Install uv before preparing local live vision.")
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".vision-", dir=target.parent) as tmp:
        stage = pathlib.Path(tmp)
        model = stage / "model"
        model.mkdir()
        for name in FILES:
            fetch(ORIGIN + "/" + name, model / name, source)
        verify(model)
        setup_reading(stage, reading)
        runtime = stage / "venv"
        subprocess.run([uv, "venv", "--no-project", "--relocatable", "--python", "3.13", str(runtime)], check=True)
        subprocess.run([uv, "pip", "install", "--python", str(runtime / "bin/python"), "--only-binary", ":all:",
                        *PACKAGES], check=True)
        verify_runtime(stage)
        (stage / "ready.json").write_text(json.dumps(READY) + "\n")
        stage.rename(target)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--dev", action="store_true")
    parser.add_argument("--from-dir", type=pathlib.Path)
    parser.add_argument("--reading-from", type=pathlib.Path)
    args = parser.parse_args()
    if platform.system() != "Darwin" or platform.machine() != "arm64":
        raise SystemExit("Apple silicon Mac required")
    base = ROOT / "src-tauri/target" if args.dev else pathlib.Path.home() / "Library/Application Support/dev.3xhaust.ondra/components"
    reading = args.reading_from or (args.from_dir / "reading" if args.from_dir else None)
    install(base / COMPONENT, args.from_dir, reading)
    print(base / COMPONENT)
