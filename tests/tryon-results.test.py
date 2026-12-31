"""A try-on result carries the address of each saved image, never the image itself."""
import base64
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from services.ai.tasks import tryon as task


def data_url(image):
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode("ascii")


class TryonResults(unittest.TestCase):
    def run_tryon(self, root, accept_refine):
        """Run the real task. Only the models are replaced."""
        noise = np.random.default_rng(1).integers(90, 130, (400, 300, 3), dtype=np.uint8)
        Image.fromarray(noise).save(root / "person.png")
        mask = Image.new("L", (300, 400))
        ImageDraw.Draw(mask).rectangle((90, 120, 210, 280), fill=255)
        body = dict(jobId="tryon-test", sampleId="person.png", garmentImage=data_url(Image.new("RGB", (60, 80), "red")),
                    editableMask=data_url(mask), reconstructExposedBody=False, count=2, maxRetries=0, maxSide=512,
                    repairSeams=False, minimumSeam=100)
        with patch.multiple(task, ROOT=root, OUTPUTS=root / "workspace/outputs", POSE_MODEL=root / "none", device="cpu",
                            safe_sample=lambda _: root / "person.png", detect_people=lambda *_: [],
                            load_tryon_pipe=lambda _: object(), release_tryon=lambda: None,
                            reference_similarity=lambda *_: .9, update_job=lambda *_, **__: None, ensure_job_active=lambda _: None,
                            traced_pipeline_call=lambda _, **call: [Image.new("RGB", (call["width"], call["height"]), (200, 30, 30))],
                            generative_seam_refine=lambda source, *_: (Image.new("RGB", source.size, (0, 255, 0)), mask, 64),
                            repair_is_better=lambda *_: accept_refine):
            return task.tryon(body)

    def saved(self, root, item):
        self.assertTrue(item["image"].startswith("/outputs/"))
        with Image.open(root / "workspace" / item["image"].lstrip("/")) as image:
            return image.convert("RGB").getpixel((150, 200))

    def test_results_point_to_the_saved_files(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            output = self.run_tryon(root, accept_refine=False)
            self.assertEqual(len(output["results"]), 2)
            for item in output["results"]:
                self.assertEqual(self.saved(root, item), (200, 30, 30))
            self.assertNotIn("base64", json.dumps(output, default=str))

    def test_an_accepted_repair_is_what_the_address_shows(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            output = self.run_tryon(root, accept_refine=True)
            self.assertTrue(output["generativeRefine"]["accepted"])
            best = next(item for item in output["results"] if item["seed"] == output["selectedSeed"])
            self.assertEqual(self.saved(root, best), (0, 255, 0))
            self.assertNotIn("base64", json.dumps(output, default=str))


if __name__ == "__main__":
    unittest.main()
