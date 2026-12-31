import base64,sys
from pathlib import Path
import numpy as np
from PIL import Image
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from services.ai.tasks.inpaint import inpaint
from services.ai.catalog.samples import resolve_sample
sample="object-removal-benchmark/01-flat-1/"
mask=resolve_sample(ROOT,sample+"mask.png")
model=sys.argv[1]
edges = "--edges" in sys.argv
reply=inpaint(dict(refineLamaEdges=edges,jobId="test-"+model+("-edges" if edges else ""),sampleId=sample+"source.png",modelId=model,editableMask="data:image/png;base64,"+base64.b64encode(mask.read_bytes()).decode(),fillMode="background",removalTarget="custom",prompt="a plain background",autoRetry=False,semanticCheck=False,livePreview=False,maxSide=512,steps=4,allowFastPreview=True,count=1,seed=42))
folder=ROOT/reply["directory"]
source=np.asarray(Image.open(resolve_sample(ROOT,sample+"source.png")).convert("RGB"))
output=np.asarray(Image.open(folder/"result_seed_42.png").convert("RGB"))
allowed=np.asarray(Image.open(folder/"editable_mask.png").convert("L"))>0
assert output.shape==source.shape and np.array_equal(output[~allowed],source[~allowed])
assert np.any(output[allowed]!=source[allowed])
print(model,folder)
