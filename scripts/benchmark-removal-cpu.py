"""Reproducible CPU checks. No model loading, history writes or GPU allocation."""
import json
from pathlib import Path
import runpy
from statistics import median
import sys
from time import perf_counter
from PIL import Image, ImageDraw, ImageOps
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from services.ai.features.object_removal import workflow
from services.ai.features.object_removal.service import boundary_metric, visual_change
from services.ai.catalog.samples import collection_path

OUT = ROOT/'workspace/diagnostics/removal-v36-cpu'
BASE = runpy.run_path(str(ROOT/'scripts/benchmark-object-removal.py'))
DATA = collection_path(ROOT,'object-removal-benchmark')


def cases():
    for case in BASE['prepare']():
        folder = DATA/case['id']
        yield (case['id'], *(Image.open(folder/(key+'.png')).convert(mode)
                              for key,mode in [('clean','RGB'),('source','RGB'),('mask','L')]))
    demos = sorted(p for p in (ROOT/'samples/demo').rglob('*') if p.suffix.lower() in ('.png','.jpg','.jpeg','.webp'))
    if not demos:
        raise RuntimeError('Không tìm thấy bộ ảnh demo.')
    for i in range(160):
        file = demos[i%len(demos)]
        with Image.open(file) as image:
            clean = ImageOps.exif_transpose(image).convert('RGB')
        clean.thumbnail((768,768))
        w,h = clean.size
        mask = Image.new('L',clean.size)
        draw = ImageDraw.Draw(mask)
        rng = np.random.default_rng(3600+i)
        x,y = int(w*rng.uniform(.25,.75)),int(h*rng.uniform(.25,.75))
        n = min(w,h)//10
        kind = (i//len(demos)+i)%5
        if kind == 0:
            draw.line((0,y,x,y+n,w,y-n),255,3)
        elif kind == 1:
            draw.ellipse((0,y,n,y+n),255)
        elif kind == 2:
            for k in (-1,1):
                draw.ellipse((x+k*n-6,y-6,x+k*n+6,y+6),255)
        elif kind == 3:
            draw.rectangle((x-5,y-5,x+5,y+5),255)
        else:
            draw.rounded_rectangle((x-n,y-n,x+n,y+n),radius=8,fill=255)
        source = clean.copy()
        source.paste((210,48,87),(0,0,w,h),mask)
        yield f'demo-{i:03d}-{file.stem}',clean,source,mask


def main():
    OUT.mkdir(parents=True,exist_ok=True)
    rows=[]
    for name,clean,source,mask in cases():
        # Simulate a protected island in the middle of the selected object.
        pixels = np.asarray(mask).copy()
        y,x = np.argwhere(pixels>16)[np.count_nonzero(pixels>16)//2]
        pixels[max(0,y-1):y+2,max(0,x-1):x+2] = 0
        allowed = Image.fromarray(pixels)
        route = workflow.plan(source,allowed,{'removalEngine':'auto'})
        started=perf_counter()
        result=workflow.local_fill(source,allowed)
        seconds=perf_counter()-started
        check=visual_change(source,result,allowed)
        check['boundaryError']=boundary_metric(source,result,allowed)
        quality=workflow.diagnostics(source,result,allowed,check)
        metrics=BASE['measure'](clean,source,result,allowed,allowed)
        if metrics['outsideMaxDifference'] or result.size!=source.size:
            raise AssertionError(name)
        rows.append(dict(case=name,seconds=round(seconds,5),suggested=route['engine'],quality=quality,**metrics))
    summary=dict(cases=len(rows),outsideIntact=sum(r['outsideMaxDifference']==0 for r in rows),
                 improved=sum(r['improvedOverInput'] for r in rows),
                 suggestedCPU=sum(r['suggested']=='opencv' for r in rows),
                 medianSeconds=median(r['seconds'] for r in rows),
                 medianMaskedMAE=median(r['maskedMAE'] for r in rows),
                 method='OpenCV Telea only, 40 synthetic + 160 synthetic occlusions on bundled demo images')
    (OUT/'summary.json').write_text(json.dumps(dict(summary=summary,rows=rows),indent=2),encoding='utf8')
    print(json.dumps(summary))


if __name__=='__main__':
    main()
