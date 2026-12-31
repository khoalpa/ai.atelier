from services.ai.prompting.catalog import prompt_text, prompt_template, catalog_value, CatalogMap, read_catalog
"""Local object-removal geometry and conservative quality checks; no model loading."""
import math

import cv2
import numpy as np
from PIL import Image


def model_settings(body, profile, architecture):
    """Explicit values win over defaults, including deliberately low strength."""
    limits = {"guidance": (1.0, 50.0 if architecture == "flux" else 12.0),
              "strength": (0.2, 1.0), "steps": (4, 60), "maxSide": (512, 1024)}
    baseline = catalog_value('runtimePresets', 'objectRemovalDefaults')
    defaults = dict(guidance=profile.get("guidance", baseline["guidance"]["flux" if architecture == "flux" else "standard"]),
                    strength=profile.get("strength", baseline["strength"]), steps=profile.get("steps", baseline["steps"]),
                    maxSide=profile.get("nativeResolution", baseline["maxSide"]))
    values = {}
    for key, (low, high) in limits.items():
        value = float(body.get(key, defaults[key]))
        if not math.isfinite(value) or not low <= value <= high:
            raise ValueError(f"{key} phải nằm trong khoảng {low:g}–{high:g}")
        values[key] = int(value) if key in ("steps", "maxSide") else value
    return values


def removal_regions(mask, padding=96, context_ratio=0.30, max_regions=8):
    """Group overlapping context crops at source resolution, before any resize."""
    binary = (np.asarray(mask.convert("L")) > 16).astype(np.uint8)
    count, _, stats, _ = cv2.connectedComponentsWithStats(binary, 8)
    boxes = []
    for x, y, width, height, area in stats[1:]:
        if not area:
            continue
        pad = max(int(padding), round(max(width, height) * context_ratio), 32)
        boxes.append((max(0, int(x)-pad), max(0, int(y)-pad),
                      min(mask.width, int(x+width)+pad), min(mask.height, int(y+height)+pad)))
    merged = []
    for box in boxes:
        # Revisit the list: merging two boxes may connect a third context crop.
        again = True
        while again:
            again = False
            for other in merged[:]:
                if box[0] <= other[2] and other[0] <= box[2] and box[1] <= other[3] and other[1] <= box[3]:
                    box = (min(box[0], other[0]), min(box[1], other[1]),
                           max(box[2], other[2]), max(box[3], other[3]))
                    merged.remove(other)
                    again = True
        merged.append(box)
    if len(merged) > max_regions:
        # Bound work without dropping any selected pixels.
        return [(min(b[0] for b in merged), min(b[1] for b in merged),
                 max(b[2] for b in merged), max(b[3] for b in merged))]
    return sorted(merged, key=lambda b: (b[1], b[0]))


def prepare_region(source, mask, box, max_side, erase_conditioning=True):
    crop, selected = source.crop(box), mask.crop(box)
    scale = max_side / max(crop.size)
    size = (max(1, round(crop.width*scale)), max(1, round(crop.height*scale)))
    rgb = np.asarray(crop.resize(size, Image.Resampling.LANCZOS))
    # Max-pooling through BOX keeps thin selections alive when downsampling.
    mode = Image.Resampling.BOX if scale < 1 else Image.Resampling.NEAREST
    binary = np.asarray(selected.resize(size, mode)) > 0
    if erase_conditioning and binary.any():
        # Low-strength img2img starts from image latents. Remove the original
        # object's color/shape there too, rather than asking noise to erase it.
        rgb = cv2.inpaint(rgb, binary.astype(np.uint8)*255, 3, cv2.INPAINT_TELEA) if not binary.all() else np.full_like(rgb, 127)
    pad_x, pad_y = (-size[0]) % 64, (-size[1]) % 64
    image = Image.fromarray(np.pad(rgb, ((0, pad_y), (0, pad_x), (0, 0)), mode="edge"))
    model_mask = Image.fromarray(np.pad(binary.astype(np.uint8)*255, ((0, pad_y), (0, pad_x))))
    return image, model_mask, size


