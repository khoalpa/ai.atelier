"""Local checkpoint classification and isolated reference rendering."""
from pathlib import Path


def sdxl_channels(file):
    from safetensors import safe_open
    with safe_open(str(file), framework="pt", device="cpu") as handle:
        keys = set(handle.keys())
        for name in ("model.diffusion_model.input_blocks.0.0.weight", "unet.conv_in.weight", "conv_in.weight"):
            if name in keys:
                shape = handle.get_slice(name).get_shape()
                if len(shape) == 4:
                    return shape[1]
    raise ValueError("Không xác định được số kênh đầu vào của UNet.")


def realvis_checkpoint(root):
    folder = Path(root) / "models/inpainting/realvisxl-v3-inpaint"
    files = sorted(folder.glob("*.safetensors"))
    if len(files) != 1:
        raise ValueError("Cần đúng một checkpoint RealVis XL trong thư mục model.")
    if sdxl_channels(files[0]) != 4:
        raise ValueError("RealVis XL tạo ảnh cần UNet 4 kênh.")
    return files[0]


def sd35_dtype():
    import torch
    return torch.bfloat16 if torch.cuda.is_available() and torch.cuda.is_bf16_supported() else torch.float32


def reference_pipeline(root, family):
    """Load the two supported local Studio checkpoints."""
    import torch
    from diffusers import StableDiffusion3Pipeline, StableDiffusionXLPipeline
    folder = Path(root) / "models/text-to-image"
    if family == "sd35":
        dtype = sd35_dtype()
        pipe = StableDiffusion3Pipeline.from_pretrained(
            str(folder / "stable-diffusion-3.5-medium"),
            torch_dtype=dtype, local_files_only=True)
        if pipe.transformer.dtype != dtype:
            raise RuntimeError("Sai độ chính xác của SD3.5.")
    elif family == "realvis":
        pipe = StableDiffusionXLPipeline.from_single_file(
            str(realvis_checkpoint(root)), config=str(folder / "stable-diffusion-xl-base-1.0"),
            torch_dtype=torch.float16 if torch.cuda.is_available() else torch.float32,
            local_files_only=True)
    else:
        raise ValueError("Model tham chiếu chưa hỗ trợ.")
    if torch.cuda.is_available():
        pipe.enable_model_cpu_offload()
    pipe.vae.enable_tiling()
    pipe.vae.enable_slicing()
    pipe._atelier_clip_task = family
    return pipe
