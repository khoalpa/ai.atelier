"""Offline model benchmarks. One warmup and three synchronized measurements."""
import os, sys, json, time, statistics, gc, traceback
from pathlib import Path
os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", YOLO_OFFLINE="true", HF_HUB_DISABLE_PROGRESS_BARS="1")
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
os.chdir(ROOT)
import numpy as np
from PIL import Image,ImageOps
import torch
from safetensors import safe_open
from torch.nn import functional as F
M=ROOT/'models'
catalog={r['id']:ROOT/r['path'] for r in json.loads((M/'registry.json').read_text(encoding='utf-8'))['models']}
registered=list(catalog)
for name,path in {'birefnet':'segmentation/birefnet','grounding-dino':'detection/grounding-dino-base','florence':'vision/florence-2-large','sdxl':'text-to-image/stable-diffusion-xl-base-1.0','sd35':'text-to-image/stable-diffusion-3.5-medium','realvis':'inpainting/realvisxl-v3-inpaint'}.items():
    catalog[name]=M/path
catalog.update({'face-landmarker':M/'makeup/face_landmarker.task','densepose':M/'pose/densepose/densepose_r50_fpn_dl_fixed.torchscript','clip':ROOT/'weights/clip/ViT-B-32.pt','llava:7b':None,'qwen3:4b':None})
target = ROOT / 'workspace/diagnostics/models-benchmark.json'
if '--versioned' in sys.argv:
    sys.argv.remove('--versioned')
    version = json.loads((ROOT / 'version.json').read_text(encoding='utf8'))['version']
    target = target.with_name(f'models-{version}.json')
target.parent.mkdir(parents=True,exist_ok=True)
sample=sorted((ROOT/'samples/datasets/synthetic-paired-vton/v1/images/people').glob('*.png'))[0]
image=ImageOps.fit(Image.open(sample).convert('RGB'),(256,256))
device='cuda'
def rand(*shape):
    return torch.randn(*shape,device=device,dtype=torch.float16)

def timed(fn,level,detail,cpu=False):
    answer=fn()
    torch.cuda.synchronize()
    torch.cuda.reset_peak_memory_stats()
    times=[]
    for _ in range(3):
        start=time.perf_counter()
        answer=fn()
        torch.cuda.synchronize()
        times.append(round(1000*(time.perf_counter()-start),3))
    if isinstance(answer,torch.Tensor):
        assert torch.isfinite(answer).all(), "nonfinite output"
    return dict(level=level,detail=detail,device='cpu' if cpu else device,ms=times,median_ms=statistics.median(times),
                peak_mib=None if cpu else round(torch.cuda.max_memory_allocated()/1048576,1))

PORTRAIT = {'appearance-feature-extractor', 'motion-extractor', 'warping-module',
            'stitching-retargeting-module', 'spade-generator'}


def portrait_benchmark(key):
    from services.ai.features.character.runtime import liveportrait

    model = liveportrait(ROOT)
    source = model.prepare_source(np.array(image))
    detail = 'LivePortrait 256px, full pipeline resident'

    def measure(fn):
        return timed(fn, 'component', detail)

    if key == 'appearance-feature-extractor':
        return measure(lambda: model.extract_feature_3d(source))
    if key == 'motion-extractor':
        return measure(lambda: model.get_kp_info(source)['kp'])
    points = model.transform_keypoint(model.get_kp_info(source))
    if key == 'stitching-retargeting-module':
        return measure(lambda: model.stitching(points, points))
    features = model.extract_feature_3d(source)

    def warp():
        return model.warping_module(features, kp_source=points, kp_driving=points)['out']

    with model.inference_ctx():
        if key == 'warping-module':
            return measure(warp)
        warped = warp()
        return measure(lambda: model.spade_generator(feature=warped))


