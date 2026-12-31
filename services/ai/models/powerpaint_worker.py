"""Run the upstream PowerPaint BrushNet object-removal task offline."""
import json
from pathlib import Path
import sys

import torch
from PIL import Image
from diffusers import UniPCMultistepScheduler
from transformers import CLIPTextModel
from safetensors.torch import load_model
from powerpaint.models import BrushNetModel, UNet2DConditionModel
from powerpaint.pipelines.pipeline_PowerPaint_Brushnet_CA import StableDiffusionPowerPaintBrushNetPipeline
from powerpaint.utils.utils import TokenizerWrapper, add_tokens


@torch.no_grad()
def generate(path, work):
    config = json.loads((work / "options.json").read_text("utf8"))
    base = str(path / "realisticVisionV60B1_v51VAE")
    weights = path / "PowerPaint_Brushnet"
    opts = dict(torch_dtype=torch.float16, local_files_only=True)
    unet = UNet2DConditionModel.from_pretrained(base, subfolder="unet", **opts)
    encoder = CLIPTextModel.from_pretrained(base, subfolder="text_encoder", **opts)
    brush = BrushNetModel.from_unet(unet)
    pipe = StableDiffusionPowerPaintBrushNetPipeline.from_pretrained(
        base, brushnet=brush, text_encoder_brushnet=encoder, unet=unet,
        low_cpu_mem_usage=False, safety_checker=None, **opts)
    pipe.tokenizer = TokenizerWrapper(from_pretrained=base, subfolder="tokenizer", local_files_only=True)
    add_tokens(tokenizer=pipe.tokenizer, text_encoder=encoder,
               placeholder_tokens=["P_ctxt", "P_shape", "P_obj"],
               initialize_tokens=["a"] * 3, num_vectors_per_token=10)
    load_model(brush, str(weights / "diffusion_pytorch_model.safetensors"))
    encoder.load_state_dict(torch.load(weights / "pytorch_model.bin", map_location="cpu",
                                       weights_only=True), strict=False)
    pipe.scheduler = UniPCMultistepScheduler.from_config(pipe.scheduler.config)
    pipe.to("cuda", torch.float16)
    image = Image.open(work / "image.png").convert("RGB")
    mask = Image.open(work / "mask.png").convert("L")
    image.paste((0, 0, 0), mask=mask)
    def progress(pipe, index, timestep, values):
        (work / "step").write_text(str(index))
        return values

    task = " P_obj" if config["restore_person"] else " P_ctxt"
    result = pipe(callback_on_step_end=progress, promptA=task, promptB=task, promptU=config["prompt"],
                  negative_promptA=" P_obj", negative_promptB=" P_obj", negative_promptU=config["negative"],
                  tradoff=1.0, tradoff_nag=1.0, brushnet_conditioning_scale=1.0,
                  image=image, mask=mask.convert("RGB"), width=image.width, height=image.height,
                  num_inference_steps=config["steps"], guidance_scale=config["scale"],
                  generator=torch.Generator("cuda").manual_seed(config["seed"]))
    result.images[0].save(work / "output.png")


if __name__ == "__main__":
    generate(*map(Path, sys.argv[1:]))
