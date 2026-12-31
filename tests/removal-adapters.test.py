"""CPU contract for non-square masks, protected pixels and the optional edge pass."""
import sys
from pathlib import Path
import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from services.ai.models.removal import BigLama, prepare_edge_pass


def model(inputs, matte):
    assert tuple(inputs.shape) == (1, 3, 32, 40)
    assert tuple(matte.shape) == (1, 1, 32, 40)
    return inputs * (1 - matte) + matte


lama = BigLama.__new__(BigLama)
lama.device = "cpu"
lama.model = model
source = Image.new("RGB", (39, 31))
mask = Image.new("L", source.size)
mask.paste(255, (4, 5, 34, 25))
patch, ring = prepare_edge_pass(lama, source, mask)
assert patch.size == source.size
assert np.array_equal(np.asarray(patch)[:, :, 0], np.asarray(mask))
assert ring.getpixel((10, 15)) == 0 and ring.getpixel((4, 6)) == 255
assert not (np.asarray(ring) > np.asarray(mask)).any()
print("OK: Big-LaMa padding, mask polarity, edge pass")
