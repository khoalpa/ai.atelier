"""Recheck the 12 fixed SD 3.5 outputs with the current geometry rules, offline."""
import csv
import json
import sys
from collections import Counter
from pathlib import Path

from PIL import Image
from workflow_report import ROOT, validate

sys.path.insert(0, str(ROOT))
from services.ai.features.generation import geometry


def evaluate(root):
    records = json.loads((root / "summary.json").read_text(encoding="utf8"))
    expected = {f"{kind}-{seed}" for kind in ("teapot", "bicycle", "chair", "glasses")
                for seed in (4242, 17, 9031)}
    if len(records) != len(expected) or {r["folder"] for r in records} != expected:
        raise ValueError("Expected four subjects and three seeds each")
    rows = []
    for record in records:
        folder = root / record["folder"]
        kind = record["geometry"]["subject"]
        if not record["ok"] or folder.name != f"{kind}-{record['seed']}":
            raise ValueError(folder)
        image = validate(folder, record)[0]
        with Image.open(folder / image["file"]) as source:
            issues = geometry.check(source, kind, record["prompt"])
        note = folder / "review.json"
        review = json.loads(note.read_text(encoding="utf-8-sig")) if note.exists() else {}
        if review.get("sha256") != image["sha256"]:
            review = {}
        rows.append(dict(sample=folder.name, seed=record["geometry"]["selectedSeed"],
                         issues=", ".join(issues), review=review.get("category", "Chưa đánh giá"),
                         note=review.get("note", ""), sha256=image["sha256"]))
    return rows


if __name__ == "__main__":
    root = ROOT / "workspace/diagnostics/sd35-angle"
    rows = evaluate(root)
    version = json.loads((ROOT / "version.json").read_text(encoding="utf8"))["version"]
    output = root / f"quality-{version}.csv"
    with output.open("w", encoding="utf-8-sig", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)
    print(output, Counter(row["review"] for row in rows))
    print("Flagged:", [row["sample"] for row in rows if row["issues"]])
