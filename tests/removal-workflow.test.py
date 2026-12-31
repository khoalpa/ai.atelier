"""Offline workflow contracts. No GPU, downloads or running service required."""
import sys
from pathlib import Path
import numpy as np
from PIL import Image
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from services.ai.features.object_removal import workflow as w
from services.ai.features.object_removal.service import removal_rank

scene=Image.new("RGB",(1900,800),"gray")
mask=Image.new("L",scene.size)
mask.paste(255,(300,200,310,210))
auto=dict(removalEngine="auto",adaptiveMemory=True)
assert w.plan(scene,mask,auto,2048)["engine"]=="opencv"
for override in [dict(promptEdited=True),dict(prompt="retain lines"),dict(hasAdapters=True),dict(count=2),dict(removalEngine="locked")]:
    assert w.plan(scene,mask,{**auto,**override})["engine"]=="model"
for free,cap in [(2048,512),(4096,768),(8192,1024)]:
    assert w.plan(scene,mask,auto,free)["resolutionCap"]==cap
assert w.plan(scene,mask,{},10)["resolutionCap"]==1024
mask.paste(255,(0,388,1900,402))
assert w.plan(scene,mask,auto)["engine"]=="opencv"  # long cable on uniform material
wide=mask.copy()
wide.paste(255,(20,20,300,300))
assert w.plan(scene,wide,auto)["engine"]=="model"
regions=w.tiles([(0,0,1900,800)],mask,512,True)
assert 1<len(regions)<=16
target=Image.new('RGB',scene.size,'black')
for crop,core in regions:
    assert max(crop[2]-crop[0],crop[3]-crop[1])<=512
    w.paste_tile(target,scene.crop(crop),crop,core)
assert np.all(np.asarray(target)[np.asarray(mask)>0]==128)
solid=Image.new('L',scene.size,255)
assert len(w.tiles([(0,0,*scene.size)],solid,512,True))==1
check=dict(status="unverified",boundaryError=0)
q=w.diagnostics(scene,scene,mask,check)
assert "object" not in q["metrics"] and q["evidenceWeight"]<100
check.update(status="residual",semantic={"matches":[{"confidence":.9,"box":[190,385,210,398]}]})
q=w.diagnostics(scene,scene,mask,check)
assert q["metrics"]["object"]==0 and q["reviewBox"]==[190,385,210,398]
assert w.corrective_plan(dict(status='detector-passed',quality=dict(flags=['edge'])))['id']=='repair-edge'
assert not w.corrective_plan(dict(status="preservation-failed",quality=dict(flags=['color'])))
def rank(score,accepted):
    return removal_rank(dict(seed=1,removalCheck=dict(accepted=accepted,quality=dict(score=score))))
assert rank(90,True)<rank(60,True)<rank(99,False)
print("OK: routing, bounded tiling, VRAM policy, objective ordering, issue localization, retries.")
