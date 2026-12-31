import unittest
import sys
import json
import tempfile
from pathlib import Path
from unittest.mock import patch

import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from services.ai.tasks import anatomy_inpaint
from services.ai.tasks.anatomy_inpaint import PARTS, _infer_part, _part_mask, _protect_others, _settings, prompt_texts
from services.ai.tasks.inpaint import resolve_inpaint_prompts


def pose(offset=0.0):
    points = np.zeros((17, 3), dtype=float)
    coordinates = {
        0: (.50, .12), 5: (.40, .30), 6: (.60, .30), 7: (.32, .48), 8: (.68, .48),
        9: (.27, .66), 10: (.73, .66), 11: (.44, .58), 12: (.56, .58), 13: (.42, .76),
        14: (.58, .76), 15: (.40, .94), 16: (.60, .94),
    }
    for index, (x, y) in coordinates.items():
        points[index] = (x + offset, y, 1.0)
    return points.tolist()


class AnatomyMaskTests(unittest.TestCase):
    def test_hand_mask_stays_on_selected_side(self):
        mask = _part_mask((1000, 1000), pose(), PARTS["right_hand"], "strict")
        ys, xs = np.where(mask > 0)
        self.assertGreater(len(xs), 100)
        self.assertGreater(float(xs.mean()), 600)
        self.assertLess(xs.max(), 900)

    def test_limb_mask_connects_all_requested_segments(self):
        mask = _part_mask((800, 1000), pose(), PARTS["left_leg"], "balanced")
        self.assertGreater(mask[580, 352], 0)
        self.assertGreater(mask[760, 336], 0)
        self.assertGreater(mask[930, 320], 0)

    def test_other_people_are_protected(self):
        people = [
            {"id": 0, "box": [.05, .1, .45, .9]},
            {"id": 1, "box": [.55, .1, .95, .9]},
        ]
        protected = _protect_others((100, 100), people, 0)
        self.assertEqual(int(protected[50, 75]), 255)
        self.assertEqual(int(protected[50, 25]), 0)

    def test_manual_stroke_selects_parent_arm_not_only_hand(self):
        mask = Image.new("L", (1000, 1000))
        ImageDraw.Draw(mask).line([(600, 300), (680, 480), (730, 660)], fill=255, width=90)
        person_id, part, _ = _infer_part((1000, 1000), [{"keypoints": pose()}], mask, PARTS)
        self.assertEqual((person_id, part), (0, "right_arm"))

    def test_mask_inference_exposes_trace_metrics(self):
        mask = Image.new("L", (1000, 1000)); ImageDraw.Draw(mask).line([(600, 300), (680, 480), (730, 660)], fill=255, width=90)
        _, part, _, details = _infer_part((1000, 1000), [{"keypoints": pose()}], mask, PARTS, True)
        self.assertEqual(part, "right_arm")
        self.assertGreater(details["overlapPixels"], 0)
        self.assertGreater(details["score"], 0)

    def test_anatomy_prompt_bypasses_reconstruct_body_preset(self):
        prompt = "Photorealistic local correction of the right arm. Preserve the original pose."
        resolved = resolve_inpaint_prompts({"processingMode":"anatomy-inpaint", "fillMode":"anatomy_repair",
                                            "prompt":prompt, "negativePrompt":"extra fingers"}, "qwen-image-controlnet-inpaint", {})
        self.assertEqual(resolved["prompt"], prompt)
        self.assertEqual(resolved["negativePrompt"], "extra fingers")
        self.assertNotIn("cleared area", resolved["prompt"].lower())
        self.assertNotIn("unclothed", resolved["prompt"].lower())

    def test_prompt_names_the_part_in_english(self):
        for part, spec in PARTS.items():
            prompt, negative = prompt_texts({"bodyPart": part}, spec)
            self.assertIn("Correct the " + part.replace("_", " ") + " in", prompt)
            self.assertTrue((prompt + negative).isascii(), prompt)
        prompt, _ = prompt_texts({"intent": "repair"}, {"id": "upper-back_left", "label": "Lưng trên bên trái"})
        self.assertIn("the upper back left in", prompt)
        self.assertNotIn("Lưng", prompt)

    def test_manual_mask_must_overlap_supported_anatomy(self):
        mask = Image.new("L", (1000, 1000)); ImageDraw.Draw(mask).ellipse((0, 0, 20, 20), fill=255)
        with self.assertRaisesRegex(ValueError, "không giao"):
            _infer_part((1000, 1000), [{"keypoints": pose()}], mask, PARTS)

    def test_rejects_unknown_part_and_mode(self):
        with self.assertRaisesRegex(ValueError, "Bộ phận"):
            _settings({"bodyPart": "tail"})
        with self.assertRaisesRegex(ValueError, "Mức kiểm tra"):
            _settings({"bodyPart": "left_hand", "anatomyMode": "wild"})

    def test_reads_user_defined_part_catalog(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "workspace").mkdir()
            catalog = {"schemaVersion": 1, "items": [{
                "id": "center_detail", "label": "Vùng giữa", "kind": "region", "side": "center",
                "joints": [0], "segments": [], "mask": {"safe": .2, "balanced": .3, "strict": .4,
                "endpointScale": 1, "minimumRadius": 12}, "quality": {"safe": 60, "balanced": 70, "strict": 80}
            }]}
            (root / "workspace" / "prompts.json").write_text(json.dumps({"featurePresets": {"anatomy.parts": catalog}}), encoding="utf-8")
            part, spec, mode = _settings({"bodyPart": "center_detail", "anatomyMode": "balanced"}, root)
            self.assertEqual((part, spec["label"], mode), ("center_detail", "Vùng giữa", "balanced"))

    def test_review_reads_the_saved_image(self):
        with tempfile.TemporaryDirectory() as folder:
            root, run = Path(folder), Path(folder) / "workspace/outputs/inpaint_a"
            run.mkdir(parents=True)
            Image.new("RGB", (6, 4), "red").save(run / "result_seed_7.png")
            mask = "data:image/png;base64,AAAA"
            plan = {"bodyPart": "right_hand", "personId": 0, "sourceSha256": "", "editableMask": mask, "protectedMask": mask,
                    "people": [{"keypoints": pose()}]}
            result = {"ok": True, "directory": "workspace/outputs/inpaint_a",
                      "results": [{"seed": 7, "image": "/outputs/inpaint_a/result_seed_7.png"}]}
            seen = []
            def review(image, *_):
                seen.append((image.size, image.getpixel((0, 0))))
                return {"passed": True}
            with patch.object(anatomy_inpaint, "preview", return_value=plan), \
                    patch.object(anatomy_inpaint, "_read_parts", return_value=PARTS), \
                    patch.object(anatomy_inpaint, "inpaint", return_value=result), \
                    patch.object(anatomy_inpaint, "_review", side_effect=review):
                output = anatomy_inpaint.run({}, {"ROOT": root})
            self.assertEqual(seen, [((6, 4), (255, 0, 0))])
            self.assertTrue(output["results"][0]["anatomyReview"]["passed"])
            self.assertEqual(output["results"][0]["image"], "/outputs/inpaint_a/result_seed_7.png")
            self.assertNotIn("base64", json.dumps(output))


if __name__ == "__main__":
    unittest.main()
