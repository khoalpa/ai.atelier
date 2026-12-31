from services.ai.prompting.catalog import content_safety, prompt_text, prompt_template, catalog_value, CatalogMap, read_catalog
"""Selected skin retouching, with local texture donors and optional offline SDXL.

All candidates are composited by image_enhancement; context is never permission
to edit. No skin detector or automatic whole-face reconstruction is used.
"""
import math
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

METHODS = ('skin-smooth', 'skin-heal', 'skin-ai')
AI_METHODS = ('skin-ai',)
MODEL = 'qwen-image-controlnet-inpainting'
MODEL_DIR = 'models/controlnet/qwen-image-inpainting'


def configuration(root):
    folder = Path(root) / MODEL_DIR
    base = Path(root) / 'models/qwen/qwen-image'
    required = ['config.json', 'diffusion_pytorch_model.safetensors']
    base_required = ['model_index.json', 'transformer/config.json', 'text_encoder/config.json', 'tokenizer/tokenizer_config.json', 'vae/config.json']
    return dict(version=2, model=MODEL, modelReady=all((folder / name).is_file() for name in required) and all((base / name).is_file() for name in base_required))


def options(body, method):
    amount = body.get('skinSmooth', 35 if method == 'skin-smooth' else 0)
    if isinstance(amount, bool) or not isinstance(amount, (int, float)) or not math.isfinite(amount) or not 0 <= amount <= 100:
        raise ValueError('Mức làm mịn da phải từ 0 đến 100.')
    if method == 'skin-smooth' and amount == 0:
        raise ValueError('Chọn mức làm mịn lớn hơn 0.')
    texture = body.get('preserveTexture', True)
    if not isinstance(texture, bool):
        raise ValueError('Lựa chọn giữ vân da không hợp lệ.')
    return dict(skinSmooth=amount, preserveTexture=texture, skinRetouchVersion=1)


def smooth(source, amount, texture=True):
    rgb = np.asarray(source).astype(np.float32)
    # Suppress medium-scale unevenness without discarding all fine texture.
    low = cv2.GaussianBlur(rgb, (0, 0), .85)
    clean = cv2.bilateralFilter(rgb, 9, 24, 4)
    detail = np.clip(rgb - low, -10, 10) * (.65 if texture else 0)
    change = np.clip(clean + detail - rgb, -22, 22) * (amount / 100)
    return Image.fromarray(np.rint(rgb + change).clip(0, 255).astype(np.uint8))


