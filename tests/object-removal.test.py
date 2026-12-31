from helpers.ai_source import read_source
"""Regressions for actual erase semantics, ROI geometry and orchestration."""
import ast
from contextlib import nullcontext
from datetime import datetime, timezone
import json
from pathlib import Path
import sys
import tempfile
import time
from types import SimpleNamespace
from unittest.mock import patch

import cv2
import numpy as np
from PIL import Image, ImageFilter, ImageOps

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from services.ai.features.object_removal.service import (blend_removal, visual_change, assess_removal, model_settings,
                            removal_regions, prepare_region, restore_region, removal_rank,
                            retry_strategy, suppress_replacement, contact_shadow, contact_seam)

def check_shadow():
    src = Image.new('RGB',(840,480),(55,55,55))
    src.paste((180,180,180),(0,360,840,480))
    mask = Image.new('L',src.size)
    mask.paste(255,(210,40,630,360))
    assert contact_shadow(src,mask) is None
    src.paste((90,90,90),(300,361,540,384))
    rows,cols,rgb = contact_shadow(src,mask)
    assert rgb.mean()>130 and rows.min()>=360
    protected = Image.new('L',src.size)
    protected.putpixel((425,375),255)
    assert contact_shadow(src,mask,protected) is None

check_shadow()

def check_seam():
    src = Image.new('RGB',(1000,600),(55,55,55))
    src.paste((180,180,180),(0,440,1000,600))
    mask = Image.new('L',src.size)
    mask.paste(255,(200,40,800,330))
    mask.paste(255,(365,300,635,446))
    rows,cols,targets,opacity = contact_seam(src,mask)
    assert rows.min()>=392 and rows.max()<=488
    assert np.all((opacity>0)&(opacity<=1))
    assert np.allclose(targets[rows<440],55) and np.allclose(targets[rows>=440],180)
    protected = Image.new('L',src.size)
    protected.putpixel((500,440),255)
    assert contact_seam(src,mask,protected) is None
    assert contact_seam(Image.new('RGB',src.size,'white'),mask) is None
    fabric = np.array(src)
    fabric[440:,::6] = 198
    rows,cols,targets,_ = contact_seam(Image.fromarray(fabric),mask)
    assert targets[rows>=450].std()>4
    assert np.all(targets[rows<435] == 55)

check_seam()

def check_replacement():
    src = Image.new('RGB',(480,240),(40,90,50))
    hole = Image.new('L',src.size)
    hole.paste(255,(120,30,360,210))
    generated = src.copy()
    generated.paste('red',(120,30,360,210))
    restored, report = suppress_replacement(src,generated,hole)
    assert report['applied'] and restored.tobytes() == src.tobytes()
    assert suppress_replacement(src,src,hole)[1] is None
    assert suppress_replacement(src,generated,hole,hole)[1] is None
    src.paste('white',(360,0,480,240))
    assert suppress_replacement(src,generated,hole)[1] is None

check_replacement()

def check_sloping_edge():
    yy, xx = np.indices((480, 840))
    boundary = 360 - .09*(xx-420)
    background = np.where(yy < boundary, 55, 170).astype('uint8')
    src = Image.fromarray(background).convert('RGB')
    mask = Image.new('L',src.size)
    mask.paste(255,(210,40,630,360))
    generated = src.copy()
    generated.paste('red',(210,40,630,360))
    restored, info = suppress_replacement(src,generated,mask)
    assert abs(info['supportSlope']+.09)<.01
    # A horizontal transfer copies the light table into the dark band.
    test = (np.asarray(mask)>0) & (yy < boundary-5)
    assert np.asarray(restored)[test].max() < 80
    assert np.array_equal(np.asarray(restored)[yy>=360],np.asarray(src)[yy>=360])

check_sloping_edge()
from services.ai.imaging.blending import (adaptive_object_removal_feather,
                                          clean_object_removal_mask,
                                          refine_background_structure)