def benchmark(key,path):
    if key in PORTRAIT:
        return portrait_benchmark(key)
    if key in ('llava:7b','qwen3:4b'):
        import requests,base64,io
        buf=io.BytesIO()
        image.save(buf,format='PNG')
        url='http://127.0.0.1:11434/api/'
        args=dict(model=key,prompt='Name one color.',stream=False,options=dict(num_predict=16,temperature=0,seed=42))
        if key=='llava:7b':
            args.update(prompt='Describe the clothing.',images=[base64.b64encode(buf.getvalue()).decode()])
        else:
            args['think']=False
        loaded=lambda:next((m for m in requests.get(url+'ps',timeout=5).json()['models'] if m['name']==key),None)
        previous=loaded()
        def predict():
            r=requests.post(url+'generate',json=args,timeout=150)
            r.raise_for_status()
            result=r.json()
            assert result['eval_count']>0
            return result
        try:
            predict()
            results=[predict() for _ in range(3)]
            times=[round(r['total_duration']/1e6,2) for r in results]
            return dict(level='image' if 'images' in args else 'text',detail='Ollama, up to 16 tokens, warm cache',device='Ollama',ms=times,
                        median_ms=statistics.median(times),resident_mib=round(loaded()['size_vram']/2**20,1),
                        tokens_sec=round(statistics.median(r['eval_count']*1e9/r['eval_duration'] for r in results),2))
        finally:
            if not previous:
                requests.post(url+'generate',json=dict(model=key,keep_alive=0),timeout=30)
    if key=='face-landmarker':
        import mediapipe as mp
        options=mp.tasks.vision.FaceLandmarkerOptions(base_options=mp.tasks.BaseOptions(model_asset_path=str(path)),num_faces=8)
        frame=mp.Image(image_format=mp.ImageFormat.SRGB,data=np.array(image))
        with mp.tasks.vision.FaceLandmarker.create_from_options(options) as model:
            return timed(lambda:model.detect(frame),'image','MediaPipe 256px',True)
    if key=='densepose':
        import torchvision
        model=torch.jit.load(str(path),map_location='cpu').eval()
        x=torch.from_numpy(np.array(image.resize((384,512)))[:,:,::-1].copy()).permute(2,0,1)
        return timed(lambda:model(x)[0],'image','DensePose 384x512',True)
    if key=='clip':
        import clip
        model,prepare=clip.load(str(path),device='cuda',jit=False)
        x=prepare(image)[None].cuda()
        return timed(lambda:model.encode_image(x),'image','CLIP image embedding 224px')
    if key=='realesrgan-x2plus':
        from services.ai.features.enhancement.service import ai_candidate
        return timed(lambda:ai_candidate(image,ROOT),'image','256 to 512, including model load')
    if key in ['yolo11-pose','adetailer','yolo-world']:
        from ultralytics import YOLO
        results=[]
        for file in sorted(path.rglob('*.pt')) if path.is_dir() else [path]:
            model=YOLO(str(file))
            results.append(timed(lambda:model.predict(image,imgsz=320,device=0,verbose=False,save=False)[0].boxes.data,'image',file.name+' 320px'))
        return results
    if key=='dwpose-wholebody':
        import onnxruntime as ort
        results=[]
        for file in sorted(path.glob('*.onnx')):
            session=ort.InferenceSession(str(file),providers=['CPUExecutionProvider'])
            inp=session.get_inputs()[0]
            arr=np.array(image.resize(tuple(inp.shape[2:][::-1]))).transpose(2,0,1)[None].astype(np.float32)
            results.append(timed(lambda:session.run(None,{inp.name:arr}),'component',file.name,True))
        return results
    if key=='sam2-tiny':
        from sam2.build_sam import build_sam2
        from sam2.sam2_image_predictor import SAM2ImagePredictor
        sam=SAM2ImagePredictor(build_sam2("configs/sam2.1/sam2.1_hiera_t.yaml",str(path),device=device))
        def segment():
            sam.set_image(np.array(image))
            return sam.predict(point_coords=np.array([[128,128]]),point_labels=np.array([1]),multimask_output=False)[0]
        return timed(segment,'image','256px center point')
    if key=='depth-anything-v2-large':
        from transformers import AutoModelForDepthEstimation,AutoImageProcessor
        model=AutoModelForDepthEstimation.from_pretrained(path).cuda().eval()
        inputs=AutoImageProcessor.from_pretrained(path)(images=image,return_tensors='pt').to(device)
        return timed(lambda:model(**inputs).predicted_depth,'image','depth on fixture')
    if key=='birefnet':
        from transformers import AutoModelForImageSegmentation
        model=AutoModelForImageSegmentation.from_pretrained(path,trust_remote_code=True,local_files_only=True).cuda().eval()
        from torchvision.transforms import functional as TF
        x=TF.normalize(TF.to_tensor(image.resize((1024,1024))),[.485,.456,.406],[.229,.224,.225])[None].cuda()
        return timed(lambda:model(x.to(next(model.parameters()).dtype))[-1],'image','foreground 1024px')
    if key in ['grounding-dino','florence']:
        if key=='florence':
            import subprocess
            env=dict(os.environ,PYTHONPATH=str(ROOT/'workspace/runtime/florence-449'))
            child=subprocess.run([sys.executable,'-X','utf8',__file__,'--florence'],env=env,capture_output=True,text=True,encoding='utf-8',errors='replace',timeout=180)
            if child.returncode:
                raise RuntimeError(child.stderr[-450:])
            return json.loads(child.stdout.splitlines()[-1])
        from transformers import AutoProcessor,AutoModelForZeroShotObjectDetection
        proc=AutoProcessor.from_pretrained(path,trust_remote_code=False)
        model=AutoModelForZeroShotObjectDetection.from_pretrained(path,trust_remote_code=False).cuda().eval()
        x=proc(images=image,text='person.',return_tensors='pt').to(device)
        return timed(lambda:model(**x).pred_boxes,'image','person detection')
    if key.startswith('ip-adapter'):
        from transformers import CLIPVisionModelWithProjection
        encoder=next(p for p in path.rglob('image_encoder') if (p/'model.safetensors').exists())
        model=CLIPVisionModelWithProjection.from_pretrained(encoder,torch_dtype=torch.float16).cuda().eval()
        x=rand(1,3,model.config.image_size,model.config.image_size)
        results=[timed(lambda:model(x).image_embeds,'component','CLIP vision encoder')]
        plus='plus' in key
        embeds=model(x,output_hidden_states=True)
        embedding=(embeds.hidden_states[-2] if plus else embeds.image_embeds).unsqueeze(1)
        del model,embeds
        from diffusers import UNet2DConditionModel
        base=catalog['diffusion-pytorch-model-fp16'].parent
        net=UNet2DConditionModel.from_pretrained(base,variant='fp16',torch_dtype=torch.float16,local_files_only=True).eval()
        states=[]
        for file in sorted((path/'sdxl_models').glob('ip-adapter*')):
            if file.suffix=='.bin':
                states.append(torch.load(file,weights_only=True,map_location='cpu'))
            elif file.suffix=='.safetensors':
                state={'image_proj':{},'ip_adapter':{}}
                with safe_open(file,framework='pt',device='cpu') as f:
                    for name in f.keys():
                        prefix,k=name.split('.',1)
                        state[prefix][k]=f.get_tensor(name)
                states.append(state)
        assert states
        net._load_ip_adapter_weights(states)
        net.half().cuda()
        cond=dict(text_embeds=rand(1,1280),time_ids=rand(1,6),image_embeds=[embedding]*len(states))
        latent=rand(1,4,32,32)
        text=rand(1,16,2048)
        results.append(timed(lambda:net(latent,500,encoder_hidden_states=text,added_cond_kwargs=cond).sample,'component',f'SDXL UNet with {len(states)} IP adapters'))
        return results
    return diffusion(key,path)