def preview_box(mask):
    # Start on an actual selected spot, including for several distant spots.
    binary = (np.asarray(mask) > 0).astype(np.uint8)
    _, _, stats, _ = cv2.connectedComponentsWithStats(binary, 8)
    x, y, w, h, _ = stats[1]
    cw, ch = min(mask.width, 256), min(mask.height, 256)
    left = min(max(0, int(x + w // 2 - cw // 2)), mask.width - cw)
    top = min(max(0, int(y + h // 2 - ch // 2)), mask.height - ch)
    return (left, top, left + cw, top + ch)


def regions(mask, preview=None):
    from services.ai.features.object_removal.service import removal_regions
    boxes = removal_regions(mask, padding=64, context_ratio=.5)
    if preview:
        boxes = [b for b in boxes if b[0] < preview[2] and b[2] > preview[0] and b[1] < preview[3] and b[3] > preview[1]]
    return boxes


def donor_texture(rgb, mask):
    """Use only unselected nearby pixels; never put original defects back."""
    result = np.zeros_like(rgb, dtype=np.float32)
    count, labels, stats, _ = cv2.connectedComponentsWithStats(mask.astype(np.uint8), 8)
    fine = rgb.astype(np.float32) - cv2.GaussianBlur(rgb.astype(np.float32), (0, 0), 1.2)
    low = cv2.GaussianBlur(rgb.astype(np.float32), (0, 0), 3)
    found = 0
    for label in range(1, count):
        x, y, w, h, _ = stats[label]
        component = labels == label
        ring = (cv2.dilate(component.astype(np.uint8), np.ones((7, 7), np.uint8)) > 0) & ~mask
        if not ring.any():
            continue
        target_color = np.median(low[ring], axis=0)
        # Shift a spot-sized donor over a bounded local grid. Avoid all selected spots.
        step = max(3, min(w, h) // 2)
        reach = min(96, max(w, h) * 3 + 12)
        best = None
        local = component[y:y+h, x:x+w]
        for dy in range(-reach, reach + 1, step):
            for dx in range(-reach, reach + 1, step):
                xx, yy = x + dx, y + dy
                if xx < 0 or yy < 0 or xx + w > rgb.shape[1] or yy + h > rgb.shape[0]:
                    continue
                if mask[max(0, yy-2):yy+h+2, max(0, xx-2):xx+w+2].any():
                    continue
                patch = low[yy:yy+h, xx:xx+w][local]
                score = float(np.abs(np.median(patch, axis=0) - target_color).mean())
                score += float(patch.std(axis=0).mean()) * .25 + math.hypot(dx, dy) * .015
                if best is None or score < best[0]:
                    best = (score, xx, yy)
        if best is not None:
            _, xx, yy = best
            view = result[y:y+h, x:x+w]
            view[local] = np.clip(fine[yy:yy+h, xx:xx+w][local], -12, 12)
            found += 1
    return result, found


def match_spots(before, patch, selected):
    """Shift each repaired spot in `patch` to the colour of the untouched skin around it."""
    near = cv2.dilate(selected.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
    count, labels, stats, _ = cv2.connectedComponentsWithStats(selected.astype(np.uint8), 8)
    for label in range(1, count):
        x, y, w, h, _ = stats[label]
        area = (slice(max(0, y-8), y+h+8), slice(max(0, x-8), x+w+8))
        spot = (labels[area] == label).astype(np.uint8)
        ring = (cv2.dilate(spot, np.ones((13, 13), np.uint8)) > 0) & ~near[area]
        # Compare across the border only, so shading inside a large area is kept.
        rim = (spot > 0) & (cv2.erode(np.pad(spot, 1), np.ones((9, 9), np.uint8))[1:-1, 1:-1] == 0)
        if ring.any():
            shift = np.median(before[area][ring], axis=0) - np.median(patch[area][rim], axis=0)
            patch[area][spot > 0] += np.clip(shift, -16, 16)


def heal(source, mask, settings, active=lambda: None, preview=None):
    rgb = np.asarray(source)
    result = rgb.copy()
    donor_count = 0
    count, _, stats, _ = cv2.connectedComponentsWithStats((np.asarray(mask) > 0).astype(np.uint8), 8)
    if count > 129:
        raise ValueError('Hãy sửa tối đa 128 khuyết điểm mỗi lượt.')
    if np.max(stats[1:, 2:4]) > 256:
        raise ValueError('Vùng xóa khuyết điểm quá rộng. Tô sát từng điểm hoặc chọn Sửa vùng da bằng AI.')
    for box in regions(mask, preview):
        active()
        selected = np.asarray(mask.crop(box)) > 0
        distance = cv2.distanceTransform(np.pad(selected.astype(np.uint8), 1), cv2.DIST_L2, 3)[1:-1, 1:-1]
        if distance.max() > 32 or selected.mean() > .65:
            raise ValueError('Vùng xóa khuyết điểm quá rộng. Tô sát từng điểm hoặc chọn Sửa vùng da bằng AI.')
        patch = np.asarray(source.crop(box))
        radius = {'light': 2, 'balanced': 3, 'strong': 5}[settings['level']]
        filled = cv2.inpaint(patch, selected.astype(np.uint8) * 255, radius, cv2.INPAINT_TELEA).astype(np.float32)
        if settings['preserveTexture']:
            texture, found = donor_texture(patch, selected)
            filled += texture
            donor_count += found
        x, y, right, bottom = box
        view = result[y:bottom, x:right]
        view[selected] = np.rint(filled).clip(0, 255).astype(np.uint8)[selected]
    return Image.fromarray(result), dict(textureDonors=donor_count)


def body_review(source, candidate, mask, env):
    """Reject missing/truncated arms and hands before an enhancement is published."""
    try:
        from services.ai.features.tryon.quality import pose_consistency
        before = env['detect_people_pose'](source)
        after = env['detect_people_pose'](candidate)
    except Exception as error:
        return dict(available=False, passed=False, issues=['Không chạy được bộ kiểm tra khung xương.'], error=type(error).__name__)
    if not before or not after:
        return dict(available=False, passed=False, issues=['Không nhận diện được người trước hoặc sau khi tái tạo.'])
    original = max(before, key=lambda item: (item['box'][2]-item['box'][0])*(item['box'][3]-item['box'][1]))
    pose = pose_consistency(original, after)
    result = min(after, key=lambda item: sum(abs(a-b) for a,b in zip(item['box'], original['box'])))
    source_points = np.asarray(original.get('keypoints', []), dtype=float)
    result_points = np.asarray(result.get('keypoints', []), dtype=float)
    selected = np.asarray(mask) > 0
    diagonal = max(1., math.hypot(original['box'][2]-original['box'][0], original['box'][3]-original['box'][1]))
    joints, issues, selected_hands = {}, [], set()
    for label, index in (('khuỷu tay trái', 7), ('khuỷu tay phải', 8), ('cổ tay trái', 9), ('cổ tay phải', 10)):
        if source_points.shape != (17, 3) or result_points.shape != (17, 3):
            break
        x, y = np.rint(source_points[index, :2]).astype(int)
        radius = max(12, round(diagonal * .035))
        y0, y1 = max(0, y-radius), min(selected.shape[0], y+radius+1)
        x0, x1 = max(0, x-radius), min(selected.shape[1], x+radius+1)
        if y0 >= y1 or x0 >= x1 or not selected[y0:y1, x0:x1].any():
            continue
        confidence = float(result_points[index, 2])
        displacement = float(np.linalg.norm(result_points[index, :2]-source_points[index, :2]) / diagonal)
        passed = confidence >= .25 and displacement <= .16
        joints[label] = dict(passed=passed, confidence=round(confidence, 4), displacement=round(displacement, 4))
        if index == 9: selected_hands.add('left')
        if index == 10: selected_hands.add('right')
        if not passed: issues.append(f'{label.capitalize()} bị mất hoặc lệch khỏi chuỗi cánh tay.')
    hand_records = {}
    if any('cổ tay' in label for label in joints):
        hands = result.get('handKeypoints') or {}
        source_hands = original.get('handKeypoints') or {}
        for side in selected_hands:
            points = hands.get(side, [])
            q = np.asarray(points, dtype=float)
            baseline = np.asarray(source_hands.get(side, []), dtype=float)
            groups = [] if q.shape != (21, 3) else [int((q[1+i*4:5+i*4, 2] > .22).sum()) for i in range(5)]
            visible = sum(count >= 3 for count in groups)
            common = ((q[:, 2] > .22) & (baseline[:, 2] > .22)) if q.shape == baseline.shape == (21, 3) else np.zeros(0, dtype=bool)
            movement = np.linalg.norm(q[common, :2]-baseline[common, :2], axis=1)/diagonal if common.any() else np.asarray([])
            mean_movement = float(movement.mean()) if movement.size else None
            max_movement = float(movement.max()) if movement.size else None
            stable = movement.size >= 16 and mean_movement <= .018 and max_movement <= .04
            hand_records[side] = dict(passed=visible >= 5 and stable, visibleFingers=visible,
                                      fingerJointCoverage=groups, comparedLandmarks=int(movement.size),
                                      meanLandmarkDisplacement=round(mean_movement, 4) if mean_movement is not None else None,
                                      maxLandmarkDisplacement=round(max_movement, 4) if max_movement is not None else None)
        weakest_visible = min((item['visibleFingers'] for item in hand_records.values()), default=0)
        if weakest_visible < 5: issues.append(f'Chỉ xác nhận được {weakest_visible}/5 ngón tay rõ ràng ở bàn tay được tái tạo.')
        if any(not item['passed'] for item in hand_records.values()):
            issues.append('Cấu trúc các khớp ngón tay lệch quá xa so với bàn tay nguồn.')
    passed = pose.get('accepted') is True and bool(joints) and all(item['passed'] for item in joints.values()) and not issues
    if pose.get('accepted') is not True: issues.append('Tư thế cánh tay sau tái tạo lệch đáng kể so với ảnh nguồn.')
    return dict(available=True, passed=passed, pose=pose, selectedJoints=joints, hands=hand_records,
                issues=list(dict.fromkeys(issues)), requiresVisualReview=True)


def prompt_step(settings):
    """Describe the text an AI skin method sends. Body rebuilding only uses fixed safety text."""
    from services.ai.prompting.confirmation import define
    if settings['method'] == 'body-reconstruct':
        safety = content_safety()
        return define('main', 'Tái tạo vùng cơ thể', safety['bodyPositive'], safety['bodyNegative'], locked=True)
    prompt = prompt_text('skin.positive')
    return define('main', 'Sửa da bằng AI', prompt if settings['preserveTexture'] else prompt.replace('fine pores, ', ''), prompt_text('skin.negative'))


def ai(source, mask, settings, env, active, progress, preview=None):
    from services.ai.features.object_removal.service import fill_latent_cells, prepare_region, restore_region
    if not configuration(env['ROOT'])['modelReady']:
        raise ValueError('Chưa có model sửa da AI trên máy. Có thể dùng Làm mịn hoặc Xóa khuyết điểm nhỏ.')
    torch = env['torch']
    path = Path(env['ROOT']) / MODEL_DIR
    active()
    # A dedicated load also isolates this tool from user-selected LoRA adapters.
    env['release_inpaint']()
    pipe = None
    boxes = regions(mask, preview)
    for box in boxes:
        if settings['method'] == 'skin-ai' and (np.asarray(mask.crop(box)) > 0).mean() > .65:
            raise ValueError('Cần chừa da xung quanh để AI tham chiếu. Hãy tô sát vùng cần sửa.')
    strength = ({'light': .38, 'balanced': .50, 'strong': .62} if settings['method'] == 'body-reconstruct'
                else {'light': .35, 'balanced': .50, 'strong': .70})[settings['level']]
    effective = 16
    generated = source.copy()
    seeds = []
    try:
        pipe = env['load_inpaint_pipe'](lambda *_: active(), path, 'qwen-image-controlnet-inpaint')
        if callable(getattr(pipe, 'unload_lora_weights', None)):pipe.unload_lora_weights()
        if not torch.cuda.is_available():
            pipe.to(dtype=torch.float32)
        from services.ai.prompting.confirmation import resolve
        prompt, negative_prompt = resolve({'confirmedPrompts': env.get('confirmedPrompts')}, prompt_step(settings))
        for index, box in enumerate(boxes):
            active()
            # Heal the defect before diffusion so low strength doesn't retain a scar.
            region, selection, size = prepare_region(source, mask, box, 768)
            def on_step(pipeline, step_index, timestep, kwargs):
                active()
                progress(index * effective + step_index + 1, len(boxes) * effective)
                return kwargs
            # Box-based seed is stable between full runs and cropped previews.
            seed = (42 + box[0] * 73856093 + box[1] * 19349663) % 2147483647
            seeds.append(seed)
            generator = torch.Generator('cpu').manual_seed(seed)
            # Qwen has no strength argument; start from the healed skin instead of pure noise.
            start = env['qwen_start_from_image'](pipe, region, strength, effective, generator)
            with torch.inference_mode():
                output = env['traced_pipeline_call'](pipe, prompt=prompt, negative_prompt=negative_prompt,
                    control_image=region, control_mask=fill_latent_cells(selection), width=region.width, height=region.height,
                    true_cfg_scale=4.0, controlnet_conditioning_scale=1.0, generator=generator, **start,
                    callback_on_step_end=on_step, callback_on_step_end_tensor_inputs=['latents']).images[0]
            active()
            if output.size != region.size:
                raise RuntimeError('Kích thước vùng sửa da AI không đúng; không lưu kết quả.')
            patch = np.asarray(restore_region(output, box, size)).astype(np.float32)
            before = np.asarray(source.crop(box)).astype(np.float32)
            selected = np.asarray(mask.crop(box)) > 0
            match_spots(before, patch, selected)
            generated.paste(Image.fromarray(np.rint(patch).clip(0, 255).astype(np.uint8)), box[:2])
    finally:
        del pipe
        env['release_inpaint']()
    metrics = dict(aiRegions=len(boxes), regionBoxes=boxes, regionSeeds=seeds, model=MODEL, strength=strength,
                   inferenceSteps=effective, prompt=prompt, negativePrompt=negative_prompt)
    if settings['method'] == 'body-reconstruct':
        review = body_review(source, generated, mask, env)
        metrics['anatomyReview'] = review
        if not review['passed']:
            detail = ' '.join(review.get('issues') or [])
            raise RuntimeError('Kết quả không vượt kiểm tra giải phẫu cánh tay/bàn tay nên không được lưu. ' + detail)
    return generated, metrics


def process(source, mask, settings, env, active, progress, preview=None):
    active()
    if settings['method'] == 'skin-smooth':
        result, metrics = smooth(source, settings['skinSmooth'], settings['preserveTexture']), {}
    elif settings['method'] == 'skin-heal':
        result, metrics = heal(source, mask, settings, active, preview)
    else:
        result, metrics = ai(source, mask, settings, env, active, progress, preview)
    if settings['method'] != 'skin-smooth' and settings['skinSmooth']:
        result = smooth(result, settings['skinSmooth'], settings['preserveTexture'])
    active()
    return result, dict(skinRetouch=True, **metrics)
