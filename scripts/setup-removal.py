"""Register local removal models, then download and verify their required files."""
import concurrent.futures as futures
import hashlib
import json
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
REV = "5ae2be3ac38b162df209b7ad5de036d339081e33"
BASE = f"https://huggingface.co/JunhaoZhuang/PowerPaint-v2-1/resolve/{REV}/"
CHUNK = 16 * 1024**2


def digest(path):
    sha = hashlib.sha256()
    with path.open("rb") as stream:
        for data in iter(lambda: stream.read(CHUNK), b""):
            sha.update(data)
    return sha.hexdigest()


def fetch(url, path, size, sha):
    if path.is_file() and digest(path) == sha:
        return
    path.parent.mkdir(exist_ok=True, parents=True)
    def part(start):
        end = min(start + CHUNK, size) - 1
        target = path.with_name(path.name + f".chunk{start}")
        if not target.exists() or target.stat().st_size != end-start+1:
            subprocess.run(["curl.exe","-fsSL","--retry","4","--max-time","480",
                            "-r",f"{start}-{end}",url,"-o",str(target)], check=True)
        if target.stat().st_size != end-start+1:
            raise ValueError(f"Invalid range: {target}")
        return target

    tmp = path.with_suffix(path.suffix + ".download")
    with futures.ThreadPoolExecutor(8) as pool, tmp.open("wb") as stream:
        for chunk in pool.map(part, range(0, size, CHUNK)):
            stream.write(chunk.read_bytes())
    if digest(tmp) != sha:
        raise ValueError(f"SHA256 mismatch: {path}")
    tmp.replace(path)
    for offset in range(0, size, CHUNK):
        path.with_name(path.name + f".chunk{offset}").unlink()



def register(entries):
    path = ROOT / "models/registry.json"
    registry = json.loads(path.read_text("utf8")) if path.exists() else {"schemaVersion": 1, "models": []}
    for entry in entries:
        lama = entry["architecture"] == "lama"
        model = {k:v for k,v in entry.items() if k not in ("files", "url")}
        model["source"] = entry.get("url", BASE)
        model["requiredFiles"] = list(entry["files"])
        model["removalProfile"] = dict(nativeResolution=1024 if lama else 768, steps=4 if lama else 30,
                                      guidance=1 if lama else 7.5, strength=1, supportsNegativePrompt=not lama)
        existing = next((m for m in registry["models"] if m["id"] == model["id"]), None)
        if existing is None:
            registry["models"].append(model)
        else:
            existing.update(model)
    tmp = path.with_suffix(".removal.tmp")
    tmp.write_text(json.dumps(registry, ensure_ascii=False, indent=2) + "\n", encoding="utf8")
    tmp.replace(path)


if __name__ == "__main__":
    entries = json.loads(Path(__file__).with_name("removal-models.json").read_text("utf8"))
    register(entries)
    if "--register-only" not in sys.argv:
        for entry in entries:
            for name, (size, sha) in entry["files"].items():
                print(name, flush=True)
                fetch(entry.get("url") or BASE + name, ROOT / entry["path"] / name, size, sha)
