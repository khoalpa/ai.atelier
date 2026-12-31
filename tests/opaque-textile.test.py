"""Regression checks for the optional opaque inner fabric workflow."""
import sys
from pathlib import Path

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from services.ai.imaging.textile import apply_navy_textile, textile_mask

rgb = np.full((80, 96, 3), [127, 149, 178], dtype=np.uint8)
rgb[10:70, 31:65] = [202, 196, 192]
rgb[50:70, 31:65] -= 50
selection = np.zeros(rgb.shape[:2], dtype=np.uint8)
selection[10:70, 31:65] = 255
selection[25:40, 31:37] = 0
selection[20:38, 60:72] = 255
protected = np.zeros_like(selection)
protected[45:48, 42:47] = 255
source = Image.fromarray(rgb)
mask = textile_mask(source, Image.fromarray(selection), Image.fromarray(protected))
inside = np.asarray(mask) > 0
expected = np.zeros_like(inside)
expected[10:70, 31:65] = True
expected[protected > 0] = False
assert np.array_equal(inside, expected)
for seed in (42, 43, 44):
    generated = np.random.default_rng(seed).integers(0, 256, rgb.shape, dtype=np.uint8)
    output, _, stats = apply_navy_textile(source, Image.fromarray(generated), mask)
    result = np.asarray(output)
    assert np.array_equal(result[~inside], rgb[~inside])
    assert np.all(result[..., 2][inside] > result[..., 0][inside])
    assert stats['fabricPixels'] == inside.sum()
try:
    textile_mask(source, Image.fromarray(selection), Image.new('L', source.size, 255))
    raise AssertionError('Fully protected mask must be rejected')
except ValueError:
    pass
print('OK: fabric edges, shading, protected details and outer garment.')
