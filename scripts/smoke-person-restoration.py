"""Integration test for garment locks and fixed instructions in person restoration."""
import base64
import io
from pathlib import Path
import sys
import numpy as np
from PIL import Image
root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root))
from services.ai.tasks.inpaint import inpaint
from services.ai.catalog.samples import resolve_sample
from services.ai.models.removal import protect_clothing

sample = "characters/c001.png"
source = Image.open(resolve_sample(root, sample)).convert("RGB")
mask = Image.new("L", source.size, 255)
_, locked = protect_clothing(source, mask, None, root)
assert locked.getbbox()
x,y,r,b = locked.getbbox()
mask = Image.new("L",source.size)
mask.paste(255,(max(0,x-25),max(0,y-30),r,min(b,y+45)))
editable, _ = protect_clothing(source,mask,None,root)
assert np.any((np.asarray(mask)>0)&(np.asarray(locked)>0))
buf = io.BytesIO()
mask.save(buf, format="PNG")
from services.ai.models.removal import clothing_layers
auto, core = clothing_layers(source,root)
custom = np.array(auto)
selected = np.asarray(mask)>0
inside = selected & (np.asarray(core)>0)
assert inside.sum() > 2
custom[inside] = 0
manual = np.zeros_like(custom)
yy, xx = np.where(inside)
manual[yy[::2],xx[::2]] = 255
manual = Image.fromarray(manual)
manual_bytes = io.BytesIO()
manual.save(manual_bytes,format="PNG")
custom = Image.fromarray(custom)
edited, protected = protect_clothing(source,mask,manual,root,custom)
assert np.any(np.asarray(edited)!=np.asarray(editable))
assert np.array_equal(np.asarray(edited)[inside]>0,np.asarray(manual)[inside]==0)
custom_bytes=io.BytesIO()
custom.save(custom_bytes,format="PNG")
for model in sys.argv[1:]:
    result=inpaint(dict(jobId="restore-person-"+model, modelId=model, sampleId=sample,
        protectedDetailMask='data:image/png;base64,'+base64.b64encode(manual_bytes.getvalue()).decode(),
        clothingProtectionMask="data:image/png;base64,"+base64.b64encode(custom_bytes.getvalue()).decode(),
        fillMode="restore_person",removalTarget="shirt", maxSide=512,steps=4,allowFastPreview=True,
        count=1,seed=42,livePreview=False,editableMask="data:image/png;base64,"+base64.b64encode(buf.getvalue()).decode()))
    out=np.asarray(Image.open(root/result["directory"]/"result_seed_42.png").convert("RGB"))
    changed=np.any(out!=np.asarray(source),axis=2)
    assert changed.any() and not changed[np.asarray(edited)==0].any()
    print(model,changed.sum(),"changed, protected pixels intact",flush=True)