mask = Image.new('L', (160, 160)); mask.paste(255, (60, 60, 100, 100))
source = Image.new('RGB', mask.size, (128, 128, 128)); source.paste((180, 30, 30), (60, 60, 100, 100))
perfect = Image.new('RGB', source.size, (128, 128, 128))
allowed = mask.filter(ImageFilter.MaxFilter(13))
result, _, metrics = blend_removal(source, perfect, mask, allowed)
assert np.array_equal(np.asarray(result)[np.asarray(mask)>0], np.asarray(perfect)[np.asarray(mask)>0])
assert np.array_equal(np.asarray(result)[np.asarray(allowed)==0], np.asarray(source)[np.asarray(allowed)==0])
protected = Image.new('L', source.size); protected.paste(255, (70, 70, 75, 75))
locked, _, _ = blend_removal(source, perfect, mask, allowed, protected)
assert np.array_equal(np.asarray(locked)[np.asarray(protected)>0], np.asarray(source)[np.asarray(protected)>0])
empty, _, _ = blend_removal(source, perfect, Image.new('L', source.size), Image.new('L', source.size))
assert np.array_equal(empty, source)
edge = Image.new('L', source.size); edge.paste(255, (0, 0, 160, 20))
edge_result, _, _ = blend_removal(source, perfect, edge, edge)
assert np.array_equal(np.asarray(edge_result)[:20], np.asarray(perfect)[:20])

recolored = source.copy(); recolored.paste((30, 30, 180), (60, 60, 100, 100))
change = visual_change(source, recolored, mask)
assert not change['accepted'] and change['changedPixelRatio'] == 1
positive = {'available': True, 'detected': True}
negative = {'available': True, 'detected': False}
unknown = {'available': False, 'detected': False}
assert assess_removal(change, positive, positive)['status'] == 'residual'
assert not assess_removal(change, positive, unknown)['accepted']
assert not assess_removal(change, negative, negative)['accepted']
low = perfect.copy(); low.paste((138, 138, 138), (60, 60, 100, 100))
removed = assess_removal(visual_change(low, perfect, mask), positive, negative)
assert removed['accepted'] and removed['changedPixelRatio'] == 0
assert not assess_removal(removed, positive, negative, .001)['accepted']
invalid = visual_change(source, perfect, Image.new('L', source.size))
assert not assess_removal(invalid, positive, negative)['accepted']

settings = model_settings({'guidance': 30, 'strength': .55}, {'strength': .9}, 'flux')
assert settings['strength'] == .55 and settings['guidance'] == 30
for invalid in ({'guidance': 51}, {'strength': float('nan')}, {'steps': 0}):
    try: model_settings(invalid, {}, 'flux')
    except ValueError: pass
    else: raise AssertionError('Invalid settings accepted')

large = Image.new('RGB', (3200, 2400), 'gray')
thin = Image.new('L', large.size); thin.paste(255, (1600, 1100, 1602, 1300))
regions = removal_regions(thin, 96)
box = regions[0]
assert box[2]-box[0] < 400 and box[3]-box[1] < 500
crop, local_mask, original_size = prepare_region(large, thin, box, 1024)
assert crop.width % 64 == crop.height % 64 == 0
assert np.asarray(local_mask).sum() > np.asarray(thin).sum()
assert restore_region(crop, box, original_size).size == (box[2]-box[0], box[3]-box[1])
separate = Image.new('L', large.size); separate.paste(255, (100,100,120,120)); separate.paste(255, (3000,2200,3020,2220))
assert len(removal_regions(separate)) == 2
assert len(removal_regions(separate, max_regions=1)) == 1
assert removal_rank({'seed': 1, 'removalCheck': removed}) < removal_rank({'seed': 2, 'removalCheck': change})
assert retry_strategy({'status':'residual'})['maskDilate'] > 0
assert retry_strategy({'status':'unchanged'})['strengthDelta'] > 0
assert retry_strategy({'status':'preservation-failed'})['strengthDelta'] < 0
noisy = mask.copy(); noisy.putpixel((4, 4), 255); noisy.putpixel((80, 80), 0)
cleaned, cleanup = clean_object_removal_mask(noisy)
assert cleaned.getpixel((4, 4)) == 0 and cleaned.getpixel((80, 80)) == 255
assert cleanup['removedSpecks'] == 1 and cleanup['filledPinholes'] >= 1
assert adaptive_object_removal_feather(mask, 16) <= 10
structured, structural_mask, structural = refine_background_structure(source, perfect, mask, 6)
assert structured.size == source.size and structural_mask.size == mask.size
print('OK: clean core, protected holes, borders, conservative scoring, low contrast, model settings, thin ROI and disconnected objects.')

