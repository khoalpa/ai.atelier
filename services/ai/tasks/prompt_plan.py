"""List every prompt a task may send, before any image model is loaded.

Each task module owns its texts. This module picks the steps for a request, adds
the model name and the exact token count, and applies edits from the dialog so
the person always sees the final text.
"""
import json
from pathlib import Path

from services.ai.catalog.preview import token_preview
from services.ai.models.pipelines import detect_inpaint_architecture, inpaint_model_entry
from services.ai.prompting.confirmation import VERSION, define, resolve, split_safety
from services.ai.prompting.limits import preview_encoder_prompts
from services.ai.runtime.configuration import INPAINT_MODEL, OUTPUTS, ROOT
from services.ai.runtime.shared_files import read_text

TOKEN_ERROR = 'Không thể đọc tokenizer của model. Chưa xác định được số token.'


def _inpaint_model(model_id=''):
    entry = inpaint_model_entry(str(model_id or '') or None)
    path = Path(str(entry['path'])) if entry else INPAINT_MODEL
    path = path if path.is_absolute() else ROOT / path
    architecture = detect_inpaint_architecture(path, entry.get('architecture') if entry else None)
    return dict(id=(entry or {}).get('id'), name=(entry or {}).get('name') or path.name, path=path, architecture=architecture, entry=entry)


def _registered_model(model_id):
    models = json.loads(read_text(ROOT / 'models/registry.json'))['models']
    entry = next((item for item in models if item.get('id') == model_id), {})
    return dict(id=model_id, name=entry.get('name') or model_id, path=None, architecture=entry.get('architecture'), entry=entry)


def _encoders(model, prompt, negative):
    try:
        if model['architecture'] == 'powerpaint':
            return preview_encoder_prompts(model['path'] / 'realisticVisionV60B1_v51VAE', 'powerpaint', prompt, negative, 'background'), ''
        if model['id']:
            return token_preview(ROOT, {'modelId': model['id'], 'prompt': prompt, 'negativePrompt': negative})['encoders'], ''
        encoders = preview_encoder_prompts(model['path'], model['architecture'], prompt, negative, 'background')
        return encoders, '' if encoders else TOKEN_ERROR
    except Exception:
        return [], TOKEN_ERROR


def _inpaint(request):
    from services.ai.tasks.inpaint import resolve_inpaint_prompts, resolved_inpaint_profile, restoration_step, supports_generative_structural_refine
    if request.get('removalEngine') == 'local':
        return []
    model = _inpaint_model(request.get('modelId'))
    if model['architecture'] == 'lama':
        return []
    if request.get('fillMode') == 'restore_person':
        return [(restoration_step(), model)]
    profile = resolved_inpaint_profile(model['entry'], model['architecture'])
    default = {key: value for key, value in request.items() if key != 'confirmedPrompts'}
    text = resolve_inpaint_prompts(default, model['architecture'], profile)
    described = request.get('processingMode') == 'outfit-description'
    label = ('Mô tả trang phục mới' if described else 'Sửa chi tiết cơ thể' if request.get('processingMode') == 'anatomy-inpaint' else 'Prompt tạo ảnh')
    steps = [(define('main', label, text['prompt'], text['negativePrompt'],
                     locked=described and request.get('opaqueNavyInsert') is True,
                     supports_negative=bool(profile.get('supportsNegativePrompt', model['architecture'] != 'flux'))), model)]
    if request.get('structuralRefine') is True and request.get('fillMode') != 'background' and supports_generative_structural_refine(model['architecture']):
        from services.ai.imaging.blending import structural_prompt_step
        steps.append((structural_prompt_step(), _inpaint_model()))
    return steps


def _anatomy(request):
    from services.ai.tasks.anatomy_inpaint import prompt_request
    return _inpaint(prompt_request(request, ROOT))


def _adetailer(request):
    from services.ai.tasks.inpaint import adetailer_request
    return [({**step, 'label': 'Sửa khuôn mặt'}, model) for step, model in _inpaint(adetailer_request(request))]