def diffusion(key,path):
    import diffusers as d
    kw=dict(local_files_only=True,torch_dtype=torch.float16)
    t=torch.tensor([.5],device=device)
    if key=='catvton-vae':
        vae=d.AutoencoderKL.from_pretrained(path,**kw).float().cuda().eval()
        x=rand(1,3,256,256).float()
        return timed(lambda:vae(x).sample,'component','VAE encode/decode 256px')
    if key=='sd35':
        from services.ai.models.reference import sd35_dtype
        kw['torch_dtype']=sd35_dtype()
        model=d.SD3Transformer2DModel.from_pretrained(path/'transformer',**kw).cuda().eval()
        x=rand(1,16,32,32)
        text=rand(1,16,4096)
        pooled=rand(1,2048)
        return timed(lambda:model(x.to(model.dtype),encoder_hidden_states=text.to(model.dtype),pooled_projections=pooled.to(model.dtype),timestep=t.to(model.dtype)).sample,'component',f'SD3.5 {model.dtype} denoising step 32x32')
    if key.startswith(('flux-','qwen-')):
        kw['torch_dtype']=torch.bfloat16
        if key=='flux-chroma1-hd':
            model=d.ChromaTransformer2DModel.from_single_file(str(path/'Chroma1-HD.safetensors'),config=str(path),subfolder='transformer',**kw)
        elif key=='flux-2-klein-4b':
            model=d.Flux2Transformer2DModel.from_pretrained(path/'transformer',**kw)
        elif key=='qwen-image-base':
            model=d.QwenImageTransformer2DModel.from_pretrained(path/'transformer',**kw)
        else:
            model=d.QwenImageControlNetModel.from_pretrained(path,**kw)
        model.eval()
        offload=key in ('flux-chroma1-hd','qwen-image-base')
        if offload:
            from accelerate import cpu_offload
            cpu_offload(model,torch.device('cuda:0'))
        else:
            model.cuda()
        c=model.config
        args=dict(hidden_states=rand(1,64,c.in_channels).bfloat16(),encoder_hidden_states=rand(1,16,c.joint_attention_dim).bfloat16(),timestep=t.bfloat16(),return_dict=False)
        if key.startswith('qwen'):
            args.update(img_shapes=[[(1,8,8)]],encoder_hidden_states_mask=torch.ones(1,16,device=device,dtype=torch.bool))
            if 'controlnet' in key:
                args.update(controlnet_cond=rand(1,64,c.in_channels+c.extra_condition_channels).bfloat16())
        else:
            n=len(c.axes_dims_rope)
            args.update(img_ids=torch.zeros(64,n,device=device),txt_ids=torch.zeros(16,n,device=device))
        def step():
            out=model(**args)[0]
            return out[0] if isinstance(out,(tuple,list)) else out
        return timed(step,'component','64 image tokens, 16 text tokens'+(' + CPU offload' if offload else ''))
    if key in ['catvton-base','diffusion-pytorch-model-fp16','sdxl','diffusion-pytorch-model-2','realvis']:
        control=key=='diffusion-pytorch-model-2'
        cls=d.ControlNetModel if control else d.UNet2DConditionModel
        if key=='realvis':
            from services.ai.models.reference import realvis_checkpoint
            model=cls.from_single_file(str(realvis_checkpoint(ROOT)),config=str(catalog['sdxl']),subfolder='unet',in_channels=4,**kw)
        else:
            folder=path.parent if path.is_file() else path/'unet'
            model=cls.from_pretrained(folder,variant=None if control else 'fp16',**kw)
        model.cuda().eval()
        x=rand(1,model.config.in_channels,32,32)
        text=rand(1,16,model.config.cross_attention_dim)
        args=dict(encoder_hidden_states=text,return_dict=False)
        if key!='catvton-base':
            args['added_cond_kwargs']=dict(text_embeds=rand(1,1280),time_ids=rand(1,6))
        if control:
            args['controlnet_cond']=rand(1,3,256,256)
        return timed(lambda:model(x,t,**args)[-1],'component','UNet or ControlNet step 32x32')
    return tryon(key,path)