# Exercise the production orchestration with a fake model: same code path as API,
# real files in a temporary directory, no GPU or user image mutation.
tree = ast.parse(read_source(ROOT/'ai_service.py', encoding='utf-8'))
names = {'inpaint', 'effective_step_policy', 'prepare_dual_inpaint_masks',
         'adaptive_inpaint_context_padding', 'inpaint_removal_check',
         'texture_preserving_core_recovery', 'detect_core_structural_artifacts', 'adaptive_local_edge_blend',
         'adaptive_object_removal_feather', 'clean_object_removal_mask', 'refine_background_structure'}
nodes = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name in names]
for node in nodes: node.decorator_list = []
class Generator:
    def __init__(self, **kwargs): pass
    def manual_seed(self, value): self.seed = value; return self

with tempfile.TemporaryDirectory() as folder:
    root = Path(folder)
    # Real removal inputs contain selected objects; a blank grey wall would be
    # correctly restored unchanged by predictable-background continuation.
    fixture=large.copy()
    fixture.paste((190,35,35),mask=Image.fromarray(np.maximum(np.asarray(thin),np.asarray(separate))))
    fixture.save(root/'source.png')
    calls, updates = [], []
    trace = {}
    pipe = SimpleNamespace()
    def pipeline(_, **kwargs):
        calls.append(kwargs)
        kwargs['callback_on_step_end'](pipe, 0, 0, {})
        return SimpleNamespace(images=[Image.new('RGB', (kwargs['width'], kwargs['height']), (160, 160, 160))])
    ns = dict(np=np, cv2=cv2, Image=Image, ImageFilter=ImageFilter, ImageOps=ImageOps,
              Path=Path, time=time, datetime=datetime, timezone=timezone, json=json,
              ROOT=root, OUTPUTS=root/'outputs', device='cpu', INPAINT_MODEL=root/'model', inpaint_pipe=None,
              active_loras=[], torch=SimpleNamespace(cuda=SimpleNamespace(is_available=lambda: False, OutOfMemoryError=MemoryError, empty_cache=lambda:None),
                    Generator=Generator, inference_mode=nullcontext),
              safe_sample=lambda _:root/'source.png', decode_mask=lambda value,size: separate if value=='two' else thin,
              persist_job_request=lambda *a:None, update_job=lambda *a,**kw:updates.append(kw), ensure_job_active=lambda _:None,
              inpaint_model_entry=lambda _:None, detect_inpaint_architecture=lambda *a:'flux',
              release_inpaint=lambda:None, load_inpaint_pipe=lambda *a:pipe,
              resolved_inpaint_profile=lambda *a:{'nativeResolution':1024,'strength':1,'guidance':30,'steps':40,'supportsNegativePrompt':False},
              resolve_inpaint_prompts=lambda body,*a:{'prompt':body['confirmedPrompts']['prompt'],'negativePrompt':body['confirmedPrompts']['negativePrompt'],'generatedNegativePrompt':''},
              prompt_trace_context=SimpleNamespace(get=lambda:trace), prompt_history=lambda:[],
              semantic_inpaint_residual_check=lambda *a:positive, traced_pipeline_call=pipeline,
              build_inpaint_negative_prompt=lambda *a:'unused', prompt_text=lambda _: ' MUST NOT BE APPENDED',
              output_url=__import__('services.ai.imaging.segmentation',fromlist=['output_url']).output_url)
    exec(compile(ast.Module(body=nodes,type_ignores=[]), '<inpaint>', 'exec'), ns)
    request = dict(sampleId='source', editableMask='one', fillMode='background', removalTarget='custom',
                   objectLabel='cup', count=1, steps=12, strength=.55, guidance=30, maxSide=512,
                   confirmedPrompts={'prompt':'Continuous gray tabletop.', 'negativePrompt':''},
                   autoRetry=True, maxAutoRetries=1, livePreview=False, semanticCheck=True)
    with patch.dict(sys.modules, {'services.ai.prompting.limits':SimpleNamespace(split_flux_prompts=lambda pipe,text:({'prompt':text,'prompt_2':text},{}))}):
        output = ns['inpaint']({**request, 'removalSurface':'fine', 'removeEdgeHalo':True})
        metadata=json.loads((root/output['directory']/'metadata.json').read_text(encoding='utf8'))
        assert metadata['maskCleanup']['surface']=='fine'
        assert metadata['maskCleanup']['haloRadius']==1
        assert metadata['dualMask']['compositeExpand']<=2
        assert output['attemptedVariants'] == 2, 'Confirmed prompts must allow retry'
        assert all(call['prompt'] == 'Continuous gray tabletop.' for call in calls)
        assert all(call['strength'] == .55 and call['guidance_scale'] == 30 for call in calls)
        assert all('negative_prompt' not in call and 'padding_mask_crop' not in call for call in calls)
        assert output['width'] == 3200 and output['height'] == 2400
        assert output['results'][0]['outsideMaskMAE'] == 0
        assert output['regionCount'] == 1 and calls[0]['image'].width < 512
        calls.clear()
        ns['semantic_inpaint_residual_check'] = lambda *a:unknown
        output = ns['inpaint']({**request, 'editableMask':'two',
                                 'garmentStructure':dict(enabled=True, preview=True)})
        run = root/output['directory']
        assert output['structurePreview'] == f'/outputs/{run.name}/preview.png' and (run/'preview.png').is_file()
        for item in output['results']:
            assert item['image'] == f"/outputs/{run.name}/result_seed_{item['seed']}.png"
            assert Image.open(root/item['file']).size == (3200, 2400)
        assert 'base64' not in json.dumps(output, default=str)
        assert output['results'][0]['removalCheck']['garmentStructure']['level'] == 'balanced'
        assert output['regionCount'] == 2 and len(calls) == 2
        assert output['attemptedVariants'] == 1, 'Unverified is not a reason to spend a retry'
        assert not output['results'][0]['removalCheck']['accepted']
        calls.clear()
        checks = iter([positive, negative])
        ns['semantic_inpaint_residual_check'] = lambda *a:next(checks)
        output = ns['inpaint'](request)
        assert output['removalPassed'] == 1 and len(calls) == 1
        calls.clear()
        ns['semantic_inpaint_residual_check'] = lambda *a:unknown
        output = ns['inpaint']({**request, 'removalEngine':'local','count':4,'autoRetry':True})
        assert output['modelId']=='opencv-telea' and not calls
        assert output['attemptedVariants']==1 and not output['removalPassed']
        assert output['results'][0]['outsideMaskMAE']==0
        assert output['results'][0]['removalCheck']['quality']['score'] is not None
        attempted_sizes=[]
        def constrained(pipe, **kwargs):
            attempted_sizes.append(max(kwargs['width'],kwargs['height']))
            if len(attempted_sizes)==1:
                raise MemoryError('simulated VRAM pressure')
            return pipeline(pipe,**kwargs)
        ns['traced_pipeline_call']=constrained
        output=ns['inpaint']({**request,'maxSide':768,'adaptiveMemory':True,'autoRetry':False})
        assert attempted_sizes==[768,512] and output['effectiveSettings']['memoryFallbacks'][0]['resolution']==512
        ns['traced_pipeline_call']=pipeline
        # A checkpoint saved by an older version has no file or image address.
        from services.ai.runtime import metadata as records
        ns['persist_job_request']=lambda *a:root/'again.request.json'
        ns['semantic_inpaint_residual_check']=lambda *a:unknown
        first=ns['inpaint']({**request,'jobId':'again','count':2})
        checkpoint=records.read(root/'again.checkpoint.json')
        del checkpoint['entries'][1:]
        for entry in checkpoint['entries']: entry['result'].pop('file')
        assert 'base64' not in json.dumps(checkpoint)
        records.write(root/'again.checkpoint.json',checkpoint)
        calls.clear()
        resumed=ns['inpaint']({**request,'jobId':'again','count':2,'resume':True})
        assert len(calls)==1, 'Only the missing variant is generated'
        assert resumed['directory']==first['directory']
        assert [(i['file'],i['image']) for i in resumed['results']]==[(i['file'],i['image']) for i in first['results']]
        # Interrupted after the last variant was saved: only the finishing step is left.
        # The local engine never retries, so its variant loop has nothing to visit at all.
        for job,options in (('again',dict(count=2)),('finished',dict(removalEngine='local'))):
            ns['persist_job_request']=lambda *a,job=job:root/f'{job}.request.json'
            if job!='again': first=ns['inpaint']({**request,**options,'jobId':job})
            written=root/first['directory']/'metadata.json'
            before=json.loads(written.read_text(encoding='utf8'))
            written.unlink()
            calls.clear()
            resumed=ns['inpaint']({**request,**options,'jobId':job,'resume':True})
            assert not calls, 'Every variant was already saved'
            assert resumed['directory']==first['directory'] and resumed['selectedSeed']==first['selectedSeed']
            assert [(i['file'],i['image']) for i in resumed['results']]==[(i['file'],i['image']) for i in first['results']]
            after=json.loads(written.read_text(encoding='utf8'))
            for key in ('textureRecovery','textureRecoveryAmount','structuralRefine','removalChecks','autoRetry','totalEffectiveSteps'):
                assert after[key]==before[key], key
        ns['persist_job_request']=lambda *a:None
        # A red object stands on a light table and leaves a shadow in front of it.
        scene=Image.new('RGB',(840,480),(55,55,55))
        scene.paste((180,180,180),(0,360,840,480))
        scene.paste((90,90,90),(300,361,540,384))
        scene.paste((190,35,35),(210,40,630,360))
        scene.save(root/'shadow.png')
        selected=Image.new('L',scene.size); selected.paste(255,(210,40,630,360))
        source_sample,source_mask=ns['safe_sample'],ns['decode_mask']
        ns['safe_sample'],ns['decode_mask']=lambda _:root/'shadow.png',lambda *a:selected
        for engine in ('auto','local'):
            plain=ns['inpaint']({**request,'removalEngine':engine})
            output=ns['inpaint']({**request,'removalEngine':engine,'removeContactShadow':True,'repairContactEdge':True})
            assert Image.open(root/plain['results'][0]['file']).getpixel((420,375))==(90,90,90)
            assert min(Image.open(root/output['results'][0]['file']).getpixel((420,375)))>150, 'The shadow is still there'
            result=output['results'][0]
            assert result['outsideMaskMAE']==0 and result['removalCheck']['quality']['score'] is not None
            run=root/output['directory']
            assert json.loads((run/'metadata.json').read_text(encoding='utf8'))['maskCleanup']['shadowPixels']>0
            assert Image.open(run/'editable_mask.png').getpixel((420,375))==255
            assert Image.open(run/'object_mask.png').getpixel((420,375))==0
        ns['safe_sample'],ns['decode_mask']=source_sample,source_mask
        calls.clear()
        def cancel_after_first_region(_):
            if calls: raise RuntimeError('cancelled-between-regions')
        ns['ensure_job_active'] = cancel_after_first_region
        try: ns['inpaint']({**request, 'editableMask':'two'})
        except RuntimeError as error: assert str(error)=='cancelled-between-regions'
        else: raise AssertionError('Cancellation ignored')
        assert len(calls) == 1
        print('OK: confirmed retry, immutable prompts/settings, FLUX ROI calls, full-size output and unknown-detector handling.')


