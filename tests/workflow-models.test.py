"""No model weights or GPU needed for placement, precision and channel guards."""
import sys
from pathlib import Path
from unittest.mock import patch, MagicMock
import tempfile
import torch
from safetensors.torch import save_file

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from services.ai.models import pipelines as p, reference, florence_worker

with tempfile.TemporaryDirectory() as tmp:
    from accelerate.utils.offload import OffloadedWeightsLoader
    folder = Path(tmp)
    layer = torch.nn.Linear(3,2,bias=False)
    encoder = MagicMock()
    name = 'model.language_model.layer.weight'
    encoder.named_parameters.return_value = [(name,layer.weight)]
    save_file({'model.layer.weight':layer.weight},folder/'shard.safetensors')
    manifest = folder/'model.safetensors.index.json'
    manifest.write_text('{"weight_map":{"model.layer.weight":"shard.safetensors"}}')
    weights = OffloadedWeightsLoader(index=p._encoder_index(encoder,folder))
    assert torch.equal(weights[name],layer.weight)
    manifest.write_text('{"weight_map":{"model.layer.weight":"../shard.safetensors"}}')
    assert p._encoder_index(encoder,folder) is None

with tempfile.TemporaryDirectory() as folder:
    root = Path(folder)
    path = root / "models/inpainting/realvisxl-v3-inpaint"
    path.mkdir(parents=True)
    checkpoint = path / "check.safetensors"
    save_file({"model.diffusion_model.input_blocks.0.0.weight": torch.zeros(2,4,3,3)}, checkpoint)
    assert reference.realvis_checkpoint(root) == checkpoint
    for explicit in [None, "sdxl"]:
        try:
            p.detect_inpaint_architecture(path, explicit)
        except ValueError as exc:
            assert '4' in str(exc)
        else:
            raise AssertionError("4-channel model passed as a dedicated inpainting UNet")
    save_file({"conv_in.weight": torch.zeros(2,9,3,3)}, checkpoint)
    try:
        reference.realvis_checkpoint(root)
    except ValueError:
        pass
    else:
        raise AssertionError("9-channel UNet accepted as text-to-image")
    assert not florence_worker.available(root, path)
    control = root / "control"
    control.mkdir()
    (control / "config.json").write_text('{"_class_name":"QwenImageControlNetModel","extra_condition_channels":4}')
    assert p.detect_inpaint_architecture(control, "auto") == "qwen-image-controlnet-inpaint"
    (control / "config.json").write_text('{"_class_name":"QwenImageControlNetModel","extra_condition_channels":0}')
    try:
        p.detect_inpaint_architecture(control, "auto")
    except ValueError:
        pass
    else:
        raise AssertionError("Depth-only ControlNet was accepted for inpainting")

with patch.object(torch.cuda, "is_available", return_value=True):
    for supported in (False,True):
        with patch.object(torch.cuda, "is_bf16_supported", return_value=supported):
            assert reference.sd35_dtype() == (torch.bfloat16 if supported else torch.float32)

gib=2**30
for free,size,family,expected in [(7,17,'chroma',1),(15,17,'chroma',1),(15,40,'qwen',1),(25,40,'qwen',1),(60,40,'qwen',None)]:
    pipe=MagicMock()
    pipe.transformer.parameters.return_value=[torch.empty(size*gib,device='meta',dtype=torch.uint8)]
    pipe.controlnet=None
    with patch.object(p,'device','cuda'), patch.object(torch.cuda,'mem_get_info',return_value=(free*gib,64*gib)), patch('diffusers.hooks.apply_group_offloading'):
        p._configure_large_pipeline(pipe,family)
    if expected is None:
        pipe.enable_model_cpu_offload.assert_called_once()
    else:
        assert pipe.transformer.enable_group_offload.call_args.kwargs['num_blocks_per_group']==expected
        pipe.enable_model_cpu_offload.assert_not_called()
    pipe.enable_vae_tiling.assert_called_once()
print('OK: constrained VRAM, precision and checkpoint checks')

with (tempfile.TemporaryDirectory() as tmp, patch.object(p,'ROOT',Path(tmp)), patch.object(p,'device','cuda'),
      patch.object(torch.cuda,'mem_get_info',return_value=(15*gib,16*gib)),
      patch('diffusers.hooks.apply_group_offloading') as apply, patch('shutil.disk_usage') as disk,
      patch.dict('os.environ',ATELIER_ENCODER_DISK='auto')):
    for available, enabled in [(18,False),(100,True)]:
        pipe=MagicMock()
        pipe.controlnet=None
        pipe.transformer.parameters.return_value=[torch.empty(40*gib,device='meta',dtype=torch.uint8)]
        pipe.text_encoder.parameters.return_value=[torch.empty(14*gib,device='meta',dtype=torch.uint8)]
        disk.return_value.free=available*gib
        p._configure_large_pipeline(pipe,'qwen')
        folder=apply.call_args.kwargs.get('offload_to_disk_path')
        assert bool(folder)==enabled
        if enabled:
            assert Path(folder).is_relative_to(tmp)
            pipe._atelier_encoder_cache.cleanup()