def tryon(key,path):
    t=torch.tensor([500],device=device)
    if key=='catvton':
        sys.path.insert(0,str(ROOT/'vendor/CatVTON'))
        os.environ.update(CATVTON_VAE_PATH=str(catalog['catvton-vae']),CATVTON_UNET_VARIANT='fp16')
        from model.pipeline import CatVTONPipeline
        base=str(catalog['catvton-base'])
        pipe=CatVTONPipeline(base_ckpt=base,attn_ckpt=str(path),attn_ckpt_version='mix',weight_dtype=torch.bfloat16,device=device,use_tf32=False)
        x=rand(1,9,64,32).bfloat16()
        return timed(lambda:pipe.unet(x,t,encoder_hidden_states=None,return_dict=False)[0],'component','CatVTON mix UNet 64x32')
    if key=='virtual-tryon-dc':
        sys.path.insert(0,str(ROOT/'vendor/Leffa'))
        from leffa.model import LeffaModel
        model=LeffaModel(pretrained_model_name_or_path=str(catalog['catvton-base']),pretrained_model='').eval()
        model.load_state_dict(torch.load(path,map_location='cpu',weights_only=True))
        model.cuda()
        ref=rand(1,4,32,32)
        x=rand(1,12,32,32)
        def predict():
            features=model.unet_encoder(ref,t,encoder_hidden_states=None,return_dict=False)[1]
            return model.unet(x,t,encoder_hidden_states=None,reference_features=list(features),return_dict=False)[0]
        return timed(predict,'component','Leffa reference and generation UNets 32x32')
    if key in ['idm-vton','diffusion-pytorch-model']:
        sys.path.insert(0,str(ROOT/'vendor/IDM-VTON'))
        from src.unet_hacked_tryon import UNet2DConditionModel
        from src.unet_hacked_garmnet import UNet2DConditionModel as Encoder
        kw=dict(torch_dtype=torch.float16,local_files_only=True)
        enc=Encoder.from_pretrained(str(catalog['idm-vton']),subfolder='unet_encoder',**kw).eval().cuda()
        text=rand(1,16,2048)
        ref=rand(1,4,32,32)
        features=enc(ref,t,text,return_dict=False)[1]
        del enc
        torch.cuda.empty_cache()
        folder=path if path.is_dir() else path.parent.parent
        unet=UNet2DConditionModel.from_pretrained(str(folder),subfolder='unet',**kw).eval().cuda()
        x=rand(1,13,32,32)
        args=dict(text_embeds=rand(1,1280),time_ids=rand(1,6),image_embeds=rand(1,16,2048))
        return timed(lambda:unet(x,t,encoder_hidden_states=text,added_cond_kwargs=args,garment_features=list(features),return_dict=False)[0],'component','IDM UNet 32x32 with precomputed garment features')
    raise ValueError('No adapter for '+key)