def check_garment_structure():
    from services.ai.features.object_removal.structure import plan_structure, repair_structure

    fabric = np.full((120, 160, 3), 170, np.uint8)
    fabric[:, :90] = (190, 120, 90)
    cv2.line(fabric, (90, 40), (135, 80), (110, 110, 110), 2)
    mask = Image.new('L', (160, 120))
    mask.paste(255, (30, 15, 110, 100))
    keep = Image.new('L', mask.size)
    keep.paste(255, (41, 30, 45, 35))
    source = Image.fromarray(fabric)
    reduced, locked, plan, _ = plan_structure(source, mask, keep, {}, 'reconstruct_body')
    assert plan[2]['effectiveLevel'] == 'high'
    assert locked.getpixel((102, 51)) and not reduced.getpixel((102, 51))
    assert locked.getpixel((43, 32)) and reduced.getpixel((60, 55))
    light, _, _, _ = plan_structure(source, mask, keep, dict(level='light'), 'reconstruct_body')
    assert light.getpixel((102, 51))

    fabric[:] = 170
    fabric[60:62] = 80
    mask = Image.new('L', mask.size)
    mask.paste(255, (70, 45, 90, 75))
    fabric[np.asarray(mask)>0] = 50
    source = Image.fromarray(fabric)
    generated = Image.new('RGB', mask.size, (170,)*3)
    reduced, _, plan, _ = plan_structure(source, mask, None, {}, 'background')
    assert np.array_equal(reduced, mask)
    reduced.putpixel((78, 60), 0)
    output, metrics = repair_structure(source, generated, reduced, plan)
    assert metrics['repaired'] and metrics['error'] < metrics['initialError']
    outside = np.asarray(reduced) == 0
    assert np.array_equal(np.asarray(output)[outside], np.asarray(generated)[outside])
    _, _, audit, _ = plan_structure(source, mask, None, dict(repair=False), 'background')
    unchanged, original = repair_structure(source, generated, reduced, audit)
    assert unchanged is generated and original['repaired'] == 0
    def rank(info):
        return removal_rank(dict(seed=42, removalCheck=dict(accepted=True, garmentStructure=info)))
    assert rank(metrics) < rank(original)
    print('OK: lapel protection, manual locks, seam repair, audit mode and ranking.')


check_garment_structure()

def check_curved_fabric():
    from services.ai.features.object_removal.structure import plan_structure
    y, x = np.indices((210, 200))
    rgb = np.full((210, 200, 3), (154, 169, 189), dtype=np.uint8)
    # A wide brush overlaps both lapels and a curved, shaded foreground scarf.
    opening = (x > 73) & (x < 128) & (y < 145 - (x-100)**2 / 65)
    rgb[opening] = (199, 188, 179)
    rgb[~opening & (y > 132)] -= 36
    cv2.line(rgb, (130, 65), (170, 88), (85, 98, 118), 2)
    brush = Image.new('L', (200, 210))
    brush.paste(255, (42, 15, 160, 172))
    brush.paste(255, (12, 15, 16, 19))
    reduced, locked, _, _ = plan_structure(Image.fromarray(rgb), brush, None, {}, 'reconstruct_body')
    for point in [(136, 69), (54, 107), (100, 152)]:
        assert locked.getpixel(point) and not reduced.getpixel(point), point
    assert reduced.getpixel((100, 110)) and reduced.getpixel((13, 16))
    print('OK: wide brush, two lapels, curved scarf, separate selection.')


check_curved_fabric()
