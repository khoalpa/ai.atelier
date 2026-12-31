"""The generative garment seam repair works with the default Qwen inpaint model."""
import inspect
import json
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from diffusers import QwenImageControlNetInpaintPipeline, StableDiffusion3InpaintPipeline
from services.ai.imaging import blending
from services.ai.models import pipelines
from services.ai.tasks.tryon import tryon


def recorder(real, architecture):
    """Accept exactly the arguments of the real pipeline and return a solid image."""
    accepted = set(inspect.signature(real.__call__).parameters)

    class Pipe:
        _atelier_architecture = architecture
        calls = []

        def __call__(self, **kwargs):
            unknown = set(kwargs) - accepted
            if unknown:
                raise TypeError(f"unexpected arguments: {sorted(unknown)}")
            self.calls.append(kwargs)
            callback = kwargs.get("callback_on_step_end")
            for index in range(kwargs["num_inference_steps"] if callback else 0):
                callback(self, index, 0, {})
            return SimpleNamespace(images=[Image.new("RGB", (kwargs["width"], kwargs["height"]), (0, 255, 0))])
    return Pipe()


def garment(size=(900, 1200)):
    """A textured garment whose rectangular edge gives the detector something to repair."""
    noise = np.random.default_rng(1).integers(90, 130, (size[1], size[0], 3), dtype=np.uint8)
    source = Image.fromarray(noise)
    mask = Image.new("L", size)
    ImageDraw.Draw(mask).rectangle((300, 400, 600, 800), fill=255)
    result = source.copy()
    ImageDraw.Draw(result).rectangle((304, 404, 596, 796), fill=(240, 240, 240))
    return source, result, mask


class QwenSeamRefine(unittest.TestCase):
    def refine(self, pipe, **options):
        source, result, mask = garment()
        with patch.object(blending, "load_inpaint_pipe", lambda: pipe):
            return result, *blending.generative_seam_refine(source, result, mask, 5, 24, **options)

    def test_uses_only_arguments_qwen_accepts(self):
        pipe, seen = recorder(QwenImageControlNetInpaintPipeline, "qwen-image-controlnet-inpaint"), []
        result, output, band, pixels = self.refine(pipe, on_step=lambda step, total: seen.append((step, total)))
        call, = pipe.calls
        self.assertGreater(pixels, 32)
        self.assertEqual((call["num_inference_steps"], seen[0], seen[-1]), (24, (1, 24), (24, 24)))
        self.assertEqual(call["control_image"].size, call["control_mask"].size)
        self.assertEqual((call["width"] % 16, call["height"] % 16), (0, 0))
        # Only the detected band changes; the rest of the photo is identical.
        changed = (np.asarray(output) != np.asarray(result)).any(axis=2)
        near = np.asarray(band.filter(blending.ImageFilter.MaxFilter(17))) > 0
        self.assertTrue(changed.any())
        self.assertFalse((changed & ~near).any())
        self.assertEqual(output.size, result.size)

    def test_thin_band_covers_whole_latent_cells(self):
        pipe = recorder(QwenImageControlNetInpaintPipeline, "qwen-image-controlnet-inpaint")
        image, mask = Image.new("RGB", (2000, 1500), "gray"), Image.new("L", (2000, 1500))
        ImageDraw.Draw(mask).line((203, 300, 1803, 300), fill=255, width=3)
        blending._qwen_seam_patch(pipe, image, mask, prompt="p", negative="n", steps=12, generator=None)
        selection = np.asarray(pipe.calls[0]["control_mask"])
        # Qwen reads one mask value per 8-pixel cell, and blacks out the masked pixels.
        self.assertTrue((np.kron(selection[::8, ::8], np.ones((8, 8), np.uint8)) == selection).all())
        self.assertGreater((selection[::8, ::8] > 0).any(axis=0).mean(), .8)

    def test_cancelling_stops_the_repair(self):
        def cancelled(step, total):
            raise RuntimeError("cancelled")
        with self.assertRaisesRegex(RuntimeError, "cancelled"):
            self.refine(recorder(QwenImageControlNetInpaintPipeline, "qwen-image-controlnet-inpaint"), on_step=cancelled)

    def test_stable_diffusion_call_is_unchanged(self):
        pipe = recorder(StableDiffusion3InpaintPipeline, "sd3")
        self.refine(pipe)
        call, = pipe.calls
        self.assertEqual((call["strength"], call["padding_mask_crop"], call["guidance_scale"]), (.55, 64, 4.0))
        self.assertNotIn("control_image", call)

    def test_default_model_uses_its_registered_architecture(self):
        """Choosing PowerPaint for object removal used to relabel the default Qwen path as PowerPaint."""
        entry = dict(id="qwen", kind="inpaint", path="models/qwen", baseModelPath="models/base", architecture="qwen-image-controlnet-inpaint")
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "models").mkdir()
            (root / "models" / "qwen").mkdir()
            (root / "models" / "registry.json").write_text(json.dumps(dict(models=[entry])), encoding="utf-8")
            loaded = SimpleNamespace()
            with patch.multiple(pipelines, ROOT=root, INPAINT_MODEL=root / "models" / "qwen", INPAINT_ARCHITECTURE="powerpaint",
                                release_tryon=lambda: None, release_text_to_image=lambda: None, _registry_model=lambda _: entry,
                                _require_model_files=lambda *_: None, _configure_qwen_memory=lambda *_: None), \
                    patch.object(pipelines.model_state, "inpaint_pipe", None), \
                    patch("diffusers.QwenImageControlNetModel.from_pretrained", lambda *_, **__: None), \
                    patch("diffusers.QwenImageControlNetInpaintPipeline.from_pretrained", lambda *_, **__: loaded):
                self.assertIs(pipelines.load_inpaint_pipe(), loaded)
        self.assertEqual(loaded._atelier_architecture, "qwen-image-controlnet-inpaint")

    def test_tryon_drops_its_model_before_the_repair_loads_one(self):
        source = inspect.getsource(inspect.unwrap(tryon))
        self.assertIn("pipe = None", source[source.index("def on_refine_step"):source.index("generative_seam_refine(")])


if __name__ == "__main__":
    unittest.main()
