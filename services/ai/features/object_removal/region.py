"""Widen an object selection to its outline and cast shadow. People are never included."""
import cv2
import numpy as np
from PIL import Image

from services.ai.prompting.catalog import runtime_group

WORK_SIDE = 1536
# A worn or dressed target keeps the previous removal path, whatever the caller asks for.
OBJECT_PRESETS = ('custom', 'wire', 'tableware', 'furniture', 'outdoor', 'lettering', 'debris')


def is_object_removal(body):
    """Studio marks the job; the service only accepts the mark for a plain background removal."""
    return (body.get('objectRemoval') is True and body.get('fillMode') == 'background'
            and body.get('processingMode', 'inpaint') == 'inpaint' and body.get('taskType') != 'anatomy-inpaint'
            and str(body.get('removalPreset') or '') in OBJECT_PRESETS
            and str(body.get('removalTarget') or 'custom') in OBJECT_PRESETS)


def _disk(radius):
    return cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (radius*2+1, radius*2+1))


def _grow(mask, radius):
    return cv2.dilate(mask.astype('uint8'), _disk(radius)) > 0 if radius else mask


def _thickness(mask):
    padded = cv2.copyMakeBorder(mask.astype('uint8'), 1, 1, 1, 1, cv2.BORDER_CONSTANT)
    return 2*float(cv2.distanceTransform(padded, cv2.DIST_L2, 3).max())


def margin(mask):
    """About 3% of the object, but never much wider than a thin one such as a cable."""
    x, y, w, h = cv2.boundingRect(mask.astype('uint8'))
    length = max(1, w, h)
    return max(4, round(max(mask.shape)*.006), round(min(length*.03, mask.sum()/length)))


