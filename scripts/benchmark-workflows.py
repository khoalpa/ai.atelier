"""End-to-end local image workflows. Isolate families, keeping Qwen edits in a shared process."""
from pathlib import Path
import os, sys, time, json, traceback, shutil, base64, io, uuid
os.environ.update(HF_HUB_OFFLINE='1', TRANSFORMERS_OFFLINE='1',YOLO_OFFLINE='true',HF_HUB_DISABLE_PROGRESS_BARS='1')
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
os.chdir(ROOT)
from PIL import Image, ImageStat, ImageOps
import torch
M=ROOT/'models'
prompt='A red ceramic teapot on an oak table by a sunlit window, warm morning light, realistic product photograph.'
seed=4242
def encode(image):
    buf=io.BytesIO()
    image.save(buf,format='PNG')
    return 'data:image/png;base64,'+base64.b64encode(buf.getvalue()).decode()

def run():
    if name=='idm-reference':
        from services.ai.features.tryon.idm_runtime import load_pipeline,densepose_image,generate
        source=Image.open(ROOT/'samples/demo/people/people-01.png').convert('RGB')
        garment=Image.open(ROOT/'samples/demo/garments/garment-01.png').convert('RGB')
        w,h=source.size
        mask=Image.new('L',source.size,0)
        mask.paste(255,(int(.30*w),int(.24*h),int(.7*w),int(.55*h)))
        pose=densepose_image(source,M/'pose/densepose/densepose_r50_fpn_dl_fixed.torchscript')
        pipe=load_pipeline(M/'tryon/IDM-VTON',ROOT/'vendor/IDM-VTON','cuda')
        img=generate(pipe,source,garment,mask,pose,'upper_body',lambda p,**kw:p(**kw),
                     width=384,height=512,num_inference_steps=10,guidance_scale=2.0,
                     generator=torch.Generator('cuda').manual_seed(seed))
        img.save(dest/'result.png')
        return dict(scope='offline reference',steps=10)
    return workflow()

def active_clock():
    # Windows perf_counter includes time spent in suspend.
    if sys.platform == 'win32':
        import ctypes
        ticks = ctypes.c_ulonglong()
        if not ctypes.windll.kernel32.QueryUnbiasedInterruptTime(ctypes.byref(ticks)):
            raise ctypes.WinError()
        return ticks.value / 10_000_000
    return time.monotonic()


def measure(case, folder=None):
    global name,dest
    name=case
    if not name.replace('-','').isalnum():
        raise ValueError(name)
    dest=folder or ROOT/'workspace/diagnostics/workflows'/name
    dest.mkdir(exist_ok=True,parents=True)
    start=active_clock()
    elapsed_start=time.perf_counter()
    info=dict(case=name,seed=seed)
    if os.getenv('ATELIER_BENCH_RUN'):
        info['runId']=os.environ['ATELIER_BENCH_RUN']
    try:
        torch.cuda.reset_peak_memory_stats()
        info.update(run())
        torch.cuda.synchronize()
        with Image.open(dest/'result.png') as im:
            stats=ImageStat.Stat(im.convert('RGB'))
            info.update(size=im.size,stddev=stats.stddev)
            if max(stats.stddev)<1:
                raise ValueError('Blank output')
        info['ok']=True
    except Exception as e:
        info.update(ok=False,error=str(e)[:800])
        traceback.print_exc()
    info.update(seconds=round(active_clock()-start,2),wallSeconds=round(time.perf_counter()-elapsed_start,2),peakMiB=round(torch.cuda.max_memory_allocated()/2**20,1),reservedMiB=round(torch.cuda.max_memory_reserved()/2**20,1))
    if sys.platform == 'win32':
        try:
            import psutil
            info['processPeakWorkingSetBytes']=psutil.Process().memory_info().peak_wset
        except (ImportError, AttributeError, OSError):
            pass
    (dest/'report.json').write_text(json.dumps(info,ensure_ascii=False,indent=2),encoding='utf8')
    print(info)
    return info['ok']

