import contextlib
import hashlib
import json
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

import cv2
import numpy as np
from PIL import Image, ImageDraw

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
import services.ai.features.makeup.service as m


class MakeupTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.root=Path(self.temp.name)
        (self.root/'app').mkdir();(self.root/'workspace').mkdir(exist_ok=True);(self.root/'workspace/prompts.json').write_bytes((ROOT/'workspace/prompts.json').read_bytes())
        self.image=Image.open(__import__('services.ai.catalog.samples',fromlist=['resolve_sample']).resolve_sample(ROOT, 'outpaint-benchmark/portrait-left/reference.png')).convert('RGB')
        self.path=self.root/'source.png';self.image.save(self.path)
        self.points=np.array(json.loads((ROOT/'tests/fixtures/makeup-landmarks.json').read_text()),np.float32)
        self.events=[]
        self.env=dict(ROOT=self.root,OUTPUTS=self.root/'outputs',JOBS_DIR=self.root/'jobs',safe_sample=lambda _:self.path,
                      ensure_job_active=Mock(),update_job=lambda *a,**k:self.events.append(k),persist_job_request=Mock(),
                      makeup_landmarks=lambda *args:[self.points])
    def tearDown(self):self.temp.cleanup()
    def run_image(self,**extra):
        return m.run({**dict(sampleId='portrait.png',sourceSha256=hashlib.sha256(self.path.read_bytes()).hexdigest(),faceIndex=0,jobId='test'),**extra},self.env)
    def test_all_presets_defaults_and_smoothing_off(self):
        for style in m.styles(self.root):
            b=dict(faceIndex=0,style=style)
            if style=='custom':b.update(description='rose lips',plannedDescription='rose lips')
            result=m.options(b,self.root)
            self.assertEqual(result['skinSmooth'],0);self.assertTrue(result['preserveFeatures'])
    def test_each_preset_color_and_finish(self):
        masks,keep,_=m.region_masks(self.points,self.image.size)
        for style in m.styles(self.root):
            if style=='custom':continue
            settings=m.options(dict(faceIndex=0,style=style,renderer='color'),self.root)
            candidate=m.color_candidate(self.image,masks,settings,0)
            self.assertEqual(candidate.size,self.image.size)
            np.testing.assert_array_equal(np.asarray(candidate)[np.asarray(keep)>0],np.asarray(self.image)[np.asarray(keep)>0])
    def test_lip_finish_and_eyeliner_have_distinct_outputs(self):
        masks,_,_=m.region_masks(self.points,self.image.size)
        def render(**settings):return np.array(m.color_candidate(self.image,masks,m.options(dict(faceIndex=0,**settings),self.root),0))
        matte,satin,gloss=[render(parts=['lips'],finish=finish) for finish in ('matte','satin','gloss')]
        self.assertFalse(np.array_equal(matte,satin));self.assertFalse(np.array_equal(satin,gloss))
        no,thin,defined=[render(parts=['eyes'],eyeliner=line) for line in ('none','thin','defined')]
        self.assertFalse(np.array_equal(no,thin));self.assertFalse(np.array_equal(thin,defined))
    def test_invalid_input_rejected(self):
        for field,value in [('style','unknown'),('parts',[]),('parts',['nose']),('lip','red'),('faceIndex',True),('faceIndex',8),('intensity',[]),('preview','yes'),('skinSmooth',float('nan')),('seed',-1),('prompt','x '*60)]:
            with self.subTest(field=field),self.assertRaises(ValueError):self.run_image(**{field:value})
    def test_stale_description_rejected(self):
        with self.assertRaisesRegex(ValueError,'Đọc mô tả'):self.run_image(description='new',plannedDescription='old')
    def test_stale_source_rejected(self):
        with self.assertRaisesRegex(ValueError,'nguồn đã đổi'):m.run(dict(faceIndex=0,sampleId='portrait.png',sourceSha256='old'),self.env)
    def test_empty_face_rejected(self):
        self.env['makeup_landmarks']=lambda *a:[]
        with self.assertRaisesRegex(ValueError,'nhận diện'):m.analyze(dict(sampleId='source'),self.env)
    def test_regions_exclude_eyes_and_mouth(self):
        masks,keep,box=m.region_masks(self.points,self.image.size)
        for name in m.PARTS:self.assertFalse(np.any((np.asarray(masks[name])>0)&(np.asarray(keep)>0)))
        self.assertGreater(np.count_nonzero(masks['lips']),100)
    def test_exact_outside_protected_and_two_variants(self):
        protection=Image.new('L',self.image.size);ImageDraw.Draw(protection).rectangle((260,380,290,410),fill=255)
        before=self.path.read_bytes();report=self.run_image(style='peach',protectedDetailMask=m.encode(protection))
        folder=self.root/report['directory'];allowed=np.asarray(Image.open(folder/'applied_mask.png'))>0;original=np.asarray(self.image)
        self.assertEqual(len(report['results']),2)
        arrays=[]
        for item in report['results']:
            actual=np.asarray(Image.open(self.root/item['file']));arrays.append(actual)
            np.testing.assert_array_equal(actual[~allowed],original[~allowed]);self.assertTrue(np.any(actual[allowed]!=original[allowed]))
            np.testing.assert_array_equal(actual[np.asarray(protection)>0],original[np.asarray(protection)>0])
        self.assertFalse(np.array_equal(*arrays));self.assertEqual(before,self.path.read_bytes())
    def test_lips_only_preserves_every_other_region(self):
        report=self.run_image(parts=['lips'],preserveFeatures=False)
        masks,_,_=m.region_masks(self.points,self.image.size);outside=np.asarray(masks['lips'])==0
        actual=np.asarray(Image.open(self.root/report['results'][0]['file']))
        np.testing.assert_array_equal(actual[outside],np.asarray(self.image)[outside])
    def test_empty_manual_selection_rejected(self):
        with self.assertRaisesRegex(ValueError,'Không còn vùng'):self.run_image(limitSelection=True)
    def test_manual_selection_intersection(self):
        selected=Image.new('L',self.image.size);ImageDraw.Draw(selected).rectangle((260,380,285,405),fill=255)
        report=self.run_image(parts=['lips'],limitSelection=True,editableMask=m.encode(selected))
        actual=np.asarray(Image.open(self.root/report['results'][0]['file']))
        np.testing.assert_array_equal(actual[np.asarray(selected)==0],np.asarray(self.image)[np.asarray(selected)==0])
    def test_alpha_preserved(self):
        source=self.image.convert('RGBA');source.putalpha(Image.linear_gradient('L').resize(source.size));source.save(self.path)
        report=self.run_image();actual=np.asarray(Image.open(self.root/report['results'][0]['file']))
        np.testing.assert_array_equal(actual[:,:,3],np.asarray(source)[:,:,3])
    def test_preview_matches_full_and_full_masks_saved(self):
        full=self.run_image(style='classic');preview=self.run_image(style='classic',preview=True)
        for a,b in zip(full['results'],preview['results']):
            original=Image.open(self.root/a['file']).crop(b['crop'])
            np.testing.assert_array_equal(original,Image.open(self.root/b['file']))
        with Image.open(self.root/preview['directory']/'editable_mask.png') as saved:self.assertEqual(saved.size,self.image.size)
    def test_cancel_during_generation_never_publishes(self):
        def fake(*args):
            yield self.image
            raise ValueError('Đã hủy tác vụ')
        self.env['makeup_ai']=fake
        with self.assertRaisesRegex(ValueError,'hủy'):self.run_image(renderer='ai')
        self.assertFalse((self.root/'outputs').exists());self.assertEqual(list((self.root/'jobs').iterdir()),[])
    def test_ai_wrong_size_never_publishes(self):
        self.env['makeup_ai']=lambda *a:iter([self.image.resize((40,40))])
        with self.assertRaisesRegex(RuntimeError,'Kích thước'):self.run_image(renderer='ai')
        self.assertFalse((self.root/'outputs').exists())
    def render_with_qwen(self,masks,allowed,box,**options):
        pipe=Mock(_atelier_architecture='qwen-image-controlnet-inpaint')
        self.env.update(INPAINT_MODEL=self.root/'qwen-inpaint',load_inpaint_pipe=Mock(return_value=pipe),
            release_inpaint=Mock(),release_tryon=Mock(),release_text_to_image=Mock(),
            qwen_start_from_image=Mock(side_effect=lambda pipe,image,strength,steps,generator:dict(latents=image,sigmas=strength,num_inference_steps=steps)),
            torch=SimpleNamespace(cuda=SimpleNamespace(is_available=lambda:False),float32='float32',
                inference_mode=contextlib.nullcontext,Generator=lambda _:SimpleNamespace(manual_seed=lambda seed:seed)))
        def generate(loaded,**kwargs):
            for index in range(kwargs['num_inference_steps']):kwargs['callback_on_step_end'](loaded,index,0,{})
            return SimpleNamespace(images=[kwargs['control_image']])
        self.env['traced_pipeline_call']=Mock(side_effect=generate)
        settings=m.options(dict(faceIndex=0,style='artistic',renderer='ai',**options),self.root)
        with patch.object(m.skin_retouch,'configuration',return_value={'modelReady':True}):
            self.steps=[]
            result=next(m.ai_candidates(self.image,masks,allowed,box,settings,self.env,lambda:None,lambda *args:self.steps.append(args)))
        return result,self.env['traced_pipeline_call'].call_args.kwargs
    def test_qwen_ai_uses_controlnet_inpaint_arguments(self):
        masks,_,box=m.region_masks(self.points,self.image.size)
        result,kwargs=self.render_with_qwen(masks,Image.new('L',self.image.size,255),box)
        self.assertEqual(result.size,self.image.size)
        self.assertIn('control_image',kwargs);self.assertIn('control_mask',kwargs)
        self.assertNotIn('image',kwargs);self.assertNotIn('mask_image',kwargs)
        self.assertEqual(kwargs['true_cfg_scale'],4.5)
    def test_qwen_starts_from_the_tinted_photo_not_from_noise(self):
        # Qwen has no strength argument. Without an explicit start it repainted the
        # whole face as another person and ignored the chosen colours and intensity.
        masks,_,box=m.region_masks(self.points,self.image.size);allowed=masks['base'];used={}
        for intensity in ('light','medium','bold'):
            _,kwargs=self.render_with_qwen(masks,allowed,box,intensity=intensity)
            used[intensity]=kwargs['sigmas'];self.assertIs(kwargs['latents'],kwargs['control_image'])
            self.assertEqual((kwargs['num_inference_steps'],self.steps[0],self.steps[-1]),(16,(1,32),(16,32)))
        self.assertLess(used['light'],used['medium']);self.assertLess(used['medium'],used['bold']);self.assertLess(used['bold'],1)
    def test_ai_marks_follow_the_makeup_without_dark_specks(self):
        # A freckle pasted back unchanged on lighter made-up skin showed as a dark speck.
        masks,keep,box=m.region_masks(self.points,self.image.size)
        clear=np.argwhere(cv2.erode((np.asarray(masks['base'])>0).astype(np.uint8),np.ones((61,61),np.uint8))>0)
        draw=ImageDraw.Draw(self.image)
        for y,x in clear[::max(1,len(clear)//25)].tolist():draw.ellipse((x-2,y-2,x+2,y+2),fill=tuple(int(v*.7) for v in self.image.getpixel((x,y))))
        self.image.save(self.path)
        lighter=Image.fromarray((np.asarray(self.image).astype(int)+25).clip(0,255).astype(np.uint8))
        self.env['makeup_ai']=lambda *a:iter([lighter,lighter])
        blue=Image.new('L',self.image.size);center=(box[0]+(box[2]-box[0])//2,box[1]+(box[3]-box[1])//6)
        ImageDraw.Draw(blue).ellipse((center[0]-12,center[1]-12,center[0]+12,center[1]+12),fill=255)
        report=self.run_image(renderer='ai',protectedDetailMask=m.encode(blue))
        source=np.asarray(self.image).astype(int);change=np.asarray(Image.open(self.root/report['results'][0]['file'])).astype(int)-source
        marks=np.asarray(m.feature_mask(self.image,masks['base']))>0
        inside=cv2.erode((np.asarray(masks['base'])>0).astype(np.uint8),np.ones((61,61),np.uint8))>0
        inside&=(cv2.dilate(np.maximum(np.asarray(blue),np.asarray(keep)),np.ones((15,15),np.uint8))==0)&(source.max(2)<225)
        self.assertGreater((marks&inside).sum(),50)
        self.assertLess(abs(change[marks&inside].mean()-change[~marks&inside].mean()),3)
        # The brushed protection, eyes and mouth stay identical, and skin has no visible border.
        self.assertFalse(change[(np.asarray(blue)>0)|(np.asarray(keep)>0)].any())
        area=np.asarray(masks['base'])>0;rim=area&(cv2.erode(area.astype(np.uint8),np.ones((3,3),np.uint8))==0)
        rim&=cv2.dilate(np.maximum.reduce([np.asarray(masks[p]) for p in ('lips','eyes','brows')]+[np.asarray(keep),np.asarray(blue)]),np.ones((9,9),np.uint8))==0
        self.assertLess(np.abs(change[rim]).max(),4)
    def test_ai_leaves_no_outline_between_skin_and_lips_eyes_or_brows(self):
        # The skin mask stops 2 px short of the other parts; those untouched pixels showed as thin lines.
        lighter=Image.fromarray((np.asarray(self.image).astype(int)+25).clip(0,255).astype(np.uint8))
        self.env['makeup_ai']=lambda *a:iter([lighter,lighter])
        masks,keep,box=m.region_masks(self.points,self.image.size);source=np.asarray(self.image).astype(int)
        parts=np.maximum.reduce([np.asarray(masks[p]) for p in ('lips','eyes','brows')])>0
        ring=(cv2.dilate(parts.astype(np.uint8),np.ones((5,5),np.uint8))>0)&~parts
        inner=cv2.erode((cv2.morphologyEx(np.maximum(np.asarray(masks['base']),parts*np.uint8(255)),cv2.MORPH_CLOSE,np.ones((7,7),np.uint8))>0).astype(np.uint8),np.ones((61,61),np.uint8))>0
        ring&=inner&(cv2.dilate(np.asarray(keep),np.ones((11,11),np.uint8))==0)&(source.max(2)<225)
        def change(**extra):
            report=self.run_image(renderer='ai',**extra);return np.asarray(Image.open(self.root/report['results'][0]['file'])).astype(int)-source
        self.assertGreater(ring.sum(),200);self.assertGreater(change()[ring].min(),18)
        # A part strength applies up to the outline, and erased areas stay erased.
        half=change(strengths=dict.fromkeys(m.PARTS,50))[ring];self.assertTrue(((half>8)&(half<17)).all())
        only_lips=Image.fromarray(np.asarray(masks['lips']));self.assertFalse(change(limitSelection=True,editableMask=m.encode(only_lips))[np.asarray(only_lips)==0].any())
    def test_qwen_mask_has_no_holes_smaller_than_a_latent_cell(self):
        # Preserved freckles and pores perforate the makeup mask. Qwen blacks out
        # masked pixels but reads the mask once per cell, so holes became black specks.
        masks,_,box=m.region_masks(self.points,self.image.size)
        allowed=np.array(masks['base']);allowed[::9,::9]=0;allowed[1::9,1::9]=0
        sent=np.asarray(self.render_with_qwen(masks,Image.fromarray(allowed),box)[1]['control_mask'])
        self.assertTrue((np.kron(sent[::16,::16],np.ones((16,16),np.uint8))==sent).all())
    def test_faces_sorted_selection_and_unselected_untouched(self):
        other=self.points+np.array([400,0],np.float32)
        wider=Image.new('RGB',(1200,1024));wider.paste(self.image,(0,0));wider.save(self.path);self.image=wider
        self.env['makeup_landmarks']=lambda *a:[self.points,other]
        report=self.run_image(faceIndex=1,parts=['lips'])
        masks,_,_=m.region_masks(self.points,wider.size)
        actual=np.asarray(Image.open(self.root/report['results'][0]['file']))
        np.testing.assert_array_equal(actual[np.asarray(masks['lips'])>0],np.asarray(wider)[np.asarray(masks['lips'])>0])

if __name__=='__main__':unittest.main()