def _darkened(luma, obj, box, reach):
    """Shade inside a detected shadow box, for shadows the segmenter mistakes for another object."""
    x0, y0, x1, y1 = box
    window = np.zeros_like(obj)
    window[max(0, y0):y1, max(0, x0):x1] = True
    surface = window & ~obj
    if surface.sum() < 400:
        return None
    ratio = luma/max(1, np.percentile(luma[surface], 75))
    # A dark cable or plug lying on the surface is far darker than shade. Leave it and its soft edge alone.
    solid = _grow(surface & (ratio < .3), max(2, reach//3))
    shade = (surface & ~solid & (ratio < .82)).astype('uint8')
    shade = cv2.morphologyEx(shade, cv2.MORPH_OPEN, _disk(max(2, reach//2)))
    count, labels, stats, _ = cv2.connectedComponentsWithStats(shade)
    region, waiting = obj, [index for index in range(1, count) if stats[index, cv2.CC_STAT_AREA] >= .03*obj.sum()]
    found = np.zeros_like(obj)
    # Follow the shade away from the object, also across a thin thing that cuts it in two.
    while True:
        border = _grow(region, reach*2)
        border |= _grow(border & solid, reach*3)
        joined = [index for index in waiting if (border & (labels == index)).any()]
        if not joined:
            return found & ~solid
        region = np.isin(labels, joined)
        found |= region
        waiting = [index for index in waiting if index not in joined]


def cast_shadow(source, obj, candidates):
    """Keep the detected shade that starts at this object, is darker than its surface and is not huge."""
    luma = cv2.GaussianBlur(cv2.cvtColor(np.asarray(source.convert('RGB')), cv2.COLOR_RGB2GRAY), (0, 0), 2).astype('float32')
    reach = margin(obj)
    near = _grow(obj, reach*2)
    area = int(obj.sum())
    limit = min(3*area, .25*obj.size)
    widest = 1.5*_thickness(obj) + reach
    found = np.zeros_like(obj)

    def accept(region, joined=False):
        region = region & ~obj
        if not joined:
            _, labels = cv2.connectedComponents(region.astype('uint8'))
            touching = np.unique(labels[near & region])
            region = np.isin(labels, touching[touching > 0])
        size = int(region.sum())
        # A cable crossing the shadow of a cup does not cast that shadow.
        if size < max(60, area*.01) or size > limit or _thickness(region) > widest:
            return None
        shade = np.median(luma[region])
        ring = _grow(region, reach*2) & ~_grow(region, 2) & ~near & (luma > .6*shade)
        if ring.sum() < 50 or shade > .88*np.median(luma[ring]):
            return None
        return region

    for item in candidates:
        mask = item['mask']
        # A detector may call the object itself, or the whole scene, a shadow.
        if not mask.any() or (mask & obj).sum() > .5*mask.sum():
            continue
        region = accept(mask)
        if region is None:
            shade = _darkened(luma, obj, item['box'], reach)
            region = accept(shade, joined=True) if shade is not None else None
        if region is not None and (found | region).sum() <= limit:
            found |= region
    return found


def widen(source, mask, protected, candidates):
    """Return the widened selection and the part of it that came from a shadow."""
    obj = np.asarray(mask.convert('L')) > 16
    shadow = cast_shadow(source, obj, candidates)
    reach = margin(obj)
    wide = _grow(obj, reach) | (_grow(shadow, max(2, reach//2)) if shadow.any() else shadow)
    if protected is not None:
        wide &= np.asarray(protected.convert('L')) <= 16
    return wide, shadow & wide


def object_region(body):
    """Suggest the area to remove for an object. Nothing is generated here.

    ``widen: false`` only answers whether the selection touches a person, whose
    removal keeps the clothing protection and the instruction it had before.
    """
    from PIL import ImageOps
    from services.ai.imaging.segmentation import decode_mask, encode_image, safe_sample
    source = ImageOps.exif_transpose(Image.open(safe_sample(str(body.get('sampleId', ''))))).convert('RGB')
    mask = decode_mask(str(body.get('editableMask', '')), source.size)
    if mask.getbbox() is None:
        raise ValueError('Hãy chọn vật thể trước.')
    value = str(body.get('protectedDetailMask') or '')
    protected = decode_mask(value, source.size) if value else None
    scale = min(1, WORK_SIDE/max(source.size))
    size = (max(1, round(source.width*scale)), max(1, round(source.height*scale)))
    small, small_mask = source.resize(size, Image.Resampling.LANCZOS), mask.resize(size, Image.Resampling.BOX)
    small_protected = protected.resize(size, Image.Resampling.BOX) if protected is not None else None
    selected = np.asarray(small_mask) > 16
    words = runtime_group('objectRemoval')
    near = _grow(selected, margin(selected)*2)
    people = np.zeros_like(selected)
    for item in find(small, words['person'], .3):
        people |= item['mask']
    person = bool((near & people).any())
    if person or body.get('widen') is False:
        return dict(ok=True, person=person, widened=False, shadow=False, addedRatio=0, mask=None)
    shadows = find(small, words['shadow'], .2)
    wide, shadow = widen(small, small_mask, small_protected, shadows)
    if (_grow(shadow, margin(selected)) & people).any():
        # The shadow falls on someone. Leave it in place rather than repaint that person.
        wide, shadow = widen(small, small_mask, small_protected, [])
    full = np.asarray(Image.fromarray(wide.astype('uint8')*255).resize(source.size, Image.Resampling.BILINEAR)) > 127
    original = np.asarray(mask) > 16
    full |= original
    if protected is not None:
        full &= np.asarray(protected) <= 16
    return dict(ok=True, person=False, widened=True, shadow=bool(shadow.any()),
                addedRatio=round(float((full & ~original).sum()/max(1, original.sum())), 3),
                mask=encode_image(Image.fromarray(full.astype('uint8')*255)))


def find(source, words, confidence):
    """Use the detector Studio already has for search by name."""
    from services.ai.imaging.segmentation import decode_image, transformer_detect_regions
    classes = [word.strip() for word in words.split(',') if word.strip()]
    items = transformer_detect_regions(source, 'grounding-dino', classes, confidence)['items']
    return [dict(mask=np.asarray(decode_image(item['mask']).convert('L')) > 127, box=item['box']) for item in items]
