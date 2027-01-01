from services.ai.runtime.tracing import trace_generation
"""AI Atelier: tasks.inpaint."""
from PIL import Image, ImageFilter, ImageOps
from datetime import datetime, timezone
from pathlib import Path
from services.ai.prompting.catalog import prompt_text, prompt_template, read_catalog, task_prompt
import json
import numpy as np
import time
import torch
from services.ai.imaging.blending import adaptive_inpaint_context_padding, adaptive_local_edge_blend, adaptive_object_removal_feather, clean_object_removal_mask, detect_core_structural_artifacts, effective_step_policy, generative_core_structural_refine, prepare_dual_inpaint_masks, refine_background_structure, texture_preserving_core_recovery
from services.ai.imaging.segmentation import decode_image, decode_mask, detect_regions, encode_image, output_url, safe_sample
from services.ai.models.pipelines import _detector, detect_inpaint_architecture, inpaint_model_entry, load_inpaint_pipe, release_inpaint
from services.ai.models import state as model_state
from services.ai.runtime.configuration import INPAINT_MODEL, OUTPUTS, ROOT, YOLO_WORLD_ROOT, device
from services.ai.runtime.jobs import ensure_job_active, persist_job_request, update_job
from services.ai.runtime.tracing import prompt_history, prompt_trace_context, save_diffusion_preview, traced_pipeline_call


INPAINT_TARGETS = {
    "outfit": "",
    "shirt": "",
    "pants": "",
    "glasses": "",
    "hat": "",
    "jewelry": "",
    "bag": "",
    "shoes": "",
    "custom": "",
}


def qwen_inpaint_kwargs(*, prompt, negative_prompt, control_image, control_mask, height, width,
                        steps, guidance, control_scale, generator, callback):
    """Keep the Qwen ControlNet call contract isolated from Diffusers inpaint APIs."""
    return {
        "prompt": prompt, "negative_prompt": negative_prompt,
        "control_image": control_image, "control_mask": control_mask,
        "height": height, "width": width, "num_inference_steps": steps,
        "true_cfg_scale": guidance, "controlnet_conditioning_scale": max(0.0, min(1.5, control_scale)),
        "generator": generator, "callback_on_step_end": callback,
        "callback_on_step_end_tensor_inputs": ["latents"],
    }


def supports_generative_structural_refine(architecture: str) -> bool:
    return architecture != "qwen-image-controlnet-inpaint"


def resolved_inpaint_profile(entry: dict | None, architecture: str) -> dict:
    profiles = read_catalog()["runtimePresets"]["inpaintProfiles"]
    profile = dict(profiles.get(architecture, profiles["sdxl"]))
    if entry:
        profile.update(read_catalog()["runtimePresets"]["modelInpaintProfiles"].get(entry.get("id"), {}))
    profile.update((entry or {}).get("removalProfile", {}))
    profile["contentStyle"] = str((entry or {}).get("contentStyle") or "general")
    profile["modelId"] = str((entry or {}).get("id") or "default")
    return profile


def build_inpaint_negative_prompt(removal_target: str, fill_mode: str, corrective: bool = False, extra: str = "") -> str:
    """Build a non-conflicting, target-aware list of forbidden outcomes."""
    from services.ai.prompting.removal_negative import compose
    return compose(removal_target, fill_mode, corrective, extra)


def build_inpaint_instruction(removal_target: str, fill_mode: str, architecture: str, user_prompt: str = "", prompt_mode: str = "", forbidden_replacement: str = "", removal_preset: str = "") -> tuple[str, str]:
    """Create a target-aware instruction and keep FLUX exclusions in its positive prompt."""
    target = removal_target if removal_target in INPAINT_TARGETS else "custom"
    mode = fill_mode if fill_mode in ('base_layer', 'reconstruct_body', 'background') else "reconstruct_body"
    subject = INPAINT_TARGETS[target]
    if mode in ('base_layer', 'reconstruct_body', 'background'):
        from services.ai.prompting.processing_modes import processing_mode_prompt
        replacement = processing_mode_prompt(ROOT, mode).strip()
        removal = user_prompt.strip() or prompt_template("removeObject", subject=subject or prompt_template("selectedTarget", target=target.replace("_", " ")))
        preserve = prompt_text('build_inpaint_instruction.strict_inpainting_mode_modify_only_the_area')
        prompt = ' '.join(dict.fromkeys(part for part in (removal, replacement, preserve) if part))
        negative = build_inpaint_negative_prompt(removal_preset or removal_target, mode, extra=forbidden_replacement if mode == "background" else "")
        return prompt, negative


def resolve_inpaint_prompts(body: dict, architecture: str = "", profile: dict | None = None) -> dict:
    from services.ai.prompting.confirmation import confirmed_main, confirmed_steps, define
    if body.get("processingMode") == "anatomy-inpaint" or body.get("fillMode") == "anatomy_repair":
        prompt = str(body.get("prompt") or "").strip()
        negative = str(body.get("negativePrompt") or "").strip()
        if not prompt:
            raise ValueError("Prompt sửa giải phẫu đang trống")
        prompt, negative = confirmed_main(body, define("main", "Sửa chi tiết cơ thể", prompt, negative))
        return {"prompt": prompt.strip(), "negativePrompt": negative.strip(), "generatedNegativePrompt": negative.strip()}
    if body.get("processingMode") == "outfit-description":
        description = str(body.get("prompt") or "").strip()
        if not description:
            raise ValueError("Hãy nhập mô tả trang phục hoặc phụ kiện mới")
        prompt = task_prompt("outfit-description", description=description)
        negative = str(body.get("negativePrompt") or "").strip()
        prompt, negative = confirmed_main(body, define("main", "Mô tả trang phục mới", prompt, negative))
        return {"prompt": prompt.strip(), "negativePrompt": negative.strip(), "generatedNegativePrompt": negative.strip()}
    if body.get("removalPreset") and body.get("fillMode") not in ("background", "base_layer", "reconstruct_body"):
        raise ValueError("Thiếu hoặc sai cách lấp vùng xóa trong Studio.")
    expected = body.get("fillInstruction")
    reviewed = confirmed_steps(body) is not None
    # A resumed job repeats the text that was confirmed, even if the catalog changed since.
    if expected is not None and not (reviewed and body.get("resume") is True):
        from services.ai.prompting.processing_modes import processing_mode_prompt
        selected = body.get("fillMode")
        if selected not in ("background", "base_layer", "reconstruct_body") or expected != processing_mode_prompt(ROOT, selected).strip():
            raise ValueError("Hướng dẫn lấp vùng xóa đã thay đổi. Hãy tải lại Studio và xác nhận lại.")
    if body.get("confirmedPrompts") is not None and not reviewed:
        # The review dialog owns both strings, including an empty negative prompt.
        prompt, negative = confirmed_main(body, define("main", "Prompt tạo ảnh", ""))
        return {"prompt": prompt, "negativePrompt": negative, "generatedNegativePrompt": ""}
    target = str(body.get("removalTarget") or "custom").lower()
    mode = str(body.get("fillMode") or ("reconstruct_body" if target in ("outfit", "shirt", "pants") else "background")).lower()
    forbidden = str(body.get("forbiddenReplacement") or "")
    preset = str(body.get("removalPreset") or target).lower()
    from services.ai.features.object_removal.region import is_object_removal
    if architecture == "powerpaint" and is_object_removal(body):
        # PowerPaint was trained to clear an area with this phrase. A sentence that describes
        # the object, or a list of things to avoid, makes it draw an object again.
        from services.ai.prompting.catalog import runtime_group
        prompt, negative = confirmed_main(body, define("main", "Prompt tạo ảnh", runtime_group("objectRemoval")["powerpaint"]))
        return {"prompt": prompt, "negativePrompt": negative, "generatedNegativePrompt": ""}
    if "previewPrompt" in body:
        prompt = body["previewPrompt"]
        if not isinstance(prompt, str) or not prompt.strip():
            raise ValueError("Prompt xem trước không hợp lệ.")
        generated = negative = ""
        if (profile or {}).get("supportsNegativePrompt", architecture != "flux"):
            from services.ai.prompting.removal_negative import merge_terms
            generated = build_inpaint_negative_prompt(preset, mode, extra=forbidden if mode == "background" else "")
            negative = merge_terms(generated, str(body.get("negativePrompt") or ""))
        prompt, negative = confirmed_main(body, define("main", "Prompt tạo ảnh", prompt, negative))
        return {"prompt": prompt, "negativePrompt": negative, "generatedNegativePrompt": generated}
    prompt, generated = build_inpaint_instruction(target, mode, architecture, str(body.get("prompt") or ""), str((profile or {}).get("promptMode") or ""), forbidden, preset)
    from services.ai.prompting.removal_negative import merge_terms
    negative = merge_terms(generated, str(body.get("negativePrompt") or ""))
    if expected is not None and expected not in prompt:
        raise ValueError("Prompt không khớp với hướng dẫn lấp vùng xóa đã chọn.")
    prompt, negative = confirmed_main(body, define("main", "Prompt tạo ảnh", prompt, negative))
    return {"prompt": prompt, "negativePrompt": negative, "generatedNegativePrompt": generated}


