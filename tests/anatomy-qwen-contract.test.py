"""Qwen anatomy repair must never receive Stable Diffusion image/mask_image kwargs."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from services.ai.tasks.inpaint import qwen_inpaint_kwargs, supports_generative_structural_refine


class StrictQwenPipeline:
    def __call__(self, *, control_image, control_mask, prompt, negative_prompt, true_cfg_scale,
                 controlnet_conditioning_scale, **kwargs):
        if "image" in kwargs or "mask_image" in kwargs or "strength" in kwargs or "padding_mask_crop" in kwargs:
            raise TypeError("Stable Diffusion kwargs leaked into Qwen")
        return control_image, control_mask


class AnatomyQwenContractTests(unittest.TestCase):
    def test_qwen_call_uses_only_controlnet_image_arguments(self):
        kwargs = qwen_inpaint_kwargs(prompt="repair arm", negative_prompt="extra fingers",
            control_image="source", control_mask="mask", height=768, width=768, steps=28,
            guidance=4.5, control_scale=1.0, generator="generator", callback=lambda *args: None)
        source, mask = StrictQwenPipeline()(**kwargs)
        self.assertEqual((source, mask), ("source", "mask"))
        self.assertNotIn("image", kwargs)
        self.assertNotIn("mask_image", kwargs)

    def test_qwen_disables_generative_structural_refine(self):
        self.assertFalse(supports_generative_structural_refine("qwen-image-controlnet-inpaint"))
        for architecture in ("sd15", "sdxl", "sd3", "sd35", "flux"):
            self.assertTrue(supports_generative_structural_refine(architecture))


if __name__ == "__main__":
    unittest.main()
