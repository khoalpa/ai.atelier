"""Local removal adapters. PowerPaint uses its own Diffusers dependency set."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from types import SimpleNamespace

import numpy as np
from PIL import Image
import torch


def clothing_layers(source, root):
    from services.ai.features.character.quality import available, parse
    if not available(root):
        raise RuntimeError("Thiếu bộ nhận diện trang phục ATR. Không thể bảo vệ trang phục.")
    labels, confidence = parse(source, root)
    # ATR upper clothing, skirt, pants, dress, belt, shoes and scarf.
    locked = np.isin(labels, [4, 5, 6, 7, 8, 9, 10, 17])
    auto = Image.fromarray(locked.astype("uint8") * 255)
    from PIL import ImageFilter
    interior = np.asarray(auto.filter(ImageFilter.MinFilter(7))) > 0
    core = Image.fromarray((interior & confidence).astype("uint8") * 255)
    return auto, core


def protect_clothing(source, mask, protected, root, edited=None):
    # The accepted preview replaces the automatic proposal, including its core.
    proposal = clothing_layers(source, root)[0] if edited is None else edited
    locked = np.asarray(proposal) > 127
    if protected is not None:
        locked |= np.asarray(protected) > 16
    editable = (np.asarray(mask) > 16) & ~locked
    if not editable.any():
        raise ValueError("Toàn bộ vùng chọn đang được bảo vệ. Hãy kiểm tra vùng trang phục và nét Giữ nguyên.")
    return Image.fromarray(editable.astype("uint8") * 255), Image.fromarray(locked.astype("uint8") * 255)


def restoration_prompts():
    from services.ai.prompting.catalog import content_safety
    safety = content_safety()
    prompt = safety['restorePositive']
    negative = safety['restoreNegative']
    return dict(prompt=prompt, negativePrompt=negative, generatedNegativePrompt=negative)


class BigLama:
    def __init__(self, path):
        self.device = "cuda" if torch.cuda.is_available() else "cpu"
        self.model = torch.jit.load(str(path / "big-lama.pt"), map_location=self.device).eval()

    @torch.inference_mode()
    def __call__(self, image, mask_image, **kwargs):
        rgb = np.asarray(image.convert("RGB"), dtype=np.float32) / 255
        mask = np.asarray(mask_image.convert("L")) > 127
        h, w = mask.shape
        padding = ((0, -h % 8), (0, -w % 8))
        rgb = np.pad(rgb, (*padding, (0, 0)), mode="symmetric")
        mask = np.pad(mask, padding, mode="symmetric")
        inputs = torch.from_numpy(rgb).permute(2, 0, 1)[None].to(self.device)
        matte = torch.from_numpy(mask)[None, None].float().to(self.device)
        output = self.model(inputs, matte)[0, :, :h, :w].permute(1, 2, 0)
        patch = Image.fromarray(output.mul(255).round().clamp(0, 255).byte().cpu().numpy())
        return SimpleNamespace(images=[patch])


def prepare_edge_pass(lama, image, mask):
    from PIL import ImageFilter
    matte = mask.convert("L").point(lambda v: 255 if v > 127 else 0)
    patch = lama(image=image, mask_image=matte).images[0]
    inner = matte.filter(ImageFilter.MinFilter(13))
    if not inner.getbbox():
        inner = matte.filter(ImageFilter.MinFilter(3))
    ring = Image.fromarray(np.asarray(matte) - np.asarray(inner))
    return Image.composite(patch, image, matte), ring


class PowerPaint:
    def __init__(self, path):
        self.path = path

    def __call__(self, image, mask_image, generator, prompt, negative_prompt,
                 num_inference_steps, guidance_scale, **kwargs):
        root = Path(__file__).resolve().parents[3]
        libs = [root / "workspace/runtime/pp310", root / "workspace/powerpaint-src"]
        env = dict(os.environ, PYTHONPATH=os.pathsep.join(map(str, libs)),
                   HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", TORCH_FORCE_WEIGHTS_ONLY_LOAD="1")
        with tempfile.TemporaryDirectory() as folder:
            work = Path(folder)
            image.save(work / "image.png")
            mask_image.save(work / "mask.png")
            options = dict(restore_person=kwargs.get("restore_person", False), seed=generator.initial_seed(), prompt=prompt, negative=negative_prompt,
                           steps=num_inference_steps, scale=guidance_scale)
            (work / "options.json").write_text(json.dumps(options), encoding="utf8")
            command = [sys.executable, str(Path(__file__).with_name("powerpaint_worker.py")),
                                     str(self.path), folder]
            from time import monotonic
            from services.ai.runtime.jobs import ensure_job_active
            from services.ai.runtime.tracing import prompt_trace_context
            trace = prompt_trace_context.get()
            deadline = monotonic() + 900
            last_step = -1
            with (work / "worker.log").open("wb") as log, subprocess.Popen(
                    command, env=env, stdout=log, stderr=log) as process:
                try:
                    while process.poll() is None:
                        if trace:
                            ensure_job_active(trace["jobId"])
                        if monotonic() > deadline:
                            raise TimeoutError("PowerPaint vượt quá 15 phút.")
                        progress = work / "step"
                        if progress.exists():
                            step = progress.read_text().strip()
                            if step.isdigit() and int(step) > last_step:
                                last_step = int(step)
                                if kwargs.get("callback_on_step_end"):
                                    kwargs["callback_on_step_end"](self, last_step, None, {})
                        try:
                            process.wait(timeout=0.4)
                        except subprocess.TimeoutExpired:
                            pass
                finally:
                    if process.poll() is None:
                        process.kill()
                        process.wait()
            if process.returncode:
                raise RuntimeError("PowerPaint V2.1: " + (work / "worker.log").read_bytes().decode(errors="replace")[-1500:])
            with Image.open(work / "output.png") as output:
                return SimpleNamespace(images=[output.convert("RGB")])
