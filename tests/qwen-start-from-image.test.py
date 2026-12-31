"""Qwen ControlNet Inpainting can start from a photo instead of pure noise."""
import inspect
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import torch
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from diffusers import FlowMatchEulerDiscreteScheduler, QwenImageControlNetInpaintPipeline
from diffusers.image_processor import VaeImageProcessor
from services.ai.models.pipelines import qwen_start_from_image

SCHEDULE = dict(base_image_seq_len=256, base_shift=.5, max_image_seq_len=8192, max_shift=.9, shift_terminal=.02,
                time_shift_type="exponential", use_dynamic_shifting=True)


def pipeline(value=3.0):
    """The real scheduler and packing around a VAE that encodes every photo to one value."""
    def encode(pixels):
        shape = (pixels.shape[0], 16, 1, pixels.shape[-2] // 8, pixels.shape[-1] // 8)
        return SimpleNamespace(latent_dist=SimpleNamespace(mode=lambda: torch.full(shape, value)))
    vae = SimpleNamespace(encode=encode, dtype=torch.float32,
                          config=SimpleNamespace(latents_mean=[1.0] * 16, latents_std=[2.0] * 16))
    return SimpleNamespace(vae=vae, scheduler=FlowMatchEulerDiscreteScheduler(**SCHEDULE), _execution_device="cpu",
                           image_processor=VaeImageProcessor(vae_scale_factor=16),
                           _pack_latents=QwenImageControlNetInpaintPipeline._pack_latents)


class QwenStartFromImage(unittest.TestCase):
    def start(self, strength, value=3.0, steps=16):
        pipe = pipeline(value)
        generator = torch.Generator("cpu").manual_seed(7)
        return pipe, qwen_start_from_image(pipe, Image.new("RGB", (704, 768)), strength, steps, generator)

    def level(self, pipe, start):
        """Noise level of the first step exactly as the pipeline call computes it."""
        from diffusers.pipelines.qwenimage.pipeline_qwenimage_controlnet_inpaint import calculate_shift
        config = pipe.scheduler.config
        mu = calculate_shift(start["latents"].shape[1], config.base_image_seq_len, config.max_image_seq_len, config.base_shift, config.max_shift)
        pipe.scheduler.set_timesteps(sigmas=start["sigmas"], mu=mu)
        self.assertEqual(len(pipe.scheduler.timesteps), start["num_inference_steps"])
        return float(pipe.scheduler.sigmas[0])

    def test_only_uses_arguments_the_pipeline_accepts(self):
        accepted = set(inspect.signature(QwenImageControlNetInpaintPipeline.__call__).parameters)
        self.assertLessEqual(set(self.start(.4)[1]), accepted)

    def test_photo_is_noised_to_the_level_of_the_first_step(self):
        for strength in (.28, .4, .52):
            with self.subTest(strength=strength):
                pipe, start = self.start(strength)
                level = self.level(pipe, start)
                self.assertEqual(tuple(start["latents"].shape), (1, 44 * 48, 64))
                # Normalised photo latent is (3 - 1) / 2 = 1; the same seed gives the same noise.
                noise = (start["latents"] - self.start(strength, value=1.0)[1]["latents"])
                np.testing.assert_allclose(noise.numpy(), 1 - level, atol=1e-5)
                self.assertAlmostEqual(float(self.start(strength, value=1.0)[1]["latents"].std()), level, delta=.02)

    def test_lower_strength_keeps_more_of_the_photo(self):
        levels = [self.level(*self.start(strength)) for strength in (.28, .4, .52, 1.0)]
        self.assertEqual(levels, sorted(levels))
        self.assertLess(levels[2], .75)
        self.assertAlmostEqual(levels[-1], 1.0, places=5)

    def test_shared_scheduler_is_left_alone(self):
        pipe, _ = self.start(.4)
        self.assertEqual(len(pipe.scheduler.timesteps), 1000)


if __name__ == "__main__":
    unittest.main()