def workflow():
    import services.ai.runtime.configuration as cfg
    cfg.OUTPUTS=dest.parent/'_runs'/'outputs'
    cfg.JOBS_DIR=dest.parent/'_runs'/'jobs'
    for folder in [cfg.OUTPUTS,cfg.JOBS_DIR]:
        folder.mkdir(exist_ok=True,parents=True)
    from services.ai.tasks.dispatch import dispatch_generation
    from services.ai.catalog.samples import sample_id_for_path
    source=ROOT/'samples/demo/objects/real-vase.jpg'
    sample=sample_id_for_path(ROOT,source)
    job='bench-'+name+'-'+uuid.uuid4().hex[:8]
    body=dict(jobId=job,count=1,seed=seed)
    if name in ('chroma','klein','sd35','realvis'):
        route='/chroma-generate'
        body.update(prompt=prompt,modelId={'chroma':'flux-chroma1-hd','klein':'flux-2-klein-4b','sd35':'sd35-medium','realvis':'realvisxl-v3-inpaint'}[name],width=512,height=512,steps=4 if name=='klein' else 12,quality='fast')
        if name == 'sd35':
            body.update(steps=28,quality='balanced',skipLayerGuidance=True)
    elif name=='depth':
        route='/qwen-depth-generate'
        body.update(sampleId=sample,prompt='A ceramic vase on a wooden table, natural window light, realistic photography.',steps=10,maxSide=512,guidance=4)
    else:
        return other(name,body,source,sample)
    result=dispatch_generation(route,body)
    assert result['ok']
    file=ROOT/result['file'] if name=='depth' else cfg.OUTPUTS/'chroma'/result['results'][0]['source']
    shutil.copyfile(file,dest/'result.png')
    return dict(route=route,steps=body['steps'],source=str(file.relative_to(ROOT)),inference=result.get('inferenceSeconds'),
                geometry=result['results'][0].get('geometry') if name=='sd35' else None,
                skipLayerGuidance=body.get('skipLayerGuidance',False),prompt=body['prompt'])

def other(name,body,source,sample):
    from services.ai.tasks.dispatch import dispatch_generation
    from services.ai.runtime.factory import task_context
    from services.ai.runtime import configuration as cfg
    from services.ai.catalog.samples import sample_id_for_path
    import hashlib
    if name in ('enhance','outpaint'):
        source=ROOT/'samples/demo/objects/object-01.png'
    if name in ('face','regenerate','makeup','compare'):
        source=ROOT/'samples/demo/faces/face-01.png'
    if name in ('anatomy','catvton','idm','batch'):
        source=ROOT/'samples/demo/people/people-01.png'
    sample=sample_id_for_path(ROOT,source)
    im=ImageOps.exif_transpose(Image.open(source)).convert('RGB')
    w,h=im.size
    mask=Image.new('L',im.size,0)
    body.update(sampleId=sample,sourceSha256=hashlib.sha256(source.read_bytes()).hexdigest())
    if name=='florence':
        from services.ai.imaging.segmentation import transformer_detect_regions
        result=transformer_detect_regions(im,'florence-2',['vase'],.25)
        result['mask'].save(dest/'result.png')
        return dict(objects=len(result['items']),route='/detect-regions')
    if name=='enhance':
        route='/enhance'
        body.update(method='ai2x')
    elif name in ('face','regenerate'):
        from services.ai.features.character.service import plan
        route='/character-render'
        body.update(mode='face',expression='smile',personIds=[0])
        p=plan(body,task_context())
        body.update(planHash=p['planHash'],targetPoses=p['targetPoses'])
        if name=='regenerate':
            parent=dispatch_generation(route,body)
            route='/character-regenerate'
            body=dict(jobId=body['jobId']+'-new',file=parent['results'][0]['file'])
    elif name in ('makeup','compare'):
        route='/makeup' if name=='makeup' else '/makeup-compare'
        body.update(renderer='color',faceIndex=0,editableMask=encode(Image.new('L',im.size,255)))
        if name=='compare':
            body.update(comparisonStyles=[dict(name=k,id=k,settings=dict(style='natural',renderer='color',intensity=k)) for k in ['light','bold']])
    elif name in ('catvton','idm','batch'):
        route='/batch-tryon' if name=='batch' else '/tryon'
        mask.paste(255,(int(.30*w),int(.24*h),int(.7*w),int(.55*h)))
        garment=Image.open(ROOT/'samples/demo/garments/garment-01.png').convert('RGB')
        body.update(garmentImage=encode(garment),modelId='idm-vton' if name=='idm' else 'catvton',
                    editableMask=encode(mask),autoMask=False,reconstructExposedBody=False,preprocessGarment=False,
                    steps=10,guidance=2,maxSide=512,expand=0,blur=0,maxRetries=0,repairSeams=False,generativeRefine=False,bodyRepairMode='off')
        if name=='batch':
            body.update(onlyQualityPassed=False,onlyConfident=False,sampleIds=[sample,sample_id_for_path(ROOT,source.with_name('people-02.png'))])
    elif name in ('inpaint','anatomy','outpaint'):
        body.update(modelId='qwen-image-controlnet-inpainting',steps=6,allowFastPreview=True,minimumEffectiveSteps=6,strength=1.0,guidance=4,maxSide=512,
                    autoRetry=False,semanticCheck=False,livePreview=False)
        route='/'+name
        if name=='inpaint':
            prior=dest.parent/'florence'
            if not (prior/'report.json').exists() or not json.loads((prior/'report.json').read_text(encoding='utf-8')).get('ok'):
                raise RuntimeError('Florence-2 must first provide a valid mask')
            mask=Image.open(prior/'result.png').convert('L')
            if mask.size!=im.size: raise ValueError('Mask mismatch')
            body.update(editableMask=encode(mask),removalTarget='custom',objectLabel='vase',fillMode='background',removeEdgeHalo=True,removeContactShadow=True,repairContactEdge=True,
                        prompt='Reconstruct the empty background naturally.',negativePrompt='vase, visible seam')
        elif name=='outpaint':
            body.update(width=w+128,height=h,left=64,top=0,overlap=32,prompt='Continue the same scene naturally.')
        else:
            route='/anatomy-inpaint'
            body.update(bodyPart='right_hand',personId=0,anatomyMode='strict')
        if body.get('prompt'):
            body['confirmedPrompts']=dict(prompt=body['prompt'],negativePrompt=body.get('negativePrompt',''))
    else:
        raise ValueError(name)
    result=dispatch_generation(route,body)
    if not result.get('ok'):
        raise RuntimeError(str(result.get('error','workflow failed')))
    if name=='batch':
        if result['completed']!=result['requested']:
            raise ValueError(str(result['errors']+result['skippedItems']))
        result['results']=[dict(file=i['selected'],seed=i['selectedSeed']) for i in result['items']]
    items=result.get('results') or [result]
    files=[]
    def export(item):
        for child in item.get('results',[]):
            export(child)
        path=item.get('file','')
        data=item.get('image','')
        if path and (ROOT/path).is_file():
            img=Image.open(ROOT/path)
        elif isinstance(data,str) and data.startswith('data:image'):
            img=Image.open(io.BytesIO(base64.b64decode(data.split(',',1)[1])))
        else:
            return
        target=dest/('result.png' if not files else f'result-{len(files)+1}.png')
        img.save(target)
        files.append(target.name)
    for item in items:
        export(item)
    if not files:
        raise ValueError(str([list(i.keys()) for i in items])[:500])
    return dict(route=route,sample=sample,files=files,steps=body.get('steps'),seeds=[i.get('seed') for i in items])

