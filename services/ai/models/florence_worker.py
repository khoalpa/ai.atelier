"""Run the legacy Florence processor in its own interpreter, away from Diffusers."""
import io
import json
import os
from pathlib import Path
import subprocess
import sys


def runtime(root):
    return Path(root) / "workspace/runtime/florence-449"


def available(root, model):
    return all((model / name).is_file() for name in (
        "config.json", "model.safetensors", "processing_florence2.py", "modeling_florence2.py"
    )) and (runtime(root) / "transformers/__init__.py").is_file()


def detect(root, model, image, classes, device):
    if not available(root, model):
        raise RuntimeError("Thiếu Florence-2 hoặc thư viện riêng. Chạy scripts/setup-florence.ps1.")
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    env = dict(os.environ, PYTHONPATH=str(runtime(root)), HF_HUB_OFFLINE="1",
               TRANSFORMERS_OFFLINE="1", HF_HUB_DISABLE_PROGRESS_BARS="1")
    request = json.dumps(classes).encode() + b"\n" + buffer.getvalue()
    try:
        result = subprocess.run([sys.executable, "-X", "utf8", str(Path(__file__).resolve()),
                                 str(model), str(device)], input=request, capture_output=True,
                                timeout=180, env=env, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError("Florence-2 quá thời gian xử lý.") from exc
    if result.returncode:
        raise RuntimeError("Florence-2: " + result.stderr.decode("utf8", "replace")[-600:])
    return json.loads(result.stdout.splitlines()[-1])


def main():
    import torch
    from PIL import Image
    from transformers import AutoProcessor, AutoModelForCausalLM
    model_dir, device = sys.argv[1:]
    classes = json.loads(sys.stdin.buffer.readline())
    source = Image.open(io.BytesIO(sys.stdin.buffer.read())).convert("RGB")
    dtype = torch.float16 if device == "cuda" else torch.float32
    options = dict(trust_remote_code=True, local_files_only=True)
    processor = AutoProcessor.from_pretrained(model_dir, **options)
    model = AutoModelForCausalLM.from_pretrained(model_dir, torch_dtype=dtype,
                                                 attn_implementation="eager", **options).to(device).eval()
    task = "<OPEN_VOCABULARY_DETECTION>"
    inputs = processor(text=task + ", ".join(classes), images=source, return_tensors="pt").to(device, dtype)
    with torch.inference_mode():
        tokens = model.generate(**inputs, max_new_tokens=512, num_beams=3, do_sample=False)
    text = processor.batch_decode(tokens, skip_special_tokens=False)[0]
    parsed = processor.post_process_generation(text, task=task, image_size=source.size).get(task, {})
    print(json.dumps(parsed))


if __name__ == "__main__":
    main()