def restoration_step() -> dict:
    """The text can be edited, but the clauses that keep the person clothed are always sent."""
    from services.ai.models.removal import restoration_prompts
    from services.ai.prompting.catalog import RUNTIME_DEFAULTS
    from services.ai.prompting.clothing_guard import NOTICE, guard
    from services.ai.prompting.confirmation import define
    text, shipped = restoration_prompts(), RUNTIME_DEFAULTS["contentSafety"]
    prompt, negative = text["prompt"], text["negativePrompt"]
    if (prompt, negative) != (shipped["restorePositive"], shipped["restoreNegative"]):
        prompt, negative = guard(prompt, negative)
    return define("main", "Khôi phục vùng người", prompt, negative, guard=guard, guard_text=NOTICE)


def inpaint_removal_check(source: Image.Image, result: Image.Image, mask: Image.Image, removal_target: str) -> dict:
    """Pixel change is diagnostic only; it cannot certify object removal."""
    from services.ai.features.object_removal.service import visual_change
    return visual_change(source, result, mask)


def semantic_inpaint_residual_check(result: Image.Image, mask: Image.Image, removal_target: str, fill_mode: str, object_label: str = "") -> dict:
    """Return explicit unavailable state; callers must not interpret it as a pass."""
    class_map = {
        "outfit": [prompt_text('detection.outfit.default.collared_outfit'), prompt_text('detection.outfit.default.buttoned_clothing'), prompt_text('detection.outfit.default.long_sleeved_garment')],
        "shirt": ([prompt_text('detection.shirt.base_layer.collared_shirt'), prompt_text('detection.shirt.base_layer.button-down_shirt'), prompt_text('detection.shirt.base_layer.blouse_with_sleeves')] if fill_mode == "base_layer" else [prompt_text('detection.shirt.default.shirt'), prompt_text('detection.shirt.default.blouse'), prompt_text('detection.shirt.default.top')]),
        "pants": [prompt_text('detection.pants.default.pants'), prompt_text('detection.pants.default.trousers'), prompt_text('detection.pants.default.skirt')], "glasses": [prompt_text('detection.glasses.default.glasses')], "hat": [prompt_text('detection.hat.default.hat')],
        "jewelry": [prompt_text('detection.jewelry.default.necklace'), prompt_text('detection.jewelry.default.jewelry')], "bag": [prompt_text('detection.bag.default.handbag'), prompt_text('detection.bag.default.bag')], "shoes": [prompt_text('detection.shoes.default.shoes'), prompt_text('detection.shoes.default.footwear')],
    }
    classes = class_map.get(removal_target) or [term.strip()[:80] for term in object_label.split(",") if term.strip()][:8]
    checkpoint = next(iter(YOLO_WORLD_ROOT.rglob("yolov8x-worldv2.pt")), None) if YOLO_WORLD_ROOT.exists() else None
    clip_file = ROOT / "weights" / "clip" / "ViT-B-32.pt"
    if not classes or checkpoint is None or not clip_file.is_file():
        return {"available": False, "detected": False, "method": "yolo-world-cpu", "reason": "detector-unavailable"}
    try:
        model = _detector("yolo-world")
        model.set_classes(classes)
        selected = np.asarray(mask.convert("L"), dtype=np.uint8) > 16
        box = mask.getbbox()
        if box is None:
            return {"available": False, "detected": False, "method": "yolo-world-cpu", "reason": "empty-mask"}
        xoff, yoff = max(0, box[0]-96), max(0, box[1]-96)
        crop = result.crop((xoff, yoff, min(result.width, box[2]+96), min(result.height, box[3]+96)))
        prediction = model.predict(np.asarray(crop)[:, :, ::-1].copy(), conf=0.24, verbose=False, device="cpu")[0]
        matches = []
        if prediction.boxes is not None:
            for box in prediction.boxes:
                x0, y0, x1, y1 = [max(0, int(round(value))) for value in box.xyxy[0].detach().cpu().tolist()]
                x0, x1, y0, y1 = x0+xoff, x1+xoff, y0+yoff, y1+yoff
                x1, y1 = min(result.width, x1), min(result.height, y1)
                if x1 <= x0 or y1 <= y0:
                    continue
                overlap = float(selected[y0:y1, x0:x1].sum() / max(1, min(selected.sum(), (x1-x0)*(y1-y0))))
                if overlap >= 0.18:
                    class_id = int(box.cls[0].item())
                    matches.append({"box":[x0,y0,x1,y1], "label": str(prediction.names.get(class_id, class_id)), "confidence": round(float(box.conf[0].item()), 4), "maskOverlap": round(overlap, 4)})
        return {"available": True, "detected": bool(matches), "method": "yolo-world-cpu", "matches": matches}
    except Exception as error:
        return {"available": False, "detected": False, "method": "yolo-world-cpu", "reason": str(error)[:240]}


