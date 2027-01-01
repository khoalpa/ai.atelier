"""Object removal: wider selection, cast shadow, short PowerPaint phrase. People and clothing stay as they were."""
import sys
from pathlib import Path
from unittest.mock import patch

import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from services.ai.features.object_removal import region
from services.ai.imaging import segmentation
from services.ai.tasks import prompt_plan as plans
from services.ai.tasks.inpaint import resolve_inpaint_prompts

SIZE = (600, 400)


def photo():
    """A dark box on a bright table. Its shadow falls to the left; another object has its own."""
    image = Image.new('RGB', SIZE, (200, 180, 150))
    draw = ImageDraw.Draw(image)
    draw.polygon([(300, 260), (380, 260), (330, 330), (180, 330)], fill=(110, 95, 80))
    draw.rectangle((300, 120, 380, 260), fill=(40, 40, 60))
    draw.rectangle((500, 300, 590, 380), fill=(100, 90, 80))
    return image


def drawn(kind, points):
    mask = Image.new('L', SIZE)
    getattr(ImageDraw.Draw(mask), kind)(points, fill=255)
    return np.asarray(mask) > 127


SOURCE = photo()
BOX = drawn('rectangle', (300, 120, 380, 260))
SHADOW = drawn('polygon', [(300, 260), (380, 260), (330, 330), (180, 330)])
FAR = drawn('rectangle', (500, 300, 590, 380))
FULL = np.ones_like(BOX)
candidate = lambda mask, box: dict(mask=mask, box=box)


def check_shadow():
    near = region.cast_shadow(SOURCE, BOX, [candidate(SHADOW, [180, 260, 380, 330]), candidate(FAR, [500, 300, 590, 380])])
    assert near[300, 260] and not near[340, 540], 'only the shadow that starts at the object is kept'
    assert not region.cast_shadow(SOURCE, BOX, [candidate(BOX, [300, 120, 380, 260])]).any(), 'the object is not its own shadow'
    assert not region.cast_shadow(SOURCE, BOX, [candidate(FULL, [0, 0, 600, 400])])[50, 50], 'the whole photo is not a shadow'
    bright = np.zeros_like(BOX); bright[262:330, 400:470] = True
    assert not region.cast_shadow(SOURCE, BOX, [candidate(bright, [400, 262, 470, 330])]).any(), 'a lit area is not a shadow'
    # The segmenter picked a thin line inside the right box: the shade itself is used instead.
    line = np.zeros_like(BOX); line[262:264, 300:330] = True
    assert region.cast_shadow(SOURCE, BOX, [candidate(line, [170, 255, 390, 340])])[310, 260]
    assert not region.cast_shadow(SOURCE, BOX, []).any()
    # A black cable lies across the shadow: both halves are found, the cable and its plug are not.
    crossed = SOURCE.copy(); pen = ImageDraw.Draw(crossed)
    pen.line([(150, 275), (420, 320)], fill=(12, 12, 12), width=7); pen.rectangle((405, 308, 445, 332), fill=(12, 12, 12))
    shade = region.cast_shadow(crossed, BOX, [candidate(line, [150, 255, 450, 340])])
    assert shade[270, 330] and shade[322, 240] and not shade[320, 425] and not shade[298, 288]
    cable = drawn('line', [(150, 275), (420, 320)])
    assert not region.cast_shadow(crossed, cable, [candidate(SHADOW, [180, 260, 380, 330])]).any(), 'the cable does not cast the shadow of the box'


def check_widen():
    mask = Image.fromarray(BOX.astype('uint8')*255)
    wide, shadow = region.widen(SOURCE, mask, None, [candidate(SHADOW, [180, 260, 380, 330])])
    assert wide[BOX].all() and wide[300, 260] and shadow.any() and wide[190, 383] and not wide[190, 400]
    protected = Image.new('L', SIZE); protected.paste(255, (0, 0, 300, 400))
    wide, _ = region.widen(SOURCE, mask, protected, [candidate(SHADOW, [180, 260, 380, 330])])
    assert not wide[:, :300].any(), 'the protected area wins'
    cable = np.zeros((1000, 1500), bool); cable[500:508, 100:1400] = True
    block = np.zeros((1000, 1500), bool); block[100:900, 100:1100] = True
    assert region.margin(cable) <= 10 and region.margin(block) == 30