def geometry_matrix(only=()):
    global seed, prompt
    root = ROOT/'workspace/diagnostics/sd35-angle'
    from services.ai.features.generation import geometry
    def capture(image,kind,text):
        issues = original_check(image,kind,text)
        captures.append(image.copy())
        return issues
    original_check = geometry.check
    prompts = dict(teapot=prompt,
        bicycle='A single blue city bicycle, two round wheels, side view, entire bicycle visible, studio product photo on a light gray background.',
        chair='A single wooden dining chair with four straight legs and one backrest, three-quarter view, full object on white, studio photograph.',
        glasses='A pair of round eyeglasses with two lenses, one bridge and two open temples, three-quarter view, product photograph on a wooden table.')
    if set(only)-prompts.keys():
        raise ValueError('Unknown geometry subject')
    results = []
    for subject, text in prompts.items():
        prompt = text
        for seed in (4242, 17, 9031):
            folder = root/f'{subject}-{seed}'
            if not only or subject in only:
                captures = []
                geometry.check = capture
                try:
                    measure('sd35',folder)
                finally:
                    geometry.check = original_check
                for n,image in enumerate(captures,1):
                    image.save(folder/f'attempt-{n}.png')
            elif not (folder/'report.json').exists():
                continue
            results.append(dict(folder=folder.name,**json.loads((folder/'report.json').read_text(encoding='utf8'))))
            (root/'summary.json').write_text(json.dumps(results,indent=2,ensure_ascii=False),encoding='utf8')
    from workflow_report import geometry_gallery
    geometry_gallery(root)
    return all(row['ok'] for row in results)


if __name__=='__main__':
    if sys.argv[1]=='--geometry':
        raise SystemExit(0 if geometry_matrix(sys.argv[2:]) else 1)
    if len(sys.argv)<2:
        raise SystemExit('Specify workflow names')
    if sys.argv[1:]==['--report']:
        from workflow_report import build
        build()
        raise SystemExit(0)
    if sys.argv[1:]==['--all']:
        import subprocess
        groups=['sd35','realvis','klein','chroma','depth','florence','makeup','compare','face','regenerate','enhance','catvton','batch','idm','anatomy outpaint inpaint']
        outcomes=[]
        run_id=uuid.uuid4().hex
        for group in groups:
            cases=group.split()
            proc=subprocess.run([sys.executable,'-X','utf8',__file__,*cases],
                                env=dict(os.environ, ATELIER_BENCH_RUN=run_id))
            outcomes.append(proc.returncode==0)
            for case in cases:
                report=ROOT/'workspace/diagnostics/workflows'/case/'report.json'
                try:
                    current=json.loads(report.read_text(encoding='utf8')).get('runId')==run_id
                except (FileNotFoundError, json.JSONDecodeError):
                    current=False
                if not current:
                    outcomes.append(False)
                    report.parent.mkdir(parents=True,exist_ok=True)
                    report.write_text(json.dumps(dict(case=case,ok=False,runId=run_id,
                        error=f'Missing report after process exit {proc.returncode}')),encoding='utf8')
        from workflow_report import build
        build()
    else:
        outcomes=[measure(case) for case in sys.argv[1:]]
    sys.exit(0 if all(outcomes) else 1)

