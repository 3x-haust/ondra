import runpy
import sys
from pathlib import Path

root = Path(__file__).resolve().parent.parent
sys.argv = ["pixel-pet-example.py", str(root / "src" / "pet" / "default")]
runpy.run_path(str(root / "skills" / "pet-maker" / "scripts" / "pixel-pet-example.py"), run_name="__main__")