def run():
    if sys.argv[1:]==['--florence']:
        import transformers as tr
        path=catalog['florence']
        proc=tr.AutoProcessor.from_pretrained(path,trust_remote_code=True,local_files_only=True)
        model=tr.AutoModelForCausalLM.from_pretrained(path,trust_remote_code=True,local_files_only=True,torch_dtype=torch.float16,attn_implementation='eager').cuda().eval()
        inputs=proc(images=image,text='<CAPTION>',return_tensors='pt').to('cuda',torch.float16)
        with torch.inference_mode():
            result=timed(lambda:model.generate(**inputs,max_new_tokens=12,do_sample=False),'image','Florence caption transformers '+tr.__version__)
        print(json.dumps(result))
        return
    if sys.argv[1:]==['--report']:
        return report()
    selected=sys.argv[1:] or list(catalog)
    if set(selected)-catalog.keys():
        raise SystemExit('Unknown model id')
    rows=json.loads(target.read_text(encoding='utf-8'))['rows'] if sys.argv[1:] and target.exists() else {}
    for key in selected:
        gc.collect()
        torch.cuda.empty_cache()
        torch.manual_seed(42)
        start=time.perf_counter()
        try:
            with torch.inference_mode():
                result=benchmark(key,catalog[key])
            assert result
            rows[key]=result if isinstance(result,list) else [result]
        except Exception as error:
            traceback.print_exc()
            rows[key]=[dict(level='error',detail=str(error)[:500])]
        print(key,rows[key][0]['level'],round(time.perf_counter()-start,2),flush=True)
        tmp=target.with_suffix('.tmp')
        tmp.write_text(json.dumps(dict(version=json.loads((ROOT / 'version.json').read_text(encoding='utf8'))['version'],
            gpu=torch.cuda.get_device_name(),torch=torch.__version__,sample=sample.name,
            warmup=1,repeats=3,registered=len(registered),rows=rows),indent=2))
        tmp.replace(target)
    report()