def check_endpoint():
    calls = []
    def detect(source, kind, classes, confidence, **_):
        calls.append(classes)
        mask, box = (people, [0, 0, 1, 1]) if 'person' in classes else (SHADOW, [180, 260, 380, 330])
        items = [dict(mask=segmentation.encode_image(Image.fromarray(mask.astype('uint8')*255)), box=box)] if mask is not None else []
        return dict(items=items)
    body = dict(sampleId='photo', editableMask=segmentation.encode_image(Image.fromarray(BOX.astype('uint8')*255)))
    words = dict(powerpaint='empty scene blur', person='person, hand', shadow='shadow')
    def run(**extra):
        calls.clear()
        with patch.object(segmentation, 'safe_sample', lambda _: path), patch.object(segmentation, 'transformer_detect_regions', detect), \
                patch.object(region, 'runtime_group', lambda _: words):
            return region.object_region(dict(body, **extra))
    import tempfile
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder)/'photo.png'; SOURCE.save(path)
        people = None
        result = run()
        wide = np.asarray(segmentation.decode_image(result['mask']).convert('L')) > 127
        assert result['widened'] and result['shadow'] and result['addedRatio'] > .3 and wide.shape == BOX.shape and wide[BOX].all() and wide[300, 260]
        assert calls == [['person', 'hand'], ['shadow']]
        assert run(widen=False)['mask'] is None and calls == [['person', 'hand']]
        people = FAR
        assert run()['widened'], 'a person elsewhere in the photo does not matter'
        people = np.zeros_like(BOX); people[290:390, 150:200] = True
        result = run()
        wide = np.asarray(segmentation.decode_image(result['mask']).convert('L')) > 127
        assert result['widened'] and not result['shadow'] and not wide[300, 260] and not (wide & people).any(), 'a shadow that falls on someone stays'
        people = np.roll(BOX, 82, axis=1)
        assert (lambda r: (r['person'], r['widened'], r['mask']))(run()) == (True, False, None)


REQUEST = dict(objectRemoval=True, fillMode='background', removalPreset='tableware', removalTarget='tableware', objectLabel='cup',
               prompt='Remove the cup.', negativePrompt='dots', previewPrompt='Remove the cup.\nContinue surface.', forbiddenReplacement='replacement object')


def check_prompt():
    text = resolve_inpaint_prompts(REQUEST, 'powerpaint')
    assert (text['prompt'], text['negativePrompt']) == ('empty scene blur', '')
    confirmed = dict(version=1, steps=dict(main=dict(prompt='empty scene blur, grass', negativePrompt='')))
    assert resolve_inpaint_prompts(dict(REQUEST, confirmedPrompts=confirmed), 'powerpaint')['prompt'] == 'empty scene blur, grass'
    # Other models, and every request about a person or clothing, resolve as if the mark were absent.
    plain = {key: value for key, value in REQUEST.items() if key != 'objectRemoval'}
    assert resolve_inpaint_prompts(REQUEST, 'qwen-image-controlnet-inpaint') == resolve_inpaint_prompts(plain, 'qwen-image-controlnet-inpaint')
    assert resolve_inpaint_prompts(plain, 'powerpaint')['prompt'] == REQUEST['previewPrompt']
    for change in (dict(removalPreset='shirt', removalTarget='shirt'), dict(removalPreset='outfit', removalTarget='outfit'), dict(removalPreset='pants', removalTarget='pants'),
                   dict(removalPreset='sleepwear', removalTarget='custom'), dict(removalPreset='underwear', removalTarget='custom'), dict(removalPreset='mannequin', removalTarget='custom'),
                   dict(removalPreset='bystander', removalTarget='bystander'), dict(removalPreset='glasses', removalTarget='glasses'), dict(removalPreset='bag', removalTarget='bag'),
                   dict(removalPreset=''), dict(fillMode='base_layer'), dict(fillMode='reconstruct_body')):
        assert not region.is_object_removal(dict(REQUEST, **change)), change
        assert resolve_inpaint_prompts(dict(REQUEST, **change), 'powerpaint') == resolve_inpaint_prompts(dict(plain, **change), 'powerpaint'), change
    for change in (dict(fillMode='restore_person'), dict(processingMode='outfit-description'), dict(processingMode='anatomy-inpaint'), dict(taskType='anatomy-inpaint'), dict(objectRemoval='true')):
        assert not region.is_object_removal(dict(REQUEST, **change)), change


def check_plan():
    entry = dict(id='powerpaint-v2-1', name='PowerPaint', path='models/powerpaint', architecture='powerpaint')
    with patch.object(plans, 'inpaint_model_entry', return_value=entry), patch.object(plans, 'detect_inpaint_architecture', return_value='powerpaint'):
        step, = plans.prompt_plan(dict(task='inpaint', request=dict(REQUEST, modelId='powerpaint-v2-1')))['steps']
    assert (step['prompt'], step['negativePrompt'], step['editPrompt']) == ('empty scene blur', '', 'empty scene blur')


for check in (check_shadow, check_widen, check_endpoint, check_prompt, check_plan):
    check()
print('OK: object selection, shadow, people check and PowerPaint phrase.')