def _outpaint(request):
    from services.ai.tasks.inpaint import resolved_inpaint_profile
    from services.ai.tasks.outpaint import outpaint_prompt_steps
    model = _inpaint_model(request.get('modelId'))
    profile = resolved_inpaint_profile(model['entry'], model['architecture'])
    supports_negative = bool(profile.get('supportsNegativePrompt', model['architecture'] != 'flux'))
    return [(step, model) for step in outpaint_prompt_steps(request, supports_negative) if step['used']]


def _tryon(request):
    from services.ai.tasks.tryon import tryon_prompt_steps
    return [(step, _inpaint_model() if step['id'] == 'seam' else _registered_model('idm-vton')) for step in tryon_prompt_steps(request)]


def _text_to_image(request):
    from services.ai.features.generation.new_image import plan, refine_request, retry_steps
    from services.ai.models.pipelines import text_to_image_model_path
    from services.ai.runtime.configuration import CHROMA_ROOT
    label = 'Mô tả ảnh'
    if request.get('runMode') == 'refine':
        _, _, method, request = refine_request(OUTPUTS, request)
        if method == 'upscale':
            return []
        label, request = 'Tăng chi tiết', {**request, 'runMode': 'refine'}
    model_id = str(request.get('modelId') or 'flux-2-klein-4b')
    path = CHROMA_ROOT if model_id == 'flux-chroma1-hd' else text_to_image_model_path(model_id)
    prepared = plan({key: value for key, value in request.items() if key != 'confirmedPrompts'}, path, model_id)
    inputs = prepared['inputs']
    main = define('main', label, inputs['prompt'][0], inputs.get('negative_prompt', [''])[0], supports_negative=prepared['profile']['supportsNegative'])
    steps = {step['id']: step for step in [main, *retry_steps(request, prepared, path, model_id).values()]}
    return [(step, _registered_model(model_id)) for step in steps.values()]


def _makeup(request):
    from services.ai.features.makeup.service import options, prompt_step
    settings = options(request, ROOT)
    return [(prompt_step(settings), _inpaint_model())] if settings['renderer'] == 'ai' else []


def _makeup_compare(request):
    from services.ai.features.makeup.comparison import prompt_steps, validate
    return [(step, _inpaint_model()) for step in prompt_steps(validate(request, ROOT))]


def _enhance(request):
    from services.ai.features.skin import retouch
    if request.get('method') not in retouch.AI_METHODS:
        return []
    from services.ai.features.enhancement.service import options
    return [(retouch.prompt_step(options(request)), _registered_model('qwen-image-controlnet-inpainting'))]


TASKS = {'inpaint': _inpaint, 'anatomy-inpaint': _anatomy, 'adetailer': _adetailer, 'outpaint': _outpaint, 'tryon': _tryon,
         'text-to-image': _text_to_image, 'makeup': _makeup, 'makeup-compare': _makeup_compare, 'enhance': _enhance}


def prompt_plan(body):
    task, request = body.get('task'), body.get('request')
    if task not in TASKS or not isinstance(request, dict):
        raise ValueError('Loại tác vụ cần xem prompt không hợp lệ.')
    steps = []
    for step, model in TASKS[task](request):
        prompt, negative = resolve(request, step)
        text, clause = ('', '') if step['locked'] else split_safety(prompt)
        encoders, error = _encoders(model, prompt, negative)
        steps.append(dict(id=step['id'], label=step['label'], condition=step['condition'], locked=step['locked'],
                          model=model['name'], prompt=prompt, negativePrompt=negative,
                          editPrompt=prompt if step['locked'] else text, safetyText=clause,
                          supportsNegative=step['supportsNegative'], encoders=encoders, tokenError=error,
                          # PowerPaint cuts long text; every other pipeline refuses it before inference.
                          truncates=model['architecture'] == 'powerpaint'))
    return dict(ok=True, version=VERSION, task=task, steps=steps)