def report():
    from html import escape
    data=json.loads(target.read_text(encoding='utf-8'))
    rows=data['rows']
    types={'component':'Thành phần','image':'Ảnh','text':'Văn bản','error':'Lỗi'}
    records=[]
    errors=[]
    for key,path in catalog.items():
        for r in rows.get(key) or [dict(level='error',detail='Chưa đo')]:
            if r['level']=='error':
                errors.append(key)
            else:
                if len(r['ms'])!=3 or min(r['ms'])<=0 or statistics.median(r['ms'])!=r['median_ms']:
                    raise ValueError('Invalid measurements for '+key)
            values=[key,types[r['level']],r['detail'],r.get('device'),r.get('median_ms'),r.get('peak_mib'),r.get('resident_mib'),r.get('tokens_sec')]
            records.append('<tr>'+''.join('<td>'+escape(str(v))+'</td>' if v!=None else '<td>—</td>' for v in values)+'</tr>')
    page="""<!DOCTYPE html><html lang="vi"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>AI Atelier • Hiệu năng model</title>
    <style>body{font:15px/1.55 system-ui;background:#101720;color:#e5edf6;margin:4vw}h1{margin:0;font-size:30px}b,th{color:#f5c677}p{max-width:95ch;color:#c0ccda}
    input{font:inherit;padding:10px 14px;border-radius:8px;width:min(90%,400px)}div{overflow:auto;max-height:65vh;margin-top:20px}
    table{border-spacing:0;width:100%;font-size:14px}td,th{text-align:left;padding:11px;border-bottom:1px solid #314153}th{background:#202c3b;position:sticky;top:0}td:nth-child(n+5){text-align:right;font-variant-numeric:tabular-nums}tr:hover{background:#1c2938}</style>
    <b>AI ATELIER • {version}</b><h1>Hiệu năng model cục bộ</h1>"""
    page = page.replace('{version}', escape(data.get('version', '3.3.0')))
    page+=f"<p>{escape(data['gpu'])} · PyTorch {escape(data['torch'])} · {len(registered)} mục registry · {len(catalog)-len(registered)} mục bổ sung · {len(records)} phép thử · {len(errors)} lỗi</p>"
    page+="""<p>Mỗi dòng ghi trung vị ba lượt sau một lần làm nóng. Các mạng khuếch tán dùng đầu vào mô phỏng để đo một bước xử lý. Thời gian này không bao gồm toàn bộ quy trình sinh ảnh. Các kích thước và tác vụ khác nhau không thể xếp hạng trực tiếp.</p>
    <p>VRAM đỉnh đo bằng PyTorch, không tính RAM khi chuyển trọng số từ CPU. Ollama báo dung lượng GPU thường trú, tối đa 16 token, có bộ nhớ đệm. Florence dùng môi trường riêng. RealVis có 4 kênh đầu vào. RealESRGAN gồm thời gian nạp model.</p>
    <input type="search" aria-label="Tìm model" placeholder="Tìm model hoặc thiết bị"><div><table><thead><tr><th>Model</th><th>Phạm vi</th><th>Phép đo</th><th>Thiết bị</th><th>ms</th><th>Đỉnh MiB</th><th>Thường trú MiB</th><th>token/s</th></tr></thead><tbody>"""
    page+=''.join(records)+"""</tbody></table></div><script>document.querySelector('input').oninput=function(){for(const row of document.querySelectorAll('tbody tr'))row.hidden=!row.textContent.toLowerCase().includes(this.value.toLowerCase())}</script></html>"""
    target.with_suffix('.html').write_text(page,encoding='utf-8')
    print(len(records),'measurements;',len(errors),'errors')
    if errors:
        raise SystemExit(', '.join(errors))

if __name__=='__main__':
    run()

