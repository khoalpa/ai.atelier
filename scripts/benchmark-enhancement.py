"""Local 2x enhancement benchmark. No downloads or writes to user projects."""
import json
import math
import statistics
import sys
import time
from pathlib import Path

import numpy as np
import torch
from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from services.ai.features.enhancement.service import ai_candidate, MODEL_NAME
from vendor.enhance.rrdbnet_arch import RRDBNet


def scores(reference, output):
    delta = np.asarray(reference, dtype=np.float64) - np.asarray(output)
    mse = float(np.mean(delta ** 2))
    return {"psnr_db": round(10 * math.log10(255 ** 2 / mse), 3) if mse else None,
            "mae": round(float(np.mean(np.abs(delta))), 3)}


def measure(source):
    # One pair of events per tile, on the stream used by the production model.
    events = []

    def before(module, args):
        if isinstance(module, RRDBNet):
            pair = (torch.cuda.Event(enable_timing=True), torch.cuda.Event(enable_timing=True))
            pair[0].record()
            events.append(pair)

    def after(module, args, result):
        if isinstance(module, RRDBNet):
            events[-1][1].record()

    hooks = torch.nn.modules.module
    pre = hooks.register_module_forward_pre_hook(before)
    post = hooks.register_module_forward_hook(after)
    try:
        torch.cuda.synchronize()
        torch.cuda.reset_peak_memory_stats()
        start = time.perf_counter()
        output = ai_candidate(source, ROOT)
        torch.cuda.synchronize()
        elapsed = time.perf_counter() - start
        if not events:
            raise RuntimeError("No RRDBNet forward pass measured")
        gpu_ms = sum(a.elapsed_time(b) for a, b in events)
        return output, elapsed, gpu_ms, torch.cuda.max_memory_allocated()/2**20
    finally:
        pre.remove()
        post.remove()


def main():
    if not torch.cuda.is_available():
        raise SystemExit("CUDA required")
    folder = ROOT / "samples/datasets/synthetic-paired-vton/v1/images/people"
    files = sorted(folder.glob("*.png"))
    if len(files) < 3:
        raise SystemExit("Missing synthetic fixtures")
    rows = []
    for index, file in enumerate([files[0], files[len(files)//2], files[-1]]):
        with Image.open(file) as image:
            reference = ImageOps.fit(image.convert("RGB"), (512, 512))
        source = reference.resize((256, 256), Image.Resampling.BICUBIC)
        baseline = source.resize(reference.size, Image.Resampling.LANCZOS)
        if not index:
            ai_candidate(source, ROOT)
        trials = [measure(source) for _ in range(3)]
        output = trials[-1][0]
        assert output.size == reference.size
        rows.append(dict(sample=file.name,
                         seconds=round(statistics.median(t[1] for t in trials), 4),
                         forward_ms=round(statistics.median(t[2] for t in trials), 2),
                         peak_allocated_mib=round(max(t[3] for t in trials), 1),
                         ai=scores(reference, output), lanczos=scores(reference, baseline)))
    report = dict(model=MODEL_NAME, gpu=torch.cuda.get_device_name(), torch=torch.__version__,
                  input_size=256, output_size=512, warmups=1, trials_per_sample=3, includes_model_load=True,
                  median_forward_ms=statistics.median(r["forward_ms"] for r in rows),
                  median_seconds=statistics.median(r["seconds"] for r in rows), rows=rows)
    target = ROOT / "workspace/diagnostics/enhancement-benchmark.json"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(report, indent=2), encoding="utf8")
    print(target.read_text())


if __name__ == "__main__":
    main()