def fill_latent_cells(mask, cell=16):
    """Grow a prepared mask to whole cells for Qwen ControlNet Inpainting.

    Qwen blacks out masked pixels, then samples the mask once per latent cell.
    A thin or perforated mask is otherwise skipped or left partly black.
    """
    array = np.asarray(mask.convert('L'))
    cells = array.reshape(array.shape[0]//cell, cell, array.shape[1]//cell, cell).max(axis=(1, 3))
    return Image.fromarray(np.kron(cells, np.ones((cell, cell), np.uint8)))


def restore_region(generated, box, unpadded_size):
    return generated.crop((0, 0, *unpadded_size)).resize(
        (box[2]-box[0], box[3]-box[1]), Image.Resampling.LANCZOS)


def blend_removal(source, generated, removal_mask, composite_mask, protected=None):
    """Never reintroduce source pixels inside the object; feather only outside it."""
    core = (np.asarray(removal_mask.convert("L")) > 16).astype(np.uint8)
    allowed = (np.asarray(composite_mask.convert("L")) > 16).astype(np.uint8)
    if protected is not None:
        locked = np.asarray(protected.convert("L")) > 16
        core[locked] = 0
        allowed[locked] = 0
    core &= allowed
    to_core = cv2.distanceTransform(1-core, cv2.DIST_L2, 5)
    # Explicit zero padding also defines the edge when a mask touches the image border.
    to_edge = cv2.distanceTransform(np.pad(allowed, 1), cv2.DIST_L2, 5)[1:-1, 1:-1]
    alpha = to_edge / np.maximum(to_edge + to_core, 1e-6)
    alpha = alpha*alpha*(3-2*alpha)*allowed
    alpha[core > 0] = 1.0
    before = np.asarray(source.convert("RGB"))
    after = np.asarray(generated.convert("RGB"))
    output = np.rint(after*alpha[..., None] + before*(1-alpha[..., None])).clip(0, 255).astype(np.uint8)
    output[allowed == 0] = before[allowed == 0]
    return Image.fromarray(output), Image.new("L", source.size), {
        "enabled": True, "method": "replace-core-feather-outward-v1",
        "corePixels": int(core.sum()), "bandPixels": int((allowed-core).sum()),
        "artifactPixels": 0, "artifactRatio": 0.0, "boundaryColorMatch": False,
    }


def _support_edge(src, x, bottom, w, span, protected):
    """Find a shared, high-contrast support edge near the bottom of a mask."""
    margin = min(max(24, w//6), bottom, src.shape[0]-bottom)
    if margin < 24:
        return None
    if protected is not None and protected.crop((x-span,bottom-margin,x+w+span,bottom+margin)).getbbox():
        return None
    points = []
    for lo, hi in ((x-span, x-span//8), (x+w+span//8, x+w+span)):
        band = src[bottom-margin:bottom+margin,lo:hi]
        gray = cv2.cvtColor(band, cv2.COLOR_RGB2GRAY).astype('float32')
        gray = cv2.blur(gray,(9,5))
        step = max(2, margin//48)
        contrast = gray[2*step:] - gray[:-2*step]
        col = np.arange(hi-lo)
        peak = np.abs(contrast).argmax(0)
        jump = contrast[peak,col]
        if abs(np.median(jump)) < 36:
            return None
        # Find the leading edge, not a stronger pattern on the surface below it.
        signed = contrast*np.sign(np.median(jump))
        hits = signed > abs(np.median(jump))*.65
        if hits.any(0).mean() < .8:
            return None
        first = hits.argmax(0)
        window = np.minimum(first[None,:]+np.arange(2*step)[:,None],len(signed)-1)
        peak = window[signed[window,col].argmax(0),col]
        jump = contrast[peak,col]
        points.append((col+lo, peak+step+bottom-margin, jump))
    if np.median(points[0][2])*np.median(points[1][2]) <= 0:
        return None
    xs, ys = (np.concatenate([p[i] for p in points]) for i in (0,1))
    vx, vy, px, py = cv2.fitLine(np.column_stack((xs,ys)).astype('float32'),
                                cv2.DIST_HUBER,0,.01,.01).ravel()
    if abs(vx) < .94:
        return None
    slope = float(vy/vx)
    intercept = float(py-slope*px)
    for cols, rows, _ in points:
        if np.median(np.abs(rows-(cols*slope+intercept))) > max(3, margin*.025):
            return None
    return slope, margin, intercept


def contact_seam(source, editable, protected=None):
    """Interpolate an aligned support edge across the footprint of the selection."""
    mask = np.asarray(editable.convert('L')) > 16
    x,y,w,h = cv2.boundingRect(mask.astype('uint8'))
    span = min(x,source.width-x-w,w//3)
    if span < 48 or h < 96 or cv2.connectedComponents(mask.astype('uint8'))[0]!=2:
        return None
    src = np.asarray(source)
    edge = _support_edge(src,x,y+h,w,span,protected)
    if not edge:
        return None
    slope,margin,intercept = edge
    radius = min(48,margin//5)
    if radius<8:
        return None
    cols = np.arange(x,x+w)
    offsets = np.arange(-radius,radius+1)[:,None]
    rows = np.rint(slope*cols+intercept).astype(int)+offsets
    if rows.min()<0 or rows.max()>=source.height:
        return None
    contact = np.flatnonzero(mask[rows,cols].any(0))
    if len(contact)<w//8:
        return None
    lo,hi = contact[0],contact[-1]+1
    pad = min(lo,w-hi,span//2)
    if pad<radius*2 or len(contact)<.85*(hi-lo):
        return None
    if protected is not None and np.any(np.asarray(protected)[rows,cols]>0):
        return None
    # Median profiles are for validation only. Averaging the two edge textures
    # removes the fabric weave and spreads the step across multiple rows.
    profiles = []
    donors = []
    for sl in (slice(lo-pad,lo-radius),slice(hi+radius,hi+pad)):
        samples = src[rows[:,sl],cols[sl]].astype('float32')
        profile = np.median(samples,axis=1)
        gray = profile.mean(1)
        delta = gray[-radius//3:].mean()-gray[:radius//3].mean()
        if delta<45:
            return None
        mid = gray[:radius//3].mean()+delta/2
        crossing = np.argmax(gray>mid)
        if abs(crossing-radius)>radius*.5:
            return None
        profiles.append(profile)
        # Estimate a local subpixel crossing, ignoring isolated stitches.
        smooth = cv2.GaussianBlur(samples.mean(2),(0,0),sigmaX=max(2,radius/5),sigmaY=1)
        peak = np.argmax(smooth>mid,axis=0).clip(1,len(profile)-1)
        ix = np.arange(len(peak))
        low = smooth[peak-1,ix]
        fraction = np.clip((mid-low)/np.maximum(smooth[peak,ix]-low,1),0,1)
        edge_y = rows[peak-1,cols[sl]-x]+fraction
        residual = edge_y-(slope*cols[sl]+intercept)
        if np.percentile(np.abs(residual),95)>radius*.55:
            return None
        donors.append((cols[sl],residual))
    if np.median(np.abs(profiles[0]-profiles[1]))>24:
        return None
    band = slice(lo-radius,hi+radius)
    xx = cols[band]
    yy = rows[:,band]
    center = np.linspace(np.median(donors[0][1]),np.median(donors[1][1]),len(xx))
    target = np.zeros((*yy.shape,3),np.float32)
    # Quilt contiguous strips from the nearest flank. Only crossfade the
    # overlap. A fixed stride through the donors keeps results reproducible.
    width = len(donors[0][0])
    block = min(width, max(16,3*radius))
    overlap = max(2,block//6)
    for k,start in enumerate(range(0,len(xx),block-overlap)):
        stop = min(len(xx),start+block)
        seg = slice(start,stop)
        donor,shift = donors[int((start+stop)>len(xx))]
        begin = k*61%(width-block+1)
        pick = slice(begin,begin+stop-start)
        dx = donor[pick]
        dy = yy[:,seg]+slope*(dx-xx[seg])+shift[pick]-center[seg]
        # Do not borrow from another selection, protected area or image border.
        if dy.min()<2 or dy.max()>=source.height-2:
            return None
        top = int(np.floor(dy.min()))-1
        bottom = int(np.ceil(dy.max()))+2
        if mask[top:bottom,dx].any() or (protected is not None and np.asarray(protected)[top:bottom,dx].any()):
            return None
        patch = cv2.remap(src,np.broadcast_to(dx,dy.shape).astype('float32'),
                          dy.astype('float32'),cv2.INTER_CUBIC).astype('float32')
        # Compensate for resampling only on the new strip. Bound the residual
        # to avoid sharpening a high-contrast edge into a second bright line.
        detail = patch-cv2.GaussianBlur(patch,(7,7),1.6)
        along = np.abs(cv2.Sobel(patch,cv2.CV_32F,1,0))
        gain = np.minimum(1,cv2.blur(along,(5,3))/22)
        patch = np.clip(patch+np.clip(.36*detail*gain,-12,12),0,255)
        blend = np.ones(stop-start,np.float32)
        if k:
            blend[:overlap] = np.linspace(0,1,min(overlap,stop-start))
        target[:,seg] += (patch-target[:,seg])*blend[None,:,None]
        if stop==len(xx):
            break
    # Feather the four sides of the strip, keeping the edge itself continuous.
    fade = np.minimum(np.arange(len(xx)),np.arange(len(xx))[::-1])
    alpha = np.clip(fade/radius,0,1)*np.clip((radius-np.abs(offsets))/(radius*.6),0,1)
    alpha = alpha*alpha*(3-2*alpha)
    active = alpha>0
    return yy[active],xx[np.nonzero(active)[1]],target[active],alpha[active,None]


def contact_shadow(source, editable, protected=None):
    """Estimate lost illumination on a continuous, light support surface."""
    mask = np.asarray(editable.convert('L')) > 16
    x,y,w,h = cv2.boundingRect(mask.astype('uint8'))
    span = min(x,source.width-x-w,w//3)
    if span < 48 or h < 96 or cv2.connectedComponents(mask.astype('uint8'))[0] != 2:
        return None
    src = np.asarray(source)
    edge = _support_edge(src,x,y+h,w,span,protected)
    if not edge:
        return None
    slope, margin, intercept = edge
    if abs(intercept+slope*(x+w/2)-(y+h)) > margin*.45:
        return None
    # Rectify the support surface. Compare only points at equal distance
    # below its edge and never use the object as a reference.
    pad = span//2
    cols = np.arange(x-pad,x+w+pad)
    depth = min(256,margin*2//3)
    rows = np.rint(intercept+slope*cols).astype(int)+np.arange(depth)[:,None]
    if rows.min()<0 or rows.max()>=source.height:
        return None
    if protected is not None and np.any(np.asarray(protected)[rows,cols]>0):
        return None
    pixels = src[rows,cols].astype('float32')
    excluded = mask[rows,cols]
    # Require a bright surface with similar lighting on both sides.
    band = slice(depth//8,depth//2)
    left = np.median(pixels[band,:pad],axis=(0,1))
    right = np.median(pixels[band,-pad:],axis=(0,1))
    if min(left.mean(),right.mean()) < 90 or np.max(np.abs(left-right))>30:
        return None
    target = np.linspace(left,right,len(cols),dtype='float32')[None,:,:]
    kernel = (max(7,w//25),max(3,depth//10))
    valid = (~excluded).astype('float32')
    coverage = cv2.blur(valid,kernel)
    local = cv2.blur(pixels*valid[...,None],kernel)/np.maximum(coverage[...,None],.01)
    loss = target-local
    strength = loss.mean(2)
    dark = (strength>30) & (coverage>.4) & (loss.min(2)>0)
    # Detect on the interior of the surface, away from its edges and trim.
    dark[:depth//10] = False
    dark[int(depth*.63):] = False
    count, labels, stats, _ = cv2.connectedComponentsWithStats(dark.astype('uint8'))
    keep = np.zeros(count,bool)
    for i,(a,b,width,height,area) in enumerate(stats[1:],1):
        if (b<depth*.3 and a>=pad//2 and a+width<=len(cols)-pad//2 and
                width>w*.12 and height>depth*.15 and area>w*depth*.025 and
                np.percentile(strength[labels==i],80)>32):
            keep[i]=True
    if not keep.any():
        return None
    reach = cv2.dilate(keep[labels].astype('uint8'),np.ones((depth//4,w//14),np.uint8))
    alpha = cv2.blur(reach.astype('float32'),kernel)
    alpha *= np.clip((strength-5)/16,0,1)*np.clip((coverage-.25)/.3,0,1)
    alpha *= np.clip(np.arange(depth)[:,None]/max(2,depth*.05),0,1)
    alpha *= np.clip((depth-1-np.arange(depth)[:,None])/(depth*.32),0,1)
    alpha[excluded]=0
    # Match low-frequency illumination only, retaining the fabric weave.
    delta = np.clip(loss,0,115)*alpha[...,None]
    active = delta.max(2) >= .5
    if not active.any():
        return None
    yy,xx = rows[active],cols[np.nonzero(active)[1]]
    corrected = np.rint(pixels[active]+delta[active]).clip(0,255).astype('uint8')
    return yy,xx,corrected


def suppress_replacement(source, generated, editable, protected=None):
    """Reject a high-contrast replacement only against consistent side samples."""
    mask = np.asarray(editable.convert('L')) > 16
    x, y, w, h = cv2.boundingRect(mask.astype('uint8'))
    span = min(x, source.width-x-w, w//3)
    if span < 48 or h < 96 or mask.sum() < .55*w*h:
        return generated, None
    if cv2.connectedComponents(mask.astype('uint8'))[0] != 2:
        return generated, None
    if protected is not None and protected.crop((x-span,y,x+w+span,y+h)).getbbox():
        return generated, None
    src = np.asarray(source)
    left = src[y:y+h, x-span:x-span//8].astype('float32')
    right = src[y:y+h, x+w+span//8:x+w+span].astype('float32')
    a, b = left.mean(1), right.mean(1)
    edge = _support_edge(src, x, y+h, w, span, protected)
    # The sloping surface itself is not a uniform background. Validate the
    # shared background above it, keeping at least three quarters of the rows.
    rows_to_check = h-min(h//4,edge[1]) if edge else h
    # Require agreement across the hole and on held-out halves of both strips.
    for strip in (left[:rows_to_check], right[:rows_to_check]):
        mid = strip.shape[1]//2
        error = np.abs(strip[:, :mid].mean(1)-strip[:, mid:].mean(1))
        if np.percentile(error, 95) > 15 or np.percentile(strip.std(1), 95) > 13:
            return generated, None
    if np.percentile(np.abs(a[:rows_to_check]-b[:rows_to_check]), 95) > 22:
        return generated, None
    out = np.asarray(generated).copy()
    roi = out[y:y+h, x:x+w]
    active = mask[y:y+h, x:x+w]
    mismatch = np.abs(roi[::8,::8] - ((a+b)*.5)[::8,None]).max(2)
    errors = mismatch[active[::8,::8]]
    if not errors.size or (errors > 32).mean() < .08:
        return generated, None
    # Mirror background texture in bounded strips. Keep fine generated detail
    # only where it agrees with the background, never copy the selected source.
    pos = np.arange(w)
    period = left.shape[1]
    idx = np.minimum(pos % (2*period), 2*period-1-pos % (2*period))
    t = ((pos.astype('float32')+.5)/w)[None,:,None]
    if edge:
        slope, margin, _ = edge
        donor_x = (x-span+idx[::-1], x+w+span//8+idx)
    for start in range(0,h,64):
        sl = slice(start,start+64)
        fill = left[sl,idx[::-1]]*(1-t) + right[sl,idx]*t
        if edge and start+64 > h-margin:
            rows = np.arange(start,min(h,start+64))[:,None]+y
            # Sample at the same signed distance from the fitted line. Blend
            # back to unshifted texture away from the support surface.
            def sample(cols):
                donor_y = np.rint(rows + slope*(cols-x-pos)).astype(int)
                return src[donor_y.clip(y+h-margin,y+h+margin-1),cols]
            aligned = sample(donor_x[0])*(1-t)+sample(donor_x[1])*t
            weight = np.clip((rows-y-h+margin)*3/margin,0,1)[...,None]
            fill = fill*(1-weight)+aligned*weight
        delta = roi[sl].astype('float32')-fill
        fill += .15*delta*np.exp(-np.square(delta/16))
        roi[sl][active[sl]] = np.rint(fill[active[sl]]).clip(0,255).astype('uint8')
    return Image.fromarray(out), dict(method='side-texture', applied=True,
                                      supportSlope=edge[0] if edge else None,
                                      mismatchFraction=float((errors > 32).mean()))


def match_simple_background(source, generated, editable, protected=None):
    """Continue only locally predictable colour/parallel texture across a hole.

    Fit from unselected source context, validate on a separate surrounding ring,
    and abstain on texture, borders, protected holes or insufficient context.
    No clean/reference image is used and no pixels outside editable are changed.
    """
    rgb = np.asarray(source.convert('RGB'), dtype=np.float32)
    output = np.asarray(generated.convert('RGB')).copy()
    allowed = np.asarray(editable.convert('L')) > 16
    locked = np.asarray(protected.convert('L')) > 0 if protected is not None else np.zeros(allowed.shape, bool)
    count, labels, stats, _ = cv2.connectedComponentsWithStats(allowed.astype(np.uint8), 8)
    repairs = []
    for label, (x, y, w, h, area) in enumerate(stats[1:], 1):
        x, y, w, h = map(int, (x, y, w, h))
        pad = 12
        if (area < 16 or area > allowed.size * .25 or area < w*h*.5 or
                x < pad or y < pad or x+w+pad > source.width or y+h+pad > source.height):
            continue
        box = (slice(y-pad, y+h+pad), slice(x-pad, x+w+pad))
        local, selected = rgb[box], allowed[box]
        # Never read through a second selection or bridge a protected island.
        ring = np.ones(selected.shape, bool); ring[pad:-pad, pad:-pad] = False
        if np.any(selected & ring) or np.any(locked[box]):
            continue
        hh, ww = selected.shape
        yy, xx = np.mgrid[:hh, :ww]
        training = (xx < 3) | (xx >= ww-3) | (yy < 3) | (yy >= hh-3)
        validation = ring & ~training
        design = np.stack((np.ones_like(xx), xx/ww, yy/hh), -1)
        coeff = np.linalg.lstsq(design[training], local[training], rcond=None)[0]
        candidates = [('plane', design @ coeff)]
        # Opposite strips are donors; inner strips and perpendicular edges are
        # withheld to detect incompatible shading, perspective and texture.
        left, right = local[:, :3].mean(1), local[:, -3:].mean(1)
        t = ((np.arange(ww)-1)/(ww-3))[None, :, None]
        candidates.append(('horizontal', left[:, None]*(1-t)+right[:, None]*t))
        top, bottom = local[:3].mean(0), local[-3:].mean(0)
        t = ((np.arange(hh)-1)/(hh-3))[:, None, None]
        candidates.append(('vertical', top[None]*(1-t)+bottom[None]*t))
        accepted = []
        for method, prediction in candidates:
            error = np.abs(prediction-local)[validation]
            mean, p95 = float(error.mean()), float(np.percentile(error, 95))
            if mean <= 1.2 and p95 <= 3 and prediction.min() >= -1 and prediction.max() <= 256:
                accepted.append((mean, method, prediction, p95))
        if not accepted:
            continue
        mean, method, prediction, p95 = min(accepted, key=lambda item:item[0])
        active = (labels[box] == label) & ~locked[box]
        patch = output[box]
        patch[active] = np.rint(prediction[active]).clip(0, 255).astype(np.uint8)
        repairs.append(dict(method=method, pixels=int(active.sum()), validationMAE=round(mean, 4),
                            validationP95=round(p95, 4), box=[x,y,w,h]))
    return Image.fromarray(output), dict(method='validated-source-context-v1', applied=bool(repairs),
        regions=repairs, note='Predictable local background only; visual review is still required.')


def visual_change(source, result, mask):
    selected = np.asarray(mask.convert("L")) > 16
    if not selected.any():
        return {"accepted": False, "status": "invalid-mask", "statusLabel": "Mask không hợp lệ",
                "changedPixelRatio": 0.0, "meanChange": 0.0, "retryRecommended": False}
    delta = np.abs(np.asarray(result.convert("RGB"), dtype=np.int16) -
                   np.asarray(source.convert("RGB"), dtype=np.int16)).mean(axis=2)[selected]/255.0
    unchanged = float(delta.mean()) < 0.002
    return {"accepted": False, "status": "unchanged" if unchanged else "unverified",
            "statusLabel": "Vùng chọn gần như chưa thay đổi" if unchanged else "Đã tạo ảnh · cần kiểm tra trực quan",
            "changedPixelRatio": round(float((delta > 0.10).mean()), 4),
            "meanChange": round(float(delta.mean()), 4), "retryRecommended": unchanged,
            "method": "visual-change-diagnostic-v2"}


def assess_removal(check, before, after, outside_mae=0.0):
    check = {**check, "semanticBefore": before, "semantic": after}
    if outside_mae > 0:
        check.update(accepted=False, status="preservation-failed", statusLabel="Vùng ngoài mask bị thay đổi", retryRecommended=False)
    elif after.get("available") and after.get("detected"):
        check.update(accepted=False, status="residual", statusLabel="Bộ nhận diện còn thấy vật thể", retryRecommended=True)
    elif before.get("available") and before.get("detected") and after.get("available") and check["status"] == "unverified":
        check.update(accepted=True, status="detector-passed", statusLabel="Không còn phát hiện vật thể · cần xem lại nền", retryRecommended=False)
    # Absence without a positive source detection is not proof of removal.
    return check


def retry_strategy(check):
    """Translate a failed quality gate into a bounded corrective generation plan."""
    status = str((check or {}).get("status") or "unverified")
    structural = (check or {}).get("structuralArtifact") or {}
    if status == "residual" or structural.get("detected"):
        return {
            "id": "residual-object",
            "strengthDelta": 0.10,
            "maskDilate": 8,
            "contextMultiplier": 1.25,
            "promptSuffix": " Remove every remaining fragment and continue the surrounding surface through the entire selected area.",
        }
    if status == "unchanged":
        return {
            "id": "insufficient-change",
            "strengthDelta": 0.14,
            "maskDilate": 4,
            "contextMultiplier": 1.15,
            "promptSuffix": " Fully replace the selected pixels; do not preserve the original object's color, outline, or texture.",
        }
    if status == "preservation-failed":
        return {
            "id": "preservation",
            "strengthDelta": -0.10,
            "maskDilate": 0,
            "contextMultiplier": 0.85,
            "promptSuffix": " Preserve every pixel and detail outside the selected region.",
        }
    return {
        "id": "boundary-or-unverified",
        "strengthDelta": -0.04,
        "maskDilate": 2,
        "contextMultiplier": 1.35,
        "promptSuffix": " Match color, lighting, texture, and structural lines continuously across the selected boundary.",
    }


def boundary_metric(source, result, mask):
    """Boundary error is a ranking diagnostic, never a semantic acceptance gate."""
    a, b = np.asarray(source, dtype=np.float32), np.asarray(result, dtype=np.float32)
    m = np.asarray(mask) > 16
    errors = []
    for axis in (0, 1):
        crossing = np.diff(m.astype(np.int8), axis=axis) != 0
        if crossing.any():
            errors.append(np.abs(np.diff(b, axis=axis)-np.diff(a, axis=axis))[crossing].mean())
    return round(float(np.mean(errors))/255.0, 6) if errors else 0.0


def removal_rank(item):
    check = item["removalCheck"]
    tier = 3 if check.get("status") in ("preservation-failed", "invalid-mask") else 0 if check.get("accepted") else 2 if check.get("retryRecommended") else 1
    quality = check.get("quality") or {}
    score = quality.get("score")
    return (tier, item.get("outsideMaskMAE", 0.0), -(score if score is not None else 0), check.get("garmentStructure", {}).get("error") or 0.0, check.get("boundaryError", 0.0), item["seed"])