@trace_generation
def inpaint(body: dict) -> dict:
    from services.ai.features.object_removal.service import (model_settings, removal_regions, prepare_region, restore_region,
                                blend_removal, assess_removal, boundary_metric, removal_rank,
                                retry_strategy)
    started_at = time.perf_counter()
    job_id = str(body.get("jobId", ""))[:80]
    task_type = "anatomy-inpaint" if body.get("taskType") == "anatomy-inpaint" else "inpaint"
    cpu_requested = body.get("removalEngine") == "local" and task_type == "inpaint" and body.get("fillMode","background") == "background"
    gpu_available = not cpu_requested and torch.cuda.is_available()
    if gpu_available:
        torch.cuda.reset_peak_memory_stats()
    request_file = persist_job_request(job_id, task_type, body)
    update_job(job_id, status="running", stage="inpaint-validating", taskType=task_type, device="cpu" if cpu_requested else device,
               gpuMemoryMb=round(torch.cuda.get_device_properties(0).total_memory / (1024 * 1024)) if gpu_available else 0,
               resumable=bool(request_file), requestFile=str(request_file.relative_to(ROOT)) if request_file else None,
               _event={"type":"inpaint.started", "message":"Đang kiểm tra ảnh và mask"})
    ensure_job_active(job_id)
    source = ImageOps.exif_transpose(Image.open(safe_sample(str(body.get("sampleId", ""))))).convert("RGB")
    mask = decode_mask(str(body.get("editableMask", "")), source.size)
    protected = None
    protected_value = str(body.get("protectedDetailMask", ""))
    if protected_value:
        protected = decode_mask(protected_value, source.size)
        pixels = np.asarray(mask).copy()
        pixels[np.asarray(protected) > 16] = 0
        mask = Image.fromarray(pixels)
    if mask.getbbox() is None:
        raise ValueError("Mask đang trống; hãy chọn phụ kiện cần xóa")
    update_job(job_id, stage="inpaint-preparing-mask", sourceWidth=source.width, sourceHeight=source.height, _event={"type":"mask.preparing", "message":"Đang mở rộng và làm mềm vùng chỉnh sửa"})
    requested_mode = body.get("fillMode") or ("reconstruct_body" if body.get("removalTarget") in ("outfit", "shirt", "pants") else "background")
    restore_person = requested_mode == "restore_person"
    submitted = body
    if restore_person:
        if (body.get("modelId") not in ("big-lama", "powerpaint-v2-1") or task_type != "inpaint"
                or body.get("processingMode", "inpaint") != "inpaint"):
            raise ValueError("Khôi phục vùng người cần Big-LaMa hoặc PowerPaint V2.1.")
        from services.ai.models.removal import protect_clothing
        custom = body.get("clothingProtectionMask")
        edited = decode_mask(custom, source.size) if custom else None
        mask, protected = protect_clothing(source, mask, protected, ROOT, edited)
        body = dict(body, removalEngine="locked", removalTarget="custom", garmentStructure=None,
                    autoRetry=False, semanticCheck=False, refineLamaEdges=False, structuralRefine=False,
                    compositeExpand=0, expand=0, forbiddenReplacement="", confirmedPrompts=None)
    local_removal = requested_mode == "background" and body.get("processingMode") != "outfit-description"
    surface = "default"
    if local_removal and task_type == "inpaint" and "removalSurface" in body:
        from services.ai.features.object_removal.structure import resolve_surface
        surface = resolve_surface(source, mask, body.get("removalSurface"))
    structure = body.get("garmentStructure")
    if isinstance(structure, dict) and surface != "default":
        structure = dict(structure, surface=surface)
    navy_insert = body.get("processingMode") == "outfit-description" and body.get("opaqueNavyInsert") is True
    if navy_insert:
        from services.ai.imaging.textile import textile_mask, apply_navy_textile
        mask = textile_mask(source, mask, protected)
    structure_plan = structure_preview = None
    if (isinstance(structure, dict) and structure.get("enabled") is True
            and task_type == "inpaint" and body.get("processingMode","inpaint") == "inpaint"):
        from services.ai.features.object_removal.structure import plan_structure, repair_structure
        mask, protected, structure_plan, structure_preview = plan_structure(
            source, mask, protected, structure, requested_mode, max(0,min(64,int(body.get("expand",10 if local_removal else 24)))))
    mask_cleanup_metrics = {"changedPixels": 0, "removedSpecks": 0, "filledPinholes": 0}
    if local_removal and body.get("cleanMask", True) is not False:
        mask, mask_cleanup_metrics = clean_object_removal_mask(mask, protected)
        if body.get('removeEdgeHalo') is True and mask.getbbox():
            x0, y0, x1, y1 = mask.getbbox()
            radius = max(1, min(2 if surface == "fine" else 32, round(min(x1-x0, y1-y0)*.012)))
            if radius:
                mask, _, _ = prepare_dual_inpaint_masks(mask, protected, radius, 0)
                mask_cleanup_metrics['haloRadius'] = radius
    expand = max(0, min(64, int(body.get("expand", 10 if local_removal else 24))))
    blur = max(0, min(32, int(body.get("blur", 6 if local_removal else 16))))
    composite_expand = 0 if navy_insert else body.get("compositeExpand")
    if composite_expand is None and requested_mode == "background" and body.get("processingMode") != "outfit-description":
        composite_expand = min(expand, blur, 2 if surface == "fine" else 64)
    generation_mask, composite_mask, dual_mask_metrics = prepare_dual_inpaint_masks(
        mask, protected, expand, composite_expand
    )
    if surface != "default":
        mask_cleanup_metrics["surface"] = surface
    if generation_mask.getbbox() is None:
        raise ValueError("Vùng bảo vệ đang che toàn bộ mask chỉnh sửa")
    requested_feather = body.get("edgeFeather")
    edge_feather = adaptive_object_removal_feather(mask, requested_feather if requested_feather is not None else blur) if local_removal else max(3, min(32, int(requested_feather if requested_feather is not None else max(6, blur))))

    max_side = max(512, min(1024, int(body.get("maxSide", 768))))
    scale = min(max_side / max(source.size), 1.0)
    width = max(64, round(source.width * scale / 64) * 64)
    height = max(64, round(source.height * scale / 64) * 64)
    model_image = source.resize((width, height), Image.Resampling.LANCZOS)
    model_mask = generation_mask.resize((width, height), Image.Resampling.NEAREST)

    removal_target = str(body.get("removalTarget") or "custom").lower()
    fill_mode = str(body.get("fillMode") or ("reconstruct_body" if removal_target in ("outfit", "shirt", "pants") else "background")).lower()
    forbidden_replacement = str(body.get("forbiddenReplacement") or "")
    seed = int(body.get("seed", 42))
    count = max(1, min(4, int(body.get("count", 1))))
    strength = max(0.2, min(1.0, float(body.get("strength", 0.65))))
    step_policy = effective_step_policy(
        int(body.get("steps", 20)), strength, int(body.get("minimumEffectiveSteps", 12)),
        body.get("allowFastPreview", False) is True,
    )
    steps = step_policy["adjustedSteps"]
    guidance = float(body.get("guidance", 4.5))
    requested_crop_padding = max(0, min(256, int(body.get("cropPadding", 96))))
    crop_padding = adaptive_inpaint_context_padding(model_mask, requested_crop_padding, body.get("contextRatio", 0.30))
    from services.ai.features.object_removal import workflow
    extended = local_removal and task_type == "inpaint" and body.get("processingMode","inpaint") == "inpaint"
    free_mb = None
    if extended and body.get("adaptiveMemory") is True and gpu_available:
        free_mb = int((torch.cuda.mem_get_info()[0] + torch.cuda.memory_reserved() - torch.cuda.memory_allocated()) / 1048576)
    routing_options = body if extended else {}
    if extended and model_state.active_loras and body.get("removalEngine") == "auto":
        routing_options = dict(body, hasAdapters=True)
    route = workflow.plan(source, mask, routing_options, free_mb)
    cpu = route["engine"] == "opencv"
    if cpu:
        gpu_available = False
        count = 1
        update_job(job_id, device="cpu", gpuMemoryMb=0)
    selected_model_id = "opencv-telea" if cpu else str(body.get("modelId") or "")
    selected_entry = {"name":"OpenCV · Telea", "id":selected_model_id} if cpu else inpaint_model_entry(selected_model_id or None)
    selected_model_path = INPAINT_MODEL if selected_entry is None else Path(str(selected_entry.get("path") or ""))
    if selected_entry is not None and not selected_model_path.is_absolute():
        selected_model_path = ROOT / selected_model_path
    selected_architecture = "opencv" if cpu else detect_inpaint_architecture(selected_model_path, selected_entry.get("architecture") if selected_entry else None)
    if not cpu and selected_architecture not in ("sd3", "sd35", "sdxl", "sd15", "sd2", "flux", "qwen-image-controlnet-inpaint", "lama", "powerpaint"):
        raise ValueError(f"Kiến trúc inpainting chưa được hỗ trợ: {selected_architecture}")
    if not cpu and model_state.inpaint_pipe is not None and (getattr(model_state.inpaint_pipe, "_atelier_model_path", None) != str(selected_model_path.resolve()) or getattr(model_state.inpaint_pipe, "_atelier_architecture", None) != selected_architecture):
        release_inpaint()
    model_was_loaded = not cpu and model_state.inpaint_pipe is not None
    def report_model_load(phase, message):
        update_job(job_id, stage=f"inpaint-model-{phase}", modelLoaded=model_was_loaded or phase == "ready", _event={"type":f"model.{phase}", "message":message})
    architecture = selected_architecture
    dedicated = architecture in ("lama", "powerpaint")
    if dedicated and not (extended or restore_person):
        raise ValueError("Chọn Phục hồi nền hoặc Khôi phục vùng người.")
    if architecture == "lama":
        count = 1
    profile = {"supportsNegativePrompt":False} if cpu else resolved_inpaint_profile(selected_entry, architecture)
    use_model_profile = body.get("useModelProfile", True) is not False
    settings = model_settings({} if cpu else body, profile if use_model_profile else {}, architecture)
    if dedicated:
        settings["strength"] = 1.0
    edge_prefill = None
    if architecture == "powerpaint" and body.get("refineLamaEdges") is True:
        from services.ai.models.removal import BigLama
        edge_prefill = BigLama(ROOT / inpaint_model_entry("big-lama")["path"])
        settings["refineLamaEdges"] = True
    settings["requestedResolution"] = settings["maxSide"]
    settings["maxSide"] = min(settings["maxSide"], route["resolutionCap"])
    settings["routing"] = route
    max_side, strength, guidance = settings["maxSide"], settings["strength"], settings["guidance"]
    step_policy = effective_step_policy(settings["steps"], strength, int(body.get("minimumEffectiveSteps", 12)), body.get("allowFastPreview", False) is True)
    steps = step_policy["adjustedSteps"]
    if architecture == "lama":
        steps = 1
        step_policy.update(requestedSteps=1, effectiveSteps=1, adjustedSteps=1,
                           minimumEffectiveSteps=1, autoAdjusted=False)
        settings["guidance"] = guidance = 0
    local_removal = fill_mode == "background" and body.get("processingMode") != "outfit-description"
    settings["requestedSteps"], settings["steps"] = settings["steps"], steps
    tiled = extended and body.get("tileRemoval") is True and not cpu
    if cpu:
        region_inputs = []
        width,height = source.size
        steps = 1
        settings.update(steps=0, maxSide=max(source.size), guidance=0, strength=0)
    elif local_removal or navy_insert:
        # Crop at original resolution for every model; FLUX has no padding_mask_crop.
        boxes = removal_regions(generation_mask, requested_crop_padding, float(body.get("contextRatio", 0.30)))
        layout = workflow.tiles(boxes, generation_mask, max_side, tiled)
        settings["tileCount"] = len(layout)
        region_inputs = [(box, *prepare_region(source, generation_mask, box, max_side)) for box, _ in layout]
        width, height = region_inputs[0][1].size
    else:
        scale = min(max_side / max(source.size), 1.0)
        width = max(64, round(source.width * scale / 64) * 64)
        height = max(64, round(source.height * scale / 64) * 64)
        model_image = source.resize((width, height), Image.Resampling.LANCZOS)
        model_mask = generation_mask.resize((width, height), Image.Resampling.NEAREST)
        crop_padding = adaptive_inpaint_context_padding(model_mask, requested_crop_padding, body.get("contextRatio", 0.30))
        region_inputs = [(None, model_image, model_mask, (width, height))]
    semantic_enabled = not cpu and body.get("processingMode") != "outfit-description" and body.get("semanticCheck", True) is True
    object_label = str(body.get("objectLabel") or "")[:640]
    semantic_started = time.perf_counter()
    semantic_before = semantic_inpaint_residual_check(source, mask, removal_target, fill_mode, object_label) if semantic_enabled else {"available": False, "reason": "disabled"}
    semantic_before_seconds = round(time.perf_counter() - semantic_started, 4)
    if cpu or architecture == "lama":
        resolved = dict(prompt="", negativePrompt="", generatedNegativePrompt="")
    elif restore_person:
        from services.ai.prompting.confirmation import resolve
        text, negative = resolve(submitted, restoration_step())
        resolved = dict(prompt=text, negativePrompt=negative, generatedNegativePrompt=negative)
    else:
        resolved = resolve_inpaint_prompts(body, architecture, profile)
    prompt, generated_negative = resolved["prompt"], resolved["generatedNegativePrompt"]
    prompt_trace_context.get()["resolvedSources"] = {"assembledPrompt": prompt, "generatedNegativePrompt": generated_negative, "profile": profile}
    negative = resolved["negativePrompt"]
    update_job(job_id, stage="inpaint-model-loading", model=selected_entry.get("name") if selected_entry else "Default", modelId=selected_model_id or None, modelLoaded=model_was_loaded, inpaintArchitecture=architecture, _event={"type":"model.loading", "message":"Model đã có trong bộ nhớ" if model_was_loaded else f"Bắt đầu nạp model {architecture.upper()}"})
    load_started = time.perf_counter()
    if not cpu:
        if dedicated:
            from services.ai.models.removal import BigLama, PowerPaint
            if not model_was_loaded:
                factory = BigLama if architecture == "lama" else PowerPaint
                model_state.inpaint_pipe = factory(selected_model_path)
            pipe = model_state.inpaint_pipe
            report_model_load("ready", "Đã chuẩn bị bộ xử lý xóa vật thể")
        else:
            pipe = load_inpaint_pipe(report_model_load, selected_model_path, architecture)
        pipe._atelier_model_path = str(selected_model_path.resolve())
        pipe._atelier_architecture = architecture
    settings["loadSeconds"] = round(time.perf_counter()-load_started, 3)
    update_job(job_id, currentVramMb=round(torch.cuda.memory_allocated() / (1024 * 1024), 1) if gpu_available else 0)
    from services.ai.runtime import metadata as records
    import hashlib
    results = []
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    run_id = f"inpaint_{Path(str(body.get('sampleId'))).stem}_{stamp}"
    run_dir = OUTPUTS / run_id
    # Reuse only a verified prefix. Later auto-retries depend on earlier scores.
    signature = hashlib.sha256(source.tobytes() + json.dumps(
        [job_id, source.size, prompt, negative, {k:v for k,v in settings.items() if k not in ("loadSeconds","routing")}, str(selected_model_path),
         {k:v for k,v in body.items() if k not in ('resume','_route','taskType')}],
        sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    checkpoint = request_file.with_name(request_file.name.replace('.request.json', '.checkpoint.json')) if request_file else None
    entries = []
    if body.get('resume') and checkpoint and records.exists(checkpoint):
        saved = records.read(checkpoint)
        folder = str(saved.get('folder', ''))
        candidate = (OUTPUTS / folder).resolve()
        if (saved.get('signature') == signature and candidate.parent == OUTPUTS.resolve()
                and folder.startswith('inpaint_') and candidate.is_dir()):
            run_dir, run_id = candidate, folder
            for index, entry in enumerate(saved['entries'][:count+2]):
                output = run_dir / f'result_seed_{seed+index}.png'
                try:
                    if hashlib.sha256(output.read_bytes()).hexdigest() != entry['digest']:
                        break
                    results.append({**entry['result'], 'file': str(output.relative_to(ROOT)), 'image': output_url(run_dir, output.name)})
                    entries.append(entry)
                except (OSError, ValueError, KeyError):
                    break
    run_dir.mkdir(parents=True, exist_ok=bool(body.get('resume')))
    recovered_steps = sum(e['steps'] for e in entries)
    update_job(job_id, results=[entry['summary'] for entry in entries], completedSteps=recovered_steps, resumedSteps=recovered_steps)
    shadow = seam = None
    allowed_mask = composite_mask
    if local_removal and body.get('removeContactShadow') is True:
        from services.ai.features.object_removal.service import contact_shadow, contact_seam
        shadow = contact_shadow(source,composite_mask,protected)
        if body.get('repairContactEdge') is True:
            seam = contact_seam(source,composite_mask,protected)
        if shadow is not None or seam is not None:
            allowed = np.array(composite_mask)
            for label, region in (('shadowPixels',shadow),('seamPixels',seam)):
                if region is not None:
                    allowed[region[0],region[1]] = 255
                    mask_cleanup_metrics[label] = len(region[0])
            allowed_mask = Image.fromarray(allowed)
            composite_mask.save(run_dir / 'object_mask.png')
    allowed_mask.save(run_dir / "editable_mask.png")
    mask.save(run_dir / "removal_mask.png")
    generation_mask.save(run_dir / "generation_mask.png")
    if protected is not None:
        protected.save(run_dir / "protected_mask.png")
    garment_removal = removal_target in ("outfit", "shirt", "pants")
    requested_retries = int(body.get("maxAutoRetries", profile.get("maximumRetries", 1)))
    max_auto_retries = max(0, min(2, requested_retries)) if body.get("processingMode") != "outfit-description" and body.get("autoRetry", True) is not False else 0
    if cpu or architecture == "lama":
        max_auto_retries = 0
    maximum_attempts = count + max_auto_retries
    attempted_variants = len(entries)
    completed_work = recovered_steps
    # The saved metadata needs these even when every variant was recovered and the loop does nothing.
    texture_amount = max(0.0, min(1.0, float(body.get("textureRecoveryAmount", 0.65))))
    texture_enabled = not navy_insert and body.get("textureRecovery", not local_removal or surface == "fabric") is not False
    structural_enabled = body.get("structuralRefine", local_removal) is True
    for index in range(attempted_variants, maximum_attempts):
        if index >= count and not any(item["removalCheck"].get("retryRecommended") for item in sorted(results, key=removal_rank)[:count]):
            break
        ensure_job_active(job_id)
        attempted_variants += 1
        run_seed = seed + index
        generator = torch.Generator(device="cpu").manual_seed(run_seed)
        retrying = index >= count
        pending = [item for item in sorted(results, key=removal_rank)[:count] if item["removalCheck"].get("retryRecommended")]
        prior = pending[-1] if retrying and pending else None
        retry_plan = retry_strategy(prior["removalCheck"]) if prior else {
            "id": "initial", "strengthDelta": 0.0, "maskDilate": 0,
            "contextMultiplier": 1.0, "promptSuffix": "",
        }
        if prior and extended:
            retry_plan = workflow.corrective_plan(prior["removalCheck"]) or retry_plan
            if body.get("adaptiveRetry") is False:
                retry_plan = dict(id="seed-only", strengthDelta=0, maskDilate=0, contextMultiplier=1, promptSuffix="")
        attempt_prompt = prompt + (prompt_text('inpaint.this_is_a_corrective_retry_make_the') if retrying and body.get("confirmedPrompts") is None else "")
        attempt_negative = negative
        if retrying and body.get("confirmedPrompts") is None and body.get("processingMode") not in ("outfit-description", "anatomy-inpaint") and fill_mode in ("background", "base_layer", "reconstruct_body"):
            attempt_negative = build_inpaint_negative_prompt(str(body.get("removalPreset") or removal_target).lower(), fill_mode, True, negative)
        if retrying and body.get("confirmedPrompts") is None and fill_mode in ("background", "base_layer", "reconstruct_body"):
            attempt_prompt = prompt + retry_plan["promptSuffix"]
        elif retrying and body.get("confirmedPrompts") is None and not bool(profile.get("supportsNegativePrompt", architecture != "flux")):
            attempt_prompt += prompt_template("correctiveExclusions", negative=attempt_negative)
        retry_increment = float(profile.get("retryStrengthIncrement", 0.08))
        adaptive_delta = float(retry_plan["strengthDelta"]) if retrying else 0.0
        attempt_strength = strength if body.get("confirmedPrompts") is not None else max(0.2, min(1.0, strength + (adaptive_delta if retrying else 0.0)))
        if dedicated:
            attempt_strength = 1.0
        if cpu:
            attempt_strength = 0
        attempt_mask = generation_mask
        if retrying and int(retry_plan["maskDilate"]) > 0:
            radius = max(1, min(16, int(retry_plan["maskDilate"])))
            kernel = radius * 2 + 1
            attempt_mask = generation_mask.filter(ImageFilter.MaxFilter(kernel))
            if protected is not None:
                pixels = np.asarray(attempt_mask).copy()
                pixels[np.asarray(protected) > 16] = 0
                attempt_mask = Image.fromarray(pixels)
        attempt_regions = region_inputs
        attempt_layout = layout if (local_removal or navy_insert) and not cpu else []
        if retrying and local_removal and retry_plan["id"] != "seed-only":
            retry_padding = max(32, min(256, round(requested_crop_padding * float(retry_plan["contextMultiplier"]))))
            retry_boxes = removal_regions(attempt_mask, retry_padding, float(body.get("contextRatio", 0.30)))
            attempt_layout = workflow.tiles(retry_boxes, attempt_mask, max_side, tiled)
            attempt_regions = [(box, *prepare_region(source, attempt_mask, box, max_side)) for box, _ in attempt_layout]
        elif retrying and not local_removal:
            attempt_regions = [(None, source.resize((width, height), Image.Resampling.LANCZOS),
                                attempt_mask.resize((width, height), Image.Resampling.NEAREST), (width, height))]
        region_steps = max(1, int(steps * attempt_strength))
        effective_steps = 1 if cpu else region_steps * len(attempt_regions)
        planned_work = completed_work + (maximum_attempts-index)*effective_steps
        update_job(job_id, stage="inpaint-generating", currentVariant=index + 1, totalVariants=maximum_attempts, currentStep=0, totalSteps=effective_steps, completedSteps=completed_work, totalWorkSteps=planned_work, seed=run_seed, autoRetry=retrying, _event={"type":"variant.started", "message":f"{'Tự thử lại' if retrying else 'Bắt đầu phương án'} {index + 1}/{maximum_attempts} · seed {run_seed}", "seed":run_seed})
        preview_interval = max(2, effective_steps // 6)
        preview_path = run_dir / f"preview_seed_{run_seed}.jpg"
        inference_started = time.perf_counter()
        def on_step_end(pipeline, step_index, timestep, callback_kwargs):
            ensure_job_active(job_id)
            completed_step = region_index * region_steps + min(region_steps, int(step_index) + 1)
            vram = round(torch.cuda.memory_allocated() / (1024 * 1024), 1) if gpu_available and (completed_step == 1 or completed_step == effective_steps or completed_step % 3 == 0) else None
            progress_change = {"currentVramMb":vram, "reservedVramMb":round(torch.cuda.memory_reserved()/1048576), "peakVramMb":round(torch.cuda.max_memory_allocated()/1048576)} if vram is not None else {}
            progress_change['secondsPerStep'] = round((time.perf_counter()-inference_started)/max(1,completed_step), 3)
            if body.get("livePreview", True) is not False and (completed_step == 1 or completed_step == effective_steps or completed_step % preview_interval == 0):
                if save_diffusion_preview(pipeline, callback_kwargs.get("latents"), preview_path, region_image.width, region_image.height):
                    progress_change["preview"] = {"file":str(preview_path.relative_to(ROOT)), "step":completed_step,
                                                  "variant":index + 1, "updatedAt":datetime.now(timezone.utc).isoformat()}
            update_job(job_id, stage="inpaint-generating", currentVariant=index + 1, totalVariants=maximum_attempts, currentStep=completed_step, totalSteps=effective_steps, completedSteps=completed_work + completed_step, totalWorkSteps=planned_work, seed=run_seed, regionIndex=region_index+1, regionCount=len(attempt_regions), **progress_change)
            return callback_kwargs
        generated = workflow.local_fill(source, mask) if cpu else source.copy()
        for region_index, (region_box, region_image, region_mask, unpadded_size) in enumerate(attempt_regions):
            ensure_job_active(job_id)
            call_kwargs = {
                "prompt": attempt_prompt, "image": region_image, "mask_image": region_mask, "height": region_image.height, "width": region_image.width,
                "strength": attempt_strength, "num_inference_steps": steps, "guidance_scale": guidance, "generator": generator,
                "callback_on_step_end": on_step_end, "callback_on_step_end_tensor_inputs": ["latents"],
            }
            if restore_person and architecture == "powerpaint":
                call_kwargs["restore_person"] = True
            if architecture == "qwen-image-controlnet-inpaint":
                call_kwargs = qwen_inpaint_kwargs(prompt=attempt_prompt, negative_prompt=attempt_negative,
                    control_image=region_image, control_mask=region_mask, height=region_image.height,
                    width=region_image.width, steps=steps, guidance=guidance,
                    control_scale=float(body.get("controlScale", 1.0)), generator=generator, callback=on_step_end)
            elif not bool(profile.get("supportsNegativePrompt", architecture != "flux")):
                call_kwargs["prompt_2"] = attempt_prompt
                if architecture == "flux" and fill_mode in ("base_layer", "reconstruct_body", "background"):
                    from services.ai.prompting.limits import split_flux_prompts
                    text_inputs, budget_info = split_flux_prompts(pipe, attempt_prompt)
                    call_kwargs.update(text_inputs)
                    prompt_trace_context.get()["resolvedSources"] = {**prompt_trace_context.get().get("resolvedSources", {}), **budget_info}
            else:
                call_kwargs.update({"negative_prompt": attempt_negative, "padding_mask_crop": None if local_removal else crop_padding or None})
            def infer(kwargs):
                if architecture == "lama":
                    return pipe(image=kwargs["image"], mask_image=kwargs["mask_image"]).images[0]
                if edge_prefill is not None:
                    from services.ai.models.removal import prepare_edge_pass
                    image, ring = prepare_edge_pass(edge_prefill, kwargs["image"], kwargs["mask_image"])
                    kwargs = dict(kwargs, image=image, mask_image=ring)
                with torch.inference_mode():
                    generated_patch = traced_pipeline_call(pipe, **kwargs).images[0]
                if edge_prefill is not None:
                    return Image.composite(generated_patch, image, ring)
                return generated_patch
            try:
                patch = infer(call_kwargs)
            except torch.cuda.OutOfMemoryError:
                if not (extended and body.get("adaptiveMemory") is True and region_box and max_side > 512):
                    raise
                patch = None
            if patch is None:
                # Leave the exception scope first to release temporary CUDA tensors.
                ensure_job_active(job_id)
                torch.cuda.empty_cache()
                smaller = 768 if max_side > 768 else 512
                region_image, region_mask, unpadded_size = prepare_region(source, attempt_mask, region_box, smaller)
                if architecture == "qwen-image-controlnet-inpaint":
                    call_kwargs.update(control_image=region_image, control_mask=region_mask)
                else:
                    call_kwargs.update(image=region_image, mask_image=region_mask)
                call_kwargs.update(width=region_image.width, height=region_image.height)
                settings.setdefault("memoryFallbacks", []).append(dict(seed=run_seed, region=region_index, resolution=smaller))
                patch = infer(call_kwargs)
            if region_box is not None:
                workflow.paste_tile(generated, restore_region(patch, region_box, unpadded_size), region_box, attempt_layout[region_index][1])
            else:
                generated = patch.resize(source.size, Image.Resampling.LANCZOS)
        completed_work += effective_steps
        inference_seconds = round(time.perf_counter() - inference_started, 4)
        update_job(job_id, stage="inpaint-blending", postprocessPhase="edge-blend", currentVariant=index + 1, totalVariants=maximum_attempts, currentStep=effective_steps, totalSteps=effective_steps, completedSteps=completed_work, totalWorkSteps=planned_work, seed=run_seed, _event={"type":"blend.started", "message":f"Đang ghép biên phương án {index + 1}"})
        generated = generated.resize(source.size, Image.Resampling.LANCZOS)
        if navy_insert:
            composited, edge_artifacts, edge_metrics = apply_navy_textile(source, generated, composite_mask)
        elif local_removal:
            from services.ai.features.object_removal.service import match_simple_background
            generated, background_match = match_simple_background(source, generated, composite_mask, protected)
            if (architecture == "qwen-image-controlnet-inpaint" or surface == "table") and not background_match["applied"]:
                from services.ai.features.object_removal.service import suppress_replacement
                generated, repair = suppress_replacement(source, generated, composite_mask, protected)
                if repair:
                    background_match = repair
            composited, edge_artifacts, edge_metrics = blend_removal(source, generated, mask, composite_mask, protected)
            edge_metrics['backgroundMatch'] = background_match
        else:
            fabric_edges = protected if (structure_plan and requested_mode == "reconstruct_body"
                                         and structure.get("contours", True)) else None
            composited, edge_artifacts, edge_metrics = adaptive_local_edge_blend(
                source, generated, composite_mask, edge_feather, protected_edges=fabric_edges)
        texture_baseline = composited.copy()
        update_job(job_id, stage="inpaint-texture-recovery", postprocessPhase="texture-recovery", _event={"type":"postprocess.texture.started", "message":f"Đang phục hồi chi tiết ảnh phương án {index + 1}"})
        composited, texture_core, texture_metrics = texture_preserving_core_recovery(
            composited, composite_mask, edge_feather, texture_amount if texture_enabled else 0.0
        )
        structural_baseline = composited.copy()
        if local_removal:
            if structural_enabled:
                update_job(job_id, stage="inpaint-structural-refine", postprocessPhase="structural-refine", _event={"type":"postprocess.structure.started", "message":f"Đang tinh chỉnh cấu trúc nền phương án {index + 1}"})
                composited, structural_mask, structural_metrics = refine_background_structure(
                    source, composited, composite_mask, edge_feather
                )
            else:
                structural_mask = Image.new("L", source.size)
                structural_metrics = {"detected": False, "applied": False, "reason": "disabled", "artifactPixels": 0}
        elif structural_enabled and supports_generative_structural_refine(architecture):
            update_job(job_id, stage="inpaint-structural-refine", postprocessPhase="structural-refine", _event={"type":"postprocess.structure.started", "message":f"Đang tinh chỉnh cấu trúc phương án {index + 1}"})
            composited, structural_mask, structural_metrics = generative_core_structural_refine(
                composited, composite_mask, run_seed, int(body.get("structuralSteps", 14)), edge_feather
            )
        else:
            update_job(job_id, stage="inpaint-structural-analysis", postprocessPhase="structural-analysis", _event={"type":"postprocess.structure.started", "message":f"Đang kiểm tra lỗi cấu trúc phương án {index + 1}"})
            structural_mask, structural_metrics = detect_core_structural_artifacts(composited, composite_mask, edge_feather)
            structural_metrics.update({"applied": False, "reason": "unsupported-generative-refine-for-qwen" if structural_enabled and architecture == "qwen-image-controlnet-inpaint" else "disabled"})
        if shadow is not None or seam is not None:
            corrected = np.array(composited)
            if shadow is not None:
                corrected[shadow[0],shadow[1]] = shadow[2]
            if seam is not None:
                yy,xx,target,alpha = seam
                corrected[yy,xx] = np.rint(corrected[yy,xx]*(1-alpha)+target*alpha).clip(0,255).astype('uint8')
            composited = Image.fromarray(corrected)
        structure_metrics = None
        if structure_plan:
            composited, structure_metrics = repair_structure(source, composited, composite_mask, structure_plan)
        if protected is not None:
            composited = Image.composite(source, composited, protected.point(lambda v: 255 if v > 16 else 0))
        if local_removal or restore_person:
            composited = Image.composite(composited, source, allowed_mask.point(lambda v: 255 if v else 0))
        source_array = np.asarray(source, dtype=np.int16)
        result_array = np.asarray(composited, dtype=np.int16)
        outside = np.asarray(allowed_mask, dtype=np.uint8) == 0
        outside_mae = float(np.abs(result_array - source_array)[outside].mean() / 255.0) if outside.any() else 0.0
        removal_check = inpaint_removal_check(source, composited, mask, removal_target)
        removal_check["structuralArtifact"] = structural_metrics
        if garment_removal and not local_removal and structural_metrics.get("detected"):
            removal_check["accepted"] = False
            removal_check["status"] = "residual-structure"
            removal_check["statusLabel"] = "Còn đường may, cúc hoặc cấu trúc giống trang phục"
            removal_check["retryRecommended"] = True
        if semantic_enabled:
            semantic_after_started = time.perf_counter()
            semantic_check = semantic_inpaint_residual_check(composited, mask, removal_target, fill_mode, object_label)
            semantic_after_seconds = round(time.perf_counter() - semantic_after_started, 4)
            removal_check = assess_removal(removal_check, semantic_before, semantic_check, outside_mae)
        else:
            semantic_after_seconds = 0.0
        if structure_metrics:
            removal_check["garmentStructure"] = structure_metrics
        removal_check["boundaryError"] = boundary_metric(source, composited, composite_mask)
        if outside_mae > 0 or (protected is not None and np.any(
                (np.asarray(protected) > 16) & np.any(result_array != source_array, axis=2))):
            raise RuntimeError("Ảnh vi phạm vùng bảo vệ. Không lưu phương án này.")
        if extended:
            quality = workflow.diagnostics(source, composited, composite_mask, removal_check, protected)
            removal_check["quality"] = quality
            if (body.get("adaptiveRetry") is True and removal_check.get("accepted")
                    and workflow.corrective_plan(removal_check) and quality["score"] < 75):
                removal_check["retryRecommended"] = True
        output_name = f"result_seed_{run_seed}.png"
        texture_baseline_name = f"texture_baseline_seed_{run_seed}.png"
        texture_baseline.save(run_dir / texture_baseline_name)
        structural_baseline_name = f"structural_baseline_seed_{run_seed}.png"
        structural_baseline.save(run_dir / structural_baseline_name)
        update_job(job_id, stage="inpaint-saving", postprocessPhase="saving-images", _event={"type":"postprocess.saving", "message":f"Đang lưu ảnh phương án {index + 1}"})
        composited.save(run_dir / output_name)
        edge_artifacts.save(run_dir / f"edge_artifacts_seed_{run_seed}.png")
        texture_core.save(run_dir / f"texture_core_seed_{run_seed}.png")
        structural_mask.save(run_dir / f"structural_artifacts_seed_{run_seed}.png")
        results.append({"seed": run_seed, "file": str((run_dir / output_name).relative_to(ROOT)), "image": output_url(run_dir, output_name), "outsideMaskMAE": outside_mae, "removalCheck": removal_check, "autoRetry": retrying, "retryPlan": retry_plan, "effectiveStrength": attempt_strength, "timings": {"inferenceSeconds": inference_seconds, "semanticBeforeSeconds": semantic_before_seconds, "semanticAfterSeconds": semantic_after_seconds}, "negativePromptApplied": bool(profile.get("supportsNegativePrompt", architecture != "flux")), "edgeBlend": edge_metrics, "textureRecovery": texture_metrics, "textureBaseline": str((run_dir / texture_baseline_name).relative_to(ROOT)), "structuralRefine": structural_metrics, "structuralBaseline": str((run_dir / structural_baseline_name).relative_to(ROOT))})
        summary = {"kind":"inpaint", "sampleId":str(body.get("sampleId")), "seed":run_seed, "file":str((run_dir / output_name).relative_to(ROOT)), "outsideMaskMAE":round(outside_mae,6), "removalCheck":removal_check, "edgePixels":int(edge_metrics.get("edgePixels",0) or 0)}
        if checkpoint:
            entries.append(dict(steps=effective_steps, summary=summary,
                                digest=hashlib.sha256((run_dir/output_name).read_bytes()).hexdigest(),
                                result={k:v for k,v in results[-1].items() if k != 'image'}))
            records.write(checkpoint, dict(signature=signature, folder=run_id, entries=entries))
        update_job(job_id, stage="inpaint-variant-complete", currentVariant=index + 1, totalVariants=maximum_attempts, _result=summary, _event={"type":"variant.completed", "message":f"Phương án {index + 1}/{maximum_attempts} đã hoàn tất · {removal_check['statusLabel']} · seed {run_seed}", "seed":run_seed})
    results.sort(key=removal_rank)
    results = results[:count]
    update_job(job_id, stage="inpaint-saving", postprocessPhase="saving-metadata", _event={"type":"saving.started", "message":"Đang lưu metadata và chuẩn bị màn hình so sánh"})
    lora_metadata = [] if cpu else [{key: value for key, value in item.items() if key != "path"} for item in model_state.active_loras if item.get("modelPath") == str(selected_model_path.resolve())]
    metadata = {
        "promptHistory": prompt_history(),
        "schemaVersion": 1, "runId": run_id, "routing":route, "settings":settings,
        "hasProtection":protected is not None, "removalVersion":36, "modelLoadSeconds":settings["loadSeconds"],
        "timings":[dict(seed=item["seed"], **item["timings"]) for item in results],
        "createdAt": datetime.now(timezone.utc).isoformat(),
        "source": str(body.get("sampleId")), "prompt": prompt,
        "processingMode": body.get("processingMode", "inpaint"),
        "anatomyTrace": body.get("anatomyTrace") if task_type == "anatomy-inpaint" else None,
        "removalTarget": removal_target, "fillMode": fill_mode, "forbiddenReplacement": forbidden_replacement,
        "negativePrompt": negative, "negativePromptApplied": bool(profile.get("supportsNegativePrompt", architecture != "flux")), "negativePromptStrategy": "direct" if bool(profile.get("supportsNegativePrompt", architecture != "flux")) else "merged-into-positive" if "Avoid these failure modes:" in prompt else "unused", "seed": seed, "count": count,
        "steps": 0 if cpu else steps, "requestedSteps": step_policy["requestedSteps"], "effectiveSteps": 0 if cpu else step_policy["effectiveSteps"],
        "minimumEffectiveSteps": step_policy["minimumEffectiveSteps"], "stepsAutoAdjusted": step_policy["autoAdjusted"],
        "strength": 0 if cpu else strength, "guidance": 0 if cpu else guidance,
        "expand": expand, "blur": blur, "edgeFeather": edge_feather,
        "requestedCropPadding": requested_crop_padding, "cropPadding": crop_padding,
        "dualMask": dual_mask_metrics, "maskCleanup": mask_cleanup_metrics, "contextRatio": float(body.get("contextRatio", 0.30)),
        "textureRecovery": texture_enabled, "textureRecoveryAmount": texture_amount,
        "structuralRefine": structural_enabled, "structuralSteps": int(body.get("structuralSteps", 14)),
        "model": "opencv" if cpu else str(selected_model_path), "modelId": selected_model_id or None, "modelName": selected_entry.get("name") if selected_entry else "Default", "inpaintArchitecture": architecture, "device": "cpu" if cpu else device,
        "modelProfile": profile, "useModelProfile": use_model_profile,
        "modelWidth": width, "modelHeight": height,
        "sourceWidth": source.width, "sourceHeight": source.height,
        "localRemoval": local_removal, "objectLabel": object_label,
        "removalConditioning": "local-prefill-v1" if local_removal else "original",
        "regions": [{"box": box, "modelSize": list(image.size), "unpaddedSize": list(size)} for box, image, _, size in region_inputs],
        "semanticBefore": semantic_before,
        "totalEffectiveSteps": completed_work,
        "loras": lora_metadata,
        "removalChecks": [{"seed": item["seed"], **item["removalCheck"]} for item in results],
        "backgroundMatches": [item.get('edgeBlend', {}).get('backgroundMatch') for item in results],
        "autoRetry": {"enabled": max_auto_retries > 0, "maximum": max_auto_retries, "attemptedVariants": attempted_variants,
                      "plans": [{"seed": item["seed"], **item.get("retryPlan", {})} for item in results]},
    }
    (run_dir / "metadata.json").write_text(json.dumps(metadata, ensure_ascii=False, indent=2), encoding="utf-8")
    if structure_preview:
        structure_preview.save(run_dir / "preview.png")
    passed_count = sum(1 for item in results if item["removalCheck"]["accepted"])
    # Keep the requested model even when no candidate passes validation.
    duration_seconds = round(time.perf_counter() - started_at, 3)
    peak_vram_mb = round(torch.cuda.max_memory_allocated() / (1024 * 1024), 1) if gpu_available else 0.0
    update_job(job_id, status="completed", stage="done", currentVariant=attempted_variants, totalVariants=attempted_variants, completedSteps=completed_work, totalWorkSteps=completed_work, durationSeconds=duration_seconds, peakVramMb=peak_vram_mb, directory=str(run_dir.relative_to(ROOT)), _event={"type":"job.completed", "message":f"Đã tạo {count} phương án; {passed_count}/{count} vượt kiểm tra nhận diện; cần xem lại chất lượng nền. {duration_seconds:.1f} giây"})
    return {"ok": True, "selectedSeed":results[0]["seed"], "structurePreview": output_url(run_dir, "preview.png") if structure_preview else None, "promptHistory": prompt_history(), "results": results, "width": source.width, "height": source.height, "device": "cpu" if cpu else device, "directory": str(run_dir.relative_to(ROOT)), "modelId": selected_model_id or None, "modelName": selected_entry.get("name") if selected_entry else "Default", "loras": lora_metadata, "stepPolicy": step_policy, "removalTarget": removal_target, "fillMode": fill_mode, "removalPassed": passed_count, "attemptedVariants": attempted_variants, "regionCount": len(region_inputs), "effectiveSettings": settings}


def adetailer_request(body: dict) -> dict:
    """Fill in the default face-repair text; the plan and the run use the same request."""
    return {**body, "prompt": body.get("prompt") or prompt_text('adetailer_refine.highly_detailed_natural_face_preserve_identity_realistic'),
            "negativePrompt": body.get("negativePrompt") or prompt_text('adetailer_refine.changed_identity_deformed_face_extra_eyes_blur')}


def adetailer_refine(body: dict) -> dict:
    detected = detect_regions({**body, "model": "adetailer", "padding": body.get("padding", 12)})
    if not detected["count"]:
        raise ValueError("ADetailer không tìm thấy khuôn mặt để tinh chỉnh")
    if "faceIndices" in body:
        selected = set(int(index) for index in body["faceIndices"])
        faces = [item for item in detected["detections"] if item["index"] in selected]
        if not faces:
            raise ValueError("Hãy chọn ít nhất một khuôn mặt")
        combined = np.zeros((detected["height"], detected["width"]), dtype=np.uint8)
        for face in faces:
            combined = np.maximum(combined, np.asarray(decode_image(face["mask"]).convert("L")))
        detected["mask"] = encode_image(Image.fromarray(combined, mode="L"))
        detected["count"] = len(faces)
    request = {**adetailer_request(body), "editableMask": detected["mask"], "strength": body.get("strength", 0.35), "count": body.get("count", 1), "expand": 0, "blur": body.get("blur", 4)}
    result = inpaint(request)
    result["detector"] = {key: value for key, value in detected.items() if key != "mask"}
    return result
