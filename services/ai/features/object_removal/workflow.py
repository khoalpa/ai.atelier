"""Bounded, offline routing, context tiles and diagnostic quality checks."""
import cv2
import numpy as np
from PIL import Image


def plan(source, mask, options, free_mb=None):
    mode = options.get("removalEngine", "locked")
    if mode not in ("locked", "auto", "local"):
        raise ValueError("Chế độ phục hồi không hợp lệ")
    selected = np.asarray(mask) > 16
    if not selected.any():
        raise ValueError("Vùng xóa trống")
    size = int(selected.sum())
    simple = False
    if mode == "auto" and size <= min(32000, selected.size * .025):
        binary = selected.astype("uint8")
        ring = (cv2.dilate(binary, np.ones((11,11), "uint8")) > 0) & ~selected
        context = np.asarray(source)[ring]
        simple = (len(context) >= 32 and context.std(axis=0).max() < 14
                  and cv2.distanceTransform(binary, cv2.DIST_L2, 3).max() <= 12)
    explicit = bool(str(options.get("prompt") or "").strip() or options.get("hasAdapters")
                    or options.get("promptEdited") or str(options.get("negativePrompt") or "").strip()
                    or int(options.get("count", 1)) != 1)
    local = mode == "local" or (simple and not explicit)
    if local and selected.all():
        raise ValueError("Cần giữ lại điểm ảnh xung quanh để lấp cục bộ.")
    reason = ("manual" if mode == "locked" else "local" if mode == "local" else
              "instructions" if explicit else "smooth-small" if local else "complex")
    cap = 1024
    if options.get("adaptiveMemory") is True and free_mb is not None:
        cap = 512 if free_mb < 3072 else 768 if free_mb < 6144 else 1024
    return dict(engine="opencv" if local else "model", reason=reason, mode=mode,
                selectedPixels=size, freeMemoryMB=free_mb, resolutionCap=cap)


def local_fill(source, mask):
    """Inpaint the selected pixels at native resolution, without another model."""
    box = mask.getbbox()
    if not box:
        raise ValueError("Vùng xóa trống")
    l,t,r,b = box
    roi = max(l-16,0), max(t-16,0), min(r+16,source.width), min(b+16,source.height)
    pixels = np.asarray(source.crop(roi))
    active = (np.asarray(mask.crop(roi)) > 16).astype("uint8")
    if active.all():
        raise ValueError("Không còn điểm ảnh làm mẫu.")
    out = source.copy()
    out.paste(Image.fromarray(cv2.inpaint(pixels, active, 3, cv2.INPAINT_TELEA)), roi[:2])
    return out


def tiles(boxes, mask, side, enabled):
    """Each core has independent context. Cap the number of GPU calls per variant."""
    if not enabled:
        return [(box, box) for box in boxes]
    context = max(64, side//8)
    step = side - 2*context
    result = []
    for l,t,r,b in boxes:
        if max(r-l,b-t) <= side:
            result.append(((l,t,r,b), (l,t,r,b)))
            continue
        for y in range(t,b,step):
            for x in range(l,r,step):
                core = x,y,min(r,x+step),min(b,y+step)
                if not mask.crop(core).getbbox():
                    continue
                crop = max(l,x-context),max(t,y-context),min(r,core[2]+context),min(b,core[3]+context)
                # A solid hole has no texture reference. Keep the full object together.
                if mask.crop(crop).getextrema()[0] > 16 or len(result) >= 15:
                    return [(box, box) for box in boxes]
                result.append((crop, core))
    return result if len(result) <= 16 else [(box, box) for box in boxes]


def paste_tile(target, patch, crop, core):
    if crop == core:
        target.paste(patch, crop[:2])
        return
    l,t,r,b = core
    target.paste(patch.crop((l-crop[0], t-crop[1], r-crop[0], b-crop[1])), (l,t))


def diagnostics(source, result, mask, check, protected=None):
    """Local proxies only. Missing evidence is not a positive measurement."""
    l,t,r,b = mask.getbbox()
    box = max(l-12,0),max(t-12,0),min(r+12,source.width),min(b+12,source.height)
    m = (np.asarray(mask.crop(box)) > 16).astype("uint8")
    inner = m.astype(bool)
    band = (cv2.dilate(m, np.ones((13,13),"uint8")) > 0) & ~inner
    if protected is not None:
        band &= np.asarray(protected.crop(box)) <= 16
    src = np.asarray(source.crop(box))
    dst = np.asarray(result.crop(box))
    gray = cv2.cvtColor(dst, cv2.COLOR_RGB2GRAY)
    gradient = np.abs(cv2.Laplacian(gray, cv2.CV_32F))
    def score(loss):
        return round(float(np.clip(100-loss,0,100)),1)
    parts = {}
    if check.get("status") == "detector-passed":
        parts["object"] = 100
    elif check.get("status") in ("unchanged","residual"):
        parts["object"] = 0
    if check.get("boundaryError") is not None:
        parts["edge"] = score(500*check["boundaryError"])
    error = (check.get("garmentStructure") or {}).get("error")
    if error is not None:
        parts["structure"] = score(2*error)
    if band.sum() >= 24:
        context = dst[band].astype("float32")
        target = dst[inner].astype("float32")
        delta = np.abs(target.mean(0)-context.mean(0)).mean()
        parts["color"] = score(1.35*delta)
        texture = float(gradient[inner].mean())
        ref = float(gradient[band].mean())
        parts["texture"] = score(100*abs(texture-ref)/(texture+ref+12))
        # Fraction of extreme colors relative to the nearby background.
        limit = np.maximum(context.std(0)*3, 38)
        parts["context"] = score(100*(np.abs(target-context.mean(0))>limit).any(axis=1).mean())
        # Only use a dark fringe estimate on sufficiently flat, bright material.
        if context.std(0).max()<12 and context.mean()>90:
            parts["shadow"] = score(100*(target.mean(1)<context.mean()-30).mean())
    weights = dict(object=30, context=20, structure=15, edge=10, color=10, texture=10, shadow=5)
    available = sum(weights[k] for k in parts)
    total = round(sum(v*weights[k] for k,v in parts.items())/available,1) if available else None
    flags = [k for k,v in parts.items() if v<45]
    issue = None
    if flags:
        # Pick one small review area, never silently add it to the edit mask.
        diff = cv2.absdiff(src,dst).mean(axis=2)
        suspicion = np.where(inner, 255-diff if "object" in flags else gradient, -1)
        y,x = np.unravel_index(suspicion.argmax(), suspicion.shape)
        x,y = int(x+box[0]),int(y+box[1])
        issue = [max(l,x-48),max(t,y-48),min(r,x+49),min(b,y+49)]
    matches = (check.get("semantic") or {}).get("matches") or []
    if matches and check.get("status") == "residual":
        detected = max(matches, key=lambda match: match.get("confidence",0)).get("box")
        if detected:
            issue = [max(l,detected[0]),max(t,detected[1]),min(r,detected[2]),min(b,detected[3])]
    return dict(score=total, evidenceWeight=available, metrics=parts, flags=flags, reviewBox=issue)


def corrective_plan(check):
    flags = (check.get("quality") or {}).get("flags", [])
    if check.get("status") in ("unchanged","residual","preservation-failed","invalid-mask"):
        return None
    for key, context, expand in (("structure",1.6,0),("edge",1.3,3),("shadow",1.4,0),
                                 ("color",1.5,0),("texture",.8,0),("context",1.35,0)):
        if key in flags:
            return dict(id="repair-"+key, strengthDelta=0, maskDilate=expand,
                        contextMultiplier=context, promptSuffix="")
    return None
